import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import {
  REPORT_DATA_SOURCE_REGISTRY,
  REPORT_DEGRADATION_CLASSES,
  SCHEMA_VERSIONS,
  revalidateReportDefinitionForRuntime,
} from "@myofficehrm/studio-schemas";

import type { BusinessTx } from "../../shared/db/tenant-executor.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import { ConsistencyRepository } from "../../shared/consistency/consistency.repository.js";
import {
  computeChargeableDays,
  LeaveRepository,
  leavePeriodEnd,
  parseLeaveYearStart,
  quantizeAmount,
  scheduledHoursForDate,
  SEED_LEAVE_YEAR_START_KEY,
  type LeaveRequestRow,
} from "../../shared/leave/leave.repository.js";
import { OrgRepository } from "../../shared/org/org.repository.js";
import { StudioRepository } from "../../shared/studio/studio.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { parsePublicWebhookUrl } from "../../shared/webhooks/ssrf.js";
import { WorkflowCoreService } from "../../shared/workflows/workflow-core.service.js";
import { WorkflowRepository } from "../../shared/workflows/workflow.repository.js";
import type { ListFindingsQuery } from "./consistency.dto.js";
import { collectStudioConsistencyFindings } from "./studio-consistency.assertions.js";

/**
 * P3-T6/P4-T10 — the `consistency.check` domain assertions (leave.md
 * §6.4's seven classes + employee-core §11's S3 set + config-engine
 * §14's S1–S8) and the findings surface the S3 requirement adds. The
 * handler stays in `JobConsumersService` (the P2-T9 consumer) and
 * delegates here; the
 * SAME run writes the `consistency_findings` journal AND returns the
 * digest the job throws — findings are queryable/admin-visible
 * (S3's minimum) without weakening the `last_error` channel.
 *
 * Postures carried:
 *
 *  • Sweeps fix, the checker only reports — this service NEVER
 *    repairs. The only writes are its own journal rows (upsert by
 *    fingerprint + resolve-by-absence).
 *  • One tx for the whole scan — the journal and the scans commit
 *    atomically; a mid-scan error aborts the run and resolves
 *    nothing (a partial run must not silently "heal" findings it
 *    never re-checked).
 *  • The §8.4 mirror read uses ONE business date (UTC today) — the
 *    sweep converges per-employee-tz; §6.4's assertion approximates
 *    (recorded in §17).
 */

/** Deterministic dedupe key — `${kind}:${subject refs}`; a re-run
 *  seeing the same drift refreshes the same row. */
function fp(kind: string, ...parts: string[]): string {
  return `${kind}:${parts.join(":")}`;
}

interface FindingSeed {
  kind: string;
  severity: "drift" | "warning" | "error";
  fingerprint: string;
  detail: Record<string, unknown>;
  /** The employee the finding is ABOUT (value ref, never an FK) —
   *  the subject-erasure hook: subject-scoped erasure deletes the
   *  row through this column (manifest's `column` rule), so an
   *  erased employee's recorded drift doesn't outlive the subject. */
  subjectEmployeeId?: string | undefined;
}

/** The employee's live chargeable-day inputs — the SAME source the
 *  §5.2 write path reads (workSchedule mirror → pattern;
 *  holidayCalendar mirror → holiday dates). NULL = the schedule
 *  can't be resolved (a separated employee's stale draft can't be
 *  judged — the defect classes that don't need it still run). */
async function requestScheduleFor(
  tx: BusinessTx,
  deps: {
    employees: EmployeeRepository;
    org: OrgRepository;
    leave: LeaveRepository;
  },
  employeeId: string,
  range?: { startDate: string; endDate: string } | undefined,
): Promise<{
  weeklyPattern: Record<string, number>;
  holidays: ReadonlySet<string>;
} | null> {
  const employee = await deps.employees.findEmployeeById(tx, employeeId);
  if (
    employee === undefined ||
    employee.deletedAt !== null ||
    employee.purgedAt !== null ||
    employee.workScheduleId === null
  ) {
    return null;
  }
  const schedule = await deps.org.findWorkScheduleById(
    tx,
    employee.workScheduleId,
  );
  if (schedule === undefined) return null;
  const holidays = new Set<string>();
  if (employee.holidayCalendarId !== null && range !== undefined) {
    for (const d of await deps.leave.listHolidayDatesInRange(
      tx,
      employee.holidayCalendarId,
      range.startDate,
      range.endDate,
    )) {
      holidays.add(d);
    }
  }
  return {
    weeklyPattern: schedule.weeklyPattern as Record<string, number>,
    holidays,
  };
}

/** A request's chargeable-date set in §5.3's hour-space — day-unit
 *  rows expand via `computeChargeableDays` (halves ride their
 *  `equivalent`), hour-unit rows are their single start date.
 *  `hours` is the row's charge against `date` in HOURS — the stored
 *  quarter-hour value for hour-unit requests (never the
 *  fraction→hours round trip, which re-rounds an exact fit into a
 *  false overlap), `equivalent × scheduled` for day-unit rows
 *  (equivalents are 1|0.5 — exact in binary). NULL when the
 *  schedule can't resolve. */
async function chargeableDatesFor(
  tx: BusinessTx,
  deps: {
    employees: EmployeeRepository;
    org: OrgRepository;
    leave: LeaveRepository;
  },
  request: LeaveRequestRow,
): Promise<{ date: string; equivalent: number; hours: number }[] | null> {
  const schedule = await requestScheduleFor(tx, deps, request.employeeId, {
    startDate: request.startDate,
    endDate: request.endDate,
  });
  if (schedule === null) return null;
  if (request.unit === "hour") {
    const cap = scheduledHoursForDate(
      schedule.weeklyPattern,
      request.startDate,
    );
    const hours = Number(request.hours ?? "0");
    return [
      {
        date: request.startDate,
        equivalent: cap <= 0 ? 0 : hours / cap,
        hours,
      },
    ];
  }
  const charged = computeChargeableDays({
    weeklyPattern: schedule.weeklyPattern,
    holidays: schedule.holidays,
    startDate: request.startDate,
    endDate: request.endDate,
    startHalf: request.startHalf === true,
    endHalf: request.endHalf === true,
  });
  return charged.days.map((d) => ({
    date: d.date,
    equivalent: d.equivalent,
    hours: d.equivalent * scheduledHoursForDate(schedule.weeklyPattern, d.date),
  }));
}

