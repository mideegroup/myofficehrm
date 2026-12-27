import {
  RECORD_LOCKED_CODE,
  type RecordLock,
  type RecordLockedDetails,
  type RecordLockPage,
  type TakeRecordLockBody,
} from "@myofficehrm/contracts";
import {
  deleteRecordLock,
  deleteRecordLockById,
  findRecordLock,
  findRecordLockById,
  insertRecordLock,
  listRecordLocks,
  type RecordLockKey,
  type RecordLockRow,
} from "@myofficehrm/db-business";
import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";

import { AuditWriter } from "../audit/audit-writer.js";
import { validationFailed } from "../auth/errors.js";
import type { AuthPrincipal } from "../auth/principal.js";
import {
  TENANT_EXECUTOR,
  type BusinessTx,
  type TenantExecutor,
} from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";
import { rethrowCanon } from "./canon-rejection.js";
import type {
  RecordLockRemover,
  RecordRequest,
  RecordTransaction,
} from "./contract/index.js";
import {
  businessTxOf,
  toRecordActor,
  withRecordTransaction,
} from "./in-repo.js";
import { RecordTypeRegistry } from "./record-type.registry.js";

/**
 * The optional edit lock (`02` §10.1, config-engine §7.5), once for every
 * record type that opts in. It saves wasted effort and is never the safety
 * check: no save looks at it, and imports, jobs and system writes ignore
 * it. A lock has no expiry — its holder resumes it from any tab, and an
 * administrator can force-unlock it.
 */
@Injectable()
export class RecordLockService implements RecordLockRemover {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly tenant: TenantContext,
    @Inject(RecordTypeRegistry) private readonly types: RecordTypeRegistry,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
  ) {}

  /** Takes the lock, or returns the caller's own existing one. Who may
   *  take it is the record type's own edit rule. */
  take(
    { recordType, recordId }: TakeRecordLockBody,
    principal: AuthPrincipal,
    request: RecordRequest,
  ): Promise<RecordLock> {
    const definition = this.types.find(recordType);
    if (definition?.lockable !== true) {
      throw validationFailed([
        { path: "recordType", message: "records of this type are not locked" },
      ]);
    }
    return this.withTx((tx) =>
      withRecordTransaction(tx, async (transaction) => {
        const context = {
          transaction,
          actor: toRecordActor(principal),
          request,
        };
        const row = await definition.findForUpdate(context, recordId);
        if (row === undefined) throw definition.notFound();
        await definition.authorizeEdit(context, row);
        return toRecordLock(
          await this.takeRow(tx, { recordType, recordId }, principal.userId),
        );
      }),
    ).catch(rethrowCanon);
  }

  /** Releases the caller's own lock. Someone else's stays, and the answer
   *  does not say that it exists. */
  release(key: RecordLockKey, principal: AuthPrincipal): Promise<boolean> {
    return this.withTx((tx) => deleteRecordLock(tx, key, principal.userId));
  }

  async list({
    limit,
    cursor,
    q,
  }: {
    limit: number;
    cursor?: string | undefined;
    q?: string | undefined;
  }): Promise<RecordLockPage> {
    const after = cursor === undefined ? undefined : decodeCursor(cursor);
    const rows = await this.withTx((tx) =>
      listRecordLocks(tx, { limit: limit + 1, after, q }),
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map(toRecordLock),
      nextCursor:
        rows.length > limit && last !== undefined ? encodeCursor(last) : null,
    };
  }

  /** An administrator's unlock — audited, and independent of the record
   *  type, so a lock left by an uninstalled module can still be removed.
   *  Lock row first, audit chain last: the order every removal keeps. */
  forceUnlock(
    id: string,
    principal: AuthPrincipal,
    request: RecordRequest,
  ): Promise<RecordLock> {
    return this.withTx(async (tx) => {
      const lock = await findRecordLockById(tx, id);
      if (lock === undefined || !(await deleteRecordLockById(tx, id))) {
        throw new HttpException(
          { code: "NOT_FOUND", message: "Record lock not found" },
          HttpStatus.NOT_FOUND,
        );
      }
      await this.audit.append(tx, this.tenantId(), {
        action: "record.edit-force-unlocked",
        actorType: "user",
        actorId: principal.userId,
        entityType: lock.recordType,
        entityId: lock.recordId,
        previousValues: {
          holderId: lock.holderId,
          lockedAt: lock.lockedAt.toISOString(),
        },
        ...request,
      });
      return toRecordLock(lock);
    });
  }

  async removeLock(
    transaction: RecordTransaction,
    recordType: string,
    recordId: string,
  ): Promise<void> {
    await deleteRecordLock(businessTxOf(transaction), { recordType, recordId });
  }

  /** The record's row lock is held here, so no other take can interleave.
   *  Only a release can — hence the one retry. */
  private async takeRow(
    tx: BusinessTx,
    key: RecordLockKey,
    userId: string,
  ): Promise<RecordLockRow> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const taken = await insertRecordLock(tx, this.tenantId(), key, userId);
      const lock = await findRecordLock(tx, key);
      if (lock === undefined) continue;
      if (taken || lock.holderId === userId) return lock;
      throw recordLocked(toRecordLock(lock));
    }
    throw new Error(`record lock for ${key.recordType} could not be taken`);
  }

  private tenantId() {
    return this.tenant.require().tenantId;
  }

  private withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.executor.withTenant(this.tenantId(), fn);
  }
}

function toRecordLock(row: RecordLockRow): RecordLock {
  return {
    id: row.id,
    recordType: row.recordType,
    recordId: row.recordId,
    holder: { id: row.holderId, name: row.holderName },
    lockedAt: row.lockedAt.toISOString(),
  };
}

function recordLocked(lock: RecordLock): HttpException {
  const details: RecordLockedDetails = { lock };
  return new HttpException(
    {
      code: RECORD_LOCKED_CODE,
      message: "Another user is editing this record",
      details,
    },
    HttpStatus.CONFLICT,
  );
}

const CURSOR =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)_([0-9a-f-]{36})$/;

function encodeCursor({ lockedAt, id }: RecordLockRow): string {
  return Buffer.from(`${lockedAt.toISOString()}_${id}`).toString("base64url");
}

function decodeCursor(cursor: string): { lockedAt: Date; id: string } {
  const match = CURSOR.exec(Buffer.from(cursor, "base64url").toString("utf8"));
  if (match === null) {
    throw validationFailed([{ path: "cursor", message: "invalid cursor" }]);
  }
  return { lockedAt: new Date(match[1]!), id: match[2]! };
}
