import {
  and,
  asc,
  count,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
  type Column,
  type SQL,
} from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import type { LifecyclePatch, OrgView, Patch } from "./org-queries.js";
import {
  leaveAdjustments,
  leaveBalances,
  leaveEntitlements,
  leavePolicies,
  leaveRequests,
  leaveTypes,
} from "./schema.js";

/**
 * leave.md §2 LeaveType (P3-T1) — the tenant's leave catalog. The P3-T1
 * surface is deliberately narrow: the provisioning seed's ensure pass
 * (§2.1 starter types) + the lookups it composes. The write/service
 * surface lands with P3-T2+.
 *
 * The catalog's key difference from `employee-catalog-queries.ts`: the
 * `(tenant_id, code_normalized)` unique is FOREVER, not live-partial
 * (§2.1/§10 — an archived type still reserves its code). So the ensure
 * pass targets the code across ALL visibility states: a tenant that
 * archived a starter type keeps it archived — re-seed returns the
 * archived row, never resurrects it (unlike the qualification-type
 * live-namespace semantics where archive releases the name).
 */

export type LeaveTypeRow = typeof leaveTypes.$inferSelect;

/** §7.1's subject-registry vocabulary — `workflow_instances.
 *  subject_type` for a leave_request-bound instance. Shared between
 *  the mint (P3-T5's write paths) and the erasure collector: a writer
 *  using any other literal produces instances erasure never finds. */
export const SUBJECT_TYPE_LEAVE_REQUEST = "leaveRequest" as const;
/** §7.1's `type` vocabulary (dotted) — deliberately DISTINCT from the
 *  camelCase subject registry above; the two read alike and are easy
 *  to confuse at write time. */
export const WORKFLOW_TYPE_LEAVE_REQUEST = "leave.request" as const;

/** The generated column's normalization rule, mirrored for WHERE
 *  clauses: `upper(btrim(code))` — uppercase after whitespace trim. */
export function normalizeLeaveTypeCode(code: string): string {
  return code.trim().toUpperCase();
}

/** Catalog list — all visibility states; callers partition
 *  live/archived themselves (the forever-code unique means state is
 *  the only partition, never namespace). */
export async function listLeaveTypes(tx: BusinessTx): Promise<LeaveTypeRow[]> {
  return tx.select().from(leaveTypes).orderBy(asc(leaveTypes.codeNormalized));
}

/** P3-T6 — the accrual sweep's type work set: LIVE types (`active AND
 *  deletedAt IS NULL`, §2.1's new-reference posture) owning ≥1 live
 *  accruing policy window (`accrualFrequency <> 'none'` — the
 *  biconditional CHECK guarantees the rate exists). Which windows
 *  actually contribute is the per-point question the sweep answers. */
export async function listAccruingLeaveTypes(
  tx: BusinessTx,
): Promise<LeaveTypeRow[]> {
  const accruing = tx
    .select({ leaveTypeId: leavePolicies.leaveTypeId })
    .from(leavePolicies)
    .where(
      and(
        ne(leavePolicies.accrualFrequency, "none"),
        isNull(leavePolicies.deletedAt),
        isNull(leavePolicies.purgedAt),
      ),
    );
  return tx
    .select()
    .from(leaveTypes)
    .where(
      and(
        eq(leaveTypes.active, true),
        isNull(leaveTypes.deletedAt),
        isNull(leaveTypes.purgedAt),
        inArray(leaveTypes.id, accruing),
      ),
    )
    .orderBy(asc(leaveTypes.codeNormalized));
}

export async function findLeaveTypeById(
  tx: BusinessTx,
  id: string,
): Promise<LeaveTypeRow | undefined> {
  const rows = await tx
    .select()
    .from(leaveTypes)
    .where(eq(leaveTypes.id, id))
    .limit(1);
  return rows[0];
}

/** All-states lookup by the forever-reserved normalized code — the
 *  ensure pass's converge leg: an ARCHIVED (or purged) starter type
 *  still owns its code, so the lookup sees every lifecycle state. */
