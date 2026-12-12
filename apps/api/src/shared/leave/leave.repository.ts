import { Inject, Injectable } from "@nestjs/common";

import {
  acquireLeavePolicyLock,
  countLeaveAdjustmentsByType,
  countLeaveBalancesByType,
  countLeaveEntitlementsByType,
  countLeavePoliciesByLegalEntity,
  countLeavePoliciesByType,
  countLeaveRequestsByType,
  deleteLeaveTypes,
  ensureLeaveBalance,
  findActiveLeaveTypeById,
  findLeaveBalance,
  findLeaveAdjustmentByIdempotencyKey,
  findLeaveEntitlementByIdempotencyKey,
  findLeavePolicyById,
  findLeavePolicyByIdForNoKeyUpdate,
  findLeavePolicyLiveAt,
  findLeaveTypeByCodeNormalized,
  findLeaveTypeById,
  findLeaveTypeByIdForNoKeyUpdate,
  findLeaveTypeByIdForUpdate,
  findLeaveRequestByAttachment,
  findLeaveRequestById,
  findLeaveRequestByIdempotencyKey,
  getTenantSetting,
  hardDeleteLeaveType,
  insertLeaveAdjustment,
  insertLeaveEntitlement,
  insertLeavePolicy,
  insertLeaveRequest,
  insertLeaveType,
  isLeaveEligibleAt,
  leaveLedgerKeyId,
  listAccruingLeaveTypes,
  listApprovedDayRequestsCovering,
  listApprovedLeaveRequestsInRange,
  listHolidayDatesInRange,
  listLeaveAdjustmentsPage,
  listLeaveBalancesByEmployees,
  listLeaveBalancesForPair,
  listLeaveBalancesPage,
  listLeaveBalancesSweep,
  listLeaveBalancesWithCarry,
  listLeaveEntitlementsPage,
  listLeavePoliciesByType,
  listLeavePoliciesLiveAt,
  listLeavePoliciesPage,
  listLeaveRequestsForOverlap,
  listLeaveRequestsPage,
  listLeaveTypes,
  listLeaveTypesByIds,
  listLeaveTypesPage,
  listOpenLeaveRequests,
  listStaleRequestPairs,
  listSubmittedLeaveRequestsBefore,
  normalizeLeaveTypeCode,
  recomputeLeaveBalance,
  sumCarryoverDebits,
  sumCarryoverExpiryAdjustments,
  sumCarryoverExpiryByPeriods,
  sumLeaveAccruedEntitlements,
  sumLeaveCarriedOver,
  sumLeaveCarriedOverByPeriods,
  updateLeavePolicyEffectiveTo,
  updateLeaveRequest,
  updateLeaveType,
  type BusinessTx,
  type ChargeableDay,
  type InsertLeaveAdjustmentInput,
  type InsertLeaveEntitlementInput,
  type InsertLeavePolicyInput,
  type InsertLeaveRequestInput,
  type InsertLeaveTypeInput,
  type LeaveAdjustmentListOptions,
  type LeaveAdjustmentPageRow,
  type LeaveAdjustmentRow,
  type LeaveBalanceKey,
  type LeaveBalanceListOptions,
  type LeaveBalanceRow,
  type LeaveBalanceWithCarryRow,
  type LeaveEligibilityGrammar,
  type LeaveEntitlementListOptions,
  type LeaveEntitlementPageRow,
  type LeaveEntitlementRow,
  type LeavePolicyListOptions,
  type LeavePolicyRow,
  type LeaveRequestListOptions,
  type LeaveRequestRow,
  type LeaveRequestStatus,
  type LeaveTypeListOptions,
  type LeaveTypePatch,
  type LeaveTypeRow,
  type TenantSettingRow,
  type UpdateLeaveRequestPatch,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/**
 * Persistence seam for the leave admin surface (P3-T2, leave.md §§2–3,
 * §10.1) — the `shared/` half of the hrm domain split, same shape as
 * `OrgRepository` (adr/0004 + the element matrix): `hrm/` cannot import
 * `@myofficehrm/db-business`, so query orchestration sits beside the
 * executor while `hrm/leave/` carries the policy — §2's forever-code +
 * frozen-axes rules, §3.1's succession invariants, DTO mapping, audit
 * emission.
 *
 * Every method is tx-parameterized — the service composes ONE
 * `withTenant()` transaction per write (overlap check + window close +
 * insert + audit is a single atomic unit; a per-call repository would
 * split it).
 */
@Injectable()
export class LeaveRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  /** ONE tenant-scoped transaction — the service's unit of work. */
  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.executor.withTenant(this.tenantId(), fn);
  }

  // ── LeaveType ─────────────────────────────────────────────────────

  listLeaveTypesPage(tx: BusinessTx, opts: LeaveTypeListOptions) {
    return listLeaveTypesPage(tx, opts);
  }

  /** Unpaged all-states catalog — the provisioning ensure's read. */
  listLeaveTypes(tx: BusinessTx) {
    return listLeaveTypes(tx);
  }

  findLeaveTypeById(tx: BusinessTx, id: string) {
    return findLeaveTypeById(tx, id);
  }

  /** The FOR UPDATE lock read — PATCH/lifecycle paths. */
  findLeaveTypeByIdForUpdate(tx: BusinessTx, id: string) {
    return findLeaveTypeByIdForUpdate(tx, id);
  }

  /** The FOR NO KEY UPDATE variant — the ledger write's reference
   *  validation lock (see the query for why NKU, not FOR UPDATE). */
  findLeaveTypeByIdForNoKeyUpdate(tx: BusinessTx, id: string) {
    return findLeaveTypeByIdForNoKeyUpdate(tx, id);
  }

  /** §2.1's active-reference helper — `active AND deletedAt IS NULL`;
   *  the seam T3's entitlement/balance writes and T5's request paths
   *  reuse for "does this type accept new references". */
  findActiveLeaveTypeById(tx: BusinessTx, id: string) {
    return findActiveLeaveTypeById(tx, id);
  }

  /** All-states code-holder lookup — the forever-reserved unique means
   *  an archived/purged row still owns its normalized code. */
  findLeaveTypeByCodeNormalized(tx: BusinessTx, codeNormalized: string) {
    return findLeaveTypeByCodeNormalized(tx, codeNormalized);
  }

  normalizeLeaveTypeCode(code: string) {
    return normalizeLeaveTypeCode(code);
  }

  /** `convergeOnConflict: false` — the admin create's strict leg: the
   *  service pre-checks the all-states holder set; a residual race
   *  must surface 23505 (→ `LEAVE_TYPE_CODE_IN_USE`), never silently
   *  converge onto a concurrent writer's row. */
  insertLeaveType(tx: BusinessTx, input: InsertLeaveTypeInput) {
    return insertLeaveType(tx, this.tenantId(), input, {
      convergeOnConflict: false,
    });
  }

  updateLeaveType(tx: BusinessTx, id: string, patch: LeaveTypePatch) {
    return updateLeaveType(tx, id, patch);
  }

  hardDeleteLeaveType(tx: BusinessTx, id: string) {
    return hardDeleteLeaveType(tx, id);
  }

  // ── LeaveType inbound reference counts (§10 hard-delete gate + the
  //    unit-freeze + deactivate warnings — lifecycle-unfiltered, the
  //    RESTRICT FKs don't care about state) ─────────────────────────

  countLeavePoliciesByType(tx: BusinessTx, leaveTypeId: string) {
    return countLeavePoliciesByType(tx, leaveTypeId);
  }
  countLeaveEntitlementsByType(tx: BusinessTx, leaveTypeId: string) {
    return countLeaveEntitlementsByType(tx, leaveTypeId);
  }
  countLeaveBalancesByType(tx: BusinessTx, leaveTypeId: string) {
    return countLeaveBalancesByType(tx, leaveTypeId);
  }
  countLeaveRequestsByType(tx: BusinessTx, leaveTypeId: string) {
    return countLeaveRequestsByType(tx, leaveTypeId);
  }
  countLeaveAdjustmentsByType(tx: BusinessTx, leaveTypeId: string) {
    return countLeaveAdjustmentsByType(tx, leaveTypeId);
  }

  /** §3.3's LegalEntity value-refs (JSONB — no FK) — the org
   *  hard-delete gate counts policies naming the entity. */
  countLeavePoliciesByLegalEntity(tx: BusinessTx, legalEntityId: string) {
    return countLeavePoliciesByLegalEntity(tx, legalEntityId);
  }

  // ── LeavePolicy ───────────────────────────────────────────────────

  /** `GET /leave/policies` — window-ordered composite keyset. */
  listLeavePoliciesPage(tx: BusinessTx, opts: LeavePolicyListOptions) {
    return listLeavePoliciesPage(tx, opts);
  }

  /** The whole window set for one type — §3.1's overlap assertion. */
  listLeavePoliciesByType(tx: BusinessTx, leaveTypeId: string) {
    return listLeavePoliciesByType(tx, leaveTypeId);
  }

  findLeavePolicyById(tx: BusinessTx, id: string, forUpdate = false) {
    return findLeavePolicyById(tx, id, forUpdate);
  }

  /** The FOR NO KEY UPDATE variant — the ledger write's
   *  `sourcePolicyId` validation lock. */
  findLeavePolicyByIdForNoKeyUpdate(tx: BusinessTx, id: string) {
    return findLeavePolicyByIdForNoKeyUpdate(tx, id);
  }

  insertLeavePolicy(tx: BusinessTx, input: InsertLeavePolicyInput) {
    return insertLeavePolicy(tx, this.tenantId(), input);
  }

  /** THE ONLY UPDATE the table takes — the `UPDATE(effective_to)`
   *  column grant's seam (§3.1 succession close + the window-close
   *  PATCH; any other UPDATE is grant-impossible by design). */
  updateLeavePolicyEffectiveTo(
    tx: BusinessTx,
    id: string,
    effectiveTo: string | null,
    actorId?: string,
  ) {
    return updateLeavePolicyEffectiveTo(tx, id, effectiveTo, actorId);
  }

  /** §3.1's per-type serialization — `hashtext(tenant|type)`; two
   *  types' policy writes never queue against each other. */
  acquireLeavePolicyLock(tx: BusinessTx, leaveTypeId: string) {
    return acquireLeavePolicyLock(tx, this.tenantId(), leaveTypeId);
  }

  // ── Tenant settings (§4.1's `leave.yearStart`) ─────────────────────

  /** One setting row by key — the `leave.yearStart` read the period
   *  helpers key off. */
  getTenantSetting(tx: BusinessTx, key: string) {
    return getTenantSetting(tx, key);
  }

  // ── §6.3 ledger spine (P3-T3 — see leave-ledger.ts; every ledger
  //    write, this card's posts and T5's request paths and T6's
  //    sweeps alike, flows through these seams) ──────────────────────

  /** The lazy-open — insert-or-read on the unique + `FOR UPDATE` (THE
   *  serialization point for the key). */
  ensureLeaveBalance(
    tx: BusinessTx,
    key: LeaveBalanceKey,
    createdBy?: string | null,
  ) {
    return ensureLeaveBalance(tx, this.tenantId(), key, createdBy);
  }

  /** Each materialized column SET from its §6.2 Σ-source — a
   *  projection, never an input. Caller must hold the row lock.
   *  `yearStart` derives the request window's exclusive end — the
   *  NEXT leave-year start (NOT `period + 12mo`; a `02-29`
   *  year-start clamps). */
  recomputeLeaveBalance(
    tx: BusinessTx,
    key: LeaveBalanceKey,
    yearStart: string,
    actorId?: string,
  ) {
    return recomputeLeaveBalance(tx, key, yearStart, actorId);
  }

  // ── Ledger reads ──────────────────────────────────────────────────

  listLeaveEntitlementsPage(tx: BusinessTx, opts: LeaveEntitlementListOptions) {
    return listLeaveEntitlementsPage(tx, opts);
  }
  listLeaveBalancesPage(tx: BusinessTx, opts: LeaveBalanceListOptions) {
    return listLeaveBalancesPage(tx, opts);
  }
  findLeaveBalance(tx: BusinessTx, key: LeaveBalanceKey) {
    return findLeaveBalance(tx, key);
  }

  /** §10.2's `/team/balances` read — the subtree's balance rows at
   *  one period (the bound arrives as the caller's id set). */
  listLeaveBalancesByEmployees(
    tx: BusinessTx,
    opts: { employeeIds: readonly string[]; period: string },
  ) {
    return listLeaveBalancesByEmployees(tx, opts);
  }
  listLeaveAdjustmentsPage(tx: BusinessTx, opts: LeaveAdjustmentListOptions) {
    return listLeaveAdjustmentsPage(tx, opts);
  }

  // ── Ledger writes — append-only (§14) ─────────────────────────────

  insertLeaveEntitlement(tx: BusinessTx, input: InsertLeaveEntitlementInput) {
    return insertLeaveEntitlement(tx, this.tenantId(), input);
  }
  insertLeaveAdjustment(tx: BusinessTx, input: InsertLeaveAdjustmentInput) {
    return insertLeaveAdjustment(tx, this.tenantId(), input);
  }

  /** The `Idempotency-Key` replay reads — the FIRST mint for a
   *  claimed key (§10.1 conventions; live-filtered). */
  findLeaveEntitlementByIdempotencyKey(tx: BusinessTx, key: string) {
    return findLeaveEntitlementByIdempotencyKey(tx, key);
  }
  findLeaveAdjustmentByIdempotencyKey(tx: BusinessTx, key: string) {
    return findLeaveAdjustmentByIdempotencyKey(tx, key);
  }
  /** The bare request-row mint — the Σ-source for `taken`/`pending`;
   *  P3-T5's submit path composes it, P3-T3's spec fixtures seed it. */
  insertLeaveRequest(tx: BusinessTx, input: InsertLeaveRequestInput) {
    return insertLeaveRequest(tx, this.tenantId(), input);
  }

  // ── P3-T5 — the request write-path seams (leave.md §5/§8/§11) ─────

  /** FOR UPDATE is the §8.1 spine's request-level serialization point
   *  (lock order: request row BEFORE the workflow instance's). */
  findLeaveRequestById(tx: BusinessTx, id: string, forUpdate = false) {
    return findLeaveRequestById(tx, id, forUpdate);
  }
  findLeaveRequestByIdempotencyKey(tx: BusinessTx, key: string) {
    return findLeaveRequestByIdempotencyKey(tx, key);
  }
  /** §11's serve back-resolution — a live request still referencing
   *  the file is the token's second legal holder. */
  findLeaveRequestByAttachment(tx: BusinessTx, fileObjectId: string) {
    return findLeaveRequestByAttachment(tx, fileObjectId);
  }
  listLeaveRequestsPage(tx: BusinessTx, opts: LeaveRequestListOptions) {
    return listLeaveRequestsPage(tx, opts);
  }
  /** §5.3's overlap candidate set — non-terminal requests whose date
   *  range intersects the candidate's. */
  listLeaveRequestsForOverlap(
    tx: BusinessTx,
    opts: {
      employeeId: string;
      statuses: readonly LeaveRequestStatus[];
      startDate: string;
      endDate: string;
      excludeId?: string | undefined;
    },
  ) {
    return listLeaveRequestsForOverlap(tx, opts);
  }
  /** §8.3's consumer set — every open live request on the employee. */
  listOpenLeaveRequests(tx: BusinessTx, employeeId: string) {
    return listOpenLeaveRequests(tx, employeeId);
  }
  /** §8.4's re-eval read — approved day-unit requests covering `date`. */
  listApprovedDayRequestsCovering(
    tx: BusinessTx,
    employeeId: string,
    date: string,
  ) {
    return listApprovedDayRequestsCovering(tx, employeeId, date);
  }

  /** §10.2's `/team/calendar` read — approved day+hour rows on the
   *  employee set overlapping `[from, to]`. */
  listApprovedLeaveRequestsInRange(
    tx: BusinessTx,
    opts: { employeeIds: readonly string[]; from: string; to: string },
  ) {
    return listApprovedLeaveRequestsInRange(tx, opts);
  }
  /** §5.2's subtraction source — active holiday dates in `[from, to]`. */
  listHolidayDatesInRange(
    tx: BusinessTx,
    calendarId: string,
    from: string,
    to: string,
  ) {
    return listHolidayDatesInRange(tx, calendarId, from, to);
  }
  /** The §8.1 status/amount/instance/decision write — one patch per
   *  transition. */
  updateLeaveRequest(
    tx: BusinessTx,
    id: string,
    patch: UpdateLeaveRequestPatch,
  ) {
    return updateLeaveRequest(tx, id, patch);
  }

  // ── §4.6 derivation inputs ─────────────────────────────────────────

  findLeavePolicyLiveAt(tx: BusinessTx, leaveTypeId: string, today: string) {
    return findLeavePolicyLiveAt(tx, leaveTypeId, today);
  }
  listLeavePoliciesLiveAt(
    tx: BusinessTx,
    leaveTypeIds: string[],
    today: string,
  ) {
    return listLeavePoliciesLiveAt(tx, leaveTypeIds, today);
  }
  sumLeaveCarriedOver(tx: BusinessTx, key: LeaveBalanceKey) {
    return sumLeaveCarriedOver(tx, key);
  }
  sumCarryoverExpiryAdjustments(tx: BusinessTx, key: LeaveBalanceKey) {
    return sumCarryoverExpiryAdjustments(tx, key);
  }
  sumCarryoverDebits(tx: BusinessTx, key: LeaveBalanceKey) {
    return sumCarryoverDebits(tx, key);
  }
  sumLeaveCarriedOverByPeriods(
    tx: BusinessTx,
    employeeId: string,
    keys: { leaveTypeId: string; period: string }[],
  ) {
    return sumLeaveCarriedOverByPeriods(tx, employeeId, keys);
  }
  sumCarryoverExpiryByPeriods(
    tx: BusinessTx,
    employeeId: string,
    keys: { leaveTypeId: string; period: string }[],
  ) {
    return sumCarryoverExpiryByPeriods(tx, employeeId, keys);
  }
  listLeaveTypesByIds(tx: BusinessTx, ids: string[]) {
    return listLeaveTypesByIds(tx, ids);
  }
  leaveLedgerKeyId(k: { leaveTypeId: string; period: string }) {
    return leaveLedgerKeyId(k);
  }

  // ── P3-T6 — the sweep reads (leave.md §4.2/§4.4/§4.5/§13) ─────────

  /** Live, active types owning ≥1 live accruing policy window — the
   *  accrual sweep's type work set. */
  listAccruingLeaveTypes(tx: BusinessTx) {
    return listAccruingLeaveTypes(tx);
  }

  /** §4.2's `Σ posted` — the non-carry entitlement Σ the accrual
   *  delta posts against. */
  sumLeaveAccruedEntitlements(tx: BusinessTx, key: LeaveBalanceKey) {
    return sumLeaveAccruedEntitlements(tx, key);
  }

  /** §4.4 — the pair's full balance chain, period-ascending. */
  listLeaveBalancesForPair(
    tx: BusinessTx,
    employeeId: string,
    leaveTypeId: string,
  ) {
    return listLeaveBalancesForPair(tx, employeeId, leaveTypeId);
  }

  /** §4.4 — the rollover enumeration: all live balances tenant-wide. */
  listLeaveBalancesSweep(tx: BusinessTx) {
    return listLeaveBalancesSweep(tx);
  }

  /** §4.5 — live balances holding carry-in residue (the expiry work
   *  set; the Σ rides the row). */
  listLeaveBalancesWithCarry(
    tx: BusinessTx,
  ): Promise<LeaveBalanceWithCarryRow[]> {
    return listLeaveBalancesWithCarry(tx);
  }

  /** §4.4's stale-pending set — still-`submitted` requests whose
   *  derived period precedes `beforePeriod`. */
  listSubmittedLeaveRequestsBefore(
    tx: BusinessTx,
    employeeId: string,
    leaveTypeId: string,
    beforePeriod: string,
  ) {
    return listSubmittedLeaveRequestsBefore(
      tx,
      employeeId,
      leaveTypeId,
      beforePeriod,
    );
  }

  /** §4.4's enumeration leg — pairs holding a submitted request with
   *  `startDate < beforeDate` (conservative; the item tx re-derives
   *  under the employee's own business date). */
  listStaleRequestPairs(tx: BusinessTx, beforeDate: string) {
    return listStaleRequestPairs(tx, beforeDate);
  }

  /** §3.3's boolean eligibility evaluator — the ONE grammar home the
   *  submit gate (`assertEligible`) and the accrual sweep's per-point
   *  `eligibilityAt(p)` share. */
  isLeaveEligibleAt(
    policy: Pick<LeavePolicyRow, "eligibility"> | undefined,
    employment:
      | {
          legalEntityId: string;
          startDate: string;
          employmentType: string | null;
        }
      | undefined,
    date: string,
  ) {
    return isLeaveEligibleAt(policy, employment, date);
  }

  // ── Fixture seam (specs only — never wired to a route) ────────────

  /** Hard-deletes the tenant's leave types — DB-spec teardown only
   *  (standard-DML granted, unlike `leave_policies` whose owner-tier
   *  cleanup rides the `connectErasure` client). */
  deleteLeaveTypes(tx: BusinessTx) {
    return deleteLeaveTypes(tx);
  }
}

