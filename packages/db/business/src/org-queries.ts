import {
  and,
  asc,
  count,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  sql,
  type Column,
  type SQL,
} from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { SYSTEM_PRINCIPAL_ID } from "./seed.js";
import {
  costCenters,
  departments,
  grades,
  holidayCalendars,
  holidays,
  legalEntities,
  locations,
  positions,
  workSchedules,
} from "./schema.js";

/**
 * Org-structure query functions (spec 03 §4 + §10, P2-T5) — same seam
 * as `queries.ts`: the ONLY place drizzle operators are composed for
 * the org tables. Repositories orchestrate them inside `withTenant()`;
 * every read/write is already RLS-scoped.
 *
 * Reads honor §10's three lifecycle views via `opts.view`:
 *   list     → `deleted_at IS NULL`                              (default)
 *   archived → `deleted_at IS NOT NULL AND purged_at IS NULL`
 *   purged   → `deleted_at IS NOT NULL AND purged_at IS NOT NULL`
 * Point-lookups by id deliberately carry NO state filter — §10: state
 * checks apply to list reads and write-side reference validation only.
 */
export type LegalEntityRow = typeof legalEntities.$inferSelect;
export type DepartmentRow = typeof departments.$inferSelect;
export type GradeRow = typeof grades.$inferSelect;
export type PositionRow = typeof positions.$inferSelect;
export type CostCenterRow = typeof costCenters.$inferSelect;
export type LocationRow = typeof locations.$inferSelect;
export type WorkScheduleRow = typeof workSchedules.$inferSelect;
export type HolidayCalendarRow = typeof holidayCalendars.$inferSelect;
export type HolidayRow = typeof holidays.$inferSelect;

/** Sparse patch where an explicit `undefined` value means
 *  "leave unchanged" — under `exactOptionalPropertyTypes` a plain
 *  `Partial<T>` rejects `T | undefined` assignments. */
export type Patch<T> = { [K in keyof T]?: T[K] | undefined };

/** §10's three lifecycle views — `list` is the default surface. */
export type OrgView = "list" | "archived" | "purged";

export interface ListOptions {
  /** Rows after this id (keyset on the PK — deterministic page order). */
  cursor?: string | undefined;
  /** Cap — service clamps before calling. */
  limit: number;
  /** active = null → all; true/false → filtered. */
  active?: boolean | undefined;
  /** Lifecycle view — defaults to "list". */
  view?: OrgView | undefined;
}

/** Lifecycle columns every org table carries (§10) — transitions write
 *  them through the update patch type in one statement. */
export interface LifecyclePatch {
  deletedAt?: Date | null | undefined;
  purgedAt?: Date | null | undefined;
  deletedBy?: string | null | undefined;
  updatedBy?: string | null | undefined;
}

/** The view → WHERE mapping (§10) — one shared builder so all nine
 *  list functions express the same rule. */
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

const codeNorm = (code: string): string => code.trim().toUpperCase();

// ── Legal entities ──────────────────────────────────────────────────

