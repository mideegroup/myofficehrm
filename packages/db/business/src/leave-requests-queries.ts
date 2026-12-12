import {
  and,
  asc,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  sql,
} from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import type { LeaveRequestRow } from "./leave-ledger.js";
import { holidays, leaveRequests } from "./schema.js";

/**
 * P3-T5 — the `leave_requests` read/write seams + §5.2's pure
 * day-counting helpers (leave.md §5, §8, §11 — the write-path card).
 *
 * The request row is the ledger's `pending`/`taken` Σ-source
 * (leave-ledger.ts's recompute): every query here is vocabulary-free
 * SQL over the table + the `holidays` read the chargeable-day
 * computation subtracts. The pure math (chargeable set, day
 * equivalents) is exported so `hrm/leave` composes it through the
 * repository — ONE home for request machinery, the T3 posture.
 */

export type LeaveRequestStatus =
  "draft" | "submitted" | "approved" | "rejected" | "cancelled";

/** §8.1's open set — the separation consumer's cancel spine runs on
 *  exactly these three. */
export const LEAVE_REQUEST_OPEN_STATUSES: readonly LeaveRequestStatus[] = [
  "draft",
  "submitted",
  "approved",
];

/** §5.3's overlap candidate set — the requests that HOLD a charge
 *  claim. Drafts are working state, not a claim ("drafts may overlap
 *  freely"): they are neither checked at create nor counted against
 *  another request's submit — an abandoned draft must not be a
 *  permanent submit-blocker (recorded ruling). */
export const LEAVE_REQUEST_CLAIMING_STATUSES: readonly LeaveRequestStatus[] = [
  "submitted",
  "approved",
];

// ── Point reads ───────────────────────────────────────────────────

/** Unfiltered point read — FOR UPDATE is the write spine's
 *  serialization point (every status transition on the request queues
 *  here, then the workflow instance's own lock inside core.decide/
 *  cancel — request BEFORE instance, one lock order). */
export async function findLeaveRequestById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<LeaveRequestRow | undefined> {
  const q = tx
    .select()
    .from(leaveRequests)
    .where(eq(leaveRequests.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** F-LEAVE-3's store read — live-filtered like the ledger mints: the
 *  partial unique's claimed-key lookup (a dead row still blocks reuse,
 *  the live filter only keeps a re-usable mint from answering). */
export async function findLeaveRequestByIdempotencyKey(
  tx: BusinessTx,
  idempotencyKey: string,
): Promise<LeaveRequestRow | undefined> {
  const rows = await tx
    .select()
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.idempotencyKey, idempotencyKey),
        isNull(leaveRequests.deletedAt),
        isNull(leaveRequests.purgedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

/** §11's serve back-resolution — the `/files/:id/content` token's
 *  second legal holder (EmployeeDocument is the first): a live request
 *  still referencing the file. */
export async function findLeaveRequestByAttachment(
  tx: BusinessTx,
  attachmentFileObjectId: string,
): Promise<LeaveRequestRow | undefined> {
  const rows = await tx
    .select()
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.attachmentFileObjectId, attachmentFileObjectId),
        isNull(leaveRequests.deletedAt),
        isNull(leaveRequests.purgedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

// ── List reads ────────────────────────────────────────────────────

export interface LeaveRequestListOptions {
  employeeId: string;
  status?: LeaveRequestStatus | undefined;
  /** `?period=` — §5.4 derives the request's period from `startDate`;
   *  the caller passes the computed window `[from, before)`. */
  startDateFrom?: string | undefined;
  startDateBefore?: string | undefined;
  /** The `(created_at, id)` keyset — `epoch` carries extract(epoch)'s
   *  full µs precision (the ledger cursor convention). */
  after?: { epoch: string; id: string } | undefined;
  limit: number;
}

export type LeaveRequestPageRow = LeaveRequestRow & {
  /** `extract(epoch from created_at)` — the cursor's exact epoch. */
  cursorEpoch: string;
};

/** `GET /leave/requests` — chronological page, employee-scoped with
 *  status + period-window filters (the ledger surfaces' keyset). */
export async function listLeaveRequestsPage(
  tx: BusinessTx,
  opts: LeaveRequestListOptions,
): Promise<LeaveRequestPageRow[]> {
  return tx
    .select({
      ...getTableColumns(leaveRequests),
      cursorEpoch: sql<string>`extract(epoch from ${leaveRequests.createdAt})`,
    })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.employeeId, opts.employeeId),
        isNull(leaveRequests.deletedAt),
        isNull(leaveRequests.purgedAt),
        opts.status === undefined
          ? undefined
          : eq(leaveRequests.status, opts.status),
        opts.startDateFrom === undefined
          ? undefined
          : gte(leaveRequests.startDate, opts.startDateFrom),
        opts.startDateBefore === undefined
          ? undefined
          : lt(leaveRequests.startDate, opts.startDateBefore),
        opts.after === undefined
          ? undefined
          : sql`(
              extract(epoch from ${leaveRequests.createdAt}) > ${opts.after.epoch}
              or (extract(epoch from ${leaveRequests.createdAt}) = ${opts.after.epoch}
                  and ${leaveRequests.id} > ${opts.after.id})
            )`,
      ),
    )
    .orderBy(asc(leaveRequests.createdAt), asc(leaveRequests.id))
    .limit(opts.limit);
}

/** §5.3's overlap candidate set — non-terminal requests whose
 *  `[startDate, endDate]` intersects the candidate's range (hour-unit
 *  rows are single-date, the same window check covers them). Live
 *  rows only. */
export async function listLeaveRequestsForOverlap(
  tx: BusinessTx,
  opts: {
    employeeId: string;
    statuses: readonly LeaveRequestStatus[];
    startDate: string;
    endDate: string;
    /** The submitting request excludes itself (a draft re-submit reads
     *  its own stored row — it must not overlap-check against itself). */
    excludeId?: string | undefined;
  },
): Promise<LeaveRequestRow[]> {
  return tx
    .select()
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.employeeId, opts.employeeId),
        isNull(leaveRequests.deletedAt),
        isNull(leaveRequests.purgedAt),
        inArray(leaveRequests.status, [...opts.statuses]),
        lte(leaveRequests.startDate, opts.endDate),
        gte(leaveRequests.endDate, opts.startDate),
        opts.excludeId === undefined
          ? undefined
          : sql`${leaveRequests.id} <> ${opts.excludeId}::uuid`,
      ),
    )
    .orderBy(asc(leaveRequests.startDate), asc(leaveRequests.id));
}

