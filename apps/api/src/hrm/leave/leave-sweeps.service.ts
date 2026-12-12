import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";

import {
  type AuditEntryInput,
  AuditWriter,
} from "../../shared/audit/audit-writer.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";
import {
  EmployeeRepository,
  SYSTEM_PRINCIPAL_ID,
  type EmploymentRow,
} from "../../shared/employee/employee.repository.js";
import {
  JobRunnerService,
  type JobRunContext,
} from "../../shared/jobs/job-runner.service.js";
import {
  addLeaveMonths,
  amountToQuanta,
  isLeaveEligibleAt,
  leavePeriodEnd,
  leavePeriodStart,
  LEAVE_ADJUSTMENT_REASON_CARRYOVER,
  LEAVE_ADJUSTMENT_REASON_CARRYOVER_EXPIRY,
  LeaveRepository,
  type LeaveBalanceKey,
  type LeaveBalanceRow,
  type LeavePolicyRow,
  type LeaveTypeRow,
  quantaToAmount,
  quantumCents,
} from "../../shared/leave/leave.repository.js";
import { OutboxService } from "../../shared/outbox/outbox.service.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { LeaveService } from "./leave.service.js";

/**
 * P3-T6 — the four `leave.*` daily consumers (leave.md §13), riding
 * the P2-T9 runner's `{type → handler}` contract:
 *
 *   leave.accrual           §4.2 delta-posting — recompute due-to-date
 *                           per (employee, type, period), post the
 *                           delta `LeaveEntitlement`. Idempotent by
 *                           construction (delta 0 ⇒ no row — the
 *                           formula carries no "did I run" state).
 *   leave.carryover         §4.4 rollover — for each stored period
 *                           preceding the employee's current leave
 *                           year: settle the §4.5 expiry residue (so
 *                           the job ordering can't lose it), then
 *                           carry `min(availableAtClose, cap)` into the
 *                           next period (pending EXCLUDED), then the
 *                           stale-pending cancels.
 *   leave.carryover-expiry  §4.5 — FIFO residue → `−expired`
 *                           `LeaveAdjustment`; the posted row is the
 *                           durable marker (re-runs converge).
 *   leave.presence          §8.4 — converge `active ↔ onLeave` from
 *                           approved day-unit coverage of today in the
 *                           employee's own timezone; `suspended`/
 *                           `separated` never move, hour-unit never
 *                           flips (the guarded edge seam only).
 *
 * Per-item tx granularity (§4.2/§13): each (employee, type, period)
 * unit commits inside its own `ctx.withTx` — a bad row lands
 * `last_error` + retries the still-due set; already-posted items are
 * idempotent no-ops on the rerun. Sweep audit entries carry
 * `actorType 'system_job'`; `leave_adjustments.actor_id` stays NULL on
 * expiry/carry rows under §6.1's domain-actor rule, while the uniform
 * write tail stamps SYSTEM_PRINCIPAL_ID.
 */

// ── Business-date arithmetic (integer epoch days — §4.1's "no floats"
//    posture applies to quanta; dates ride the same epoch-day math the
//    tenure gate uses) ───────────────────────────────────────────────

const DAY_MS = 86_400_000;

function epochDays(date: string): number {
  return Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY_MS);
}

function addDays(date: string, days: number): string {
  return new Date((epochDays(date) + days) * DAY_MS).toISOString().slice(0, 10);
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The calendar months FULLY contained in `[from, toExclusive)` —
 *  §3.2's "each month contained in the period" (a head/tail-partial
 *  month at a mid-month `leave.yearStart` boundary never ticks). */
function* monthsContainedIn(
  from: string,
  toExclusive: string,
): Generator<{ start: string; end: string }> {
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(5, 7));
  // Start at the first candidate month — the one containing `from`.
  for (;;) {
    const ms = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-01`;
    const me = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(lastDayOfMonth(y, m)).padStart(2, "0")}`;
    if (ms >= toExclusive) return;
    if (ms >= from && me < toExclusive) yield { start: ms, end: me };
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
}

/** The employment row whose half-open `[startDate, endDate)` covers
 *  `date` — the in-memory equivalent of `findEmploymentAt` over the
 *  employee's already-fetched interval set (per-point reads must not
 *  re-query). */
function employmentAt(
  employments: readonly EmploymentRow[],
  date: string,
): EmploymentRow | undefined {
  return employments.find(
    (e) => e.startDate <= date && (e.endDate === null || e.endDate > date),
  );
}

/** Every day of `[from, toExclusive)` covered by the employment union
 *  — the completed-month test's full-coverage check. */
function fullyCovered(
  employments: readonly EmploymentRow[],
  from: string,
  toExclusive: string,
): boolean {
  const sorted = [...employments].sort((a, b) =>
    a.startDate.localeCompare(b.startDate),
  );
  let cursor = from;
  for (const e of sorted) {
    const eEnd = e.endDate ?? "9999-12-31";
    if (eEnd <= cursor) continue;
    if (e.startDate > cursor) return false; // a gap day
    cursor = eEnd < toExclusive ? eEnd : toExclusive;
    if (cursor >= toExclusive) return true;
  }
  return cursor >= toExclusive;
}

/** The live (un-archived) policy window covering `date`, or none —
 *  `[effectiveFrom, effectiveTo)` half-open, the §3.1 chain. */
