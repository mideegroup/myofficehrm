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
  type SQL,
} from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { SYSTEM_PRINCIPAL_ID } from "./seed.js";
import type { EmployeeRow, EmploymentRow } from "./employee-queries.js";
import type {
  LeaveBalanceRow,
  LeaveEntitlementRow,
  LeaveRequestRow,
} from "./leave-ledger.js";
import type { WorkScheduleRow } from "./org-queries.js";
import type { WorkflowInstanceRow } from "./workflow-queries.js";
import {
  bankAccounts,
  consistencyFindings,
  customFieldDefinitions,
  dashboardDefinitions,
  dashboardWidgets,
  departments,
  emergencyContacts,
  employees,
  employments,
  fileObjects,
  formDefinitions,
  formFields,
  formSections,
  holidayCalendars,
  leaveAdjustments,
  leaveBalances,
  leaveEntitlements,
  leavePolicies,
  leaveRequests,
  leaveTypes,
  legalEntities,
  locations,
  menuDefinitions,
  menuItems,
  themeTokens,
  positions,
  tenantSettings,
  themeDefinitions,
  workSchedules,
  reportDefinitions,
  reportExecutions,
  scheduledJobs,
  workflowDefinitions,
  workflowInstances,
  workflowNodes,
  workflowTasks,
  workflowTransitions,
  workflowVersions,
} from "./schema.js";

/**
 * P3-T6 — the `consistency.check` scan spine: leave.md §6.4's seven
 * assertion classes + employee-core §11's S3 set, plus the
 * `consistency_findings` surface the S3 requirement adds (findings
 * must be queryable/admin-visible beyond `scheduled_jobs.last_error`).
 *
 * Every scan READS ONLY — §6.4's "findings throw, never repair"
 * posture means this file never writes a domain row; the ONLY writes
 * here are the findings journal itself (upsert + resolve), which is
 * checker's own state.
 */

// ── Row types ────────────────────────────────────────────────────────

export type ConsistencyFindingRow = typeof consistencyFindings.$inferSelect;
export type ConsistencySeverity = "drift" | "warning" | "error";

// ── The findings surface (S3) ───────────────────────────────────────

export interface ConsistencyFindingInput {
  /** The assertion class identifier (`leave.balance.entitled`, …) —
   *  free-text vocabulary, kept stable because it rides the
   *  fingerprint. */
  kind: string;
  severity: ConsistencySeverity;
  /** Deterministic dedupe key — `${kind}:${subject ids}`; a re-run
   *  seeing the same drift REFRESHES the row instead of
   *  duplicating it. */
  fingerprint: string;
  /** The finding payload — subject refs + observed/expected values. */
  detail: Record<string, unknown>;
  /** The employee the finding is ABOUT (value ref, never an FK — the
   *  workflow `subjectId` precedent). The erasure manifest's
   *  `column`-kind subject rule deletes the row through it, so an
   *  erased employee's recorded drift doesn't outlive the subject;
   *  org-level findings leave it NULL. */
  subjectEmployeeId?: string | undefined;
}

/** Insert-or-refresh one finding. `ON CONFLICT (tenant, fingerprint)`
 *  clears `resolvedAt` — a drift that disappeared and returned is
 *  OPEN again (the journal doesn't resurrect resolved rows as new
 *  ids, it reopens the same fingerprint). */
export async function upsertConsistencyFinding(
  tx: BusinessTx,
  tenantId: string,
  input: ConsistencyFindingInput,
): Promise<void> {
  await tx
    .insert(consistencyFindings)
    .values({
      tenantId,
      kind: input.kind,
      severity: input.severity,
      fingerprint: input.fingerprint,
      detail: input.detail,
      subjectEmployeeId: input.subjectEmployeeId ?? null,
      lastSeenAt: sql`now()`,
      createdBy: SYSTEM_PRINCIPAL_ID,
    })
    .onConflictDoUpdate({
      target: [consistencyFindings.tenantId, consistencyFindings.fingerprint],
      set: {
        kind: input.kind,
        severity: input.severity,
        detail: input.detail,
        subjectEmployeeId: input.subjectEmployeeId ?? null,
        lastSeenAt: sql`now()`,
        resolvedAt: null,
        rowversion: sql`${consistencyFindings.rowversion} + 1`,
        updatedBy: SYSTEM_PRINCIPAL_ID,
        updatedAt: sql`now()`,
      },
    });
}

/** End-of-scan resolution: every still-open finding whose fingerprint
 *  the fresh run did NOT reproduce is marked resolved — "fixed" is
 *  derived from absence, never asserted by the repairing sweep. */
export async function resolveConsistencyFindingsNotIn(
  tx: BusinessTx,
  keepFingerprints: readonly string[],
): Promise<number> {
  const res = await tx
    .update(consistencyFindings)
    .set({
      rowversion: sql`${consistencyFindings.rowversion} + 1`,
      resolvedAt: sql`now()`,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        isNull(consistencyFindings.resolvedAt),
        keepFingerprints.length === 0
          ? undefined
          : sql`${consistencyFindings.fingerprint} NOT IN (${sql.join(
              keepFingerprints.map((f) => sql`${f}`),
              sql`, `,
            )})`,
      ),
    )
    .returning({ id: consistencyFindings.id });
  return res.length;
}

export interface ConsistencyFindingsListOptions {
  /** `open` (resolved_at IS NULL) | `resolved` | undefined = both. */
  status?: "open" | "resolved" | undefined;
  kind?: string | undefined;
  /** Rows after this id (id-keyset page order). */
  after?: string | undefined;
  limit: number;
}