/** §8.3's consumer set — every open (draft|submitted|approved) live
 *  request on the separated employee. */
export async function listOpenLeaveRequests(
  tx: BusinessTx,
  employeeId: string,
): Promise<LeaveRequestRow[]> {
  return tx
    .select()
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.employeeId, employeeId),
        isNull(leaveRequests.deletedAt),
        isNull(leaveRequests.purgedAt),
        inArray(leaveRequests.status, [...LEAVE_REQUEST_OPEN_STATUSES]),
      ),
    )
    .orderBy(asc(leaveRequests.id));
}

/** §10.2's `/team/calendar` read — every APPROVED request (day AND
 *  hour units) on the employee set overlapping `[from, to]`. The
 *  `team:read` bound is the caller's argument (the query answers
 *  the rows it is asked for, never wider). */
export async function listApprovedLeaveRequestsInRange(
  tx: BusinessTx,
  opts: {
    employeeIds: readonly string[];
    from: string;
    to: string;
  },
): Promise<LeaveRequestRow[]> {
  if (opts.employeeIds.length === 0) return [];
  return tx
    .select()
    .from(leaveRequests)
    .where(
      and(
        inArray(leaveRequests.employeeId, [...opts.employeeIds]),
        isNull(leaveRequests.deletedAt),
        isNull(leaveRequests.purgedAt),
        eq(leaveRequests.status, "approved"),
        lte(leaveRequests.startDate, opts.to),
        gte(leaveRequests.endDate, opts.from),
      ),
    )
    .orderBy(
      asc(leaveRequests.employeeId),
      asc(leaveRequests.startDate),
      asc(leaveRequests.id),
    );
}

/** §8.4's re-eval read — approved DAY-unit requests covering `date`
 *  (the `onLeave → active` edge fires iff this set goes empty). */
export async function listApprovedDayRequestsCovering(
  tx: BusinessTx,
  employeeId: string,
  date: string,
): Promise<LeaveRequestRow[]> {
  return tx
    .select()
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.employeeId, employeeId),
        isNull(leaveRequests.deletedAt),
        isNull(leaveRequests.purgedAt),
        eq(leaveRequests.status, "approved"),
        eq(leaveRequests.unit, "day"),
        lte(leaveRequests.startDate, date),
        gte(leaveRequests.endDate, date),
      ),
    )
    .orderBy(asc(leaveRequests.id));
}