export async function findLeaveTypeByCodeNormalized(
  tx: BusinessTx,
  codeNormalized: string,
): Promise<LeaveTypeRow | undefined> {
  const rows = await tx
    .select()
    .from(leaveTypes)
    .where(eq(leaveTypes.codeNormalized, codeNormalized))
    .limit(1);
  return rows[0];
}

export interface InsertLeaveTypeInput {
  code: string;
  name: string;
  paid?: boolean | undefined;
  color?: string | null | undefined;
  requiresAttachment?: boolean | undefined;
  allowHalfDay?: boolean | undefined;
  allowNegativeBalance?: boolean | undefined;
  unit?: string | undefined;
  /** Admin create may seed an initially-inactive type (§2.1's flag —
   *  still deactivating nothing since nothing references it yet); the
   *  provisioning ensure never passes it → default true. */
  active?: boolean | undefined;
  createdBy?: string | null | undefined;
}

/** `convergeOnConflict` — the seed-ensure semantic (default): swallow a
 *  code collision and return the existing row. The ADMIN create passes
 *  `false`: its pre-check already read the all-states holder set, and a
 *  residual race must surface the 23505 for `LEAVE_TYPE_CODE_IN_USE` —
 *  silently returning a concurrent writer's row would report the wrong
 *  id/createdBy on the winner's behalf. */
export async function insertLeaveType(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLeaveTypeInput,
  opts?: { convergeOnConflict?: boolean | undefined },
): Promise<LeaveTypeRow> {
  const values = {
    tenantId,
    code: input.code,
    name: input.name,
    paid: input.paid ?? true,
    color: input.color ?? null,
    requiresAttachment: input.requiresAttachment ?? false,
    allowHalfDay: input.allowHalfDay ?? false,
    allowNegativeBalance: input.allowNegativeBalance ?? false,
    unit: input.unit ?? "day",
    createdBy: input.createdBy ?? null,
    active: input.active ?? true,
  };
  if (opts?.convergeOnConflict === false) {
    const rows = await tx.insert(leaveTypes).values(values).returning();
    const row = rows[0];
    if (row === undefined)
      throw new Error("leave_types insert returned no row");
    return row;
  }
  const inserted = await tx
    .insert(leaveTypes)
    .values(values)
    // The code unique is full (NOT partial) — no `where` clause: an
    // archived/purged row still holds the code.
    .onConflictDoNothing({
      target: [leaveTypes.tenantId, leaveTypes.codeNormalized],
    })
    .returning();
  if (inserted[0] !== undefined) return inserted[0];
  const existing = await findLeaveTypeByCodeNormalized(
    tx,
    normalizeLeaveTypeCode(input.code),
  );
  if (existing === undefined) {
    throw new Error("insertLeaveType: conflict row not found after insert");
  }
  return existing;
}

/** Idempotent ensure for the provisioning seed — the §2.1 starter set
 *  converges on the forever-code unique: an archived starter type stays
 *  archived (its code is still held), never resurrected. */
export async function ensureLeaveType(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLeaveTypeInput,
): Promise<LeaveTypeRow> {
  return insertLeaveType(tx, tenantId, input);
}

/** Purge the context tenant's leave types — fixture/retention cleanup
 *  (the `deleteTenantSettings` shape: the pinned tenant context scopes
 *  the delete). */
export async function deleteLeaveTypes(tx: BusinessTx): Promise<void> {
  await tx.delete(leaveTypes);
}

// ── P3-T2 — the admin surface (leave.md §10.1) ───────────────────────
//
// The service-layer halves (`LeaveRepository`/`LeaveService`) compose
// these inside `withTenant()`; RLS scopes every statement. Deliberate
// absences: NO `deleteLeavePolicies` fixture seam — `leave_policies`
// grants `SELECT, INSERT + UPDATE(effective_to, rowversion)` only (§14), so even a
// fixture delete would violate the posture; spec teardown rides the
// owner-tier client (`erasure.ts`'s `connectErasure` — the erase spec's
// own seam). No policy lifecycle ops either — §10.1 mounts the §10
// transition set on `LeaveType` only (a history entity's domain state
// IS its window; the `deleted_at`/`purged_at` columns are structural
// carry-overs nothing can write).

