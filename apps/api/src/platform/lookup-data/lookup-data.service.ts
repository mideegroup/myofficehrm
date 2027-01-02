import { createHash, randomUUID } from "node:crypto";

import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";

import type {
  LookupDataList,
  LookupDataListPage,
  LookupDataModulesResult,
  LookupDataValue,
  LookupDataValuePage,
} from "@myofficehrm/contracts";

import {
  AuditWriter,
  type AuditEntryInput,
} from "../../shared/audit/audit-writer.js";
import {
  permissionDenied,
  validationFailed,
} from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import type {
  RecordContext,
  RecordTypeDefinition,
} from "../../shared/concurrency/contract/index.js";
import {
  businessTxOf,
  toRecordActor,
} from "../../shared/concurrency/in-repo.js";
import { RecordSaveService } from "../../shared/concurrency/record-save.service.js";
import { RecordTypeRegistry } from "../../shared/concurrency/record-type.registry.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";
import {
  isUniqueViolation,
  LookupDataRepository,
  type LookupDataListRow,
  type LookupDataValueRow,
  type UpdateLookupDataListPatch,
  type UpdateLookupDataValuePatch,
} from "../../shared/lookup-data/lookup-data.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";

import type {
  LookupDataLifecycleBody,
  LookupDataListCreateBody,
  LookupDataListListQuery,
  LookupDataListPatchBody,
  LookupDataValueCreateBody,
  LookupDataValueListQuery,
  LookupDataValuePatchBody,
} from "./lookup-data.dto.js";
import {
  lookupDataChildListInvalid,
  lookupDataIdempotencyConflict,
  lookupDataInvalidTransition,
  lookupDataListCodeInUse,
  lookupDataListNotActive,
  lookupDataNotFound,
  lookupDataValueLabelInUse,
} from "./lookup-data.errors.js";

export const LOOKUP_DATA_LIST_RECORD_TYPE = "lookup-data.list";
export const LOOKUP_DATA_VALUE_RECORD_TYPE = "lookup-data.value";

export type LookupDataRequestMeta = {
  ip?: string;
  userAgent?: string;
  requestId?: string;
};

const DEFAULT_LIMIT = 50;
const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function invalidCursor(): never {
  throw validationFailed([{ path: "cursor", message: "invalid cursor" }]);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => stable(v)).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(stable(value)).digest("hex");
}

function encodeCursor(values: readonly unknown[]): string {
  return Buffer.from(JSON.stringify(values), "utf8").toString("base64url");
}

function decodeCursor(cursor: string): unknown[] {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw validationFailed([{ path: "cursor", message: "invalid cursor" }]);
  }
  if (!Array.isArray(value)) {
    throw validationFailed([{ path: "cursor", message: "invalid cursor" }]);
  }
  return value;
}

function decodeListCursor(
  cursor: string | undefined,
): { name: string; id: string } | undefined {
  if (cursor === undefined) return undefined;
  const values = decodeCursor(cursor);
  const [name, id] = values;
  if (
    values.length !== 2 ||
    typeof name !== "string" ||
    typeof id !== "string" ||
    !UUID_SHAPE.test(id)
  ) {
    invalidCursor();
  }
  return { name, id };
}

function decodeValueCursor(
  cursor: string | undefined,
): { position: number | null; label: string; id: string } | undefined {
  if (cursor === undefined) return undefined;
  const values = decodeCursor(cursor);
  const [position, label, id] = values;
  if (
    values.length !== 3 ||
    !(
      position === null ||
      (typeof position === "number" && Number.isInteger(position))
    ) ||
    typeof label !== "string" ||
    typeof id !== "string" ||
    !UUID_SHAPE.test(id)
  ) {
    invalidCursor();
  }
  return { position, label, id };
}

function listLabelNamespace(listId: string, labelNormalized: string): string {
  return `value:${listId}:${labelNormalized}`;
}

const MAX_POSITION = 2147483647;

function invalidPosition(message: string): never {
  throw validationFailed([{ path: "position", message }]);
}

function assertPositionShape(position: unknown): asserts position is number {
  if (
    typeof position !== "number" ||
    !Number.isInteger(position) ||
    position < 1 ||
    position > MAX_POSITION
  ) {
    invalidPosition("position must be a positive integer");
  }
}