function policyLiveAt(
  policies: readonly LeavePolicyRow[],
  date: string,
): LeavePolicyRow | undefined {
  return policies.find(
    (p) =>
      p.deletedAt === null &&
      p.purgedAt === null &&
      p.effectiveFrom <= date &&
      (p.effectiveTo === null || p.effectiveTo > date),
  );
}

/** §4.3 `daily` — service days inside the period where the employee
 *  is ALSO eligible under the grant point's own policy. Per interval
 *  the entity/type gates are constant; the tenure gate is a one-sided
 *  cutoff (`startDate + minTenureDays`), so each interval contributes
 *  an analytic count — no per-day loop. */
function eligibleServiceDays(
  policy: LeavePolicyRow,
  employments: readonly EmploymentRow[],
  from: string,
  toExclusive: string,
): number {
  const grammar = (policy.eligibility ?? null) as {
    legalEntityIds?: string[];
    minTenureDays?: number;
    employmentTypes?: string[];
  } | null;
  let days = 0;
  for (const e of employments) {
    if (grammar !== null) {
      if (
        grammar.legalEntityIds !== undefined &&
        grammar.legalEntityIds.length > 0 &&
        !grammar.legalEntityIds.includes(e.legalEntityId)
      ) {
        continue;
      }
      if (
        grammar.employmentTypes !== undefined &&
        grammar.employmentTypes.length > 0
      ) {
        const held =
          e.employmentType === null
            ? null
            : e.employmentType.trim().toLowerCase();
        const allowed = grammar.employmentTypes.map((t) =>
          t.trim().toLowerCase(),
        );
        if (held === null || !allowed.includes(held)) continue;
      }
    }
    const tenureFrom =
      grammar?.minTenureDays !== undefined && grammar.minTenureDays > 0
        ? addDays(e.startDate, grammar.minTenureDays)
        : e.startDate;
    const s =
      tenureFrom > e.startDate
        ? tenureFrom > from
          ? tenureFrom
          : from
        : e.startDate > from
          ? e.startDate
          : from;
    const end = e.endDate ?? "9999-12-31";
    const t = end < toExclusive ? end : toExclusive;
    if (s < t) days += epochDays(t) - epochDays(s);
  }
  return days;
}

/** §4.3 `completed-months` — calendar months fully inside the period
 *  AND fully covered by the employment union (the spec's "completed
 *  calendar months of active employment in-period"; projected — an
 *  open-ended interval's future months count). */
function completedMonthsInPeriod(
  employments: readonly EmploymentRow[],
  from: string,
  toExclusive: string,
): number {
  let n = 0;
  for (const m of monthsContainedIn(from, toExclusive)) {
    if (fullyCovered(employments, m.start, addDays(m.end, 1))) n += 1;
  }
  return n;
}

/** One enumerated accrual point — the scheduled tick date + the policy
 *  window live AT it (the contribution's whole grammar). */
interface AccrualPoint {
  date: string;
  policy: LeavePolicyRow;
}

/** §3.2's tick calendar for one period: the candidate anchors whose
 *  LIVE window's own frequency claims them —
 *   • monthly — last day of each month contained in `[P, Pe)` whose
 *     WHOLE span was eligible service under the month-end's live
 *     window (§3.2's "completed calendar month of eligible service":
 *     a mid-month start ticks at the FIRST completed month, §4.3);
 *   • yearly — each employment's k-th (k≥1) anniversary inside its own
 *     interval ∩ the period (a dead employment's anniversary doesn't
 *     tick — the series belongs to its interval);
 *   • perPeriod — the FIRST day in the period where a `perPeriod`
 *     window is live AND the employee is eligible under it (§4.2's
 *     "becomes eligible mid-period accrues from that point"); once
 *     per period by construction.
 *  Only points `≤ today` accrue (§4.2 due-to-date). */
function enumerateAccrualPoints(args: {
  policies: readonly LeavePolicyRow[];
  employments: readonly EmploymentRow[];
  period: string;
  periodEnd: string;
  today: string;
}): AccrualPoint[] {
  const { policies, employments, period, periodEnd, today } = args;
  const points: AccrualPoint[] = [];
  for (const m of monthsContainedIn(period, periodEnd)) {
    if (m.end > today) continue;
    const w = policyLiveAt(policies, m.end);
    if (
      w?.accrualFrequency === "monthly" &&
      eligibleServiceDays(w, employments, m.start, addDays(m.end, 1)) ===
        epochDays(addDays(m.end, 1)) - epochDays(m.start)
    ) {
      points.push({ date: m.end, policy: w });
    }
  }
  for (const e of employments) {
    for (let k = 1; ; k += 1) {
      const d = addLeaveMonths(e.startDate, 12 * k);
      if (e.endDate !== null && d >= e.endDate) break;
      if (d >= periodEnd) break; // anniversaries ascend — past the period
      if (d > today) break;
      if (d < period) continue;
      const w = policyLiveAt(policies, d);
      if (w?.accrualFrequency === "yearly") {
        points.push({ date: d, policy: w });
      }
    }
  }
  for (let d = period; d < periodEnd && d <= today; d = addDays(d, 1)) {
    const w = policyLiveAt(policies, d);
    if (
      w !== undefined &&
      w.accrualFrequency === "perPeriod" &&
      isLeaveEligibleAt(w, employmentAt(employments, d), d)
    ) {
      points.push({ date: d, policy: w });
      break;
    }
  }
  return points.sort((a, b) => a.date.localeCompare(b.date));
}