export type LeavePolicyRow = typeof leavePolicies.$inferSelect;

/** §10's view → WHERE mapping (the org-queries builder's local twin —
 *  point-lookups stay UNFILTERED on state per the code-reservation and
 *  transition rules; views partition LIST reads only). */
function lifecycleFilter(
  cols: { deletedAt: Column; purgedAt: Column },
  view: OrgView | undefined,
): SQL | undefined {
  const v = view ?? "list";
  if (v === "archived") {
    return and(isNotNull(cols.deletedAt), isNull(cols.purgedAt));
  }
  if (v === "purged") {
    return and(isNotNull(cols.deletedAt), isNotNull(cols.purgedAt));
  }
  return isNull(cols.deletedAt);
}

function where(...clauses: (SQL | undefined)[]): SQL | undefined {
  const present = clauses.filter((c): c is SQL => c !== undefined);
  if (present.length === 0) return undefined;
  return and(...present);
}

// ── §3.3 eligibility — ONE boolean evaluator for the grammar ─────────

/** The §3.3 grammar shape — all three keys optional; absent/empty
 *  object = no criteria = everyone eligible. */
export interface LeaveEligibilityGrammar {
  legalEntityIds?: string[] | undefined;
  minTenureDays?: number | undefined;
  employmentTypes?: string[] | undefined;
}

/**
 * §3.3's boolean evaluator — the ONE home for the grammar so the
 * submit gate (`assertEligible` → `LEAVE_NOT_ELIGIBLE`) and the
 * accrual sweep's `eligibilityAt(p)` factor can't fork the rules:
 *
 *  - `policy` undefined → `true` (P3-T5's recorded ruling — no live
 *    policy window ⇒ no grammar to fail; eligible by posture);
 *  - `employment` undefined → `false` (P3-T6's ruling — the grammar
 *    qualifies EMPLOYMENTS; with no employment live at the date there
 *    is no subject the criteria could pass, so even an empty grammar
 *    yields ineligible. This is what keeps pre-hire and
 *    post-separation days from accruing under open policies);
 *  - absent/empty grammar + an employment → `true`;
 *  - each PRESENT criterion evaluates against the employment live at
 *    the evaluation date.
 *
 * `employmentTypes` compares normalized `lower(trim)` (§3.3 — the
 * column is free text).
 */
export function isLeaveEligibleAt(
  policy: Pick<LeavePolicyRow, "eligibility"> | undefined,
  employment:
    | {
        legalEntityId: string;
        startDate: string;
        employmentType: string | null;
      }
    | undefined,
  date: string,
): boolean {
  if (policy === undefined) return true;
  if (employment === undefined) return false;
  const grammar = (policy.eligibility ??
    null) as LeaveEligibilityGrammar | null;
  if (grammar === null) return true;
  const entityGate =
    grammar.legalEntityIds !== undefined && grammar.legalEntityIds.length > 0;
  const tenureGate =
    grammar.minTenureDays !== undefined && grammar.minTenureDays > 0;
  const typeGate =
    grammar.employmentTypes !== undefined && grammar.employmentTypes.length > 0;
  if (!entityGate && !tenureGate && !typeGate) return true;
  if (
    entityGate &&
    !grammar.legalEntityIds!.includes(employment.legalEntityId)
  ) {
    return false;
  }
  if (tenureGate) {
    const start = Date.parse(`${employment.startDate}T00:00:00Z`);
    const at = Date.parse(`${date}T00:00:00Z`);
    if (Math.floor((at - start) / 86_400_000) < grammar.minTenureDays!) {
      return false;
    }
  }
  if (typeGate) {
    const held =
      employment.employmentType === null
        ? null
        : employment.employmentType.trim().toLowerCase();
    const allowed = grammar.employmentTypes!.map((t) => t.trim().toLowerCase());
    if (held === null || !allowed.includes(held)) return false;
  }
  return true;
}

// ── LeaveType — admin CRUD + lifecycle writes ────────────────────────