function assertPositionAvailable(countActive: number): void {
  if (countActive >= MAX_POSITION) {
    invalidPosition("no position is available after the current maximum");
  }
}

function assertPositionInRange(
  position: number,
  maximum: number,
  message: string,
): void {
  if (position > maximum) invalidPosition(message);
}

function requiredActivePosition(row: LookupDataValueRow): number {
  if (row.position === null) {
    throw new Error("active lookup data value position invariant broken");
  }
  return row.position;
}

type LookupDataValuePatchPlan = {
  patch: UpdateLookupDataValuePatch;
  move?: { from: number; to: number } | undefined;
};

/**
 * Lookup Data administration (`02` §10.2/§10.1, D27). The service owns the
 * rules the schema deliberately cannot: immutable/reserved codes, child-list
 * existence without graph machinery, forever-unique prechecks with stable
 * conflict details, lifecycle matrices, parent-state gating of value writes,
 * record-concurrency writes, idempotent create receipts, and same-tx audit.
 */
@Injectable()
export class LookupDataService implements OnModuleInit {
  constructor(
    @Inject(LookupDataRepository)
    private readonly repo: LookupDataRepository,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(TenantContext) private readonly tenant: TenantContext,
    @Inject(RecordTypeRegistry)
    private readonly recordTypes: RecordTypeRegistry,
    @Inject(RecordSaveService) private readonly records: RecordSaveService,
  ) {}

  onModuleInit(): void {
    this.recordTypes.register(this.listRecord);
    this.recordTypes.register(this.valueRecord);
  }

  /** §10.1 registration for list saves. Not lockable: lookup rows are small
   *  configuration atoms, so optimistic rowversion is the whole contract. */
  private readonly listRecord: RecordTypeDefinition<
    LookupDataListRow,
    LookupDataList
  > = {
    recordType: LOOKUP_DATA_LIST_RECORD_TYPE,
    errorPrefix: "LOOKUP_DATA_LIST",
    findForUpdate: ({ transaction }, id) =>
      this.repo.findListById(businessTxOf(transaction), id, true),
    notFound: () => lookupDataNotFound("Lookup data list"),
    authorizeEdit: (context) => {
      if (!context.actor.hasPermission("lookup-data:write")) {
        throw permissionDenied(["lookup-data:write"]);
      }
    },
    canRead: (context) => context.actor.hasPermission("lookup-data:read"),
    read: (context, row) =>
      this.listDto(businessTxOf(context.transaction), row),
  };

  /** §10.1 registration for value saves. */
  private readonly valueRecord: RecordTypeDefinition<
    LookupDataValueRow,
    LookupDataValue
  > = {
    recordType: LOOKUP_DATA_VALUE_RECORD_TYPE,
    errorPrefix: "LOOKUP_DATA_VALUE",
    findForUpdate: async ({ transaction }, id) => {
      const tx = businessTxOf(transaction);
      /* Dense-rank writes touch siblings. Every value writer must therefore
       *  take the parent-list lock BEFORE any value row lock; the inverse
       *  order deadlocks when the parent holder tries to lock a sibling that
       *  a second writer locked before waiting on the parent. `list_id` is
       *  immutable, so the unlocked probe is only routing information — the
       *  authoritative value row is re-read FOR UPDATE after the parent. */
      const probe = await this.repo.findValueById(tx, id);
      if (probe === undefined) return undefined;
      await this.repo.findListById(tx, probe.listId, true);
      return this.repo.findValueById(tx, id, true);
    },
    notFound: () => lookupDataNotFound("Lookup data value"),
    authorizeEdit: (context) => {
      if (!context.actor.hasPermission("lookup-data:write")) {
        throw permissionDenied(["lookup-data:write"]);
      }
    },
    canRead: (context) => context.actor.hasPermission("lookup-data:read"),
    read: (context, row) =>
      this.valueDto(businessTxOf(context.transaction), row),
  };

  private tenantId(): string {
    return this.tenant.require().tenantId;
  }