export async function listConsistencyFindingsPage(
  tx: BusinessTx,
  opts: ConsistencyFindingsListOptions,
): Promise<ConsistencyFindingRow[]> {
  const clauses: (SQL | undefined)[] = [];
  if (opts.status === "open")
    clauses.push(isNull(consistencyFindings.resolvedAt));
  if (opts.status === "resolved")
    clauses.push(isNotNull(consistencyFindings.resolvedAt));
  if (opts.kind !== undefined)
    clauses.push(eq(consistencyFindings.kind, opts.kind));
  if (opts.after !== undefined)
    clauses.push(gt(consistencyFindings.id, opts.after));
  return tx
    .select()
    .from(consistencyFindings)
    .where(and(...clauses))
    .orderBy(asc(consistencyFindings.id))
    .limit(opts.limit);
}

export async function countOpenConsistencyFindings(
  tx: BusinessTx,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(consistencyFindings)
    .where(isNull(consistencyFindings.resolvedAt));
  return rows[0]?.n ?? 0;
}

// ── §6.4 scan 1 — materialization drift (the four columns) ──────────

export interface MaterializationDriftRow extends Record<string, unknown> {
  balanceId: string;
  employeeId: string;
  leaveTypeId: string;
  period: string;
  periodEnd: string;
  entitled: string;
  adjusted: string;
  taken: string;
  pending: string;
  sumEntitled: string;
  sumAdjusted: string;
  sumTaken: string;
  sumPending: string;
}

/** §6.4 #1 — one pass over every live balance comparing each
 *  materialized column to its source Σ. `taken`/`pending` sum the
 *  requests whose §5.4-derived period IS the balance's
 *  (`startDate ∈ [period, periodEnd)`), so the caller supplies each
 *  distinct stored period's computed end (`periodEnds`) — the sweep
 *  derives them from today's `leave.yearStart`, never by mutating
 *  stored rows. `entitled` sums FULL `amount` (carry entitlements
 *  count — they raise the column; the accrual sweep's `−carriedOver`
 *  adjustment is a different quantity). */
export async function listLeaveMaterializationDrift(
  tx: BusinessTx,
  periodEnds: ReadonlyMap<string, string>,
): Promise<MaterializationDriftRow[]> {
  if (periodEnds.size === 0) return [];
  const values = sql.join(
    [...periodEnds.entries()].map(([p, e]) => sql`(${p}::date, ${e}::date)`),
    sql`, `,
  );
  const res = await tx.execute<MaterializationDriftRow>(sql`
    SELECT * FROM (
      SELECT
        b.id            AS "balanceId",
        b.employee_id   AS "employeeId",
        b.leave_type_id AS "leaveTypeId",
        b.period::text  AS "period",
        pe.period_end::text AS "periodEnd",
        b.entitled::text AS "entitled",
        b.adjusted::text AS "adjusted",
        b.taken::text    AS "taken",
        b.pending::text  AS "pending",
        coalesce((
          SELECT sum(e.amount) FROM ${leaveEntitlements} e
          WHERE e.employee_id = b.employee_id
            AND e.leave_type_id = b.leave_type_id
            AND e.period = b.period
            AND e.deleted_at IS NULL AND e.purged_at IS NULL
        ), 0)::text AS "sumEntitled",
        coalesce((
          SELECT sum(a.amount) FROM ${leaveAdjustments} a
          WHERE a.employee_id = b.employee_id
            AND a.leave_type_id = b.leave_type_id
            AND a.period = b.period
            AND a.deleted_at IS NULL AND a.purged_at IS NULL
        ), 0)::text AS "sumAdjusted",
        coalesce((
          SELECT sum(r.amount) FROM ${leaveRequests} r
          WHERE r.employee_id = b.employee_id
            AND r.leave_type_id = b.leave_type_id
            AND r.status = 'approved'
            AND r.start_date >= b.period AND r.start_date < pe.period_end
            AND r.deleted_at IS NULL AND r.purged_at IS NULL
        ), 0)::text AS "sumTaken",
        coalesce((
          SELECT sum(r2.amount) FROM ${leaveRequests} r2
          WHERE r2.employee_id = b.employee_id
            AND r2.leave_type_id = b.leave_type_id
            AND r2.status = 'submitted'
            AND r2.start_date >= b.period AND r2.start_date < pe.period_end
            AND r2.deleted_at IS NULL AND r2.purged_at IS NULL
        ), 0)::text AS "sumPending"
      FROM ${leaveBalances} b
      JOIN (VALUES ${values}) AS pe(period, period_end)
        ON b.period = pe.period
      WHERE b.deleted_at IS NULL AND b.purged_at IS NULL
    ) s
    WHERE s.entitled::numeric IS DISTINCT FROM s."sumEntitled"::numeric
       OR s.adjusted::numeric IS DISTINCT FROM s."sumAdjusted"::numeric
       OR s.taken::numeric    IS DISTINCT FROM s."sumTaken"::numeric
       OR s.pending::numeric  IS DISTINCT FROM s."sumPending"::numeric
    ORDER BY s."balanceId"
  `);
  return res.rows;
}

// ── §6.4 scan 2 — overdraw on a !allowNegativeBalance type ──────────

/** §6.4 #2 — `entitled + adjusted − taken − pending < 0` where the
 *  LIVE type forbids negatives (a type that flipped the flag after
 *  the overdraw landed doesn't excuse the row — the assertion reads
 *  the flag live, matching "overdraw that should never have
 *  landed"). */
