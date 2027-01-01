import {
  and,
  asc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { lookupDataLists, lookupDataValues } from "./schema.js";
import {
  updateGuarded,
  type PreconditionedUpdateResult,
  type RowversionPrecondition,
} from "./precondition.js";

/**
 * D27 Lookup Data query primitives (`03` §8) — tenant scope is RLS, so
 * lookup predicates name business keys only. The tables are small bounded
 * configuration atoms, but list reads still keyset-paginate; runtime
 * option reads filter to currently selectable rows only.
 */
export type LookupDataListRow = typeof lookupDataLists.$inferSelect;
export type LookupDataValueRow = typeof lookupDataValues.$inferSelect;

export type LookupDataLifecycleState = "active" | "inactive" | "archived";

/** D27 lifecycle projection — `deleted_at` dominates; `purged_at` is
 *  reserved metadata with no runtime surface. */
export function lookupDataLifecycleState(row: {
  active: boolean;
  deletedAt: Date | null;
}): LookupDataLifecycleState {
  if (row.deletedAt !== null) return "archived";
  return row.active ? "active" : "inactive";
}

/** ILIKE pattern for a user-typed substring — wildcards are data. */
function containsPattern(raw: string): string {
  return "%" + raw.replace(/[\\%_]/g, (character) => `\\${character}`) + "%";
}

function listStateFilter(
  state: LookupDataLifecycleState | undefined,
): SQL | undefined {
  if (state === "active") {
    return and(
      eq(lookupDataLists.active, true),
      isNull(lookupDataLists.deletedAt),
    );
  }
  if (state === "inactive") {
    return and(
      eq(lookupDataLists.active, false),
      isNull(lookupDataLists.deletedAt),
    );
  }
  if (state === "archived")
    return sql`${lookupDataLists.deletedAt} IS NOT NULL`;
  return undefined;
}

function valueStateFilter(
  state: LookupDataLifecycleState | undefined,
): SQL | undefined {
  if (state === "active") {
    return and(
      eq(lookupDataValues.active, true),
      isNull(lookupDataValues.deletedAt),
    );
  }
  if (state === "inactive") {
    return and(
      eq(lookupDataValues.active, false),
      isNull(lookupDataValues.deletedAt),
    );
  }
  if (state === "archived")
    return sql`${lookupDataValues.deletedAt} IS NOT NULL`;
  return undefined;
}

export interface LookupDataListListQuery {
  state?: LookupDataLifecycleState | undefined;
  /** Substring across code/name/description/module. */
  search?: string | undefined;
  /** Exact administration classification; absent = All. */
  module?: string | undefined;
  limit: number;
  after?: { name: string; id: string } | undefined;
}

/** Administration list — `name,id` keyset order. State filters are the
 *  derived lifecycle states, never raw `active` alone. */
export async function listLookupDataLists(
  tx: BusinessTx,
  query: LookupDataListListQuery,
): Promise<LookupDataListRow[]> {
  const pattern =
    query.search === undefined || query.search.trim() === ""
      ? undefined
      : containsPattern(query.search.trim());
  return tx
    .select()
    .from(lookupDataLists)
    .where(
      and(
        listStateFilter(query.state),
        query.module === undefined
          ? undefined
          : eq(lookupDataLists.module, query.module),
        pattern === undefined
          ? undefined
          : or(
              ilike(lookupDataLists.code, pattern),
              ilike(lookupDataLists.name, pattern),
              ilike(lookupDataLists.description, pattern),
              ilike(lookupDataLists.module, pattern),
            ),
        query.after === undefined
          ? undefined
          : sql`(${lookupDataLists.name}, ${lookupDataLists.id}) > (${query.after.name}, ${query.after.id}::uuid)`,
      ),
    )
    .orderBy(asc(lookupDataLists.name), asc(lookupDataLists.id))
    .limit(query.limit);
}

/** Distinct non-null administration classifications in the tenant. This
 *  deliberately ignores the list-page filters: a selected module must not
 *  make the tenant's other custom classifications disappear from the filter
 *  vocabulary. */
export async function listLookupDataModules(tx: BusinessTx): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ module: lookupDataLists.module })
    .from(lookupDataLists)
    .where(isNotNull(lookupDataLists.module))
    .orderBy(asc(lookupDataLists.module));
  return rows.flatMap((row) => (row.module === null ? [] : [row.module]));
}

export interface LookupDataValueListQuery {
  listId: string;
  state?: LookupDataLifecycleState | undefined;
  /** Case-insensitive label substring; absent = All. */
  search?: string | undefined;
  limit: number;
  after?: { position: number | null; label: string; id: string } | undefined;
}

/** Lexicographic keyset for `position ASC NULLS LAST, label, id`. Plain row
 *  comparison cannot express the null boundary: inactive/archived rows sort
 *  after every non-null position, while within the NULL rank only label/id
 *  advance the cursor. */
