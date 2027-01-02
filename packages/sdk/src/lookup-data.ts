import type {
  LookupDataChildOptionsResult,
  LookupDataLifecycleState,
  LookupDataOptionsResult,
} from "@myofficehrm/contracts";

/**
 * Lookup Data module-consumption contract — spec `02` §14.1 (D27).
 *
 * This file is deliberately framework-independent: no NestJS, Drizzle,
 * `apps/api`, `packages/db/business`, repository, table, transaction, or
 * executor type appears here. A host-supplied implementation is already
 * tenant-bound, so the interface accepts no tenant id and offers no way
 * to switch tenants. Its surface is read-only; central list/value
 * administration remains platform-owned through the authenticated APIs.
 */
export type {
  LookupDataChildOptionsResult,
  LookupDataLifecycleState,
  LookupDataOptionsResult,
} from "@myofficehrm/contracts";

/** A retained value resolved for a stored reference — including inactive
 *  and archived rows, so historical reads remain legible after lifecycle
 *  transitions. `selectable` is true only while both the list and value
 *  are active/non-archived. */
export interface LookupDataValueView {
  id: string;
  listCode: string;
  label: string;
  /** Dense rank while active; null on retained inactive/archived rows. */
  position: number | null;
  listState: LookupDataLifecycleState;
  valueState: LookupDataLifecycleState;
  selectable: boolean;
}

/** Machine-readable write-validation failure. `id` echoes the caller's
 *  input value, including malformed input, so failures preserve client
 *  field correlation without implementation details. */
export interface LookupDataValidationFailure {
  id: string;
  reason: "malformed" | "missing" | "wrong-list" | "not-selectable";
}

export interface LookupDataValidationResult {
  valid: boolean;
  failures: readonly LookupDataValidationFailure[];
}

/** The supported in-process backend-module Lookup Data service contract. */
export interface LookupDataReader {
  /** Currently selectable options for one list. Unknown lists reject;
   *  inactive/archived lists resolve successfully with empty items. */
  getOptions(listCode: string): Promise<LookupDataOptionsResult>;

  /** Options reached through a parent list's configured child list. The
   *  dependent path is selectable only when parent AND child are both
   *  active/non-archived; the child remains independently available
   *  through {@link getOptions}. */
  getChildOptions(
    parentListCode: string,
  ): Promise<LookupDataChildOptionsResult>;

  /** Validates ids as currently selectable members of `listCode`.
   *  Input order is preserved in `failures`; duplicates are not failure
   *  cases by themselves. */
  validateSelectableValues(
    listCode: string,
    ids: readonly string[],
  ): Promise<LookupDataValidationResult>;

  /** Resolves stored value ids in input order, returning null for a
   *  missing or cross-tenant-invisible id. Inactive and archived values
   *  resolve with their lifecycle/selectability metadata. */
  resolveValues(
    ids: readonly string[],
  ): Promise<readonly (LookupDataValueView | null)[]>;
}