export async function listOverdrawnLeaveBalances(
  tx: BusinessTx,
): Promise<LeaveBalanceRow[]> {
  const rows = await tx
    .select({ balance: leaveBalances })
    .from(leaveBalances)
    .innerJoin(
      leaveTypes,
      and(
        eq(leaveTypes.tenantId, leaveBalances.tenantId),
        eq(leaveTypes.id, leaveBalances.leaveTypeId),
        isNull(leaveTypes.deletedAt),
        isNull(leaveTypes.purgedAt),
        eq(leaveTypes.allowNegativeBalance, false),
      ),
    )
    .where(
      and(
        isNull(leaveBalances.deletedAt),
        isNull(leaveBalances.purgedAt),
        sql`(${leaveBalances.entitled} + ${leaveBalances.adjusted} - ${leaveBalances.taken} - ${leaveBalances.pending}) < 0`,
      ),
    )
    .orderBy(asc(leaveBalances.id));
  return rows.map((r) => r.balance);
}

// ── §6.4 scan 3 — dangling references ───────────────────────────────

/** §6.4 #3a — entitlements whose `sourcePolicyId` names no policy
 *  row (any state — a soft-deleted policy still EXISTS; dangling
 *  means the id resolves to nothing). */
export async function listEntitlementsWithDanglingPolicy(
  tx: BusinessTx,
): Promise<LeaveEntitlementRow[]> {
  return tx
    .select()
    .from(leaveEntitlements)
    .where(
      and(
        isNull(leaveEntitlements.deletedAt),
        isNull(leaveEntitlements.purgedAt),
        isNotNull(leaveEntitlements.sourcePolicyId),
        sql`NOT EXISTS (SELECT 1 FROM ${leavePolicies} p WHERE p.tenant_id = ${leaveEntitlements.tenantId} AND p.id = ${leaveEntitlements.sourcePolicyId})`,
      ),
    )
    .orderBy(asc(leaveEntitlements.id));
}

/** §6.4 #3b — live requests whose `leaveTypeId` names no type row. */
export async function listRequestsWithDanglingType(
  tx: BusinessTx,
): Promise<LeaveRequestRow[]> {
  return tx
    .select()
    .from(leaveRequests)
    .where(
      and(
        isNull(leaveRequests.deletedAt),
        isNull(leaveRequests.purgedAt),
        sql`NOT EXISTS (SELECT 1 FROM ${leaveTypes} t WHERE t.tenant_id = ${leaveRequests.tenantId} AND t.id = ${leaveRequests.leaveTypeId})`,
      ),
    )
    .orderBy(asc(leaveRequests.id));
}

/** §6.4 #3c — live requests whose `attachmentFileObjectId` names no
 *  file_objects row. */
export async function listRequestsWithDanglingAttachment(
  tx: BusinessTx,
): Promise<LeaveRequestRow[]> {
  return tx
    .select()
    .from(leaveRequests)
    .where(
      and(
        isNull(leaveRequests.deletedAt),
        isNull(leaveRequests.purgedAt),
        isNotNull(leaveRequests.attachmentFileObjectId),
        sql`NOT EXISTS (SELECT 1 FROM ${fileObjects} f WHERE f.tenant_id = ${leaveRequests.tenantId} AND f.id = ${leaveRequests.attachmentFileObjectId})`,
      ),
    )
    .orderBy(asc(leaveRequests.id));
}

// ── §6.4 scan 4 — the §8.4 mirror drift (both directions) ───────────

/** `status='onLeave'` employees with NO covering approved day-unit
 *  request on `date` — one direction of the §8.4 mirror check. The
 *  sweep converges per-employee-tz; the assertion reads ONE business
 *  date (the tenant's) — the recorded §6.4 approximation. */
export async function listOnLeaveWithoutCoverage(
  tx: BusinessTx,
  date: string,
): Promise<EmployeeRow[]> {
  return tx
    .select()
    .from(employees)
    .where(
      and(
        isNull(employees.deletedAt),
        isNull(employees.purgedAt),
        eq(employees.status, "onLeave"),
        sql`NOT EXISTS (
          SELECT 1 FROM ${leaveRequests} r
          JOIN ${leaveTypes} t ON t.tenant_id = r.tenant_id AND t.id = r.leave_type_id
          WHERE r.tenant_id = ${employees.tenantId}
            AND r.employee_id = ${employees.id}
            AND r.status = 'approved'
            AND r.deleted_at IS NULL AND r.purged_at IS NULL
            AND t.unit = 'day'
            AND r.start_date <= ${date} AND r.end_date >= ${date}
        )`,
      ),
    )
    .orderBy(asc(employees.id));
}

/** `status='active'` employees WITH covering approved day-unit
 *  coverage on `date` — the other direction (`suspended`/`separated`
 *  stay untouched per §8.4's "never move" guard). */
export async function listActiveWithCoverage(
  tx: BusinessTx,
  date: string,
): Promise<EmployeeRow[]> {
  return tx
    .select()
    .from(employees)
    .where(
      and(
        isNull(employees.deletedAt),
        isNull(employees.purgedAt),
        eq(employees.status, "active"),
        sql`EXISTS (
          SELECT 1 FROM ${leaveRequests} r
          JOIN ${leaveTypes} t ON t.tenant_id = r.tenant_id AND t.id = r.leave_type_id
          WHERE r.tenant_id = ${employees.tenantId}
            AND r.employee_id = ${employees.id}
            AND r.status = 'approved'
            AND r.deleted_at IS NULL AND r.purged_at IS NULL
            AND t.unit = 'day'
            AND r.start_date <= ${date} AND r.end_date >= ${date}
        )`,
      ),
    )
    .orderBy(asc(employees.id));
}