/** §4.4's stale-pending set — a pair's still-`submitted` requests whose
 *  `startDate` precedes `beforePeriod` (§5.4 derives the request's
 *  period from `startDate`, so `period < currentPeriod` ⇔
 *  `startDate < currentPeriod`). The rollover sweep cancels these
 *  `reason 'period-rollover'` inside its per-(employee,type) tx. */
export async function listSubmittedLeaveRequestsBefore(
  tx: BusinessTx,
  employeeId: string,
  leaveTypeId: string,
  beforePeriod: string,
): Promise<LeaveRequestRow[]> {
  return tx
    .select()
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.employeeId, employeeId),
        eq(leaveRequests.leaveTypeId, leaveTypeId),
        isNull(leaveRequests.deletedAt),
        isNull(leaveRequests.purgedAt),
        eq(leaveRequests.status, "submitted"),
        lt(leaveRequests.startDate, beforePeriod),
      ),
    )
    .orderBy(asc(leaveRequests.startDate), asc(leaveRequests.id));
}

/** §4.4 — the rollover sweep's enumeration leg: distinct
 *  `(employee_id, leave_type_id)` pairs holding a submitted request
 *  with `startDate < beforeDate` — a conservative superset (UTC date,
 *  not the employee's business date; the item tx re-evaluates under
 *  the employee's own period). Pairs whose only staleness is a
 *  closing BALANCE come through `listLeaveBalancesSweep` instead. */
export async function listStaleRequestPairs(
  tx: BusinessTx,
  beforeDate: string,
): Promise<{ employeeId: string; leaveTypeId: string }[]> {
  return tx
    .selectDistinct({
      employeeId: leaveRequests.employeeId,
      leaveTypeId: leaveRequests.leaveTypeId,
    })
    .from(leaveRequests)
    .where(
      and(
        isNull(leaveRequests.deletedAt),
        isNull(leaveRequests.purgedAt),
        eq(leaveRequests.status, "submitted"),
        lt(leaveRequests.startDate, beforeDate),
      ),
    )
    .orderBy(asc(leaveRequests.employeeId), asc(leaveRequests.leaveTypeId));
}

// ── The holiday read (§5.2's subtraction source) ──────────────────

/** Active holiday DATEs on the calendar inside `[from, to]` —
 *  `calendarId NULL` ⇒ the caller skips this entirely (no subtraction,
 *  §5.2). A date may hold several rows across `type`s; the chargeable
 *  check needs only presence → DISTINCT dates. */
export async function listHolidayDatesInRange(
  tx: BusinessTx,
  calendarId: string,
  from: string,
  to: string,
): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ date: holidays.date })
    .from(holidays)
    .where(
      and(
        eq(holidays.calendarId, calendarId),
        eq(holidays.active, true),
        isNull(holidays.deletedAt),
        isNull(holidays.purgedAt),
        gte(holidays.date, from),
        lte(holidays.date, to),
      ),
    );
  return rows.map((r: { date: string }) => r.date);
}

// ── The status write (§8.1's spine — one patch per transition) ─────

export interface UpdateLeaveRequestPatch {
  status?: LeaveRequestStatus | undefined;
  /** F-LEAVE-2 — set once at submit, then never re-derived. */
  amount?: string | null | undefined;
  /** Minted inside the submit tx (the strict-instance backfill). */
  workflowInstanceId?: string | null | undefined;
  decidedBy?: string | null | undefined;
  decidedAt?: Date | null | undefined;
  /** Draft edits (owner editable per §8.1) + the admin-cancel reason
   *  column posture — a reason-bearing cancel may stamp it. */
  reason?: string | null | undefined;
  /** §8.1's draft-PATCH fields — the create-shape columns a draft may
   *  still move (`unit` mirrors the resolved type's denomination,
   *  never a free choice; `amount` stays outside — F-LEAVE-2's freeze
   *  point is the submit leg, a draft carries no claim). */
  leaveTypeId?: string | undefined;
  startDate?: string | undefined;
  endDate?: string | undefined;
  startHalf?: boolean | null | undefined;
  endHalf?: boolean | null | undefined;
  hours?: string | null | undefined;
  unit?: string | undefined;
  attachmentFileObjectId?: string | null | undefined;

  updatedBy?: string | null | undefined;
}

