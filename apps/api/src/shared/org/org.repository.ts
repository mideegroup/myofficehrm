import { Inject, Injectable } from "@nestjs/common";

import {
  acquireHierarchyLock,
  countCostCentersByLegalEntity,
  countDepartmentChildren,
  countDepartmentsByLegalEntity,
  countEmployeesByDepartment,
  countEmployeesByHolidayCalendar,
  countEmployeesByLegalEntity,
  countEmployeesByLocation,
  countEmployeesByPosition,
  countEmployeesByWorkSchedule,
  countEmploymentsByCostCenter,
  countEmploymentsByDepartment,
  countEmploymentsByGrade,
  countEmploymentsByLegalEntity,
  countEmploymentsByLocation,
  countEmploymentsByPosition,
  countHolidaysByCalendar,
  countLegalEntityChildren,
  countPositionsByDepartment,
  countPositionsByGrade,
  countScopeGroupMembersByDepartment,
  countScopeGroupMembersByLocation,
  countUserRolesScopedToDepartment,
  countUserRolesScopedToLocation,
  findCostCenterByCode,
  findCostCenterById,
  findDepartmentByCode,
  findDepartmentById,
  findGradeById,
  findGradeByName,
  findHolidayById,
  findHolidayCalendarById,
  findHolidayCalendarByName,
  findLegalEntityByCode,
  findLegalEntityById,
  findLocationByCode,
  lockLegalEntitiesByIds,
  findLocationById,
  findPositionById,
  findWorkScheduleById,
  findWorkScheduleByName,
  hardDeleteCostCenter,
  hardDeleteDepartment,
  hardDeleteGrade,
  hardDeleteHoliday,
  hardDeleteHolidayCalendar,
  hardDeleteLegalEntity,
  hardDeleteLocation,
  hardDeletePosition,
  hardDeleteWorkSchedule,
  holidayExists,
  insertCostCenter,
  insertDepartment,
  insertGrade,
  insertHoliday,
  insertHolidayCalendar,
  insertLegalEntity,
  insertLocation,
  insertPosition,
  insertWorkSchedule,
  isHierarchyLockQueued,
  listAuditLogs,
  listCostCenters,
  listCostCentersByName,
  listDepartmentChildren,
  listDepartments,
  listDepartmentsByName,
  listGrades,
  listHolidayCalendars,
  listHolidays,
  listLegalEntities,
  listLegalEntitiesByName,
  listLocations,
  listLocationsByName,
  listPositions,
  listPositionsByCode,
  listPositionsByTitle,
  listWorkSchedules,
  positionExists,
  purgeOrgData,
  tryLockDepartment,
  updateCostCenter,
  updateDepartment,
  updateGrade,
  updateHoliday,
  updateHolidayCalendar,
  updateLegalEntity,
  updateLocation,
  updatePosition,
  updateWorkSchedule,
  type BusinessTx,
  type CostCenterRow,
  type DepartmentRow,
  type GradeRow,
  type HolidayCalendarRow,
  type HolidayRow,
  type InsertCostCenterInput,
  type InsertDepartmentInput,
  type InsertGradeInput,
  type InsertHolidayCalendarInput,
  type InsertHolidayInput,
  type InsertLegalEntityInput,
  type InsertLocationInput,
  type InsertPositionInput,
  type InsertWorkScheduleInput,
  type LegalEntityRow,
  type LifecyclePatch,
  type ListOptions,
  type LocationRow,
  type OrgView,
  type Patch,
  type PositionRow,
  type WorkScheduleRow,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/**
 * Persistence seam for the org surface (P2-T5, spec 03 §4) — the
 * `shared/` half of the hrm domain split. Lives here for the same
 * reason `AuthRepository`/`TenantSeedRepository` do (adr/0004 + the
 * AGENTS.md element matrix): `hrm/` cannot import
 * `@myofficehrm/db-business` or a driver, so query orchestration sits
 * beside the executor while `hrm/org/` carries the policy —
 * §§4.1–4.4 invariants, DTO mapping, audit emission.
 *
 * Shape differs from `AuthRepository` deliberately: domain writes are
 * compound — an invariant walk, the state write, and the audit row
 * must land in ONE `withTenant()` transaction — so every method is
 * tx-parameterized and the service composes through {@link withTx}
 * (the ambient-tenant wrapper). Same-tx composition is the whole point
 * of the seam; a per-call repository would split the atomic unit.
 */
@Injectable()
export class OrgRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  /**
   * ONE tenant-scoped transaction — the service's unit of work. All
   * org reads/writes (invariant walks included) run on this `tx` so
   * the checks and the mutation see one consistent snapshot.
   */
  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.executor.withTenant(this.tenantId(), fn);
  }

  // ── Legal entities ────────────────────────────────────────────────

  findLegalEntityById(tx: BusinessTx, id: string, forUpdate = false) {
    return findLegalEntityById(tx, id, forUpdate);
  }
  lockLegalEntitiesByIds(tx: BusinessTx, ids: string[]) {
    return lockLegalEntitiesByIds(tx, ids);
  }
  findLegalEntityByCode(tx: BusinessTx, code: string) {
    return findLegalEntityByCode(tx, code);
  }
  listLegalEntities(tx: BusinessTx, opts: ListOptions) {
    return listLegalEntities(tx, opts);
  }
  insertLegalEntity(tx: BusinessTx, input: InsertLegalEntityInput) {
    return insertLegalEntity(tx, this.tenantId(), input);
  }
  updateLegalEntity(
    tx: BusinessTx,
    id: string,
    patch: Patch<InsertLegalEntityInput> & LifecyclePatch,
  ) {
    return updateLegalEntity(tx, id, patch);
  }
  countLegalEntityChildren(tx: BusinessTx, parentId: string) {
    return countLegalEntityChildren(tx, parentId);
  }
  hardDeleteLegalEntity(tx: BusinessTx, id: string) {
    return hardDeleteLegalEntity(tx, id);
  }

  // ── Departments ───────────────────────────────────────────────────

  findDepartmentById(tx: BusinessTx, id: string, forUpdate = false) {
    return findDepartmentById(tx, id, forUpdate);
  }
  findDepartmentByCode(tx: BusinessTx, code: string) {
    return findDepartmentByCode(tx, code);
  }
  listDepartments(tx: BusinessTx, opts: ListOptions) {
    return listDepartments(tx, opts);
  }
  listDepartmentChildren(tx: BusinessTx, parentId: string | null) {
    return listDepartmentChildren(tx, parentId);
  }
  insertDepartment(tx: BusinessTx, input: InsertDepartmentInput) {
    return insertDepartment(tx, this.tenantId(), input);
  }
  updateDepartment(
    tx: BusinessTx,
    id: string,
    patch: Patch<InsertDepartmentInput> & LifecyclePatch,
  ) {
    return updateDepartment(tx, id, patch);
  }
  hardDeleteDepartment(tx: BusinessTx, id: string) {
    return hardDeleteDepartment(tx, id);
  }
  countDepartmentChildren(tx: BusinessTx, parentId: string) {
    return countDepartmentChildren(tx, parentId);
  }
  countDepartmentsByLegalEntity(tx: BusinessTx, legalEntityId: string) {
    return countDepartmentsByLegalEntity(tx, legalEntityId);
  }
  countUserRolesScopedToDepartment(tx: BusinessTx, departmentId: string) {
    return countUserRolesScopedToDepartment(tx, departmentId);
  }

  /** Scope-group member bounds on this org node — `03` §3's named
   *  collections count against the references gate identically to
   *  `user_roles` scope bounds. */
  countScopeGroupMembersByDepartment(tx: BusinessTx, departmentId: string) {
    return countScopeGroupMembersByDepartment(tx, departmentId);
  }

  // ── Grades ────────────────────────────────────────────────────────

  findGradeById(tx: BusinessTx, id: string, forUpdate = false) {
    return findGradeById(tx, id, forUpdate);
  }
  findGradeByName(tx: BusinessTx, name: string) {
    return findGradeByName(tx, name);
  }
  listGrades(tx: BusinessTx, opts: ListOptions) {
    return listGrades(tx, opts);
  }
  insertGrade(tx: BusinessTx, input: InsertGradeInput) {
    return insertGrade(tx, this.tenantId(), input);
  }
  updateGrade(
    tx: BusinessTx,
    id: string,
    patch: Patch<InsertGradeInput> & LifecyclePatch,
  ) {
    return updateGrade(tx, id, patch);
  }
  countPositionsByGrade(tx: BusinessTx, gradeId: string) {
    return countPositionsByGrade(tx, gradeId);
  }
  hardDeleteGrade(tx: BusinessTx, id: string) {
    return hardDeleteGrade(tx, id);
  }

  // ── Positions ─────────────────────────────────────────────────────

  findPositionById(tx: BusinessTx, id: string, forUpdate = false) {
    return findPositionById(tx, id, forUpdate);
  }
  listPositions(tx: BusinessTx, opts: ListOptions & { departmentId?: string }) {
    return listPositions(tx, opts);
  }
  insertPosition(tx: BusinessTx, input: InsertPositionInput) {
    return insertPosition(tx, this.tenantId(), input);
  }
  updatePosition(
    tx: BusinessTx,
    id: string,
    patch: Patch<InsertPositionInput> & LifecyclePatch,
  ) {
    return updatePosition(tx, id, patch);
  }
  countPositionsByDepartment(tx: BusinessTx, departmentId: string) {
    return countPositionsByDepartment(tx, departmentId);
  }
  hardDeletePosition(tx: BusinessTx, id: string) {
    return hardDeletePosition(tx, id);
  }

  // ── Cost centers ──────────────────────────────────────────────────

  findCostCenterById(tx: BusinessTx, id: string, forUpdate = false) {
    return findCostCenterById(tx, id, forUpdate);
  }
  findCostCenterByCode(tx: BusinessTx, code: string) {
    return findCostCenterByCode(tx, code);
  }
  listCostCenters(tx: BusinessTx, opts: ListOptions) {
    return listCostCenters(tx, opts);
  }
  insertCostCenter(tx: BusinessTx, input: InsertCostCenterInput) {
    return insertCostCenter(tx, this.tenantId(), input);
  }
  updateCostCenter(
    tx: BusinessTx,
    id: string,
    patch: Patch<InsertCostCenterInput> & LifecyclePatch,
  ) {
    return updateCostCenter(tx, id, patch);
  }
  countCostCentersByLegalEntity(tx: BusinessTx, legalEntityId: string) {
    return countCostCentersByLegalEntity(tx, legalEntityId);
  }
  hardDeleteCostCenter(tx: BusinessTx, id: string) {
    return hardDeleteCostCenter(tx, id);
  }

  // ── Locations ─────────────────────────────────────────────────────

  findLocationById(tx: BusinessTx, id: string, forUpdate = false) {
    return findLocationById(tx, id, forUpdate);
  }
  findLocationByCode(tx: BusinessTx, code: string) {
    return findLocationByCode(tx, code);
  }
  listLocations(tx: BusinessTx, opts: ListOptions) {
    return listLocations(tx, opts);
  }
  insertLocation(tx: BusinessTx, input: InsertLocationInput) {
    return insertLocation(tx, this.tenantId(), input);
  }
  updateLocation(
    tx: BusinessTx,
    id: string,
    patch: Patch<InsertLocationInput> & LifecyclePatch,
  ) {
    return updateLocation(tx, id, patch);
  }
  countUserRolesScopedToLocation(tx: BusinessTx, locationId: string) {
    return countUserRolesScopedToLocation(tx, locationId);
  }

  countScopeGroupMembersByLocation(tx: BusinessTx, locationId: string) {
    return countScopeGroupMembersByLocation(tx, locationId);
  }
  hardDeleteLocation(tx: BusinessTx, id: string) {
    return hardDeleteLocation(tx, id);
  }

  // ── Work schedules ────────────────────────────────────────────────

  findWorkScheduleById(tx: BusinessTx, id: string, forUpdate = false) {
    return findWorkScheduleById(tx, id, forUpdate);
  }
  findWorkScheduleByName(tx: BusinessTx, name: string) {
    return findWorkScheduleByName(tx, name);
  }
  listWorkSchedules(tx: BusinessTx, opts: ListOptions) {
    return listWorkSchedules(tx, opts);
  }
  insertWorkSchedule(tx: BusinessTx, input: InsertWorkScheduleInput) {
    return insertWorkSchedule(tx, this.tenantId(), input);
  }
  updateWorkSchedule(
    tx: BusinessTx,
    id: string,
    patch: Patch<InsertWorkScheduleInput> & LifecyclePatch,
  ) {
    return updateWorkSchedule(tx, id, patch);
  }
  hardDeleteWorkSchedule(tx: BusinessTx, id: string) {
    return hardDeleteWorkSchedule(tx, id);
  }

  // ── Holiday calendars + holidays ──────────────────────────────────

  findHolidayCalendarById(tx: BusinessTx, id: string, forUpdate = false) {
    return findHolidayCalendarById(tx, id, forUpdate);
  }
  findHolidayCalendarByName(tx: BusinessTx, name: string) {
    return findHolidayCalendarByName(tx, name);
  }
  listHolidayCalendars(tx: BusinessTx, opts: ListOptions) {
    return listHolidayCalendars(tx, opts);
  }
  insertHolidayCalendar(tx: BusinessTx, input: InsertHolidayCalendarInput) {
    return insertHolidayCalendar(tx, this.tenantId(), input);
  }
  updateHolidayCalendar(
    tx: BusinessTx,
    id: string,
    patch: Patch<InsertHolidayCalendarInput> & LifecyclePatch,
  ) {
    return updateHolidayCalendar(tx, id, patch);
  }
  countHolidaysByCalendar(tx: BusinessTx, calendarId: string) {
    return countHolidaysByCalendar(tx, calendarId);
  }
  hardDeleteHolidayCalendar(tx: BusinessTx, id: string) {
    return hardDeleteHolidayCalendar(tx, id);
  }

  findHolidayById(tx: BusinessTx, id: string, forUpdate = false) {
    return findHolidayById(tx, id, forUpdate);
  }
  listHolidays(tx: BusinessTx, opts: ListOptions & { calendarId?: string }) {
    return listHolidays(tx, opts);
  }
  insertHoliday(tx: BusinessTx, input: InsertHolidayInput) {
    return insertHoliday(tx, this.tenantId(), input);
  }
  updateHoliday(
    tx: BusinessTx,
    id: string,
    patch: Patch<Omit<InsertHolidayInput, "calendarId">> & LifecyclePatch,
  ) {
    return updateHoliday(tx, id, patch);
  }
  hardDeleteHoliday(tx: BusinessTx, id: string) {
    return hardDeleteHoliday(tx, id);
  }

  // ── People-domain inbound counts (P2-T6) ──────────────────────────
  //
  // Employee/Employment RESTRICT FKs → org entities: the hard-delete
  // gate's zero-reference rule counts them (§4.3: a referenced org
  // entity is archived, never removed). Implemented in
  // `employee-queries.ts`; wrapped here because the org surface's
  // descriptors are their consumers.

  countEmployeesByLegalEntity(tx: BusinessTx, legalEntityId: string) {
    return countEmployeesByLegalEntity(tx, legalEntityId);
  }
  countEmploymentsByLegalEntity(tx: BusinessTx, legalEntityId: string) {
    return countEmploymentsByLegalEntity(tx, legalEntityId);
  }
  countEmployeesByDepartment(tx: BusinessTx, departmentId: string) {
    return countEmployeesByDepartment(tx, departmentId);
  }
  countEmploymentsByDepartment(tx: BusinessTx, departmentId: string) {
    return countEmploymentsByDepartment(tx, departmentId);
  }
  countEmployeesByPosition(tx: BusinessTx, positionId: string) {
    return countEmployeesByPosition(tx, positionId);
  }
  countEmploymentsByPosition(tx: BusinessTx, positionId: string) {
    return countEmploymentsByPosition(tx, positionId);
  }
  countEmploymentsByGrade(tx: BusinessTx, gradeId: string) {
    return countEmploymentsByGrade(tx, gradeId);
  }
  countEmploymentsByCostCenter(tx: BusinessTx, costCenterId: string) {
    return countEmploymentsByCostCenter(tx, costCenterId);
  }
  countEmployeesByLocation(tx: BusinessTx, locationId: string) {
    return countEmployeesByLocation(tx, locationId);
  }
  countEmploymentsByLocation(tx: BusinessTx, locationId: string) {
    return countEmploymentsByLocation(tx, locationId);
  }
  countEmployeesByWorkSchedule(tx: BusinessTx, workScheduleId: string) {
    return countEmployeesByWorkSchedule(tx, workScheduleId);
  }
  countEmployeesByHolidayCalendar(tx: BusinessTx, calendarId: string) {
    return countEmployeesByHolidayCalendar(tx, calendarId);
  }

  // ── Cross-cutting helpers ─────────────────────────────────────────

  /** Serializes (tenant, hierarchy) placement writes — ancestry checks
   *  read the graph before writing, so concurrent reparents need one
   *  ordering point or both can validate a stale graph and commit a
   *  cycle. `domain` is the org-queries `HIERARCHY_LOCK_*` constant. */
  acquireHierarchyLock(tx: BusinessTx, domain: number) {
    return acquireHierarchyLock(tx, this.tenantId(), domain);
  }

  /** Natural-key existence — lifecycle-unfiltered, for idempotent
   *  ensure passes (the demo seed); an archived row still owns its
   *  natural key. */
  positionExists(
    tx: BusinessTx,
    key: { code: string; title: string; departmentId?: string | undefined },
  ) {
    return positionExists(tx, key);
  }

  holidayExists(
    tx: BusinessTx,
    key: { calendarId: string; date: string; type: string },
  ) {
    return holidayExists(tx, key);
  }

  // ── Fixture seams (specs only — never wired to a route) ───────────

  /** Hard-deletes the tenant's org rows — DB-spec teardown only. */
  purgeOrgData(tx: BusinessTx) {
    return purgeOrgData(tx);
  }

  /** Audit-chain read — spec assertions on same-tx audit emission. */
  listAuditLogs(tx: BusinessTx) {
    return listAuditLogs(tx);
  }

  /** Lock-order probes — the spec verifies the forest advisory lock is
   *  taken BEFORE the moved row's FOR UPDATE from a second tx. */
  isHierarchyLockQueued(tx: BusinessTx, domain: number) {
    return isHierarchyLockQueued(tx, this.tenantId(), domain);
  }

  tryLockDepartment(tx: BusinessTx, id: string) {
    return tryLockDepartment(tx, this.tenantId(), id);
  }

  // ── P2-T9 import resolution (§7.2) ─────────────────────────────────
  //
  // Org refs resolve normalized-code-then-exact-name — the code leg
  // rides the finders above; these return every LIVE name match so the
  // resolver picks on cardinality (0 → unresolvable, >1 → ambiguous,
  // never auto-created). `active` is left to the write path's checks.

  listLegalEntitiesByName(tx: BusinessTx, name: string) {
    return listLegalEntitiesByName(tx, name);
  }
  listDepartmentsByName(tx: BusinessTx, name: string) {
    return listDepartmentsByName(tx, name);
  }
  listCostCentersByName(tx: BusinessTx, name: string) {
    return listCostCentersByName(tx, name);
  }
  listLocationsByName(tx: BusinessTx, name: string) {
    return listLocationsByName(tx, name);
  }
  listPositionsByCode(tx: BusinessTx, code: string) {
    return listPositionsByCode(tx, code);
  }
  listPositionsByTitle(tx: BusinessTx, title: string) {
    return listPositionsByTitle(tx, title);
  }
}

/**
 * The driver-error check the service maps to `ORG_DUPLICATE_CODE` —
 * re-exported here (the business twin of db-catalog's helper) because
 * `hrm/` may not reach `db-business` directly. Detects `23505` down
 * drizzle's `cause` chain.
 */
export {
  HIERARCHY_LOCK_DEPARTMENTS,
  HIERARCHY_LOCK_LEGAL_ENTITIES,
  isUniqueViolation,
  SEED_PLACEHOLDER_PASSWORD_HASH,
  SEED_SYSADMIN_ROLE_KEY,
} from "@myofficehrm/db-business";

export type {
  BusinessTx,
  CostCenterRow,
  DepartmentRow,
  GradeRow,
  HolidayCalendarRow,
  HolidayRow,
  LegalEntityRow,
  LifecyclePatch,
  ListOptions,
  LocationRow,
  OrgView,
  PositionRow,
  WorkScheduleRow,
};