// ── §6.4 scan 5+6 — the request-level reads the service evaluates ───

export interface LeaveRequestWithTypeUnit {
  request: LeaveRequestRow;
  /** The live type's `unit` — the request's `unit` must match it
   *  (§6.4's unit-mismatch class). */
  typeUnit: string;
  /** The live type's `allowHalfDay` — halves legality rides it. */
  typeAllowHalfDay: boolean;
}

/** Live requests in a non-terminal status, joined to their LIVE type
 *  (a dangling-type request surfaces under #3b and is skipped here —
 *  the `innerJoin` deliberately drops it from this scan). */
export async function listNonTerminalLeaveRequests(
  tx: BusinessTx,
): Promise<LeaveRequestWithTypeUnit[]> {
  const rows = await tx
    .select({
      request: leaveRequests,
      typeUnit: leaveTypes.unit,
      typeAllowHalfDay: leaveTypes.allowHalfDay,
    })
    .from(leaveRequests)
    .innerJoin(
      leaveTypes,
      and(
        eq(leaveTypes.tenantId, leaveRequests.tenantId),
        eq(leaveTypes.id, leaveRequests.leaveTypeId),
        isNull(leaveTypes.deletedAt),
        isNull(leaveTypes.purgedAt),
      ),
    )
    .where(
      and(
        isNull(leaveRequests.deletedAt),
        isNull(leaveRequests.purgedAt),
        inArray(leaveRequests.status, ["draft", "submitted", "approved"]),
      ),
    )
    .orderBy(asc(leaveRequests.id));
  return rows;
}

/** The §5.3 overlap scan's work set — live `submitted`/`approved`
 *  requests + their type's unit, per employee. */
export async function listClaimingLeaveRequests(
  tx: BusinessTx,
): Promise<LeaveRequestWithTypeUnit[]> {
  const rows = await tx
    .select({
      request: leaveRequests,
      typeUnit: leaveTypes.unit,
      typeAllowHalfDay: leaveTypes.allowHalfDay,
    })
    .from(leaveRequests)
    .innerJoin(
      leaveTypes,
      and(
        eq(leaveTypes.tenantId, leaveRequests.tenantId),
        eq(leaveTypes.id, leaveRequests.leaveTypeId),
        isNull(leaveTypes.deletedAt),
        isNull(leaveTypes.purgedAt),
      ),
    )
    .where(
      and(
        isNull(leaveRequests.deletedAt),
        isNull(leaveRequests.purgedAt),
        inArray(leaveRequests.status, ["submitted", "approved"]),
      ),
    )
    .orderBy(asc(leaveRequests.employeeId), asc(leaveRequests.id));
  return rows;
}

// ── §6.4 scan 7 — approval-binding drift ────────────────────────────

/** Live `leaveRequest`-subject instances whose `subjectId` names no
 *  live request — the first approval-binding class. */
export async function listDanglingLeaveWorkflowSubjects(
  tx: BusinessTx,
): Promise<WorkflowInstanceRow[]> {
  return tx
    .select()
    .from(workflowInstances)
    .where(
      and(
        isNull(workflowInstances.deletedAt),
        isNull(workflowInstances.purgedAt),
        eq(workflowInstances.subjectType, "leaveRequest"),
        sql`NOT EXISTS (SELECT 1 FROM ${leaveRequests} r WHERE r.tenant_id = ${workflowInstances.tenantId} AND r.id = ${workflowInstances.subjectId} AND r.deleted_at IS NULL AND r.purged_at IS NULL)`,
      ),
    )
    .orderBy(asc(workflowInstances.id));
}

export interface SubmittedBindingDriftRow {
  request: LeaveRequestRow;
  /** NULL = unbound; otherwise the bound instance's live status
   *  (`undefined` = the bound id resolves to NO live instance — a
   *  stronger defect than a terminal one). */
  instanceStatus: string | null | undefined;
  instanceId: string | null;
}

/** §6.4's second approval-binding class — a `submitted` request whose
 *  binding is missing, dangling, or no longer `pending`
 *  (`cancelled`/`approved`/… while the request still claims to sit in
 *  approval). */
export async function listSubmittedLeaveBindingDrift(
  tx: BusinessTx,
): Promise<SubmittedBindingDriftRow[]> {
  const rows = await tx
    .select({
      request: leaveRequests,
      instanceStatus: workflowInstances.status,
      instanceId: workflowInstances.id,
    })
    .from(leaveRequests)
    .leftJoin(
      workflowInstances,
      and(
        eq(workflowInstances.tenantId, leaveRequests.tenantId),
        eq(workflowInstances.id, leaveRequests.workflowInstanceId),
        isNull(workflowInstances.deletedAt),
        isNull(workflowInstances.purgedAt),
      ),
    )
    .where(
      and(
        isNull(leaveRequests.deletedAt),
        isNull(leaveRequests.purgedAt),
        eq(leaveRequests.status, "submitted"),
        or(
          isNull(leaveRequests.workflowInstanceId),
          isNull(workflowInstances.id),
          ne(workflowInstances.status, "pending"),
        ),
      ),
    )
    .orderBy(asc(leaveRequests.id));
  return rows.map((r) => ({
    request: r.request,
    instanceStatus: r.instanceStatus ?? undefined,
    instanceId: r.instanceId,
  }));
}

