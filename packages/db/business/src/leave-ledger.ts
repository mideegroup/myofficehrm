import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNull,
  lte,
  or,
  sql,
  type Column,
  type SQL,
} from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { SYSTEM_PRINCIPAL_ID } from "./seed.js";
import type { LeavePolicyRow, LeaveTypeRow } from "./leave-queries.js";
import {
  leaveAdjustments,
  leaveBalances,
  leaveEntitlements,
  leavePolicies,
  leaveRequests,
  leaveTypes,
} from "./schema.js";

/**
 * P3-T3 — the ledger engine (leave.md §4.1, §4.6, §6.1–§6.3): the
 * materialized-balance machinery every ledger write flows through.
 * This file is the ONE home for the spine — P3-T3's entitlement and
 * adjustment posts, P3-T5's request write paths, and P3-T6's accrual/
 * carryover sweeps all consume these seams; the drift the file exists
 * to forbid is a writer that skips the Σ re-assertion and bumps a
 * materialized column directly.
 *
 * Postures carried verbatim:
 *
 *  • §4.1 — amounts quantize on the TYPE's unit (day→0.5, hour→0.25)
 *    and all arithmetic runs on integer quantum counts, never floats:
 *    `numeric(10,2)` is the wire/storage shape, the quantum count is
 *    the math domain (02 §8's no-floats rule). `period` is a DERIVED
 *    structure — the leave-year's start business-date under the
 *    `leave.yearStart` (`MM-DD`) TenantSetting, never free input.
 *  • §4.6 — `available = entitled + adjusted − taken − pending −
 *    expiryUnposted`, derived on read AND on write-gate evaluation,
 *    never stored; `expiryUnposted` excludes expired-but-unadjusted
 *    carry residue from spendable between the boundary and the sweep
 *    (self-converging — the term → 0 once the adjustment posts inside
 *    `adjusted`).
 *  • §6.3 — the balance row's `SELECT … FOR UPDATE` is the
 *    serialization point for every mutation on `(employee, type,
 *    period)`; the lazy-open is insert-or-read on the unique with
 *    `ON CONFLICT DO NOTHING` + the locked re-read.
 *  • §14 — both ledgers are append-only: this file exposes INSERT
 *    seams only for `leave_entitlements`/`leave_adjustments` (a
 *    correction is a new row — UPDATE/DELETE are grant-impossible).
 */

// ── §4.1 quanta — integer math on quantum counts ────────────────────

/** Quanta per whole unit — day→2 (0.5 quantum), hour→4 (0.25). The
 *  column CHECK constrains `unit` to day|hour; anything else is read
 *  as day-quanta rather than silently corrupting arithmetic. */
export function quantaPerUnit(unit: string): number {
  return unit === "hour" ? 4 : 2;
}

/** Cents per quantum — day→50, hour→25. Cent math is the integer
 *  bridge between `numeric(10,2)` strings and quantum counts. */
export function quantumCents(unit: string): number {
  return 100 / quantaPerUnit(unit);
}

/** A `numeric(10,2)` wire value (driver string or JSON number) → its
 *  quantum count. Exact for any 2dp input — an off-quantum value maps
 *  to a fractional count (callers validating quantization use
 *  {@link quantizeAmount}); a >2dp input is rounded to the cent first
 *  because the column can never have stored it. */
export function amountToQuanta(unit: string, amount: string | number): number {
  const cents = Math.round(Number(amount) * 100);
  return cents / quantumCents(unit);
}

/** Integer quantum count → the canonical `numeric(10,2)` wire string. */
export function quantaToAmount(unit: string, quanta: number): string {
  return ((quanta * quantumCents(unit)) / 100).toFixed(2);
}

/** §4.1's validation — reject off-quantum, never round: returns the
 *  integer quantum count when the amount lands ON the type's quantum
 *  (day→0.5, hour→0.25 multiples), `null` otherwise. */
export function quantizeAmount(unit: string, amount: number): number | null {
  const cents = Math.round(amount * 100);
  if (cents % quantumCents(unit) !== 0) return null;
  return cents / quantumCents(unit);
}

