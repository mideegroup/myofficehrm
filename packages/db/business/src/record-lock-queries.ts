import { and, asc, eq, ilike, or, sql, type SQL } from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { recordLocks, users } from "./schema.js";

/**
 * `business.record_locks` queries (config-engine §7.5) — generic: a record
 * type is an opaque name here. Tenant scope is RLS; `app_runtime` can
 * insert and delete locks but never update one.
 */

/** A lock with its holder's display name. */
export interface RecordLockRow {
  id: string;
  recordType: string;
  recordId: string;
  holderId: string;
  holderName: string;
  lockedAt: Date;
}

export interface RecordLockKey {
  recordType: string;
  recordId: string;
}

const LOCK = {
  id: recordLocks.id,
  recordType: recordLocks.recordType,
  recordId: recordLocks.recordId,
  holderId: recordLocks.holderId,
  holderName: users.displayName,
  lockedAt: recordLocks.lockedAt,
};

const isRecord = ({ recordType, recordId }: RecordLockKey): SQL | undefined =>
  and(
    eq(recordLocks.recordType, recordType),
    eq(recordLocks.recordId, recordId),
  );

function selectLocks(tx: BusinessTx) {
  return tx
    .select(LOCK)
    .from(recordLocks)
    .innerJoin(
      users,
      and(
        eq(users.tenantId, recordLocks.tenantId),
        eq(users.id, recordLocks.holderId),
      ),
    );
}

/** Takes the lock if nobody holds it. `false` = someone does — possibly
 *  `holderId` themselves. */
export async function insertRecordLock(
  tx: BusinessTx,
  tenantId: string,
  key: RecordLockKey,
  holderId: string,
): Promise<boolean> {
  const rows = await tx
    .insert(recordLocks)
    .values({
      tenantId,
      ...key,
      holderId,
      /* Millisecond precision — the list cursor round-trips the value. */
      lockedAt: new Date(),
      createdBy: holderId,
    })
    .onConflictDoNothing({
      target: [
        recordLocks.tenantId,
        recordLocks.recordType,
        recordLocks.recordId,
      ],
    })
    .returning({ id: recordLocks.id });
  return rows.length > 0;
}

export async function findRecordLock(
  tx: BusinessTx,
  key: RecordLockKey,
): Promise<RecordLockRow | undefined> {
  return (await selectLocks(tx).where(isRecord(key)))[0];
}

export async function findRecordLockById(
  tx: BusinessTx,
  id: string,
): Promise<RecordLockRow | undefined> {
  return (await selectLocks(tx).where(eq(recordLocks.id, id)))[0];
}

/** Deletes the record's lock — only `holderId`'s when given. */
export async function deleteRecordLock(
  tx: BusinessTx,
  key: RecordLockKey,
  holderId?: string,
): Promise<boolean> {
  const rows = await tx
    .delete(recordLocks)
    .where(
      and(
        isRecord(key),
        holderId === undefined ? undefined : eq(recordLocks.holderId, holderId),
      ),
    )
    .returning({ id: recordLocks.id });
  return rows.length > 0;
}

export async function deleteRecordLockById(
  tx: BusinessTx,
  id: string,
): Promise<boolean> {
  const rows = await tx
    .delete(recordLocks)
    .where(eq(recordLocks.id, id))
    .returning({ id: recordLocks.id });
  return rows.length > 0;
}

export interface RecordLockListOptions {
  limit: number;
  /** The last lock of the previous page. */
  after?: { lockedAt: Date; id: string } | undefined;
  /** Substring of the holder's name, the record type or the record id. */
  q?: string | undefined;
}

/** Oldest first — the locks most likely to be abandoned. */
export async function listRecordLocks(
  tx: BusinessTx,
  { limit, after, q }: RecordLockListOptions,
): Promise<RecordLockRow[]> {
  const pattern =
    q === undefined
      ? undefined
      : `%${q.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
  return selectLocks(tx)
    .where(
      and(
        after === undefined
          ? undefined
          : sql`(${recordLocks.lockedAt}, ${recordLocks.id}) > (${after.lockedAt.toISOString()}::timestamptz, ${after.id}::uuid)`,
        pattern === undefined
          ? undefined
          : or(
              ilike(users.displayName, pattern),
              ilike(recordLocks.recordType, pattern),
              sql`${recordLocks.recordId}::text ILIKE ${pattern}`,
            ),
      ),
    )
    .orderBy(asc(recordLocks.lockedAt), asc(recordLocks.id))
    .limit(limit);
}