function valueCursorPredicate(after: {
  position: number | null;
  label: string;
  id: string;
}): SQL {
  if (after.position === null) {
    return sql`(${lookupDataValues.position} IS NULL AND (${lookupDataValues.label}, ${lookupDataValues.id}) > (${after.label}, ${after.id}::uuid))`;
  }
  return sql`((${lookupDataValues.position} IS NULL) OR ((${lookupDataValues.position}, ${lookupDataValues.label}, ${lookupDataValues.id}) > (${after.position}, ${after.label}, ${after.id}::uuid)))`;
}

function valueListFilters(query: {
  listId: string;
  state?: LookupDataLifecycleState | undefined;
  search?: string | undefined;
}): SQL[] {
  const pattern =
    query.search === undefined || query.search.trim() === ""
      ? undefined
      : containsPattern(query.search.trim());
  const state = valueStateFilter(query.state);
  return [
    eq(lookupDataValues.listId, query.listId),
    ...(state === undefined ? [] : [state]),
    ...(pattern === undefined ? [] : [ilike(lookupDataValues.label, pattern)]),
  ];
}

/** Administration values — `position NULLS LAST`, then label/id. Active rows
 *  hold the dense ranks; inactive/archived rows sort together at the end by
 *  label/id. */
export async function listLookupDataValues(
  tx: BusinessTx,
  query: LookupDataValueListQuery,
): Promise<LookupDataValueRow[]> {
  return tx
    .select()
    .from(lookupDataValues)
    .where(
      and(
        ...valueListFilters(query),
        query.after === undefined
          ? undefined
          : valueCursorPredicate(query.after),
      ),
    )
    .orderBy(
      sql`${lookupDataValues.position} ASC NULLS LAST`,
      asc(lookupDataValues.label),
      asc(lookupDataValues.id),
    )
    .limit(query.limit);
}

/** Total rows in the same filtered administration set, independent of the
 *  page cursor/limit. Administration uses the `state=active&limit=1` form as
 *  its bounded whole-list dense-rank count. */
export async function countLookupDataValues(
  tx: BusinessTx,
  query: {
    listId: string;
    state?: LookupDataLifecycleState | undefined;
    search?: string | undefined;
  },
): Promise<number> {
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(lookupDataValues)
    .where(and(...valueListFilters(query)));
  return rows[0]?.count ?? 0;
}

/** Count of currently active/non-archived values — the dense ranks are
 *  exactly `1..this count` under the service invariant. */
export async function countActiveLookupDataValues(
  tx: BusinessTx,
  listId: string,
): Promise<number> {
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(lookupDataValues)
    .where(
      and(
        eq(lookupDataValues.listId, listId),
        eq(lookupDataValues.active, true),
        isNull(lookupDataValues.deletedAt),
      ),
    );
  return rows[0]?.count ?? 0;
}

/** Active rows in an inclusive position range, row-locked in rank/id order
 *  for one dense-rank rewrite under the caller's parent-list lock. */
export async function listActiveLookupDataValuesInPositionRangeForUpdate(
  tx: BusinessTx,
  listId: string,
  range: { min?: number | undefined; max?: number | undefined },
): Promise<LookupDataValueRow[]> {
  return tx
    .select()
    .from(lookupDataValues)
    .where(
      and(
        eq(lookupDataValues.listId, listId),
        eq(lookupDataValues.active, true),
        isNull(lookupDataValues.deletedAt),
        isNotNull(lookupDataValues.position),
        range.min === undefined
          ? undefined
          : gte(lookupDataValues.position, range.min),
        range.max === undefined
          ? undefined
          : lte(lookupDataValues.position, range.max),
      ),
    )
    .orderBy(asc(lookupDataValues.position), asc(lookupDataValues.id))
    .for("update");
}

/** Runtime selection rows for a list already proven active: active and
 *  non-archived only, ordered exactly as the wire contract promises. */
export async function listSelectableLookupDataValues(
  tx: BusinessTx,
  listId: string,
): Promise<LookupDataValueRow[]> {
  return tx
    .select()
    .from(lookupDataValues)
    .where(
      and(
        eq(lookupDataValues.listId, listId),
        eq(lookupDataValues.active, true),
        isNull(lookupDataValues.deletedAt),
      ),
    )
    .orderBy(
      sql`${lookupDataValues.position} ASC NULLS LAST`,
      asc(lookupDataValues.label),
      asc(lookupDataValues.id),
    );
}

