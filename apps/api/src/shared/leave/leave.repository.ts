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
  getTenantSetting,
  hardDeleteLeaveType,
  insertLeaveAdjustment,
  insertLeaveEntitlement,
  insertLeavePolicy,
  insertLeaveRequest,
  insertLeaveType,
  leaveLedgerKeyId,
  listLeaveAdjustmentsPage,
  listLeaveBalancesPage,
  listLeaveEntitlementsPage,
  listLeavePoliciesByType,
  listLeavePoliciesLiveAt,
  listLeavePoliciesPage,
  listLeaveTypes,
  listLeaveTypesByIds,
  listLeaveTypesPage,
  normalizeLeaveTypeCode,
  recomputeLeaveBalance,
  sumCarryoverExpiryAdjustments,
  sumCarryoverExpiryByPeriods,
  sumLeaveCarriedOver,
  sumLeaveCarriedOverByPeriods,
  updateLeavePolicyEffectiveTo,
  updateLeaveType,
  type BusinessTx,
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
  type LeaveEntitlementListOptions,
  type LeaveEntitlementPageRow,
  type LeaveEntitlementRow,
  type LeavePolicyListOptions,
  type LeavePolicyRow,
  type LeaveRequestRow,
  type LeaveTypeListOptions,
  type LeaveTypePatch,
  type LeaveTypeRow,
  type TenantSettingRow,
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
  ) {
    return updateLeavePolicyEffectiveTo(tx, id, effectiveTo);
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
  ) {
    return recomputeLeaveBalance(tx, key, yearStart);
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
  expiryUnpostedQuanta,
  isLeavePeriodStart,
  isUniqueViolation,
  LEAVE_ADJUSTMENT_REASON_CARRYOVER_EXPIRY,
  leavePeriodEnd,
  leavePeriodStart,
  parseLeaveYearStart,
  quantaPerUnit,
  quantaToAmount,
  quantizeAmount,
  SEED_LEAVE_YEAR_START,
  SEED_LEAVE_YEAR_START_KEY,
  SEED_SYSADMIN_ROLE_KEY,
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
  LeaveEntitlementListOptions,
  LeaveEntitlementPageRow,
  LeaveEntitlementRow,
  LeavePolicyListOptions,
  LeavePolicyRow,
  LeaveRequestRow,
  LeaveTypeListOptions,
  LeaveTypePatch,
  LeaveTypeRow,
  TenantSettingRow,
};