// ── §11 scan 1 — Employee↔active-Employment mirror drift ────────────

export interface EmployeeMirrorPair {
  employee: EmployeeRow;
  employment: EmploymentRow;
}

/** §11's mirror set — the six fields `Employee` carries as mirrors of
 *  the ACTIVE `Employment` (spec §2.1's list names
 *  workScheduleId/holidayCalendarId too, but the schema keeps those
 *  employee-level — they have no employment column to mirror). */
export const EMPLOYMENT_MIRROR_COLUMNS = [
  ["employeeNumber", "employee_number"],
  ["legalEntityId", "legal_entity_id"],
  ["departmentId", "department_id"],
  ["positionId", "position_id"],
  ["locationId", "location_id"],
  ["managerId", "manager_id"],
] as const;

/** Live employees joined to their active employment where ≥1 mirror
 *  column disagrees (`IS DISTINCT FROM` — NULL-vs-value is drift). */
export async function listEmployeeMirrorDrift(
  tx: BusinessTx,
): Promise<EmployeeMirrorPair[]> {
  const drift = or(
    sql`${employees.employeeNumber} IS DISTINCT FROM ${employments.employeeNumber}`,
    sql`${employees.legalEntityId} IS DISTINCT FROM ${employments.legalEntityId}`,
    sql`${employees.departmentId} IS DISTINCT FROM ${employments.departmentId}`,
    sql`${employees.positionId} IS DISTINCT FROM ${employments.positionId}`,
    sql`${employees.locationId} IS DISTINCT FROM ${employments.locationId}`,
    sql`${employees.managerId} IS DISTINCT FROM ${employments.managerId}`,
  );
  return tx
    .select({ employee: employees, employment: employments })
    .from(employees)
    .innerJoin(
      employments,
      and(
        eq(employments.tenantId, employees.tenantId),
        eq(employments.employeeId, employees.id),
        eq(employments.status, "active"),
      ),
    )
    .where(and(isNull(employees.deletedAt), isNull(employees.purgedAt), drift))
    .orderBy(asc(employees.id));
}

/** The status half of the §11 mirror: `separated` while an ACTIVE
 *  employment exists is drift. The other direction is deliberately
 *  NOT asserted — a gap between periods (`§3.5`: "gaps between
 *  periods are legal") leaves a legitimately `active` employee with
 *  no live employment. */
export async function listSeparatedWithActiveEmployment(
  tx: BusinessTx,
): Promise<EmployeeMirrorPair[]> {
  return tx
    .select({ employee: employees, employment: employments })
    .from(employees)
    .innerJoin(
      employments,
      and(
        eq(employments.tenantId, employees.tenantId),
        eq(employments.employeeId, employees.id),
        eq(employments.status, "active"),
      ),
    )
    .where(
      and(
        isNull(employees.deletedAt),
        isNull(employees.purgedAt),
        eq(employees.status, "separated"),
      ),
    )
    .orderBy(asc(employees.id));
}

// ── §11 scan 2 — dangling org references ────────────────────────────

export interface DanglingOrgRefRow extends Record<string, unknown> {
  subjectType: "employee" | "employment";
  subjectId: string;
  refColumn: string;
  refId: string;
}

/** §11's dangling-org-references class — one UNION arm per nullable
 *  org ref column on live `employees` + ALL `employments` (employment
 *  rows carry no lifecycle columns — history stays checkable).
 *  "Dangling" = the id resolves in NO row OF ITS DECLARED TABLE — a
 *  `departmentId` naming a `positions` row is still dangling (the
 *  per-arm `NOT EXISTS` targets the column's own table); an
 *  archived-but-referenced entity is legal history (§4.3's ruling),
 *  so target lifecycle is ignored. `managerId` targets
 *  `employees.id` itself (the self-FK); employments' NOT NULL
 *  `legalEntityId` is still checked — the assertion guards owner-tier
 *  damage the FK should have prevented. */
export async function listDanglingOrgRefs(
  tx: BusinessTx,
): Promise<DanglingOrgRefRow[]> {
  const arm = (
    subject: "employee" | "employment",
    table: typeof employees | typeof employments,
    colName: string,
    colSql: SQL,
    target: SQL,
    liveOnly: boolean,
  ): SQL => sql`
    SELECT ${subject} AS "subjectType", s.id AS "subjectId",
           ${colName} AS "refColumn", ${colSql}::text AS "refId"
    FROM ${table} s
    WHERE ${colSql} IS NOT NULL
      ${liveOnly ? sql`AND s.deleted_at IS NULL AND s.purged_at IS NULL` : sql``}
      AND NOT EXISTS (
        SELECT 1 FROM ${target} t
        WHERE t.tenant_id = s.tenant_id AND t.id = ${colSql}
      )`;
  const res = await tx.execute<DanglingOrgRefRow>(sql`
    ${arm("employee", employees, "legalEntityId", sql`s.legal_entity_id`, sql`${legalEntities}`, true)}
    UNION ALL
    ${arm("employee", employees, "departmentId", sql`s.department_id`, sql`${departments}`, true)}
    UNION ALL
    ${arm("employee", employees, "positionId", sql`s.position_id`, sql`${positions}`, true)}
    UNION ALL
    ${arm("employee", employees, "locationId", sql`s.location_id`, sql`${locations}`, true)}
    UNION ALL
    ${arm("employee", employees, "managerId", sql`s.manager_id`, sql`${employees}`, true)}
    UNION ALL
    ${arm("employee", employees, "workScheduleId", sql`s.work_schedule_id`, sql`${workSchedules}`, true)}
    UNION ALL
    ${arm("employee", employees, "holidayCalendarId", sql`s.holiday_calendar_id`, sql`${holidayCalendars}`, true)}
    UNION ALL
    ${arm("employment", employments, "legalEntityId", sql`s.legal_entity_id`, sql`${legalEntities}`, false)}
    UNION ALL
    ${arm("employment", employments, "departmentId", sql`s.department_id`, sql`${departments}`, false)}
    UNION ALL
    ${arm("employment", employments, "positionId", sql`s.position_id`, sql`${positions}`, false)}
    UNION ALL
    ${arm("employment", employments, "locationId", sql`s.location_id`, sql`${locations}`, false)}
    UNION ALL
    ${arm("employment", employments, "managerId", sql`s.manager_id`, sql`${employees}`, false)}
    ORDER BY 1, 2, 3
  `);
  return res.rows;
}

