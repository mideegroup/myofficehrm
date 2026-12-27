import { Inject, Injectable } from "@nestjs/common";

import {
  countDepartmentsByManager,
  countDirectReportsOf,
  countEmploymentsByEmployee,
  countEmploymentsByManager,
  countLifecycleEventsByEmployee,
  countUserRolesScopedToManager,
  countUserTokensByEmployee,
  deleteAddress,
  findActiveEmployment,
  findEmploymentAt,
  findEmploymentByEmployeeNumber,
  findEmploymentById,
  findEmployeeById,
  findEmployeeByIdForNoKeyUpdate,
  findEmployeeTimezone,
  findEmployeeByUserId,
  findIsoCountryByAlpha2,
  findIsoSubdivisionByCode,
  hasIsoSubdivisions,
  listEmployeesByWorkEmail,
  findTerminationByEmployment,
  findUserById,
  hardDeleteEmployee,
  HIERARCHY_LOCK_MANAGERS,
  SYSTEM_PRINCIPAL_ID,
  acquireHierarchyLock,
  insertEmployee,
  insertEmployment,
  insertLifecycleEvent,
  insertTermination,
  lifecycleEventExists,
  listAddressesByEmployee,
  markLifecycleEventApplied,
  listAppliedLifecycleEvents,
  listDirectoryEntries,
  listDirectReports,
  listDueLifecycleEvents,
  listEmployeeIdsByDepartment,
  listEmployeeIdsByLocation,
  listEmployees,
  listEmploymentsByEmployee,
  listExpiringQualifications,
  listLifecycleEventsByEmployee,
  listPendingAssignmentsToManager,
  listPendingEventsForEmployment,
  listScheduledEmploymentsManagedBy,
  listSubtreeEmployeeIds,
  purgeEmployeeData,
  updateEmployee,
  updateEmployeeRecord,
  updateEmployeeOnLeaveEdge,
  updateEmployment,
  upsertAddress,
  type AddressBody,
  type AddressRow,
  type AddressType,
  type BusinessTx,
  type DirectoryEntryRow,
  type DirectoryListOptions,
  type EmployeeListOptions,
  type EmployeeRow,
  type EmployeeStatus,
  type EmploymentRow,
  type EmployeeVisibilityPatch,
  type InsertEmployeeInput,
  type InsertEmploymentInput,
  type InsertLifecycleEventInput,
  type InsertTerminationInput,
  type IsoCountryRow,
  type IsoSubdivisionRow,
  type LifecycleEventRow,
  type LifecycleEventType,
  type RowversionPrecondition,
  type TerminationRow,
  type UpdateEmployeePatch,
  type UpdateEmploymentPatch,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/**
 * Persistence seam for the people surface (P2-T6, spec 03 §5 +
 * employee-core §§2–3) — the `shared/` half of the employee domain
 * split, same shape as `OrgRepository`: `hrm/` cannot import
 * `@myofficehrm/db-business`, so query orchestration sits beside the
 * executor while `hrm/employee/` carries policy — §2 invariants, the
 * §3.2 event→mutation map, DTO mapping, §8.2 field filtering.
 *
 * Every method is tx-parameterized and the service composes through
 * {@link withTx} — a lifecycle event's four writes (state mutation +
 * lifecycle_events row + outbox row + audit row) are ONE atomic unit.
 */
@Injectable()
export class EmployeeRepository {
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

  // ── Employees ────────────────────────────────────────────────────

  findEmployeeById(tx: BusinessTx, id: string, forUpdate = false) {
    return findEmployeeById(tx, id, forUpdate);
  }
  /** The P3-T3 ledger write's validation lock — see the query. */
  findEmployeeByIdForNoKeyUpdate(tx: BusinessTx, id: string) {
    return findEmployeeByIdForNoKeyUpdate(tx, id);
  }

  /** The §5.2 business-date timezone chain — WorkSchedule →
   *  LegalEntity → UTC (NULL return = the UTC leg). */
  findEmployeeTimezone(tx: BusinessTx, id: string) {
    return findEmployeeTimezone(tx, id);
  }
  /** §7.3 — the import's second anchor: normalized work_email match on
   *  live rows. */
  /** Live-match list for the import's workEmail anchor — ≤2 rows so
   *  a shared mailbox lands `ambiguous-ref` instead of a silent pick. */
  listEmployeesByWorkEmail(tx: BusinessTx, email: string) {
    return listEmployeesByWorkEmail(tx, email);
  }
  listEmployees(tx: BusinessTx, opts: EmployeeListOptions) {
    return listEmployees(tx, opts);
  }
  listDirectReports(tx: BusinessTx, managerId: string) {
    return listDirectReports(tx, managerId);
  }
  /** §8.3's org-read directory subset (P2-T11) — live coworkers +
   *  display names for the ESS directory/team surfaces. */
  listDirectoryEntries(tx: BusinessTx, opts: DirectoryListOptions) {
    return listDirectoryEntries(tx, opts);
  }

  // ── Row-scope reads (P2-T8 — `team:read` subtree + scope_* bounds) ──

  /** The §4.4 reporting subtree rooted at `rootEmployeeId` (root
   *  included) — a bounded recursive walk (25 hops, same budget as the
   *  write-side chain check). */
  listSubtreeEmployeeIds(tx: BusinessTx, rootEmployeeId: string) {
    return listSubtreeEmployeeIds(tx, rootEmployeeId);
  }
  /** `scope_department_id` bound — direct membership. */
  listEmployeeIdsByDepartment(tx: BusinessTx, departmentId: string) {
    return listEmployeeIdsByDepartment(tx, departmentId);
  }
  /** `scope_location_id` bound — direct membership. */
  listEmployeeIdsByLocation(tx: BusinessTx, locationId: string) {
    return listEmployeeIdsByLocation(tx, locationId);
  }
  insertEmployee(tx: BusinessTx, input: InsertEmployeeInput) {
    return insertEmployee(tx, this.tenantId(), input);
  }
  updateEmployee(tx: BusinessTx, id: string, patch: UpdateEmployeePatch) {
    return updateEmployee(tx, id, patch);
  }
  /** The editable record's guarded save — an empty `patch` still bumps
   *  `rowversion` (an address changed under it). */
  updateEmployeeRecord(
    tx: BusinessTx,
    id: string,
    patch: Omit<UpdateEmployeePatch, "updatedBy">,
    write: RowversionPrecondition & { actorId: string },
  ) {
    return updateEmployeeRecord(tx, id, patch, write);
  }
  /** leave.md §8.4's narrow dedicated seam — `active ↔ onLeave` ONLY;
   *  the `from` is asserted in the WHERE so a `suspended`/`separated`
   *  row takes zero rows and never moves (the guarded write returns
   *  `undefined` then — the caller's "did the edge fire" signal). */
  updateEmployeeOnLeaveEdge(
    tx: BusinessTx,
    employeeId: string,
    to: "onLeave" | "active",
    actorId?: string,
  ) {
    return updateEmployeeOnLeaveEdge(tx, employeeId, to, actorId);
  }
  updateEmployeeVisibility(
    tx: BusinessTx,
    id: string,
    patch: EmployeeVisibilityPatch,
  ) {
    return updateEmployee(tx, id, patch);
  }
  hardDeleteEmployee(tx: BusinessTx, id: string) {
    return hardDeleteEmployee(tx, id);
  }

  // ── Employments ──────────────────────────────────────────────────

  findEmploymentById(tx: BusinessTx, id: string, forUpdate = false) {
    return findEmploymentById(tx, id, forUpdate);
  }
  findActiveEmployment(tx: BusinessTx, employeeId: string, forUpdate = false) {
    return findActiveEmployment(tx, employeeId, forUpdate);
  }
  findEmploymentAt(
    tx: BusinessTx,
    employeeId: string,
    date: string,
    forUpdate = false,
  ) {
    return findEmploymentAt(tx, employeeId, date, forUpdate);
  }
  listEmploymentsByEmployee(tx: BusinessTx, employeeId: string) {
    return listEmploymentsByEmployee(tx, employeeId);
  }
  listScheduledEmploymentsManagedBy(
    tx: BusinessTx,
    managerId: string,
    fromDate: string,
  ) {
    return listScheduledEmploymentsManagedBy(tx, managerId, fromDate);
  }
  findEmploymentByEmployeeNumber(tx: BusinessTx, employeeNumber: string) {
    return findEmploymentByEmployeeNumber(tx, employeeNumber);
  }
  insertEmployment(tx: BusinessTx, input: InsertEmploymentInput) {
    return insertEmployment(tx, this.tenantId(), input);
  }
  updateEmployment(tx: BusinessTx, id: string, patch: UpdateEmploymentPatch) {
    return updateEmployment(tx, id, patch);
  }

  // ── Lifecycle events (append-only — §3.1) ────────────────────────

  insertLifecycleEvent(tx: BusinessTx, input: InsertLifecycleEventInput) {
    return insertLifecycleEvent(tx, this.tenantId(), input);
  }
  listLifecycleEventsByEmployee(tx: BusinessTx, employeeId: string) {
    return listLifecycleEventsByEmployee(tx, employeeId);
  }
  listAppliedLifecycleEvents(tx: BusinessTx, employeeId: string) {
    return listAppliedLifecycleEvents(tx, employeeId);
  }
  listPendingAssignmentsToManager(
    tx: BusinessTx,
    managerId: string,
    fromDate: string,
  ) {
    return listPendingAssignmentsToManager(tx, managerId, fromDate);
  }
  listPendingEventsForEmployment(tx: BusinessTx, employmentId: string) {
    return listPendingEventsForEmployment(tx, employmentId);
  }
  /** §3.3 (P2-T9) — the sweep's work set: due pending events, never
   *  superseded ones. */
  listDueLifecycleEvents(tx: BusinessTx, today: string) {
    return listDueLifecycleEvents(tx, today);
  }
  /** §3.3 (P2-T9) — the applied_at seam (lifecycle_events.applied_at's column
   *  grant): the sweep's only permitted UPDATE on the append-only
   *  table. */
  markLifecycleEventApplied(tx: BusinessTx, id: string, appliedAt: Date) {
    return markLifecycleEventApplied(tx, id, appliedAt);
  }
  /** §5.2/`06` §4 (P2-T9) — the expiring sweep's qualification half. */
  listExpiringQualifications(tx: BusinessTx, fromDate: string, toDate: string) {
    return listExpiringQualifications(tx, fromDate, toDate);
  }
  lifecycleEventExists(
    tx: BusinessTx,
    key: {
      employeeId: string;
      type: LifecycleEventType;
      effectiveDate: string;
    },
  ) {
    return lifecycleEventExists(tx, key);
  }

  // ── Terminations ─────────────────────────────────────────────────

  insertTermination(tx: BusinessTx, input: InsertTerminationInput) {
    return insertTermination(tx, this.tenantId(), input);
  }
  findTerminationByEmployment(tx: BusinessTx, employmentId: string) {
    return findTerminationByEmployment(tx, employmentId);
  }

  // ── ISO-3166 reference lookups (value refs — never FKs) ───────────

  findIsoCountryByAlpha2(
    tx: BusinessTx,
    alpha2: string,
  ): Promise<IsoCountryRow | undefined> {
    return findIsoCountryByAlpha2(tx, alpha2);
  }

  findIsoSubdivisionByCode(
    tx: BusinessTx,
    countryAlpha2: string,
    code: string,
  ): Promise<IsoSubdivisionRow | undefined> {
    return findIsoSubdivisionByCode(tx, countryAlpha2, code);
  }

  hasIsoSubdivisions(tx: BusinessTx, countryAlpha2: string): Promise<boolean> {
    return hasIsoSubdivisions(tx, countryAlpha2);
  }

  // ── Addresses (identity field group — §9) ────────────────────────

  listAddressesByEmployee(tx: BusinessTx, employeeId: string) {
    return listAddressesByEmployee(tx, employeeId);
  }
  upsertAddress(
    tx: BusinessTx,
    employeeId: string,
    type: AddressType,
    body: AddressBody,
    actorId?: string,
  ) {
    return upsertAddress(tx, this.tenantId(), employeeId, type, body, actorId);
  }
  deleteAddress(tx: BusinessTx, employeeId: string, type: AddressType) {
    return deleteAddress(tx, employeeId, type);
  }

  // ── Cross-cutting ────────────────────────────────────────────────

  /** Serializes (tenant, manager-graph) writes — the §4.4 cycle check
   *  reads the chain before writing; concurrent manager moves need one
   *  ordering point (same contract as the org forests). */
  acquireManagerLock(tx: BusinessTx) {
    return acquireHierarchyLock(tx, this.tenantId(), HIERARCHY_LOCK_MANAGERS);
  }

  /** `userId` link validation — the User must resolve in-tenant. */
  findUserById(tx: BusinessTx, userId: string) {
    return findUserById(tx, userId);
  }
  /** §2.1 — the User's linked Employee (at most one, per the partial
   *  unique) — the link/relink conflict pre-check. */
  findEmployeeByUserId(tx: BusinessTx, userId: string) {
    return findEmployeeByUserId(tx, userId);
  }

  // ── Employee hard-delete reference counts (§10 gate) ─────────────

  countEmploymentsByEmployee(tx: BusinessTx, employeeId: string) {
    return countEmploymentsByEmployee(tx, employeeId);
  }
  countLifecycleEventsByEmployee(tx: BusinessTx, employeeId: string) {
    return countLifecycleEventsByEmployee(tx, employeeId);
  }
  countDirectReportsOf(tx: BusinessTx, managerId: string) {
    return countDirectReportsOf(tx, managerId);
  }
  countEmploymentsByManager(tx: BusinessTx, managerId: string) {
    return countEmploymentsByManager(tx, managerId);
  }
  countDepartmentsByManager(tx: BusinessTx, managerId: string) {
    return countDepartmentsByManager(tx, managerId);
  }
  countUserTokensByEmployee(tx: BusinessTx, employeeId: string) {
    return countUserTokensByEmployee(tx, employeeId);
  }
  countUserRolesScopedToManager(tx: BusinessTx, managerId: string) {
    return countUserRolesScopedToManager(tx, managerId);
  }

  // ── Fixture seams (specs only — never wired to a route) ──────────

  /** Hard-deletes the tenant's people rows — DB-spec teardown only. */
  purgeEmployeeData(tx: BusinessTx) {
    return purgeEmployeeData(tx);
  }
}

export {
  HIERARCHY_LOCK_MANAGERS,
  SYSTEM_PRINCIPAL_ID,
  type AddressBody,
  type AddressRow,
  type AddressType,
  type DirectoryEntryRow,
  type DirectoryListOptions,
  type EmployeeListOptions,
  type EmployeeRow,
  type EmployeeStatus,
  type EmployeeVisibilityPatch,
  type EmploymentRow,
  type InsertEmployeeInput,
  type InsertEmploymentInput,
  type LifecycleEventRow,
  type LifecycleEventType,
  type TerminationRow,
  type UpdateEmployeePatch,
  type UpdateEmploymentPatch,
};