export async function findLegalEntityById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<LegalEntityRow | undefined> {
  const q = tx
    .select()
    .from(legalEntities)
    .where(eq(legalEntities.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** The REFERENCE-VALIDATION lock — a write referencing a LegalEntity
 *  (leave.md §3.3's eligibility ids) holds the row FOR NO KEY UPDATE
 *  through commit: deletes, key-column updates (incl. reparent
 *  writes), and non-key updates (archive's `deleted_at`/`active`) all
 *  conflict and serialize. FOR KEY SHARE does NOT — Postgres takes it
 *  implicitly validating the self-FK on reparent, so a reparent's
 *  parent check coexists with a held NO KEY UPDATE instead of
 *  cycling into a deadlock.
 *  ONE statement, `ORDER BY id`: the documented ordering semantics
 *  ("ORDER BY is applied first") mean LockRows pulls the SORTED row
 *  stream — locks land in id order deterministically, which kills
 *  writer/writer order cycles AND makes a later id's wait proof the
 *  earlier ids are held. Ids are deduped — one round trip. */
export async function lockLegalEntitiesByIds(
  tx: BusinessTx,
  ids: string[],
): Promise<LegalEntityRow[]> {
  const uniq = [...new Set(ids)];
  if (uniq.length === 0) return [];
  return tx
    .select()
    .from(legalEntities)
    .where(inArray(legalEntities.id, uniq))
    .orderBy(asc(legalEntities.id))
    .for("no key update");
}

export async function findLegalEntityByCode(
  tx: BusinessTx,
  code: string,
): Promise<LegalEntityRow | undefined> {
  const rows = await tx
    .select()
    .from(legalEntities)
    .where(eq(legalEntities.codeNormalized, codeNorm(code)))
    .limit(1);
  return rows[0];
}

export async function listLegalEntities(
  tx: BusinessTx,
  opts: ListOptions,
): Promise<LegalEntityRow[]> {
  return tx
    .select()
    .from(legalEntities)
    .where(
      where(
        lifecycleFilter(legalEntities, opts.view),
        opts.active === undefined
          ? undefined
          : eq(legalEntities.active, opts.active),
        opts.cursor === undefined
          ? undefined
          : gt(legalEntities.id, opts.cursor),
      ),
    )
    .orderBy(asc(legalEntities.id))
    .limit(opts.limit);
}

export interface InsertLegalEntityInput {
  name: string;
  code: string;
  businessRegistrationNumber?: string | undefined;
  taxNumber?: string | undefined;
  logoFileObjectId?: string | undefined;
  country: string;
  currencyCode: string;
  timezone: string;
  parentEntityId?: string | null | undefined;
  active?: boolean | undefined;
  createdBy?: string | null | undefined;
}

export async function insertLegalEntity(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLegalEntityInput,
): Promise<LegalEntityRow> {
  const rows = await tx
    .insert(legalEntities)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined)
    throw new Error("legal_entities insert returned no row");
  return row;
}

export async function updateLegalEntity(
  tx: BusinessTx,
  id: string,
  patch: Patch<InsertLegalEntityInput> & LifecyclePatch,
): Promise<LegalEntityRow | undefined> {
  const rows = await tx
    .update(legalEntities)
    .set({
      ...patch,
      rowversion: sql`${legalEntities.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(legalEntities.id, id))
    .returning();
  return rows[0];
}

// ── Departments ─────────────────────────────────────────────────────

export async function findDepartmentById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<DepartmentRow | undefined> {
  const q = tx
    .select()
    .from(departments)
    .where(eq(departments.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** Code-holder lookup — UNFILTERED on state: §10's code-reservation
 *  means an archived/purged row still owns its code, so the dup-code
 *  check must see tombstones to name the holder. */
export async function findDepartmentByCode(
  tx: BusinessTx,
  code: string,
): Promise<DepartmentRow | undefined> {
  const rows = await tx
    .select()
    .from(departments)
    .where(eq(departments.codeNormalized, codeNorm(code)))
    .limit(1);
  return rows[0];
}

export async function listDepartments(
  tx: BusinessTx,
  opts: ListOptions,
): Promise<DepartmentRow[]> {
  return tx
    .select()
    .from(departments)
    .where(
      where(
        lifecycleFilter(departments, opts.view),
        opts.active === undefined
          ? undefined
          : eq(departments.active, opts.active),
        opts.cursor === undefined ? undefined : gt(departments.id, opts.cursor),
      ),
    )
    .orderBy(asc(departments.id))
    .limit(opts.limit);
}

/** ALL children of a parent in EVERY lifecycle state (or all roots
 *  when parentId is null) — the descendant-closure walk must see
 *  archived children too: an archived row can be restored, so hiding
 *  it here would let a re-entity strand it under the wrong entity. */
export async function listDepartmentChildren(
  tx: BusinessTx,
  parentId: string | null,
): Promise<DepartmentRow[]> {
  return tx
    .select()
    .from(departments)
    .where(
      parentId === null
        ? isNull(departments.parentDepartmentId)
        : eq(departments.parentDepartmentId, parentId),
    );
}

export interface InsertDepartmentInput {
  legalEntityId?: string | null | undefined;
  name: string;
  code: string;
  parentDepartmentId?: string | null | undefined;
  managerId?: string | null | undefined;
  active?: boolean | undefined;
  createdBy?: string | null | undefined;
}

export async function insertDepartment(
  tx: BusinessTx,
  tenantId: string,
  input: InsertDepartmentInput,
): Promise<DepartmentRow> {
  const rows = await tx
    .insert(departments)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("departments insert returned no row");
  return row;
}

export async function updateDepartment(
  tx: BusinessTx,
  id: string,
  patch: Patch<InsertDepartmentInput> & LifecyclePatch,
): Promise<DepartmentRow | undefined> {
  const rows = await tx
    .update(departments)
    .set({
      ...patch,
      rowversion: sql`${departments.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(departments.id, id))
    .returning();
  return rows[0];
}

// ── Grades ──────────────────────────────────────────────────────────

export async function findGradeById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<GradeRow | undefined> {
  const q = tx
    .select()
    .from(grades)
    .where(eq(grades.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function findGradeByName(
  tx: BusinessTx,
  name: string,
): Promise<GradeRow | undefined> {
  const rows = await tx
    .select()
    .from(grades)
    .where(eq(grades.name, name))
    .limit(1);
  return rows[0];
}

export async function listGrades(
  tx: BusinessTx,
  opts: ListOptions,
): Promise<GradeRow[]> {
  return tx
    .select()
    .from(grades)
    .where(
      where(
        lifecycleFilter(grades, opts.view),
        opts.active === undefined ? undefined : eq(grades.active, opts.active),
        opts.cursor === undefined ? undefined : gt(grades.id, opts.cursor),
      ),
    )
    .orderBy(asc(grades.id))
    .limit(opts.limit);
}

export interface InsertGradeInput {
  name: string;
  rank: number;
  active?: boolean | undefined;
  createdBy?: string | null | undefined;
}

export async function insertGrade(
  tx: BusinessTx,
  tenantId: string,
  input: InsertGradeInput,
): Promise<GradeRow> {
  const rows = await tx
    .insert(grades)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("grades insert returned no row");
  return row;
}

export async function updateGrade(
  tx: BusinessTx,
  id: string,
  patch: Patch<InsertGradeInput> & LifecyclePatch,
): Promise<GradeRow | undefined> {
  const rows = await tx
    .update(grades)
    .set({
      ...patch,
      rowversion: sql`${grades.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(grades.id, id))
    .returning();
  return rows[0];
}

// ── Positions ───────────────────────────────────────────────────────

export async function findPositionById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<PositionRow | undefined> {
  const q = tx
    .select()
    .from(positions)
    .where(eq(positions.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function listPositions(
  tx: BusinessTx,
  opts: ListOptions & { departmentId?: string | undefined },
): Promise<PositionRow[]> {
  return tx
    .select()
    .from(positions)
    .where(
      where(
        lifecycleFilter(positions, opts.view),
        opts.active === undefined
          ? undefined
          : eq(positions.active, opts.active),
        opts.departmentId === undefined
          ? undefined
          : eq(positions.departmentId, opts.departmentId),
        opts.cursor === undefined ? undefined : gt(positions.id, opts.cursor),
      ),
    )
    .orderBy(asc(positions.id))
    .limit(opts.limit);
}

export interface InsertPositionInput {
  title: string;
  code: string;
  departmentId?: string | null | undefined;
  gradeId?: string | null | undefined;
  active?: boolean | undefined;
  createdBy?: string | null | undefined;
}

export async function insertPosition(
  tx: BusinessTx,
  tenantId: string,
  input: InsertPositionInput,
): Promise<PositionRow> {
  const rows = await tx
    .insert(positions)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("positions insert returned no row");
  return row;
}

export async function updatePosition(
  tx: BusinessTx,
  id: string,
  patch: Patch<InsertPositionInput> & LifecyclePatch,
): Promise<PositionRow | undefined> {
  const rows = await tx
    .update(positions)
    .set({
      ...patch,
      rowversion: sql`${positions.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(positions.id, id))
    .returning();
  return rows[0];
}

// ── Cost centers ────────────────────────────────────────────────────

export async function findCostCenterById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<CostCenterRow | undefined> {
  const q = tx
    .select()
    .from(costCenters)
    .where(eq(costCenters.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function findCostCenterByCode(
  tx: BusinessTx,
  code: string,
): Promise<CostCenterRow | undefined> {
  const rows = await tx
    .select()
    .from(costCenters)
    .where(eq(costCenters.codeNormalized, codeNorm(code)))
    .limit(1);
  return rows[0];
}

export async function listCostCenters(
  tx: BusinessTx,
  opts: ListOptions,
): Promise<CostCenterRow[]> {
  return tx
    .select()
    .from(costCenters)
    .where(
      where(
        lifecycleFilter(costCenters, opts.view),
        opts.active === undefined
          ? undefined
          : eq(costCenters.active, opts.active),
        opts.cursor === undefined ? undefined : gt(costCenters.id, opts.cursor),
      ),
    )
    .orderBy(asc(costCenters.id))
    .limit(opts.limit);
}

export interface InsertCostCenterInput {
  code: string;
  name: string;
  legalEntityId?: string | null | undefined;
  active?: boolean | undefined;
  createdBy?: string | null | undefined;
}

export async function insertCostCenter(
  tx: BusinessTx,
  tenantId: string,
  input: InsertCostCenterInput,
): Promise<CostCenterRow> {
  const rows = await tx
    .insert(costCenters)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("cost_centers insert returned no row");
  return row;
}

export async function updateCostCenter(
  tx: BusinessTx,
  id: string,
  patch: Patch<InsertCostCenterInput> & LifecyclePatch,
): Promise<CostCenterRow | undefined> {
  const rows = await tx
    .update(costCenters)
    .set({
      ...patch,
      rowversion: sql`${costCenters.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(costCenters.id, id))
    .returning();
  return rows[0];
}

// ── Locations ───────────────────────────────────────────────────────

export async function findLocationById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<LocationRow | undefined> {
  const q = tx
    .select()
    .from(locations)
    .where(eq(locations.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** Unfiltered on state — archived/purged rows still own their code. */
export async function findLocationByCode(
  tx: BusinessTx,
  code: string,
): Promise<LocationRow | undefined> {
  const rows = await tx
    .select()
    .from(locations)
    .where(eq(locations.codeNormalized, codeNorm(code)))
    .limit(1);
  return rows[0];
}

export async function listLocations(
  tx: BusinessTx,
  opts: ListOptions,
): Promise<LocationRow[]> {
  return tx
    .select()
    .from(locations)
    .where(
      where(
        lifecycleFilter(locations, opts.view),
        opts.active === undefined
          ? undefined
          : eq(locations.active, opts.active),
        opts.cursor === undefined ? undefined : gt(locations.id, opts.cursor),
      ),
    )
    .orderBy(asc(locations.id))
    .limit(opts.limit);
}

export interface InsertLocationInput {
  name: string;
  code: string;
  country: string;
  timezone: string;
  address?: string | undefined;
  active?: boolean | undefined;
  createdBy?: string | null | undefined;
}

export async function insertLocation(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLocationInput,
): Promise<LocationRow> {
  const rows = await tx
    .insert(locations)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("locations insert returned no row");
  return row;
}

export async function updateLocation(
  tx: BusinessTx,
  id: string,
  patch: Patch<InsertLocationInput> & LifecyclePatch,
): Promise<LocationRow | undefined> {
  const rows = await tx
    .update(locations)
    .set({
      ...patch,
      rowversion: sql`${locations.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(locations.id, id))
    .returning();
  return rows[0];
}

// ── Work schedules ──────────────────────────────────────────────────

export async function findWorkScheduleById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<WorkScheduleRow | undefined> {
  const q = tx
    .select()
    .from(workSchedules)
    .where(eq(workSchedules.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function findWorkScheduleByName(
  tx: BusinessTx,
  name: string,
): Promise<WorkScheduleRow | undefined> {
  const rows = await tx
    .select()
    .from(workSchedules)
    .where(eq(workSchedules.name, name))
    .limit(1);
  return rows[0];
}

export async function listWorkSchedules(
  tx: BusinessTx,
  opts: ListOptions,
): Promise<WorkScheduleRow[]> {
  return tx
    .select()
    .from(workSchedules)
    .where(
      where(
        lifecycleFilter(workSchedules, opts.view),
        opts.active === undefined
          ? undefined
          : eq(workSchedules.active, opts.active),
        opts.cursor === undefined
          ? undefined
          : gt(workSchedules.id, opts.cursor),
      ),
    )
    .orderBy(asc(workSchedules.id))
    .limit(opts.limit);
}

export interface InsertWorkScheduleInput {
  name: string;
  weeklyPattern: unknown;
  hoursPerWeek: string;
  timezone: string;
  active?: boolean | undefined;
  createdBy?: string | null | undefined;
}

export async function insertWorkSchedule(
  tx: BusinessTx,
  tenantId: string,
  input: InsertWorkScheduleInput,
): Promise<WorkScheduleRow> {
  const rows = await tx
    .insert(workSchedules)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined)
    throw new Error("work_schedules insert returned no row");
  return row;
}

export async function updateWorkSchedule(
  tx: BusinessTx,
  id: string,
  patch: Patch<InsertWorkScheduleInput> & LifecyclePatch,
): Promise<WorkScheduleRow | undefined> {
  const rows = await tx
    .update(workSchedules)
    .set({
      ...patch,
      rowversion: sql`${workSchedules.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(workSchedules.id, id))
    .returning();
  return rows[0];
}

// ── Holiday calendars + holidays ────────────────────────────────────

export async function findHolidayCalendarById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<HolidayCalendarRow | undefined> {
  const q = tx
    .select()
    .from(holidayCalendars)
    .where(eq(holidayCalendars.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function findHolidayCalendarByName(
  tx: BusinessTx,
  name: string,
): Promise<HolidayCalendarRow | undefined> {
  const rows = await tx
    .select()
    .from(holidayCalendars)
    .where(eq(holidayCalendars.name, name))
    .limit(1);
  return rows[0];
}

export async function listHolidayCalendars(
  tx: BusinessTx,
  opts: ListOptions,
): Promise<HolidayCalendarRow[]> {
  return tx
    .select()
    .from(holidayCalendars)
    .where(
      where(
        lifecycleFilter(holidayCalendars, opts.view),
        opts.active === undefined
          ? undefined
          : eq(holidayCalendars.active, opts.active),
        opts.cursor === undefined
          ? undefined
          : gt(holidayCalendars.id, opts.cursor),
      ),
    )
    .orderBy(asc(holidayCalendars.id))
    .limit(opts.limit);
}

export interface InsertHolidayCalendarInput {
  name: string;
  country: string;
  region?: string | undefined;
  active?: boolean | undefined;
  createdBy?: string | null | undefined;
}

export async function insertHolidayCalendar(
  tx: BusinessTx,
  tenantId: string,
  input: InsertHolidayCalendarInput,
): Promise<HolidayCalendarRow> {
  const rows = await tx
    .insert(holidayCalendars)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined)
    throw new Error("holiday_calendars insert returned no row");
  return row;
}

export async function updateHolidayCalendar(
  tx: BusinessTx,
  id: string,
  patch: Patch<InsertHolidayCalendarInput> & LifecyclePatch,
): Promise<HolidayCalendarRow | undefined> {
  const rows = await tx
    .update(holidayCalendars)
    .set({
      ...patch,
      rowversion: sql`${holidayCalendars.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(holidayCalendars.id, id))
    .returning();
  return rows[0];
}

export async function findHolidayById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<HolidayRow | undefined> {
  const q = tx
    .select()
    .from(holidays)
    .where(eq(holidays.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function listHolidays(
  tx: BusinessTx,
  opts: ListOptions & { calendarId?: string | undefined },
): Promise<HolidayRow[]> {
  return tx
    .select()
    .from(holidays)
    .where(
      where(
        lifecycleFilter(holidays, opts.view),
        opts.calendarId === undefined
          ? undefined
          : eq(holidays.calendarId, opts.calendarId),
        opts.active === undefined
          ? undefined
          : eq(holidays.active, opts.active),
        opts.cursor === undefined ? undefined : gt(holidays.id, opts.cursor),
      ),
    )
    .orderBy(asc(holidays.id))
    .limit(opts.limit);
}

export interface InsertHolidayInput {
  calendarId: string;
  date: string;
  name: string;
  type: string;
  active?: boolean | undefined;
  createdBy?: string | null | undefined;
}

export async function insertHoliday(
  tx: BusinessTx,
  tenantId: string,
  input: InsertHolidayInput,
): Promise<HolidayRow> {
  const rows = await tx
    .insert(holidays)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("holidays insert returned no row");
  return row;
}

export async function updateHoliday(
  tx: BusinessTx,
  id: string,
  patch: Patch<Omit<InsertHolidayInput, "calendarId">> & LifecyclePatch,
): Promise<HolidayRow | undefined> {
  const rows = await tx
    .update(holidays)
    .set({
      ...patch,
      rowversion: sql`${holidays.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(holidays.id, id))
    .returning();
  return rows[0];
}

// ── Natural-key existence (seed/idempotency — NOT the route surface) ─
//
// Lifecycle-UNFILTERED point lookups: an archived/purged fixture row
// still owns its natural key, so a re-run that only saw live rows
// would insert a duplicate. Same posture as the `find*ByCode` holders.

export async function positionExists(
  tx: BusinessTx,
  key: { code: string; title: string; departmentId?: string | undefined },
): Promise<boolean> {
  const rows = await tx
    .select({ id: positions.id })
    .from(positions)
    .where(
      where(
        eq(positions.code, key.code),
        eq(positions.title, key.title),
        key.departmentId === undefined
          ? undefined
          : eq(positions.departmentId, key.departmentId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/** Demo-seed resolution — positions carry no unique, so the code is a
 *  demo natural key only (first match wins; seed codes are unique by
 *  construction). NOT a route-surface lookup. */
export async function findPositionByCode(
  tx: BusinessTx,
  code: string,
): Promise<PositionRow | undefined> {
  const rows = await tx
    .select()
    .from(positions)
    .where(eq(positions.code, code))
    .limit(1);
  return rows[0];
}

export async function holidayExists(
  tx: BusinessTx,
  key: { calendarId: string; date: string; type: string },
): Promise<boolean> {
  const rows = await tx
    .select({ id: holidays.id })
    .from(holidays)
    .where(
      and(
        eq(holidays.calendarId, key.calendarId),
        eq(holidays.date, key.date),
        eq(holidays.type, key.type),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

// ── Hierarchy write serialization ───────────────────────────────────
//
// Ancestry checks read the graph before writing the moved row; under
// Read Committed two concurrent reparents can each validate the OLD
// graph and both commit a cycle (A→B while B→A). A single advisory
// lock per (tenant, hierarchy) serializes placement writes so the
// second check sees the first's result. `pg_advisory_xact_lock` is
// transaction-scoped — released on commit/rollback, nothing leaks.
export const HIERARCHY_LOCK_DEPARTMENTS = 1;
export const HIERARCHY_LOCK_LEGAL_ENTITIES = 2;

export async function acquireHierarchyLock(
  tx: BusinessTx,
  tenantId: string,
  domain: number,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${tenantId}), ${domain})`,
  );
}

// ── Hard deletes (§10 — the gated terminal path) ────────────────────
//
// Every lifecycle entity gets a `hardDelete*` — the service gates the
// call (zero references + privileged actor) before it ever reaches
// here. The FK RESTRICT posture is the last-line backstop: a missed
// reference check fails loudly at the driver, never silently cascades.

export async function hardDeleteLegalEntity(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(legalEntities).where(eq(legalEntities.id, id));
}

export async function hardDeleteDepartment(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(departments).where(eq(departments.id, id));
}

export async function hardDeleteGrade(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(grades).where(eq(grades.id, id));
}

export async function hardDeletePosition(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(positions).where(eq(positions.id, id));
}

export async function hardDeleteCostCenter(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(costCenters).where(eq(costCenters.id, id));
}

export async function hardDeleteLocation(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(locations).where(eq(locations.id, id));
}

export async function hardDeleteWorkSchedule(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(workSchedules).where(eq(workSchedules.id, id));
}

export async function hardDeleteHolidayCalendar(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(holidayCalendars).where(eq(holidayCalendars.id, id));
}

export async function hardDeleteHoliday(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(holidays).where(eq(holidays.id, id));
}

// ── Reference counts (§10 hard-delete gate + deactivate warnings) ────
//
// Counters deliberately ignore lifecycle state: the hard-delete gate
// is "zero references" at the FK level, and a RESTRICT key does not
// care whether the referencing row is archived — so the count must
// match what the FK sees.

export interface ReferenceCount {
  /** The referencing table's domain name — e.g. "department". */
  entity: string;
  count: number;
}

export async function countLegalEntityChildren(
  tx: BusinessTx,
  parentId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(legalEntities)
    .where(eq(legalEntities.parentEntityId, parentId));
  return rows[0]?.n ?? 0;
}

export async function countDepartmentsByLegalEntity(
  tx: BusinessTx,
  legalEntityId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(departments)
    .where(eq(departments.legalEntityId, legalEntityId));
  return rows[0]?.n ?? 0;
}

export async function countCostCentersByLegalEntity(
  tx: BusinessTx,
  legalEntityId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(costCenters)
    .where(eq(costCenters.legalEntityId, legalEntityId));
  return rows[0]?.n ?? 0;
}

export async function countDepartmentChildren(
  tx: BusinessTx,
  parentId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(departments)
    .where(eq(departments.parentDepartmentId, parentId));
  return rows[0]?.n ?? 0;
}

export async function countPositionsByDepartment(
  tx: BusinessTx,
  departmentId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(positions)
    .where(eq(positions.departmentId, departmentId));
  return rows[0]?.n ?? 0;
}

export async function countPositionsByGrade(
  tx: BusinessTx,
  gradeId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(positions)
    .where(eq(positions.gradeId, gradeId));
  return rows[0]?.n ?? 0;
}

export async function countHolidaysByCalendar(
  tx: BusinessTx,
  calendarId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(holidays)
    .where(eq(holidays.calendarId, calendarId));
  return rows[0]?.n ?? 0;
}

// ── Fixture seam (integration specs only) ───────────────────────────

/**
 * Hard-deletes the CURRENT TENANT's org rows — the spec-teardown twin
 * of `queries.ts`'s fixture seams (`attemptAuditRow*`): product code
 * never calls this — §4.3 is retirement-over-deletion, so no product
 * path may hard-delete a referenced org row. Exists so DB-gated specs
 * leave the shared database clean.
 *
 * RLS scopes every statement to the tx's tenant (no `WHERE tenant_id`
 * needed). Order is FK-safe under the `ON DELETE RESTRICT` posture:
 * dependents before referents; the two self-FKs (`departments.
 * parent_department_id`, `legal_entities.parent_entity_id`) are nulled
 * first because RESTRICT fires per-row — a multi-row DELETE of a chain
 * would reject mid-statement. Tombstoned rows go too (`tx.delete`
 * ignores `deleted_at`).
 */
export async function purgeOrgData(tx: BusinessTx): Promise<void> {
  await tx.delete(holidays);
  await tx.delete(positions);
  await tx.update(departments).set({
    rowversion: sql`${departments.rowversion} + 1`,
    parentDepartmentId: null,
    updatedBy: SYSTEM_PRINCIPAL_ID,
    updatedAt: new Date(),
  });
  await tx.delete(departments);
  await tx.delete(costCenters);
  await tx.delete(grades);
  await tx.delete(locations);
  await tx.delete(workSchedules);
  await tx.delete(holidayCalendars);
  await tx.update(legalEntities).set({
    rowversion: sql`${legalEntities.rowversion} + 1`,
    parentEntityId: null,
    updatedBy: SYSTEM_PRINCIPAL_ID,
    updatedAt: new Date(),
  });
  await tx.delete(legalEntities);
}

/**
 * `pg` unique-violation check — the concurrent same-code loser path
 * (the normalized-code uniques are the law; the service's find-first
 * check only narrows the race window). Walks the `cause` chain:
 * drizzle re-throws query failures as its own error with the driver
 * error on `cause` — the `23505` code lives down the chain. Business
 * twin of db-catalog's `isUniqueViolation` (queries.ts).
 */
export function isUniqueViolation(error: unknown): boolean {
  return hasSqlState(error, "23505");
}

/** Cause-chain-aware SQLSTATE check — drizzle re-throws query failures
 *  as its own error with the driver error on `cause`, so a bare
 *  `error.code` read misses wrapped statement timeouts (57014) and
 *  every other driver SQLSTATE. Generalizes the isUniqueViolation walk. */
export function hasSqlState(error: unknown, code: string): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null; depth += 1) {
    if (typeof current !== "object") return false;
    if ((current as { code?: string }).code === code) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

// ── Concurrency verification probes (integration-spec seams) ────────
//
// Lock ORDER is only observable from a second transaction. These two
// narrow probes let the spec prove the forest advisory lock is taken
// BEFORE the moved row's FOR UPDATE: queue a reparent on a held
// forest, then check (a) it is actually waiting on the advisory lock
// and (b) it holds no row lock yet.
export async function isHierarchyLockQueued(
  tx: BusinessTx,
  tenantId: string,
  domain: number,
): Promise<boolean> {
  const result = await tx.execute(
    sql`select 1 from pg_locks
        where locktype = 'advisory'
          and classid = hashtext(${tenantId})::oid
          and objid = ${domain}::oid
          and not granted
        limit 1`,
  );
  return result.rows.length > 0;
}

/**
 * `SELECT ... FOR UPDATE NOWAIT` — true when the row is lockable RIGHT
 * NOW (no other tx holds it), false on `55P03` lock_not_available.
 */
export async function tryLockDepartment(
  tx: BusinessTx,
  tenantId: string,
  id: string,
): Promise<boolean> {
  try {
    await tx.execute(
      sql`select ${departments.id} from ${departments}
          where ${departments.tenantId} = ${tenantId}
            and ${departments.id} = ${id}
          for update nowait`,
    );
    return true;
  } catch (error) {
    if (isLockNotAvailable(error)) return false;
    throw error;
  }
}

export function isLockNotAvailable(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null; depth += 1) {
    if (typeof current !== "object") return false;
    if ((current as { code?: string }).code === "55P03") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

// ── P2-T9 import resolution (§7.2) ───────────────────────────────────
// Org refs resolve "normalized code, then exact name" — the code
// finders above cover the code leg; these return the LIVE rows carrying
// an exact name so the resolver can pick on cardinality (0 →
// unresolvable, >1 → ambiguous, never auto-created). Live-only: an
// archived/purged row isn't an assignment target (its code still
// resolves for the code-reservation check above; its name must not).
// `active` is left to the write path's ref checks — resolution answers
// "which row does this text name", not "is it assignable".

export async function listLegalEntitiesByName(
  tx: BusinessTx,
  name: string,
): Promise<LegalEntityRow[]> {
  return tx
    .select()
    .from(legalEntities)
    .where(
      and(
        eq(legalEntities.name, name),
        isNull(legalEntities.deletedAt),
        isNull(legalEntities.purgedAt),
      ),
    );
}

export async function listDepartmentsByName(
  tx: BusinessTx,
  name: string,
): Promise<DepartmentRow[]> {
  return tx
    .select()
    .from(departments)
    .where(
      and(
        eq(departments.name, name),
        isNull(departments.deletedAt),
        isNull(departments.purgedAt),
      ),
    );
}

export async function listCostCentersByName(
  tx: BusinessTx,
  name: string,
): Promise<CostCenterRow[]> {
  return tx
    .select()
    .from(costCenters)
    .where(
      and(
        eq(costCenters.name, name),
        isNull(costCenters.deletedAt),
        isNull(costCenters.purgedAt),
      ),
    );
}

export async function listLocationsByName(
  tx: BusinessTx,
  name: string,
): Promise<LocationRow[]> {
  return tx
    .select()
    .from(locations)
    .where(
      and(
        eq(locations.name, name),
        isNull(locations.deletedAt),
        isNull(locations.purgedAt),
      ),
    );
}

/** Positions carry no unique and no normalized column (§4.3) — the
 *  code leg normalizes inline (`upper(btrim)`), the name leg matches
 *  `title` exactly. Both return every live match so ambiguity is a
 *  row error, never a silent first-match. */
export async function listPositionsByCode(
  tx: BusinessTx,
  code: string,
): Promise<PositionRow[]> {
  return tx
    .select()
    .from(positions)
    .where(
      and(
        sql`upper(btrim(${positions.code})) = ${codeNorm(code)}`,
        isNull(positions.deletedAt),
        isNull(positions.purgedAt),
      ),
    );
}

export async function listPositionsByTitle(
  tx: BusinessTx,
  title: string,
): Promise<PositionRow[]> {
  return tx
    .select()
    .from(positions)
    .where(
      and(
        eq(positions.title, title),
        isNull(positions.deletedAt),
        isNull(positions.purgedAt),
      ),
    );
}