// ── §11 scan 3 — primary-flag violations ────────────────────────────

export interface PrimaryFlagViolationRow extends Record<string, unknown> {
  subjectTable: "emergency_contacts" | "bank_accounts";
  employeeId: string;
  primaryCount: number;
}

/** §6.x's single-primary rule — more than one `is_primary` row per
 *  employee per table (the partial-unique write path should make this
 *  unreachable; the check catches owner-tier damage). */
export async function listPrimaryFlagViolations(
  tx: BusinessTx,
): Promise<PrimaryFlagViolationRow[]> {
  const res = await tx.execute<PrimaryFlagViolationRow>(sql`
    SELECT 'emergency_contacts' AS "subjectTable",
           employee_id AS "employeeId",
           count(*) FILTER (WHERE is_primary)::int AS "primaryCount"
    FROM ${emergencyContacts}
    GROUP BY tenant_id, employee_id
    HAVING count(*) FILTER (WHERE is_primary) > 1
    UNION ALL
    SELECT 'bank_accounts' AS "subjectTable",
           employee_id AS "employeeId",
           count(*) FILTER (WHERE is_primary)::int AS "primaryCount"
    FROM ${bankAccounts}
    GROUP BY tenant_id, employee_id
    HAVING count(*) FILTER (WHERE is_primary) > 1
    ORDER BY 2
  `);
  return res.rows;
}

// ── §11 scan 4 — work-schedule hours (warning-grade) ────────────────

/** Live work schedules — the service compares `hoursPerWeek` to
 *  `Σ weeklyPattern` in JS (the pattern's day-keys and fractions are
 *  validated at write; summing in SQL re-implements §4.3's grammar). */
export async function listLiveWorkSchedules(
  tx: BusinessTx,
): Promise<WorkScheduleRow[]> {
  return tx
    .select()
    .from(workSchedules)
    .where(and(isNull(workSchedules.deletedAt), isNull(workSchedules.purgedAt)))
    .orderBy(asc(workSchedules.id));
}

// ── workflow-reporting §18 scans (P5-T10) ───────────────────────────

export interface WorkflowVersionStatusDriftRow extends Record<string, unknown> {
  workflowDefinitionId: string;
  draftCount: number;
  publishedCount: number;
  versionIds: string[];
}

/** §18 W1's family-invariant belt under the partial unique indexes.
 *  The scan groups exactly what the lifecycle unique guarantees; a row
 *  here therefore means owner-tier/schema damage, never a service-write
 *  outcome the checker could itself reproduce. */
export async function listWorkflowVersionStatusDrift(
  tx: BusinessTx,
): Promise<WorkflowVersionStatusDriftRow[]> {
  const res = await tx.execute<WorkflowVersionStatusDriftRow>(sql`
    SELECT workflow_definition_id::text AS "workflowDefinitionId",
           count(*) FILTER (WHERE status = 'draft')::int AS "draftCount",
           count(*) FILTER (WHERE status = 'published')::int AS "publishedCount",
           array_agg(id::text ORDER BY version) AS "versionIds"
    FROM ${workflowVersions}
    WHERE deleted_at IS NULL AND purged_at IS NULL
    GROUP BY tenant_id, workflow_definition_id
    HAVING count(*) FILTER (WHERE status = 'draft') > 1
        OR count(*) FILTER (WHERE status = 'published') > 1
    ORDER BY workflow_definition_id
  `);
  return res.rows;
}

/** All workflow definition/version rows the W1 evaluator needs. The scan
 *  deliberately includes lifecycle markers: archived/purged control-plane
 *  rows are still stored state, and a published executable row must never
 *  depend on one. */
export async function listWorkflowDefinitionRowsForConsistency(tx: BusinessTx) {
  return {
    definitions: await tx
      .select()
      .from(workflowDefinitions)
      .orderBy(asc(workflowDefinitions.id)),
    versions: await tx
      .select()
      .from(workflowVersions)
      .orderBy(
        asc(workflowVersions.workflowDefinitionId),
        asc(workflowVersions.version),
      ),
  };
}

/** Graph rows for ONE version, including lifecycle markers. Evaluation is
 *  in the service because reachability/cycle semantics are grammar policy,
 *  not SQL shape. */
