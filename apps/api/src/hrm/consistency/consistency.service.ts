import { Inject, Injectable } from "@nestjs/common";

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
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import type { ListFindingsQuery } from "./consistency.dto.js";

/**
 * P3-T6 — the `consistency.check` domain assertions (leave.md §6.4's
 * seven classes + employee-core §11's S3 set) and the findings
 * surface the S3 requirement adds. The handler stays in
 * `JobConsumersService` (the P2-T9 consumer) and delegates here; the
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
  severity: "drift" | "warning";
  fingerprint: string;
  detail: Record<string, unknown>;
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
 *  `equivalent`), hour-unit rows are their single start date. NULL
 *  when the schedule can't resolve. */
async function chargeableDatesFor(
  tx: BusinessTx,
  deps: {
    employees: EmployeeRepository;
    org: OrgRepository;
    leave: LeaveRepository;
  },
  request: LeaveRequestRow,
): Promise<{ date: string; equivalent: number }[] | null> {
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
    return [
      {
        date: request.startDate,
        equivalent: cap <= 0 ? 0 : Number(request.hours ?? "0") / cap,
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
  return charged.days;
}

@Injectable()
export class ConsistencyService {
  constructor(
    @Inject(ConsistencyRepository) private readonly repo: ConsistencyRepository,
    @Inject(LeaveRepository) private readonly leaveRepo: LeaveRepository,
    @Inject(EmployeeRepository) private readonly employees: EmployeeRepository,
    @Inject(OrgRepository) private readonly org: OrgRepository,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  // ── The scheduled scan (the job handler delegates here) ───────────

  /** Runs every §6.4 + §11 assertion in ONE tx, journals the findings
   *  (fingerprint-upsert + resolve-by-absence), and returns the
   *  digest — drift findings are what the job throws into
   *  `last_error`; warnings surface without throwing (§11's
   *  hoursPerWeek grade). */
  async runScan(): Promise<{
    drift: { kind: string; detail: Record<string, unknown> }[];
    warnings: { kind: string; detail: Record<string, unknown> }[];
  }> {
    return this.repo.withTx(async (tx) => {
      const findings: FindingSeed[] = [];
      const add = (
        kind: string,
        fingerprintParts: string[],
        detail: Record<string, unknown>,
        severity: "drift" | "warning" = "drift",
      ) => {
        findings.push({
          kind,
          severity,
          fingerprint: fp(kind, ...fingerprintParts),
          detail,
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
            add(`leave.balance.${col}`, [d.balanceId], {
              ...base,
              stored,
              expected,
            });
          }
        }
      }

      // §6.4 #2 — overdraw on a !allowNegativeBalance type.
      for (const b of await this.repo.listOverdrawnLeaveBalances(tx)) {
        add("leave.balance.overdraw", [b.id], {
          employeeId: b.employeeId,
          leaveTypeId: b.leaveTypeId,
          period: b.period,
          entitled: b.entitled,
          adjusted: b.adjusted,
          taken: b.taken,
          pending: b.pending,
        });
      }

      // §6.4 #3 — dangling references.
      for (const e of await this.repo.listEntitlementsWithDanglingPolicy(tx)) {
        add("leave.entitlement.dangling-policy", [e.id], {
          employeeId: e.employeeId,
          leaveTypeId: e.leaveTypeId,
          period: e.period,
          sourcePolicyId: e.sourcePolicyId,
        });
      }
      for (const r of await this.repo.listRequestsWithDanglingType(tx)) {
        add("leave.request.dangling-type", [r.id], {
          employeeId: r.employeeId,
          leaveTypeId: r.leaveTypeId,
        });
      }
      for (const r of await this.repo.listRequestsWithDanglingAttachment(tx)) {
        add("leave.request.dangling-attachment", [r.id], {
          employeeId: r.employeeId,
          attachmentFileObjectId: r.attachmentFileObjectId,
        });
      }

      // §6.4 #4 — the §8.4 mirror drift (one business date — see the
      // header's recorded approximation).
      for (const e of await this.repo.listOnLeaveWithoutCoverage(tx, today)) {
        add("leave.presence.onleave-uncovered", [e.id], {
          employeeId: e.id,
          status: e.status,
          date: today,
        });
      }
      for (const e of await this.repo.listActiveWithCoverage(tx, today)) {
        add("leave.presence.active-covered", [e.id], {
          employeeId: e.id,
          status: e.status,
          date: today,
        });
      }

      // §6.4 #5 — non-terminal request defects: unit mismatch,
      // off-quantum amount, zero chargeable days.
      for (const {
        request,
        typeUnit,
      } of await this.repo.listNonTerminalLeaveRequests(tx)) {
        if (request.unit !== typeUnit) {
          add("leave.request.unit-mismatch", [request.id], {
            employeeId: request.employeeId,
            unit: request.unit,
            typeUnit,
          });
        }
        if (
          request.amount !== null &&
          quantizeAmount(typeUnit, Number(request.amount)) === null
        ) {
          add("leave.request.off-quantum", [request.id], {
            employeeId: request.employeeId,
            amount: request.amount,
            typeUnit,
          });
        }
        const days = await chargeableDatesFor(tx, deps, request);
        if (days !== null && days.reduce((s, d) => s + d.equivalent, 0) <= 0) {
          add("leave.request.no-chargeable-days", [request.id], {
            employeeId: request.employeeId,
            startDate: request.startDate,
            endDate: request.endDate,
          });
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
            perDate.set(
              d.date,
              (perDate.get(d.date) ?? 0) + d.equivalent * cap,
            );
            witnesses.set(d.date, [
              ...(witnesses.get(d.date) ?? []),
              request.id,
            ]);
          }
        }
        for (const [date, sum] of perDate) {
          const cap = scheduledHoursForDate(schedule.weeklyPattern, date);
          if (cap > 0 && sum > cap) {
            add("leave.request.overlap", [employeeId, date], {
              employeeId,
              date,
              charged: sum,
              cap,
              requestIds: witnesses.get(date),
            });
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
        add("leave.request.binding-drift", [d.request.id], {
          employeeId: d.request.employeeId,
          workflowInstanceId: d.request.workflowInstanceId,
          boundInstanceId: d.instanceId,
          boundInstanceStatus: d.instanceStatus ?? null,
        });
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
        add("employee.mirror-drift", [employee.id], {
          employeeId: employee.id,
          employmentId: employment.id,
          columns: cols,
        });
      }
      for (const {
        employee,
        employment,
      } of await this.repo.listSeparatedWithActiveEmployment(tx)) {
        add("employee.status.separated-active", [employee.id], {
          employeeId: employee.id,
          employmentId: employment.id,
        });
      }

      // §11 — dangling org references (fingerprint carries the column —
      // a fixed ref column resolves, others keep reporting).
      for (const r of await this.repo.listDanglingOrgRefs(tx)) {
        add(`${r.subjectType}.dangling-org-ref`, [r.subjectId, r.refColumn], {
          subjectType: r.subjectType,
          subjectId: r.subjectId,
          refColumn: r.refColumn,
          refId: r.refId,
        });
      }

      // §11 — primary-flag violations.
      for (const v of await this.repo.listPrimaryFlagViolations(tx)) {
        add("employee.primary-flag", [v.subjectTable, v.employeeId], {
          subjectTable: v.subjectTable,
          employeeId: v.employeeId,
          primaryCount: v.primaryCount,
        });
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

      // The journal — upsert fresh findings, resolve everything the
      // run no longer reproduces. Same tx as the scans.
      for (const f of findings) {
        await this.repo.upsertFinding(tx, {
          kind: f.kind,
          severity: f.severity,
          fingerprint: f.fingerprint,
          detail: f.detail,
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
