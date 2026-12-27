import { and, eq, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";

import type { BusinessTx } from "./executor.js";

/**
 * Optimistic-concurrency precondition — spec `02` §10.1's repo half.
 *
 * Update helpers already bump `rowversion = rowversion + 1` on every
 * write. A helper that adopts the precondition additionally accepts an
 * optional `expectedRowversion`: when present the UPDATE's WHERE gains
 * `rowversion = expected`, so check-and-write is one atomic statement
 * inside the caller's (row-locked) transaction. When absent the WHERE
 * is unchanged — per-surface rollout keeps working.
 *
 * The preconditioned form never reports a silent zero-rows: it settles
 * into a {@link PreconditionedUpdateResult} by re-reading the row in
 * the same transaction — missing → `notFound`, present → `conflict`
 * carrying the current row (the api re-serializes it into the 409
 * `current` payload through the endpoint's normal read projection).
 */

/** The precondition a caller passes through from the request body's
 *  `ExpectedRowversion` mixin (`@myofficehrm/contracts`). */
export interface RowversionPrecondition {
  expectedRowversion?: number | undefined;
}

export type PreconditionedUpdateResult<Row> =
  | { outcome: "updated"; row: Row }
  | { outcome: "notFound" }
  /** The row exists but the conditional WHERE did not match. With an
   *  `expectedRowversion` this is the stale-token case; `current` lets
   *  the caller confirm (`current.rowversion !== expected`) and is the
   *  fresh side of the client's three-way merge. */
  | { outcome: "conflict"; current: Row };

/** The WHERE fragment: `[rowversion = expected]` when a precondition is
 *  present, `[]` otherwise — spread into the helper's `and(…)`. */
export function rowversionPredicate(
  column: PgColumn,
  expectedRowversion: number | undefined,
): SQL[] {
  return expectedRowversion === undefined
    ? []
    : [eq(column, expectedRowversion)];
}

/** Settles a conditional UPDATE's `returning()` rows into the typed
 *  outcome; `reread` runs only on zero rows. */
export async function settlePreconditionedUpdate<Row>(
  rows: readonly Row[],
  reread: () => Promise<Row | undefined>,
): Promise<PreconditionedUpdateResult<Row>> {
  const row = rows[0];
  if (row !== undefined) return { outcome: "updated", row };
  const current = await reread();
  return current === undefined
    ? { outcome: "notFound" }
    : { outcome: "conflict", current };
}

/** The standard columns {@link updateGuarded} reads and stamps. */
type GuardedTable = PgTable & {
  id: PgColumn;
  rowversion: PgColumn;
  updatedBy: PgColumn;
  updatedAt: PgColumn;
};

/** A table's writable values minus what the guarded update owns. */
export type GuardedValues<Table extends PgTable> = {
  [
    Column in Exclude<
      keyof Table["$inferInsert"],
      "tenantId" | "id" | "rowversion" | "updatedBy" | "updatedAt"
    >
  ]?: Table["$inferInsert"][Column] | undefined;
};

/**
 * The guarded update for any table with the standard columns: writes
 * `values`, bumps `rowversion` and stamps the writer in one conditional
 * statement. Empty `values` still bump — that is how a child-row write
 * moves its parent's version.
 *
 * NOT for the append-only history tables (compensation records, leave
 * policies, lifecycle events): their rows are corrected by a new row, and
 * `app_runtime` holds UPDATE on one business column each (closing a
 * window, marking an event applied) beside the stamp columns. Any other
 * value passed here is refused by the database at run time, not by the
 * compiler. Those tables keep their dedicated update functions.
 */
export async function updateGuarded<Table extends GuardedTable>(
  tx: BusinessTx,
  table: Table,
  id: string,
  values: GuardedValues<Table>,
  { actorId, expectedRowversion }: RowversionPrecondition & { actorId: string },
): Promise<PreconditionedUpdateResult<Table["$inferSelect"]>> {
  /* Drizzle cannot resolve a generic table's columns, so the row and SET
   * shapes are asserted here — callers stay fully typed. */
  const target: PgTable = table;
  const rows = await tx
    .update(target)
    .set({
      ...values,
      rowversion: sql`${table.rowversion} + 1`,
      updatedBy: actorId,
      updatedAt: new Date(),
    } as Record<string, unknown>)
    .where(
      and(
        eq(table.id, id),
        ...rowversionPredicate(table.rowversion, expectedRowversion),
      ),
    )
    .returning();
  return settlePreconditionedUpdate(
    rows as Table["$inferSelect"][],
    async () => {
      const [current] = await tx.select().from(target).where(eq(table.id, id));
      return current as Table["$inferSelect"] | undefined;
    },
  );
}