export async function listWorkflowGraphRowsForConsistency(
  tx: BusinessTx,
  workflowVersionId: string,
) {
  return {
    nodes: await tx
      .select()
      .from(workflowNodes)
      .where(eq(workflowNodes.workflowVersionId, workflowVersionId))
      .orderBy(asc(workflowNodes.key)),
    transitions: await tx
      .select()
      .from(workflowTransitions)
      .where(eq(workflowTransitions.workflowVersionId, workflowVersionId))
      .orderBy(asc(workflowTransitions.id)),
  };
}

/** §18 W2/W4 instance scan rows. Pin resolution is evaluated in JS so
 *  version↔definition and node↔version consistency share one code path. */
export async function listWorkflowPinScanRows(tx: BusinessTx) {
  return {
    instances: await tx
      .select()
      .from(workflowInstances)
      .orderBy(asc(workflowInstances.id)),
    tasks: await tx.select().from(workflowTasks).orderBy(asc(workflowTasks.id)),
    definitions: await tx.select().from(workflowDefinitions),
    versions: await tx.select().from(workflowVersions),
    nodes: await tx.select().from(workflowNodes),
  };
}

/** Published report rows for R1 — lifecycle-filtered to the executable row
 *  family because archived/purged definitions cannot execute. */
export async function listPublishedReportDefinitionsForConsistency(
  tx: BusinessTx,
) {
  return tx
    .select()
    .from(reportDefinitions)
    .where(
      and(
        eq(reportDefinitions.status, "published"),
        isNull(reportDefinitions.deletedAt),
        isNull(reportDefinitions.purgedAt),
      ),
    )
    .orderBy(asc(reportDefinitions.id));
}

export interface ReportExecutionConsistencyRow extends Record<string, unknown> {
  executionId: string;
  reportDefinitionId: string;
  status: string;
  fileObjectId: string | null;
  startedAt: Date | string | null;
  completedAt: Date | string | null;
  fileObjectExists: boolean;
  jobId: string | null;
  jobStatus: string | null;
  jobLockedAt: Date | string | null;
}

/** §18 R2's execution/artifact scan. The export job is linked by its
 *  payload execution id (the 1:1 execution↔job binding); artifact linkage
 *  checks both directions visible at the row layer — the execution's pointer
 *  must resolve, and a live completed row inside retention must have it. */
export async function listReportExecutionsForConsistency(
  tx: BusinessTx,
  staleBefore: Date,
): Promise<ReportExecutionConsistencyRow[]> {
  const res = await tx.execute<ReportExecutionConsistencyRow>(sql`
    SELECT e.id::text AS "executionId",
           e.report_definition_id::text AS "reportDefinitionId",
           e.status,
           e.file_object_id::text AS "fileObjectId",
           e.started_at AS "startedAt",
           e.completed_at AS "completedAt",
           (f.id IS NOT NULL) AS "fileObjectExists",
           j.id::text AS "jobId",
           j.status AS "jobStatus",
           j.locked_at AS "jobLockedAt"
    FROM ${reportExecutions} e
    LEFT JOIN ${fileObjects} f
      ON f.tenant_id = e.tenant_id AND f.id = e.file_object_id
    LEFT JOIN LATERAL (
      SELECT sj.id, sj.status, sj.locked_at
      FROM ${scheduledJobs} sj
      WHERE sj.tenant_id = e.tenant_id
        AND sj.type = 'report.export'
        AND sj.payload->>'executionId' = e.id::text
      ORDER BY sj.created_at DESC, sj.id DESC
      LIMIT 1
    ) j ON true
    WHERE e.deleted_at IS NULL AND e.purged_at IS NULL
      AND (
        e.status = 'running'
        OR (e.status = 'completed' AND e.completed_at IS NOT NULL)
        OR e.file_object_id IS NOT NULL
      )
      AND (
        e.status <> 'running'
        OR e.started_at < ${staleBefore}
        OR j.id IS NULL
        OR j.status <> 'running'
        OR j.locked_at IS NULL
        OR j.locked_at < ${staleBefore}
        OR e.file_object_id IS NOT NULL
      )
    ORDER BY e.id
  `);
  return res.rows;
}

// ── config-engine §14 scans (P4-T10 — S1–S9) ───────────────────────

/** Every studio parent-definition row, including archived/purged rows.
 *  §14's integrity classes are about the STORED payload, not the live
 *  resolution set, so these scans deliberately do not lifecycle-filter. */
export async function listStudioDefinitionsForConsistency(tx: BusinessTx) {
  return {
    fields: await tx
      .select()
      .from(customFieldDefinitions)
      .orderBy(asc(customFieldDefinitions.id)),
    forms: await tx
      .select()
      .from(formDefinitions)
      .orderBy(asc(formDefinitions.id)),
    menus: await tx
      .select()
      .from(menuDefinitions)
      .orderBy(asc(menuDefinitions.id)),
    dashboards: await tx
      .select()
      .from(dashboardDefinitions)
      .orderBy(asc(dashboardDefinitions.id)),
    themes: await tx
      .select()
      .from(themeDefinitions)
      .orderBy(asc(themeDefinitions.id)),
  };
}

/** Published form trees. Sections survive with a NULL field side when a
 *  planted tree is section-only; evaluation owns the grammar semantics. */