/** §4.2's due-to-date in integer QUANTA — each point contributes
 *  `rate × eligibility × proration` as an exact rational
 *  (`num/den` quantum counts; proration is a rational factor and the
 *  RATE itself rides a cents-over-quantumCents rational — policy
 *  amounts are `numeric(10,2)`, not guaranteed on-quantum, so an
 *  off-quantum rate contributes exactly instead of crashing a
 *  `BigInt` coercion). The single round half-up happens ONCE at
 *  materialization (§4.1) — inside the caller, over the Σ. */
function pointContributionQuanta(args: {
  point: AccrualPoint;
  employments: readonly EmploymentRow[];
  type: LeaveTypeRow;
  period: string;
  periodEnd: string;
}): { num: bigint; den: bigint } {
  const { point, employments, type, period, periodEnd } = args;
  const rateCents = Math.round(Number(point.policy.accrualRate ?? "0") * 100);
  const rate = {
    num: BigInt(rateCents),
    den: BigInt(quantumCents(type.unit)),
  };
  if (
    rate.num <= 0n ||
    !isLeaveEligibleAt(
      point.policy,
      employmentAt(employments, point.date),
      point.date,
    )
  ) {
    return { num: 0n, den: 1n };
  }
  if (point.policy.accrualFrequency === "monthly") {
    // The cadence IS the proration (§4.3) — a tick pays the full rate.
    return rate;
  }
  const rule = point.policy.prorationRule ?? "none";
  if (rule === "daily") {
    const num = BigInt(
      eligibleServiceDays(point.policy, employments, period, periodEnd),
    );
    const den = BigInt(epochDays(periodEnd) - epochDays(period));
    return { num: rate.num * num, den: rate.den * den };
  }
  if (rule === "completed-months") {
    const num = BigInt(completedMonthsInPeriod(employments, period, periodEnd));
    return { num: rate.num * num, den: rate.den * 12n };
  }
  return rate; // 'none' — the full point grant
}

/** Σ of the period's point contributions — exact rational over a
 *  running BigInt fraction (dens are tiny: 1 | periodDays | 12). */
function dueQuantaRational(
  points: readonly AccrualPoint[],
  employments: readonly EmploymentRow[],
  type: LeaveTypeRow,
  period: string,
  periodEnd: string,
): { num: bigint; den: bigint } {
  let num = 0n;
  let den = 1n;
  for (const point of points) {
    const c = pointContributionQuanta({
      point,
      employments,
      type,
      period,
      periodEnd,
    });
    if (c.num === 0n) continue;
    num = num * c.den + c.num * den;
    den = den * c.den;
  }
  return { num, den };
}

/** Round-half-up of a positive rational — §4.1's once-at-posting
 *  rounding, integer math only. */
function roundHalfUp(num: bigint, den: bigint): bigint {
  if (num <= 0n) return 0n;
  return (2n * num + den) / (2n * den);
}

/** The sweep's audit actor — `actorType 'system_job'` + no actorId
 *  (§6.1/§12's posture; the per-item tx may also carry the
 *  write-path's own rows — cancelLeg audits itself). */
function sweepAuditEntry(
  action: string,
  entityType: string,
  entityId: string,
  newValues: Record<string, unknown>,
): AuditEntryInput {
  return { action, actorType: "system_job", entityType, entityId, newValues };
}

@Injectable()
export class LeaveSweepsService implements OnModuleInit {
  private readonly log = new Logger(LeaveSweepsService.name);