  private auditEntry(
    action: string,
    entityType: "lookup_data_list" | "lookup_data_value",
    entityId: string,
    actor: AuthPrincipal,
    meta: LookupDataRequestMeta,
    extra: Partial<AuditEntryInput> = {},
  ): AuditEntryInput {
    return {
      action,
      actorId: actor.userId,
      actorType: "user",
      entityType,
      entityId,
      ...(extra.changedFields === undefined
        ? {}
        : { changedFields: extra.changedFields }),
      ...(extra.previousValues === undefined
        ? {}
        : { previousValues: extra.previousValues }),
      ...(extra.newValues === undefined ? {} : { newValues: extra.newValues }),
      ...(meta.ip === undefined ? {} : { ip: meta.ip }),
      ...(meta.userAgent === undefined ? {} : { userAgent: meta.userAgent }),
      ...(meta.requestId === undefined ? {} : { requestId: meta.requestId }),
    };
  }

  private async updatedBy(
    tx: BusinessTx,
    userId: string | null,
  ): Promise<{ id: string; name: string } | null> {
    if (userId === null) return null;
    const user = await this.repo.findUserById(tx, userId);
    return user === undefined ? null : { id: user.id, name: user.displayName };
  }

  private async listDto(
    tx: BusinessTx,
    row: LookupDataListRow,
  ): Promise<LookupDataList> {
    return {
      id: row.id,
      code: row.code,
      name: row.name,
      description: row.description,
      module: row.module,
      childCode: row.childCode,
      isBuiltin: row.isBuiltin,
      active: row.active,
      state: this.repo.lifecycleState(row),
      rowversion: row.rowversion,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      updatedBy: await this.updatedBy(tx, row.updatedBy),
      updatedAt: row.updatedAt.toISOString(),
      deletedAt: row.deletedAt?.toISOString() ?? null,
    };
  }

  private async valueDto(
    tx: BusinessTx,
    row: LookupDataValueRow,
  ): Promise<LookupDataValue> {
    return {
      id: row.id,
      listId: row.listId,
      label: row.label,
      position: row.position,
      isSeeded: row.isSeeded,
      active: row.active,
      state: this.repo.lifecycleState(row),
      rowversion: row.rowversion,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      updatedBy: await this.updatedBy(tx, row.updatedBy),
      updatedAt: row.updatedAt.toISOString(),
      deletedAt: row.deletedAt?.toISOString() ?? null,
    };
  }

  private async listDtos(
    tx: BusinessTx,
    rows: readonly LookupDataListRow[],
  ): Promise<LookupDataList[]> {
    const items: LookupDataList[] = [];
    /* One pg client cannot honestly run concurrent transaction queries;
     *  serialize the small page instead of relying on driver queueing. */
    for (const row of rows) items.push(await this.listDto(tx, row));
    return items;
  }

  private async valueDtos(
    tx: BusinessTx,
    rows: readonly LookupDataValueRow[],
  ): Promise<LookupDataValue[]> {
    const items: LookupDataValue[] = [];
    for (const row of rows) items.push(await this.valueDto(tx, row));
    return items;
  }