export interface LeaveTypeListOptions {
  /** Rows after this id (keyset on the PK — deterministic page order). */
  cursor?: string | undefined;
  /** Cap — service clamps before calling. */
  limit: number;
  /** active = null → all; true/false → filtered. */
  active?: boolean | undefined;
  /** §10 lifecycle view — defaults to "list". */
  view?: OrgView | undefined;
}

/** The paged list variant — the seed-path `listLeaveTypes` stays
 *  unpaged (the provisioning ensure reads the whole catalog). Id-keyset
 *  like every other admin list. */
export async function listLeaveTypesPage(
  tx: BusinessTx,
  opts: LeaveTypeListOptions,
): Promise<LeaveTypeRow[]> {
  return tx
    .select()
    .from(leaveTypes)
    .where(
      where(
        lifecycleFilter(leaveTypes, opts.view),
        opts.active === undefined
          ? undefined
          : eq(leaveTypes.active, opts.active),
        opts.cursor === undefined ? undefined : gt(leaveTypes.id, opts.cursor),
      ),
    )
    .orderBy(asc(leaveTypes.id))
    .limit(opts.limit);
}

/** §2.1's active-reference rule — the validation helper every write
 *  that REFERENCES a type reuses (P3-T3 entitlements/balances,
 *  P3-T5 requests, eligibility config refs): the type must be
 *  `active AND deletedAt IS NULL`. Point-lookup, not a list — callers
 *  distinguish "missing" (404/validation) from "inactive" themselves
 *  by reading the row when this returns undefined. */