  constructor(
    @Inject(JobRunnerService) private readonly runner: JobRunnerService,
    @Inject(LeaveRepository) private readonly repo: LeaveRepository,
    @Inject(EmployeeRepository)
    private readonly employees: EmployeeRepository,
    @Inject(LeaveService) private readonly leave: LeaveService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  onModuleInit(): void {
    this.runner.registerHandler("leave.accrual", (ctx) =>
      this.sweepAccrual(ctx),
    );
    this.runner.registerHandler("leave.carryover", (ctx) =>
      this.sweepCarryover(ctx),
    );
    this.runner.registerHandler("leave.carryover-expiry", (ctx) =>
      this.sweepCarryoverExpiry(ctx),
    );
    this.runner.registerHandler("leave.presence", (ctx) =>
      this.sweepPresence(ctx),
    );
  }

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  /** Per-item failure aggregation — the §13 contract (a bad row lands
   *  `last_error` + retries the still-due set; converged items are
   *  idempotent no-ops on the rerun). */
  private static throwIfFailures(jobType: string, failures: string[]): void {
    if (failures.length > 0) {
      throw new Error(
        `${jobType}: ${failures.length} item(s) failed ` +
          `(${failures.join("; ").slice(0, 2000)})`,
      );
    }
  }

  // ── leave.accrual — §4.2 delta-posting ────────────────────────────

  /** The due-vs-posted delta for one period — the WRITE tx recomputes
   *  BOTH legs inside the balance lock (a concurrent entitlement post
   *  between enumeration and the item tx re-deltas correctly). */
  private async accrualItem(
    tx: BusinessTx,
    args: {
      employeeId: string;
      type: LeaveTypeRow;
      period: string;
      yearStart: string;
      today: string;
      employments: readonly EmploymentRow[];
      policies: readonly LeavePolicyRow[];
    },
  ): Promise<boolean> {
    const { employeeId, type, period, yearStart, today } = args;
    const tenantId = this.tenantId();
    const periodEnd = leavePeriodEnd(yearStart, period);
    const points = enumerateAccrualPoints({
      policies: args.policies,
      employments: args.employments,
      period,
      periodEnd,
      today,
    });
    if (points.length === 0) return false;
    const due = dueQuantaRational(
      points,
      args.employments,
      type,
      period,
      periodEnd,
    );
    const dueQuanta = roundHalfUp(due.num, due.den);
    const key: LeaveBalanceKey = {
      employeeId,
      leaveTypeId: type.id,
      period,
    };
    // The §6.3 serialization point — insert-or-read + FOR UPDATE; the
    // delta reads AFTER the lock so a racing post can't double-land.
    await this.repo.ensureLeaveBalance(tx, key, SYSTEM_PRINCIPAL_ID);
    const postedQuanta = amountToQuanta(
      type.unit,
      await this.repo.sumLeaveAccruedEntitlements(tx, key),
    );
    const delta = dueQuanta - BigInt(postedQuanta);
    if (delta <= 0n) return false;
    // sourcePolicyId — "the policy live at the last accrual point"
    // (§4.2): the LAST enumerated point owns provenance, whether or
    // not its own factor was zero.
    const row = await this.repo.insertLeaveEntitlement(tx, {
      ...key,
      amount: quantaToAmount(type.unit, Number(delta)),
      sourcePolicyId: points[points.length - 1]!.policy.id,
      createdBy: SYSTEM_PRINCIPAL_ID,
    });
    await this.repo.recomputeLeaveBalance(
      tx,
      key,
      yearStart,
      SYSTEM_PRINCIPAL_ID,
    );
    await this.outbox.append(tx, tenantId, {
      type: "leave.entitlement.posted",
      payload: {
        tenant_id: tenantId,
        entitlementId: row.id,
        employeeId: row.employeeId,
        leaveTypeId: row.leaveTypeId,
        period: row.period,
        amount: row.amount,
        carriedOver: row.carriedOver,
        sourcePolicyId: row.sourcePolicyId,
      },
    });
    await this.audit.append(
      tx,
      tenantId,
      sweepAuditEntry("leave.entitlement.posted", "leaveEntitlement", row.id, {
        employeeId,
        leaveTypeId: type.id,
        period,
        amount: row.amount,
        sourcePolicyId: row.sourcePolicyId,
        due: `${quantaToAmount(type.unit, Number(dueQuanta))}`,
        postedBefore: quantaToAmount(type.unit, postedQuanta),
        points: points.map((p) => p.date),
        sweep: "leave.accrual",
      }),
    );
    return true;
  }

  private async sweepAccrual(ctx: JobRunContext): Promise<void> {
    const types = await ctx.withTx((tx) =>
      this.repo.listAccruingLeaveTypes(tx),
    );
    if (types.length === 0) return;
    const employees = await this.listAllLiveEmployees(ctx);
    const failures: string[] = [];
    let posted = 0;
    for (const type of types) {
      // Type-invariant across employees — ONE read per type for the
      // EVALUATE pass (the write tx re-reads under the balance lock;
      // a mid-sweep policy POST still can't double-land a delta).
      const policies = (
        await ctx.withTx((tx) => this.repo.listLeavePoliciesByType(tx, type.id))
      ).filter(
        (p) =>
          p.deletedAt === null &&
          p.purgedAt === null &&
          p.accrualFrequency !== "none",
      );
      if (policies.length === 0) continue;
      for (const employee of employees) {
        try {
          // Per-(employee,type) evaluate tx: computes the period work
          // list; per-period WRITE txs stay at §4.2's granularity.
          const duePeriods = await ctx.withTx(async (tx) => {
            const employments = await this.employees.listEmploymentsByEmployee(
              tx,
              employee.id,
            );
            if (employments.length === 0) {
              return [] as string[];
            }
            const today = await this.leave.businessTodayFor(tx, employee.id);
            const yearStart = await this.leave.leaveYearStart(tx);
            // Earliest period holding a possible point — the period
            // containing min(first employment start, first accruing
            // window's effectiveFrom); yearly ticks can't precede an
            // anniversary but the period enumeration is the
            // conservative superset either way.
            const earliest = [
              employments[0]!.startDate,
              policies
                .map((p) => p.effectiveFrom)
                .sort((a, b) => a.localeCompare(b))[0]!,
            ].sort((a, b) => a.localeCompare(b))[0]!;
            const current = leavePeriodStart(yearStart, today);
            const out: string[] = [];
            for (
              let p = leavePeriodStart(yearStart, earliest);
              p <= current;
              p = leavePeriodEnd(yearStart, p)
            ) {
              const periodEnd = leavePeriodEnd(yearStart, p);
              const points = enumerateAccrualPoints({
                policies,
                employments,
                period: p,
                periodEnd,
                today,
              });
              if (points.length === 0) continue;
              const due = dueQuantaRational(
                points,
                employments,
                type,
                p,
                periodEnd,
              );
              const dueQuanta = roundHalfUp(due.num, due.den);
              const postedQuanta = amountToQuanta(
                type.unit,
                await this.repo.sumLeaveAccruedEntitlements(tx, {
                  employeeId: employee.id,
                  leaveTypeId: type.id,
                  period: p,
                }),
              );
              if (dueQuanta - BigInt(postedQuanta) > 0n) out.push(p);
            }
            return out;
          });
          for (const period of duePeriods) {
            const didPost = await ctx.withTx(async (tx) => {
              const employeeRow =
                await this.employees.findEmployeeByIdForNoKeyUpdate(
                  tx,
                  employee.id,
                );
              if (
                employeeRow === undefined ||
                employeeRow.deletedAt !== null ||
                employeeRow.purgedAt !== null
              ) {
                return false; // left the live set between enumeration and the item tx
              }
              const [employments, policiesRaw, today, yearStart] =
                await Promise.all([
                  this.employees.listEmploymentsByEmployee(tx, employee.id),
                  this.repo.listLeavePoliciesByType(tx, type.id),
                  this.leave.businessTodayFor(tx, employee.id),
                  this.leave.leaveYearStart(tx),
                ]);
              return this.accrualItem(tx, {
                employeeId: employee.id,
                type,
                period,
                yearStart,
                today,
                employments,
                policies: policiesRaw,
              });
            });
            if (didPost) posted += 1;
          }
        } catch (error) {
          failures.push(
            `${type.id.slice(0, 8)}/${employee.id.slice(0, 8)}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
        await ctx.heartbeat().catch(() => {});
      }
    }
    if (posted > 0) {
      this.log.log(`leave.accrual: ${posted} period item(s) delta-posted`);
    }
    LeaveSweepsService.throwIfFailures("leave.accrual", failures);
  }

  // ── leave.carryover — §4.4 rollover ───────────────────────────────

  /** §4.5 inside the rollover tx — the closing period's residue must
   *  settle BEFORE `availableAtClose` is computed, or the untaken
   *  residue would carry into the new period (job-order independence:
   *  rollover-first leaves the same residue the expiry sweep would
   *  have posted). `livePolicy` is the policy live at evaluation —
   *  the same read §4.6's `expiryUnposted` gate uses. */
  private async settleExpiryOnClosing(
    tx: BusinessTx,
    args: {
      key: LeaveBalanceKey;
      type: LeaveTypeRow;
      livePolicy: LeavePolicyRow | undefined;
      today: string;
      yearStart: string;
    },
  ): Promise<void> {
    const { key, type, livePolicy, today, yearStart } = args;
    const months = livePolicy?.carryoverExpiryMonths;
    if (months === null || months === undefined) return;
    if (today < addLeaveMonths(key.period, months)) return;
    const balance = await this.repo.ensureLeaveBalance(
      tx,
      key,
      SYSTEM_PRINCIPAL_ID,
    );
    const carriedQ = BigInt(
      amountToQuanta(type.unit, await this.repo.sumLeaveCarriedOver(tx, key)),
    );
    if (carriedQ <= 0n) return;
    const takenQ = BigInt(amountToQuanta(type.unit, balance.taken));
    const residueQ = carriedQ - (takenQ < carriedQ ? takenQ : carriedQ);
    if (residueQ <= 0n) return;
    // §4.5's `alreadyAdjusted` — the posted marker's POSITIVE
    // magnitude (the Σ is over signed negative amounts).
    const alreadyQ = -BigInt(
      amountToQuanta(
        type.unit,
        await this.repo.sumCarryoverExpiryAdjustments(tx, key),
      ),
    );
    const postQ = residueQ - alreadyQ;
    if (postQ <= 0n) return;
    const tenantId = this.tenantId();
    const row = await this.repo.insertLeaveAdjustment(tx, {
      ...key,
      amount: quantaToAmount(type.unit, -Number(postQ)),
      reason: LEAVE_ADJUSTMENT_REASON_CARRYOVER_EXPIRY,
      actorId: null,
      createdBy: SYSTEM_PRINCIPAL_ID,
    });
    await this.repo.recomputeLeaveBalance(
      tx,
      key,
      yearStart,
      SYSTEM_PRINCIPAL_ID,
    );
    await this.outbox.append(tx, tenantId, {
      type: "leave.adjusted",
      payload: {
        tenant_id: tenantId,
        adjustmentId: row.id,
        employeeId: row.employeeId,
        leaveTypeId: row.leaveTypeId,
        period: row.period,
        amount: row.amount,
        reason: row.reason,
        actorId: row.actorId,
      },
    });
    await this.audit.append(
      tx,
      tenantId,
      sweepAuditEntry("leave.adjustment.created", "leaveAdjustment", row.id, {
        employeeId: key.employeeId,
        leaveTypeId: key.leaveTypeId,
        period: key.period,
        amount: row.amount,
        reason: row.reason,
        balanceDelta: {
          adjusted: row.amount.startsWith("-") ? row.amount : `+${row.amount}`,
        },
        sweep: "leave.carryover",
      }),
    );
  }

  /** One pair's whole closing chain in ONE tx (§4.4's "inside the
   *  sweep's per-employee tx" — the period walk is the pair's unit):
   *  for each stored period `< currentPeriod` ascending — settle
   *  expiry, open the successor lazily, carry
   *  `min(availableAtClose, cap)` marked `carriedOver`; then the
   *  stale-pending cancels (`reason 'period-rollover'`). */
  private async carryoverPair(
    tx: BusinessTx,
    args: {
      employeeId: string;
      type: LeaveTypeRow;
      balancesByPeriod: ReadonlyMap<string, LeaveBalanceRow>;
    },
  ): Promise<void> {
    const { employeeId, type, balancesByPeriod } = args;
    const tenantId = this.tenantId();
    const today = await this.leave.businessTodayFor(tx, employeeId);
    const yearStart = await this.leave.leaveYearStart(tx);
    const currentPeriod = leavePeriodStart(yearStart, today);
    const closing = [...balancesByPeriod.keys()]
      .filter((p) => p < currentPeriod)
      .sort((a, b) => a.localeCompare(b));
    const livePolicy = await this.repo.findLeavePolicyLiveAt(
      tx,
      type.id,
      today,
    );
    for (const period of closing) {
      const key: LeaveBalanceKey = {
        employeeId,
        leaveTypeId: type.id,
        period,
      };
      await this.settleExpiryOnClosing(tx, {
        key,
        type,
        livePolicy,
        today,
        yearStart,
      });
      // Locked column read — settleExpiry already holds the row
      // (ensureLeaveBalance's FOR UPDATE); re-read for the values.
      const balance = await this.repo.ensureLeaveBalance(
        tx,
        key,
        SYSTEM_PRINCIPAL_ID,
      );
      const availableAtCloseQ =
        BigInt(amountToQuanta(type.unit, balance.entitled)) +
        BigInt(amountToQuanta(type.unit, balance.adjusted)) -
        BigInt(amountToQuanta(type.unit, balance.taken));
      const successor = leavePeriodEnd(yearStart, period);
      // §4.4 — cap + provenance read the policy live at the ROLLOVER
      // (the new period's opening boundary), NULL cap ⇒ carry 0.
      const rolloverPolicy = await this.repo.findLeavePolicyLiveAt(
        tx,
        type.id,
        successor,
      );
      // Cap floors to whole quanta — policy amounts are numeric(10,2),
      // not guaranteed on-quantum; a fractional cap can never carry
      // MORE than itself (BigInt division truncates = floor here).
      const capQ =
        rolloverPolicy?.carryoverCap === null ||
        rolloverPolicy?.carryoverCap === undefined
          ? 0n
          : BigInt(Math.round(Number(rolloverPolicy.carryoverCap) * 100)) /
            BigInt(quantumCents(type.unit));
      const carryQ =
        availableAtCloseQ > 0n
          ? availableAtCloseQ < capQ
            ? availableAtCloseQ
            : capQ
          : 0n;
      // §2.1's inactive-type gate — a deactivated/archived type takes
      // NO new references (the carry IS a new entitlement); the
      // closing period's own expiry/cancel maintenance still runs.
      const typeAccepting =
        type.active === true &&
        type.deletedAt === null &&
        type.purgedAt === null;
      if (carryQ > 0n && typeAccepting) {
        const successorKey: LeaveBalanceKey = {
          employeeId,
          leaveTypeId: type.id,
          period: successor,
        };
        await this.repo.ensureLeaveBalance(
          tx,
          successorKey,
          SYSTEM_PRINCIPAL_ID,
        );
        // Delta-posting on the Σ carriedOver marker — a rerun (or a
        // manual carry post) converges instead of doubling. The
        // target restores the PRE-carry residue: the debit legs below
        // already moved `debitedQ` out of `adjusted`, so
        // `availableAtClose + debitedQ` is what §4.4's
        // `min(availableAtClose, cap)` would have seen pre-debit — a
        // later cap raise keeps carrying toward the true target
        // instead of stalling on the decayed remainder.
        const postedCarryQ = BigInt(
          amountToQuanta(
            type.unit,
            await this.repo.sumLeaveCarriedOver(tx, successorKey),
          ),
        );
        const debitedQ = -BigInt(
          amountToQuanta(
            type.unit,
            await this.repo.sumCarryoverDebits(tx, key),
          ),
        );
        const targetQ =
          availableAtCloseQ + debitedQ > 0n
            ? availableAtCloseQ + debitedQ < capQ
              ? availableAtCloseQ + debitedQ
              : capQ
            : 0n;
        const postQ = targetQ - postedCarryQ;
        if (postQ > 0n) {
          const amount = quantaToAmount(type.unit, Number(postQ));
          const row = await this.repo.insertLeaveEntitlement(tx, {
            ...successorKey,
            amount,
            carriedOver: amount,
            sourcePolicyId: rolloverPolicy?.id ?? null,
            createdBy: SYSTEM_PRINCIPAL_ID,
          });
          await this.repo.recomputeLeaveBalance(
            tx,
            successorKey,
            yearStart,
            SYSTEM_PRINCIPAL_ID,
          );
          await this.outbox.append(tx, tenantId, {
            type: "leave.entitlement.posted",
            payload: {
              tenant_id: tenantId,
              entitlementId: row.id,
              employeeId: row.employeeId,
              leaveTypeId: row.leaveTypeId,
              period: row.period,
              amount: row.amount,
              carriedOver: row.carriedOver,
              sourcePolicyId: row.sourcePolicyId,
            },
          });
          await this.audit.append(
            tx,
            tenantId,
            sweepAuditEntry(
              "leave.entitlement.posted",
              "leaveEntitlement",
              row.id,
              {
                employeeId,
                leaveTypeId: type.id,
                period: successor,
                amount: row.amount,
                carriedOver: row.carriedOver,
                sourcePolicyId: row.sourcePolicyId,
                closingPeriod: period,
                availableAtClose: quantaToAmount(
                  type.unit,
                  Number(availableAtCloseQ),
                ),
                carryoverCap: rolloverPolicy?.carryoverCap ?? null,
                sweep: "leave.carryover",
              },
            ),
          );
          // The carry's other leg — debit the CLOSING period by the
          // amount that left, or the moved days stay spendable there
          // (a backdated request charged to the closing period derives
          // ITS balance and would double-spend the carry; §4.4's
          // "the balance does not move periods" keeps the residue —
          // only the carried amount leaves).
          const debit = await this.repo.insertLeaveAdjustment(tx, {
            ...key,
            amount: quantaToAmount(type.unit, -Number(postQ)),
            reason: LEAVE_ADJUSTMENT_REASON_CARRYOVER,
            actorId: null,
            createdBy: SYSTEM_PRINCIPAL_ID,
          });
          await this.repo.recomputeLeaveBalance(
            tx,
            key,
            yearStart,
            SYSTEM_PRINCIPAL_ID,
          );
          await this.outbox.append(tx, tenantId, {
            type: "leave.adjusted",
            payload: {
              tenant_id: tenantId,
              adjustmentId: debit.id,
              employeeId: debit.employeeId,
              leaveTypeId: debit.leaveTypeId,
              period: debit.period,
              amount: debit.amount,
              reason: debit.reason,
              actorId: debit.actorId,
            },
          });
          await this.audit.append(
            tx,
            tenantId,
            sweepAuditEntry(
              "leave.adjustment.created",
              "leaveAdjustment",
              debit.id,
              {
                employeeId,
                leaveTypeId: type.id,
                period,
                amount: debit.amount,
                reason: debit.reason,
                balanceDelta: {
                  adjusted: debit.amount.startsWith("-")
                    ? debit.amount
                    : `+${debit.amount}`,
                },
                successorPeriod: successor,
                sweep: "leave.carryover",
              },
            ),
          );
        }
      }
    }
    // §4.4's stale-pending rule — drafts ride along (they hold no
    // claim); cancelLeg's balance/instance/audit/outbox legs run
    // inside this same per-pair tx.
    await this.leave.cancelStaleSubmittedRequests(tx, {
      employeeId,
      leaveTypeId: type.id,
      beforePeriod: currentPeriod,
    });
  }

  private async sweepCarryover(ctx: JobRunContext): Promise<void> {
    // Candidates: every pair holding a live balance row ∪ pairs with a
    // submitted request pre-dating UTC-today (conservative — the item
    // tx re-derives under the employee's own business date).
    const [balances, stalePairs, types] = await ctx.withTx(async (tx) => [
      await this.repo.listLeaveBalancesSweep(tx),
      await this.repo.listStaleRequestPairs(tx, todayIsoUtc()),
      await this.repo.listLeaveTypes(tx),
    ]);
    const typeById = new Map(types.map((t) => [t.id, t]));
    const pairs = new Map<
      string,
      {
        employeeId: string;
        type: LeaveTypeRow;
        balancesByPeriod: Map<string, LeaveBalanceRow>;
      }
    >();
    for (const b of balances) {
      const type = typeById.get(b.leaveTypeId);
      if (type === undefined) continue;
      const key = `${b.employeeId}|${b.leaveTypeId}`;
      const pair =
        pairs.get(key) ??
        ({
          employeeId: b.employeeId,
          type,
          balancesByPeriod: new Map(),
        } satisfies {
          employeeId: string;
          type: LeaveTypeRow;
          balancesByPeriod: Map<string, LeaveBalanceRow>;
        });
      pair.balancesByPeriod.set(b.period, b);
      pairs.set(key, pair);
    }
    for (const sp of stalePairs) {
      const type = typeById.get(sp.leaveTypeId);
      if (type === undefined) continue;
      const key = `${sp.employeeId}|${sp.leaveTypeId}`;
      if (!pairs.has(key)) {
        pairs.set(key, {
          employeeId: sp.employeeId,
          type,
          balancesByPeriod: new Map(),
        });
      }
    }
    const failures: string[] = [];
    for (const [key, pair] of pairs) {
      try {
        await ctx.withTx(async (tx) => {
          const employee = await this.employees.findEmployeeByIdForNoKeyUpdate(
            tx,
            pair.employeeId,
          );
          if (
            employee === undefined ||
            employee.deletedAt !== null ||
            employee.purgedAt !== null
          ) {
            return;
          }
          // Re-read the type inside the item tx — the enumeration
          // snapshot's `active` flag is stale by posting time; a
          // deactivation between enumeration and write must close
          // §2.1's no-new-references gate.
          const type = await this.repo.findLeaveTypeById(tx, pair.type.id);
          if (type === undefined) return;
          await this.carryoverPair(tx, { ...pair, type });
        });
      } catch (error) {
        failures.push(
          `${key}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      await ctx.heartbeat().catch(() => {});
    }
    LeaveSweepsService.throwIfFailures("leave.carryover", failures);
  }

  // ── leave.carryover-expiry — §4.5 FIFO residue ────────────────────

  private async sweepCarryoverExpiry(ctx: JobRunContext): Promise<void> {
    const rows = await ctx.withTx((tx) =>
      this.repo.listLeaveBalancesWithCarry(tx),
    );
    if (rows.length === 0) return;
    const failures: string[] = [];
    for (const row of rows) {
      try {
        await ctx.withTx(async (tx) => {
          const type = await this.repo.findLeaveTypeById(tx, row.leaveTypeId);
          if (
            type === undefined ||
            type.deletedAt !== null ||
            type.purgedAt !== null
          ) {
            return;
          }
          const employee = await this.employees.findEmployeeByIdForNoKeyUpdate(
            tx,
            row.employeeId,
          );
          if (employee === undefined) return;
          const today = await this.leave.businessTodayFor(tx, row.employeeId);
          const yearStart = await this.leave.leaveYearStart(tx);
          const livePolicy = await this.repo.findLeavePolicyLiveAt(
            tx,
            type.id,
            today,
          );
          await this.settleExpiryOnClosing(tx, {
            key: {
              employeeId: row.employeeId,
              leaveTypeId: row.leaveTypeId,
              period: row.period,
            },
            type,
            livePolicy,
            today,
            yearStart,
          });
        });
      } catch (error) {
        failures.push(
          `${row.employeeId.slice(0, 8)}/${row.leaveTypeId.slice(0, 8)}/${row.period}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      await ctx.heartbeat().catch(() => {});
    }
    LeaveSweepsService.throwIfFailures("leave.carryover-expiry", failures);
  }

  // ── leave.presence — §8.4 convergence ─────────────────────────────

  private async sweepPresence(ctx: JobRunContext): Promise<void> {
    const tenantId = this.tenantId();
    const [active, onLeave] = await Promise.all([
      this.listAllLiveEmployees(ctx, "active"),
      this.listAllLiveEmployees(ctx, "onLeave"),
    ]);
    const failures: string[] = [];
    let flips = 0;
    for (const employee of [...active, ...onLeave]) {
      try {
        const flipped = await ctx.withTx(async (tx) => {
          const locked = await this.employees.findEmployeeByIdForNoKeyUpdate(
            tx,
            employee.id,
          );
          if (
            locked === undefined ||
            locked.deletedAt !== null ||
            locked.purgedAt !== null ||
            (locked.status !== "active" && locked.status !== "onLeave")
          ) {
            return false;
          }
          const today = await this.leave.businessTodayFor(tx, employee.id);
          const covering = await this.repo.listApprovedDayRequestsCovering(
            tx,
            employee.id,
            today,
          );
          if (locked.status === "active" && covering.length > 0) {
            const flippedRow = await this.employees.updateEmployeeOnLeaveEdge(
              tx,
              employee.id,
              "onLeave",
              SYSTEM_PRINCIPAL_ID,
            );
            if (flippedRow === undefined) return false;
            await this.outbox.append(tx, tenantId, {
              type: "leave.onleave.started",
              payload: {
                tenant_id: tenantId,
                employeeId: employee.id,
                requestId: covering[0]!.id,
                date: today,
              },
            });
            await this.audit.append(
              tx,
              tenantId,
              sweepAuditEntry(
                "leave.onleave.started",
                "employee",
                employee.id,
                {
                  status: "onLeave",
                  requestId: covering[0]!.id,
                  date: today,
                  sweep: "leave.presence",
                },
              ),
            );
            return true;
          }
          if (locked.status === "onLeave" && covering.length === 0) {
            const flippedRow = await this.employees.updateEmployeeOnLeaveEdge(
              tx,
              employee.id,
              "active",
              SYSTEM_PRINCIPAL_ID,
            );
            if (flippedRow === undefined) return false;
            await this.outbox.append(tx, tenantId, {
              type: "leave.onleave.ended",
              payload: {
                tenant_id: tenantId,
                employeeId: employee.id,
                requestId: null,
                date: today,
              },
            });
            await this.audit.append(
              tx,
              tenantId,
              sweepAuditEntry("leave.onleave.ended", "employee", employee.id, {
                status: "active",
                date: today,
                sweep: "leave.presence",
              }),
            );
            return true;
          }
          return false;
        });
        if (flipped) flips += 1;
      } catch (error) {
        failures.push(
          `${employee.id.slice(0, 8)}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      await ctx.heartbeat().catch(() => {});
    }
    if (flips > 0) {
      this.log.log(`leave.presence: ${flips} edge(s) converged`);
    }
    LeaveSweepsService.throwIfFailures("leave.presence", failures);
  }

  /** Paged enumeration of the tenant's live employees — the
   *  accrual sweep's work set (any status: a separated employee's
   *  residual due still posts — the eligibility grammar at each point
   *  is the gate, not the current status). `status` narrows to one
   *  domain state — the presence sweep's `active`/`onLeave` sets
   *  page through the same helper rather than trusting a row cap. */
  private async listAllLiveEmployees(
    ctx: JobRunContext,
    status?: "active" | "onLeave" | "suspended" | "separated",
  ) {
    const out: { id: string }[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await ctx.withTx((tx) =>
        this.employees.listEmployees(tx, {
          view: "list",
          limit: 500,
          ...(status === undefined ? {} : { status }),
          ...(cursor === undefined ? {} : { cursor }),
        }),
      );
      out.push(...page);
      if (page.length < 500) return out;
      cursor = page[page.length - 1]!.id;
    }
  }
}

/** The enumeration-date seed — a plain UTC today; the item txs
 *  re-derive the employee's own business date before judging
 *  staleness (a conservative superset is the enumeration's job). */
function todayIsoUtc(): string {
  return new Date().toISOString().slice(0, 10);
}
