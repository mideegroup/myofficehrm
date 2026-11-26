import { permissionDenied } from "./errors.js";
import type { AuthPrincipal } from "./principal.js";

/**
 * The `03` §9 field-group registry + the §8.3 default grant matrix —
 * P2-T8's shared mechanism: ONE place every group-gated surface rides
 * (the employee DTO, the §6 row set, the documents surface), not
 * per-entity copies.
 *
 * Semantics (§8.2): groups gate COLUMNS, never routes — a readable row
 * never 403s for a field miss; the field is just omitted. On write a
 * missing group key is `PERMISSION_DENIED` (hard deny, never a silent
 * drop). `team:read` widens WHICH rows, never WHICH fields — group
 * access still requires the group's own key (or the §8.3 self column
 * on the actor's OWN record).
 *
 * The matrix is executable spec: `GRANT_MATRIX` is the load-bearing
 * constant the seeds and the DB-gated spec assert against row-by-row.
 */

export type FieldGroup =
  "identity" | "notes" | "compensation" | "financial" | "documents";

/** The group's `read`/`write` keys (plus `documents`' extra
 *  `download` issuance key — §8.1). */
export const FIELD_GROUP_KEYS: Record<
  FieldGroup,
  { read: string; write: string; extra: readonly string[] }
> = {
  compensation: {
    read: "compensation:read",
    write: "compensation:write",
    extra: [],
  },
  financial: { read: "financial:read", write: "financial:write", extra: [] },
  identity: { read: "identity:read", write: "identity:write", extra: [] },
  documents: {
    read: "documents:read",
    write: "documents:write",
    extra: ["documents:download"],
  },
  notes: { read: "notes:read", write: "notes:write", extra: [] },
};

export const FIELD_GROUPS = Object.keys(FIELD_GROUP_KEYS) as FieldGroup[];

/**
 * §8.3's matrix cell — action codes; a `read:<qualifier>` code carries
 * the self-column qualifier (`masked` → the surface masks;
 * `non-sensitive` → sensitive-class rows stay withheld from self).
 * `subtree` on a manager `read` means the `team:read` reporting-
 * subtree row set.
 */
export type MatrixAction =
  | "read"
  | "read:subtree"
  | "read:masked"
  | "read:non-sensitive"
  | "write"
  | "create"
  | "import"
  | "delete"
  | "download"
  | "download:non-sensitive"
  | "write:submittable";

export interface GrantMatrixRow {
  surface:
    | "base"
    | "org"
    | "compensation"
    | "financial"
    | "identity"
    | "documents"
    | "notes";
  /** The permission keys that operate the surface (base/org aren't
   *  §9 groups — `base` is the non-grouped employee + §6 row set). */
  keys: { read: string; write: string };
  admin: readonly MatrixAction[];
  manager: readonly MatrixAction[];
  self: readonly MatrixAction[];
}

/**
 * employee-core §8.3 — the default admin/manager/self × surface grant
 * matrix, EXECUTABLE: the seeded `manager` role's keys are asserted
 * against this (row `base`/`org` → `team:read` + `org:read`), the self
 * column drives `selfGroupRead`, and the DB-gated spec walks it
 * row-by-row. Qualifiers: manager `read:subtree` = `team:read`-scoped
 * rows; self `read:masked` = the surface returns the field masked;
 * self `read:non-sensitive`/`download:non-sensitive` = sensitive-class
 * rows never leave for the self column; `write:submittable` = the
 * employeeSubmittable document types only.
 */
export const GRANT_MATRIX: readonly GrantMatrixRow[] = [
  {
    surface: "base",
    keys: { read: "employee:read", write: "employee:write" },
    admin: ["read", "write", "create", "import", "delete"],
    manager: ["read:subtree"],
    self: ["read"],
  },
  {
    surface: "org",
    keys: { read: "org:read", write: "org:write" },
    admin: ["read", "write"],
    manager: ["read"],
    self: ["read"],
  },
  {
    surface: "compensation",
    keys: FIELD_GROUP_KEYS.compensation,
    admin: ["read", "write"],
    manager: [],
    self: ["read"],
  },
  {
    surface: "financial",
    keys: FIELD_GROUP_KEYS.financial,
    admin: ["read", "write"],
    manager: [],
    self: ["read:masked"],
  },
  {
    surface: "identity",
    keys: FIELD_GROUP_KEYS.identity,
    admin: ["read", "write"],
    manager: [],
    self: ["read"],
  },
  {
    surface: "documents",
    keys: FIELD_GROUP_KEYS.documents,
    admin: ["read", "write", "download"],
    manager: [],
    self: ["read:non-sensitive", "download:non-sensitive", "write:submittable"],
  },
  {
    surface: "notes",
    keys: FIELD_GROUP_KEYS.notes,
    admin: ["read", "write"],
    manager: [],
    self: [],
  },
];

/** The matrix row for a field group (every group is a surface). */
export function matrixRow(group: FieldGroup): GrantMatrixRow {
  const row = GRANT_MATRIX.find((r) => r.surface === group);
  if (row === undefined) throw new Error(`no matrix row for ${group}`);
  return row;
}

/**
 * §8.3's self column — what a linked user may READ on their OWN record
 * without holding the group key: `identity`/`compensation` → yes;
 * `financial` → yes (the surface masks); `documents` → non-sensitive
 * only; `notes` → never (notes are about the employee, not for them).
 * Self-WRITE never exists in Phase 2 — grouped self-edits ride the
 * Phase-3 approval-gated PATCH.
 */
export function selfGroupRead(
  group: FieldGroup,
  opts?: { sensitive?: boolean },
): boolean {
  const cell = matrixRow(group).self;
  if (cell.includes("read")) return true;
  if (cell.includes("read:masked")) return true;
  if (cell.includes("read:non-sensitive")) return opts?.sensitive !== true;
  return false;
}

/**
 * §8.3's self column for `download` — own non-sensitive documents only.
 */
export function selfGroupDownload(
  group: FieldGroup,
  opts?: { sensitive?: boolean },
): boolean {
  const cell = matrixRow(group).self;
  if (cell.includes("download")) return true;
  if (cell.includes("download:non-sensitive")) {
    return opts?.sensitive !== true;
  }
  return false;
}

/** §8.2's read rule in its simplest form: the flat key, or the self
 *  column on the actor's own record. The row-scope-bounded variant is
 *  `scopeCoversGroup*` on the resolved `EmployeeScope` — services use
 *  that; this is for self/other surfaces without an employee row. */
export function holdsGroupRead(
  actor: AuthPrincipal,
  group: FieldGroup,
): boolean {
  return actor.permissions.has(FIELD_GROUP_KEYS[group].read);
}

export function holdsGroupWrite(
  actor: AuthPrincipal,
  group: FieldGroup,
): boolean {
  return actor.permissions.has(FIELD_GROUP_KEYS[group].write);
}

/** §8.2's write rule — a missing group key is a hard deny. */
export function assertGroupWrite(
  actor: AuthPrincipal,
  group: FieldGroup,
): void {
  if (!holdsGroupWrite(actor, group)) {
    throw permissionDenied([FIELD_GROUP_KEYS[group].write]);
  }
}

/**
 * Omit-on-read: the dto minus the fields the caller already decided
 * are denied. The service computes `denied` from the group registry —
 * this helper stays dumb (a readable row never throws here).
 */
export function omitFields<T extends Record<string, unknown>>(
  dto: T,
  denied: readonly (keyof T & string)[],
): T {
  if (denied.length === 0) return dto;
  const out = { ...dto };
  for (const field of denied) {
    delete out[field];
  }
  return out;
}