export async function findActiveLeaveTypeById(
  tx: BusinessTx,
  id: string,
): Promise<LeaveTypeRow | undefined> {
  const rows = await tx
    .select()
    .from(leaveTypes)
    .where(
      and(
        eq(leaveTypes.id, id),
        eq(leaveTypes.active, true),
        isNull(leaveTypes.deletedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

/** The FOR UPDATE point-read the PATCH/lifecycle paths lock through —
 *  all-states (the transition engine's `find`). */
export async function findLeaveTypeByIdForUpdate(
  tx: BusinessTx,
  id: string,
): Promise<LeaveTypeRow | undefined> {
  const rows = await tx
    .select()
    .from(leaveTypes)
    .where(eq(leaveTypes.id, id))
    .limit(1)
    .for("update");
  return rows[0];
}

/** The FOR NO KEY UPDATE variant — the reference-validation lock
 *  (P3-T3's ledger writes): blocks archive/delete/state transitions
 *  on the type while a post validates it, but COEXISTS with sibling
 *  reference reads and the implicit FOR KEY SHARE an FK check takes —
 *  FOR UPDATE would serialize ledger posts against each other and
 *  deadlock against reparent-style key-share holds (the eligibility-
 *  lock precedent). */
export async function findLeaveTypeByIdForNoKeyUpdate(
  tx: BusinessTx,
  id: string,
): Promise<LeaveTypeRow | undefined> {
  const rows = await tx
    .select()
    .from(leaveTypes)
    .where(eq(leaveTypes.id, id))
    .limit(1)
    .for("no key update");
  return rows[0];
}

/** Config columns a PATCH may write — `code`/`codeNormalized` are
 *  absent BY TYPE: the code is reserved forever (§10 — immutable after
 *  create), and the generated column can't be written anyway. `unit`
 *  is carried so the service can apply it when unreferenced (the
 *  frozen-axes boundary lives in the service, not the row type). */
export type LeaveTypePatch = Patch<
  Pick<
    InsertLeaveTypeInput,
    | "name"
    | "paid"
    | "color"
    | "requiresAttachment"
    | "allowHalfDay"
    | "allowNegativeBalance"
    | "unit"
  > & { active: boolean }
> &
  LifecyclePatch;

export async function updateLeaveType(
  tx: BusinessTx,
  id: string,
  patch: LeaveTypePatch,
): Promise<LeaveTypeRow | undefined> {
  const rows = await tx
    .update(leaveTypes)
    .set({
      ...patch,
      rowversion: sql`${leaveTypes.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(leaveTypes.id, id))
    .returning();
  return rows[0];
}

/** §10's gated terminal path — the service's zero-reference check runs
 *  first (the RESTRICT backstop would fire on a miss, but the gate is
 *  the domain answer, not an FK violation). */
export async function hardDeleteLeaveType(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(leaveTypes).where(eq(leaveTypes.id, id));
}

// ── LeaveType inbound reference counts (§10 hard-delete gate + the
//    unit-freeze + deactivate warnings) ─────────────────────────────
//
// Lifecycle-unfiltered like the org counters: the RESTRICT FKs don't
// care about visibility state — an archived policy still references
// its type, so the count matches what the FK sees.

export interface LeaveTypeReferenceCount {
  /** The referencing table's domain name — e.g. "leavePolicy". */
  entity: string;
  count: number;
}

export async function countLeavePoliciesByType(
  tx: BusinessTx,
  leaveTypeId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(leavePolicies)
    .where(eq(leavePolicies.leaveTypeId, leaveTypeId));
  return rows[0]?.n ?? 0;
}

export async function countLeaveEntitlementsByType(
  tx: BusinessTx,
  leaveTypeId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(leaveEntitlements)
    .where(eq(leaveEntitlements.leaveTypeId, leaveTypeId));
  return rows[0]?.n ?? 0;
}

export async function countLeaveBalancesByType(
  tx: BusinessTx,
  leaveTypeId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(leaveBalances)
    .where(eq(leaveBalances.leaveTypeId, leaveTypeId));
  return rows[0]?.n ?? 0;
}

export async function countLeaveRequestsByType(
  tx: BusinessTx,
  leaveTypeId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(leaveRequests)
    .where(eq(leaveRequests.leaveTypeId, leaveTypeId));
  return rows[0]?.n ?? 0;
}

export async function countLeaveAdjustmentsByType(
  tx: BusinessTx,
  leaveTypeId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(leaveAdjustments)
    .where(eq(leaveAdjustments.leaveTypeId, leaveTypeId));
  return rows[0]?.n ?? 0;
}

// ── LeavePolicy — window reads + the two grant-shaped writes ─────────

export interface LeavePolicyListOptions {
  /** Cap — service clamps before calling. */
  limit: number;
  leaveTypeId?: string | undefined;
  /** §10 lifecycle view — defaults to "list" (structural: the columns
   *  exist, no route writes them — the partition stays honest if one
   *  ever lands). */
  view?: OrgView | undefined;
  /** Composite keyset on the §10.1 window-ordered default —
   *  `(effective_from, id)` strictly after this pair. */
  after?: { effectiveFrom: string; id: string } | undefined;
}

/** `GET /leave/policies` — window-ordered (`effective_from` then id)
 *  per §10.1; the composite keyset keeps ties deterministic. */
export async function listLeavePoliciesPage(
  tx: BusinessTx,
  opts: LeavePolicyListOptions,
): Promise<LeavePolicyRow[]> {
  return tx
    .select()
    .from(leavePolicies)
    .where(
      where(
        lifecycleFilter(leavePolicies, opts.view),
        opts.leaveTypeId === undefined
          ? undefined
          : eq(leavePolicies.leaveTypeId, opts.leaveTypeId),
        opts.after === undefined
          ? undefined
          : or(
              gt(leavePolicies.effectiveFrom, opts.after.effectiveFrom),
              and(
                eq(leavePolicies.effectiveFrom, opts.after.effectiveFrom),
                gt(leavePolicies.id, opts.after.id),
              ),
            ),
      ),
    )
    .orderBy(asc(leavePolicies.effectiveFrom), asc(leavePolicies.id))
    .limit(opts.limit);
}

/** The WHOLE window set for one type — the §3.1 overlap assertion's
 *  read. Unpaged and lifecycle-unfiltered: every row is a window the
 *  `[effective_from, effective_to)` non-overlap rule counts (a row's
 *  structural visibility columns can't be written anyway — no filter
 *  needed, and a fixture-stamped row still occupies its window). */
export async function listLeavePoliciesByType(
  tx: BusinessTx,
  leaveTypeId: string,
): Promise<LeavePolicyRow[]> {
  return tx
    .select()
    .from(leavePolicies)
    .where(eq(leavePolicies.leaveTypeId, leaveTypeId))
    .orderBy(asc(leavePolicies.effectiveFrom), asc(leavePolicies.id));
}

/** §3.3's eligibility JSONB carries LegalEntity VALUE refs — no FK,
 *  so the org hard-delete gate counts them here (the same posture the
 *  FK RESTRICTs give column refs). Containment on the id-list: rows
 *  without the key answer NULL, never match. */
export async function countLeavePoliciesByLegalEntity(
  tx: BusinessTx,
  legalEntityId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(leavePolicies)
    .where(
      sql`${leavePolicies.eligibility} -> 'legalEntityIds' @> ${JSON.stringify([legalEntityId])}::jsonb`,
    );
  return rows[0]?.n ?? 0;
}

export async function findLeavePolicyById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<LeavePolicyRow | undefined> {
  const q = tx
    .select()
    .from(leavePolicies)
    .where(eq(leavePolicies.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** The FOR NO KEY UPDATE variant — the ledger write's
 *  `sourcePolicyId` validation lock (P3-T3): a window-close PATCH or a
 *  hard delete mid-post serializes instead of leaving a dangling
 *  "live policy" verdict, while sibling reference reads coexist. */
export async function findLeavePolicyByIdForNoKeyUpdate(
  tx: BusinessTx,
  id: string,
): Promise<LeavePolicyRow | undefined> {
  const rows = await tx
    .select()
    .from(leavePolicies)
    .where(eq(leavePolicies.id, id))
    .limit(1)
    .for("no key update");
  return rows[0];
}

export interface InsertLeavePolicyInput {
  leaveTypeId: string;
  name: string;
  /** numeric(10,2) — string like every other numeric column write. */
  accrualRate?: string | null | undefined;
  accrualFrequency?: string | undefined;
  prorationRule?: string | undefined;
  carryoverCap?: string | null | undefined;
  carryoverExpiryMonths?: number | null | undefined;
  eligibility?: unknown;
  effectiveFrom: string;
  effectiveTo?: string | null | undefined;
  createdBy?: string | null | undefined;
}

export async function insertLeavePolicy(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLeavePolicyInput,
): Promise<LeavePolicyRow> {
  const rows = await tx
    .insert(leavePolicies)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined)
    throw new Error("leave_policies insert returned no row");
  return row;
}

/**
 * THE ONLY UPDATE `leave_policies` takes — the §14 column grant's
 * whole purpose: `UPDATE(effective_to, rowversion)`. Two call sites:
 *   1. the §3.1 succession write (POST closes the live predecessor at
 *      the successor's `effective_from`, same tx), and
 *   2. the window-close PATCH (early-close a live window, or reshape a
 *      FUTURE window's end).
 * Legality lives in the service (which rows may close, which edits
 * are §3.1 violations); this seam is deliberately mechanism-only —
 * the narrow grant admits only the window close plus the rowversion and
 * actor-tail bookkeeping.
 */
export async function updateLeavePolicyEffectiveTo(
  tx: BusinessTx,
  id: string,
  effectiveTo: string | null,
  actorId?: string,
): Promise<LeavePolicyRow | undefined> {
  const rows = await tx
    .update(leavePolicies)
    .set({
      rowversion: sql`${leavePolicies.rowversion} + 1`,
      effectiveTo,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(eq(leavePolicies.id, id))
    .returning();
  return rows[0];
}

/**
 * §3.1's serialization point — `pg_advisory_xact_lock(hashtext(
 * tenantId | leaveTypeId))` (the `job-queries.ts` single-key shape,
 * the `acquireDelegationLock` discipline). Transaction-scoped —
 * released on commit/rollback. Two POSTs on the SAME type serialize:
 * the loser's overlap check sees the winner's committed window set;
 * policies of DIFFERENT types never queue against each other.
 */
export async function acquireLeavePolicyLock(
  tx: BusinessTx,
  tenantId: string,
  leaveTypeId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}|${leaveTypeId}`}))`,
  );
}
