import {
  and,
  asc,
  count,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import type { OrgView } from "./org-queries.js";
import {
  updateGuarded,
  type PreconditionedUpdateResult,
  type RowversionPrecondition,
} from "./precondition.js";
import { SYSTEM_PRINCIPAL_ID } from "./seed.js";
import {
  addresses,
  bankAccounts,
  delegations,
  departments,
  emergencyContacts,
  employeeDependants,
  employeeDocuments,
  employeeNotes,
  employeeQualifications,
  employees,
  employeeSkills,
  employments,
  fileObjects,
  importJobs,
  isoCountries,
  isoSubdivisions,
  leaveRequests,
  legalEntities,
  lifecycleEvents,
  locations,
  outboxEvents,
  positions,
  reportExecutions,
  scheduledJobs,
  taxIdentifiers,
  terminations,
  userRoles,
  userTokens,
  workSchedules,
} from "./schema.js";

/**
 * Employee/Employment query functions (spec 03 §5 + employee-core
 * §§2–3, P2-T6) — same seam as `org-queries.ts`: the ONLY place
 * drizzle operators are composed for the people tables. Repositories
 * orchestrate them inside `withTenant()`; every read/write is already
 * RLS-scoped.
 *
 * Reads honor §10's lifecycle views via `opts.view` (same `lifecycleFilter`
 * semantics — the visibility layer is identical on domain entities;
 * what differs is domain state: employees filter on `status`, never an
 * `active` flag).
 */
export type EmployeeRow = typeof employees.$inferSelect;
export type AddressRow = typeof addresses.$inferSelect;
export type IsoCountryRow = typeof isoCountries.$inferSelect;
export type IsoSubdivisionRow = typeof isoSubdivisions.$inferSelect;
export type EmploymentRow = typeof employments.$inferSelect;
export type LifecycleEventRow = typeof lifecycleEvents.$inferSelect;
export type TerminationRow = typeof terminations.$inferSelect;
export type OutboxEventRow = typeof outboxEvents.$inferSelect;

export type EmployeeStatus = "active" | "onLeave" | "suspended" | "separated";
export type EmploymentStatus = "active" | "future" | "ended";
export type LifecycleEventType =
  | "hire"
  | "probation"
  | "confirmation"
  | "promotion"
  | "transfer"
  | "suspension"
  | "reinstatement"
  | "resignation"
  | "termination"
  | "rehire";
export type AddressType = "home" | "mailing" | "work";

export interface EmployeeListOptions {
  cursor?: string | undefined;
  limit: number;
  /** Domain-state filter (§10's domain-side counterpart of `active`). */
  status?: EmployeeStatus | undefined;
  /** §10's visibility view — defaults to "list". */
  view?: OrgView | undefined;
  managerId?: string | undefined;
  departmentId?: string | undefined;
  /** P2-T8 — the resolved row-scope bound: when set, only these ids
   *  satisfy (the caller unions its per-grant sets + the self axis). */
  ids?: readonly string[] | undefined;
  /** Case-insensitive substring over the directory columns — name,
   *  employee number, work email (the employees-page search box). */
  q?: string | undefined;
}

/** ILIKE pattern for a user-typed substring — the wildcard characters
 *  are data, not pattern syntax (backslash is ILIKE's default escape). */
function containsPattern(raw: string): string {
  return "%" + raw.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
}

function where(...clauses: (SQL | undefined)[]): SQL | undefined {
  const present = clauses.filter((c): c is SQL => c !== undefined);
  if (present.length === 0) return undefined;
  return and(...present);
}

function lifecycleFilter(view: OrgView | undefined): SQL | undefined {
  const v = view ?? "list";
  if (v === "archived") {
    return and(isNotNull(employees.deletedAt), isNull(employees.purgedAt));
  }
  if (v === "purged") {
    return and(isNotNull(employees.deletedAt), isNotNull(employees.purgedAt));
  }
  return isNull(employees.deletedAt);
}

// ── Employees ───────────────────────────────────────────────────────

export async function findEmployeeById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<EmployeeRow | undefined> {
  const q = tx
    .select()
    .from(employees)
    .where(eq(employees.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** The FOR NO KEY UPDATE variant — P3-T3's ledger write validates the
 *  employee is live under this lock: status/visibility writes (a
 *  separation, a purge stamp, a delete) serialize against it, while an
 *  FK-validation's implicit FOR KEY SHARE slips under it. NKU↔NKU DO
 *  conflict — two concurrent posts on the same employee serialize on
 *  this row — which is correct (conservative): the real distinction vs
 *  FOR UPDATE is that FOR UPDATE would ALSO block FOR KEY SHARE, so
 *  every insert that FK-references employees would queue behind a
 *  ledger post's liveness check. */
export async function findEmployeeByIdForNoKeyUpdate(
  tx: BusinessTx,
  id: string,
): Promise<EmployeeRow | undefined> {
  const rows = await tx
    .select()
    .from(employees)
    .where(eq(employees.id, id))
    .limit(1)
    .for("no key update");
  return rows[0];
}

/** The employee's business-date timezone INPUTS — leave.md §5.2's
 *  recorded fallback chain `WorkSchedule.timezone → LegalEntity.timezone
 *  → UTC`, returned as both legs: org rows store free text, so a
 *  corrupt schedule value must not dead-end the chain — the caller
 *  takes the first USABLE leg and falls to UTC. Unlocked read — the
 *  timezone is a rendering input, not a validation row. */
export async function findEmployeeTimezone(
  tx: BusinessTx,
  id: string,
): Promise<
  { workSchedule: string | null; legalEntity: string | null } | undefined
> {
  const rows = await tx
    .select({
      workSchedule: workSchedules.timezone,
      legalEntity: legalEntities.timezone,
    })
    .from(employees)
    .leftJoin(workSchedules, eq(workSchedules.id, employees.workScheduleId))
    .leftJoin(legalEntities, eq(legalEntities.id, employees.legalEntityId))
    .where(eq(employees.id, id))
    .limit(1);
  return rows[0];
}

export async function listEmployees(
  tx: BusinessTx,
  opts: EmployeeListOptions,
): Promise<EmployeeRow[]> {
  return tx
    .select()
    .from(employees)
    .where(
      where(
        lifecycleFilter(opts.view),
        opts.status === undefined
          ? undefined
          : eq(employees.status, opts.status),
        opts.managerId === undefined
          ? undefined
          : eq(employees.managerId, opts.managerId),
        opts.departmentId === undefined
          ? undefined
          : eq(employees.departmentId, opts.departmentId),
        opts.ids === undefined ? undefined : inArray(employees.id, opts.ids),
        opts.q === undefined || opts.q.trim() === ""
          ? undefined
          : or(
              ilike(employees.firstName, containsPattern(opts.q.trim())),
              ilike(employees.lastName, containsPattern(opts.q.trim())),
              ilike(employees.preferredName, containsPattern(opts.q.trim())),
              ilike(employees.employeeNumber, containsPattern(opts.q.trim())),
              ilike(employees.workEmail, containsPattern(opts.q.trim())),
            ),
        opts.cursor === undefined ? undefined : gt(employees.id, opts.cursor),
      ),
    )
    .orderBy(asc(employees.id))
    .limit(opts.limit);
}

/** §8.3's org-surface `read` cell — the ESS directory/team entry set
 *  (P2-T11): the tenant's LIVE coworkers (`separated` excluded — a
 *  directory lists current people, and `listDirectReports` already
 *  encodes that rule) joined to the display names a base-fields entry
 *  carries. Grouped columns are structurally absent from the
 *  projection — nothing downstream can leak them. */
export interface DirectoryListOptions {
  cursor?: string | undefined;
  limit: number;
  /** The resolved bound — the `team:read` subtree ids for `/team`;
   *  absent = the tenant-wide directory set. */
  ids?: readonly string[] | undefined;
}

/** The §8.3 directory-subset column set — `listDirectoryEntries`
 *  projects EXACTLY these and nothing more: a grouped column the DTO
 *  can't ship is never fetched (fetch-nothing-you-can't-serve, not
 *  fetch-and-withhold). */
export type DirectoryEntryEmployee = Pick<
  EmployeeRow,
  | "id"
  | "employeeNumber"
  | "firstName"
  | "preferredName"
  | "lastName"
  | "workEmail"
  | "status"
  | "departmentId"
  | "positionId"
  | "locationId"
  | "managerId"
>;

export interface DirectoryEntryRow {
  employee: DirectoryEntryEmployee;
  /** The ACTIVE employment's title (the employee row's mirrors carry
   *  the org refs but not this field). */
  jobTitle: string | null;
  departmentName: string | null;
  positionTitle: string | null;
  locationName: string | null;
}

export async function listDirectoryEntries(
  tx: BusinessTx,
  opts: DirectoryListOptions,
): Promise<DirectoryEntryRow[]> {
  return tx
    .select({
      employee: {
        id: employees.id,
        employeeNumber: employees.employeeNumber,
        firstName: employees.firstName,
        preferredName: employees.preferredName,
        lastName: employees.lastName,
        workEmail: employees.workEmail,
        status: employees.status,
        departmentId: employees.departmentId,
        positionId: employees.positionId,
        locationId: employees.locationId,
        managerId: employees.managerId,
      },
      jobTitle: employments.jobTitle,
      departmentName: departments.name,
      positionTitle: positions.title,
      locationName: locations.name,
    })
    .from(employees)
    .leftJoin(
      employments,
      and(
        eq(employments.employeeId, employees.id),
        eq(employments.status, "active"),
      ),
    )
    .leftJoin(departments, eq(departments.id, employees.departmentId))
    .leftJoin(positions, eq(positions.id, employees.positionId))
    .leftJoin(locations, eq(locations.id, employees.locationId))
    .where(
      where(
        isNull(employees.deletedAt),
        ne(employees.status, "separated"),
        opts.ids === undefined ? undefined : inArray(employees.id, opts.ids),
        opts.cursor === undefined ? undefined : gt(employees.id, opts.cursor),
      ),
    )
    .orderBy(asc(employees.id))
    .limit(opts.limit);
}

export interface InsertEmployeeInput {
  employeeNumber?: string | null | undefined;
  userId?: string | null | undefined;
  legalEntityId?: string | null | undefined;
  firstName: string;
  middleName?: string | null | undefined;
  lastName: string;
  preferredName?: string | null | undefined;
  workEmail?: string | null | undefined;
  personalEmail?: string | null | undefined;
  phone?: string | null | undefined;
  dateOfBirth?: string | null | undefined;
  status?: EmployeeStatus | undefined;
  departmentId?: string | null | undefined;
  positionId?: string | null | undefined;
  locationId?: string | null | undefined;
  managerId?: string | null | undefined;
  workScheduleId?: string | null | undefined;
  holidayCalendarId?: string | null | undefined;
  createdBy?: string | null | undefined;
}

export async function insertEmployee(
  tx: BusinessTx,
  tenantId: string,
  input: InsertEmployeeInput,
): Promise<EmployeeRow> {
  const rows = await tx
    .insert(employees)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("employees insert returned no row");
  return row;
}

/** §10's visibility patch on the domain profile — `deletedAt`/`purgedAt`
 *  only; `status` is NEVER writable through this patch (domain-owned). */
export interface EmployeeVisibilityPatch {
  deletedAt?: Date | null | undefined;
  purgedAt?: Date | null | undefined;
  deletedBy?: string | null | undefined;
  updatedBy?: string | null | undefined;
}

export interface UpdateEmployeePatch extends EmployeeVisibilityPatch {
  employeeNumber?: string | null | undefined;
  userId?: string | null | undefined;
  legalEntityId?: string | null | undefined;
  firstName?: string | undefined;
  middleName?: string | null | undefined;
  lastName?: string | undefined;
  preferredName?: string | null | undefined;
  workEmail?: string | null | undefined;
  personalEmail?: string | null | undefined;
  phone?: string | null | undefined;
  dateOfBirth?: string | null | undefined;
  status?: EmployeeStatus | undefined;
  departmentId?: string | null | undefined;
  positionId?: string | null | undefined;
  locationId?: string | null | undefined;
  managerId?: string | null | undefined;
  workScheduleId?: string | null | undefined;
  holidayCalendarId?: string | null | undefined;
  /** The custom-fields blob — written only through the studio engine's
   *  per-key merge output (config-engine §4.2); never a partial patch
   *  shape, always the whole merged object. */
  customFields?: Record<string, unknown> | undefined;
  /** The acting principal — stamped beside the rowversion bump. */
  updatedBy?: string | null | undefined;
}

export async function updateEmployee(
  tx: BusinessTx,
  id: string,
  patch: UpdateEmployeePatch,
): Promise<EmployeeRow | undefined> {
  const rows = await tx
    .update(employees)
    .set({
      ...patch,
      rowversion: sql`${employees.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(employees.id, id))
    .returning();
  return rows[0];
}

/** The editable record's save (`02` §10.1). An empty `patch` still bumps
 *  `rowversion`: the employee's version also covers its address rows. */
export function updateEmployeeRecord(
  tx: BusinessTx,
  id: string,
  patch: Omit<UpdateEmployeePatch, "updatedBy">,
  write: RowversionPrecondition & { actorId: string },
): Promise<PreconditionedUpdateResult<EmployeeRow>> {
  return updateGuarded(tx, employees, id, patch, write);
}

/**
 * leave.md §8.4's narrow dedicated seam — `active ↔ onLeave` ONLY,
 * the `from` asserted in the WHERE so a `suspended`/`separated` row
 * (or any other state) takes zero rows and NEVER moves. The lifecycle
 * writer stays the only path to `suspended`/`separated`; the edge
 * flip is causal-tx work (the leave decide/cancel spines) and never
 * the domain lifecycle. Returns the flipped row, or `undefined` when
 * the guard found no `from`-state row.
 */
export async function updateEmployeeOnLeaveEdge(
  tx: BusinessTx,
  employeeId: string,
  to: "onLeave" | "active",
  actorId?: string,
): Promise<EmployeeRow | undefined> {
  const from = to === "onLeave" ? "active" : "onLeave";
  const rows = await tx
    .update(employees)
    .set({
      rowversion: sql`${employees.rowversion} + 1`,
      status: to,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(and(eq(employees.id, employeeId), eq(employees.status, from)))
    .returning();
  return rows[0];
}

/** §4.4's manager-chain walk — same advisory-lock serialization the
 *  org forests use (`domain` arg on `acquireHierarchyLock`). */
export const HIERARCHY_LOCK_MANAGERS = 3;

/** Reports the employee DIRECTLY manages — the §3.2 separation flow's
 *  reassignment set: employed (not separated) + not tombstoned. */
export async function listDirectReports(
  tx: BusinessTx,
  managerId: string,
): Promise<EmployeeRow[]> {
  return tx
    .select()
    .from(employees)
    .where(
      and(
        eq(employees.managerId, managerId),
        isNull(employees.deletedAt),
        ne(employees.status, "separated"),
      ),
    )
    .orderBy(asc(employees.id));
}

export async function hardDeleteEmployee(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(employees).where(eq(employees.id, id));
}

// ── Row-scope resolution (P2-T8 — `03` §3 scope_* + employee-core §4.4/§8.2)
//
// `team:read` resolves to the holder's reporting subtree — a bounded
// recursive walk over the `managerId` mirror (the CURRENT reporting
// line; historical employments never scope reads). The same 25-hop
// budget as the write-side chain-walk (§4.4) caps the read; `UNION`
// (not ALL) de-dupes so a corrupt cycle still terminates. The walk is
// structural — lifecycle state does not prune the chain (an archived
// middle manager's reports remain reports); read-side lifecycle views
// filter afterwards.

/** Read-side parity with the write-side `MAX_MANAGER_HOPS` (§4.4). */
export const MANAGER_SUBTREE_MAX_DEPTH = 25;

export async function listSubtreeEmployeeIds(
  tx: BusinessTx,
  rootEmployeeId: string,
): Promise<string[]> {
  const result = await tx.execute(
    sql`WITH RECURSIVE subtree AS (
          SELECT id, 0 AS depth
          FROM business.employees
          WHERE id = ${rootEmployeeId}
          UNION
          SELECT e.id, s.depth + 1
          FROM business.employees e
          JOIN subtree s ON e.manager_id = s.id
          WHERE s.depth < ${MANAGER_SUBTREE_MAX_DEPTH}
        )
        SELECT id FROM subtree`,
  );
  return result.rows.map((r) => r.id as string);
}

/** `scope_department_id` bound — DIRECT membership only (the bound is
 *  the named department, not its subtree: expanding dept hierarchies
 *  is a config decision canon has not recorded). */
export async function listEmployeeIdsByDepartment(
  tx: BusinessTx,
  departmentId: string,
): Promise<string[]> {
  const rows = await tx
    .select({ id: employees.id })
    .from(employees)
    .where(eq(employees.departmentId, departmentId));
  return rows.map((r) => r.id);
}

/** `scope_location_id` bound — direct membership. */
export async function listEmployeeIdsByLocation(
  tx: BusinessTx,
  locationId: string,
): Promise<string[]> {
  const rows = await tx
    .select({ id: employees.id })
    .from(employees)
    .where(eq(employees.locationId, locationId));
  return rows.map((r) => r.id);
}

// ── Employments ─────────────────────────────────────────────────────

export async function findEmploymentById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<EmploymentRow | undefined> {
  const q = tx
    .select()
    .from(employments)
    .where(eq(employments.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function listEmploymentsByEmployee(
  tx: BusinessTx,
  employeeId: string,
): Promise<EmploymentRow[]> {
  return tx
    .select()
    .from(employments)
    .where(eq(employments.employeeId, employeeId))
    .orderBy(asc(employments.startDate), asc(employments.id));
}

/** §2.1's "one active employment" — the open-ended, non-future row. */
export async function findActiveEmployment(
  tx: BusinessTx,
  employeeId: string,
  forUpdate = false,
): Promise<EmploymentRow | undefined> {
  const q = tx
    .select()
    .from(employments)
    .where(
      and(
        eq(employments.employeeId, employeeId),
        eq(employments.status, "active"),
      ),
    )
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** §3.3 — the employment interval [startDate, endDate) containing a
 *  business date. Backdated events must bind to the period they
 *  actually affect, not whatever happens to be `active` now: a May
 *  promotion recorded after a September rehire targets the ENDED
 *  period that contains May (its fields are mover-keyed per row, so
 *  the current period is untouched). */
export async function findEmploymentAt(
  tx: BusinessTx,
  employeeId: string,
  date: string,
  forUpdate = false,
): Promise<EmploymentRow | undefined> {
  const q = tx
    .select()
    .from(employments)
    .where(
      and(
        eq(employments.employeeId, employeeId),
        lte(employments.startDate, date),
        or(isNull(employments.endDate), gt(employments.endDate, date)),
      ),
    )
    .orderBy(asc(employments.startDate), asc(employments.id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** §2.1 link — the User's linked Employee, if any (the partial unique
 *  makes this at most one row). */
export async function findEmployeeByUserId(
  tx: BusinessTx,
  userId: string,
): Promise<EmployeeRow | undefined> {
  const rows = await tx
    .select()
    .from(employees)
    .where(eq(employees.userId, userId))
    .limit(1);
  return rows[0];
}

const numberNorm = (n: string): string => n.trim().toUpperCase();

/** §2.1 normalize-compare: the number binds on the EMPLOYMENT row and
 *  is retired forever — checks every row, every lifecycle state. */
export async function findEmploymentByEmployeeNumber(
  tx: BusinessTx,
  employeeNumber: string,
): Promise<EmploymentRow | undefined> {
  const rows = await tx
    .select()
    .from(employments)
    .where(eq(employments.employeeNumberNormalized, numberNorm(employeeNumber)))
    .limit(1);
  return rows[0];
}

export interface InsertEmploymentInput {
  employeeId: string;
  legalEntityId: string;
  employeeNumber: string;
  employmentType?: string | null | undefined;
  employmentBasis?: string | null | undefined;
  startDate: string;
  endDate?: string | null | undefined;
  probationEndDate?: string | null | undefined;
  confirmationDate?: string | null | undefined;
  status?: EmploymentStatus | undefined;
  jobTitle?: string | null | undefined;
  departmentId?: string | null | undefined;
  positionId?: string | null | undefined;
  gradeId?: string | null | undefined;
  costCenterId?: string | null | undefined;
  locationId?: string | null | undefined;
  managerId?: string | null | undefined;
  createdBy?: string | null | undefined;
}

export async function insertEmployment(
  tx: BusinessTx,
  tenantId: string,
  input: InsertEmploymentInput,
): Promise<EmploymentRow> {
  const rows = await tx
    .insert(employments)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("employments insert returned no row");
  return row;
}

export interface UpdateEmploymentPatch {
  legalEntityId?: string | undefined;
  employeeNumber?: string | undefined;
  employmentType?: string | null | undefined;
  employmentBasis?: string | null | undefined;
  startDate?: string | undefined;
  endDate?: string | null | undefined;
  probationEndDate?: string | null | undefined;
  confirmationDate?: string | null | undefined;
  status?: EmploymentStatus | undefined;
  jobTitle?: string | null | undefined;
  departmentId?: string | null | undefined;
  positionId?: string | null | undefined;
  gradeId?: string | null | undefined;
  costCenterId?: string | null | undefined;
  locationId?: string | null | undefined;
  managerId?: string | null | undefined;
  /** The acting principal — stamped beside the rowversion bump. */
  updatedBy?: string | null | undefined;
}

export async function updateEmployment(
  tx: BusinessTx,
  id: string,
  patch: UpdateEmploymentPatch,
): Promise<EmploymentRow | undefined> {
  const rows = await tx
    .update(employments)
    .set({
      ...patch,
      rowversion: sql`${employments.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(employments.id, id))
    .returning();
  return rows[0];
}

// ── Lifecycle events (append-only — §3.1) ───────────────────────────

export interface InsertLifecycleEventInput {
  employeeId: string;
  type: LifecycleEventType;
  effectiveDate: string;
  payload?: unknown;
  reason?: string | null | undefined;
  actorId?: string | null | undefined;
  /** NULL = recorded-pending (§3.3 future-dated). */
  appliedAt?: Date | null | undefined;
  createdBy?: string | null | undefined;
}

export async function insertLifecycleEvent(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLifecycleEventInput,
): Promise<LifecycleEventRow> {
  const rows = await tx
    .insert(lifecycleEvents)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined)
    throw new Error("lifecycle_events insert returned no row");
  return row;
}

export async function listLifecycleEventsByEmployee(
  tx: BusinessTx,
  employeeId: string,
): Promise<LifecycleEventRow[]> {
  return tx
    .select()
    .from(lifecycleEvents)
    .where(eq(lifecycleEvents.employeeId, employeeId))
    .orderBy(
      asc(lifecycleEvents.effectiveDate),
      asc(lifecycleEvents.createdAt),
      asc(lifecycleEvents.id),
    );
}

/** The §3.3 mover map's source — events whose apply pass already ran. */
export async function listAppliedLifecycleEvents(
  tx: BusinessTx,
  employeeId: string,
): Promise<LifecycleEventRow[]> {
  return tx
    .select()
    .from(lifecycleEvents)
    .where(
      and(
        eq(lifecycleEvents.employeeId, employeeId),
        isNotNull(lifecycleEvents.appliedAt),
      ),
    )
    .orderBy(
      asc(lifecycleEvents.effectiveDate),
      asc(lifecycleEvents.createdAt),
    );
}

/** §3.2 separation guard — pending (recorded-future) events that would
 *  assign someone to the departing manager on/after the separation
 *  date. The window differs by type: a transfer/promotion assigns at
 *  its effective date; a pending rehire materializes the assignment
 *  EITHER when the event applies (its row didn't exist before) OR when
 *  the proposed `employment.startDate` lands — whichever reaches past
 *  the separation is a conflict, so both dates arm the window. Dead
 *  rows don't count: a transfer bound to an employment that no longer
 *  covers its date can never land the assignment, and rows superseded
 *  by a `correctsEventId` correction never apply. */
export async function listPendingAssignmentsToManager(
  tx: BusinessTx,
  managerId: string,
  fromDate: string,
): Promise<LifecycleEventRow[]> {
  return tx
    .select()
    .from(lifecycleEvents)
    .where(
      and(
        isNull(lifecycleEvents.appliedAt),
        or(
          and(
            inArray(lifecycleEvents.type, ["transfer", "promotion"]),
            gte(lifecycleEvents.effectiveDate, fromDate),
            sql`${lifecycleEvents.payload} -> 'changes' -> 'managerId' ->> 'to' = ${managerId}`,
            sql`EXISTS (
              SELECT 1 FROM business.employments e
              WHERE e.tenant_id = ${lifecycleEvents.tenantId}
                AND e.id::text = ${lifecycleEvents.payload} ->> 'employmentId'
                AND (e.end_date IS NULL OR e.end_date > ${lifecycleEvents.effectiveDate})
            )`,
          ),
          and(
            eq(lifecycleEvents.type, "rehire"),
            sql`${lifecycleEvents.payload} -> 'employment' ->> 'managerId' = ${managerId}`,
            or(
              gte(lifecycleEvents.effectiveDate, fromDate),
              sql`${lifecycleEvents.payload} -> 'employment' ->> 'startDate' >= ${fromDate}`,
            ),
          ),
        ),
        sql`NOT EXISTS (
          SELECT 1 FROM business.lifecycle_events le
          WHERE le.tenant_id = ${lifecycleEvents.tenantId}
            AND le.payload ->> 'correctsEventId' = ${lifecycleEvents.id}::text
        )`,
      ),
    )
    .orderBy(asc(lifecycleEvents.effectiveDate));
}

/** §3.2 separation guard — scheduled (status='future') employments that
 *  would activate under the departing manager on/after the separation
 *  date. The row already carries `managerId`; activation writes no
 *  event. */
export async function listScheduledEmploymentsManagedBy(
  tx: BusinessTx,
  managerId: string,
  fromDate: string,
): Promise<EmploymentRow[]> {
  return tx
    .select()
    .from(employments)
    .where(
      and(
        eq(employments.managerId, managerId),
        eq(employments.status, "future"),
        gte(employments.startDate, fromDate),
      ),
    )
    .orderBy(asc(employments.startDate));
}

/** Pending events bound to one employment row — the retarget check
 *  behind the scheduled-employment conflict: a pending manager change
 *  on the row means the recorded assignment is already being
 *  corrected, so it isn't a live conflict. */
export async function listPendingEventsForEmployment(
  tx: BusinessTx,
  employmentId: string,
): Promise<LifecycleEventRow[]> {
  return tx
    .select()
    .from(lifecycleEvents)
    .where(
      and(
        isNull(lifecycleEvents.appliedAt),
        sql`${lifecycleEvents.payload} ->> 'employmentId' = ${employmentId}`,
      ),
    );
}

/** Demo-seed idempotency — the natural key a seeded event owns. */
export async function lifecycleEventExists(
  tx: BusinessTx,
  key: { employeeId: string; type: LifecycleEventType; effectiveDate: string },
): Promise<boolean> {
  const rows = await tx
    .select({ id: lifecycleEvents.id })
    .from(lifecycleEvents)
    .where(
      and(
        eq(lifecycleEvents.employeeId, key.employeeId),
        eq(lifecycleEvents.type, key.type),
        eq(lifecycleEvents.effectiveDate, key.effectiveDate),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

// ── Terminations ────────────────────────────────────────────────────

export interface InsertTerminationInput {
  employmentId: string;
  terminationDate: string;
  lastWorkingDate: string;
  reasonCode: string;
  reason?: string | null | undefined;
  noticePeriodDays?: number | null | undefined;
  actorId?: string | null | undefined;
  workflowInstanceId?: string | null | undefined;
  createdBy?: string | null | undefined;
}

export async function insertTermination(
  tx: BusinessTx,
  tenantId: string,
  input: InsertTerminationInput,
): Promise<TerminationRow> {
  const rows = await tx
    .insert(terminations)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("terminations insert returned no row");
  return row;
}

export async function findTerminationByEmployment(
  tx: BusinessTx,
  employmentId: string,
): Promise<TerminationRow | undefined> {
  const rows = await tx
    .select()
    .from(terminations)
    .where(eq(terminations.employmentId, employmentId))
    .limit(1);
  return rows[0];
}

// ── Addresses ───────────────────────────────────────────────────────

/** ISO-3166 value lookup (P4-T11/D-P3-5). The reference tables are
 *  platform-global rows in the business schema, so they ride the same
 *  tenant transaction without becoming tenant data or a cross-schema
 *  dependency. Input is normalized to the ISO upper-case code shape. */
export async function findIsoCountryByAlpha2(
  tx: BusinessTx,
  alpha2: string,
): Promise<IsoCountryRow | undefined> {
  const rows = await tx
    .select()
    .from(isoCountries)
    .where(eq(isoCountries.alpha2, alpha2.trim().toUpperCase()))
    .limit(1);
  return rows[0];
}

/** Whether the catalog has real ISO-3166-2 subdivisions for a country.
 *  The source snapshot pads subdivision-less countries with a synthetic
 *  `<CC>-<CC>` country row; those rows are not ISO subdivisions and must
 *  not force callers to invent a code. */
export async function hasIsoSubdivisions(
  tx: BusinessTx,
  countryAlpha2: string,
): Promise<boolean> {
  const rows = await tx
    .select({ n: count() })
    .from(isoSubdivisions)
    .where(
      and(
        eq(isoSubdivisions.countryAlpha2, countryAlpha2.trim().toUpperCase()),
        sql`${isoSubdivisions.code} <> ${isoSubdivisions.countryAlpha2} || '-' || ${isoSubdivisions.countryAlpha2}`,
      ),
    );
  return Number(rows[0]?.n ?? 0) > 0;
}

/** ISO-3166-2 lookup constrained to the parent alpha-2 country. */
export async function findIsoSubdivisionByCode(
  tx: BusinessTx,
  countryAlpha2: string,
  code: string,
): Promise<IsoSubdivisionRow | undefined> {
  const rows = await tx
    .select()
    .from(isoSubdivisions)
    .where(
      and(
        eq(isoSubdivisions.countryAlpha2, countryAlpha2.trim().toUpperCase()),
        eq(isoSubdivisions.code, code.trim().toUpperCase()),
      ),
    )
    .limit(1);
  return rows[0];
}

export async function listAddressesByEmployee(
  tx: BusinessTx,
  employeeId: string,
): Promise<AddressRow[]> {
  return tx
    .select()
    .from(addresses)
    .where(eq(addresses.employeeId, employeeId))
    .orderBy(asc(addresses.type));
}

export interface AddressBody {
  /** Optional so sparse updates write only supplied keys — a key absent
   *  from the object never reaches the SET clause (drizzle skips
   *  undefined), which is what keeps concurrent edits to unrelated
   *  fields from clobbering each other. Insert validity (line1 present)
   *  is the service layer's contract. */
  line1?: string | undefined;
  line2?: string | null | undefined;
  city?: string | null | undefined;
  state?: string | null | undefined;
  postalCode?: string | null | undefined;
  country?: string | null | undefined;
}

/** §2.2 — the (employee, type) unique makes replace-by-update the
 *  whole write path: insert, or update the row the unique names. */
export async function upsertAddress(
  tx: BusinessTx,
  tenantId: string,
  employeeId: string,
  type: AddressType,
  body: AddressBody,
  actorId?: string,
): Promise<AddressRow> {
  const existing = await tx
    .select()
    .from(addresses)
    .where(and(eq(addresses.employeeId, employeeId), eq(addresses.type, type)))
    .limit(1);
  if (existing[0] !== undefined) {
    const rows = await tx
      .update(addresses)
      .set({
        ...body,
        rowversion: sql`${addresses.rowversion} + 1`,
        shapeVersion: 2,
        ...(actorId === undefined ? {} : { updatedBy: actorId }),
        updatedAt: new Date(),
      })
      .where(eq(addresses.id, existing[0].id))
      .returning();
    return rows[0]!;
  }
  if (typeof body.line1 !== "string" || body.line1 === "") {
    // Unreachable through the api — the service enforces line1 on the
    // insert path — but the type system can't carry that guarantee, and
    // a row without line1 is not a valid address.
    throw new Error("upsertAddress insert requires line1");
  }
  const rows = await tx
    .insert(addresses)
    .values({
      tenantId,
      employeeId,
      type,
      ...body,
      line1: body.line1,
      shapeVersion: 2,
      ...(actorId === undefined ? {} : { createdBy: actorId }),
    })
    .returning();
  return rows[0]!;
}

export async function deleteAddress(
  tx: BusinessTx,
  employeeId: string,
  type: AddressType,
): Promise<boolean> {
  const rows = await tx
    .delete(addresses)
    .where(and(eq(addresses.employeeId, employeeId), eq(addresses.type, type)))
    .returning({ id: addresses.id });
  return rows.length > 0;
}

// ── Outbox (D14 — spec 03 §8 OutboxEvent) ───────────────────────────

export interface InsertOutboxEventInput {
  /** Optional caller-minted id — transactional workflow triggers need the
   * event id inside the same write tx before the outbox row exists. */
  id?: string | undefined;
  type: string;
  payload: unknown;
  occurredAt?: Date | undefined;

  createdBy?: string | null | undefined;
}

export async function insertOutboxEvent(
  tx: BusinessTx,
  tenantId: string,
  input: InsertOutboxEventInput,
): Promise<OutboxEventRow> {
  const rows = await tx
    .insert(outboxEvents)
    .values({
      tenantId,
      ...(input.id === undefined ? {} : { id: input.id }),
      type: input.type,
      payload: input.payload,
      occurredAt: input.occurredAt ?? new Date(),
      createdBy: input.createdBy ?? SYSTEM_PRINCIPAL_ID,
    })
    .returning();
  const row = rows[0];
  if (row === undefined)
    throw new Error("outbox_events insert returned no row");
  return row;
}

export async function findOutboxEventById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<OutboxEventRow | undefined> {
  const q = tx
    .select()
    .from(outboxEvents)
    .where(eq(outboxEvents.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** The in-process dispatcher's work set — undispatched rows, oldest
 *  first, row-locked so concurrent drains skip each other. */
/** The dispatcher's claim set — `types` restricts to event types a
 *  handler is registered for. Rows with NO matching handler stay
 *  pending deliberately: marking them dispatched would silently drop
 *  work for any subscriber that registers later, and unclaimable rows
 *  in the claim set would starve deliverable ones behind the LIMIT. */
export async function listPendingOutboxEvents(
  tx: BusinessTx,
  opts?: { limit?: number; types?: readonly string[] },
): Promise<OutboxEventRow[]> {
  return tx
    .select()
    .from(outboxEvents)
    .where(
      and(
        isNull(outboxEvents.dispatchedAt),
        opts?.types !== undefined
          ? inArray(outboxEvents.type, [...opts.types])
          : undefined,
      ),
    )
    .orderBy(asc(outboxEvents.occurredAt), asc(outboxEvents.id))
    .limit(opts?.limit ?? 100)
    .for("update", { skipLocked: true });
}

export async function markOutboxEventDispatched(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx
    .update(outboxEvents)
    .set({
      rowversion: sql`${outboxEvents.rowversion} + 1`,
      dispatchedAt: new Date(),
      lastError: null,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(eq(outboxEvents.id, id));
}

export async function recordOutboxEventFailure(
  tx: BusinessTx,
  id: string,
  error: string,
): Promise<void> {
  await tx
    .update(outboxEvents)
    .set({
      rowversion: sql`${outboxEvents.rowversion} + 1`,
      attempts: sql`${outboxEvents.attempts} + 1`,
      lastError: error,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(eq(outboxEvents.id, id));
}

export async function listOutboxEvents(
  tx: BusinessTx,
  opts: { type?: string | undefined; limit?: number | undefined } = {},
): Promise<OutboxEventRow[]> {
  return tx
    .select()
    .from(outboxEvents)
    .where(
      opts.type === undefined ? undefined : eq(outboxEvents.type, opts.type),
    )
    .orderBy(asc(outboxEvents.occurredAt), asc(outboxEvents.id))
    .limit(opts.limit ?? 500);
}

// ── Reference counts (§10 hard-delete gate — both directions) ───────
//
// Employee → org refs are RESTRICT FKs, so the org entity's gate counts
// them; Employee/Employment inbound refs feed the employee gate.
// Counters ignore lifecycle state — a RESTRICT FK doesn't care whether
// the referencing row is archived (org-queries' rule, same seam).

async function countWhere(
  tx: BusinessTx,
  table:
    | typeof employees
    | typeof employments
    | typeof lifecycleEvents
    | typeof userTokens
    | typeof departments
    | typeof userRoles,
  clause: SQL,
): Promise<number> {
  const rows = await tx.select({ n: count() }).from(table).where(clause);
  return rows[0]?.n ?? 0;
}

// inbound → employee (the employee hard-delete gate)
export function countEmploymentsByEmployee(tx: BusinessTx, employeeId: string) {
  return countWhere(tx, employments, eq(employments.employeeId, employeeId));
}
export function countLifecycleEventsByEmployee(
  tx: BusinessTx,
  employeeId: string,
) {
  return countWhere(
    tx,
    lifecycleEvents,
    eq(lifecycleEvents.employeeId, employeeId),
  );
}
export function countDirectReportsOf(tx: BusinessTx, managerId: string) {
  return countWhere(tx, employees, eq(employees.managerId, managerId));
}
export function countEmploymentsByManager(tx: BusinessTx, managerId: string) {
  return countWhere(tx, employments, eq(employments.managerId, managerId));
}
export function countDepartmentsByManager(tx: BusinessTx, managerId: string) {
  return countWhere(tx, departments, eq(departments.managerId, managerId));
}
export function countUserTokensByEmployee(tx: BusinessTx, employeeId: string) {
  return countWhere(tx, userTokens, eq(userTokens.employeeId, employeeId));
}
export function countUserRolesScopedToManager(
  tx: BusinessTx,
  managerId: string,
) {
  return countWhere(tx, userRoles, eq(userRoles.scopeManagerId, managerId));
}

// inbound → org entities (the P2-T5 stubs this card wires)
export function countEmployeesByPosition(tx: BusinessTx, positionId: string) {
  return countWhere(tx, employees, eq(employees.positionId, positionId));
}
export function countEmploymentsByPosition(tx: BusinessTx, positionId: string) {
  return countWhere(tx, employments, eq(employments.positionId, positionId));
}
export function countEmploymentsByGrade(tx: BusinessTx, gradeId: string) {
  return countWhere(tx, employments, eq(employments.gradeId, gradeId));
}
export function countEmploymentsByCostCenter(
  tx: BusinessTx,
  costCenterId: string,
) {
  return countWhere(
    tx,
    employments,
    eq(employments.costCenterId, costCenterId),
  );
}
export function countEmployeesByLocation(tx: BusinessTx, locationId: string) {
  return countWhere(tx, employees, eq(employees.locationId, locationId));
}
export function countEmploymentsByLocation(tx: BusinessTx, locationId: string) {
  return countWhere(tx, employments, eq(employments.locationId, locationId));
}
export function countEmployeesByDepartment(
  tx: BusinessTx,
  departmentId: string,
) {
  return countWhere(tx, employees, eq(employees.departmentId, departmentId));
}
export function countEmploymentsByDepartment(
  tx: BusinessTx,
  departmentId: string,
) {
  return countWhere(
    tx,
    employments,
    eq(employments.departmentId, departmentId),
  );
}
export function countEmployeesByLegalEntity(
  tx: BusinessTx,
  legalEntityId: string,
) {
  return countWhere(tx, employees, eq(employees.legalEntityId, legalEntityId));
}
export function countEmploymentsByLegalEntity(
  tx: BusinessTx,
  legalEntityId: string,
) {
  return countWhere(
    tx,
    employments,
    eq(employments.legalEntityId, legalEntityId),
  );
}
export function countEmployeesByWorkSchedule(
  tx: BusinessTx,
  workScheduleId: string,
) {
  return countWhere(
    tx,
    employees,
    eq(employees.workScheduleId, workScheduleId),
  );
}
export function countEmployeesByHolidayCalendar(
  tx: BusinessTx,
  calendarId: string,
) {
  return countWhere(tx, employees, eq(employees.holidayCalendarId, calendarId));
}

// ── Fixture seam (integration specs only) ───────────────────────────

/** Deletes what app_runtime lawfully CAN of the CURRENT TENANT's
 *  people rows — spec teardown only (mirrors `purgeOrgData`). Three
 *  tables stay by design: `lifecycle_events` and
 *  `compensation_records` are append-only by grant (§3.1/§2.3 —
 *  REVOKE DELETE holds even for fixtures, same posture as
 *  `audit_logs`), and `employees` is anchored by the events' RESTRICT
 *  FK. The surviving employees RELEASE their org references so
 *  `purgeOrgData` can still retire the org set — a leaked employee
 *  holding positionId/departmentId would otherwise RESTRICT-block the
 *  org teardown. `userId` releases the same way: a linked employee
 *  RESTRICT-blocks the spec-user teardown otherwise.
 *
 *  This is the RUNTIME-tier purge — what `app_runtime` lawfully can.
 *  P2-T14 (adr/0007 cond 12): the owner-tier scoped-erasure engine in
 *  `./erasure.ts` is manifest-driven (`ERASURE_MANIFEST`), and so is
 *  `dropTenantFixtures` — but THIS list is a separate explicit
 *  enumeration, narrower by grant: it skips what app_runtime can't
 *  delete (compensation_records, lifecycle_events) and releases the
 *  employees row instead of deleting it (anchored by the events'
 *  RESTRICT FK). So leave.md §15's seam stays singular in REGISTRY
 *  but dual in COVERAGE: a new `employeeId`-keyed table registers in
 *  the manifest once (the schema-diff test enforces), and then needs
 *  a deliberate decision HERE — delete it, skip it as grant-exempt,
 *  or release its pointers — or the runtime purge silently leaves it. */
export async function purgeEmployeeData(tx: BusinessTx): Promise<void> {
  await tx.delete(outboxEvents);
  // P2-T9 — the job queue has no dependents; import_jobs RESTRICTs its
  // FileObject, so it releases before the file row set below.
  await tx.delete(scheduledJobs);
  await tx.delete(importJobs);
  await tx.delete(terminations);
  // P2-T10 — the sensitive trio is CASCADE-parented (valueless-child).
  // compensation_records is NOT deleted here: its app_runtime grant is
  // SELECT,INSERT + UPDATE(effective_to, rowversion) — append-only like
  // lifecycle_events, so the REVOKE holds even for fixtures and its
  // rows stay with the (surviving) employees row. bank/tax ARE
  // mutable rows — the deletes are lawful.
  await tx.delete(bankAccounts);
  await tx.delete(taxIdentifiers);
  await tx.delete(addresses);
  // P3-T1 — the leave set is entirely grant-exempt here: NONE of the
  // six employeeId-keyed tables carries a DELETE grant at runtime
  // (entitlements/adjustments are append-only SELECT,INSERT; requests/
  // balances/workflow pair/notifications are SELECT,INSERT,UPDATE —
  // leave.md §14). The REVOKEs hold even for fixtures, so those rows
  // stay with the surviving employees row — the owner-tier engine is
  // their shred path. But leave_requests' attachment ref RESTRICTs its
  // FileObject, so it releases (UPDATE is granted) before the file row
  // set below — the same pointer-release stance as the employees row.
  await tx.update(leaveRequests).set({
    rowversion: sql`${leaveRequests.rowversion} + 1`,
    attachmentFileObjectId: null,
    updatedBy: SYSTEM_PRINCIPAL_ID,
    updatedAt: new Date(),
  });
  // P2-T8 — the §6 row set is CASCADE-parented (valueless without the
  // employee); the qualification's FileObject RESTRICTs, so the qual
  // rows release their file references first.
  await tx.delete(employeeQualifications);
  await tx.delete(employeeNotes);
  await tx.delete(emergencyContacts);
  await tx.delete(employeeDependants);
  await tx.delete(employeeSkills);
  await tx.delete(delegations);
  // P2-T7 — documents RESTRICT their employee AND their file object;
  // dependents order before referents (docs, then the files they own).
  await tx.delete(employeeDocuments);
  // P5-T7 — report executions RESTRICT their artifact FileObject, and
  // app_runtime holds NO delete on either report table by design
  // (execution metadata is retained; definitions carry execution
  // history). The shredder therefore releases the artifact LINKAGE
  // (UPDATE is granted) so the file row set can die, and the execution
  // + definition rows simply stay in the disposable test tenant — the
  // same stance compensation_records/lifecycle_events already take.
  await tx.update(reportExecutions).set({
    rowversion: sql`${reportExecutions.rowversion} + 1`,
    fileObjectId: null,
    updatedBy: SYSTEM_PRINCIPAL_ID,
    updatedAt: new Date(),
  });
  await tx.delete(fileObjects);
  await tx.delete(employments);
  await tx.update(employees).set({
    rowversion: sql`${employees.rowversion} + 1`,
    legalEntityId: null,
    departmentId: null,
    positionId: null,
    locationId: null,
    workScheduleId: null,
    holidayCalendarId: null,
    userId: null,
    updatedBy: SYSTEM_PRINCIPAL_ID,
    updatedAt: new Date(),
  });
}

/** §7.3 — the second import anchor: normalized `lower(btrim(work_email))`
 *  match against live employees. `work_email` has no generated column
 *  (unlike employments.employee_number) so normalization is inline.
 *  Live-only — a deleted/purged row isn't an import anchor target.
 *  Returns the match LIST (≤2): work_email isn't unique — a shared
 *  mailbox yields multiple live rows and the caller must reject the
 *  anchor as ambiguous rather than silently pick one. */
export async function listEmployeesByWorkEmail(
  tx: BusinessTx,
  email: string,
): Promise<EmployeeRow[]> {
  const normalized = email.trim().toLowerCase();
  if (normalized === "") return [];
  return tx
    .select()
    .from(employees)
    .where(
      and(
        sql`lower(btrim(${employees.workEmail})) = ${normalized}`,
        isNull(employees.deletedAt),
        isNull(employees.purgedAt),
      ),
    )
    .limit(2);
}

/** §3.3 (P2-T9) — the sweep's work set: pending events past their
 *  effective date, excluding rows superseded by a newer event's
 *  `correctsEventId` (a superseded event never applies — it stays
 *  `applied_at` NULL forever, truthful to "the mutation never landed").
 *  Application order is effective-date-then-record order so later
 *  movers observe the earlier event's writes. */
export async function listDueLifecycleEvents(
  tx: BusinessTx,
  today: string,
): Promise<LifecycleEventRow[]> {
  return tx
    .select()
    .from(lifecycleEvents)
    .where(
      and(
        isNull(lifecycleEvents.appliedAt),
        lte(lifecycleEvents.effectiveDate, today),
        sql`NOT EXISTS (
          SELECT 1 FROM business.lifecycle_events newer
          WHERE newer.tenant_id = ${lifecycleEvents.tenantId}
            AND newer.payload ->> 'correctsEventId' = ${lifecycleEvents.id}::text
        )`,
      ),
    )
    .orderBy(
      asc(lifecycleEvents.effectiveDate),
      asc(lifecycleEvents.createdAt),
    );
}

/** §3.3 (P2-T9) — the recorded applied_at seam (the lifecycle_events.applied_at seam): the
 *  table stays SELECT+INSERT append-only for app_runtime and the sweep
 *  marks application through the narrow `UPDATE (applied_at, rowversion)`
 *  column grant. The event row is immutable otherwise — only its application
 *  timestamp is a live value. */
export async function markLifecycleEventApplied(
  tx: BusinessTx,
  id: string,
  appliedAt: Date,
): Promise<void> {
  await tx
    .update(lifecycleEvents)
    .set({
      rowversion: sql`${lifecycleEvents.rowversion} + 1`,
      appliedAt,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: appliedAt,
    })
    .where(eq(lifecycleEvents.id, id));
}

/** §5.2/`06` §4 (P2-T9) — the `document.expiring` sweep's SECOND work
 *  set: qualifications whose `expiryDate` lands inside a notice window
 *  fire the same event with `kind:'qualification'` (credential-expiry
 *  notices — the §6 spec text's recorded scope). Qualification rows
 *  aren't §10-profiled — live set is the whole table. */
export async function listExpiringQualifications(
  tx: BusinessTx,
  fromDate: string,
  toDate: string,
): Promise<(typeof employeeQualifications.$inferSelect)[]> {
  return tx
    .select()
    .from(employeeQualifications)
    .where(
      and(
        isNotNull(employeeQualifications.expiryDate),
        sql`${employeeQualifications.expiryDate} >= ${fromDate}`,
        sql`${employeeQualifications.expiryDate} <= ${toDate}`,
      ),
    )
    .orderBy(asc(employeeQualifications.expiryDate));
}