  async listLists(query: LookupDataListListQuery): Promise<LookupDataListPage> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    return this.repo.withTx(async (tx) => {
      const rows = await this.repo.listLists(tx, {
        state: query.state,
        search: query.search,
        module: query.module,
        limit: limit + 1,
        after: decodeListCursor(query.cursor),
      });
      const visible = rows.slice(0, limit);
      const last = visible.at(-1);
      return {
        items: await this.listDtos(tx, visible),
        nextCursor:
          rows.length > limit && last !== undefined
            ? encodeCursor([last.name, last.id])
            : null,
      };
    });
  }

  async listModules(): Promise<LookupDataModulesResult> {
    return this.repo.withTx(async (tx) => ({
      items: await this.repo.listModules(tx),
    }));
  }

  async getList(id: string): Promise<{ item: LookupDataList }> {
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.findListById(tx, id);
      if (row === undefined) throw lookupDataNotFound("Lookup data list");
      return { item: await this.listDto(tx, row) };
    });
  }

  async listValues(
    listId: string,
    query: LookupDataValueListQuery,
  ): Promise<LookupDataValuePage> {
    const limit = query.limit ?? DEFAULT_LIMIT;
    return this.repo.withTx(async (tx) => {
      const list = await this.repo.findListById(tx, listId);
      if (list === undefined) throw lookupDataNotFound("Lookup data list");
      const filters = {
        listId,
        state: query.state,
        search: query.search,
      };
      /* One pg client cannot honestly run concurrent transaction queries;
       *  keep the page read and its bounded count sequential. */
      const rows = await this.repo.listValues(tx, {
        ...filters,
        limit: limit + 1,
        after: decodeValueCursor(query.cursor),
      });
      const total = await this.repo.countValues(tx, filters);
      const visible = rows.slice(0, limit);
      const last = visible.at(-1);
      return {
        items: await this.valueDtos(tx, visible),
        nextCursor:
          rows.length > limit && last !== undefined
            ? encodeCursor([last.position, last.label, last.id])
            : null,
        total,
      };
    });
  }

  async getValue(id: string): Promise<{ item: LookupDataValue }> {
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.findValueById(tx, id);
      if (row === undefined) throw lookupDataNotFound("Lookup data value");
      return { item: await this.valueDto(tx, row) };
    });
  }

  /** Validates the D27 child binding: shape is already zod-checked; here the
   *  target must exist in the tenant and must not be the list itself. No FK,
   *  no transitive graph rule, no exclusivity. */
  private async validateChildCode(
    tx: BusinessTx,
    selfCode: string,
    childCode: string | null | undefined,
  ): Promise<void> {
    if (childCode === undefined || childCode === null) return;
    if (childCode === selfCode) {
      throw lookupDataChildListInvalid(
        "A lookup data list cannot be its own child list",
      );
    }
    const child = await this.repo.findListByCode(tx, childCode);
    if (child === undefined) {
      throw lookupDataChildListInvalid(
        `Child lookup data list '${childCode}' does not exist`,
      );
    }
  }

  async createList(
    input: LookupDataListCreateBody,
    actor: AuthPrincipal,
    meta: LookupDataRequestMeta,
    idempotencyKey: string | undefined,
  ): Promise<{ item: LookupDataList }> {
    if (input.code.startsWith("SYS_")) {
      throw validationFailed([
        { path: "code", message: "SYS_ is reserved for platform-seeded lists" },
      ]);
    }
    /* Records are always created active; deactivation happens only through
     *  the lifecycle actions after creation. */
    if (input.active === false) {
      throw validationFailed([
        { path: "active", message: "new records are always created active" },
      ]);
    }
    const active = input.active ?? true;
    const semantic = {
      code: input.code,
      name: input.name,
      description: input.description ?? null,
      module: input.module ?? null,
      childCode: input.childCode ?? null,
      active,
    };
    const requestFingerprint = fingerprint(semantic);
    return this.repo.withTx(async (tx) => {
      const codeNormalized = this.repo.normalizeCatalogName(input.code);
      const namespaces = [`list:${codeNormalized}`];
      if (idempotencyKey !== undefined) {
        namespaces.push(`list-idem:${idempotencyKey}`);
      }
      await this.repo.lockNamespaces(tx, namespaces);

      if (idempotencyKey !== undefined) {
        const existing = await this.repo.findListByIdempotencyKey(
          tx,
          idempotencyKey,
        );
        if (existing !== undefined) {
          if (existing.idempotencyFingerprint !== requestFingerprint) {
            throw lookupDataIdempotencyConflict();
          }
          return { item: await this.listDto(tx, existing) };
        }
      }

      await this.validateChildCode(tx, input.code, input.childCode);
      const holder = await this.repo.findListByNormalizedCode(
        tx,
        codeNormalized,
      );
      if (holder !== undefined) throw lookupDataListCodeInUse(input.code);

      let row: LookupDataListRow;
      try {
        row = await this.repo.insertList(tx, {
          id: randomUUID(),
          code: input.code,
          name: input.name,
          description: input.description ?? null,
          module: input.module ?? null,
          childCode: input.childCode ?? null,
          isBuiltin: false,
          active,
          ...(idempotencyKey === undefined
            ? {}
            : {
                idempotencyKey,
                idempotencyFingerprint: requestFingerprint,
              }),
          createdBy: actor.userId,
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        throw lookupDataListCodeInUse(input.code);
      }
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "lookup-data.list.created",
          "lookup_data_list",
          row.id,
          actor,
          meta,
          { newValues: semantic },
        ),
      );
      return { item: await this.listDto(tx, row) };
    });
  }

  /** Rewrites one contiguous active range by ±1. Every shifted row is a real
   *  rowversioned mutation with its own audit row; the parent-list lock is
   *  what makes the range read and rewrite one dense-rank atom. */
  private async shiftActivePositions(
    tx: BusinessTx,
    listId: string,
    range: { min?: number | undefined; max?: number | undefined },
    delta: 1 | -1,
    actor: AuthPrincipal,
    meta: LookupDataRequestMeta,
    cause: {
      action: "create" | "move" | "deactivate" | "archive";
      valueId: string;
    },
  ): Promise<void> {
    const rows = await this.repo.listActiveValuesInPositionRangeForUpdate(
      tx,
      listId,
      range,
    );
    for (const row of rows) {
      const from = requiredActivePosition(row);
      const to = from + delta;
      const outcome = await this.repo.updateValueRecord(
        tx,
        row.id,
        { position: to },
        { actorId: actor.userId, expectedRowversion: row.rowversion },
      );
      if (outcome.outcome !== "updated") {
        throw new Error(
          "lookup data sibling rowversion changed under its locks",
        );
      }
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "lookup-data.value.position-shifted",
          "lookup_data_value",
          row.id,
          actor,
          meta,
          {
            changedFields: ["position"],
            previousValues: { position: from },
            newValues: {
              position: to,
              causedBy: { action: cause.action, valueId: cause.valueId },
            },
          },
        ),
      );
    }
  }

  async createValue(
    listId: string,
    input: LookupDataValueCreateBody,
    actor: AuthPrincipal,
    meta: LookupDataRequestMeta,
    idempotencyKey: string | undefined,
  ): Promise<{ item: LookupDataValue }> {
    /* Records are always created active; deactivation happens only through
     *  the lifecycle actions after creation. */
    if (input.active === false) {
      throw validationFailed([
        { path: "active", message: "new records are always created active" },
      ]);
    }
    const active = input.active ?? true;
    if (input.position !== undefined) assertPositionShape(input.position);
    /* The receipt fingerprint remains the exact logical request. In
     *  particular an explicit insertion rank is not rewritten to the rank the
     *  row happens to hold later: later moves/gap-closes are separate writes
     *  and must never turn the original retry into an idempotency conflict. */
    const requestSemantic = {
      listId,
      label: input.label,
      ...(input.position === undefined ? {} : { position: input.position }),
      active,
    };
    const requestFingerprint = fingerprint(requestSemantic);
    return this.repo.withTx(async (tx) => {
      if (idempotencyKey !== undefined) {
        await this.repo.lockNamespaces(tx, [`value-idem:${idempotencyKey}`]);
        const existing = await this.repo.findValueByIdempotencyKey(
          tx,
          idempotencyKey,
        );
        if (existing !== undefined) {
          if (existing.idempotencyFingerprint !== requestFingerprint) {
            throw lookupDataIdempotencyConflict();
          }
          return { item: await this.valueDto(tx, existing) };
        }
      }

      const list = await this.repo.findListById(tx, listId, true);
      if (list === undefined) throw lookupDataNotFound("Lookup data list");
      if (this.repo.lifecycleState(list) !== "active") {
        throw lookupDataListNotActive();
      }
      const labelNormalized = this.repo.normalizeCatalogName(input.label);
      await this.repo.lockNamespaces(tx, [
        listLabelNamespace(listId, labelNormalized),
      ]);
      const holder = await this.repo.findValueByNormalizedLabel(
        tx,
        listId,
        labelNormalized,
      );
      if (holder !== undefined) {
        throw lookupDataValueLabelInUse(
          actor.permissions.has("lookup-data:read")
            ? {
                id: holder.id,
                state: this.repo.lifecycleState(holder),
                label: holder.label,
                rowversion: holder.rowversion,
              }
            : undefined,
        );
      }

      const countActive = await this.repo.countActiveValues(tx, listId);
      let position: number | null = null;
      if (active) {
        assertPositionAvailable(countActive);
        position = input.position ?? countActive + 1;
        assertPositionInRange(
          position,
          countActive + 1,
          "position must be between 1 and count(active)+1",
        );
      }
      const storedSemantic = {
        listId,
        label: input.label,
        position,
        active,
      };
      const id = randomUUID();
      if (active && position !== null && position <= countActive) {
        await this.shiftActivePositions(
          tx,
          listId,
          { min: position },
          1,
          actor,
          meta,
          { action: "create", valueId: id },
        );
      }

      let row: LookupDataValueRow;
      try {
        row = await this.repo.insertValue(tx, {
          id,
          listId,
          label: input.label,
          position,
          isSeeded: false,
          active,
          ...(idempotencyKey === undefined
            ? {}
            : {
                idempotencyKey,
                idempotencyFingerprint: requestFingerprint,
              }),
          createdBy: actor.userId,
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        throw lookupDataValueLabelInUse(undefined);
      }
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "lookup-data.value.created",
          "lookup_data_value",
          row.id,
          actor,
          meta,
          { newValues: storedSemantic },
        ),
      );
      return { item: await this.valueDto(tx, row) };
    });
  }

  async patchList(
    id: string,
    input: LookupDataListPatchBody,
    actor: AuthPrincipal,
    meta: LookupDataRequestMeta,
  ): Promise<{ item: LookupDataList }> {
    return this.records.save(this.listRecord, {
      recordId: id,
      expectedRowversion: input.expectedRowversion,
      actor: toRecordActor(actor),
      request: meta,
      validate: async (
        { transaction },
        row,
      ): Promise<UpdateLookupDataListPatch> => {
        const tx = businessTxOf(transaction);
        const state = this.repo.lifecycleState(row);
        if (state === "archived") {
          throw lookupDataInvalidTransition(
            "Lookup data list",
            "update",
            state,
          );
        }
        await this.validateChildCode(tx, row.code, input.childCode);
        const patch: UpdateLookupDataListPatch = {};
        if (input.name !== undefined) patch.name = input.name;
        if (input.description !== undefined)
          patch.description = input.description;
        if (input.module !== undefined) patch.module = input.module;
        if (input.childCode !== undefined) patch.childCode = input.childCode;
        return patch;
      },
      write: async ({ transaction }, row, patch) => {
        const tx = businessTxOf(transaction);
        const outcome = await this.repo.updateListRecord(tx, id, patch, {
          actorId: actor.userId,
          expectedRowversion: input.expectedRowversion,
        });
        if (outcome.outcome !== "updated") {
          throw new Error(
            "lookup data list rowversion changed under its row lock",
          );
        }
        const updated = outcome.row;
        await this.audit.append(
          tx,
          this.tenantId(),
          this.auditEntry(
            "lookup-data.list.updated",
            "lookup_data_list",
            id,
            actor,
            meta,
            {
              changedFields: Object.keys(patch),
              previousValues: {
                ...(patch.name !== undefined ? { name: row.name } : {}),
                ...(patch.description !== undefined
                  ? { description: row.description }
                  : {}),
                ...(patch.module !== undefined ? { module: row.module } : {}),
                ...(patch.childCode !== undefined
                  ? { childCode: row.childCode }
                  : {}),
              },
              newValues: patch,
            },
          ),
        );
        return { item: await this.listDto(tx, updated) };
      },
    });
  }

  async patchValue(
    id: string,
    input: LookupDataValuePatchBody,
    actor: AuthPrincipal,
    meta: LookupDataRequestMeta,
  ): Promise<{ item: LookupDataValue }> {
    return this.records.save(this.valueRecord, {
      recordId: id,
      expectedRowversion: input.expectedRowversion,
      actor: toRecordActor(actor),
      request: meta,
      validate: async (
        { transaction },
        row,
      ): Promise<LookupDataValuePatchPlan> => {
        const tx = businessTxOf(transaction);
        const state = this.repo.lifecycleState(row);
        if (state === "archived") {
          throw lookupDataInvalidTransition(
            "Lookup data value",
            "update",
            state,
          );
        }
        await this.assertActiveParent(tx, row.listId);
        if (input.label !== undefined) {
          const nextNormalized = this.repo.normalizeCatalogName(input.label);
          await this.repo.lockNamespaces(tx, [
            ...new Set([
              listLabelNamespace(
                row.listId,
                row.labelNormalized ??
                  this.repo.normalizeCatalogName(row.label),
              ),
              listLabelNamespace(row.listId, nextNormalized),
            ]),
          ]);
          const holder = await this.repo.findValueByNormalizedLabel(
            tx,
            row.listId,
            nextNormalized,
          );
          if (holder !== undefined && holder.id !== row.id) {
            throw lookupDataValueLabelInUse(
              actor.permissions.has("lookup-data:read")
                ? {
                    id: holder.id,
                    state: this.repo.lifecycleState(holder),
                    label: holder.label,
                    rowversion: holder.rowversion,
                  }
                : undefined,
            );
          }
        }
        const patch: UpdateLookupDataValuePatch = {};
        if (input.label !== undefined) patch.label = input.label;
        let move: { from: number; to: number } | undefined;
        if (input.position !== undefined) {
          assertPositionShape(input.position);
          if (state !== "active") {
            invalidPosition(
              "position is writable only while the value is active",
            );
          }
          const countActive = await this.repo.countActiveValues(tx, row.listId);
          assertPositionInRange(
            input.position,
            countActive,
            "position must be between 1 and count(active)",
          );
          const from = requiredActivePosition(row);
          patch.position = input.position;
          if (input.position !== from) move = { from, to: input.position };
        }
        return { patch, move };
      },
      write: async ({ transaction }, row, plan) => {
        const tx = businessTxOf(transaction);
        const patch = plan.patch;
        if (plan.move !== undefined) {
          const { from, to } = plan.move;
          await this.shiftActivePositions(
            tx,
            row.listId,
            to < from ? { min: to, max: from - 1 } : { min: from + 1, max: to },
            to < from ? 1 : -1,
            actor,
            meta,
            { action: "move", valueId: id },
          );
        }
        let outcome: Awaited<
          ReturnType<LookupDataRepository["updateValueRecord"]>
        >;
        try {
          outcome = await this.repo.updateValueRecord(tx, id, patch, {
            actorId: actor.userId,
            expectedRowversion: input.expectedRowversion,
          });
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          throw lookupDataValueLabelInUse(undefined);
        }
        if (outcome.outcome !== "updated") {
          throw new Error(
            "lookup data value rowversion changed under its row lock",
          );
        }
        const updated = outcome.row;
        await this.audit.append(
          tx,
          this.tenantId(),
          this.auditEntry(
            "lookup-data.value.updated",
            "lookup_data_value",
            id,
            actor,
            meta,
            {
              changedFields: Object.keys(patch),
              previousValues: {
                ...(patch.label !== undefined ? { label: row.label } : {}),
                ...(patch.position !== undefined
                  ? { position: row.position }
                  : {}),
              },
              newValues: patch,
            },
          ),
        );
        return { item: await this.valueDto(tx, updated) };
      },
    });
  }

  /** Locks the parent list and enforces D27's value-write gate. The lock
   *  serializes against the parent's own lifecycle transition. */
  private async assertActiveParent(
    tx: BusinessTx,
    listId: string,
  ): Promise<LookupDataListRow> {
    const list = await this.repo.findListById(tx, listId, true);
    if (list === undefined) throw lookupDataNotFound("Lookup data list");
    if (this.repo.lifecycleState(list) !== "active") {
      throw lookupDataListNotActive();
    }
    return list;
  }

  private authorizeLifecycle(
    context: RecordContext,
    permission:
      "lookup-data:write" | "lookup-data:archive" | "lookup-data:restore",
  ): void {
    if (!context.actor.hasPermission(permission)) {
      throw permissionDenied([permission]);
    }
  }

  private assertTransition(
    entity: string,
    state: "active" | "inactive" | "archived",
    action: "activate" | "deactivate" | "archive" | "restore",
  ): void {
    const allowed =
      (action === "activate" && state === "inactive") ||
      (action === "deactivate" && state === "active") ||
      (action === "archive" && (state === "active" || state === "inactive")) ||
      (action === "restore" && state === "archived");
    if (!allowed) throw lookupDataInvalidTransition(entity, action, state);
  }

  private lifecyclePatch(
    action: "activate" | "deactivate" | "archive" | "restore",
    actor: AuthPrincipal,
  ): UpdateLookupDataListPatch & UpdateLookupDataValuePatch {
    if (action === "activate") return { active: true };
    if (action === "deactivate") return { active: false };
    if (action === "archive") {
      return { active: false, deletedAt: new Date(), deletedBy: actor.userId };
    }
    return { active: true, deletedAt: null, deletedBy: null };
  }

  async transitionList(
    id: string,
    action: "activate" | "deactivate" | "archive" | "restore",
    input: LookupDataLifecycleBody,
    actor: AuthPrincipal,
    meta: LookupDataRequestMeta,
  ): Promise<{ item: LookupDataList }> {
    const permission =
      action === "archive"
        ? "lookup-data:archive"
        : action === "restore"
          ? "lookup-data:restore"
          : "lookup-data:write";
    return this.records.save(this.listRecord, {
      recordId: id,
      expectedRowversion: input.expectedRowversion,
      actor: toRecordActor(actor),
      request: meta,
      authorize: (context) => this.authorizeLifecycle(context, permission),
      validate: (_context, row) => {
        const state = this.repo.lifecycleState(row);
        this.assertTransition("Lookup data list", state, action);
      },
      write: async ({ transaction }, row) => {
        const tx = businessTxOf(transaction);
        const beforeState = this.repo.lifecycleState(row);
        const outcome = await this.repo.updateListRecord(
          tx,
          id,
          this.lifecyclePatch(action, actor),
          {
            actorId: actor.userId,
            expectedRowversion: input.expectedRowversion,
          },
        );
        if (outcome.outcome !== "updated") {
          throw new Error(
            "lookup data list rowversion changed under its row lock",
          );
        }
        const updated = outcome.row;
        const afterState = this.repo.lifecycleState(updated);
        await this.audit.append(
          tx,
          this.tenantId(),
          this.auditEntry(
            `lookup-data.list.${action}d`,
            "lookup_data_list",
            id,
            actor,
            meta,
            {
              changedFields: ["state"],
              previousValues: { state: beforeState },
              newValues: { state: afterState },
            },
          ),
        );
        return { item: await this.listDto(tx, updated) };
      },
    });
  }

  async transitionValue(
    id: string,
    action: "activate" | "deactivate" | "archive" | "restore",
    input: LookupDataLifecycleBody,
    actor: AuthPrincipal,
    meta: LookupDataRequestMeta,
  ): Promise<{ item: LookupDataValue }> {
    const permission =
      action === "archive"
        ? "lookup-data:archive"
        : action === "restore"
          ? "lookup-data:restore"
          : "lookup-data:write";
    return this.records.save(this.valueRecord, {
      recordId: id,
      expectedRowversion: input.expectedRowversion,
      actor: toRecordActor(actor),
      request: meta,
      authorize: (context) => this.authorizeLifecycle(context, permission),
      validate: async ({ transaction }, row) => {
        await this.assertActiveParent(businessTxOf(transaction), row.listId);
        const state = this.repo.lifecycleState(row);
        this.assertTransition("Lookup data value", state, action);
      },
      write: async ({ transaction }, row) => {
        const tx = businessTxOf(transaction);
        const beforeState = this.repo.lifecycleState(row);
        let position: number | null;
        if (action === "activate" || action === "restore") {
          const countActive = await this.repo.countActiveValues(tx, row.listId);
          assertPositionAvailable(countActive);
          position = countActive + 1;
        } else {
          position = null;
          if (beforeState === "active") {
            const from = requiredActivePosition(row);
            await this.shiftActivePositions(
              tx,
              row.listId,
              { min: from + 1 },
              -1,
              actor,
              meta,
              { action, valueId: id },
            );
          }
        }
        const outcome = await this.repo.updateValueRecord(
          tx,
          id,
          { ...this.lifecyclePatch(action, actor), position },
          {
            actorId: actor.userId,
            expectedRowversion: input.expectedRowversion,
          },
        );
        if (outcome.outcome !== "updated") {
          throw new Error(
            "lookup data value rowversion changed under its row lock",
          );
        }
        const updated = outcome.row;
        const afterState = this.repo.lifecycleState(updated);
        const positionChanged = row.position !== updated.position;
        await this.audit.append(
          tx,
          this.tenantId(),
          this.auditEntry(
            `lookup-data.value.${action}d`,
            "lookup_data_value",
            id,
            actor,
            meta,
            {
              changedFields: [
                "state",
                ...(positionChanged ? ["position"] : []),
              ],
              previousValues: {
                state: beforeState,
                ...(positionChanged ? { position: row.position } : {}),
              },
              newValues: {
                state: afterState,
                ...(positionChanged ? { position: updated.position } : {}),
              },
            },
          ),
        );
        return { item: await this.valueDto(tx, updated) };
      },
    });
  }
}