export async function findLookupDataListById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<LookupDataListRow | undefined> {
  const q = tx
    .select()
    .from(lookupDataLists)
    .where(eq(lookupDataLists.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** Exact business-code lookup — codes are immutable uppercase snake. */
export async function findLookupDataListByCode(
  tx: BusinessTx,
  code: string,
  forUpdate = false,
): Promise<LookupDataListRow | undefined> {
  const q = tx
    .select()
    .from(lookupDataLists)
    .where(eq(lookupDataLists.code, code))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** All-states normalized-code lookup — create dedupe, seed convergence,
 *  and the friendly unique-conflict translation. */
export async function findLookupDataListByNormalizedCode(
  tx: BusinessTx,
  codeNormalized: string,
): Promise<LookupDataListRow | undefined> {
  const rows = await tx
    .select()
    .from(lookupDataLists)
    .where(eq(lookupDataLists.codeNormalized, codeNormalized))
    .limit(1);
  return rows[0];
}

export async function findLookupDataListByIdempotencyKey(
  tx: BusinessTx,
  key: string,
): Promise<LookupDataListRow | undefined> {
  const rows = await tx
    .select()
    .from(lookupDataLists)
    .where(eq(lookupDataLists.idempotencyKey, key))
    .limit(1);
  return rows[0];
}

export async function findLookupDataValueById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<LookupDataValueRow | undefined> {
  const q = tx
    .select()
    .from(lookupDataValues)
    .where(eq(lookupDataValues.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** All-states normalized-label lookup inside one list. The forever-unique
 *  means this is at most one holder. */
export async function findLookupDataValueByNormalizedLabel(
  tx: BusinessTx,
  listId: string,
  labelNormalized: string,
): Promise<LookupDataValueRow | undefined> {
  const rows = await tx
    .select()
    .from(lookupDataValues)
    .where(
      and(
        eq(lookupDataValues.listId, listId),
        eq(lookupDataValues.labelNormalized, labelNormalized),
      ),
    )
    .limit(1);
  return rows[0];
}

export async function findLookupDataValueByIdempotencyKey(
  tx: BusinessTx,
  key: string,
): Promise<LookupDataValueRow | undefined> {
  const rows = await tx
    .select()
    .from(lookupDataValues)
    .where(eq(lookupDataValues.idempotencyKey, key))
    .limit(1);
  return rows[0];
}

export interface LookupDataValueWithList {
  value: LookupDataValueRow;
  list: LookupDataListRow;
}

/** Batch resolution for stored references — all lifecycle states, then
 *  callers restore input order. RLS makes cross-tenant ids absent. */
export async function findLookupDataValuesWithListsByIds(
  tx: BusinessTx,
  ids: readonly string[],
): Promise<LookupDataValueWithList[]> {
  if (ids.length === 0) return [];
  const rows = await tx
    .select({ value: lookupDataValues, list: lookupDataLists })
    .from(lookupDataValues)
    .innerJoin(
      lookupDataLists,
      and(
        eq(lookupDataLists.tenantId, lookupDataValues.tenantId),
        eq(lookupDataLists.id, lookupDataValues.listId),
      ),
    )
    .where(inArray(lookupDataValues.id, [...ids]));
  return rows;
}

export async function findLookupDataValueWithListById(
  tx: BusinessTx,
  id: string,
): Promise<LookupDataValueWithList | undefined> {
  const rows = await findLookupDataValuesWithListsByIds(tx, [id]);
  return rows[0];
}

/** Serialize create/rename competition over normalized label namespaces
 *  (and create idempotency keys). PostgreSQL unique violations abort the
 *  transaction, so the lock makes the service's preflight authoritative. */
export async function lockLookupDataNamespaces(
  tx: BusinessTx,
  tenantId: string,
  names: readonly string[],
): Promise<void> {
  for (const name of [...new Set(names)].sort()) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${tenantId + "|lookup-data|" + name}, 0))`,
    );
  }
}

export interface InsertLookupDataListInput {
  id?: string | undefined;
  code: string;
  name: string;
  description?: string | null | undefined;
  module?: string | null | undefined;
  childCode?: string | null | undefined;
  isBuiltin?: boolean | undefined;
  active?: boolean | undefined;
  idempotencyKey?: string | undefined;
  idempotencyFingerprint?: string | undefined;
  createdBy?: string | null | undefined;
}

/** Strict insert — API creates preflight uniqueness and translate the
 *  final database backstop; provisioning uses the ensure variant below. */
export async function insertLookupDataList(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLookupDataListInput,
): Promise<LookupDataListRow> {
  const rows = await tx
    .insert(lookupDataLists)
    .values({
      ...(input.id === undefined ? {} : { id: input.id }),
      tenantId,
      code: input.code,
      name: input.name,
      description: input.description ?? null,
      module: input.module ?? null,
      childCode: input.childCode ?? null,
      isBuiltin: input.isBuiltin ?? false,
      active: input.active ?? true,
      idempotencyKey: input.idempotencyKey ?? null,
      idempotencyFingerprint: input.idempotencyFingerprint ?? null,
      createdBy: input.createdBy ?? null,
    })
    .returning();
  const row = rows[0];
  if (row === undefined)
    throw new Error("lookup_data_lists insert returned no row");
  return row;
}

/** Insert-if-absent by the fixed seed id. This is deliberately not an
 *  upsert: seed refresh never reactivates, restores, renames, or reorders
 *  administrator-managed rows. */
export async function ensureLookupDataList(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLookupDataListInput & { id: string },
): Promise<LookupDataListRow> {
  const inserted = await tx
    .insert(lookupDataLists)
    .values({
      id: input.id,
      tenantId,
      code: input.code,
      name: input.name,
      description: input.description ?? null,
      module: input.module ?? null,
      childCode: input.childCode ?? null,
      isBuiltin: input.isBuiltin ?? false,
      active: input.active ?? true,
      idempotencyKey: null,
      idempotencyFingerprint: null,
      createdBy: input.createdBy ?? null,
    })
    .onConflictDoNothing({
      target: [lookupDataLists.tenantId, lookupDataLists.id],
    })
    .returning();
  if (inserted[0] !== undefined) return inserted[0];
  const existing = await findLookupDataListById(tx, input.id);
  if (existing === undefined) {
    throw new Error(
      "ensureLookupDataList: conflict row not found after insert",
    );
  }
  return existing;
}

export interface InsertLookupDataValueInput {
  id?: string | undefined;
  listId: string;
  label: string;
  position: number | null;
  isSeeded?: boolean | undefined;
  active?: boolean | undefined;
  idempotencyKey?: string | undefined;
  idempotencyFingerprint?: string | undefined;
  createdBy?: string | null | undefined;
}

export async function insertLookupDataValue(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLookupDataValueInput,
): Promise<LookupDataValueRow> {
  const rows = await tx
    .insert(lookupDataValues)
    .values({
      ...(input.id === undefined ? {} : { id: input.id }),
      tenantId,
      listId: input.listId,
      label: input.label,
      position: input.position,
      isSeeded: input.isSeeded ?? false,
      active: input.active ?? true,
      idempotencyKey: input.idempotencyKey ?? null,
      idempotencyFingerprint: input.idempotencyFingerprint ?? null,
      createdBy: input.createdBy ?? null,
    })
    .returning();
  const row = rows[0];
  if (row === undefined)
    throw new Error("lookup_data_values insert returned no row");
  return row;
}

/** Fixed-id seed convergence — a renamed, deactivated, or archived value
 *  at the seed id exists and is left exactly as the administrator put it. */
export async function ensureLookupDataValue(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLookupDataValueInput & { id: string },
): Promise<LookupDataValueRow> {
  const inserted = await tx
    .insert(lookupDataValues)
    .values({
      id: input.id,
      tenantId,
      listId: input.listId,
      label: input.label,
      position: input.position,
      isSeeded: input.isSeeded ?? false,
      active: input.active ?? true,
      idempotencyKey: null,
      idempotencyFingerprint: null,
      createdBy: input.createdBy ?? null,
    })
    .onConflictDoNothing({
      target: [lookupDataValues.tenantId, lookupDataValues.id],
    })
    .returning();
  if (inserted[0] !== undefined) return inserted[0];
  const existing = await findLookupDataValueById(tx, input.id);
  if (existing === undefined) {
    throw new Error(
      "ensureLookupDataValue: conflict row not found after insert",
    );
  }
  return existing;
}

export interface UpdateLookupDataListPatch {
  name?: string | undefined;
  description?: string | null | undefined;
  module?: string | null | undefined;
  childCode?: string | null | undefined;
  active?: boolean | undefined;
  deletedAt?: Date | null | undefined;
  deletedBy?: string | null | undefined;
}

/** §10.1 guarded list write — the patch excludes immutable `code` and
 *  provisioning provenance by construction. */
export function updateLookupDataListRecord(
  tx: BusinessTx,
  id: string,
  patch: UpdateLookupDataListPatch,
  write: RowversionPrecondition & { actorId: string },
): Promise<PreconditionedUpdateResult<LookupDataListRow>> {
  return updateGuarded(tx, lookupDataLists, id, patch, write);
}

export interface UpdateLookupDataValuePatch {
  label?: string | undefined;
  position?: number | null | undefined;
  active?: boolean | undefined;
  deletedAt?: Date | null | undefined;
  deletedBy?: string | null | undefined;
}

/** §10.1 guarded value write. */
export function updateLookupDataValueRecord(
  tx: BusinessTx,
  id: string,
  patch: UpdateLookupDataValuePatch,
  write: RowversionPrecondition & { actorId: string },
): Promise<PreconditionedUpdateResult<LookupDataValueRow>> {
  return updateGuarded(tx, lookupDataValues, id, patch, write);
}
