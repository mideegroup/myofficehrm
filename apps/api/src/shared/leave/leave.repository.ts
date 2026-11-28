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
  findActiveLeaveTypeById,
  findLeavePolicyById,
  findLeaveTypeByCodeNormalized,
  findLeaveTypeById,
  findLeaveTypeByIdForUpdate,
  hardDeleteLeaveType,
  insertLeavePolicy,
  insertLeaveType,
  listLeavePoliciesByType,
  listLeavePoliciesPage,
  listLeaveTypes,
  listLeaveTypesPage,
  normalizeLeaveTypeCode,
  updateLeavePolicyEffectiveTo,
  updateLeaveType,
  type BusinessTx,
  type InsertLeavePolicyInput,
  type InsertLeaveTypeInput,
  type LeavePolicyListOptions,
  type LeavePolicyRow,
  type LeaveTypeListOptions,
  type LeaveTypePatch,
  type LeaveTypeRow,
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
 */
export {
  isUniqueViolation,
  SEED_SYSADMIN_ROLE_KEY,
} from "@myofficehrm/db-business";

export type {
  BusinessTx,
  InsertLeavePolicyInput,
  InsertLeaveTypeInput,
  LeavePolicyListOptions,
  LeavePolicyRow,
  LeaveTypeListOptions,
  LeaveTypePatch,
  LeaveTypeRow,
};
