import { eq, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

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