// ── §4.1 periods — the `leave.yearStart` leave-year ─────────────────

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function daysInMonthUtc(year: number, month: number): number {
  // Day 0 of the next month = last day of this one (handles leap Feb).
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function padNum(n: number, w: number): string {
  return String(n).padStart(w, "0");
}

/** `TenantSetting.value` (JSONB) → a usable `MM-DD`, defaulting to the
 *  canon `'01-01'` on absent/malformed values — a corrupt setting
 *  degrades to the default, never to a runtime error on every write. */
export function parseLeaveYearStart(value: unknown): string {
  if (typeof value !== "string" || !/^\d{2}-\d{2}$/.test(value)) {
    return "01-01";
  }
  const month = Number(value.slice(0, 2));
  const day = Number(value.slice(3, 5));
  // Feb 29 is a legal MM-DD (it clamps to Feb 28 off-leap below).
  if (month < 1 || month > 12 || day < 1 || day > DAYS_IN_MONTH[month - 1]!) {
    return "01-01";
  }
  return value;
}

/** The leave-year start a business date belongs to: `YYYY-MM-DD`
 *  with `MM-DD = yearStart`, of the greatest such date ≤ `date`. A
 *  Feb-29 year-start clamps to Feb 28 in non-leap years (the Postgres
 *  interval-arithmetic rule — the same clamp {@link addLeaveMonths}
 *  uses), so a non-leap `02-28` IS that year's start. */
export function leavePeriodStart(yearStart: string, date: string): string {
  const mm = Number(yearStart.slice(0, 2));
  const dd = Number(yearStart.slice(3, 5));
  const year = Number(date.slice(0, 4));
  const clamped = (y: number) =>
    `${padNum(y, 4)}-${padNum(mm, 2)}-${padNum(
      Math.min(dd, daysInMonthUtc(y, mm)),
      2,
    )}`;
  const thisYear = clamped(year);
  return date >= thisYear ? thisYear : clamped(year - 1);
}

/** Is `period` itself a leave-year start under `yearStart`? A posted
 *  period must be derived structure — a misaligned date is a
 *  VALIDATION_FAILED at the service, not a new period shape. */
export function isLeavePeriodStart(yearStart: string, period: string): boolean {
  return leavePeriodStart(yearStart, period) === period;
}

/** The NEXT leave-year start after `period` — the exclusive end of the
 *  window the request Σs charge. NOT `period + 12 months`: a `02-29`
 *  year-start clamps to Feb 28 in non-leap years, so the leap year
 *  following one starts Feb 29 — `period + 12mo` would cut the window
 *  a day short and drop the boundary day's requests. A date 13 months
 *  after any period start always lands inside the NEXT leave year
 *  (periods are 365–366 days), so its {@link leavePeriodStart} IS the
 *  next start. */
export function leavePeriodEnd(yearStart: string, period: string): string {
  return leavePeriodStart(yearStart, addLeaveMonths(period, 13));
}

/** Postgres-compatible month arithmetic on a `YYYY-MM-DD` business
 *  date: day-of-month clamps to the target month (Jan 31 + 1mo → Feb
 *  28/29 — the `+ interval 'N months'` rule, which the §4.6
 *  `periodStart + carryoverExpiryMonths` boundary inherits). */
export function addLeaveMonths(date: string, months: number): string {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const total = year * 12 + (month - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const nd = Math.min(day, daysInMonthUtc(ny, nm));
  return `${padNum(ny, 4)}-${padNum(nm, 2)}-${padNum(nd, 2)}`;
}

// ── §4.6 — the expiryUnposted term (pure) ───────────────────────────

/** §6.1's adjustment-reason vocabulary — the carryover-expiry sweep's
 *  reserved word. User posts never write it (the Σ of these rows is
 *  the posted half of §4.6's self-convergence term). */
export const LEAVE_ADJUSTMENT_REASON_CARRYOVER_EXPIRY =
  "carryover-expiry" as const;

/** §4.4's rollover debit — the carry posts to the SUCCESSOR period as
 *  an entitlement AND leaves the closing period as a negative
 *  adjustment, so the moved amount can't be spent twice (a backdated
 *  request charged to the closing period derives its balance there —
 *  the carry debit is what zeroes its spendable). User posts never
 *  write it. */
export const LEAVE_ADJUSTMENT_REASON_CARRYOVER = "carryover" as const;

/** §4.6 VERBATIM — the unposted expiry term excluded from spendable:
 *  `expiryUnposted = max(0, residueNow − |posted 'carryover-expiry'|)`
 *  where `residueNow = max(0, Σ carriedOver − min(taken, Σ carriedOver))`
 *  (the FIFO rule — carry-in burns before the current-year grant), and
 *  the term is `0` until the live policy's `carryoverExpiryMonths`
 *  boundary is crossed (`today ≥ periodStart + N months`) — or when no
 *  live policy sets it. Self-converging: once the sweep's adjustment
 *  lands inside `adjusted`, the term → 0 — the balance only ever moves
 *  once. All quantities are integer quantum counts. */
export function expiryUnpostedQuanta(args: {
  /** The live policy's carryoverExpiryMonths — null/undefined ⇒ 0. */
  carryoverExpiryMonths: number | null | undefined;
  /** The balance row's leave-year start (`YYYY-MM-DD`). */
  period: string;
  /** The evaluation business date. */
  today: string;
  /** `Σ entitlements.carried_over` for the key — quantum count. */
  carriedQuanta: number;
  /** `Σ adjustments.amount` for the key where reason is
   *  'carryover-expiry' — the SIGNED sum; the formula takes |·|. */
  postedExpiryQuanta: number;
  /** The materialized `taken` column — quantum count. */
  takenQuanta: number;
}): number {
  const n = args.carryoverExpiryMonths;
  if (
    n === null ||
    n === undefined ||
    args.today < addLeaveMonths(args.period, n)
  ) {
    return 0;
  }
  const residue = Math.max(
    0,
    args.carriedQuanta - Math.min(args.takenQuanta, args.carriedQuanta),
  );
  return Math.max(0, residue - Math.abs(args.postedExpiryQuanta));
}

/** §6.2 — `available = entitled + adjusted − taken − pending −
 *  expiryUnposted` on integer quantum counts. Derived on read AND on
 *  write-gate evaluation — the stored row alone is not the answer. */
export function availableQuanta(cols: {
  entitledQuanta: number;
  adjustedQuanta: number;
  takenQuanta: number;
  pendingQuanta: number;
  expiryUnpostedQuanta: number;
}): number {
  return (
    cols.entitledQuanta +
    cols.adjustedQuanta -
    cols.takenQuanta -
    cols.pendingQuanta -
    cols.expiryUnpostedQuanta
  );
}

// ── §6.3 the write spine ────────────────────────────────────────────

export type LeaveEntitlementRow = typeof leaveEntitlements.$inferSelect;
export type LeaveBalanceRow = typeof leaveBalances.$inferSelect;
export type LeaveAdjustmentRow = typeof leaveAdjustments.$inferSelect;
export type LeaveRequestRow = typeof leaveRequests.$inferSelect;

/** The `(employee, type, period)` key every ledger write serializes
 *  on (the unique minus tenant — RLS binds that). */
export interface LeaveBalanceKey {
  employeeId: string;
  leaveTypeId: string;
  /** The leave-year start business-date (`YYYY-MM-DD`). */
  period: string;
}

/**
 * §6.3's lazy-open — insert-or-read on the `(tenant_id, employee_id,
 * leave_type_id, period)` unique:
 *
 *   1. `INSERT … ON CONFLICT DO NOTHING` — the race leg: two
 *      first-touching writers on a missing row converge to ONE (the
 *      loser's insert waits on the winner's speculative tuple, sees
 *      the conflict, and skips);
 *   2. `SELECT … FOR UPDATE` — THE serialization point: every
 *      mutation for the key queues on the row lock, and a reader that
 *      unblocks sees the winner's COMMITTED state.
 *
 * Returns the locked row — the caller then mutates inside the same tx.
 */
export async function ensureLeaveBalance(
  tx: BusinessTx,
  tenantId: string,
  key: LeaveBalanceKey,
  createdBy?: string | null | undefined,
): Promise<LeaveBalanceRow> {
  await tx
    .insert(leaveBalances)
    .values({ tenantId, ...key, createdBy: createdBy ?? null })
    .onConflictDoNothing({
      target: [
        leaveBalances.tenantId,
        leaveBalances.employeeId,
        leaveBalances.leaveTypeId,
        leaveBalances.period,
      ],
    });
  const rows = await tx
    .select()
    .from(leaveBalances)
    .where(
      and(
        eq(leaveBalances.employeeId, key.employeeId),
        eq(leaveBalances.leaveTypeId, key.leaveTypeId),
        eq(leaveBalances.period, key.period),
      ),
    )
    .limit(1)
    .for("update");
  const row = rows[0];
  if (row === undefined) {
    throw new Error(
      "ensureLeaveBalance: insert-or-read found no row (RLS-context bug?)",
    );
  }
  return row;
}

/**
 * §6.2/§6.3 — every materialized column re-asserts its Σ-source
 * INSIDE the write tx (the column is a projection, never an input —
 * a blind `+=` is the drift this exists to forbid):
 *
 *   entitled = Σ live leave_entitlements.amount        (key-matched)
 *   adjusted = Σ live leave_adjustments.amount (signed)(key-matched)
 *   taken    = Σ live leave_requests.amount, status 'approved',
 *              startDate inside [period, periodEnd)
 *   pending  = same, status 'submitted'
 *
 * `leave_requests` carries no `period` column — §5.4 derives it from
 * `startDate` (a request may not span a boundary, so the whole amount
 * charges the period containing its start). `periodEnd` is the NEXT
 * leave-year start under the same `leave.yearStart` ({@link
 * leavePeriodEnd} — a `02-29` year-start clamps, so `period + 12mo`
 * is NOT always the next start).
 *
 * Caller must hold the row lock first (`ensureLeaveBalance`); the
 * UPDATE touches the one row and returns its post-write columns.
 */
export async function recomputeLeaveBalance(
  tx: BusinessTx,
  key: LeaveBalanceKey,
  yearStart: string,
  actorId: string = SYSTEM_PRINCIPAL_ID,
): Promise<LeaveBalanceRow> {
  const periodEnd = leavePeriodEnd(yearStart, key.period);
  const rows = await tx
    .update(leaveBalances)
    .set({
      rowversion: sql`${leaveBalances.rowversion} + 1`,
      entitled: sql`coalesce((
        select sum(${leaveEntitlements.amount}) from ${leaveEntitlements}
        where ${leaveEntitlements.employeeId} = ${key.employeeId}
          and ${leaveEntitlements.leaveTypeId} = ${key.leaveTypeId}
          and ${leaveEntitlements.period} = ${key.period}
          and ${leaveEntitlements.deletedAt} is null
          and ${leaveEntitlements.purgedAt} is null
      ), 0)`,
      adjusted: sql`coalesce((
        select sum(${leaveAdjustments.amount}) from ${leaveAdjustments}
        where ${leaveAdjustments.employeeId} = ${key.employeeId}
          and ${leaveAdjustments.leaveTypeId} = ${key.leaveTypeId}
          and ${leaveAdjustments.period} = ${key.period}
          and ${leaveAdjustments.deletedAt} is null
          and ${leaveAdjustments.purgedAt} is null
      ), 0)`,
      taken: sql`coalesce((
        select sum(${leaveRequests.amount}) from ${leaveRequests}
        where ${leaveRequests.employeeId} = ${key.employeeId}
          and ${leaveRequests.leaveTypeId} = ${key.leaveTypeId}
          and ${leaveRequests.status} = 'approved'
          and ${leaveRequests.startDate} >= ${key.period}
          and ${leaveRequests.startDate} < ${periodEnd}
          and ${leaveRequests.deletedAt} is null
          and ${leaveRequests.purgedAt} is null
      ), 0)`,
      pending: sql`coalesce((
        select sum(${leaveRequests.amount}) from ${leaveRequests}
        where ${leaveRequests.employeeId} = ${key.employeeId}
          and ${leaveRequests.leaveTypeId} = ${key.leaveTypeId}
          and ${leaveRequests.status} = 'submitted'
          and ${leaveRequests.startDate} >= ${key.period}
          and ${leaveRequests.startDate} < ${periodEnd}
          and ${leaveRequests.deletedAt} is null
          and ${leaveRequests.purgedAt} is null
      ), 0)`,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(leaveBalances.employeeId, key.employeeId),
        eq(leaveBalances.leaveTypeId, key.leaveTypeId),
        eq(leaveBalances.period, key.period),
      ),
    )
    .returning();
  const row = rows[0];
  if (row === undefined) {
    throw new Error(
      "recomputeLeaveBalance: no balance row — ensureLeaveBalance first",
    );
  }
  return row;
}

// ── Ledger reads ────────────────────────────────────────────────────

function where(...clauses: (SQL | undefined)[]): SQL | undefined {
  const present = clauses.filter((c): c is SQL => c !== undefined);
  if (present.length === 0) return undefined;
  return and(...present);
}

/** The `(created_at, id)` keyset — the posting ledger's chronological
 *  page order. `extract(epoch …)` carries the row's FULL µs precision
 *  into the cursor: a JS Date would truncate to ms and re-include the
 *  boundary row on the next page. */
function ledgerCursorClause(
  cols: { createdAt: Column; id: Column },
  after: { epoch: string; id: string } | undefined,
): SQL | undefined {
  if (after === undefined) return undefined;
  return sql`(
    extract(epoch from ${cols.createdAt}) > ${after.epoch}
    or (extract(epoch from ${cols.createdAt}) = ${after.epoch}
        and ${cols.id} > ${after.id})
  )`;
}

export interface LeaveEntitlementListOptions {
  employeeId: string;
  period?: string | undefined;
  leaveTypeId?: string | undefined;
  after?: { epoch: string; id: string } | undefined;
  limit: number;
}

export type LeaveEntitlementPageRow = LeaveEntitlementRow & {
  /** `extract(epoch from created_at)` — the cursor's exact epoch. */
  cursorEpoch: string;
};

/** `GET /leave/entitlements` — chronological (posting order) page,
 *  employee-scoped with period + type filters. */
export async function listLeaveEntitlementsPage(
  tx: BusinessTx,
  opts: LeaveEntitlementListOptions,
): Promise<LeaveEntitlementPageRow[]> {
  return tx
    .select({
      ...getTableColumns(leaveEntitlements),
      cursorEpoch: sql<string>`extract(epoch from ${leaveEntitlements.createdAt})`,
    })
    .from(leaveEntitlements)
    .where(
      where(
        eq(leaveEntitlements.employeeId, opts.employeeId),
        isNull(leaveEntitlements.deletedAt),
        isNull(leaveEntitlements.purgedAt),
        opts.period === undefined
          ? undefined
          : eq(leaveEntitlements.period, opts.period),
        opts.leaveTypeId === undefined
          ? undefined
          : eq(leaveEntitlements.leaveTypeId, opts.leaveTypeId),
        ledgerCursorClause(leaveEntitlements, opts.after),
      ),
    )
    .orderBy(asc(leaveEntitlements.createdAt), asc(leaveEntitlements.id))
    .limit(opts.limit);
}

export interface LeaveBalanceListOptions {
  employeeId: string;
  period?: string | undefined;
  after?: { period: string; leaveTypeId: string } | undefined;
  limit: number;
}

/** `GET /leave/balances` — the materialized rows for one employee,
 *  `(period, leave_type_id)` keyset (the unique makes the pair a full
 *  key per employee — no third column needed). `available` is NOT on
 *  the row: the service derives it (§4.6). */
export async function listLeaveBalancesPage(
  tx: BusinessTx,
  opts: LeaveBalanceListOptions,
): Promise<LeaveBalanceRow[]> {
  return tx
    .select()
    .from(leaveBalances)
    .where(
      where(
        eq(leaveBalances.employeeId, opts.employeeId),
        isNull(leaveBalances.deletedAt),
        isNull(leaveBalances.purgedAt),
        opts.period === undefined
          ? undefined
          : eq(leaveBalances.period, opts.period),
        opts.after === undefined
          ? undefined
          : or(
              gt(leaveBalances.period, opts.after.period),
              and(
                eq(leaveBalances.period, opts.after.period),
                gt(leaveBalances.leaveTypeId, opts.after.leaveTypeId),
              ),
            ),
      ),
    )
    .orderBy(asc(leaveBalances.period), asc(leaveBalances.leaveTypeId))
    .limit(opts.limit);
}

/** §10.2's `/team/balances` read — live balance rows for an EMPLOYEE
 *  SET at one period (the `team:read` subtree bound arrives as the
 *  caller's id list). */
export async function listLeaveBalancesByEmployees(
  tx: BusinessTx,
  opts: { employeeIds: readonly string[]; period: string },
): Promise<LeaveBalanceRow[]> {
  if (opts.employeeIds.length === 0) return [];
  return tx
    .select()
    .from(leaveBalances)
    .where(
      where(
        inArray(leaveBalances.employeeId, [...opts.employeeIds]),
        eq(leaveBalances.period, opts.period),
        isNull(leaveBalances.deletedAt),
        isNull(leaveBalances.purgedAt),
      ),
    )
    .orderBy(asc(leaveBalances.employeeId), asc(leaveBalances.leaveTypeId));
}

/** Point read — unlocked (the write path's locked read is
 *  `ensureLeaveBalance`'s FOR UPDATE). */
export async function findLeaveBalance(
  tx: BusinessTx,
  key: LeaveBalanceKey,
): Promise<LeaveBalanceRow | undefined> {
  const rows = await tx
    .select()
    .from(leaveBalances)
    .where(
      and(
        eq(leaveBalances.employeeId, key.employeeId),
        eq(leaveBalances.leaveTypeId, key.leaveTypeId),
        eq(leaveBalances.period, key.period),
      ),
    )
    .limit(1);
  return rows[0];
}

export interface LeaveAdjustmentListOptions {
  employeeId: string;
  period?: string | undefined;
  after?: { epoch: string; id: string } | undefined;
  limit: number;
}

export type LeaveAdjustmentPageRow = LeaveAdjustmentRow & {
  cursorEpoch: string;
};

/** `GET /leave/adjustments` — chronological page, employee-scoped. */
export async function listLeaveAdjustmentsPage(
  tx: BusinessTx,
  opts: LeaveAdjustmentListOptions,
): Promise<LeaveAdjustmentPageRow[]> {
  return tx
    .select({
      ...getTableColumns(leaveAdjustments),
      cursorEpoch: sql<string>`extract(epoch from ${leaveAdjustments.createdAt})`,
    })
    .from(leaveAdjustments)
    .where(
      where(
        eq(leaveAdjustments.employeeId, opts.employeeId),
        isNull(leaveAdjustments.deletedAt),
        isNull(leaveAdjustments.purgedAt),
        opts.period === undefined
          ? undefined
          : eq(leaveAdjustments.period, opts.period),
        ledgerCursorClause(leaveAdjustments, opts.after),
      ),
    )
    .orderBy(asc(leaveAdjustments.createdAt), asc(leaveAdjustments.id))
    .limit(opts.limit);
}

// ── Ledger writes — append-only (§14's SELECT, INSERT grant) ────────

export interface InsertLeaveEntitlementInput {
  employeeId: string;
  leaveTypeId: string;
  period: string;
  /** `numeric(10,2)` wire string — the service formats the quantized
   *  value (`quantaToAmount`) before writing. */
  amount: string;
  /** How much of `amount` is carry-in residue (the §4.6 Σ source) —
   *  NULL or ∈ [0, amount] per the CHECK. */
  carriedOver?: string | null | undefined;
  /** The authoring policy — NULL for manual posts (§6.1). */
  sourcePolicyId?: string | null | undefined;
  /** The `Idempotency-Key` replay seam (§10.1 conventions — the
   *  partial unique dedupes a double-submit; NULL = no replay claim). */
  idempotencyKey?: string | null | undefined;
  createdBy?: string | null | undefined;
}

export async function insertLeaveEntitlement(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLeaveEntitlementInput,
): Promise<LeaveEntitlementRow> {
  const rows = await tx
    .insert(leaveEntitlements)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined) {
    throw new Error("leave_entitlements insert returned no row");
  }
  return row;
}

export interface InsertLeaveAdjustmentInput {
  employeeId: string;
  leaveTypeId: string;
  period: string;
  /** Signed non-zero — the CHECK. */
  amount: string;
  reason: string;
  /** The posting user — NULL for system sweeps (§6.1). */
  actorId?: string | null | undefined;
  /** The `Idempotency-Key` replay seam (§10.1 conventions — the
   *  partial unique dedupes a double-submit; NULL = no replay claim). */
  idempotencyKey?: string | null | undefined;
  createdBy?: string | null | undefined;
}

export async function insertLeaveAdjustment(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLeaveAdjustmentInput,
): Promise<LeaveAdjustmentRow> {
  const rows = await tx
    .insert(leaveAdjustments)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined) {
    throw new Error("leave_adjustments insert returned no row");
  }
  return row;
}