export async function listPublishedFormTreesForConsistency(tx: BusinessTx) {
  return tx
    .select({
      definition: formDefinitions,
      section: formSections,
      field: formFields,
    })
    .from(formDefinitions)
    .innerJoin(
      formSections,
      and(
        eq(formSections.tenantId, formDefinitions.tenantId),
        eq(formSections.formDefinitionId, formDefinitions.id),
      ),
    )
    .leftJoin(
      formFields,
      and(
        eq(formFields.tenantId, formSections.tenantId),
        eq(formFields.formSectionId, formSections.id),
      ),
    )
    .where(eq(formDefinitions.status, "published"))
    .orderBy(
      asc(formDefinitions.id),
      asc(formSections.position),
      asc(formFields.position),
    );
}

export async function listPublishedMenuTreesForConsistency(tx: BusinessTx) {
  return tx
    .select({ definition: menuDefinitions, item: menuItems })
    .from(menuDefinitions)
    .innerJoin(
      menuItems,
      and(
        eq(menuItems.tenantId, menuDefinitions.tenantId),
        eq(menuItems.menuDefinitionId, menuDefinitions.id),
      ),
    )
    .where(eq(menuDefinitions.status, "published"))
    .orderBy(asc(menuDefinitions.id), asc(menuItems.position));
}

export async function listPublishedDashboardTreesForConsistency(
  tx: BusinessTx,
) {
  return tx
    .select({ definition: dashboardDefinitions, widget: dashboardWidgets })
    .from(dashboardDefinitions)
    .innerJoin(
      dashboardWidgets,
      and(
        eq(dashboardWidgets.tenantId, dashboardDefinitions.tenantId),
        eq(dashboardWidgets.dashboardDefinitionId, dashboardDefinitions.id),
      ),
    )
    .where(eq(dashboardDefinitions.status, "published"))
    .orderBy(asc(dashboardDefinitions.id), asc(dashboardWidgets.position));
}

export interface StudioPublishedDuplicateRow extends Record<string, unknown> {
  kind: "form" | "menu" | "dashboard";
  key: string;
  publishedCount: number;
  definitionIds: string[];
}

/** §14 S3 — the belt under the target-bound partial unique indexes. The
 *  scan groups exactly the index predicate (`status = 'published'`); a
 *  planted duplicate therefore names the same stored set the unique was
 *  meant to make impossible. */
export async function listDuplicatePublishedStudioDefinitions(
  tx: BusinessTx,
): Promise<StudioPublishedDuplicateRow[]> {
  const res = await tx.execute<StudioPublishedDuplicateRow>(sql`
    SELECT 'form' AS kind, key, count(*)::int AS "publishedCount",
           array_agg(id::text ORDER BY version) AS "definitionIds"
    FROM ${formDefinitions}
    WHERE status = 'published'
    GROUP BY key HAVING count(*) > 1
    UNION ALL
    SELECT 'menu' AS kind, min(key) AS key, count(*)::int AS "publishedCount",
           array_agg(id::text ORDER BY version) AS "definitionIds"
    FROM ${menuDefinitions}
    WHERE status = 'published'
    HAVING count(*) > 1
    UNION ALL
    SELECT 'dashboard' AS kind, key, count(*)::int AS "publishedCount",
           array_agg(id::text ORDER BY version) AS "definitionIds"
    FROM ${dashboardDefinitions}
    WHERE status = 'published'
    GROUP BY key HAVING count(*) > 1
    ORDER BY kind, key
  `);
  return res.rows;
}

export interface StudioCustomFieldValueRow extends Record<string, unknown> {
  employeeId: string;
  key: string;
  value: unknown;
}

/** The value host flattened one row per custom-field key. Purged employee
 *  rows are gone for consistency purposes; archived employees still carry
 *  reportable stored state. */
export async function listStudioCustomFieldValues(
  tx: BusinessTx,
): Promise<StudioCustomFieldValueRow[]> {
  const res = await tx.execute<StudioCustomFieldValueRow>(sql`
    SELECT e.id::text AS "employeeId", kv.key, kv.value
    FROM ${employees} e
    CROSS JOIN LATERAL jsonb_each(e.custom_fields) kv
    WHERE e.purged_at IS NULL
    ORDER BY e.id, kv.key
  `);
  return res.rows;
}

export async function listStudioFileObjectStates(tx: BusinessTx) {
  return tx
    .select({
      id: fileObjects.id,
      status: fileObjects.status,
      sizeBytes: fileObjects.sizeBytes,
      mimeDetected: fileObjects.mimeDetected,
      mimeDeclared: fileObjects.mimeDeclared,
    })
    .from(fileObjects)
    .orderBy(asc(fileObjects.id));
}

/** Every studio CONTENT row (sections/fields/items/widgets/tokens) across
 *  all lifecycle states. §15 versions these rows independently of their
 *  parents, so §14's S1/S7 inventory must decode and floor-check them
 *  individually. */
export async function listStudioContentRowsForConsistency(tx: BusinessTx) {
  return {
    sections: await tx
      .select()
      .from(formSections)
      .orderBy(asc(formSections.id)),
    fields: await tx.select().from(formFields).orderBy(asc(formFields.id)),
    items: await tx.select().from(menuItems).orderBy(asc(menuItems.id)),
    widgets: await tx
      .select()
      .from(dashboardWidgets)
      .orderBy(asc(dashboardWidgets.id)),
    tokens: await tx.select().from(themeTokens).orderBy(asc(themeTokens.id)),
  };
}

export async function listStudioSettingsForConsistency(tx: BusinessTx) {
  return tx
    .select({ key: tenantSettings.key, value: tenantSettings.value })
    .from(tenantSettings)
    .where(inArray(tenantSettings.key, ["studio.layout", "studio.activeTheme"]))
    .orderBy(asc(tenantSettings.key));
}