export async function updateLeaveRequest(
  tx: BusinessTx,
  id: string,
  patch: UpdateLeaveRequestPatch,
): Promise<LeaveRequestRow | undefined> {
  const rows = await tx
    .update(leaveRequests)
    .set({
      ...patch,
      rowversion: sql`${leaveRequests.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(leaveRequests.id, id))
    .returning();
  return rows[0];
}

// ── §5.2/§5.3's pure day math ─────────────────────────────────────

/** `weeklyPattern` key for a business date — the PG `dow`/JS
 *  `getUTCDay` convention (`0`–`6`, 0=Sunday; the stored pattern is
 *  normalized to numeric keys at write — org.dto's normalize). */
function patternKeyFor(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  return String(d.getUTCDay());
}

/** The `scheduledHours(date)` the hour-unit cap + overlap equivalents
 *  bind — the pattern entry for the date's weekday (0 when absent or
 *  non-positive). */
export function scheduledHoursForDate(
  weeklyPattern: Record<string, number>,
  isoDate: string,
): number {
  const hours = weeklyPattern[patternKeyFor(isoDate)];
  return typeof hours === "number" && hours > 0 ? hours : 0;
}

/** Inclusive `[startDate, endDate]` date enumeration — the
 *  chargeable-day loop AND §10.2's `/team/calendar` `dates[]`
 *  expansion share the one date walker. */
export function eachIsoDate(
  startDate: string,
  endDate: string,
  fn: (iso: string) => void,
): void {
  const d = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  for (; d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    fn(d.toISOString().slice(0, 10));
  }
}

export interface ChargeableDay {
  date: string;
  /** `1.0` full day · `0.5` the halved edge. */
  equivalent: number;
}

/**
 * §5.2 verbatim — `chargeable(date) = date ∈ [start, end] ∧ weekly-
 * Pattern(dow).hours > 0 ∧ date ∉ holidays`; `amount = Σ equivalents`,
 * edge-halved (`startHalf`/`endHalf` each take 0.5 off their OWN edge
 * day only when that day is chargeable — a half flag on an
 * unchargeable edge subtracts nothing: the flag halves a day the
 * schedule already zeroed, never invents a charge). Single-day with
 * both halves = 0.5 total (edge-halving, never quartering).
 *
 * `amount` returns a NUMBER — quanta correctness (0.5 steps) is the
 * type's `unit`-driven concern, enforced upstream.
 */
export function computeChargeableDays(input: {
  weeklyPattern: Record<string, number>;
  holidays: ReadonlySet<string>;
  startDate: string;
  endDate: string;
  startHalf: boolean;
  endHalf: boolean;
}): { days: ChargeableDay[]; amount: number } {
  const days: ChargeableDay[] = [];
  const singleDay = input.startDate === input.endDate;
  eachIsoDate(input.startDate, input.endDate, (iso) => {
    if (scheduledHoursForDate(input.weeklyPattern, iso) <= 0) return;
    if (input.holidays.has(iso)) return;
    let equivalent = 1.0;
    if (singleDay) {
      if (input.startHalf || input.endHalf) equivalent = 0.5;
    } else {
      if (iso === input.startDate && input.startHalf) equivalent = 0.5;
      if (iso === input.endDate && input.endHalf) equivalent = 0.5;
    }
    days.push({ date: iso, equivalent });
  });
  return {
    days,
    amount: days.reduce((sum, d) => sum + d.equivalent, 0),
  };
}

/**
 * §5.3's `dayEquivalent(request, date)` — the overlap formula:
 *   day-unit: 1.0 | 0.5 (halved edge day) — date outside the range
 *             contributes 0 (the range check precedes the call, but a
 *             defensive 0 keeps the math total-correct under misuse);
 *   hour-unit: `hours / scheduledHours(date)` — single-date by shape;
 *             the caller resolves the pattern entry (the SAME
 *             employee's live schedule — §5.3's live-pattern read).
 */
export function dayEquivalentAt(
  request: {
    unit: string;
    startDate: string;
    endDate: string;
    startHalf: boolean | null;
    endHalf: boolean | null;
    hours: string | null;
  },
  date: string,
  scheduledHours: number,
): number {
  if (request.unit === "hour") {
    if (request.startDate !== date) return 0;
    if (scheduledHours <= 0) return 0;
    const hours = Number(request.hours ?? "0");
    return hours / scheduledHours;
  }
  if (date < request.startDate || date > request.endDate) return 0;
  if (request.startDate === request.endDate) {
    return request.startHalf === true || request.endHalf === true ? 0.5 : 1.0;
  }
  if (date === request.startDate && request.startHalf === true) return 0.5;
  if (date === request.endDate && request.endHalf === true) return 0.5;
  return 1.0;
}