@Injectable()
export class ConsistencyService {
  constructor(
    @Inject(ConsistencyRepository) private readonly repo: ConsistencyRepository,
    @Inject(LeaveRepository) private readonly leaveRepo: LeaveRepository,
    @Inject(EmployeeRepository) private readonly employees: EmployeeRepository,
    @Inject(OrgRepository) private readonly org: OrgRepository,
    @Inject(WorkflowRepository)
    private readonly workflowRepo: WorkflowRepository,
    @Inject(WorkflowCoreService)
    private readonly workflowCore: WorkflowCoreService,
    @Inject(StudioRepository)
    private readonly studioRepo: StudioRepository,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  // ── The scheduled scan (the job handler delegates here) ───────────

  /** Runs every §6.4 + §11 + config-engine §14 assertion in ONE tx,
   *  journals the findings (fingerprint-upsert + resolve-by-absence),
   *  and returns the digest — drift/error findings are what the job throws into
   *  `last_error`; warnings surface without throwing (§11's
   *  hoursPerWeek grade). */
  async runScan(): Promise<{
    drift: { kind: string; detail: Record<string, unknown> }[];
    errors: { kind: string; detail: Record<string, unknown> }[];
    warnings: { kind: string; detail: Record<string, unknown> }[];
  }> {
    return this.repo.withTx(async (tx) => {
      const findings: FindingSeed[] = [];
      const add = (
        kind: string,
        fingerprintParts: string[],
        detail: Record<string, unknown>,
        severity: "drift" | "warning" | "error" = "drift",
        subjectEmployeeId?: string,
      ) => {
        findings.push({
          kind,
          severity,
          fingerprint: fp(kind, ...fingerprintParts),
          detail,
          subjectEmployeeId,
        });
      };
      const deps = {
        employees: this.employees,
        org: this.org,
        leave: this.leaveRepo,
      };

      const yearStart = parseLeaveYearStart(
        (await this.leaveRepo.getTenantSetting(tx, SEED_LEAVE_YEAR_START_KEY))
          ?.value,
      );
      const today = new Date().toISOString().slice(0, 10);

      // §6.4 #1 — materialization drift (the four columns). The
      // period→end map derives from TODAY's `leave.yearStart` — the
      // same derivation the sweeps apply; stored rows never re-anchor.
      const balances = await this.leaveRepo.listLeaveBalancesSweep(tx);
      const periodEnds = new Map<string, string>();
      for (const b of balances) {
        if (!periodEnds.has(b.period)) {
          periodEnds.set(b.period, leavePeriodEnd(yearStart, b.period));
        }
      }
      for (const d of await this.repo.listLeaveMaterializationDrift(
        tx,
        periodEnds,
      )) {
        const base = {
          employeeId: d.employeeId,
          leaveTypeId: d.leaveTypeId,
          period: d.period,
        };
        const cols = [
          ["entitled", d.entitled, d.sumEntitled],
          ["adjusted", d.adjusted, d.sumAdjusted],
          ["taken", d.taken, d.sumTaken],
          ["pending", d.pending, d.sumPending],
        ] as const;
        for (const [col, stored, expected] of cols) {
          if (Number(stored) !== Number(expected)) {
            add(
              `leave.balance.${col}`,
              [d.balanceId],
              {
                ...base,
                stored,
                expected,
              },
              "drift",
              d.employeeId,
            );
          }
        }
      }

      // §6.4 #2 — overdraw on a !allowNegativeBalance type.
      for (const b of await this.repo.listOverdrawnLeaveBalances(tx)) {
        add(
          "leave.balance.overdraw",
          [b.id],
          {
            employeeId: b.employeeId,
            leaveTypeId: b.leaveTypeId,
            period: b.period,
            entitled: b.entitled,
            adjusted: b.adjusted,
            taken: b.taken,
            pending: b.pending,
          },
          "drift",
          b.employeeId,
        );
      }

      // §6.4 #3 — dangling references.
      for (const e of await this.repo.listEntitlementsWithDanglingPolicy(tx)) {
        add(
          "leave.entitlement.dangling-policy",
          [e.id],
          {
            employeeId: e.employeeId,
            leaveTypeId: e.leaveTypeId,
            period: e.period,
            sourcePolicyId: e.sourcePolicyId,
          },
          "drift",
          e.employeeId,
        );
      }
      for (const r of await this.repo.listRequestsWithDanglingType(tx)) {
        add(
          "leave.request.dangling-type",
          [r.id],
          {
            employeeId: r.employeeId,
            leaveTypeId: r.leaveTypeId,
          },
          "drift",
          r.employeeId,
        );
      }
      for (const r of await this.repo.listRequestsWithDanglingAttachment(tx)) {
        add(
          "leave.request.dangling-attachment",
          [r.id],
          {
            employeeId: r.employeeId,
            attachmentFileObjectId: r.attachmentFileObjectId,
          },
          "drift",
          r.employeeId,
        );
      }

      // §6.4 #4 — the §8.4 mirror drift (one business date — see the
      // header's recorded approximation).
      for (const e of await this.repo.listOnLeaveWithoutCoverage(tx, today)) {
        add(
          "leave.presence.onleave-uncovered",
          [e.id],
          {
            employeeId: e.id,
            status: e.status,
            date: today,
          },
          "drift",
          e.id,
        );
      }
      for (const e of await this.repo.listActiveWithCoverage(tx, today)) {
        add(
          "leave.presence.active-covered",
          [e.id],
          {
            employeeId: e.id,
            status: e.status,
            date: today,
          },
          "drift",
          e.id,
        );
      }

      // §6.4 #5 — non-terminal request defects: unit mismatch,
      // off-quantum amount, zero chargeable days.
      for (const {
        request,
        typeUnit,
      } of await this.repo.listNonTerminalLeaveRequests(tx)) {
        if (request.unit !== typeUnit) {
          add(
            "leave.request.unit-mismatch",
            [request.id],
            {
              employeeId: request.employeeId,
              unit: request.unit,
              typeUnit,
            },
            "drift",
            request.employeeId,
          );
        }
        if (
          request.amount !== null &&
          quantizeAmount(typeUnit, Number(request.amount)) === null
        ) {
          add(
            "leave.request.off-quantum",
            [request.id],
            {
              employeeId: request.employeeId,
              amount: request.amount,
              typeUnit,
            },
            "drift",
            request.employeeId,
          );
        }
        // The chargeable-days leg is schedule-sensitive — it can only
        // evaluate against the CURRENT schedule mirror (there is no
        // schedule history). For `approved` rows that's unsound: a
        // request correctly charged under the schedule in force at
        // approval reads as zero-chargeable after a schedule change —
        // settled history, not the §6.4 "write-path bugs surfaced"
        // class. `draft`/`submitted` stay covered: they're open claims
        // the approver SHOULD see flagged against the live schedule.
        if (request.status !== "approved") {
          const days = await chargeableDatesFor(tx, deps, request);
          if (
            days !== null &&
            days.reduce((s, d) => s + d.equivalent, 0) <= 0
          ) {
            add(
              "leave.request.no-chargeable-days",
              [request.id],
              {
                employeeId: request.employeeId,
                startDate: request.startDate,
                endDate: request.endDate,
              },
              "drift",
              request.employeeId,
            );
          }
        }
      }

      // §6.4 #6 — §5.3's per-date charge cap, per employee, in hour
      // space (the write path's exact comparison — summing fractions
      // re-rounds; cap = the day's scheduled hours).
      const claiming = await this.repo.listClaimingLeaveRequests(tx);
      const byEmployee = new Map<string, typeof claiming>();
      for (const row of claiming) {
        const list = byEmployee.get(row.request.employeeId) ?? [];
        list.push(row);
        byEmployee.set(row.request.employeeId, list);
      }
      for (const [employeeId, rows] of byEmployee) {
        const range = {
          startDate: rows
            .map((r) => r.request.startDate)
            .sort((a, b) => a.localeCompare(b))[0]!,
          endDate: rows
            .map((r) => r.request.endDate)
            .sort((a, b) => b.localeCompare(a))[0]!,
        };
        const schedule = await requestScheduleFor(tx, deps, employeeId, range);
        if (schedule === null) continue; // can't assert without a pattern
        const perDate = new Map<string, number>();
        const witnesses = new Map<string, string[]>();
        for (const { request } of rows) {
          const days = await chargeableDatesFor(tx, deps, request);
          if (days === null) continue;
          for (const d of days) {
            const cap = scheduledHoursForDate(schedule.weeklyPattern, d.date);
            if (cap <= 0) continue;
            perDate.set(d.date, (perDate.get(d.date) ?? 0) + d.hours);
            witnesses.set(d.date, [
              ...(witnesses.get(d.date) ?? []),
              request.id,
            ]);
          }
        }
        for (const [date, sum] of perDate) {
          const cap = scheduledHoursForDate(schedule.weeklyPattern, date);
          if (cap > 0 && sum > cap) {
            add(
              "leave.request.overlap",
              [employeeId, date],
              {
                employeeId,
                date,
                charged: sum,
                cap,
                requestIds: witnesses.get(date),
              },
              "drift",
              employeeId,
            );
          }
        }
      }

      // §6.4 #7 — approval-binding drift, both directions.
      for (const i of await this.repo.listDanglingLeaveWorkflowSubjects(tx)) {
        add("workflow.instance.dangling-subject", [i.id], {
          subjectType: i.subjectType,
          subjectId: i.subjectId,
          status: i.status,
        });
      }
      for (const d of await this.repo.listSubmittedLeaveBindingDrift(tx)) {
        add(
          "leave.request.binding-drift",
          [d.request.id],
          {
            assertion: "W3",
            leaveRequestId: d.request.id,
            employeeId: d.request.employeeId,
            workflowInstanceId: d.request.workflowInstanceId,
            boundInstanceId: d.instanceId,
            boundInstanceStatus: d.instanceStatus ?? null,
          },
          "error",
          d.request.employeeId,
        );
      }

      // workflow-reporting §18 W1 — definition/version invariant drift. The
      // partial uniques and publish validator are the write-path guarantee;
      // this scan is the independent belt. Graph evaluation is structural
      // (ids, reachability, cycles), deliberately separate from live-registry
      // semantics so a removed fact does not masquerade as schema damage.
      for (const d of await this.repo.listWorkflowVersionStatusDrift(tx)) {
        add(
          "workflow.definition.invariant",
          [d.workflowDefinitionId, "multiple-live-version"],
          {
            assertion: "W1",
            invariant: "multiple-live-version",
            workflowDefinitionId: d.workflowDefinitionId,
            draftCount: d.draftCount,
            publishedCount: d.publishedCount,
            versionIds: d.versionIds,
          },
          "error",
        );
      }
      const definitionRows =
        await this.repo.listWorkflowDefinitionRowsForConsistency(tx);
      const liveDefinitions = new Map(
        definitionRows.definitions
          .filter((d) => d.deletedAt === null && d.purgedAt === null)
          .map((d) => [d.id, d] as const),
      );
      for (const version of definitionRows.versions) {
        if (
          version.status !== "published" ||
          version.deletedAt !== null ||
          version.purgedAt !== null
        ) {
          continue;
        }
        const problems: Record<string, unknown>[] = [];
        if (!liveDefinitions.has(version.workflowDefinitionId)) {
          problems.push({
            invariant: "dangling-definition-ref",
            workflowDefinitionId: version.workflowDefinitionId,
          });
        }
        const graph = await this.repo.listWorkflowGraphRowsForConsistency(
          tx,
          version.id,
        );
        const liveNodes = graph.nodes.filter(
          (n) => n.deletedAt === null && n.purgedAt === null,
        );
        const liveTransitions = graph.transitions.filter(
          (t) => t.deletedAt === null && t.purgedAt === null,
        );
        const nodeById = new Map(liveNodes.map((n) => [n.id, n] as const));
        for (const transition of liveTransitions) {
          for (const [field, nodeId] of [
            ["fromNodeId", transition.fromNodeId],
            ["toNodeId", transition.toNodeId],
          ] as const) {
            const target = nodeById.get(nodeId);
            if (
              target === undefined ||
              target.workflowVersionId !== version.id
            ) {
              problems.push({
                invariant: "dangling-transition-ref",
                transitionId: transition.id,
                field,
                nodeId,
              });
            }
          }
        }
        const triggers = liveNodes.filter((n) => n.type === "trigger");
        if (triggers.length !== 1) {
          problems.push({
            invariant: "trigger-count",
            count: triggers.length,
          });
        }
        const adjacency = new Map<string, string[]>();
        for (const transition of liveTransitions) {
          if (!nodeById.has(transition.fromNodeId)) continue;
          adjacency.set(transition.fromNodeId, [
            ...(adjacency.get(transition.fromNodeId) ?? []),
            transition.toNodeId,
          ]);
        }
        const reachable = new Set<string>();
        if (triggers.length === 1) {
          const pending = [triggers[0]!.id];
          while (pending.length > 0) {
            const id = pending.pop()!;
            if (reachable.has(id)) continue;
            reachable.add(id);
            for (const next of adjacency.get(id) ?? []) {
              if (nodeById.has(next)) pending.push(next);
            }
          }
        }
        const state = new Map<string, "visiting" | "done">();
        const cyclic: string[] = [];
        const visit = (id: string, trail: string[]): void => {
          if (state.get(id) === "done") return;
          if (state.get(id) === "visiting") {
            cyclic.push([...trail, id].join(">"));
            return;
          }
          state.set(id, "visiting");
          for (const next of adjacency.get(id) ?? []) {
            if (nodeById.has(next)) visit(next, [...trail, id]);
          }
          state.set(id, "done");
        };
        for (const node of liveNodes) visit(node.id, []);
        if (cyclic.length > 0) {
          problems.push({ invariant: "cycle", paths: cyclic.slice(0, 10) });
        }
        if (triggers.length === 1) {
          const unreachable = liveNodes
            .filter((n) => !reachable.has(n.id))
            .map((n) => ({ id: n.id, key: n.key, type: n.type }));
          if (unreachable.length > 0) {
            problems.push({
              invariant: "unreachable-node",
              nodes: unreachable,
            });
          }
        }
        if (problems.length > 0) {
          add(
            "workflow.definition.invariant",
            [version.id, "published-graph"],
            {
              assertion: "W1",
              invariant: "published-graph",
              workflowDefinitionId: version.workflowDefinitionId,
              workflowVersionId: version.id,
              version: version.version,
              problems,
            },
            "error",
          );
        }
      }

      // §18 W2/W4 — pin resolution. NULL pins are W4's conversion-window
      // class; non-NULL pins that cannot resolve (or cross version/definition
      // families) are W2. Resolution is pure EXISTENCE + family membership —
      // the pinned runtime (`loadWorkflowGraphByVersionId`) loads rows by id
      // regardless of lifecycle stamps, so an archived/purged definition's
      // pins still resolve and lifecycle visibility stays W1's invariant
      // domain. Evaluation uses the full row set because resolvable refs may
      // point at lifecycle-archived rows.
      const pinRows = await this.repo.listWorkflowPinScanRows(tx);
      const pinDefinitions = new Map(
        pinRows.definitions.map((d) => [d.id, d] as const),
      );
      const pinVersions = new Map(
        pinRows.versions.map((v) => [v.id, v] as const),
      );
      const pinNodes = new Map(pinRows.nodes.map((n) => [n.id, n] as const));
      const livePinInstances = pinRows.instances.filter(
        (i) => i.deletedAt === null && i.purgedAt === null,
      );
      const livePinTasks = pinRows.tasks.filter(
        (t) => t.deletedAt === null && t.purgedAt === null,
      );
      const instanceById = new Map(
        livePinInstances.map((i) => [i.id, i] as const),
      );
      for (const instance of livePinInstances) {
        const problems: Record<string, unknown>[] = [];
        if (instance.workflowDefinitionId !== null) {
          const definition = pinDefinitions.get(instance.workflowDefinitionId);
          if (definition === undefined) {
            problems.push({
              pin: "workflowDefinitionId",
              value: instance.workflowDefinitionId,
              reason: "unresolvable-definition",
            });
          }
        }
        const version =
          instance.workflowVersionId === null
            ? undefined
            : pinVersions.get(instance.workflowVersionId);
        if (instance.workflowVersionId !== null) {
          if (version === undefined) {
            problems.push({
              pin: "workflowVersionId",
              value: instance.workflowVersionId,
              reason: "unresolvable-version",
            });
          } else if (
            instance.workflowDefinitionId !== null &&
            version.workflowDefinitionId !== instance.workflowDefinitionId
          ) {
            problems.push({
              pin: "workflowVersionId",
              value: instance.workflowVersionId,
              reason: "version-definition-mismatch",
              versionDefinitionId: version.workflowDefinitionId,
            });
          }
        }
        if (instance.currentNodeId !== null) {
          const node = pinNodes.get(instance.currentNodeId);
          if (node === undefined) {
            problems.push({
              pin: "currentNodeId",
              value: instance.currentNodeId,
              reason: "unresolvable-node",
            });
          } else if (
            instance.workflowVersionId !== null &&
            node.workflowVersionId !== instance.workflowVersionId
          ) {
            problems.push({
              pin: "currentNodeId",
              value: instance.currentNodeId,
              reason: "node-version-mismatch",
              nodeVersionId: node.workflowVersionId,
            });
          }
        }
        if (problems.length > 0) {
          add(
            "workflow.instance.pin-unresolvable",
            [instance.id],
            {
              assertion: "W2",
              workflowInstanceId: instance.id,
              subjectType: instance.subjectType,
              subjectId: instance.subjectId,
              status: instance.status,
              problems,
            },
            "error",
          );
        }
      }
      for (const task of livePinTasks) {
        if (task.workflowNodeId === null) continue;
        const node = pinNodes.get(task.workflowNodeId);
        const instance = instanceById.get(task.workflowInstanceId);
        const problems: Record<string, unknown>[] = [];
        if (node === undefined) {
          problems.push({
            pin: "workflowNodeId",
            value: task.workflowNodeId,
            reason: "unresolvable-node",
          });
        } else if (
          instance?.workflowVersionId != null &&
          node.workflowVersionId !== instance.workflowVersionId
        ) {
          problems.push({
            pin: "workflowNodeId",
            value: task.workflowNodeId,
            reason: "node-version-mismatch",
            nodeVersionId: node.workflowVersionId,
          });
        }
        if (problems.length > 0) {
          add(
            "workflow.instance.pin-unresolvable",
            [task.id],
            {
              assertion: "W2",
              workflowTaskId: task.id,
              workflowInstanceId: task.workflowInstanceId,
              kind: task.kind,
              status: task.status,
              problems,
            },
            "error",
          );
        }
      }

      // §18 R1 — published reports revalidated against the live registry.
      // Source/below-floor/malformed grammar/unknown permission are errors;
      // unresolved OUTPUT columns are the deliberately degraded warning class.
      const reportRows =
        await this.repo.listPublishedReportDefinitionsForConsistency(tx);
      if (reportRows.length > 0) {
        const customFieldDefinitions =
          await this.studioRepo.listCustomFieldDefinitions(tx);
        const permissionKeys = await this.workflowRepo.listPermissionKeys(tx);
        for (const report of reportRows) {
          const content = {
            dataSource: report.dataSource,
            definition: report.definition,
          };
          if (report.schemaVersion < SCHEMA_VERSIONS.report) {
            add(
              "report.definition.invariant",
              [report.id, "below-floor"],
              {
                assertion: "R1",
                reason: "below-floor-grammar",
                reportDefinitionId: report.id,
                key: report.key,
                version: report.version,
                schemaVersion: report.schemaVersion,
              },
              "error",
            );
          }
          const validation = revalidateReportDefinitionForRuntime(content, {
            dataSources: REPORT_DATA_SOURCE_REGISTRY,
            permissionKeys,
            customFieldDefinitions: customFieldDefinitions as never,
          });
          const sourceKnown = REPORT_DATA_SOURCE_REGISTRY.some(
            (source) => source.key === report.dataSource,
          );
          for (const issue of validation.issues) {
            const unresolvedColumn =
              issue.degradation === REPORT_DEGRADATION_CLASSES.unresolvedColumn;
            if (unresolvedColumn && !sourceKnown) continue;
            add(
              "report.definition.invariant",
              [report.id, issue.code, issue.path.join(".")],
              {
                assertion: "R1",
                reason: issue.code,
                reportDefinitionId: report.id,
                key: report.key,
                version: report.version,
                dataSource: report.dataSource,
                path: issue.path,
                message: issue.message,
              },
              unresolvedColumn ? "warning" : "error",
            );
          }
        }
      }

      // §18 R2 — stale running executions and artifact/file linkage drift.
      // A running row is stale when its 1:1 job is absent/not-running or its
      // heartbeat lease has crossed the job runner's stale threshold. Purged
      // artifacts are legitimate only after the seven-day retention boundary.
      const jobsStaleSeconds = this.config.get<number>("JOBS_STALE_SECONDS", {
        infer: true,
      });
      const reportStaleBefore = new Date(Date.now() - jobsStaleSeconds * 1000);
      const artifactTtlMs = 7 * 24 * 60 * 60 * 1000;
      const scanDate = (value: Date | string | null): Date | null =>
        value === null ? null : value instanceof Date ? value : new Date(value);
      for (const row of await this.repo.listReportExecutionsForConsistency(
        tx,
        reportStaleBefore,
      )) {
        if (row.status === "running") {
          const staleHeartbeat =
            row.jobId === null ||
            row.jobStatus !== "running" ||
            row.jobLockedAt === null ||
            (scanDate(row.jobLockedAt)?.getTime() ?? 0) <
              reportStaleBefore.getTime() ||
            row.startedAt === null ||
            (scanDate(row.startedAt)?.getTime() ?? 0) <
              reportStaleBefore.getTime();
          if (staleHeartbeat) {
            add(
              "report.execution.stale",
              [row.executionId],
              {
                assertion: "R2",
                reportExecutionId: row.executionId,
                reportDefinitionId: row.reportDefinitionId,
                startedAt: scanDate(row.startedAt)?.toISOString() ?? null,
                jobId: row.jobId,
                jobStatus: row.jobStatus,
                jobLockedAt: scanDate(row.jobLockedAt)?.toISOString() ?? null,
                staleBefore: reportStaleBefore.toISOString(),
              },
              "warning",
            );
          }
        }
        const artifactRetained =
          row.completedAt !== null &&
          (scanDate(row.completedAt)?.getTime() ?? 0) + artifactTtlMs >
            Date.now();
        if (row.fileObjectId !== null && !row.fileObjectExists) {
          add(
            "report.execution.artifact-linkage",
            [row.executionId, "missing-file-object"],
            {
              assertion: "R2",
              reportExecutionId: row.executionId,
              reportDefinitionId: row.reportDefinitionId,
              fileObjectId: row.fileObjectId,
              fileObjectExists: row.fileObjectExists,
            },
            "warning",
          );
        }
        if (
          row.status === "completed" &&
          artifactRetained &&
          row.fileObjectId === null
        ) {
          add(
            "report.execution.artifact-linkage",
            [row.executionId, "missing-artifact-link"],
            {
              assertion: "R2",
              reportExecutionId: row.executionId,
              reportDefinitionId: row.reportDefinitionId,
              completedAt: scanDate(row.completedAt)?.toISOString() ?? null,
            },
            "warning",
          );
        }
      }

      // workflow-reporting §7/§3.3 — conversion-window and registry-drift
      // assertions. These are findings only: the scan never repairs pins and
      // never skips an approval/update node. Legacy NULL pins are warning-grade
      // while the bounded workflow.legacy-backfill job converges the window;
      // registry shrinkage under an in-flight pinned version is warning-class
      // (repairable), never decode-error-class.
      const workflowLegacyCutoffRaw = this.config.get<string>(
        "WORKFLOW_LEGACY_CONTRACT_CUTOFF_AT",
        { infer: true },
      );
      const workflowLegacyCutoffAt =
        typeof workflowLegacyCutoffRaw === "string" &&
        workflowLegacyCutoffRaw !== ""
          ? new Date(workflowLegacyCutoffRaw)
          : undefined;
      const workflowLegacySeverity =
        workflowLegacyCutoffAt !== undefined &&
        Number.isFinite(workflowLegacyCutoffAt.getTime()) &&
        workflowLegacyCutoffAt.getTime() <= Date.now()
          ? ("error" as const)
          : ("warning" as const);
      // The workflow scans keyset-page to completion on the id alone —
      // resolve-by-absence is only honest when the scan covered EVERY
      // eligible row. A capped oldest-first scan was the review-flagged
      // truncation: stragglers beyond the cap would never journal, and
      // (for the registry-shrink scan) dead terminal rows could crowd
      // pending instances out of the page permanently, falsely resolving
      // open findings while the drift persists.
      const scanPageSize = this.config.get<number>(
        "CONSISTENCY_SCAN_PAGE",
        500,
      );
      let legacyInstanceCursor: string | undefined;
      for (;;) {
        const page = await this.workflowRepo.listLegacyWorkflowInstanceScanPage(
          tx,
          legacyInstanceCursor,
          scanPageSize,
        );
        if (page.length === 0) break;
        for (const instance of page) {
          add(
            "workflow.runtime.legacy-unpinned-instance",
            [instance.id],
            {
              workflowInstanceId: instance.id,
              subjectType: instance.subjectType,
              subjectId: instance.subjectId,
              status: instance.status,
            },
            workflowLegacySeverity,
          );
        }
        legacyInstanceCursor = page[page.length - 1]!.id;
        if (page.length < scanPageSize) break;
      }
      let legacyTaskCursor: string | undefined;
      for (;;) {
        const page = await this.workflowRepo.listLegacyWorkflowTaskScanPage(
          tx,
          legacyTaskCursor,
          scanPageSize,
        );
        if (page.length === 0) break;
        for (const task of page) {
          add(
            "workflow.runtime.legacy-unpinned-task",
            [task.id],
            {
              workflowTaskId: task.id,
              workflowInstanceId: task.workflowInstanceId,
              kind: task.kind,
              status: task.status,
            },
            workflowLegacySeverity,
          );
        }
        legacyTaskCursor = page[page.length - 1]!.id;
        if (page.length < scanPageSize) break;
      }
      const versionInspections = new Map<
        string,
        Awaited<ReturnType<WorkflowCoreService["inspectWorkflowVersion"]>>
      >();
      let pinnedInstanceCursor: string | undefined;
      for (;;) {
        const page =
          await this.workflowRepo.listPendingPinnedWorkflowInstancesScanPage(
            tx,
            pinnedInstanceCursor,
            scanPageSize,
          );
        if (page.length === 0) break;
        for (const instance of page) {
          if (instance.workflowVersionId === null) {
            continue;
          }
          let inspection = versionInspections.get(instance.workflowVersionId);
          if (inspection === undefined) {
            inspection = await this.workflowCore.inspectWorkflowVersion(
              tx,
              instance.workflowVersionId,
            );
            versionInspections.set(instance.workflowVersionId, inspection);
          }
          if (!inspection.valid) {
            add(
              "workflow.registry-shrink",
              [instance.id],
              {
                workflowInstanceId: instance.id,
                workflowVersionId: instance.workflowVersionId,
                workflowDefinitionId:
                  "definitionId" in inspection ? inspection.definitionId : null,
                type: "type" in inspection ? inspection.type : null,
                subjectType: instance.subjectType,
                subjectId: instance.subjectId,
                reason: inspection.reason,
              },
              "warning",
            );
          }
        }
        pinnedInstanceCursor = page[page.length - 1]!.id;
        if (page.length < scanPageSize) break;
      }

      // workflow-reporting §18 W5 — the SLA drift detector: a LIVE
      // approval task's minted reminder/timeout timestamps must remain
      // exactly derivable from its pinned approval node's config snapshot.
      // A graph edit under the instance cannot rewrite the pinned row, but
      // a studio/runtime defect that mutates it (or a bad migration/write)
      // surfaces here — journal-only, never repaired.
      // The eligible set is filtered in SQL (pending approval tasks on
      // pending instances) and keyset-paged to completion — resolve-by-absence
      // is only honest when the scan covered EVERY eligible row. Filtering
      // after an unfiltered oldest-first truncation was the P5-T4 review
      // defect: historical rows could crowd newer eligible approvals out of
      // the page permanently.
      // Keyset on the task id alone: the scan pages to completion either
      // way, and a (createdAt, id) tuple cursor round-trips createdAt
      // through the JS driver's millisecond precision — legacy rows
      // carrying database-minted microseconds would re-match the boundary
      // row forever at a full-page collision. The id is the only
      // precision-immune total order.
      let slaCursor: string | undefined;
      for (;;) {
        const page = await this.workflowRepo.listPendingApprovalSlaScanPage(
          tx,
          slaCursor,
          scanPageSize,
        );
        if (page.length === 0) break;
        for (const { task, instance, node } of page) {
          if (node.type !== "approval") {
            continue;
          }
          const config =
            typeof node.config === "object" && node.config !== null
              ? (node.config as Record<string, unknown>)
              : {};
          const sla =
            typeof config["sla"] === "object" && config["sla"] !== null
              ? (config["sla"] as Record<string, unknown>)
              : {};
          const afterHours =
            typeof sla["afterHours"] === "number" &&
            Number.isFinite(sla["afterHours"]) &&
            sla["afterHours"] > 0
              ? sla["afterHours"]
              : undefined;
          const expectedReminderAt =
            afterHours === undefined
              ? null
              : new Date(
                  task.createdAt.getTime() + afterHours * 3_600_000,
                ).getTime();
          const expectedTimeoutAt =
            afterHours === undefined
              ? null
              : new Date(
                  task.createdAt.getTime() + afterHours * 2 * 3_600_000,
                ).getTime();
          const actualReminderAt = task.reminderDueAt?.getTime() ?? null;
          const actualTimeoutAt = task.timeoutDueAt?.getTime() ?? null;
          if (
            expectedReminderAt !== actualReminderAt ||
            expectedTimeoutAt !== actualTimeoutAt
          ) {
            const facts =
              typeof instance.context === "object" && instance.context !== null
                ? (instance.context as Record<string, unknown>)["facts"]
                : undefined;
            const subjectEmployeeId =
              typeof facts === "object" && facts !== null
                ? (facts as Record<string, unknown>)["subjectEmployeeId"]
                : undefined;
            add(
              "workflow.task.sla-drift",
              [task.id],
              {
                workflowTaskId: task.id,
                workflowInstanceId: instance.id,
                workflowNodeId: node.id,
                nodeKey: node.key,
                afterHours: afterHours ?? null,
                expectedReminderDueAt:
                  expectedReminderAt === null
                    ? null
                    : new Date(expectedReminderAt).toISOString(),
                actualReminderDueAt: task.reminderDueAt?.toISOString() ?? null,
                expectedTimeoutDueAt:
                  expectedTimeoutAt === null
                    ? null
                    : new Date(expectedTimeoutAt).toISOString(),
                actualTimeoutDueAt: task.timeoutDueAt?.toISOString() ?? null,
              },
              "warning",
              typeof subjectEmployeeId === "string"
                ? subjectEmployeeId
                : undefined,
            );
          }
        }
        const lastRow = page[page.length - 1]!;
        slaCursor = lastRow.task.id;
        if (page.length < scanPageSize) break;
      }

      // workflow.escalation.unresolved is written once by the SLA sweep —
      // never scan-reproduced — so resolve-by-absence would close it on
      // sight while the approval is still pending and unrescued. Retention
      // IS the scan's reproduction: re-journal every open finding whose
      // task remains pending with no recorded secondary authority. A
      // decided/cancelled task stops reproducing and the finding closes;
      // the once-only escalation stamp itself is unchanged.
      let escalationFindingAfter: string | undefined;
      for (;;) {
        const escalationFindings = await this.repo.listFindingsPage(tx, {
          kind: "workflow.escalation.unresolved",
          status: "open",
          after: escalationFindingAfter,
          limit: 100,
        });
        if (escalationFindings.length === 0) break;
        for (const finding of escalationFindings) {
          const detail =
            typeof finding.detail === "object" && finding.detail !== null
              ? (finding.detail as Record<string, unknown>)
              : {};
          const taskId =
            typeof detail["workflowTaskId"] === "string"
              ? detail["workflowTaskId"]
              : undefined;
          if (taskId === undefined) continue;
          const task = await this.workflowRepo.findWorkflowTaskById(tx, taskId);
          if (
            task !== undefined &&
            task.status === "pending" &&
            task.escalatedToEmployeeId === null
          ) {
            add(
              "workflow.escalation.unresolved",
              [task.id],
              detail,
              "warning",
              finding.subjectEmployeeId ?? undefined,
            );
          }
        }
        escalationFindingAfter =
          escalationFindings[escalationFindings.length - 1]!.id;
        if (escalationFindings.length < 100) break;
      }

      // §11 — Employee↔active-Employment mirror drift (one finding per
      // employee listing the drifted columns).
      for (const {
        employee,
        employment,
      } of await this.repo.listEmployeeMirrorDrift(tx)) {
        const cols: Record<string, { employee: unknown; employment: unknown }> =
          {};
        const pairs = [
          [
            "employeeNumber",
            employee.employeeNumber,
            employment.employeeNumber,
          ],
          ["legalEntityId", employee.legalEntityId, employment.legalEntityId],
          ["departmentId", employee.departmentId, employment.departmentId],
          ["positionId", employee.positionId, employment.positionId],
          ["locationId", employee.locationId, employment.locationId],
          ["managerId", employee.managerId, employment.managerId],
        ] as const;
        for (const [name, ev, mv] of pairs) {
          if (ev !== mv) cols[name] = { employee: ev, employment: mv };
        }
        add(
          "employee.mirror-drift",
          [employee.id],
          {
            employeeId: employee.id,
            employmentId: employment.id,
            columns: cols,
          },
          "drift",
          employee.id,
        );
      }
      for (const {
        employee,
        employment,
      } of await this.repo.listSeparatedWithActiveEmployment(tx)) {
        add(
          "employee.status.separated-active",
          [employee.id],
          {
            employeeId: employee.id,
            employmentId: employment.id,
          },
          "drift",
          employee.id,
        );
      }

      // §11 — dangling org references (fingerprint carries the column —
      // a fixed ref column resolves, others keep reporting).
      for (const r of await this.repo.listDanglingOrgRefs(tx)) {
        add(
          `${r.subjectType}.dangling-org-ref`,
          [r.subjectId, r.refColumn],
          {
            subjectType: r.subjectType,
            subjectId: r.subjectId,
            refColumn: r.refColumn,
            refId: r.refId,
          },
          "drift",
          r.subjectType === "employee" ? r.subjectId : undefined,
        );
      }

      // §11 — primary-flag violations.
      for (const v of await this.repo.listPrimaryFlagViolations(tx)) {
        add(
          "employee.primary-flag",
          [v.subjectTable, v.employeeId],
          {
            subjectTable: v.subjectTable,
            employeeId: v.employeeId,
            primaryCount: v.primaryCount,
          },
          "drift",
          v.employeeId,
        );
      }

      // §11 — `hoursPerWeek ≈ Σ weeklyPattern` — WARNING-grade per
      // §4.3 ("consistency check warning, not a hard constraint").
      for (const s of await this.repo.listLiveWorkSchedules(tx)) {
        const pattern = s.weeklyPattern as Record<string, number>;
        const sum = Object.values(pattern).reduce(
          (a, b) => a + (typeof b === "number" ? b : 0),
          0,
        );
        if (Math.abs(Number(s.hoursPerWeek) - sum) > 0.005) {
          add(
            "org.work-schedule.hours-mismatch",
            [s.id],
            {
              workScheduleId: s.id,
              hoursPerWeek: s.hoursPerWeek,
              patternSum: sum,
            },
            "warning",
          );
        }
      }

      // workflow-reporting §18 WH1 — webhook rows are never repaired here.
      // A pending row at/past the ten-attempt terminal posture, or thirty
      // minutes beyond its due/lease timestamp, is stuck; a subscription whose
      // static target is not public HTTPS is undeliverable by definition.
      const webhookStuckBefore = new Date(Date.now() - 30 * 60_000);
      for (const delivery of await this.repo.listStuckPendingWebhookDeliveries(
        tx,
        webhookStuckBefore,
      )) {
        add(
          "webhook.delivery.stuck",
          [delivery.id],
          {
            webhookDeliveryId: delivery.id,
            webhookSubscriptionId: delivery.webhookSubscriptionId,
            outboxEventId: delivery.outboxEventId,
            attempts: delivery.attempts,
            nextAttemptAt: delivery.nextAttemptAt?.toISOString() ?? null,
            status: delivery.status,
          },
          "warning",
        );
      }
      for (const subscription of await this.repo.listWebhookSubscriptionsForConsistency(
        tx,
      )) {
        try {
          parsePublicWebhookUrl(subscription.url);
        } catch (error) {
          add(
            "webhook.subscription.invalid-url",
            [subscription.id],
            {
              webhookSubscriptionId: subscription.id,
              active: subscription.active,
              reason: error instanceof Error ? error.message : String(error),
            },
            "warning",
          );
        }
      }

      // config-engine §14 S1–S8 — the studio assertions ride this same
      // lane. The module owns evaluation only; the fingerprint/upsert/
      // resolve-by-absence policy stays here with every other assertion.
      await collectStudioConsistencyFindings(tx, this.repo, add);

      // The journal — upsert fresh findings, resolve everything the
      // run no longer reproduces. Same tx as the scans.
      for (const f of findings) {
        await this.repo.upsertFinding(tx, {
          kind: f.kind,
          severity: f.severity,
          fingerprint: f.fingerprint,
          detail: f.detail,
          subjectEmployeeId: f.subjectEmployeeId,
        });
      }
      await this.repo.resolveFindingsNotIn(
        tx,
        findings.map((f) => f.fingerprint),
      );

      return {
        drift: findings
          .filter((f) => f.severity === "drift")
          .map((f) => ({ kind: f.kind, detail: f.detail })),
        errors: findings
          .filter((f) => f.severity === "error")
          .map((f) => ({ kind: f.kind, detail: f.detail })),
        warnings: findings
          .filter((f) => f.severity === "warning")
          .map((f) => ({ kind: f.kind, detail: f.detail })),
      };
    });
  }

  // ── The admin read surface (S3) ───────────────────────────────────

  /** `GET /consistency/findings` — the keyset page over the journal;
   *  `cursor` is the last seen row id (id-ascending order). */
  async listFindings(q: ListFindingsQuery) {
    const limit = q.limit ?? 100;
    return this.repo.withTx(async (tx) => {
      const rows = await this.repo.listFindingsPage(tx, {
        status: q.status ?? "open",
        kind: q.kind,
        after: q.cursor,
        limit: limit + 1,
      });
      const items = rows.slice(0, limit).map((r) => ({
        id: r.id,
        kind: r.kind,
        severity: r.severity,
        detail: r.detail,
        firstSeenAt: r.firstSeenAt,
        lastSeenAt: r.lastSeenAt,
        resolvedAt: r.resolvedAt,
      }));
      return {
        items,
        ...(rows.length > limit
          ? { nextCursor: items[items.length - 1]!.id }
          : {}),
      };
    });
  }
}