/** The idempotency replay reads — the unique just proved the key is
 *  claimed; answer the FIRST mint's row (live-filtered like every
 *  ledger read — a claimed key whose row is dead still blocks reuse). */
export async function findLeaveEntitlementByIdempotencyKey(
  tx: BusinessTx,
  idempotencyKey: string,
): Promise<LeaveEntitlementRow | undefined> {
  const rows = await tx
    .select()
    .from(leaveEntitlements)
    .where(
      and(
        eq(leaveEntitlements.idempotencyKey, idempotencyKey),
        isNull(leaveEntitlements.deletedAt),
        isNull(leaveEntitlements.purgedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

export async function findLeaveAdjustmentByIdempotencyKey(
  tx: BusinessTx,
  idempotencyKey: string,
): Promise<LeaveAdjustmentRow | undefined> {
  const rows = await tx
    .select()
    .from(leaveAdjustments)
    .where(
      and(
        eq(leaveAdjustments.idempotencyKey, idempotencyKey),
        isNull(leaveAdjustments.deletedAt),
        isNull(leaveAdjustments.purgedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

export interface InsertLeaveRequestInput {
  employeeId: string;
  leaveTypeId: string;
  startDate: string;
  endDate: string;
  /** §5.1's edge-halving flags — NULL on hour-unit (the shape CHECK). */
  startHalf?: boolean | null | undefined;
  endHalf?: boolean | null | undefined;
  unit?: string | undefined;
  hours?: string | null | undefined;
  /** F-LEAVE-2 — computed server-side at submit, then FROZEN (a draft
   *  carries NULL). */
  amount?: string | null | undefined;
  reason?: string | null | undefined;
  /** §11 — ref-not-serve; `file_objects` RESTRICT FK. */
  attachmentFileObjectId?: string | null | undefined;
  status?: string | undefined;
  /** F-LEAVE-3 — the partial unique's claimed key. */
  idempotencyKey?: string | null | undefined;
  createdBy?: string | null | undefined;
}

/** The bare request-row mint — the Σ-source row for `taken`/`pending`.
 *  P3-T5's submit path composes the full write (charge computation +
 *  workflow mint + this insert); P3-T3's spec fixtures seed
 *  request-shaped rows through it. */
export async function insertLeaveRequest(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLeaveRequestInput,
): Promise<LeaveRequestRow> {
  const rows = await tx
    .insert(leaveRequests)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined) {
    throw new Error("leave_requests insert returned no row");
  }
  return row;
}

// ── §4.6 derivation inputs ──────────────────────────────────────────

/** The policy window live at `today` — `[effective_from, effective_to)`
 *  containing the date (open-ended `to` = live). The non-overlap rule
 *  makes this at most one row; ordering pins the latest start anyway. */
export async function findLeavePolicyLiveAt(
  tx: BusinessTx,
  leaveTypeId: string,
  today: string,
): Promise<LeavePolicyRow | undefined> {
  const rows = await tx
    .select()
    .from(leavePolicies)
    .where(
      and(
        eq(leavePolicies.leaveTypeId, leaveTypeId),
        lte(leavePolicies.effectiveFrom, today),
        or(
          isNull(leavePolicies.effectiveTo),
          gt(leavePolicies.effectiveTo, today),
        ),
      ),
    )
    .orderBy(desc(leavePolicies.effectiveFrom), desc(leavePolicies.id))
    .limit(1);
  return rows[0];
}

/** The batched twin for a balances page — one read for every distinct
 *  type the page names; callers pick each type's live row. */
export async function listLeavePoliciesLiveAt(
  tx: BusinessTx,
  leaveTypeIds: string[],
  today: string,
): Promise<LeavePolicyRow[]> {
  if (leaveTypeIds.length === 0) return [];
  return tx
    .select()
    .from(leavePolicies)
    .where(
      and(
        inArray(leavePolicies.leaveTypeId, leaveTypeIds),
        lte(leavePolicies.effectiveFrom, today),
        or(
          isNull(leavePolicies.effectiveTo),
          gt(leavePolicies.effectiveTo, today),
        ),
      ),
    )
    .orderBy(asc(leavePolicies.leaveTypeId), asc(leavePolicies.effectiveFrom));
}

/** `Σ entitlements.carried_over` for one key — the carry-in input to
 *  §4.6's `residueNow`. NULL-robust (`coalesce` → "0"). */
export async function sumLeaveCarriedOver(
  tx: BusinessTx,
  key: LeaveBalanceKey,
): Promise<string> {
  const rows = await tx
    .select({
      total: sql<string>`coalesce(sum(${leaveEntitlements.carriedOver}), 0)`,
    })
    .from(leaveEntitlements)
    .where(
      and(
        eq(leaveEntitlements.employeeId, key.employeeId),
        eq(leaveEntitlements.leaveTypeId, key.leaveTypeId),
        eq(leaveEntitlements.period, key.period),
        isNull(leaveEntitlements.deletedAt),
        isNull(leaveEntitlements.purgedAt),
      ),
    );
  return rows[0]?.total ?? "0";
}

/** `Σ adjustments.amount` for one key where reason is
 *  'carryover-expiry' — the SIGNED posted half of §4.6's term (the
 *  sweep's rows are negative; `expiryUnpostedQuanta` takes |·|). */
export async function sumCarryoverExpiryAdjustments(
  tx: BusinessTx,
  key: LeaveBalanceKey,
): Promise<string> {
  const rows = await tx
    .select({
      total: sql<string>`coalesce(sum(${leaveAdjustments.amount}), 0)`,
    })
    .from(leaveAdjustments)
    .where(
      and(
        eq(leaveAdjustments.employeeId, key.employeeId),
        eq(leaveAdjustments.leaveTypeId, key.leaveTypeId),
        eq(leaveAdjustments.period, key.period),
        eq(leaveAdjustments.reason, LEAVE_ADJUSTMENT_REASON_CARRYOVER_EXPIRY),
        isNull(leaveAdjustments.deletedAt),
        isNull(leaveAdjustments.purgedAt),
      ),
    );
  return rows[0]?.total ?? "0";
}

/** `Σ adjustments.amount` for one key where reason is 'carryover' —
 *  the rollover debit half of the carry (the sweep's rows are
 *  negative; callers take |·| to restore the closing period's
 *  pre-carry residue when re-deriving the carry target). */
export async function sumCarryoverDebits(
  tx: BusinessTx,
  key: LeaveBalanceKey,
): Promise<string> {
  const rows = await tx
    .select({
      total: sql<string>`coalesce(sum(${leaveAdjustments.amount}), 0)`,
    })
    .from(leaveAdjustments)
    .where(
      and(
        eq(leaveAdjustments.employeeId, key.employeeId),
        eq(leaveAdjustments.leaveTypeId, key.leaveTypeId),
        eq(leaveAdjustments.period, key.period),
        eq(leaveAdjustments.reason, LEAVE_ADJUSTMENT_REASON_CARRYOVER),
        isNull(leaveAdjustments.deletedAt),
        isNull(leaveAdjustments.purgedAt),
      ),
    );
  return rows[0]?.total ?? "0";
}

/** The map key shared by the grouped Σ reads — `${typeId}|${period}`. */
export function leaveLedgerKeyId(k: {
  leaveTypeId: string;
  period: string;
}): string {
  return `${k.leaveTypeId}|${k.period}`;
}

function keyTupleOr(
  cols: { leaveTypeId: Column; period: Column },
  keys: { leaveTypeId: string; period: string }[],
): SQL | undefined {
  return or(
    ...keys.map((k) =>
      and(eq(cols.leaveTypeId, k.leaveTypeId), eq(cols.period, k.period)),
    ),
  );
}

/** The batched `Σ carried_over` — grouped by `(leave_type_id, period)`
 *  over the page's expiring keys; map key `${leaveTypeId}|${period}`. */
export async function sumLeaveCarriedOverByPeriods(
  tx: BusinessTx,
  employeeId: string,
  keys: { leaveTypeId: string; period: string }[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (keys.length === 0) return out;
  const rows = await tx
    .select({
      leaveTypeId: leaveEntitlements.leaveTypeId,
      period: leaveEntitlements.period,
      total: sql<string>`coalesce(sum(${leaveEntitlements.carriedOver}), 0)`,
    })
    .from(leaveEntitlements)
    .where(
      and(
        eq(leaveEntitlements.employeeId, employeeId),
        isNull(leaveEntitlements.deletedAt),
        isNull(leaveEntitlements.purgedAt),
        keyTupleOr(leaveEntitlements, keys),
      ),
    )
    .groupBy(leaveEntitlements.leaveTypeId, leaveEntitlements.period);
  for (const r of rows) out.set(leaveLedgerKeyId(r), r.total);
  return out;
}

/** The batched `Σ 'carryover-expiry' adjustments` — same shape. */
export async function sumCarryoverExpiryByPeriods(
  tx: BusinessTx,
  employeeId: string,
  keys: { leaveTypeId: string; period: string }[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (keys.length === 0) return out;
  const rows = await tx
    .select({
      leaveTypeId: leaveAdjustments.leaveTypeId,
      period: leaveAdjustments.period,
      total: sql<string>`coalesce(sum(${leaveAdjustments.amount}), 0)`,
    })
    .from(leaveAdjustments)
    .where(
      and(
        eq(leaveAdjustments.employeeId, employeeId),
        eq(leaveAdjustments.reason, LEAVE_ADJUSTMENT_REASON_CARRYOVER_EXPIRY),
        isNull(leaveAdjustments.deletedAt),
        isNull(leaveAdjustments.purgedAt),
        keyTupleOr(leaveAdjustments, keys),
      ),
    )
    .groupBy(leaveAdjustments.leaveTypeId, leaveAdjustments.period);
  for (const r of rows) out.set(leaveLedgerKeyId(r), r.total);
  return out;
}

/** Type rows for a page's distinct `leave_type_id` set — the `unit`
 *  lookup the derivation's quantum conversion needs (a referenced
 *  type's unit is frozen — the live row IS the balance's
 *  denomination). */
export async function listLeaveTypesByIds(
  tx: BusinessTx,
  ids: string[],
): Promise<LeaveTypeRow[]> {
  if (ids.length === 0) return [];
  return tx.select().from(leaveTypes).where(inArray(leaveTypes.id, ids));
}

// ── P3-T6 sweep reads — tenant-wide enumerations + the posted Σ ─────

/** §4.2's `Σ posted` for the accrual delta — the NON-CARRY component
 *  `Σ (amount − coalesce(carried_over, 0))`: a carry-in entitlement's
 *  `carriedOver` is "of this amount, how much is carry-in" (§4.4), so
 *  it must not count as already-posted ACCRUAL (a carried residue
 *  would otherwise swallow the new period's accrual — the marker
 *  "never double-counts" in both directions). */
export async function sumLeaveAccruedEntitlements(
  tx: BusinessTx,
  key: LeaveBalanceKey,
): Promise<string> {
  const rows = await tx
    .select({
      total: sql<string>`coalesce(sum(${leaveEntitlements.amount} - coalesce(${leaveEntitlements.carriedOver}, 0)), 0)`,
    })
    .from(leaveEntitlements)
    .where(
      and(
        eq(leaveEntitlements.employeeId, key.employeeId),
        eq(leaveEntitlements.leaveTypeId, key.leaveTypeId),
        eq(leaveEntitlements.period, key.period),
        isNull(leaveEntitlements.deletedAt),
        isNull(leaveEntitlements.purgedAt),
      ),
    );
  return rows[0]?.total ?? "0";
}

/** §4.4 — every LIVE balance row for one `(employee, type)` pair,
 *  period-ascending — the rollover's closing-period chain walks this
 *  in order (each closing period carries into its successor). */
export async function listLeaveBalancesForPair(
  tx: BusinessTx,
  employeeId: string,
  leaveTypeId: string,
): Promise<LeaveBalanceRow[]> {
  return tx
    .select()
    .from(leaveBalances)
    .where(
      and(
        eq(leaveBalances.employeeId, employeeId),
        eq(leaveBalances.leaveTypeId, leaveTypeId),
        isNull(leaveBalances.deletedAt),
        isNull(leaveBalances.purgedAt),
      ),
    )
    .orderBy(asc(leaveBalances.period));
}

/** §4.4 — the rollover sweep's enumeration: ALL live balance rows
 *  tenant-wide, `(employee, type, period)`-ordered. The sweep
 *  re-derives each employee's current period in their own business
 *  date inside the item tx — this set is the conservative candidate
 *  superset (a stored period can only close under that employee's
 *  own `today`). */
export async function listLeaveBalancesSweep(
  tx: BusinessTx,
): Promise<LeaveBalanceRow[]> {
  return tx
    .select()
    .from(leaveBalances)
    .where(and(isNull(leaveBalances.deletedAt), isNull(leaveBalances.purgedAt)))
    .orderBy(
      asc(leaveBalances.employeeId),
      asc(leaveBalances.leaveTypeId),
      asc(leaveBalances.period),
    );
}

export type LeaveBalanceWithCarryRow = LeaveBalanceRow & {
  /** `Σ entitlements.carried_over` for the key — the §4.5 residue
   *  numerator (> 0 by the HAVING). */
  carriedOver: string;
};

/** §4.5 — live balances whose period holds carry-in residue
 *  (`Σ carried_over > 0`): the expiry sweep's work set. The carried
 *  Σ rides the row so the item tx skips a second read for the common
 *  converged case. */
export async function listLeaveBalancesWithCarry(
  tx: BusinessTx,
): Promise<LeaveBalanceWithCarryRow[]> {
  const rows = await tx
    .select({
      ...getTableColumns(leaveBalances),
      carriedOver: sql<string>`coalesce(sum(${leaveEntitlements.carriedOver}), 0)`,
    })
    .from(leaveBalances)
    .innerJoin(
      leaveEntitlements,
      and(
        eq(leaveEntitlements.employeeId, leaveBalances.employeeId),
        eq(leaveEntitlements.leaveTypeId, leaveBalances.leaveTypeId),
        eq(leaveEntitlements.period, leaveBalances.period),
        isNull(leaveEntitlements.deletedAt),
        isNull(leaveEntitlements.purgedAt),
      ),
    )
    .where(and(isNull(leaveBalances.deletedAt), isNull(leaveBalances.purgedAt)))
    .groupBy(leaveBalances.tenantId, leaveBalances.id)
    .having(sql`coalesce(sum(${leaveEntitlements.carriedOver}), 0) > 0`)
    .orderBy(
      asc(leaveBalances.employeeId),
      asc(leaveBalances.leaveTypeId),
      asc(leaveBalances.period),
    );
  return rows;
}