/**
 * The driver-error check the service maps to `LEAVE_TYPE_CODE_IN_USE`
 * — re-exported here (the `OrgRepository` precedent) because `hrm/`
 * may not reach `db-business` directly. `SEED_SYSADMIN_ROLE_KEY` binds
 * §10's role gates (Purged view, unpurge, the hard-delete prong).
 *
 * The P3-T3 block re-exports the ledger engine's PURE helpers +
 * the `leave.yearStart` key constants — the quanta/period/§4.6 math
 * `hrm/leave` composes into validation and the `available`
 * derivation, all integer quantum counts on the inside.
 */
export {
  amountToQuanta,
  availableQuanta,
  addLeaveMonths,
  computeChargeableDays,
  dayEquivalentAt,
  eachIsoDate,
  expiryUnpostedQuanta,
  isLeaveEligibleAt,
  isLeavePeriodStart,
  isUniqueViolation,
  LEAVE_ADJUSTMENT_REASON_CARRYOVER,
  LEAVE_ADJUSTMENT_REASON_CARRYOVER_EXPIRY,
  LEAVE_REQUEST_CLAIMING_STATUSES,
  LEAVE_REQUEST_OPEN_STATUSES,
  leavePeriodEnd,
  leavePeriodStart,
  parseLeaveYearStart,
  quantaPerUnit,
  quantumCents,
  quantaToAmount,
  quantizeAmount,
  scheduledHoursForDate,
  SEED_LEAVE_YEAR_START,
  SEED_LEAVE_YEAR_START_KEY,
  SEED_SYSADMIN_ROLE_KEY,
  SUBJECT_TYPE_LEAVE_REQUEST,
  WORKFLOW_TYPE_LEAVE_REQUEST,
} from "@myofficehrm/db-business";

export type {
  BusinessTx,
  InsertLeaveAdjustmentInput,
  InsertLeaveEntitlementInput,
  InsertLeavePolicyInput,
  InsertLeaveRequestInput,
  InsertLeaveTypeInput,
  LeaveAdjustmentListOptions,
  LeaveAdjustmentPageRow,
  LeaveAdjustmentRow,
  LeaveBalanceKey,
  LeaveBalanceListOptions,
  LeaveBalanceRow,
  LeaveBalanceWithCarryRow,
  LeaveEligibilityGrammar,
  LeaveEntitlementListOptions,
  LeaveEntitlementPageRow,
  LeaveEntitlementRow,
  ChargeableDay,
  LeavePolicyListOptions,
  LeavePolicyRow,
  LeaveRequestListOptions,
  LeaveRequestRow,
  LeaveRequestStatus,
  LeaveTypeListOptions,
  LeaveTypePatch,
  LeaveTypeRow,
  TenantSettingRow,
  UpdateLeaveRequestPatch,
};
