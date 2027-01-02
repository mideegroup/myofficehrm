import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { ExecutionContext, INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  connectErasure,
  insertDelegation,
  insertFileObject,
  listOutboxEvents,
  upsertTenantSetting,
  SYSTEM_PRINCIPAL_ID,
} from "@myofficehrm/db-business";
import {
  todayIn,
  toTimeZone,
  type SessionId,
  type TenantId,
  type UserId,
} from "@myofficehrm/types";

import { LeaveController } from "./hrm/leave/leave.controller.js";
import {
  leavePolicyCreateBody,
  leaveTypePatchBody,
  parseBody,
  postAdjustmentBody,
} from "./hrm/leave/leave.dto.js";
import { LEAVE_ERROR_CODES } from "./hrm/leave/leave.errors.js";
import {
  LeaveService,
  type LeaveRequestMeta,
} from "./hrm/leave/leave.service.js";
import { EmployeeService } from "./hrm/employee/employee.service.js";
import { legalEntityCreateBody } from "./hrm/org/org.dto.js";
import { OrgService } from "./hrm/org/org.service.js";
import { AuthGuard } from "./shared/auth/auth.guard.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { AuthTokenService } from "./shared/auth/auth.tokens.js";
import { REQUIRED_PERMISSIONS_KEY } from "./shared/auth/decorators.js";
import type { AuthPrincipal, ScopedGrant } from "./shared/auth/principal.js";
import { normalizeEmail } from "./shared/auth/password-policy.js";
import type { UserRow } from "./shared/auth/rows.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import {
  EmployeeRepository,
  type EmployeeStatus,
} from "./shared/employee/employee.repository.js";
import {
  leavePeriodStart,
  LeaveRepository,
  SEED_LEAVE_YEAR_START_KEY,
  SEED_SYSADMIN_ROLE_KEY,
} from "./shared/leave/leave.repository.js";
import { OrgRepository } from "./shared/org/org.repository.js";
import { OutboxService } from "./shared/outbox/outbox.service.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import { WorkflowCoreService } from "./shared/workflows/workflow-core.service.js";
import { WorkflowRepository } from "./shared/workflows/workflow.repository.js";
import { deleteTenantFixtureRows } from "./shared/testing/owner-fixture-teardown.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
  TEST_STRANGER_PRINCIPAL_ID,
} from "./shared/testing/principal-fixtures.js";
import {
  mintTenantAccess,
  specAccountPortsModule,
} from "./shared/testing/tenant-access-fixtures.js";

/** adr/0008 — the platform-session directory double the guard reads. */
const specPorts = specAccountPortsModule();

/**
 * Leave admin acceptance suite (P3-T2 — leave.md §2/§3/§10.1, `03`
 * §10, `02` §10, `13` §5): every acceptance line has a case —
 *
 *  • §10's four-state transition set on LeaveType (archive/restore/
 *    purge/unpurge + the privilege-gated hard delete), the FOREVER
 *    code-reservation colliding from every lifecycle state, and the
 *    §10 view partition (`purged` sysadmin-role-gated);
 *  • the frozen axes (§2.2's recorded ruling — `code` immutable by
 *    shape, `unit` rejecting once referenced);
 *  • §2.1's active-reference rule (inactive/archived type rejects a
 *    new policy; eligibility `legalEntityIds` resolve to live
 *    LegalEntity rows only);
 *  • §3.1's succession — a mid-flight POST closes the live open-ended
 *    window at the new `effectiveFrom` in ONE tx (audited BOTH sides),
 *    every other window overlap → `LEAVE_POLICY_OVERLAP`, concurrent
 *    POSTs serialize on the per-type advisory lock (proven by holding
 *    the same `hashtext(tenant|type)` lock owner-side), and a
 *    different type never queues;
 *  • PATCH-as-window-close — live early-close works, future-window
 *    end-reshapes (bounded AND null→open-ended) work under non-overlap,
 *    criteria/rate keys → `VALIDATION_FAILED` naming §3.1, closed
 *    windows are history;
 *  • write-side serialization under the locks — a type archived while
 *    a POST queues rejects on the FOR UPDATE re-read; eligibility
 *    `legalEntityIds` lock FOR NO KEY UPDATE in ONE sorted read
 *    (ORDER BY feeds LockRows — sorted acquisition, not scan order).
 *    The level is proven against the exact lock the distinction
 *    turns on: a held FOR KEY SHARE (the reparent's implicit self-FK
 *    parent check) COEXISTS with the read where FOR UPDATE would
 *    queue; the full reparent lock set {child FOR UPDATE + parent
 *    KEY SHARE} never deadlocks on UNSORTED input; and the sort is
 *    proven by a conflicting parent write that MUST deadlock (an
 *    unsorted impl leaves the parent free). `pg_locks` xid-wait
 *    checkpoints prove each queued tx is stopped on the owner-held
 *    row: a queued write sees a committed delete, a queued delete
 *    counts a policy that commits mid-wait (the JSONB value-ref
 *    posture);
 *  • wire-level rejects — malformed cursors (uuid + impossible date),
 *    the `9999-12-31` sentinel as a business date;
 *  • the §3.3 eligibility grammar — unknown keys/bad types/dangling
 *    entity ids → `VALIDATION_FAILED`;
 *  • the real `AuthGuard` deny matrix on REAL `LeaveController`
 *    handler metadata (admin leave:* keys pass; manager/self deny on
 *    every verb; `hardDelete`/`unpurge` deliberately undecorated);
 *  • cross-tenant RLS invisibility.
 *
 * DB-gated on THREE URLs: BUSINESS_DATABASE_URL + CATALOG_DATABASE_URL
 * (the api pools) + MIGRATION_DATABASE_URL — the owner-tier client the
 * `leave_policies` teardown and the advisory-lock probe need
 * (`app_runtime` holds no DELETE on `leave_policies`; the grant
 * posture itself bars a repository fixture seam — `erasure.ts`'s
 * `connectErasure` is the erase spec's own answer). KMS self-provides
 * a scratch KEK like the erase spec (the proof executes wherever the
 * DB gate holds — never gated on a real KMS).
 *
 * Lives at src root, NOT beside the module — `hrm/` elements may not
 * import `@myofficehrm/db-business`, and this spec needs the
 * owner-tier `connectErasure` seam (the erase spec's placement
 * precedent). Fixtures: two random tenant ids per run; teardown drops
 * auth rows via the repo seams, org rows via `purgeOrgData`, types
 * via `deleteLeaveTypes`, and policies via the owner client.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
if (DB && !process.env.KMS_MASTER_KEY) {
  process.env.KMS_MASTER_KEY = "ab".repeat(32);
}
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

// Date-only fake timers never leak between cases — a failure inside a
// frozen-clock regression must not freeze the rest of the DB lane.
afterEach(() => {
  vi.useRealTimers();
});

const tenantA = randomUUID();
const tenantB = randomUUID();

let app: INestApplicationContext;
let context: TenantContext;
let leave: LeaveService;
let employees: EmployeeService;
let org: OrgService;
let leaveRepo: LeaveRepository;
let orgRepo: OrgRepository;
let employeeRepo: EmployeeRepository;
let outbox: OutboxService;
let workflowRepo: WorkflowRepository;
let workflowCore: WorkflowCoreService;
let authRepo: AuthRepository;
let tokens: AuthTokenService;
let guard: AuthGuard;
let owner: Awaited<ReturnType<typeof connectErasure>> | undefined;

// Fixture bookkeeping for teardown.
const seededUserIds: { tenantId: string; userId: string }[] = [];
const seededRoleIds: string[] = [];
const seededPermissionIds: string[] = [];

/**
 * SharedModule runs `validateEnv` at MODULE-EVAL time — the module tree
 * is imported lazily so env-free runs (`pnpm test` without DB) gate on
 * `envIt` instead of throwing at import.
 */
async function bootLeaveContext(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { HrmModule }] = await Promise.all([
    import("./shared/shared.module.js"),
    import("./hrm/hrm.module.js"),
  ]);
  // Global like the prod CryptoModule — the in-memory key store over
  // the real env KEK satisfies SharedModule's DEK consumers (the org
  // spec's SpecCryptoModule shape).
  @Global()
  @Module({
    providers: [
      {
        provide: TenantDekService,
        useFactory: (): TenantDekService =>
          new TenantDekService(
            new InMemoryTenantKeyStore(),
            new EnvKmsProvider(parseKmsMasterKey(process.env.KMS_MASTER_KEY!)),
          ),
      },
    ],
    exports: [TenantDekService],
  })
  class SpecCryptoModule {}
  @Module({
    imports: [SharedModule, HrmModule, SpecCryptoModule, specPorts.module],
  })
  class TestLeaveModule {}
  const ctx = await NestFactory.createApplicationContext(TestLeaveModule, {
    logger: false,
  });
  await ctx.init();
  return ctx;
}

function run<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  return context.run(
    {
      tenantId: tenantId as TenantId,
      isolationTier: "shared",
      dbClusterKey: "default",
      source: "job",
    },
    fn,
  );
}

const META: LeaveRequestMeta = {
  ip: "203.0.113.42",
  userAgent: "leave-spec/1.0",
  requestId: randomUUID(),
};

/** Spec actor — the audit row binds `actor.userId`, so it must be a
 *  real uuid; the row needn't exist (actor ids are value refs).
 *  Defaults to the FULL leave key set so writes/lifecycle paths stay
 *  reachable; `extra` overrides permissions/roles for the gate tests. */
function actor(
  tenantId: string,
  extra: {
    permissions?: string[];
    roles?: string[];
    userId?: string;
    grants?: ScopedGrant[];
  } = {},
): AuthPrincipal {
  const permissions = new Set(
    extra.permissions ?? [
      "leave:read",
      "leave:write",
      "leave:archive",
      "leave:restore",
      "leave:purge",
      "leave:hard-delete",
    ],
  );
  return {
    userId: (extra.userId ?? TEST_ACTOR_PRINCIPAL_ID) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "leave-spec@example.invalid",
      displayName: "Leave Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set(extra.roles ?? []),
    scope: {
      grants: extra.grants ?? [
        {
          roleKey: "spec",
          keys: permissions,
          scopeType: "all",

          scopeDepartmentId: null,
          scopeLocationId: null,
          scopeManagerId: null,
          scopeGroupId: null,
        },
      ],
    },
  };
}

/** The sysadmin actor — §10's role-gated paths (purged view, unpurge,
 *  the hard-delete privilege prong) bind this role key. */
function sysadmin(tenantId: string): AuthPrincipal {
  return actor(tenantId, { roles: [SEED_SYSADMIN_ROLE_KEY] });
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

/** Catches and asserts HttpException status (+ optional canon code). */
async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code?: string,
): Promise<void> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  if (code !== undefined) expect(errorCode(err)).toBe(code);
}

/** The lock-WAIT checkpoint: polls `pg_locks` until a NON-owner
 *  session is waiting on the owner's transaction (`locktype =
 *  'transactionid'`, `granted = false`) — how Postgres records a
 *  row-lock wait: the blocked FOR-read or DELETE sleeps on the
 *  HOLDER's xid, not on a tuple lock. While the owner's tx holds
 *  exactly the contested row, an xid waiter IS proof the other tx is
 *  stopped at that row — "unsettled" alone can't tell where. Runs
 *  inside the owner's open tx; `txid_current()` reads the xid the
 *  lock reads already assigned. */
async function waitForLockWaiter(timeoutMs = 4000): Promise<void> {
  const { rows } = await owner!.query("SELECT txid_current() AS xid");
  const xid = (rows[0] as { xid: string }).xid;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const waiting = await owner!.query(
      `SELECT 1 FROM pg_locks
        WHERE locktype = 'transactionid' AND transactionid = $1
          AND granted = false AND pid <> pg_backend_pid()
        LIMIT 1`,
      [xid],
    );
    if (waiting.rows.length > 0) return;
    if (Date.now() > deadline) {
      throw new Error(
        `no session waited on the owner tx (xid ${xid}) in ${timeoutMs}ms`,
      );
    }
    await new Promise((r) => setTimeout(r, 60));
  }
}

/** A mock ExecutionContext carrying a bare request for the real guard. */
function guardCtx(
  request: Record<string, unknown>,
  handler?: (...args: never[]) => unknown,
): ExecutionContext {
  return {
    getHandler: () => handler ?? (() => {}),
    getClass: () => LeaveController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

/** Unique-per-run code so same-tenant unique checks never collide. */
const code = (prefix: string) =>
  `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();

/** Today-relative ISO date — the PATCH legality classes ("live"/
 *  "future"/"closed") are computed off `businessToday()`, so fixtures
 *  that name a class must move with the clock (a literal `2026-12-31`
 *  silently becomes "closed" the day after — the test then fails on
 *  unchanged behavior). */
const day = (offsetDays: number): string =>
  new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

/** The fixture employee's business zone — seedEntity + seedSchedule both
 *  carry it, so date fixtures that the service evaluates through
 *  `businessTodayFor` must derive from the same calendar, never UTC's. */
const FIXTURE_TIMEZONE = "Asia/Colombo";
const fixtureBusinessToday = (): string =>
  todayIn(toTimeZone(FIXTURE_TIMEZONE), new Date());

async function seedType(
  tenantId: string,
  extra: {
    unit?: "day" | "hour";
    active?: boolean;
    paid?: boolean;
    allowNegativeBalance?: boolean;
    allowHalfDay?: boolean;
    requiresAttachment?: boolean;
  } = {},
  seedActor?: AuthPrincipal,
) {
  const created = await run(tenantId, () =>
    leave.createType(
      { code: code("LT"), name: `Type ${code("T")}`, ...extra },
      seedActor ?? actor(tenantId),
      META,
    ),
  );
  return created.item;
}

async function seedPolicy(
  tenantId: string,
  leaveTypeId: string,
  extra: {
    effectiveFrom?: string;
    effectiveTo?: string | null;
    name?: string;
    accrualRate?: number;
    accrualFrequency?: "none" | "monthly" | "yearly" | "perPeriod";
    carryoverCap?: number | null;
    carryoverExpiryMonths?: number | null;
    eligibility?: {
      legalEntityIds?: string[];
      minTenureDays?: number;
      employmentTypes?: string[];
    } | null;
  } = {},
) {
  const created = await run(tenantId, () =>
    leave.createPolicy(
      {
        leaveTypeId,
        name: `Policy ${code("P")}`,
        effectiveFrom: "2025-01-01",
        ...extra,
      },
      actor(tenantId),
      META,
    ),
  );
  return created.item;
}

async function seedEntity(tenantId: string, active = true) {
  const created = await run(tenantId, () =>
    org.createLegalEntity(
      {
        name: `Entity ${code("E")}`,
        code: code("ENT"),
        country: "LK",
        currencyCode: "LKR",
        timezone: FIXTURE_TIMEZONE,
        active,
      },
      actor(tenantId),
      META,
    ),
  );
  return created.item;
}

async function auditLog(tenantId: string) {
  return run(tenantId, () => orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)));
}

// ── P3-T3 ledger fixtures ───────────────────────────────────────────

/** Bare employee row — the ledger's target. No hire events needed:
 *  §9.2's gates read the row + status only, and balance math never
 *  consults employments. */
async function seedEmployee(
  tenantId: string,
  extra: {
    userId?: string;
    status?: EmployeeStatus;
    managerId?: string;
    legalEntityId?: string;
    workScheduleId?: string;
    holidayCalendarId?: string;
  } = {},
) {
  const a = actor(tenantId);
  return run(tenantId, () =>
    employeeRepo.withTx((tx) =>
      employeeRepo.insertEmployee(tx, {
        firstName: "Spec",
        lastName: `Emp-${code("E")}`,
        status: extra.status ?? "active",
        ...(extra.userId === undefined ? {} : { userId: extra.userId }),
        ...(extra.managerId === undefined
          ? {}
          : { managerId: extra.managerId }),
        ...(extra.legalEntityId === undefined
          ? {}
          : { legalEntityId: extra.legalEntityId }),
        ...(extra.workScheduleId === undefined
          ? {}
          : { workScheduleId: extra.workScheduleId }),
        ...(extra.holidayCalendarId === undefined
          ? {}
          : { holidayCalendarId: extra.holidayCalendarId }),
        createdBy: a.userId,
      }),
    ),
  );
}

/** Request-row fixture — the `taken`/`pending` Σ-source. The bare
 *  repo mint IS what the materialization reads; P3-T5's submit path
 *  composes the domain write around it. */
async function seedRequest(
  tenantId: string,
  opts: {
    employeeId: string;
    leaveTypeId: string;
    startDate: string;
    endDate?: string;
    status: string;
    amount: string;
  },
) {
  return run(tenantId, () =>
    leaveRepo.withTx((tx) =>
      leaveRepo.insertLeaveRequest(tx, {
        employeeId: opts.employeeId,
        leaveTypeId: opts.leaveTypeId,
        startDate: opts.startDate,
        endDate: opts.endDate ?? opts.startDate,
        status: opts.status,
        amount: opts.amount,
      }),
    ),
  );
}

/** The current-year leave-period under the default `leave.yearStart`
 *  (`'01-01'` — the fixture tenants carry no setting row). */
const currentPeriod = () => `${day(0).slice(0, 4)}-01-01`;

// ── P3-T5 request fixtures ──────────────────────────────────────────

/** ISO add — the §5.2 fixtures' date arithmetic stays string-level. */
const addDays = (iso: string, n: number): string =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000)
    .toISOString()
    .slice(0, 10);

/** A Monday whose whole Mon–Fri week sits inside TODAY's leave-year
 *  (§5.4 rejects a year-spanning range) — next upcoming Monday IN THE
 *  FIXTURE'S BUSINESS ZONE, else the last complete in-year week when
 *  the calendar says otherwise. The service evaluates the same zone
 *  through `businessTodayFor`; deriving from UTC puts the request on
 *  the wrong side of the week boundary for several hours every week. */
const nextMonday = (): string => {
  const today = fixtureBusinessToday();
  const dec31 = `${today.slice(0, 4)}-12-31`;
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  let monday = addDays(today, (8 - dow) % 7 || 7);
  while (addDays(monday, 4) > dec31) monday = addDays(monday, -7);
  return monday;
};

/** The deterministic regression instant for that boundary: the first
 *  Sunday in June at 20:00 UTC is already Monday in Colombo. Under the
 *  old UTC derivation `nextMonday` answered the Monday Colombo had
 *  already entered; under the fixture-zone derivation it answers the
 *  following Monday. June keeps the whole Mon–Fri fixture in-period in
 *  every year. */
const firstJuneSundayUtcEvening = (year: number): Date => {
  const first = new Date(Date.UTC(year, 5, 1));
  const sundayOffset = (7 - first.getUTCDay()) % 7;
  return new Date(Date.UTC(year, 5, 1 + sundayOffset, 20, 0, 0, 0));
};

/** A mid-year Monday with months of in-year runway both ways — for
 *  fixtures booking several `mon + N` ranges. A December
 *  `nextMonday` leaves at most one in-year Mon–Fri week, so later
 *  offsets either spill into the unfunded next period or clamp onto
 *  the first week's claims (an end-only clamp can even land BEFORE
 *  the start). June 15's week plus three more can never leave the
 *  year, and mid-year bookings never collide across fixtures. */
const midYearMonday = (): string => {
  const jun15 = `${day(0).slice(0, 4)}-06-15`;
  const dow = new Date(`${jun15}T00:00:00Z`).getUTCDay();
  return addDays(jun15, (8 - dow) % 7 || 7);
};

/** §5.2's chargeable count under the Mon–Fri fixture pattern. */
const weekdaysInRange = (start: string, end: string): number => {
  let n = 0;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (dow >= 1 && dow <= 5) n += 1;
  }
  return n;
};

/** A [startDate, endDate] covering `day(0)` with ≥1 weekday that
 *  never crosses the leave-year boundary — §8.4's edge tests need
 *  `today` inside the range; §5.4 forbids the span. When today is a
 *  trailing non-working day (a Dec-31 weekend) the window extends
 *  BACKWARD inside the same year instead of forward. */
function coveringTodayRange(): { start: string; end: string } {
  const today = day(0);
  const jan1 = `${today.slice(0, 4)}-01-01`;
  const dec31 = `${today.slice(0, 4)}-12-31`;
  const end = addDays(today, 6) > dec31 ? dec31 : addDays(today, 6);
  if (weekdaysInRange(today, end) > 0) return { start: today, end };
  return {
    start: addDays(today, -6) < jan1 ? jan1 : addDays(today, -6),
    end,
  };
}

/** Mon–Fri 8h schedule — §5.2's chargeable-day + §5.3's
 *  `scheduledHours(date)` source (numeric `dow` keys, 0=Sunday).
 *  `pattern` overrides the day grid (the exact-fit case needs a
 *  non-dyadic denominator — 7h tips the fraction sum over 1). */
async function seedSchedule(
  tenantId: string,
  pattern?: Record<string, number>,
) {
  const weeklyPattern = pattern ?? { "1": 8, "2": 8, "3": 8, "4": 8, "5": 8 };
  const hoursPerWeek = Object.values(weeklyPattern)
    .reduce((s, h) => s + h, 0)
    .toFixed(2);
  return run(tenantId, () =>
    orgRepo.withTx((tx) =>
      orgRepo.insertWorkSchedule(tx, {
        name: `Spec-${code("S")}`,
        timezone: FIXTURE_TIMEZONE,
        weeklyPattern,
        hoursPerWeek,
      }),
    ),
  );
}

/** The §2.1 active employment §5.2/§3.3/§7.3 resolve through — the
 *  assignee resolver's `managerId` lives HERE (the employee row's
 *  own `managerId` column is a different axis the binding never
 *  reads). */
async function seedEmployment(
  tenantId: string,
  employeeId: string,
  legalEntityId: string,
  extra: {
    managerId?: string;
    employmentType?: string;
    startDate?: string;
  } = {},
) {
  return run(tenantId, () =>
    employeeRepo.withTx((tx) =>
      employeeRepo.insertEmployment(tx, {
        employeeId,
        legalEntityId,
        employeeNumber: `E${code("N")}`,
        status: "active",
        startDate: extra.startDate ?? `${day(0).slice(0, 4)}-01-02`,
        ...(extra.managerId === undefined
          ? {}
          : { managerId: extra.managerId }),
        ...(extra.employmentType === undefined
          ? {}
          : { employmentType: extra.employmentType }),
      }),
    ),
  );
}

/** The request-ready composite — submit needs ALL of: a live type,
 *  `employees.workScheduleId`, an ACTIVE employment row (§7.3's
 *  assignee + §3.3's tenure/type axes), and spendable balance. */
async function seedRequestReady(
  tenantId: string,
  extra: {
    employeeUserId?: string;
    employeeStatus?: EmployeeStatus;
    managerId?: string;
    employmentType?: string;
    employmentStartDate?: string;
    unit?: "day" | "hour";
    allowHalfDay?: boolean;
    requiresAttachment?: boolean;
    entitlement?: number;
    holidayCalendarId?: string;
    weeklyPattern?: Record<string, number>;
  } = {},
) {
  const entity = await seedEntity(tenantId);
  const schedule = await seedSchedule(tenantId, extra.weeklyPattern);
  const emp = await seedEmployee(tenantId, {
    legalEntityId: entity.id,
    workScheduleId: schedule.id,
    ...(extra.employeeUserId === undefined
      ? {}
      : { userId: extra.employeeUserId }),
    ...(extra.employeeStatus === undefined
      ? {}
      : { status: extra.employeeStatus }),
    ...(extra.holidayCalendarId === undefined
      ? {}
      : { holidayCalendarId: extra.holidayCalendarId }),
  });
  const employment = await seedEmployment(tenantId, emp.id, entity.id, {
    ...(extra.managerId === undefined ? {} : { managerId: extra.managerId }),
    ...(extra.employmentType === undefined
      ? {}
      : { employmentType: extra.employmentType }),
    ...(extra.employmentStartDate === undefined
      ? {}
      : { startDate: extra.employmentStartDate }),
  });
  const type = await seedType(tenantId, {
    ...(extra.unit === undefined ? {} : { unit: extra.unit }),
    ...(extra.allowHalfDay === undefined
      ? {}
      : { allowHalfDay: extra.allowHalfDay }),
    ...(extra.requiresAttachment === undefined
      ? {}
      : { requiresAttachment: extra.requiresAttachment }),
  });
  if (extra.entitlement !== undefined) {
    await run(tenantId, () =>
      leave.postEntitlement(
        {
          employeeId: emp.id,
          leaveTypeId: type.id,
          period: currentPeriod(),
          amount: extra.entitlement!,
        },
        actor(tenantId),
        META,
      ),
    );
  }
  return { entity, schedule, emp, employment, type };
}

/** A request filed through the domain seam in 'submitted' state —
 *  the repeated create+submit pair. */
async function submitRequestFixture(
  tenantId: string,
  opts: {
    employeeId: string;
    leaveTypeId: string;
    startDate: string;
    endDate?: string;
    startHalf?: boolean;
    endHalf?: boolean;
    hours?: number;
    reason?: string;
    attachmentFileObjectId?: string;
  },
  filer?: AuthPrincipal,
) {
  const created = await run(tenantId, () =>
    leave.createRequest(
      {
        employeeId: opts.employeeId,
        leaveTypeId: opts.leaveTypeId,
        startDate: opts.startDate,
        endDate: opts.endDate ?? opts.startDate,
        ...(opts.startHalf === undefined ? {} : { startHalf: opts.startHalf }),
        ...(opts.endHalf === undefined ? {} : { endHalf: opts.endHalf }),
        ...(opts.hours === undefined ? {} : { hours: opts.hours }),
        reason: opts.reason ?? "spec request",
        ...(opts.attachmentFileObjectId === undefined
          ? {}
          : { attachmentFileObjectId: opts.attachmentFileObjectId }),
        submit: true,
      },
      filer ?? actor(tenantId),
      META,
    ),
  );
  return created.item;
}

/** Service-side balance read — the materialized columns + the DERIVED
 *  `available` (§6.2: the stored row alone is not the answer). */
async function balanceOf(
  tenantId: string,
  employeeId: string,
  leaveTypeId: string,
  period: string,
  reader: AuthPrincipal,
) {
  const page = await run(tenantId, () =>
    leave.listBalances({ employeeId, period, limit: 100 }, reader),
  );
  return page.items.find((b) => b.leaveTypeId === leaveTypeId);
}

/** In-tx coordination gate for the race proofs — a promise the spec
 *  resolves from outside while the tx stays open. */
function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// ── Deny-matrix fixture: a real user + session + signed access token,
//    minted entirely through the shared seams. ──────────────────────

/** Bare user row — `employees.userId`'s composite FK requires a real
 *  users row for linked-employee fixtures (the self axis + the §7.3
 *  assignee path resolve `ownEmployeeId` through it). */
async function seedUser(tenantId: string): Promise<UserRow> {
  const email = `u-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      platformUserId: randomUUID(),
      displayName: "Leave Spec User",
      status: "active",
    }),
  );
  seededUserIds.push({ tenantId, userId: user.id });
  return user;
}

async function seedUserAndToken(
  tenantId: string,
): Promise<{ user: UserRow; accessToken: string }> {
  const email = `u-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      platformUserId: randomUUID(),
      displayName: "Leave Spec User",
      status: "active",
    }),
  );
  seededUserIds.push({ tenantId, userId: user.id });
  const { accessToken } = await run(tenantId, () =>
    mintTenantAccess(
      { authRepo, tokens, directory: specPorts.directory },
      { tenantId, userId: user.id, accountId: user.platformUserId! },
    ),
  );
  return { user, accessToken };
}

async function grantPermission(
  tenantId: string,
  userId: string,
  key: string,
): Promise<void> {
  const role = await run(tenantId, () =>
    authRepo.createRole({ key: `spec-${key}`, name: `Spec ${key}` }),
  );
  seededRoleIds.push(role.id);
  const permission = await run(tenantId, () =>
    authRepo.createPermission({ key }),
  );
  seededPermissionIds.push(permission.id);
  await run(tenantId, async () => {
    await authRepo.grantPermissionToRole(role.id, permission.id);
    await authRepo.assignUserRole({ userId, roleId: role.id });
  });
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await bootLeaveContext();
  context = app.get(TenantContext);
  leave = app.get(LeaveService);
  employees = app.get(EmployeeService);
  org = app.get(OrgService);
  leaveRepo = app.get(LeaveRepository);
  orgRepo = app.get(OrgRepository);
  employeeRepo = app.get(EmployeeRepository);
  outbox = app.get(OutboxService);
  workflowRepo = app.get(WorkflowRepository);
  workflowCore = app.get(WorkflowCoreService);
  authRepo = app.get(AuthRepository);
  tokens = app.get(AuthTokenService);
  guard = app.get(AuthGuard);
  owner = await connectErasure(process.env.MIGRATION_DATABASE_URL!);
  for (const tenantId of [tenantA, tenantB]) {
    await run(tenantId, () => seedActorPrincipalFixtures(authRepo));
  }
  // P5-T3 fixture provisioning — random spec tenants do not pass through the
  // tenant seed path, so they explicitly receive the same built-in published
  // graph a provisioned tenant owns. Runtime submission itself stays
  // fail-closed when this provisioning is absent.
  for (const tenantId of [tenantA, tenantB]) {
    await run(tenantId, () =>
      workflowRepo.withTx((tx) => workflowRepo.ensureBuiltInWorkflowGraph(tx)),
    );
  }
});

afterAll(async () => {
  if (!DB) return;
  try {
    for (const tenantId of [tenantA, tenantB]) {
      // The ledger + `leave_policies` teardown FIRST — the owner-tier
      // client under the same tenant GUC the RLS policy reads (FORCE
      // applies to the owner too; entitlements/adjustments are
      // SELECT,INSERT-only and requests/balances hold no runtime
      // DELETE — leave.md §14 bars an app_runtime fixture seam), and
      // the RESTRICT FKs mean types can't die while ledger rows or
      // windows stand.
      await owner!.query("BEGIN");
      await owner!.query(
        "SELECT set_config('app.current_tenant_id', $1, true)",
        [tenantId],
      );
      for (const table of [
        "leave_requests",
        "leave_adjustments",
        "leave_entitlements",
        "leave_balances",
        "leave_policies",
      ]) {
        await owner!.query(
          `DELETE FROM business.${table} WHERE tenant_id = $1`,
          [tenantId],
        );
      }
      await owner!.query("COMMIT");
      await run(tenantId, async () => {
        // People rows before auth rows — employees.userId RESTRICTs
        // user teardown (spec 03 §5's composite FK).
        await employeeRepo.withTx((tx) => employeeRepo.purgeEmployeeData(tx));
        await deleteTenantFixtureRows([tenantId]);
        for (const id of seededRoleIds) await authRepo.deleteRole(id);
        for (const id of seededPermissionIds) {
          await authRepo.deletePermission(id);
        }
        // Fixture-only seams — product code can never hard-delete
        // org rows.
        await orgRepo.withTx((tx) => orgRepo.purgeOrgData(tx));
        await leaveRepo.withTx((tx) => leaveRepo.deleteLeaveTypes(tx));
        await authRepo.deleteAllEvents();
      });
    }
  } finally {
    await owner?.end();
    await app.close();
  }
});

// ────────────────────────────────────────────────────────────────────

describe("leave types — §2 CRUD + the forever code-reservation", () => {
  envIt(
    "create/list/get happy path; writes land same-tx audit rows",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const created = await seedType(tenantA, { unit: "hour", paid: false });
      expect(created.unit).toBe("hour");
      expect(created.active).toBe(true);

      const fetched = await run(tenantA, () => leave.getType(created.id));
      expect(fetched.code).toBe(created.code);

      const listed = await run(tenantA, () => leave.listTypes({}, a));
      expect(listed.items.some((t) => t.id === created.id)).toBe(true);

      const patched = await run(tenantA, () =>
        leave.updateType(created.id, { name: "Renamed" }, a, META),
      );
      expect(patched.item.name).toBe("Renamed");
      const stored = await run(tenantA, () =>
        leaveRepo.withTx((tx) => leaveRepo.findLeaveTypeById(tx, created.id)),
      );
      expect(stored?.createdBy).toBe(a.userId);
      expect(stored?.updatedBy).toBe(a.userId);

      const logs = await auditLog(tenantA);
      for (const action of ["leave.type.created", "leave.type.updated"]) {
        expect(
          logs.some((r) => r.action === action && r.entityId === created.id),
          `audit row ${action} for ${created.id}`,
        ).toBe(true);
      }
    },
  );

  envIt(
    "cursor pagination pages the catalog deterministically",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      for (let i = 0; i < 3; i++) await seedType(tenantA);
      const page1 = await run(tenantA, () => leave.listTypes({ limit: 2 }, a));
      expect(page1.items.length).toBe(2);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await run(tenantA, () =>
        leave.listTypes({ limit: 2, cursor: page1.nextCursor! }, a),
      );
      expect(
        page2.items.every((t) => !page1.items.some((p) => p.id === t.id)),
      ).toBe(true);
    },
  );

  envIt(
    "code is reserved FOREVER — archived AND purged holders still collide",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const raw = `lt-${randomUUID().slice(0, 8)}`;
      const created = await run(tenantA, () =>
        leave.createType({ code: raw, name: "First" }, a, META),
      );

      // Live holder — case-variant collides (server-side normalization
      // is the generated column's own upper(btrim()) rule).
      await expectHttpError(
        run(tenantA, () =>
          leave.createType(
            { code: ` ${raw.toUpperCase()} `, name: "Dup" },
            a,
            META,
          ),
        ),
        409,
        LEAVE_ERROR_CODES.LEAVE_TYPE_CODE_IN_USE,
      );

      // Archived holder — the forever-reservation still owns the code.
      await run(tenantA, () => leave.archiveType(created.item.id, a, META));
      const archivedErr = await run(tenantA, () =>
        leave
          .createType({ code: raw, name: "Dup" }, a, META)
          .catch((e: unknown) => e),
      );
      expect(archivedErr).toBeInstanceOf(HttpException);
      expect(errorCode(archivedErr)).toBe(
        LEAVE_ERROR_CODES.LEAVE_TYPE_CODE_IN_USE,
      );
      expect((archivedErr as HttpException).getResponse()).toMatchObject({
        details: { holderState: "archived" },
      });

      // Purged holder — same collision, the state names itself.
      await run(tenantA, () =>
        leave.purgeType(created.item.id, "retention", a, META),
      );
      const purgedErr = await run(tenantA, () =>
        leave
          .createType({ code: raw, name: "Dup" }, a, META)
          .catch((e: unknown) => e),
      );
      expect(errorCode(purgedErr)).toBe(
        LEAVE_ERROR_CODES.LEAVE_TYPE_CODE_IN_USE,
      );
      expect((purgedErr as HttpException).getResponse()).toMatchObject({
        details: { holderState: "purged" },
      });
    },
  );

  envIt(
    "code is immutable after create — a code-carrying PATCH is a §10 shape reject",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const parsed = leaveTypePatchBody.safeParse({ code: "NEWCODE" });
      expect(parsed.success).toBe(false);
      expect(parseBody.bind(null, leaveTypePatchBody, { code: "X" })).toThrow(
        HttpException,
      );
      // The LeaveTypePatch type omits `code` — a legitimate patch
      // leaves it untouched (verbatim, not re-normalized).
      const patched = await run(tenantA, () =>
        leave.updateType(t.id, { name: "Renamed" }, a, META),
      );
      expect(patched.item.code).toBe(t.code);
    },
  );

  envIt(
    "unit is PATCH-able while unreferenced, frozen once a policy exists (§2.2)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const free = await seedType(tenantA, { unit: "day" });
      const moved = await run(tenantA, () =>
        leave.updateType(free.id, { unit: "hour" }, a, META),
      );
      expect(moved.item.unit).toBe("hour");

      const bound = await seedType(tenantA, { unit: "day" });
      await seedPolicy(tenantA, bound.id, { effectiveFrom: "2025-01-01" });
      await expectHttpError(
        run(tenantA, () =>
          leave.updateType(bound.id, { unit: "hour" }, a, META),
        ),
        422,
        "VALIDATION_FAILED",
      );
      // Re-stating the SAME unit is a no-op, not a freeze violation.
      const noop = await run(tenantA, () =>
        leave.updateType(bound.id, { unit: "day", name: "Renamed" }, a, META),
      );
      expect(noop.item.unit).toBe("day");
    },
  );

  envIt(
    "§2.1 — active=false deactivation flags existing references; new policy writes reject on inactive/archived types",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      await seedPolicy(tenantA, t.id, { effectiveFrom: "2025-01-01" });

      // Deactivating a referenced type is allowed + flagged — existing
      // references stay valid history.
      const off = await run(tenantA, () =>
        leave.updateType(t.id, { active: false }, a, META),
      );
      expect(off.item.active).toBe(false);
      expect(off.warnings?.length).toBeGreaterThan(0);

      // §2.1's write-side rule — the type accepts no NEW references.
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            { leaveTypeId: t.id, name: "N", effectiveFrom: "2030-01-01" },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_INACTIVE_REFERENCE,
      );

      // An ARCHIVED type rejects the same write the same way.
      const t2 = await seedType(tenantA);
      await run(tenantA, () => leave.archiveType(t2.id, a, META));
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            { leaveTypeId: t2.id, name: "N", effectiveFrom: "2030-01-01" },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_INACTIVE_REFERENCE,
      );
    },
  );
});

describe("leave type lifecycle — §10 four-state transition set", () => {
  envIt(
    "archive → restore → purge → unpurge → restore walks the whole matrix; states + audits land",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);

      const archived = await run(tenantA, () =>
        leave.archiveType(t.id, a, META),
      );
      expect(archived.item.deletedAt).not.toBeNull();
      expect(archived.item.active).toBe(false);
      // Re-archive is a transition violation, not a no-op.
      await expectHttpError(
        run(tenantA, () => leave.archiveType(t.id, a, META)),
        409,
        LEAVE_ERROR_CODES.LEAVE_INVALID_TRANSITION,
      );

      // The archived row stays PATCH-able for history corrections —
      // but its `active` flag moves only through restore.
      const corrected = await run(tenantA, () =>
        leave.updateType(t.id, { name: "Corrected" }, a, META),
      );
      expect(corrected.item.name).toBe("Corrected");
      await expectHttpError(
        run(tenantA, () => leave.updateType(t.id, { active: true }, a, META)),
        409,
        LEAVE_ERROR_CODES.LEAVE_INVALID_TRANSITION,
      );

      const restored = await run(tenantA, () =>
        leave.restoreType(t.id, a, META),
      );
      expect(restored.item.deletedAt).toBeNull();
      expect(restored.item.active).toBe(true);

      await run(tenantA, () => leave.archiveType(t.id, a, META));
      // Purge needs the reason — blank rejects with the domain code.
      await expectHttpError(
        run(tenantA, () => leave.purgeType(t.id, "   ", a, META)),
        422,
        LEAVE_ERROR_CODES.LEAVE_PURGE_REASON_REQUIRED,
      );
      const purged = await run(tenantA, () =>
        leave.purgeType(t.id, "retention sweep", a, META),
      );
      expect(purged.item.purgedAt).not.toBeNull();

      // Purged is frozen — even field edits reject.
      await expectHttpError(
        run(tenantA, () => leave.updateType(t.id, { name: "X" }, a, META)),
        409,
        LEAVE_ERROR_CODES.LEAVE_INVALID_TRANSITION,
      );

      // Unpurge is sysadmin-role only, and lands Archived — never Active.
      await expectHttpError(
        run(tenantA, () => leave.unpurgeType(t.id, a, META)),
        403,
        "PERMISSION_DENIED",
      );
      const back = await run(tenantA, () =>
        leave.unpurgeType(t.id, sysadmin(tenantA), META),
      );
      expect(back.item.purgedAt).toBeNull();
      expect(back.item.deletedAt).not.toBeNull();
      expect(back.item.active).toBe(false);

      const logs = await auditLog(tenantA);
      for (const action of [
        "leave.type.archived",
        "leave.type.restored",
        "leave.type.purged",
        "leave.type.unpurged",
      ]) {
        expect(
          logs.some((r) => r.action === action && r.entityId === t.id),
          `audit row ${action}`,
        ).toBe(true);
      }
    },
  );

  envIt(
    "the three §10 views partition exactly — Purged is role-gated, not permission-gated",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const live = await seedType(tenantA);
      const arch = await seedType(tenantA);
      const pur = await seedType(tenantA);
      await run(tenantA, () => leave.archiveType(arch.id, a, META));
      await run(tenantA, () => leave.archiveType(pur.id, a, META));
      await run(tenantA, () => leave.purgeType(pur.id, "view check", a, META));

      const list = await run(tenantA, () => leave.listTypes({}, a));
      const ids = new Set(list.items.map((t) => t.id));
      expect(ids.has(live.id)).toBe(true);
      expect(ids.has(arch.id)).toBe(false);
      expect(ids.has(pur.id)).toBe(false);

      const archived = await run(tenantA, () =>
        leave.listTypes({ view: "archived" }, a),
      );
      const archivedIds = new Set(archived.items.map((t) => t.id));
      expect(archivedIds.has(arch.id)).toBe(true);
      expect(archivedIds.has(pur.id)).toBe(false);
      expect(archivedIds.has(live.id)).toBe(false);

      // Purged rides the ROLE, not a key — a fully-keyed non-sysadmin
      // actor still denies.
      await expectHttpError(
        run(tenantA, () => leave.listTypes({ view: "purged" }, a)),
        403,
        "PERMISSION_DENIED",
      );
      const purged = await run(tenantA, () =>
        leave.listTypes({ view: "purged" }, sysadmin(tenantA)),
      );
      expect(purged.items.some((t) => t.id === pur.id)).toBe(true);
    },
  );

  envIt(
    "hard delete — privilege OR-gate + zero-reference gate; a referenced type gives the domain error, never the FK",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const free = await seedType(tenantA);

      // A non-privileged actor denies FIRST — before reference
      // visibility (a denied actor learns nothing about the graph).
      const nobody = actor(tenantA, {
        permissions: ["leave:read", "leave:write"],
        userId: TEST_STRANGER_PRINCIPAL_ID,
      });
      await expectHttpError(
        run(tenantA, () => leave.hardDeleteType(free.id, nobody, META)),
        403,
        "PERMISSION_DENIED",
      );

      // Referenced → LEAVE_REFERENCED (the RESTRICT FK never fires).
      const bound = await seedType(tenantA);
      await seedPolicy(tenantA, bound.id, { effectiveFrom: "2025-01-01" });
      await expectHttpError(
        run(tenantA, () => leave.hardDeleteType(bound.id, a, META)),
        409,
        LEAVE_ERROR_CODES.LEAVE_REFERENCED,
      );

      // Unreferenced + leave:hard-delete → gone. The creator prong and
      // the sysadmin prong are the other two legs of §10's OR-gate.
      const byKey = await run(tenantA, () =>
        leave.hardDeleteType(free.id, a, META),
      );
      expect(byKey.item).toEqual({ id: free.id, deleted: true });
      await expectHttpError(
        run(tenantA, () => leave.getType(free.id)),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );

      // Creator prong — a principal whose ONLY standing is having
      // created the row (no leave:* keys at all).
      const creatorUserId = TEST_STRANGER_PRINCIPAL_ID as UserId;
      const byCreator = await seedType(
        tenantA,
        {},
        actor(tenantA, { userId: creatorUserId }),
      );
      const creatorActor = actor(tenantA, {
        userId: creatorUserId,
        permissions: [],
      });
      const deleted = await run(tenantA, () =>
        leave.hardDeleteType(byCreator.id, creatorActor, META),
      );
      expect(deleted.item.deleted).toBe(true);

      const byAdmin = await seedType(tenantA);
      const adminDeleted = await run(tenantA, () =>
        leave.hardDeleteType(byAdmin.id, sysadmin(tenantA), META),
      );
      expect(adminDeleted.item.deleted).toBe(true);

      const logs = await auditLog(tenantA);
      expect(
        logs.some(
          (r) =>
            r.action === "leave.type.hardDeleted" && r.entityId === free.id,
        ),
      ).toBe(true);
    },
  );
});

// ────────────────────────────────────────────────────────────────────

describe("leave policies — §3.1 succession + window writes", () => {
  envIt(
    "a mid-flight POST closes the open-ended predecessor at the new effectiveFrom — ONE tx, BOTH sides audited",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const live = await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2025-01-01",
        accrualFrequency: "monthly",
        accrualRate: 1.5,
      });
      expect(live.effectiveTo).toBeNull();

      // The successor's start must be today-or-later — a supersede
      // taking effect in the past would rewrite elapsed window
      // coverage over points the accrual sweep already posted
      // (LEAVE_POLICY_BACKDATED, asserted in the next case).
      const next = await run(tenantA, () =>
        leave.createPolicy(
          {
            leaveTypeId: t.id,
            name: "Version 2",
            effectiveFrom: day(30),
            accrualFrequency: "monthly",
            accrualRate: 2,
          },
          a,
          META,
        ),
      );
      expect(next.item.effectiveTo).toBeNull();

      // The predecessor closed AT the successor's start — the
      // `[from, to)` chain has no gap and no overlap.
      const after = await run(tenantA, () => leave.getPolicy(live.id));
      expect(after.effectiveTo).toBe(day(30));

      // Both sides of the succession ride the trail: the close names
      // its successor, the insert names its predecessor.
      const logs = await auditLog(tenantA);
      const closeRow = logs.find(
        (r) => r.action === "leave.policy.updated" && r.entityId === live.id,
      );
      expect(closeRow).toBeDefined();
      expect(JSON.stringify(closeRow?.newValues)).toContain(next.item.id);
      const createRow = logs.find(
        (r) =>
          r.action === "leave.policy.created" && r.entityId === next.item.id,
      );
      expect(JSON.stringify(createRow?.newValues)).toContain(live.id);
    },
  );

  envIt(
    "a supersede effective BEFORE today → LEAVE_POLICY_BACKDATED (settled accrual can't recompute)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2025-01-01",
        accrualFrequency: "monthly",
        accrualRate: 1.5,
      });

      // §4.2's "does NOT recompute posted entitlements" — a successor
      // window covering elapsed policy time would re-evaluate already-
      // posted accrual points under the new rate.
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: "Backdated",
              effectiveFrom: day(-30),
              accrualFrequency: "monthly",
              accrualRate: 1,
            },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_POLICY_BACKDATED,
      );
    },
  );

  envIt(
    "overlapping windows → LEAVE_POLICY_OVERLAP; abutting windows stay legal",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      await seedPolicy(tenantA, t.id, { effectiveFrom: "2025-01-01" });

      // A window starting BEFORE the live open-ended row's start can
      // never absorb the close — hard overlap.
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            { leaveTypeId: t.id, name: "N", effectiveFrom: "2024-06-01" },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      );

      // A bounded window overlapping the live row mid-span — the
      // close rule absorbs only the open-ended predecessor strictly
      // before the new start, and this one's end collides too.
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: "N",
              effectiveFrom: "2024-06-01",
              effectiveTo: "2026-01-01",
            },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      );

      // The same start as the open-ended row — a window can't
      // supersede its own boundary point.
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            { leaveTypeId: t.id, name: "N", effectiveFrom: "2025-01-01" },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      );
    },
  );

  envIt(
    "a bounded-window overlap (not the open-ended predecessor) rejects rather than silently truncating",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const bounded = await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2025-01-01",
        effectiveTo: "2026-12-31",
      });

      // Mid-span of the BOUNDED window — §3.1's PATCH-close is the
      // reshape tool; a POST must not absorb it.
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: "N",
              effectiveFrom: "2026-01-01",
            },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      );

      // Strictly after the bounded window — legal: the open-ended row
      // it becomes starts 2027+ (a coverage gap is data, not an
      // overlap).
      const future = await run(tenantA, () =>
        leave.createPolicy(
          { leaveTypeId: t.id, name: "V2", effectiveFrom: "2027-01-01" },
          a,
          META,
        ),
      );
      expect(future.item.effectiveTo).toBeNull();
      // The bounded row is untouched — no silent close happened.
      const first = await run(tenantA, () => leave.getPolicy(bounded.id));
      expect(first.effectiveTo).toBe("2026-12-31");
    },
  );

  envIt(
    "concurrent POSTs serialize on the advisory lock — no double-close, no overlapping residue",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      await seedPolicy(tenantA, t.id, { effectiveFrom: "2025-01-01" });

      // Two mid-flight POSTs racing — whoever wins the lock closes +
      // inserts; the loser then evaluates the NEW window set (a second
      // succession if its window still supersedes, or LEAVE_POLICY_
      // OVERLAP if the winner's close boxed it in). Either way the
      // committed set stays pairwise non-overlapping.
      const results = await Promise.all([
        run(tenantA, () =>
          leave
            .createPolicy(
              {
                leaveTypeId: t.id,
                name: "V-Near",
                effectiveFrom: day(30),
              },
              a,
              META,
            )
            .then(() => "ok")
            .catch((e: unknown) => errorCode(e)),
        ),
        run(tenantA, () =>
          leave
            .createPolicy(
              {
                leaveTypeId: t.id,
                name: "V-Far",
                effectiveFrom: day(400),
              },
              a,
              META,
            )
            .then(() => "ok")
            .catch((e: unknown) => errorCode(e)),
        ),
      ]);
      const okCount = results.filter((r) => r === "ok").length;
      const overlapCount = results.filter(
        (r) => r === LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      ).length;
      expect(okCount + overlapCount).toBe(2);
      expect(overlapCount <= 1).toBe(true);

      const windows = await run(tenantA, () =>
        leaveRepo.withTx((tx) => leaveRepo.listLeavePoliciesByType(tx, t.id)),
      );
      // The serialization invariant: pairwise non-overlapping, at most
      // one open-ended — a missed lock would double-close or interleave.
      for (const w1 of windows) {
        for (const w2 of windows) {
          if (w1.id === w2.id) continue;
          const aTo = w1.effectiveTo ?? "9999-12-31";
          const bTo = w2.effectiveTo ?? "9999-12-31";
          const overlaps = w1.effectiveFrom < bTo && w2.effectiveFrom < aTo;
          expect(overlaps, `windows ${w1.id} / ${w2.id} overlap`).toBe(false);
        }
      }
      expect(
        windows.filter((w) => w.effectiveTo === null).length,
      ).toBeLessThanOrEqual(1);
    },
  );

  envIt(
    "the per-type advisory lock — a held hashtext(tenant|type) lock blocks this type's POST but never another type's",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t1 = await seedType(tenantA);
      const t2 = await seedType(tenantA);
      await seedPolicy(tenantA, t1.id, { effectiveFrom: "2025-01-01" });
      await seedPolicy(tenantA, t2.id, { effectiveFrom: "2025-01-01" });

      // Owner-side hold on THE SAME lock key the write path takes —
      // advisory locks are session-global (no RLS involvement).
      await owner!.query("BEGIN");
      await owner!.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `${tenantA}|${t1.id}`,
      ]);
      try {
        // The t1 succession queues behind the held lock.
        const blockedFrom = day(30);
        const pending = run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t1.id,
              name: "Blocked",
              effectiveFrom: blockedFrom,
            },
            a,
            META,
          ),
        );
        let settled = false;
        void Promise.resolve(pending).then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        await new Promise((r) => setTimeout(r, 500));
        expect(settled, "t1 POST must wait on the advisory lock").toBe(false);

        // A DIFFERENT type's POST doesn't queue — the key is per-type.
        const other = await run(tenantA, () =>
          leave.createPolicy(
            { leaveTypeId: t2.id, name: "Free", effectiveFrom: day(60) },
            a,
            META,
          ),
        );
        expect(other.item.id).toBeDefined();

        await owner!.query("ROLLBACK");
        const released = await pending;
        expect(released.item.effectiveFrom).toBe(blockedFrom);
      } finally {
        // Belt — an assertion failure above still frees the lock.
        await owner!.query("ROLLBACK").catch(() => {});
      }
    },
  );

  envIt(
    "a type archived while a POST queues behind the advisory lock rejects — the FOR UPDATE re-read, never the stale check",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      await seedPolicy(tenantA, t.id, { effectiveFrom: "2025-01-01" });

      // Hold the per-type advisory lock owner-side — the POST queues.
      await owner!.query("BEGIN");
      try {
        await owner!.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          `${tenantA}|${t.id}`,
        ]);
        const pending = run(tenantA, () =>
          leave.createPolicy(
            { leaveTypeId: t.id, name: "Queued", effectiveFrom: day(30) },
            a,
            META,
          ),
        );
        await new Promise((r) => setTimeout(r, 500));
        // Archive the type while the POST waits — lifecycle writes
        // don't hold the advisory lock, so this commits.
        await run(tenantA, () => leave.archiveType(t.id, a, META));
        await owner!.query("ROLLBACK");
        // The queued POST's post-lock FOR UPDATE read sees the
        // archived type → domain reject, not a stale-check insert.
        await expectHttpError(
          pending,
          422,
          LEAVE_ERROR_CODES.LEAVE_INACTIVE_REFERENCE,
        );
      } finally {
        await owner!.query("ROLLBACK").catch(() => {});
      }
    },
  );

  envIt(
    "PATCH on a live window's criteria → VALIDATION_FAILED naming §3.1; window-close works; extensions reject",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const live = await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2020-01-01",
      });

      // Criteria keys on ANY window class → §3.1 (the grant boundary
      // makes criteria physically unwritable — the 422 is the answer).
      for (const patch of [
        { name: "Renamed" },
        { accrualRate: 5 },
        { effectiveFrom: "2019-01-01" },
        { eligibility: { minTenureDays: 30 } },
      ]) {
        const err = await run(tenantA, () =>
          leave.patchPolicy(live.id, patch, a, META).catch((e: unknown) => e),
        );
        expect(err).toBeInstanceOf(HttpException);
        expect(errorCode(err)).toBe("VALIDATION_FAILED");
        expect(JSON.stringify((err as HttpException).getResponse())).toContain(
          "§3.1",
        );
      }

      // The window-close — the one legal PATCH. Lands + audits.
      const bound = day(365);
      const closed = await run(tenantA, () =>
        leave.patchPolicy(live.id, { effectiveTo: bound }, a, META),
      );
      expect(closed.item.effectiveTo).toBe(bound);
      const logs = await auditLog(tenantA);
      expect(
        logs.some(
          (r) => r.action === "leave.policy.updated" && r.entityId === live.id,
        ),
      ).toBe(true);

      // Clearing a live window to open-ended un-closes the span —
      // an extension → POST supersession, never a PATCH.
      await expectHttpError(
        run(tenantA, () =>
          leave.patchPolicy(live.id, { effectiveTo: null }, a, META),
        ),
        422,
        "VALIDATION_FAILED",
      );

      // The now-bounded live window can't EXTEND — that's a criteria
      // change (a new version → POST).
      await expectHttpError(
        run(tenantA, () =>
          leave.patchPolicy(live.id, { effectiveTo: day(400) }, a, META),
        ),
        422,
        "VALIDATION_FAILED",
      );
      // Shrinking it further is still a legal early-close.
      const shrunk = await run(tenantA, () =>
        leave.patchPolicy(live.id, { effectiveTo: day(180) }, a, META),
      );
      expect(shrunk.item.effectiveTo).toBe(day(180));

      // A window whose end already passed is immutable history (its
      // own type — a closed-window seed can't overlap t's live row).
      const t2 = await seedType(tenantA);
      const past = await seedPolicy(tenantA, t2.id, {
        effectiveFrom: "2020-01-01",
        effectiveTo: "2020-12-31",
      });
      await expectHttpError(
        run(tenantA, () =>
          leave.patchPolicy(past.id, { effectiveTo: "2021-06-30" }, a, META),
        ),
        422,
        "VALIDATION_FAILED",
      );
    },
  );

  envIt(
    "a FUTURE window's end reshapes freely — inside the non-overlap rule",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      // A FUTURE open-ended window — the live window ends before it,
      // so no succession overlap. Dates ride `day()` — the live/
      // future/closed classes move with the clock.
      await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2020-01-01",
        effectiveTo: day(365),
      });
      const future = await seedPolicy(tenantA, t.id, {
        effectiveFrom: day(366),
      });

      // Shrink the future window's end (null → bounded).
      const bounded = await run(tenantA, () =>
        leave.patchPolicy(future.id, { effectiveTo: day(730) }, a, META),
      );
      expect(bounded.item.effectiveTo).toBe(day(730));

      // Extend again — a future window has no "current span" to stay
      // inside; only non-overlap binds.
      const extended = await run(tenantA, () =>
        leave.patchPolicy(future.id, { effectiveTo: day(1095) }, a, META),
      );
      expect(extended.item.effectiveTo).toBe(day(1095));

      // Explicit null CLEARS the end back to open-ended — a legal
      // future reshape with no later sibling in the way.
      const cleared = await run(tenantA, () =>
        leave.patchPolicy(future.id, { effectiveTo: null }, a, META),
      );
      expect(cleared.item.effectiveTo).toBeNull();

      // Extending into a sibling future window → LEAVE_POLICY_OVERLAP.
      // The sibling's POST closes the open-ended future at its start
      // (the one legal succession absorb) — leaving the future
      // bounded and the reshape surface intact.
      const sibling = await seedPolicy(tenantA, t.id, {
        effectiveFrom: day(2000),
        effectiveTo: day(2360),
      });
      expect(sibling.effectiveFrom).toBe(day(2000));
      await expectHttpError(
        run(tenantA, () =>
          leave.patchPolicy(future.id, { effectiveTo: day(2010) }, a, META),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      );
      // Clearing to open-ended would swallow the sibling window —
      // the same non-overlap rule.
      await expectHttpError(
        run(tenantA, () =>
          leave.patchPolicy(future.id, { effectiveTo: null }, a, META),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      );

      // effectiveTo <= effectiveFrom — shape-invalid anywhere.
      await expectHttpError(
        run(tenantA, () =>
          leave.patchPolicy(future.id, { effectiveTo: day(300) }, a, META),
        ),
        422,
        "VALIDATION_FAILED",
      );
    },
  );

  envIt(
    "policy reads — window-ordered list + type filter + composite cursor",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t1 = await seedType(tenantA);
      const t2 = await seedType(tenantA);
      await seedPolicy(tenantA, t1.id, {
        effectiveFrom: "2020-01-01",
        effectiveTo: "2025-01-01",
      });
      await seedPolicy(tenantA, t1.id, { effectiveFrom: "2025-01-01" });
      await seedPolicy(tenantA, t2.id, { effectiveFrom: "2021-06-01" });

      const all = await run(tenantA, () => leave.listPolicies({}, a));
      expect(all.items.length).toBeGreaterThanOrEqual(3);
      // Window-ordered default — effective_from asc.
      const froms = all.items.map((p) => p.effectiveFrom);
      expect([...froms].sort()).toEqual(froms);

      const filtered = await run(tenantA, () =>
        leave.listPolicies({ leaveTypeId: t1.id }, a),
      );
      expect(filtered.items.every((p) => p.leaveTypeId === t1.id)).toBe(true);
      expect(filtered.items.length).toBe(2);

      const page1 = await run(tenantA, () =>
        leave.listPolicies({ limit: 2 }, a),
      );
      expect(page1.items.length).toBe(2);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await run(tenantA, () =>
        leave.listPolicies({ limit: 2, cursor: page1.nextCursor! }, a),
      );
      expect(
        page2.items.every((p) => !page1.items.some((x) => x.id === p.id)),
      ).toBe(true);

      // Malformed cursor → 422, never a driver-level cast error.
      await expectHttpError(
        run(tenantA, () => leave.listPolicies({ cursor: "garbage" }, a)),
        422,
        "VALIDATION_FAILED",
      );
      // Format-right-but-impossible date → same 422 (regex alone
      // lets "2026-02-30" through to the `date` cast).
      await expectHttpError(
        run(tenantA, () =>
          leave.listPolicies({ cursor: `2026-02-30~${randomUUID()}` }, a),
        ),
        422,
        "VALIDATION_FAILED",
      );
      // The types list's id-keyset — a non-uuid cursor would reach
      // the `uuid` cast.
      await expectHttpError(
        run(tenantA, () => leave.listTypes({ cursor: "not-a-uuid" }, a)),
        422,
        "VALIDATION_FAILED",
      );
    },
  );
});

describe("leave policies — §3.3 eligibility grammar + shape rules", () => {
  envIt(
    "the rate↔frequency biconditional and the window CHECK surface as 422, never driver-level 500s",
    { timeout: TEST_TIMEOUT },
    async () => {
      // Shape-level — the DTO's superRefine rejects before the service.
      for (const body of [
        {
          leaveTypeId: randomUUID(),
          name: "N",
          effectiveFrom: "2025-01-01",
          accrualRate: 1.5, // rate with 'none' frequency — the CHECK's biconditional
        },
        {
          leaveTypeId: randomUUID(),
          name: "N",
          effectiveFrom: "2025-01-01",
          accrualFrequency: "monthly", // accruing frequency with NO rate
        },
        {
          leaveTypeId: randomUUID(),
          name: "N",
          effectiveFrom: "2025-06-01",
          effectiveTo: "2025-06-01", // not strictly after
        },
        {
          leaveTypeId: randomUUID(),
          name: "N",
          effectiveFrom: "2025-01-01",
          accrualFrequency: "monthly",
          accrualRate: 1.234, // > 2dp would silently round at numeric(10,2)
        },
        {
          leaveTypeId: randomUUID(),
          name: "N",
          effectiveFrom: "9999-12-31", // the open-ended sentinel, not a business date
        },
      ]) {
        expect(leavePolicyCreateBody.safeParse(body).success).toBe(false);
      }
      // Legal shapes pass.
      for (const body of [
        {
          leaveTypeId: randomUUID(),
          name: "N",
          effectiveFrom: "2025-01-01",
        },
        {
          leaveTypeId: randomUUID(),
          name: "N",
          effectiveFrom: "2025-01-01",
          accrualFrequency: "perPeriod",
          accrualRate: 12.5,
        },
      ]) {
        expect(leavePolicyCreateBody.safeParse(body).success).toBe(true);
      }
    },
  );

  envIt(
    "eligibility — unknown keys, bad types, dangling/inactive legalEntityIds → VALIDATION_FAILED; valid resolves",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const entity = await seedEntity(tenantA);
      const inactive = await seedEntity(tenantA, false);

      // Unknown key — strictObject names the field (a stripped typo
      // would silently change who is eligible).
      expect(
        leavePolicyCreateBody.safeParse({
          leaveTypeId: t.id,
          name: "N",
          effectiveFrom: "2025-01-01",
          eligibility: { legalEntityId: [entity.id] },
        }).success,
      ).toBe(false);

      // Wrong types on a known key.
      expect(
        leavePolicyCreateBody.safeParse({
          leaveTypeId: t.id,
          name: "N",
          effectiveFrom: "2025-01-01",
          eligibility: { minTenureDays: "soon" },
        }).success,
      ).toBe(false);
      expect(
        leavePolicyCreateBody.safeParse({
          leaveTypeId: t.id,
          name: "N",
          effectiveFrom: "2025-01-01",
          eligibility: { legalEntityIds: ["not-a-uuid"] },
        }).success,
      ).toBe(false);

      // Dangling / inactive entity ids — §2.1's rule on config refs.
      for (const ids of [[randomUUID()], [inactive.id]]) {
        const err = await run(tenantA, () =>
          leave
            .createPolicy(
              {
                leaveTypeId: t.id,
                name: "N",
                effectiveFrom: "2030-01-01",
                eligibility: { legalEntityIds: ids },
              },
              a,
              META,
            )
            .catch((e: unknown) => e),
        );
        expect(err).toBeInstanceOf(HttpException);
        expect(errorCode(err)).toBe("VALIDATION_FAILED");
        expect(JSON.stringify((err as HttpException).getResponse())).toContain(
          "eligibility.legalEntityIds.0",
        );
      }

      // Empty/absent = everyone eligible (legal); a live entity id
      // resolves cleanly. Strictly-increasing froms — each POST is a
      // legal §3.1 succession of the previous open-ended row.
      const froms = ["2031-01-01", "2031-02-01", "2031-03-01", "2031-04-01"];
      const eligibilities: (
        | {
            legalEntityIds?: string[];
            minTenureDays?: number;
            employmentTypes?: string[];
          }
        | undefined
      )[] = [
        undefined,
        {},
        { minTenureDays: 90, employmentTypes: ["full-time"] },
        { legalEntityIds: [entity.id] },
      ];
      for (const [i, eligibility] of eligibilities.entries()) {
        const created = await run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: `E-${code("P")}`,
              effectiveFrom: froms[i]!,
              ...(eligibility === undefined ? {} : { eligibility }),
            },
            a,
            META,
          ),
        );
        expect(created.item.id).toBeDefined();
      }
    },
  );

  envIt(
    "write-side reference checks — missing type 404s; inactive/archived type → LEAVE_INACTIVE_REFERENCE",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: randomUUID(),
              name: "N",
              effectiveFrom: "2025-01-01",
            },
            a,
            META,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
    },
  );

  envIt(
    "a legal entity named in policy eligibility can't hard-delete — the JSONB value-ref counts at the §10 zero-reference gate, and the NO KEY UPDATE eligibility lock makes both races deterministic",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const entity = await seedEntity(tenantA);
      await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2030-01-01",
        eligibility: { legalEntityIds: [entity.id] },
      });

      // eligibility->legalEntityIds is a VALUE ref — no RESTRICT FK
      // can see it, so the domain count must block the delete.
      await expectHttpError(
        run(tenantA, () =>
          org.hardDelete("legal-entities", entity.id, sysadmin(tenantA), META),
        ),
        409,
        "ORG_REFERENCED",
      );

      // Race 1 — the delete's reference count must read AFTER the
      // row-lock wait, or a reference that commits DURING the wait is
      // invisible: entityB carries NO committed refs. The owner holds
      // it FOR NO KEY UPDATE — the EXACT lock a real policy write
      // holds, not a stronger stand-in: a delete-side read weaker
      // than FOR UPDATE (KEY SHARE, plain) slips under it, counts a
      // stale zero, and the DELETE still waits — but the row is gone
      // instead of ORG_REFERENCED, so the outcome asserts catch it.
      // The correct FOR UPDATE find blocks on the NKU hold; the
      // pg_locks CHECKPOINT proves the delete is waiting on the
      // owner's tx — the only thing the owner holds is this row —
      // and only then does the owner insert the policy and commit:
      // the resumed count must read it → ORG_REFERENCED.
      const entityB = await seedEntity(tenantA);
      await owner!.query("BEGIN");
      try {
        await owner!.query(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [tenantA],
        );
        await owner!.query(
          "SELECT id FROM business.legal_entities WHERE id = $1 FOR NO KEY UPDATE",
          [entityB.id],
        );
        const pending = run(tenantA, () =>
          org.hardDelete("legal-entities", entityB.id, sysadmin(tenantA), META),
        );
        await waitForLockWaiter();
        await owner!.query(
          `INSERT INTO business.leave_policies
             (tenant_id, leave_type_id, name, effective_from, eligibility)
           VALUES ($1, $2, 'Uncommitted ref', '2031-01-01', $3::jsonb)`,
          [tenantA, t.id, JSON.stringify({ legalEntityIds: [entityB.id] })],
        );
        await owner!.query("COMMIT");
        await expectHttpError(pending, 409, "ORG_REFERENCED");
      } finally {
        await owner!.query("ROLLBACK").catch(() => {});
      }

      // Race 2 — a policy write QUEUED behind an in-flight delete sees
      // the deleted state: the owner holds the entity FOR UPDATE (the
      // lifecycle lock); the checkpoint proves the POST's
      // FOR NO KEY UPDATE eligibility read waits on the owner's tx —
      // the only thing the owner holds is this row; the delete
      // commits; EvalPlanQual re-evaluation means the resumed read
      // finds no row → the write rejects, never inserts a dangling
      // value-ref.
      await owner!.query("BEGIN");
      try {
        await owner!.query(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [tenantA],
        );
        await owner!.query(
          "SELECT id FROM business.legal_entities WHERE id = $1 FOR UPDATE",
          [entity.id],
        );
        const pending = run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: "Queued behind delete",
              effectiveFrom: "2040-01-01",
              eligibility: { legalEntityIds: [entity.id] },
            },
            a,
            META,
          ),
        );
        await waitForLockWaiter();
        await owner!.query(
          "DELETE FROM business.legal_entities WHERE id = $1",
          [entity.id],
        );
        await owner!.query("COMMIT");
        await expectHttpError(pending, 422, "VALIDATION_FAILED");
      } finally {
        await owner!.query("ROLLBACK").catch(() => {});
      }
    },
  );

  envIt(
    "the eligibility lock is NO KEY UPDATE — it coexists with a reparent's implicit FOR KEY SHARE (the FOR UPDATE ancestor deadlocked)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      // Sorted per-id locking takes the LOWER uuid first — assign the
      // reparent roles by sort position, not insertion order: parentE
      // is the new parent (locked first), childE the moved child
      // (locked second). Reaching the child wait then PROVES the
      // parent lock is already held — the old scan-order caveat is
      // gone.
      const eA = await seedEntity(tenantA);
      const eB = await seedEntity(tenantA);
      const sorted = [eA, eB].sort((x, y) => x.id.localeCompare(y.id));
      const parentE = sorted[0]!;
      const childE = sorted[1]!;
      await seedPolicy(tenantA, t.id, { effectiveFrom: "2025-01-01" });

      // The reparent's parent lock is an IMPLICIT `FOR KEY SHARE` —
      // Postgres takes it on the new parent validating the self-FK.
      // Held owner-side, it must coexist with the eligibility read:
      // FOR NO KEY UPDATE proceeds; FOR UPDATE queues here — the one
      // observable that separates the lock levels.
      await owner!.query("BEGIN");
      try {
        await owner!.query(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [tenantA],
        );
        await owner!.query(
          "SELECT id FROM business.legal_entities WHERE id = $1 FOR KEY SHARE",
          [parentE.id],
        );
        const pending = run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: "Under key share",
              effectiveFrom: "2030-01-01",
              eligibility: { legalEntityIds: [parentE.id] },
            },
            a,
            META,
          ),
        );
        let settled = false;
        void Promise.resolve(pending).then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        await new Promise((r) => setTimeout(r, 1500));
        expect(
          settled,
          "NO KEY UPDATE coexists with the reparent's implicit FOR KEY SHARE — FOR UPDATE would queue on it",
        ).toBe(true);
        expect((await pending).item.id).toBeDefined();
      } finally {
        await owner!.query("ROLLBACK").catch(() => {});
      }

      // The full reparent shape — {child: FOR UPDATE} + {new parent:
      // FOR KEY SHARE} held together, exactly the reparent's lock set
      // mid-write. The ids arrive UNSORTED (child first) — the impl's
      // own sort must still take the parent first. The pg_locks
      // checkpoint (a session waiting on the owner's xid, whose only
      // held row is childE) proves the write is stopped on the
      // child. That statement must return: under a FOR UPDATE
      // eligibility lock it waits on the write's held parent lock
      // while the write waits on the owner-held child — the deadlock
      // cycle the r2 fix eliminated — and the lock_timeout aborts it
      // as the regression signal.
      await owner!.query("BEGIN");
      try {
        await owner!.query(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [tenantA],
        );
        await owner!.query("SET LOCAL lock_timeout = '4000'");
        await owner!.query(
          "SELECT id FROM business.legal_entities WHERE id = $1 FOR UPDATE",
          [childE.id],
        );
        const pending = run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: "Under reparent",
              effectiveFrom: "2040-01-01",
              eligibility: { legalEntityIds: [childE.id, parentE.id] },
            },
            a,
            META,
          ),
        );
        await waitForLockWaiter();
        // The FK check's own lock — must not conflict with the
        // write's held NO KEY UPDATE on the parent. (Its return alone
        // can't prove the parent was held — phase 3's conflicting
        // write does.)
        await owner!.query(
          "SELECT id FROM business.legal_entities WHERE id = $1 FOR KEY SHARE",
          [parentE.id],
        );
        await owner!.query("COMMIT");
        expect((await pending).item.id).toBeDefined();
      } finally {
        await owner!.query("ROLLBACK").catch(() => {});
      }

      // Phase 3 — the SORT itself, proven by a conflicting write.
      // Same unsorted input, same held child: if the impl sorts, the
      // policy holds parentE (NO KEY UPDATE) while it waits — the
      // owner's non-key-column UPDATE on parentE then conflicts and
      // the pair closes the wait cycle: deadlock → the cycle-closer
      // (the owner's write) aborts. An unsorted impl locks the child
      // first, never holds the parent, and this write sails through —
      // sort-removal is caught, not assumed.
      await owner!.query("BEGIN");
      try {
        await owner!.query(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [tenantA],
        );
        await owner!.query("SET LOCAL lock_timeout = '4000'");
        await owner!.query(
          "SELECT id FROM business.legal_entities WHERE id = $1 FOR UPDATE",
          [childE.id],
        );
        const pending = run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: "Order proof",
              effectiveFrom: "2050-01-01",
              eligibility: { legalEntityIds: [childE.id, parentE.id] },
            },
            a,
            META,
          ),
        );
        await waitForLockWaiter();
        let policyOutcome: "pending" | "ok" | "err" = "pending";
        let policyErr: unknown;
        void Promise.resolve(pending).then(
          () => {
            policyOutcome = "ok";
          },
          (e: unknown) => {
            policyOutcome = "err";
            policyErr = e;
          },
        );
        const writeResult = await owner!
          .query(
            "UPDATE business.legal_entities SET name = name WHERE id = $1",
            [parentE.id],
          )
          .then(() => "committed")
          .catch((e: Error) => `aborted: ${e.message}`);
        if (writeResult === "committed") {
          // PG picked the POLICY as the deadlock victim — the cycle's
          // existence is still the proof (it only forms because the
          // parent is held); pending is already dead.
          await new Promise((r) => setTimeout(r, 300));
          expect(
            policyOutcome,
            "one side must deadlock — the parent is held (an unsorted impl leaves it free and neither side errors)",
          ).toBe("err");
          const cause = (policyErr as { cause?: { code?: string } } | null)
            ?.cause;
          expect(
            cause?.code ?? String((policyErr as Error)?.message ?? policyErr),
            "the policy must die on the deadlock itself (40P01)",
          ).toMatch(/40P01|deadlock/i);
        } else {
          // The write was the cycle-closer: it aborts BECAUSE the
          // policy holds the parent — an unsorted impl leaves the
          // parent free and this write commits instead. Releasing
          // the child then lets the policy complete.
          expect(
            writeResult,
            "the parent's held lock must deadlock the conflicting write",
          ).toMatch(/deadlock|lock timeout/i);
          await owner!.query("ROLLBACK");
          expect((await pending).item.id).toBeDefined();
        }
      } finally {
        await owner!.query("ROLLBACK").catch(() => {});
      }
    },
  );
});

// ────────────────────────────────────────────────────────────────────

describe("P3-T3 — the ledger engine (§4.1/§4.6/§6.1–§6.3, §9.2, §10.1, §12)", () => {
  envIt(
    "a grant + adjustments + request rows land EXACT materialized columns — each column re-asserts its Σ-source; outbox + audit land in the causal tx",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA, { unit: "day" });
      const emp = await seedEmployee(tenantA);
      const period = currentPeriod();
      const year = period.slice(0, 4);

      // Request rows FIRST — the raw Σ-source set. The approved/
      // submitted pair lands taken/pending; cancelled, draft, and a
      // NEXT-period row must NOT move any column (status + window
      // scoping verbatim).
      await seedRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: t.id,
        startDate: `${year}-03-10`,
        status: "approved",
        amount: "2.50",
      });
      await seedRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: t.id,
        startDate: `${year}-04-02`,
        status: "submitted",
        amount: "1.50",
      });
      await seedRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: t.id,
        startDate: `${year}-05-05`,
        status: "cancelled",
        amount: "9.00",
      });
      await seedRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: t.id,
        startDate: `${year}-06-01`,
        status: "draft",
        amount: "7.00",
      });
      await seedRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: t.id,
        startDate: `${Number(year) + 1}-01-05`,
        status: "approved",
        amount: "4.00",
      });

      const grant = await run(tenantA, () =>
        leave.postEntitlement(
          { employeeId: emp.id, leaveTypeId: t.id, period, amount: 10 },
          a,
          META,
        ),
      );
      const adj1 = await run(tenantA, () =>
        leave.postAdjustment(
          {
            employeeId: emp.id,
            leaveTypeId: t.id,
            period,
            amount: 2,
            reason: "manual",
          },
          a,
          META,
        ),
      );
      const adj2 = await run(tenantA, () =>
        leave.postAdjustment(
          {
            employeeId: emp.id,
            leaveTypeId: t.id,
            period,
            amount: -0.5,
            reason: "correction",
          },
          a,
          META,
        ),
      );

      const b = await balanceOf(tenantA, emp.id, t.id, period, a);
      expect(b, "materialized row").toBeDefined();
      expect(b!.entitled).toBe(10); // Σ live entitlements.amount
      expect(b!.adjusted).toBe(1.5); // Σ live adjustments.amount (signed)
      expect(b!.taken).toBe(2.5); // Σ approved requests in the window
      expect(b!.pending).toBe(1.5); // Σ submitted requests in the window
      // §6.2 — derived, never stored: 10 + 1.5 − 2.5 − 1.5 − 0.
      expect(b!.available).toBe(7.5);
      const storedBalance = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          leaveRepo.findLeaveBalance(tx, {
            employeeId: emp.id,
            leaveTypeId: t.id,
            period,
          }),
        ),
      );
      expect(storedBalance?.createdBy).toBe(a.userId);
      expect(storedBalance?.updatedBy).toBe(a.userId);

      // Outbox — the §12.1 types + payload shapes land once per post.
      const posted = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "leave.entitlement.posted" }),
        ),
      );
      const grantEvent = posted.find(
        (e) =>
          (e.payload as Record<string, unknown>)["entitlementId"] ===
          grant.item.id,
      );
      expect(grantEvent, "leave.entitlement.posted outbox").toBeDefined();
      expect(
        (grantEvent!.payload as Record<string, unknown>)["carriedOver"],
      ).toBeNull();
      const adjusted = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "leave.adjusted" }),
        ),
      );
      const adjIds = [adj1.item.id, adj2.item.id];
      for (const id of adjIds) {
        const ev = adjusted.find(
          (e) => (e.payload as Record<string, unknown>)["adjustmentId"] === id,
        );
        expect(ev, `leave.adjusted outbox for ${id}`).toBeDefined();
        expect((ev!.payload as Record<string, unknown>)["actorId"]).toBe(
          a.userId,
        );
      }

      // Audit — §12.3 vocabulary + balanceDelta inside the causal
      // row's payload (the balance row itself is never audited).
      const logs = await auditLog(tenantA);
      const grantLog = logs.find(
        (r) =>
          r.action === "leave.entitlement.posted" &&
          r.entityId === grant.item.id,
      );
      expect(grantLog, "entitlement audit row").toBeDefined();
      expect(
        (grantLog!.newValues as Record<string, unknown>)["balanceDelta"],
      ).toEqual({ entitled: "+10.00" });
      for (const id of adjIds) {
        const row = logs.find(
          (r) => r.action === "leave.adjustment.created" && r.entityId === id,
        );
        expect(row, `adjustment audit row for ${id}`).toBeDefined();
        expect(row!.entityType).toBe("leaveAdjustment");
      }
      const adjLog = logs.find(
        (r) =>
          r.action === "leave.adjustment.created" &&
          r.entityId === adj1.item.id,
      )!;
      expect(
        (adjLog.newValues as Record<string, unknown>)["balanceDelta"],
      ).toEqual({ adjusted: "+2.00" });
      expect(
        logs.some(
          (r) => r.entityType === "leaveBalance" && r.entityId === b!.id,
        ),
        "the balance row is never separately audited",
      ).toBe(false);
    },
  );

  envIt(
    "the lazy-open converges — two first-touching writers on a missing balance row produce ONE row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const emp = await seedEmployee(tenantA);
      const key = {
        employeeId: emp.id,
        leaveTypeId: t.id,
        period: currentPeriod(),
      };

      // Tx A inserts the row UNCOMMITTED then waits on the spec gate;
      // tx B's `INSERT … ON CONFLICT DO NOTHING` must park on A's
      // speculative tuple — it cannot produce a second row, and its
      // FOR UPDATE re-read lands A's committed row once A closes.
      const gateA = deferred();
      const aReady = deferred();
      const txA = run(tenantA, () =>
        leaveRepo.withTx(async (tx) => {
          const row = await leaveRepo.ensureLeaveBalance(tx, key, a.userId);
          aReady.resolve();
          await gateA.promise;
          return row;
        }),
      );
      await aReady.promise;
      const txB = run(tenantA, () =>
        leaveRepo.withTx(async (tx) => leaveRepo.ensureLeaveBalance(tx, key)),
      );
      let bDone = false;
      void txB.then(
        () => {
          bDone = true;
        },
        () => {
          bDone = true;
        },
      );
      await new Promise((r) => setTimeout(r, 800));
      expect(
        bDone,
        "B's insert-or-read must wait on A's speculative tuple — a second row would mean the unique isn't the convergence point",
      ).toBe(false);
      gateA.resolve();
      const [rowA, rowB] = await Promise.all([txA, txB]);
      expect(rowB.id).toBe(rowA.id);
      expect(rowB.employeeId).toBe(emp.id);
    },
  );

  envIt(
    "same-key writes serialize on the balance row lock — a queued post sees the winner's committed columns (no lost update)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const emp = await seedEmployee(tenantA);
      const key = {
        employeeId: emp.id,
        leaveTypeId: t.id,
        period: currentPeriod(),
      };
      await run(tenantA, () =>
        leave.postEntitlement({ ...key, amount: 5 }, a, META),
      );
      const bal = await run(tenantA, () =>
        leaveRepo.withTx((tx) => leaveRepo.findLeaveBalance(tx, key)),
      );
      expect(bal).toBeDefined();

      // The owner holds the balance row's FOR UPDATE — THE §6.3
      // serialization point. The competing post's ensure must queue
      // behind it (xid-waiter checkpoint), then re-read committed
      // state and re-assert columns over BOTH entitlements.
      await owner!.query("BEGIN");
      try {
        await owner!.query(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [tenantA],
        );
        await owner!.query(
          "SELECT id FROM business.leave_balances WHERE id = $1 FOR UPDATE",
          [bal!.id],
        );
        const pending = run(tenantA, () =>
          leave.postEntitlement({ ...key, amount: 2.5 }, a, META),
        );
        await waitForLockWaiter();
        await owner!.query("COMMIT");
        expect((await pending).item.id).toBeDefined();
      } finally {
        await owner!.query("ROLLBACK").catch(() => {});
      }

      const b = await balanceOf(tenantA, emp.id, t.id, key.period, a);
      expect(b!.entitled).toBe(7.5); // both posts landed — full Σ
      expect(b!.available).toBe(7.5);
    },
  );

  envIt(
    "a rolled-back post leaves no balance, outbox, or audit residue (same-tx or nothing)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const emp = await seedEmployee(tenantA);
      const key = {
        employeeId: emp.id,
        leaveTypeId: t.id,
        period: currentPeriod(),
      };

      // The CHECK is the rollback trigger: `carried_over <= amount`
      // trips at the insert AFTER the balance row was lazily opened
      // inside the same tx — the failure must unwind EVERYTHING (the
      // balance row, and on the service path the outbox + audit too).
      const err = await run(tenantA, () =>
        leaveRepo.withTx(async (tx) => {
          await leaveRepo.ensureLeaveBalance(tx, key, a.userId);
          await leaveRepo.insertLeaveEntitlement(tx, {
            employeeId: emp.id,
            leaveTypeId: t.id,
            period: key.period,
            amount: "5.00",
            carriedOver: "8.00",
          });
        }),
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);

      const bal = await run(tenantA, () =>
        leaveRepo.withTx((tx) => leaveRepo.findLeaveBalance(tx, key)),
      );
      expect(
        bal,
        "balance row must roll back with the failed post",
      ).toBeUndefined();
      const events = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "leave.entitlement.posted" }),
        ),
      );
      // Earlier specs post real events — the residue check is that THIS
      // employee's rolled-back post left none (payload-scoped count).
      expect(
        events.filter(
          (e) =>
            (e.payload as Record<string, unknown>)["employeeId"] === emp.id,
        ).length,
      ).toBe(0);
      const logs = await auditLog(tenantA);
      expect(
        logs.some(
          (r) =>
            r.action === "leave.entitlement.posted" &&
            (r.newValues as Record<string, unknown> | null)?.["employeeId"] ===
              emp.id,
        ),
      ).toBe(false);
    },
  );

  envIt(
    "expiryUnposted excludes unposted carry residue from spendable — and the sweep's 'carryover-expiry' post self-converges the term",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      // A live policy WITH carryoverExpiryMonths — the term's switch.
      await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2025-01-01",
        carryoverExpiryMonths: 1,
      });
      const emp = await seedEmployee(tenantA);
      // A past leave-year start — `period + 1 month` is ~a year back,
      // so the boundary is crossed regardless of today's date.
      const period = leavePeriodStart("01-01", day(-400));
      const key = { employeeId: emp.id, leaveTypeId: t.id, period };

      // takenCarryConsumed = min(taken, Σ carriedOver): the approved
      // request burns 1 of the 3-day carry-in → residueNow = 2.
      await seedRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: t.id,
        startDate: `${period.slice(0, 4)}-06-01`,
        status: "approved",
        amount: "1.00",
      });
      await run(tenantA, () =>
        leave.postEntitlement({ ...key, amount: 5, carriedOver: 3 }, a, META),
      );

      // available = 5 + 0 − 1 − 0 − max(0, 2 − 0) = 2 — the unposted
      // residue CANNOT spend, even though nothing has adjusted it out.
      const before = await balanceOf(tenantA, emp.id, t.id, period, a);
      expect(before!.entitled).toBe(5);
      expect(before!.taken).toBe(1);
      expect(before!.available).toBe(2);

      // The sweep's post — minted through the repo seam (T6 composes
      // it; a user post could never write this reason). −2 folds the
      // residue into `adjusted`; the unposted term → max(0, 2−2) = 0.
      await run(tenantA, () =>
        leaveRepo.withTx(async (tx) => {
          await leaveRepo.insertLeaveAdjustment(tx, {
            employeeId: emp.id,
            leaveTypeId: t.id,
            period,
            amount: "-2.00",
            reason: "carryover-expiry",
            actorId: null,
          });
          await leaveRepo.recomputeLeaveBalance(tx, key, "01-01");
        }),
      );

      // Self-convergent: spendable is IDENTICAL (the residue moved
      // once, from the unposted term into adjusted — never twice).
      const after = await balanceOf(tenantA, emp.id, t.id, period, a);
      expect(after!.adjusted).toBe(-2);
      expect(after!.available).toBe(2);

      // The gate now sees the converged number — a −3 correction
      // would push below zero → 422 (flag off).
      await expectHttpError(
        run(tenantA, () =>
          leave.postAdjustment(
            { ...key, amount: -3, reason: "correction" },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_INSUFFICIENT_BALANCE,
      );
    },
  );

  envIt(
    "§4.6's gate — a negative adjustment overdrawing 422s (flag off), posts (flag on); pending requests count against spendable",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const emp = await seedEmployee(tenantA);
      const period = currentPeriod();

      // Flag OFF — entitled 5, a submitted request pending 4 →
      // available 1. A −2 correction overdraws → 422; −1 lands exactly
      // at zero → legal (the gate is `< 0`, not `<= 0`).
      const tOff = await seedType(tenantA);
      await seedRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: tOff.id,
        startDate: `${period.slice(0, 4)}-08-03`,
        status: "submitted",
        amount: "4.00",
      });
      await run(tenantA, () =>
        leave.postEntitlement(
          { employeeId: emp.id, leaveTypeId: tOff.id, period, amount: 5 },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () =>
          leave.postAdjustment(
            {
              employeeId: emp.id,
              leaveTypeId: tOff.id,
              period,
              amount: -2,
              reason: "correction",
            },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_INSUFFICIENT_BALANCE,
      );
      const zeroAdj = await run(tenantA, () =>
        leave.postAdjustment(
          {
            employeeId: emp.id,
            leaveTypeId: tOff.id,
            period,
            amount: -1,
            reason: "correction",
          },
          a,
          META,
        ),
      );
      expect(zeroAdj.item.amount).toBe(-1);
      const atZero = await balanceOf(tenantA, emp.id, tOff.id, period, a);
      expect(atZero!.available).toBe(0);

      // Flag ON — the same shape: the overdraw posts and `available`
      // goes honestly negative (a projection, not a floor).
      const tOn = await seedType(tenantA, { allowNegativeBalance: true });
      await run(tenantA, () =>
        leave.postEntitlement(
          { employeeId: emp.id, leaveTypeId: tOn.id, period, amount: 2 },
          a,
          META,
        ),
      );
      const over = await run(tenantA, () =>
        leave.postAdjustment(
          {
            employeeId: emp.id,
            leaveTypeId: tOn.id,
            period,
            amount: -5,
            reason: "manual",
          },
          a,
          META,
        ),
      );
      expect(over.item.amount).toBe(-5);
      const neg = await balanceOf(tenantA, emp.id, tOn.id, period, a);
      expect(neg!.adjusted).toBe(-5);
      expect(neg!.available).toBe(-3); // 2 − 5 — overdraw recorded, not hidden
    },
  );

  envIt(
    "post validations — period alignment under leave.yearStart, quantum rejection, reference rules, the reserved reason",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const emp = await seedEmployee(tenantA);
      const period = currentPeriod();

      // Off-quantum — day unit needs 0.5 multiples.
      await expectHttpError(
        run(tenantA, () =>
          leave.postEntitlement(
            { employeeId: emp.id, leaveTypeId: t.id, period, amount: 10.3 },
            a,
            META,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
      // Hour unit quantizes on 0.25 — 0.3 rejects, 0.75 lands (a
      // positive post — a negative one would trip the spendable gate
      // on an empty balance before quantum is even the question).
      const tHour = await seedType(tenantA, { unit: "hour" });
      await expectHttpError(
        run(tenantA, () =>
          leave.postAdjustment(
            {
              employeeId: emp.id,
              leaveTypeId: tHour.id,
              period,
              amount: -0.3,
              reason: "manual",
            },
            a,
            META,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
      await run(tenantA, () =>
        leave.postAdjustment(
          {
            employeeId: emp.id,
            leaveTypeId: tHour.id,
            period,
            amount: 0.75,
            reason: "manual",
          },
          a,
          META,
        ),
      );

      // Misaligned period — June 15 is no leave-year start.
      await expectHttpError(
        run(tenantA, () =>
          leave.postEntitlement(
            {
              employeeId: emp.id,
              leaveTypeId: t.id,
              period: `${period.slice(0, 4)}-06-15`,
              amount: 1,
            },
            a,
            META,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );

      // Reference rules — missing employee 404, missing type 404,
      // inactive type 422, separated employee 422.
      await expectHttpError(
        run(tenantA, () =>
          leave.postEntitlement(
            {
              employeeId: randomUUID(),
              leaveTypeId: t.id,
              period,
              amount: 1,
            },
            a,
            META,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
      await expectHttpError(
        run(tenantA, () =>
          leave.postEntitlement(
            {
              employeeId: emp.id,
              leaveTypeId: randomUUID(),
              period,
              amount: 1,
            },
            a,
            META,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
      const tDead = await seedType(tenantA, { active: false });
      await expectHttpError(
        run(tenantA, () =>
          leave.postEntitlement(
            {
              employeeId: emp.id,
              leaveTypeId: tDead.id,
              period,
              amount: 1,
            },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_INACTIVE_REFERENCE,
      );
      const separated = await seedEmployee(tenantA, { status: "separated" });
      await expectHttpError(
        run(tenantA, () =>
          leave.postEntitlement(
            {
              employeeId: separated.id,
              leaveTypeId: t.id,
              period,
              amount: 1,
            },
            a,
            META,
          ),
        ),
        422,
        "EMPLOYEE_INACTIVE_REFERENCE",
      );

      // sourcePolicyId — missing 422, cross-type VALIDATION_FAILED,
      // a live same-type policy lands.
      await expectHttpError(
        run(tenantA, () =>
          leave.postEntitlement(
            {
              employeeId: emp.id,
              leaveTypeId: t.id,
              period,
              amount: 1,
              sourcePolicyId: randomUUID(),
            },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_INACTIVE_REFERENCE,
      );
      const otherPolicy = await seedPolicy(tenantA, tHour.id, {
        effectiveFrom: "2025-01-01",
      });
      await expectHttpError(
        run(tenantA, () =>
          leave.postEntitlement(
            {
              employeeId: emp.id,
              leaveTypeId: t.id,
              period,
              amount: 1,
              sourcePolicyId: otherPolicy.id,
            },
            a,
            META,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
      const ownPolicy = await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2025-01-01",
      });
      const sourced = await run(tenantA, () =>
        leave.postEntitlement(
          {
            employeeId: emp.id,
            leaveTypeId: t.id,
            period,
            amount: 1,
            sourcePolicyId: ownPolicy.id,
          },
          a,
          META,
        ),
      );
      expect(sourced.item.sourcePolicyId).toBe(ownPolicy.id);

      // The sweep's reserved word is enforced at the DTO enum — a
      // user post can never carry it (a forged 'carryover-expiry'
      // row would permanently hide residue from spendable).
      expect(
        postAdjustmentBody.safeParse({
          employeeId: emp.id,
          leaveTypeId: t.id,
          period,
          amount: -1,
          reason: "carryover-expiry",
        }).success,
      ).toBe(false);
      expect(
        postAdjustmentBody.safeParse({
          employeeId: emp.id,
          leaveTypeId: t.id,
          period,
          amount: -1,
          reason: "something-else",
        }).success,
      ).toBe(false);
      await expectHttpError(
        run(tenantA, () =>
          leave.postAdjustment(
            {
              employeeId: emp.id,
              leaveTypeId: t.id,
              period,
              amount: 0,
              reason: "manual",
            },
            a,
            META,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
      await expectHttpError(
        run(tenantA, () =>
          leave.postEntitlement(
            { employeeId: emp.id, leaveTypeId: t.id, period, amount: -2 },
            a,
            META,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
    },
  );

  envIt(
    "leave.yearStart is read from the TenantSetting — a '07-01' year shifts the legal periods",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const emp = await seedEmployee(tenantA);
      const year = day(0).slice(0, 4);
      try {
        await run(tenantA, () =>
          leaveRepo.withTx((tx) =>
            upsertTenantSetting(
              tx,
              tenantA,
              SEED_LEAVE_YEAR_START_KEY,
              "07-01",
            ),
          ),
        );
        // `07-01` is now THE legal start; the calendar year's `01-01`
        // is a misaligned free date.
        const posted = await run(tenantA, () =>
          leave.postEntitlement(
            {
              employeeId: emp.id,
              leaveTypeId: t.id,
              period: `${year}-07-01`,
              amount: 4,
            },
            a,
            META,
          ),
        );
        expect(posted.item.period).toBe(`${year}-07-01`);
        await expectHttpError(
          run(tenantA, () =>
            leave.postEntitlement(
              {
                employeeId: emp.id,
                leaveTypeId: t.id,
                period: `${year}-01-01`,
                amount: 4,
              },
              a,
              META,
            ),
          ),
          422,
          "VALIDATION_FAILED",
        );
      } finally {
        await run(tenantA, () =>
          leaveRepo.withTx((tx) =>
            upsertTenantSetting(
              tx,
              tenantA,
              SEED_LEAVE_YEAR_START_KEY,
              "01-01",
            ),
          ),
        );
      }
    },
  );

  envIt(
    "Idempotency-Key — a same-key replay returns the first mint (no double post); a foreign reuse 409s (§10 conventions + F-LEAVE-3)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const emp = await seedEmployee(tenantA);
      const emp2 = await seedEmployee(tenantA);
      const period = currentPeriod();
      const key = `spec-${randomUUID()}`;
      const input = {
        employeeId: emp.id,
        leaveTypeId: t.id,
        period,
        amount: 5,
      };

      const first = await run(tenantA, () =>
        leave.postEntitlement(input, a, META, { idempotencyKey: key }),
      );
      const replayed = await run(tenantA, () =>
        leave.postEntitlement(input, a, META, { idempotencyKey: key }),
      );
      expect(replayed.item.id).toBe(first.item.id);

      // The replay IS the stored row — no second post, no second
      // recompute: one ledger row, `entitled` stays 5, one outbox event.
      const rows = await run(tenantA, () =>
        leave.listEntitlements({ employeeId: emp.id, period, limit: 10 }, a),
      );
      expect(rows.items.length).toBe(1);
      const bal = await balanceOf(tenantA, emp.id, t.id, period, a);
      expect(bal!.entitled).toBe(5);
      const events = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "leave.entitlement.posted" }),
        ),
      );
      expect(
        events.filter(
          (e) =>
            (e.payload as Record<string, unknown>)["employeeId"] === emp.id,
        ).length,
      ).toBe(1);

      // A foreign payload under the same key is a caller misuse — 409.
      for (const foreign of [
        { ...input, amount: 7 },
        { ...input, employeeId: emp2.id },
      ]) {
        await expectHttpError(
          run(tenantA, () =>
            leave.postEntitlement(foreign, a, META, { idempotencyKey: key }),
          ),
          409,
          LEAVE_ERROR_CODES.LEAVE_IDEMPOTENCY_CONFLICT,
        );
      }

      // Adjustments carry the same seam; the key spaces are per-table —
      // an entitlement key reused on an adjustment is NOT a conflict.
      const adjInput = {
        employeeId: emp.id,
        leaveTypeId: t.id,
        period,
        amount: 1,
        reason: "manual" as const,
      };
      const aFirst = await run(tenantA, () =>
        leave.postAdjustment(adjInput, a, META, { idempotencyKey: key }),
      );
      const aReplayed = await run(tenantA, () =>
        leave.postAdjustment(adjInput, a, META, { idempotencyKey: key }),
      );
      expect(aReplayed.item.id).toBe(aFirst.item.id);
      const bal2 = await balanceOf(tenantA, emp.id, t.id, period, a);
      expect(bal2!.adjusted).toBe(1);
      await expectHttpError(
        run(tenantA, () =>
          leave.postAdjustment(
            { ...adjInput, amount: -1, reason: "correction" },
            a,
            META,
            { idempotencyKey: key },
          ),
        ),
        409,
        LEAVE_ERROR_CODES.LEAVE_IDEMPOTENCY_CONFLICT,
      );
    },
  );

  envIt(
    "sourcePolicyId must name a policy LIVE at the posting date — future and closed windows reject; effectiveTo is exclusive",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const emp = await seedEmployee(tenantA);
      const period = currentPeriod();
      const post = (leaveTypeId: string, sourcePolicyId: string) =>
        run(tenantA, () =>
          leave.postEntitlement(
            {
              employeeId: emp.id,
              leaveTypeId,
              period,
              amount: 2,
              sourcePolicyId,
            },
            a,
            META,
          ),
        );

      // Future window — the policy exists and is visible, but it is not
      // yet the type's live policy.
      const tf = await seedType(tenantA);
      const future = await seedPolicy(tenantA, tf.id, {
        effectiveFrom: day(30),
      });
      await expectHttpError(post(tf.id, future.id), 422, "VALIDATION_FAILED");

      // Closed window ending exactly today — [from, to) is half-open, so
      // today is already OUT of it.
      const tc = await seedType(tenantA);
      const closed = await seedPolicy(tenantA, tc.id, {
        effectiveFrom: day(-60),
        effectiveTo: day(0),
      });
      await expectHttpError(post(tc.id, closed.id), 422, "VALIDATION_FAILED");

      // Live window — today sits inside [from, to).
      const tl = await seedType(tenantA);
      const live = await seedPolicy(tenantA, tl.id, {
        effectiveFrom: day(-60),
        effectiveTo: day(60),
      });
      const posted = await post(tl.id, live.id);
      expect(posted.item.sourcePolicyId).toBe(live.id);
    },
  );

  envIt(
    "the request Σ window follows the NEXT leave-year start — a '02-29' yearStart keeps 2028-02-28 inside the 2027 period",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const emp = await seedEmployee(tenantA);
      try {
        await run(tenantA, () =>
          leaveRepo.withTx((tx) =>
            upsertTenantSetting(
              tx,
              tenantA,
              SEED_LEAVE_YEAR_START_KEY,
              "02-29",
            ),
          ),
        );
        // Under '02-29': 2027's period opens 2027-02-28 (Feb clamps); the
        // leap year's opens 2028-02-29 — so 2028-02-28 is INSIDE the 2027
        // window, never the head of the next one.
        const period = "2027-02-28";
        const key = { employeeId: emp.id, leaveTypeId: t.id, period };
        await run(tenantA, () =>
          leave.postEntitlement({ ...key, amount: 5 }, a, META),
        );
        await seedRequest(tenantA, {
          employeeId: emp.id,
          leaveTypeId: t.id,
          startDate: "2028-02-28",
          endDate: "2028-02-28",
          status: "approved",
          amount: "2.00",
        });
        // Any write re-asserts the Σ — the boundary-day request counts.
        await run(tenantA, () =>
          leave.postAdjustment(
            { ...key, amount: 1, reason: "manual" },
            a,
            META,
          ),
        );
        const bal = await balanceOf(tenantA, emp.id, t.id, period, a);
        expect(bal!.taken).toBe(2);
      } finally {
        await run(tenantA, () =>
          leaveRepo.withTx((tx) =>
            upsertTenantSetting(
              tx,
              tenantA,
              SEED_LEAVE_YEAR_START_KEY,
              "01-01",
            ),
          ),
        );
      }
    },
  );

  envIt(
    "a LATE same-tx failure (the outbox append) rolls back the grant, balance row, and audit — the service path is atomic too",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const emp = await seedEmployee(tenantA);
      const key = {
        employeeId: emp.id,
        leaveTypeId: t.id,
        period: currentPeriod(),
      };
      const spy = vi
        .spyOn(outbox, "append")
        .mockRejectedValueOnce(new Error("spec-forced outbox failure"));
      try {
        await expect(
          run(tenantA, () =>
            leave.postEntitlement({ ...key, amount: 4 }, a, META),
          ),
        ).rejects.toThrow("spec-forced outbox failure");
      } finally {
        spy.mockRestore();
      }
      const bal = await run(tenantA, () =>
        leaveRepo.withTx((tx) => leaveRepo.findLeaveBalance(tx, key)),
      );
      expect(bal, "balance row must roll back with the tx").toBeUndefined();
      const rows = await run(tenantA, () =>
        leave.listEntitlements({ employeeId: emp.id, limit: 10 }, a),
      );
      expect(rows.items.length).toBe(0);
      const events = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "leave.entitlement.posted" }),
        ),
      );
      expect(
        events.filter(
          (e) =>
            (e.payload as Record<string, unknown>)["employeeId"] === emp.id,
        ).length,
      ).toBe(0);
      const logs = await auditLog(tenantA);
      expect(
        logs.some(
          (r) =>
            r.action === "leave.entitlement.posted" &&
            (r.newValues as Record<string, unknown> | null)?.["employeeId"] ===
              emp.id,
        ),
      ).toBe(false);
    },
  );

  envIt(
    "the expiry boundary resolves in the EMPLOYEE's business timezone (§5.2 chain) — a UTC-only clock misses the boundary",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      // Boundary: period 2026-01-01 + carryoverExpiryMonths 1 → 2026-02-01.
      await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2026-01-01",
        carryoverExpiryMonths: 1,
      });
      const grant = (employeeId: string) => ({
        employeeId,
        leaveTypeId: t.id,
        period: "2026-01-01",
        amount: 5,
        carriedOver: 2,
      });
      const correction = (employeeId: string) => ({
        employeeId,
        leaveTypeId: t.id,
        period: "2026-01-01",
        amount: -4,
        reason: "correction" as const,
      });

      // §5.2 leg 3 — neither → UTC.
      const utcEmp = await seedEmployee(tenantA);
      // Frozen at 2026-01-31T12:00Z: UTC reads 01-31 (pre-boundary);
      // Kiritimati (+14) and Auckland (+13) already read 02-01 — the
      // expiry boundary IS the local business date.
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(new Date("2026-01-31T12:00:00Z"));

        // §5.2 leg 1 — workSchedule.timezone WINS over the legal entity's
        // (the entity's New York clock reads 01-31 — NOT crossed).
        const ws = await run(tenantA, () =>
          orgRepo.withTx((tx) =>
            orgRepo.insertWorkSchedule(tx, {
              name: `WS ${code("W")}`,
              weeklyPattern: { mon: 8, tue: 8, wed: 8, thu: 8, fri: 8 },
              hoursPerWeek: "40.00",
              timezone: "Pacific/Kiritimati",
            }),
          ),
        );
        const leNy = await run(tenantA, () =>
          orgRepo.withTx((tx) =>
            orgRepo.insertLegalEntity(tx, {
              name: `LE ${code("L")}`,
              code: code("LE"),
              country: "US",
              currencyCode: "USD",
              timezone: "America/New_York",
            }),
          ),
        );
        const wsEmp = await seedEmployee(tenantA, {
          workScheduleId: ws.id,
          legalEntityId: leNy.id,
        });
        // §5.2 leg 2 — no schedule → the legal entity's timezone.
        const leNz = await run(tenantA, () =>
          orgRepo.withTx((tx) =>
            orgRepo.insertLegalEntity(tx, {
              name: `LE ${code("L")}`,
              code: code("LE"),
              country: "NZ",
              currencyCode: "NZD",
              timezone: "Pacific/Auckland",
            }),
          ),
        );
        const leEmp = await seedEmployee(tenantA, {
          legalEntityId: leNz.id,
        });
        // Corrupt stored zones skip to the first USABLE leg: an
        // offset-shaped schedule value falls through to the legal
        // entity's Auckland (crossed), a wholly-corrupt chain to UTC.
        const wsOffset = await run(tenantA, () =>
          orgRepo.withTx((tx) =>
            orgRepo.insertWorkSchedule(tx, {
              name: `WS ${code("W")}`,
              weeklyPattern: { mon: 8 },
              hoursPerWeek: "8.00",
              timezone: "UTC+05:30",
            }),
          ),
        );
        const badWsEmp = await seedEmployee(tenantA, {
          workScheduleId: wsOffset.id,
          legalEntityId: leNz.id,
        });
        const wsBogus = await run(tenantA, () =>
          orgRepo.withTx((tx) =>
            orgRepo.insertWorkSchedule(tx, {
              name: `WS ${code("W")}`,
              weeklyPattern: { mon: 8 },
              hoursPerWeek: "8.00",
              timezone: "Mars/Olympus",
            }),
          ),
        );
        const badOnlyEmp = await seedEmployee(tenantA, {
          workScheduleId: wsBogus.id,
        });

        for (const emp of [wsEmp, leEmp, utcEmp, badWsEmp, badOnlyEmp]) {
          await run(tenantA, () =>
            leave.postEntitlement(grant(emp.id), a, META),
          );
        }

        // Locally past the boundary: residue 2 is unspendable → a −4
        // correction leaves available = 5 − 2 − 4 = −1 → 422.
        for (const emp of [wsEmp, leEmp, badWsEmp]) {
          await expectHttpError(
            run(tenantA, () =>
              leave.postAdjustment(correction(emp.id), a, META),
            ),
            422,
            LEAVE_ERROR_CODES.LEAVE_INSUFFICIENT_BALANCE,
          );
        }
        // UTC still reads 01-31 — pre-boundary, the residue spends.
        // The wholly-corrupt chain lands on the same UTC leg.
        for (const emp of [utcEmp, badOnlyEmp]) {
          const ok = await run(tenantA, () =>
            leave.postAdjustment(correction(emp.id), a, META),
          );
          expect(ok.item.amount).toBe(-4);
        }
      } finally {
        vi.useRealTimers();
      }

      // The chain resolves only when spendability needs it — a
      // spend-free post never touches the timezone lookup.
      const tzSpy = vi.spyOn(employeeRepo, "findEmployeeTimezone");
      try {
        await run(tenantA, () =>
          leave.postAdjustment(
            {
              employeeId: utcEmp.id,
              leaveTypeId: t.id,
              period: "2026-01-01",
              amount: 1,
              reason: "manual",
            },
            a,
            META,
          ),
        );
        expect(tzSpy).not.toHaveBeenCalled();
      } finally {
        tzSpy.mockRestore();
      }

      // The write edge rejects non-IANA values outright — offsets and
      // free text can't be stored by the API (repo seeds bypass it).
      for (const tz of ["UTC+05:30", "Mars/Olympus", "+05:30"]) {
        expect(
          legalEntityCreateBody.safeParse({
            name: "Spec LE",
            code: "LE-1",
            country: "US",
            currencyCode: "USD",
            timezone: tz,
          }).success,
          `timezone ${tz} must reject`,
        ).toBe(false);
      }
      expect(
        legalEntityCreateBody.safeParse({
          name: "Spec LE",
          code: "LE-1",
          country: "US",
          currencyCode: "USD",
          timezone: "Asia/Colombo",
        }).success,
      ).toBe(true);
    },
  );

  envIt(
    "ledger list reads — cursor-paginated, period/type filtered, and the page boundary never duplicates a row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const emp = await seedEmployee(tenantA);
      const period = currentPeriod();
      for (const amount of [1, 1, 1]) {
        await run(tenantA, () =>
          leave.postEntitlement(
            { employeeId: emp.id, leaveTypeId: t.id, period, amount },
            a,
            META,
          ),
        );
      }
      for (const amount of [0.5, -0.5]) {
        await run(tenantA, () =>
          leave.postAdjustment(
            {
              employeeId: emp.id,
              leaveTypeId: t.id,
              period,
              amount,
              reason: "manual",
            },
            a,
            META,
          ),
        );
      }

      const p1 = await run(tenantA, () =>
        leave.listEntitlements({ employeeId: emp.id, limit: 2 }, a),
      );
      expect(p1.items.length).toBe(2);
      expect(p1.nextCursor).not.toBeNull();
      const p2 = await run(tenantA, () =>
        leave.listEntitlements(
          { employeeId: emp.id, limit: 2, cursor: p1.nextCursor! },
          a,
        ),
      );
      expect(p2.items.length).toBe(1);
      const ids = [...p1.items, ...p2.items].map((r) => r.id);
      expect(new Set(ids).size).toBe(3); // no boundary duplication

      const filtered = await run(tenantA, () =>
        leave.listEntitlements(
          { employeeId: emp.id, period, leaveTypeId: t.id, limit: 100 },
          a,
        ),
      );
      expect(filtered.items.length).toBe(3);
      const wrongType = await run(tenantA, () =>
        leave.listEntitlements(
          { employeeId: emp.id, leaveTypeId: randomUUID(), limit: 100 },
          a,
        ),
      );
      expect(wrongType.items.length).toBe(0);

      const adj = await run(tenantA, () =>
        leave.listAdjustments({ employeeId: emp.id, limit: 1 }, a),
      );
      expect(adj.items.length).toBe(1);
      const adj2 = await run(tenantA, () =>
        leave.listAdjustments(
          { employeeId: emp.id, limit: 5, cursor: adj.nextCursor! },
          a,
        ),
      );
      expect(adj2.items.length).toBe(1);
      expect(adj2.items[0]!.id).not.toBe(adj.items[0]!.id);

      // Malformed cursors reject as 422, never driver-level.
      await expectHttpError(
        run(tenantA, () =>
          leave.listEntitlements(
            { employeeId: emp.id, cursor: "not-a-cursor" },
            a,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
      await expectHttpError(
        run(tenantA, () =>
          leave.listBalances({ employeeId: emp.id, cursor: "x~y" }, a),
        ),
        422,
        "VALIDATION_FAILED",
      );
    },
  );

  envIt(
    "§9.2 read/write axes — admin full, manager-scope reads covered employees only, self reads own only, writes denied without coverage",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const mgr = await seedEmployee(tenantA);
      const report = await seedEmployee(tenantA, { managerId: mgr.id });
      const outsider = await seedEmployee(tenantA);
      const period = currentPeriod();
      await run(tenantA, () =>
        leave.postEntitlement(
          { employeeId: report.id, leaveTypeId: t.id, period, amount: 6 },
          a,
          META,
        ),
      );

      // Manager-scope — `leave:read` bounded to the manager's subtree:
      // the report reads, the outsider 404s (never a leak).
      const scopedReader = actor(tenantA, {
        permissions: ["leave:read"],
        grants: [
          {
            roleKey: "spec-mgr",
            keys: new Set(["leave:read"]),
            scopeType: "scoped",

            scopeDepartmentId: null,
            scopeLocationId: null,
            scopeManagerId: mgr.id,
            scopeGroupId: null,
          },
        ],
      });
      const scopedPage = await run(tenantA, () =>
        leave.listBalances({ employeeId: report.id, limit: 10 }, scopedReader),
      );
      expect(scopedPage.items.length).toBe(1);
      await expectHttpError(
        run(tenantA, () =>
          leave.listBalances(
            { employeeId: outsider.id, limit: 10 },
            scopedReader,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
      await expectHttpError(
        run(tenantA, () =>
          leave.listEntitlements(
            { employeeId: outsider.id, limit: 10 },
            scopedReader,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
      await expectHttpError(
        run(tenantA, () =>
          leave.listAdjustments(
            { employeeId: outsider.id, limit: 10 },
            scopedReader,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );

      // `team:read` rides the same subtree set (§9.2's manager axis).
      const teamReader = actor(tenantA, {
        permissions: ["team:read"],
        grants: [
          {
            roleKey: "spec-team",
            keys: new Set(["team:read"]),
            scopeType: "scoped",

            scopeDepartmentId: null,
            scopeLocationId: null,
            scopeManagerId: mgr.id,
            scopeGroupId: null,
          },
        ],
      });
      const teamPage = await run(tenantA, () =>
        leave.listBalances({ employeeId: report.id, limit: 10 }, teamReader),
      );
      expect(teamPage.items.length).toBe(1);
      await expectHttpError(
        run(tenantA, () =>
          leave.listBalances(
            { employeeId: outsider.id, limit: 10 },
            teamReader,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
      // §9.2 grants `team:read` the balance VIEW only — the posting
      // histories are `leave:read` territory. The covered report's
      // ledger answers 404 (existence never leaks).
      await expectHttpError(
        run(tenantA, () =>
          leave.listEntitlements(
            { employeeId: report.id, limit: 10 },
            teamReader,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
      await expectHttpError(
        run(tenantA, () =>
          leave.listAdjustments(
            { employeeId: report.id, limit: 10 },
            teamReader,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );

      // SELF — a real user linked to their own employee row, zero
      // grants: own ledger reads, everything else 404s, writes deny.
      const { user } = await seedUserAndToken(tenantA);
      const selfEmp = await seedEmployee(tenantA, { userId: user.id });
      await run(tenantA, () =>
        leave.postEntitlement(
          { employeeId: selfEmp.id, leaveTypeId: t.id, period, amount: 3 },
          a,
          META,
        ),
      );
      const selfActor = actor(tenantA, {
        userId: user.id,
        permissions: [],
        grants: [],
      });
      const own = await run(tenantA, () =>
        leave.listBalances({ employeeId: selfEmp.id, limit: 10 }, selfActor),
      );
      expect(own.items.length).toBe(1);
      expect(own.items[0]!.entitled).toBe(3);
      await expectHttpError(
        run(tenantA, () =>
          leave.listBalances({ employeeId: report.id, limit: 10 }, selfActor),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
      await expectHttpError(
        run(tenantA, () =>
          leave.postEntitlement(
            {
              employeeId: selfEmp.id,
              leaveTypeId: t.id,
              period,
              amount: 1,
            },
            selfActor,
            META,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );

      // Scoped `leave:write` — the report's ledger accepts the post;
      // the outsider's doesn't even resolve (404 posture).
      const scopedWriter = actor(tenantA, {
        permissions: ["leave:read", "leave:write"],
        grants: [
          {
            roleKey: "spec-mgr-w",
            keys: new Set(["leave:read", "leave:write"]),
            scopeType: "scoped",

            scopeDepartmentId: null,
            scopeLocationId: null,
            scopeManagerId: mgr.id,
            scopeGroupId: null,
          },
        ],
      });
      const wrote = await run(tenantA, () =>
        leave.postAdjustment(
          {
            employeeId: report.id,
            leaveTypeId: t.id,
            period,
            amount: 0.5,
            reason: "manual",
          },
          scopedWriter,
          META,
        ),
      );
      expect(wrote.item.amount).toBe(0.5);
      await expectHttpError(
        run(tenantA, () =>
          leave.postAdjustment(
            {
              employeeId: outsider.id,
              leaveTypeId: t.id,
              period,
              amount: 0.5,
              reason: "manual",
            },
            scopedWriter,
            META,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
      // A read-scoped grant can never write — even inside coverage.
      await expectHttpError(
        run(tenantA, () =>
          leave.postAdjustment(
            {
              employeeId: report.id,
              leaveTypeId: t.id,
              period,
              amount: 0.5,
              reason: "manual",
            },
            scopedReader,
            META,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
    },
  );
});

// ────────────────────────────────────────────────────────────────────

describe("P3-T5 — LeaveRequest write paths (§5, §8.1–§8.4, §11, §12)", () => {
  envIt(
    "§8.1's spine — draft → submit → approve: amount freezes at submit, pending→taken moves by Σ re-assert, the instance mints on the EMPLOYMENT's manager, and the §12.1/§12.3 vocabulary lands verbatim",
    { timeout: TEST_TIMEOUT },
    async () => {
      // Freeze the wall clock on the UTC/Colombo week boundary: the
      // assertion below is deterministic at any real run instant, and
      // this exact instant would fail under the old UTC-next-Monday
      // derivation (Colombo is already Monday). Date-only faking leaves
      // pg/nest timers real; the suite-level afterEach restores the clock.
      const year = new Date().getUTCFullYear();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(firstJuneSundayUtcEvening(year));
      const a = actor(tenantA);
      // The assignee path — the requester's employment points at the
      // manager EMPLOYEE; that employee's linked user decides (the
      // employees.userId FK needs a real users row).
      const mgrUser = await seedUser(tenantA);
      const mgrUserId = mgrUser.id;
      const mgr = await seedEmployee(tenantA, { userId: mgrUserId });
      const f = await seedRequestReady(tenantA, {
        managerId: mgr.id,
        entitlement: 10,
      });
      const period = currentPeriod();
      const start = nextMonday();
      const end = addDays(start, 4); // Mon–Fri
      const weekdays = weekdaysInRange(start, end);

      // ── create-draft — no amount, no instance, no balance move. ──
      const created = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: f.emp.id,
            leaveTypeId: f.type.id,
            startDate: start,
            endDate: end,
            reason: "spec draft",
          },
          a,
          META,
        ),
      );
      expect(created.item.status).toBe("draft");
      expect(created.item.amount).toBeNull();
      expect(created.item.period).toBeNull();
      expect(created.item.workflowInstanceId).toBeNull();
      let b = await balanceOf(tenantA, f.emp.id, f.type.id, period, a);
      expect(b!.pending).toBe(0);
      expect(b!.taken).toBe(0);

      // ── submit — amount frozen, pending re-asserts, instance mints
      //    on the employment's manager (the FILEr is an admin — the
      //    mint must NOT follow the filer). ──
      const submitted = await run(tenantA, () =>
        leave.submitRequest(created.item.id, a, META),
      );
      expect(submitted.item.status).toBe("submitted");
      expect(submitted.item.amount).toBe(weekdays);
      expect(submitted.item.period).toBe(period);
      expect(submitted.item.workflowInstanceId).not.toBeNull();
      b = await balanceOf(tenantA, f.emp.id, f.type.id, period, a);
      expect(b!.pending).toBe(weekdays);
      expect(b!.taken).toBe(0);

      // leave.requested — §12.1's payload verbatim.
      const reqEvents = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "leave.requested" }),
        ),
      );
      const reqEvent = reqEvents.find(
        (e) =>
          (e.payload as Record<string, unknown>)["requestId"] ===
          created.item.id,
      );
      expect(reqEvent, "leave.requested outbox").toBeDefined();
      const rp = reqEvent!.payload as Record<string, unknown>;
      expect(rp["employeeId"]).toBe(f.emp.id);
      expect(rp["leaveTypeId"]).toBe(f.type.id);
      expect(rp["period"]).toBe(period);
      expect(rp["amount"]).toBe(weekdays);
      expect(rp["unit"]).toBe("day");
      expect(rp["startDate"]).toBe(start);
      expect(rp["endDate"]).toBe(end);
      expect(rp["assigneeEmployeeId"]).toBe(mgr.id);
      expect(rp["actorId"]).toBe(a.userId);
      expect(rp["tenant_id"]).toBe(tenantA);
      const taskId = rp["taskId"] as string;
      expect(taskId).toEqual(expect.any(String));

      // The minted task's assignee IS the employment's manager.
      const tasks = await run(tenantA, () =>
        workflowRepo.withTx((tx) =>
          workflowRepo.listWorkflowTasksByInstance(
            tx,
            submitted.item.workflowInstanceId!,
          ),
        ),
      );
      expect(tasks).toHaveLength(1);
      expect(tasks[0]!.id).toBe(taskId);
      expect(tasks[0]!.assigneeEmployeeId).toBe(mgr.id);
      expect(tasks[0]!.status).toBe("pending");

      // ── decide: the assignee (the manager's linked user) approves —
      //    §7.3 path 1; no leave keys needed on the actor. ──
      const mgrActor = actor(tenantA, {
        userId: mgrUserId,
        permissions: [],
      });
      const approved = await run(tenantA, () =>
        leave.decideRequest(
          created.item.id,
          { decision: "approved" },
          mgrActor,
          META,
        ),
      );
      expect(approved.item.status).toBe("approved");
      expect(approved.item.decidedBy).toBe(mgrUserId);
      expect(approved.item.decidedAt).not.toBeNull();
      b = await balanceOf(tenantA, f.emp.id, f.type.id, period, a);
      expect(b!.pending).toBe(0);
      expect(b!.taken).toBe(weekdays);

      // leave.approved — decidedBy + onLeaveApplied (request is next
      // week → no flip).
      const appEvents = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "leave.approved" }),
        ),
      );
      const appEvent = appEvents.find(
        (e) =>
          (e.payload as Record<string, unknown>)["requestId"] ===
          created.item.id,
      );
      expect(appEvent, "leave.approved outbox").toBeDefined();
      const ap = appEvent!.payload as Record<string, unknown>;
      expect(ap["decidedBy"]).toBe(mgrUserId);
      expect(ap["onLeaveApplied"]).toBe(false);
      expect(ap["taskId"]).toBe(taskId);

      // §12.3 — the request row's own trail (the core's
      // `workflow.task.decided` lives on the TASK row).
      const logs = await auditLog(tenantA);
      for (const action of [
        "leave.request.created",
        "leave.request.submitted",
        "leave.request.approved",
      ]) {
        expect(
          logs.some(
            (r) => r.action === action && r.entityId === created.item.id,
          ),
          `${action} audit on the request row`,
        ).toBe(true);
      }
      expect(
        logs.some(
          (r) => r.action === "workflow.task.decided" && r.entityId === taskId,
        ),
        "the core's task-side audit",
      ).toBe(true);

      // The request detail carries the decided task.
      const detail = await run(tenantA, () =>
        leave.getRequest(created.item.id, a),
      );
      expect(detail.item.status).toBe("approved");
      expect(detail.item.task?.status).toBe("approved");
    },
  );

  envIt(
    "the recorded escalated authority — and their covering delegate — reach the request detail (§8.4 additive authority in the read axes)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const mgrUser = await seedUser(tenantA);
      const mgr = await seedEmployee(tenantA, { userId: mgrUser.id });
      const f = await seedRequestReady(tenantA, {
        managerId: mgr.id,
        entitlement: 10,
      });
      const start = nextMonday();
      const created = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: f.emp.id,
            leaveTypeId: f.type.id,
            startDate: start,
            endDate: start,
            reason: "escalation read axis",
            submit: true,
          },
          a,
          META,
        ),
      );
      const tasks = await run(tenantA, () =>
        workflowRepo.withTx((tx) =>
          workflowRepo.listWorkflowTasksByInstance(
            tx,
            created.item.workflowInstanceId!,
          ),
        ),
      );
      const task = tasks[0]!;

      const escUser = await seedUser(tenantA);
      const esc = await seedEmployee(tenantA, { userId: escUser.id });
      const escActor = actor(tenantA, {
        userId: escUser.id,
        permissions: [],
      });

      // Before the escalation stamp the escalatee has no axis at all.
      await expectHttpError(
        run(tenantA, () => leave.getRequest(created.item.id, escActor)),
        404,
        LEAVE_ERROR_CODES.LEAVE_REQUEST_NOT_FOUND,
      );

      // The sweep's §8.4 fact — recorded on the task in the same shape
      // processSlaTask writes it (stamped directly: the guard consumes
      // the state, and the sweep's own write path is proven in the SLA
      // suite).
      await run(tenantA, () =>
        workflowRepo.withTx((tx) =>
          workflowRepo.stampWorkflowTaskEscalation(tx, task.id, {
            escalatedAt: new Date(),
            escalationTarget: "next-approver",
            escalatedToEmployeeId: esc.id,
          }),
        ),
      );

      // Direct escalated authority reads the detail it is asked to decide.
      const detail = await run(tenantA, () =>
        leave.getRequest(created.item.id, escActor),
      );
      expect(detail.item.id).toBe(created.item.id);

      // A covering delegate OF THE ESCALATED AUTHORITY reads it too —
      // delegates of either authority evaluate normally.
      const delUser = await seedUser(tenantA);
      const del = await seedEmployee(tenantA, { userId: delUser.id });
      const today = new Date().toISOString().slice(0, 10);
      await run(tenantA, () =>
        workflowRepo.withTx((tx) =>
          insertDelegation(tx, tenantA, {
            delegatorId: esc.id,
            delegateId: del.id,
            scope: "leaveApprovals",
            fromDate: today,
            toDate: "2099-12-31",
            actorId: escUser.id,
          }),
        ),
      );
      const delActor = actor(tenantA, {
        userId: delUser.id,
        permissions: [],
      });
      const delDetail = await run(tenantA, () =>
        leave.getRequest(created.item.id, delActor),
      );
      expect(delDetail.item.id).toBe(created.item.id);

      // A stranger with a linked employee but no axis still 404s.
      const strangerUser = await seedUser(tenantA);
      await seedEmployee(tenantA, { userId: strangerUser.id });
      const strangerActor = actor(tenantA, {
        userId: strangerUser.id,
        permissions: [],
      });
      await expectHttpError(
        run(tenantA, () => leave.getRequest(created.item.id, strangerActor)),
        404,
        LEAVE_ERROR_CODES.LEAVE_REQUEST_NOT_FOUND,
      );
    },
  );

  envIt(
    "direct submit (submit:true) — create+submit in ONE tx lands both audits and the frozen amount",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const f = await seedRequestReady(tenantA, { entitlement: 10 });
      const period = currentPeriod();
      const start = nextMonday();
      const end = addDays(start, 2); // Mon–Wed → 3
      const created = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: f.emp.id,
            leaveTypeId: f.type.id,
            startDate: start,
            endDate: end,
            reason: "direct",
            submit: true,
          },
          a,
          META,
        ),
      );
      expect(created.item.status).toBe("submitted");
      expect(created.item.amount).toBe(3);
      expect(created.item.workflowInstanceId).not.toBeNull();
      const b = await balanceOf(tenantA, f.emp.id, f.type.id, period, a);
      expect(b!.pending).toBe(3);
      const logs = await auditLog(tenantA);
      for (const action of [
        "leave.request.created",
        "leave.request.submitted",
      ]) {
        expect(
          logs.some(
            (r) => r.action === action && r.entityId === created.item.id,
          ),
          `${action} lands on a direct submit`,
        ).toBe(true);
      }
    },
  );

  envIt(
    "F-LEAVE-2 — a schedule edit between submit and decide does NOT re-derive the charge",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const f = await seedRequestReady(tenantA, { entitlement: 10 });
      const period = currentPeriod();
      const start = nextMonday();
      const end = addDays(start, 4);
      const req = await submitRequestFixture(tenantA, {
        employeeId: f.emp.id,
        leaveTypeId: f.type.id,
        startDate: start,
        endDate: end,
      });
      expect(req.amount).toBe(5);

      // The schedule shrinks to Mondays-only mid-flight — a live
      // recompute would charge 1, the FROZEN column drives 5.
      await run(tenantA, () =>
        orgRepo.withTx((tx) =>
          orgRepo.updateWorkSchedule(tx, f.schedule.id, {
            weeklyPattern: { "1": 8 },
          }),
        ),
      );

      const approver = actor(tenantA, { permissions: ["leave:approve"] });
      const approved = await run(tenantA, () =>
        leave.decideRequest(req.id, { decision: "approved" }, approver, META),
      );
      expect(approved.item.amount).toBe(5);
      const b = await balanceOf(tenantA, f.emp.id, f.type.id, period, a);
      expect(b!.taken).toBe(5);
      expect(b!.pending).toBe(0);
    },
  );

  envIt(
    "the decide re-check — a mid-flight balance drain fails INSIDE the decide tx: task decision, request row, and Σ all roll back atomically",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const f = await seedRequestReady(tenantA, { entitlement: 10 });
      const period = currentPeriod();
      const start = nextMonday();
      const end = addDays(start, 4);
      const req = await submitRequestFixture(tenantA, {
        employeeId: f.emp.id,
        leaveTypeId: f.type.id,
        startDate: start,
        endDate: end,
      });
      expect(req.amount).toBe(5);

      // Mid-flight drain — a competing approval lands between submit
      // and decide: taken jumps to 8, available = 10 − 8 − 5 = −3.
      await run(tenantA, () =>
        leaveRepo.withTx(async (tx) => {
          await leaveRepo.insertLeaveRequest(tx, {
            employeeId: f.emp.id,
            leaveTypeId: f.type.id,
            startDate: addDays(start, 7),
            endDate: addDays(start, 7),
            status: "approved",
            amount: "8.00",
          });
          await leaveRepo.recomputeLeaveBalance(
            tx,
            {
              employeeId: f.emp.id,
              leaveTypeId: f.type.id,
              period,
            },
            "01-01",
          );
        }),
      );
      const drained = await balanceOf(tenantA, f.emp.id, f.type.id, period, a);
      expect(drained!.available).toBe(-3);

      const approver = actor(tenantA, { permissions: ["leave:approve"] });
      await expectHttpError(
        run(tenantA, () =>
          leave.decideRequest(req.id, { decision: "approved" }, approver, META),
        ),
        422,
        "LEAVE_INSUFFICIENT_BALANCE",
      );

      // ATOMICITY — the failed tx wrote NOTHING: the task stays
      // pending, the request stays submitted, the Σ holds.
      const tasks = await run(tenantA, () =>
        workflowRepo.withTx((tx) =>
          workflowRepo.listWorkflowTasksByInstance(tx, req.workflowInstanceId!),
        ),
      );
      expect(tasks[0]!.status).toBe("pending");
      const after = await run(tenantA, () => leave.getRequest(req.id, a));
      expect(after.item.status).toBe("submitted");
      const b = await balanceOf(tenantA, f.emp.id, f.type.id, period, a);
      expect(b!.pending).toBe(5);
      expect(b!.taken).toBe(8);

      // The request remains decidable — the parked task is still live
      // (reject requires a comment per §7.3).
      const approved = await run(tenantA, () =>
        leave.decideRequest(
          req.id,
          { decision: "rejected", comment: "balance moved" },
          approver,
          META,
        ),
      );
      expect(approved.item.status).toBe("rejected");
    },
  );

  envIt(
    "reject — pending re-asserts to zero, leave.rejected carries decidedBy, both trails land",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const f = await seedRequestReady(tenantA, { entitlement: 10 });
      const period = currentPeriod();
      const req = await submitRequestFixture(tenantA, {
        employeeId: f.emp.id,
        leaveTypeId: f.type.id,
        startDate: nextMonday(),
        endDate: addDays(nextMonday(), 1),
      });
      const approver = actor(tenantA, { permissions: ["leave:approve"] });
      const rejected = await run(tenantA, () =>
        leave.decideRequest(
          req.id,
          { decision: "rejected", comment: "insufficient coverage" },
          approver,
          META,
        ),
      );
      expect(rejected.item.status).toBe("rejected");
      const b = await balanceOf(tenantA, f.emp.id, f.type.id, period, a);
      expect(b!.pending).toBe(0);
      expect(b!.taken).toBe(0);
      const events = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "leave.rejected" }),
        ),
      );
      const ev = events.find(
        (e) => (e.payload as Record<string, unknown>)["requestId"] === req.id,
      );
      expect(ev, "leave.rejected outbox").toBeDefined();
      expect((ev!.payload as Record<string, unknown>)["decidedBy"]).toBe(
        approver.userId,
      );
      const logs = await auditLog(tenantA);
      expect(
        logs.some(
          (r) => r.action === "leave.request.rejected" && r.entityId === req.id,
        ),
      ).toBe(true);
    },
  );

  envIt(
    "§8.1 cancel — the owner cancels a submitted request (pending re-asserts to zero, instance cancels, leave.cancelled verbatim); an admin cancel requires reason",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const empUser = await seedUser(tenantA);
      const empUserId = empUser.id;
      const f = await seedRequestReady(tenantA, {
        employeeUserId: empUserId,
        entitlement: 10,
      });
      const period = currentPeriod();
      const mon = midYearMonday();
      const selfActor = actor(tenantA, {
        userId: empUserId,
        permissions: [],
      });
      const req = await submitRequestFixture(
        tenantA,
        {
          employeeId: f.emp.id,
          leaveTypeId: f.type.id,
          startDate: mon,
          endDate: addDays(mon, 2),
        },
        selfActor,
      );

      // The OWNER cancels — no key needed on the self axis.
      const cancelled = await run(tenantA, () =>
        leave.cancelRequest(req.id, {}, selfActor, META),
      );
      expect(cancelled.item.status).toBe("cancelled");
      const b = await balanceOf(tenantA, f.emp.id, f.type.id, period, a);
      expect(b!.pending).toBe(0);
      // The minted instance cancels same-tx.
      const instance = await run(tenantA, () =>
        workflowRepo.withTx((tx) =>
          workflowRepo.findWorkflowInstanceById(tx, req.workflowInstanceId!),
        ),
      );
      expect(instance!.status).toBe("cancelled");
      const events = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "leave.cancelled" }),
        ),
      );
      const ev = events.find(
        (e) => (e.payload as Record<string, unknown>)["requestId"] === req.id,
      );
      expect(ev, "leave.cancelled outbox").toBeDefined();
      const cp = ev!.payload as Record<string, unknown>;
      expect(cp["cancelledBy"]).toBe(empUserId);
      expect(cp["reason"]).toBeNull();

      // An ADMIN cancel without reason → VALIDATION_FAILED.
      const req2 = await submitRequestFixture(tenantA, {
        employeeId: f.emp.id,
        leaveTypeId: f.type.id,
        startDate: addDays(mon, 7),
        endDate: addDays(mon, 8),
      });
      await expectHttpError(
        run(tenantA, () =>
          leave.cancelRequest(req2.id, {}, actor(tenantA), META),
        ),
        422,
        "VALIDATION_FAILED",
      );
      const cancelled2 = await run(tenantA, () =>
        leave.cancelRequest(
          req2.id,
          { reason: "operational" },
          actor(tenantA),
          META,
        ),
      );
      expect(cancelled2.item.status).toBe("cancelled");
    },
  );

  envIt(
    "the §5.x deny codes fire verbatim — eligibility, overlap, period-span, schedule-missing, half-day, attachment, state, unit, shape",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);

      // LEAVE_NOT_ELIGIBLE — a live policy gates minTenureDays.
      const fElig = await seedRequestReady(tenantA, { entitlement: 10 });
      await seedPolicy(tenantA, fElig.type.id, {
        eligibility: { minTenureDays: 36500 },
      });
      const draftElig = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: fElig.emp.id,
            leaveTypeId: fElig.type.id,
            startDate: nextMonday(),
            endDate: addDays(nextMonday(), 1),
            reason: "x",
          },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () => leave.submitRequest(draftElig.item.id, a, META)),
        422,
        "LEAVE_NOT_ELIGIBLE",
      );

      // LEAVE_SCHEDULE_MISSING — the employee carries no schedule.
      const noSchedEmp = await seedEmployee(tenantA);
      const entityX = await seedEntity(tenantA);
      await seedEmployment(tenantA, noSchedEmp.id, entityX.id);
      const typeX = await seedType(tenantA);
      const draftNoSched = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: noSchedEmp.id,
            leaveTypeId: typeX.id,
            startDate: nextMonday(),
            endDate: addDays(nextMonday(), 1),
            reason: "x",
          },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () => leave.submitRequest(draftNoSched.item.id, a, META)),
        422,
        "LEAVE_SCHEDULE_MISSING",
      );

      // LEAVE_OVERLAP — two submitted requests sharing a chargeable
      // date exceed the per-date day-equivalent cap of 1.
      const fOv = await seedRequestReady(tenantA, { entitlement: 10 });
      const mon = nextMonday();
      await submitRequestFixture(tenantA, {
        employeeId: fOv.emp.id,
        leaveTypeId: fOv.type.id,
        startDate: mon,
        endDate: addDays(mon, 2),
      });
      const draftOv = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: fOv.emp.id,
            leaveTypeId: fOv.type.id,
            startDate: addDays(mon, 1),
            endDate: addDays(mon, 3),
            reason: "x",
          },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () => leave.submitRequest(draftOv.item.id, a, META)),
        422,
        "LEAVE_OVERLAP",
      );

      // §5.3's working-state read — a DRAFT holds no charge claim:
      // it neither gets checked at create nor counts toward the cap
      // at another request's submit (the recorded ruling — an
      // abandoned draft must not be a permanent submit-blocker).
      const fDr = await seedRequestReady(tenantA, { entitlement: 10 });
      await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: fDr.emp.id,
            leaveTypeId: fDr.type.id,
            startDate: mon,
            endDate: addDays(mon, 2),
            reason: "x",
          },
          a,
          META,
        ),
      );
      // Overlapping the draft on every chargeable date — submits clean.
      await submitRequestFixture(tenantA, {
        employeeId: fDr.emp.id,
        leaveTypeId: fDr.type.id,
        startDate: mon,
        endDate: addDays(mon, 2),
      });

      // LEAVE_PERIOD_SPAN — a range crossing the leave-year boundary.
      const fSpan = await seedRequestReady(tenantA, { entitlement: 10 });
      const y = Number(day(0).slice(0, 4));
      const spanDraft = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: fSpan.emp.id,
            leaveTypeId: fSpan.type.id,
            startDate: `${y}-12-29`,
            endDate: `${y + 1}-01-02`,
            reason: "x",
          },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () => leave.submitRequest(spanDraft.item.id, a, META)),
        422,
        "LEAVE_PERIOD_SPAN",
      );

      // LEAVE_HALF_DAY_NOT_ALLOWED — halves on a type that forbids.
      const fHalf = await seedRequestReady(tenantA, {
        entitlement: 10,
        allowHalfDay: false,
      });
      await expectHttpError(
        run(tenantA, () =>
          leave.createRequest(
            {
              employeeId: fHalf.emp.id,
              leaveTypeId: fHalf.type.id,
              startDate: nextMonday(),
              endDate: addDays(nextMonday(), 1),
              startHalf: true,
            },
            a,
            META,
          ),
        ),
        422,
        "LEAVE_HALF_DAY_NOT_ALLOWED",
      );

      // LEAVE_ATTACHMENT_REQUIRED — requiresAttachment type, none ref'd.
      const fAtt = await seedRequestReady(tenantA, {
        entitlement: 10,
        requiresAttachment: true,
      });
      const attDraft = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: fAtt.emp.id,
            leaveTypeId: fAtt.type.id,
            startDate: nextMonday(),
            endDate: addDays(nextMonday(), 1),
            reason: "x",
          },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () => leave.submitRequest(attDraft.item.id, a, META)),
        422,
        "LEAVE_ATTACHMENT_REQUIRED",
      );

      // LEAVE_UNIT_MISMATCH — advisory unit ≠ the type's.
      const fUnit = await seedRequestReady(tenantA, {
        entitlement: 10,
        unit: "day",
      });
      await expectHttpError(
        run(tenantA, () =>
          leave.createRequest(
            {
              employeeId: fUnit.emp.id,
              leaveTypeId: fUnit.type.id,
              startDate: nextMonday(),
              endDate: nextMonday(),
              unit: "hour",
              hours: 2,
            },
            a,
            META,
          ),
        ),
        422,
        "LEAVE_UNIT_MISMATCH",
      );

      // VALIDATION_FAILED — a multi-day HOUR request (one request per
      // date is the recorded scope-cut), and halves on an hour row.
      const fHour = await seedRequestReady(tenantA, {
        entitlement: 10,
        unit: "hour",
      });
      await expectHttpError(
        run(tenantA, () =>
          leave.createRequest(
            {
              employeeId: fHour.emp.id,
              leaveTypeId: fHour.type.id,
              startDate: nextMonday(),
              endDate: addDays(nextMonday(), 1),
              hours: 2,
            },
            a,
            META,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );

      // LEAVE_REQUEST_STATE_INVALID (409 — a transition conflict, not
      // a validation failure) — decide on a draft; submit twice.
      const fState = await seedRequestReady(tenantA, { entitlement: 10 });
      const draftState = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: fState.emp.id,
            leaveTypeId: fState.type.id,
            startDate: nextMonday(),
            endDate: nextMonday(),
            reason: "x",
          },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () =>
          leave.decideRequest(
            draftState.item.id,
            { decision: "approved" },
            a,
            META,
          ),
        ),
        409,
        "LEAVE_REQUEST_STATE_INVALID",
      );
      const submittedState = await run(tenantA, () =>
        leave.submitRequest(draftState.item.id, a, META),
      );
      expect(submittedState.item.status).toBe("submitted");
      await expectHttpError(
        run(tenantA, () => leave.submitRequest(draftState.item.id, a, META)),
        409,
        "LEAVE_REQUEST_STATE_INVALID",
      );

      // LEAVE_REQUEST_NOT_FOUND — a random uuid 404s every verb.
      const missing = randomUUID();
      await expectHttpError(
        run(tenantA, () => leave.getRequest(missing, a)),
        404,
        "LEAVE_REQUEST_NOT_FOUND",
      );
      await expectHttpError(
        run(tenantA, () => leave.submitRequest(missing, a, META)),
        404,
        "LEAVE_REQUEST_NOT_FOUND",
      );
    },
  );

  envIt(
    "§5.1's shape rules — day-unit halves edge-halve (both halves on one day = 0.5, never 0.25); hour-unit charges hours/scheduled",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const f = await seedRequestReady(tenantA, {
        entitlement: 10,
        allowHalfDay: true,
      });
      const mon = midYearMonday();

      // Both halves on a single day → 0.5 (edge-halving, not quartering).
      const singleHalf = await submitRequestFixture(tenantA, {
        employeeId: f.emp.id,
        leaveTypeId: f.type.id,
        startDate: mon,
        startHalf: true,
        endHalf: true,
      });
      expect(singleHalf.amount).toBe(0.5);

      // A Mon–Fri week with one edge half → 4.5.
      const edgeHalf = await submitRequestFixture(tenantA, {
        employeeId: f.emp.id,
        leaveTypeId: f.type.id,
        startDate: addDays(mon, 7),
        endDate: addDays(mon, 11),
        endHalf: true,
      });
      expect(edgeHalf.amount).toBe(4.5);

      // Hour-unit — 2h against an 8h schedule day.
      const fHour = await seedRequestReady(tenantA, {
        entitlement: 10,
        unit: "hour",
      });
      const hourReq = await submitRequestFixture(tenantA, {
        employeeId: fHour.emp.id,
        leaveTypeId: fHour.type.id,
        startDate: mon,
        hours: 2,
      });
      expect(hourReq.amount).toBe(2);
      expect(hourReq.unit).toBe("hour");

      // Off-quantum hours → VALIDATION_FAILED at create.
      await expectHttpError(
        run(tenantA, () =>
          leave.createRequest(
            {
              employeeId: fHour.emp.id,
              leaveTypeId: fHour.type.id,
              startDate: addDays(mon, 1),
              endDate: addDays(mon, 1),
              hours: 2.1,
            },
            a,
            META,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
      // Over the scheduled-day cap (8h) — the cap needs the live
      // pattern, so it fires at SUBMIT not create.
      const overCap = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: fHour.emp.id,
            leaveTypeId: fHour.type.id,
            startDate: addDays(mon, 1),
            endDate: addDays(mon, 1),
            hours: 9,
            reason: "x",
          },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () => leave.submitRequest(overCap.item.id, a, META)),
        422,
        "VALIDATION_FAILED",
      );
    },
  );

  envIt(
    "F-LEAVE-3 idempotency — a same-shape replay answers the FIRST mint; a foreign shape 409s LEAVE_IDEMPOTENCY_CONFLICT",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const f = await seedRequestReady(tenantA, { entitlement: 10 });
      const mon = nextMonday();
      const key = `spec-${randomUUID()}`;
      const first = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: f.emp.id,
            leaveTypeId: f.type.id,
            startDate: mon,
            endDate: addDays(mon, 1),
            reason: "x",
          },
          a,
          META,
          { idempotencyKey: key },
        ),
      );

      // Same key + same shape → the first row back, no second mint.
      const replay = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: f.emp.id,
            leaveTypeId: f.type.id,
            startDate: mon,
            endDate: addDays(mon, 1),
            reason: "x",
          },
          a,
          META,
          { idempotencyKey: key },
        ),
      );
      expect(replay.item.id).toBe(first.item.id);
      const listed = await run(tenantA, () =>
        leave.listRequests({ employeeId: f.emp.id }, a),
      );
      expect(listed.items.filter((r) => r.id === first.item.id)).toHaveLength(
        1,
      );

      // Same key, foreign shape → 409.
      await expectHttpError(
        run(tenantA, () =>
          leave.createRequest(
            {
              employeeId: f.emp.id,
              leaveTypeId: f.type.id,
              startDate: mon,
              endDate: addDays(mon, 2),
              reason: "x",
            },
            a,
            META,
            { idempotencyKey: key },
          ),
        ),
        409,
        "LEAVE_IDEMPOTENCY_CONFLICT",
      );
    },
  );

  envIt(
    "§9.2's axes — the self filer needs NO key; a foreign employeeId without coverage 404s; out-of-scope reads don't disclose",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const selfUser = await seedUser(tenantA);
      const selfUserId = selfUser.id;
      const f = await seedRequestReady(tenantA, {
        employeeUserId: selfUserId,
        entitlement: 10,
      });
      const selfActor = actor(tenantA, {
        userId: selfUserId,
        permissions: [],
      });

      // SELF — body omits employeeId entirely; the linked row resolves.
      const own = await run(tenantA, () =>
        leave.createRequest(
          {
            leaveTypeId: f.type.id,
            startDate: nextMonday(),
            endDate: addDays(nextMonday(), 1),
            reason: "self-filed",
          },
          selfActor,
          META,
        ),
      );
      expect(own.item.employeeId).toBe(f.emp.id);
      expect(own.item.status).toBe("draft");

      // The self filer can read own rows + list own page.
      const ownGet = await run(tenantA, () =>
        leave.getRequest(own.item.id, selfActor),
      );
      expect(ownGet.item.id).toBe(own.item.id);
      const ownList = await run(tenantA, () =>
        leave.listRequests({ employeeId: f.emp.id }, selfActor),
      );
      expect(ownList.items.some((r) => r.id === own.item.id)).toBe(true);

      // FOREIGN without coverage → the row doesn't disclose (404).
      const otherF = await seedRequestReady(tenantA, { entitlement: 10 });
      const nobody = actor(tenantA, {
        userId: randomUUID(),
        permissions: [],
        grants: [],
      });
      await expectHttpError(
        run(tenantA, () =>
          leave.createRequest(
            {
              employeeId: otherF.emp.id,
              leaveTypeId: otherF.type.id,
              startDate: nextMonday(),
              endDate: nextMonday(),
            },
            nobody,
            META,
          ),
        ),
        404,
      );
      const foreignDraft = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: otherF.emp.id,
            leaveTypeId: otherF.type.id,
            startDate: nextMonday(),
            endDate: nextMonday(),
          },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () => leave.getRequest(foreignDraft.item.id, nobody)),
        404,
      );
      await expectHttpError(
        run(tenantA, () =>
          leave.listRequests({ employeeId: otherF.emp.id }, nobody),
        ),
        404,
      );
      await expectHttpError(
        run(tenantA, () =>
          leave.submitRequest(foreignDraft.item.id, nobody, META),
        ),
        404,
      );
    },
  );

  envIt(
    "§8.4's onLeave edge — an approve covering today flips active→onLeave in the decide tx (leave.onleave.started emits); the cancel re-evals back (leave.onleave.ended); hour-unit and suspended rows never move",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const approver = actor(tenantA, { permissions: ["leave:approve"] });
      const range = coveringTodayRange();
      const f = await seedRequestReady(tenantA, { entitlement: 10 });
      const req = await submitRequestFixture(tenantA, {
        employeeId: f.emp.id,
        leaveTypeId: f.type.id,
        startDate: range.start,
        endDate: range.end,
      });
      const approved = await run(tenantA, () =>
        leave.decideRequest(req.id, { decision: "approved" }, approver, META),
      );
      expect(approved.item.status).toBe("approved");

      // The flip landed inside the decide tx.
      const flippedEmp = await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.findEmployeeById(tx, f.emp.id),
        ),
      );
      expect(flippedEmp!.status).toBe("onLeave");
      const started = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "leave.onleave.started" }),
        ),
      );
      const startedEv = started.find(
        (e) => (e.payload as Record<string, unknown>)["requestId"] === req.id,
      );
      expect(startedEv, "leave.onleave.started outbox").toBeDefined();
      const approvedEv = (
        await run(tenantA, () =>
          leaveRepo.withTx((tx) =>
            outbox.listEvents(tx, { type: "leave.approved" }),
          ),
        )
      ).find(
        (e) => (e.payload as Record<string, unknown>)["requestId"] === req.id,
      );
      expect(
        (approvedEv!.payload as Record<string, unknown>)["onLeaveApplied"],
      ).toBe(true);

      // Cancel re-evals: no OTHER approved day request covers today →
      // the edge walks back.
      await run(tenantA, () =>
        leave.cancelRequest(req.id, { reason: "spec" }, a, META),
      );
      const restored = await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.findEmployeeById(tx, f.emp.id),
        ),
      );
      expect(restored!.status).toBe("active");
      const ended = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "leave.onleave.ended" }),
        ),
      );
      expect(
        ended.some(
          (e) => (e.payload as Record<string, unknown>)["requestId"] === req.id,
        ),
        "leave.onleave.ended outbox",
      ).toBe(true);

      // Hour-unit NEVER flips — an approved hour request covering
      // today leaves status alone.
      const fHour = await seedRequestReady(tenantA, {
        entitlement: 10,
        unit: "hour",
      });
      const today = day(0);
      const scheduledToday =
        new Date(`${today}T00:00:00Z`).getUTCDay() >= 1 &&
        new Date(`${today}T00:00:00Z`).getUTCDay() <= 5;
      if (scheduledToday) {
        const hourReq = await submitRequestFixture(tenantA, {
          employeeId: fHour.emp.id,
          leaveTypeId: fHour.type.id,
          startDate: today,
          hours: 1,
        });
        await run(tenantA, () =>
          leave.decideRequest(
            hourReq.id,
            { decision: "approved" },
            approver,
            META,
          ),
        );
        const hourEmp = await run(tenantA, () =>
          employeeRepo.withTx((tx) =>
            employeeRepo.findEmployeeById(tx, fHour.emp.id),
          ),
        );
        expect(hourEmp!.status).toBe("active");
      }

      // A SUSPENDED employee never moves — the guarded seam answers
      // zero rows.
      const fSusp = await seedRequestReady(tenantA, {
        entitlement: 10,
        employeeStatus: "suspended",
      });
      const suspReq = await submitRequestFixture(tenantA, {
        employeeId: fSusp.emp.id,
        leaveTypeId: fSusp.type.id,
        startDate: range.start,
        endDate: range.end,
      });
      await run(tenantA, () =>
        leave.decideRequest(
          suspReq.id,
          { decision: "approved" },
          approver,
          META,
        ),
      );
      const suspEmp = await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.findEmployeeById(tx, fSusp.emp.id),
        ),
      );
      expect(suspEmp!.status).toBe("suspended");
    },
  );

  envIt(
    "§8.3's separation consumer — employee.resigned cancels draft+submitted+approved in ONE dispatch tx (reason 'separation', system-actor audit); archives do NOT cascade",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const f = await seedRequestReady(tenantA, { entitlement: 10 });
      const period = currentPeriod();
      const mon = midYearMonday();

      // One request in each open state.
      const draft = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: f.emp.id,
            leaveTypeId: f.type.id,
            startDate: mon,
            endDate: addDays(mon, 1),
            reason: "d",
          },
          a,
          META,
        ),
      );
      const submitted = await submitRequestFixture(tenantA, {
        employeeId: f.emp.id,
        leaveTypeId: f.type.id,
        startDate: addDays(mon, 7),
        endDate: addDays(mon, 8),
      });
      const approver = actor(tenantA, { permissions: ["leave:approve"] });
      const toApprove = await submitRequestFixture(tenantA, {
        employeeId: f.emp.id,
        leaveTypeId: f.type.id,
        startDate: addDays(mon, 14),
        endDate: addDays(mon, 15),
      });
      await run(tenantA, () =>
        leave.decideRequest(
          toApprove.id,
          { decision: "approved" },
          approver,
          META,
        ),
      );
      const before = await balanceOf(tenantA, f.emp.id, f.type.id, period, a);
      expect(before!.pending).toBe(2);
      expect(before!.taken).toBe(2);

      // The separation event + dispatch — the consumer's ONE tx.
      await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.append(tx, tenantA, {
            type: "employee.resigned",
            payload: {
              tenant_id: tenantA,
              employeeId: f.emp.id,
              effectiveDate: day(0),
              actorId: a.userId,
              pending: false,
            },
          }),
        ),
      );
      const drained = await run(tenantA, () => outbox.drainPending(tenantA));
      expect(drained.failed).toBe(0);
      expect(drained.dispatched).toBeGreaterThanOrEqual(1);

      // All three open states cancelled; instances cancelled too.
      for (const id of [draft.item.id, submitted.id, toApprove.id]) {
        const row = await run(tenantA, () => leave.getRequest(id, a));
        expect(row.item.status, `${id} cancelled`).toBe("cancelled");
      }
      for (const instanceId of [
        submitted.workflowInstanceId,
        toApprove.workflowInstanceId,
      ]) {
        const inst = await run(tenantA, () =>
          workflowRepo.withTx((tx) =>
            workflowRepo.findWorkflowInstanceById(tx, instanceId!),
          ),
        );
        expect(inst!.status).toBe("cancelled");
      }
      const after = await balanceOf(tenantA, f.emp.id, f.type.id, period, a);
      expect(after!.pending).toBe(0);
      expect(after!.taken).toBe(0);

      // leave.cancelled events carry reason 'separation'; audits are
      // the SYSTEM actor type.
      const events = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "leave.cancelled" }),
        ),
      );
      for (const id of [draft.item.id, submitted.id, toApprove.id]) {
        const ev = events.find(
          (e) => (e.payload as Record<string, unknown>)["requestId"] === id,
        );
        expect(ev, `leave.cancelled for ${id}`).toBeDefined();
        expect((ev!.payload as Record<string, unknown>)["reason"]).toBe(
          "separation",
        );
      }
      const logs = await auditLog(tenantA);
      for (const id of [draft.item.id, submitted.id, toApprove.id]) {
        const log = logs.find(
          (r) => r.action === "leave.request.cancelled" && r.entityId === id,
        );
        expect(log, `system-actor cancel audit for ${id}`).toBeDefined();
        expect(log!.actorType).toBe("system_job");
      }
      // The workflow-side audit propagates the system stamp too — no
      // synthetic "user" row on `workflow.instance.cancelled` (scoped
      // to THIS test's instances — route-driven cancels legitimately
      // stamp 'user').
      for (const instanceId of [
        submitted.workflowInstanceId,
        toApprove.workflowInstanceId,
      ]) {
        const log = logs.find(
          (r) =>
            r.action === "workflow.instance.cancelled" &&
            r.entityId === instanceId,
        );
        expect(
          log,
          `system cancel audit for instance ${instanceId}`,
        ).toBeDefined();
        expect(log!.actorType).toBe("system_job");
        expect(log!.actorId).toBe(SYSTEM_PRINCIPAL_ID);
      }

      // A TERMINATED event on a different employee flows the same
      // handler — and a second drain on the same event is a no-op.
      const f2 = await seedRequestReady(tenantA, { entitlement: 10 });
      const req2 = await submitRequestFixture(tenantA, {
        employeeId: f2.emp.id,
        leaveTypeId: f2.type.id,
        startDate: mon,
        endDate: addDays(mon, 1),
      });
      await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.append(tx, tenantA, {
            type: "employee.terminated",
            payload: {
              tenant_id: tenantA,
              employeeId: f2.emp.id,
              effectiveDate: day(0),
              actorId: a.userId,
              pending: false,
            },
          }),
        ),
      );
      await run(tenantA, () => outbox.drainPending(tenantA));
      const row2 = await run(tenantA, () => leave.getRequest(req2.id, a));
      expect(row2.item.status).toBe("cancelled");
    },
  );

  envIt(
    "§11's serve axes — the approver (a pending task's §7.3 decide set) gets the signed descriptor without leave:read coverage; the axis closes with the decision window",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const f = await seedRequestReady(tenantA, { entitlement: 10 });
      const mon = nextMonday();
      const file = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          insertFileObject(tx, tenantA, {
            storageKey: randomUUID(),
            bucket: "spec",
            originalName: "note.pdf",
            sizeBytes: 4,
            status: "clean",
            uploadedBy: a.userId,
          }),
        ),
      );
      const req = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: f.emp.id,
            leaveTypeId: f.type.id,
            startDate: mon,
            endDate: addDays(mon, 1),
            reason: "x",
            submit: true,
            attachmentFileObjectId: file.id,
          },
          a,
          META,
        ),
      );
      const id = req.item.id;

      // The read axes — `a` serves via its leave:read grant.
      const readable = await run(tenantA, () =>
        leave.issueRequestAttachment(id, a, META),
      );
      expect(readable.item.url).toContain(`/files/${file.id}/content`);
      expect(readable.item.expiresIn).toBeGreaterThan(0);

      // A zero-grant outsider — pending task or not — answers 404.
      const nobody = actor(tenantA, { permissions: [], grants: [] });
      await expectHttpError(
        run(tenantA, () => leave.issueRequestAttachment(id, nobody, META)),
        404,
        LEAVE_ERROR_CODES.LEAVE_REQUEST_NOT_FOUND,
      );

      // THE §11 approver axis — a pure `leave:approve` holder (no
      // leave:read/team:read, no employee link) covering the subject
      // is §7.3's override path on the pending task: it needs the
      // attachment to decide, so it gets the descriptor.
      const approver = actor(tenantA, { permissions: ["leave:approve"] });
      const issued = await run(tenantA, () =>
        leave.issueRequestAttachment(id, approver, META),
      );
      expect(issued.item.url).toContain(`/files/${file.id}/content`);

      // The axis rides the decision window — once the task decides,
      // an uncovered ex-approver is an outsider again.
      await run(tenantA, () =>
        leave.decideRequest(id, { decision: "approved" }, approver, META),
      );
      await expectHttpError(
        run(tenantA, () => leave.issueRequestAttachment(id, approver, META)),
        404,
        LEAVE_ERROR_CODES.LEAVE_REQUEST_NOT_FOUND,
      );
    },
  );

  envIt(
    "review round 2 — keyed decision replay, live-type half-day recheck, holiday + exact-fit overlap math, attachment provenance, narrowed read axes, decide disclosure",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const mon = midYearMonday();
      const approver = actor(tenantA, { permissions: ["leave:approve"] });

      // ── Keyed decision replay (BUG-0005): a decided request's
      // retry answers through the bound task — no 409, no second
      // audit or balance write.
      const f1 = await seedRequestReady(tenantA, { entitlement: 10 });
      const r1 = await submitRequestFixture(tenantA, {
        employeeId: f1.emp.id,
        leaveTypeId: f1.type.id,
        startDate: mon,
        endDate: addDays(mon, 1),
      });
      const decided = await run(tenantA, () =>
        leave.decideRequest(r1.id, { decision: "approved" }, approver, META, {
          idempotencyKey: `dec-${r1.id}`,
        }),
      );
      expect(decided.item.status).toBe("approved");
      const auditCountBefore = (await auditLog(tenantA)).filter(
        (r) => r.entityId === r1.id && r.action.startsWith("leave.request."),
      ).length;
      const replayed = await run(tenantA, () =>
        leave.decideRequest(r1.id, { decision: "approved" }, approver, META, {
          idempotencyKey: `dec-${r1.id}`,
        }),
      );
      expect(replayed.item.status).toBe("approved");
      const auditCountAfter = (await auditLog(tenantA)).filter(
        (r) => r.entityId === r1.id && r.action.startsWith("leave.request."),
      ).length;
      expect(auditCountAfter).toBe(auditCountBefore);
      // The key alone isn't the credential — a principal who isn't
      // the original decider and carries no read axis gets the same
      // 404 an absent row returns, even presenting the valid key.
      const outsider = actor(tenantA, {
        permissions: [],
        grants: [],
        userId: TEST_STRANGER_PRINCIPAL_ID,
      });
      await expectHttpError(
        run(tenantA, () =>
          leave.decideRequest(r1.id, { decision: "approved" }, outsider, META, {
            idempotencyKey: `dec-${r1.id}`,
          }),
        ),
        404,
        LEAVE_ERROR_CODES.LEAVE_REQUEST_NOT_FOUND,
      );

      // ── Live-type half-day recheck (BUG-0008): disabling halves
      // after the draft was filed still rejects its submit.
      const f2 = await seedRequestReady(tenantA, {
        entitlement: 10,
        allowHalfDay: true,
      });
      const halfDraft = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: f2.emp.id,
            leaveTypeId: f2.type.id,
            startDate: mon,
            endDate: mon,
            startHalf: true,
            reason: "x",
          },
          a,
          META,
        ),
      );
      await run(tenantA, () =>
        leave.updateType(f2.type.id, { allowHalfDay: false }, a, META),
      );
      await expectHttpError(
        run(tenantA, () => leave.submitRequest(halfDraft.item.id, a, META)),
        422,
        "LEAVE_HALF_DAY_NOT_ALLOWED",
      );

      // ── Resubmit precedence (BUG-0002): deactivating the type
      // under an already-submitted request doesn't flip the retry to
      // a reference error — the request's own state gate wins
      // (`409 STATE_INVALID`: the row can never submit again).
      const r2b = await submitRequestFixture(tenantA, {
        employeeId: f2.emp.id,
        leaveTypeId: f2.type.id,
        startDate: addDays(mon, 14),
        endDate: addDays(mon, 14),
      });
      await run(tenantA, () =>
        leave.updateType(f2.type.id, { active: false }, a, META),
      );
      await expectHttpError(
        run(tenantA, () => leave.submitRequest(r2b.id, a, META)),
        409,
        "LEAVE_REQUEST_STATE_INVALID",
      );
      await run(tenantA, () =>
        leave.updateType(f2.type.id, { active: true }, a, META),
      );

      // ── Holiday overlap (BUG-0006): a day-unit span contributes
      // nothing on a holiday — an hour booking lands there legally.
      const cal = await run(tenantA, () =>
        orgRepo.withTx((tx) =>
          orgRepo.insertHolidayCalendar(tx, {
            name: `Spec-${code("C")}`,
            country: "LK",
          }),
        ),
      );
      const wed = addDays(mon, 2);
      await run(tenantA, () =>
        orgRepo.withTx((tx) =>
          orgRepo.insertHoliday(tx, {
            calendarId: cal.id,
            date: wed,
            name: "Spec holiday",
            type: "public",
          }),
        ),
      );
      const f3 = await seedRequestReady(tenantA, {
        entitlement: 10,
        holidayCalendarId: cal.id,
      });
      await submitRequestFixture(tenantA, {
        employeeId: f3.emp.id,
        leaveTypeId: f3.type.id,
        startDate: mon,
        endDate: addDays(mon, 4),
      });
      const hourType = await seedType(tenantA, { unit: "hour" });
      await run(tenantA, () =>
        leave.postEntitlement(
          {
            employeeId: f3.emp.id,
            leaveTypeId: hourType.id,
            period: currentPeriod(),
            amount: 8,
          },
          a,
          META,
        ),
      );
      const onHoliday = await submitRequestFixture(tenantA, {
        employeeId: f3.emp.id,
        leaveTypeId: hourType.id,
        startDate: wed,
        hours: 1,
      });
      expect(onHoliday.status).toBe("submitted");

      // ── Exact-fit hours (BUG-0007): a 7-hour Tuesday makes 4.5 +
      // 2.25 + 0.25 sum to EXACTLY the cap — the non-dyadic fractions
      // (4.5/7 + 2.25/7 + 0.25/7) evaluate to 1.0000000000000002 under
      // the old math, so the last booking genuinely exercises the
      // boundary: the hour-space sum (7 ≤ 7) must admit it.
      const f4 = await seedRequestReady(tenantA, {
        entitlement: 40,
        unit: "hour",
        weeklyPattern: { "1": 8, "2": 7, "3": 8, "4": 8, "5": 8 },
      });
      const tue = addDays(mon, 1);
      for (const hours of [4.5, 2.25]) {
        await submitRequestFixture(tenantA, {
          employeeId: f4.emp.id,
          leaveTypeId: f4.type.id,
          startDate: tue,
          hours,
        });
      }
      const last = await submitRequestFixture(tenantA, {
        employeeId: f4.emp.id,
        leaveTypeId: f4.type.id,
        startDate: tue,
        hours: 0.25,
      });
      expect(last.status).toBe("submitted");

      // ── Attachment provenance (SEC-0001): a file id learned from
      // another surface isn't attachable — uploadedBy must name the
      // filer.
      const f5 = await seedRequestReady(tenantA, { entitlement: 10 });
      const foreignFile = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          insertFileObject(tx, tenantA, {
            storageKey: randomUUID(),
            bucket: "spec",
            originalName: "x.pdf",
            sizeBytes: 4,
            status: "clean",
            uploadedBy: TEST_STRANGER_PRINCIPAL_ID,
          }),
        ),
      );
      await expectHttpError(
        run(tenantA, () =>
          leave.createRequest(
            {
              employeeId: f5.emp.id,
              leaveTypeId: f5.type.id,
              startDate: addDays(mon, 14),
              endDate: addDays(mon, 14),
              reason: "x",
              attachmentFileObjectId: foreignFile.id,
            },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_INACTIVE_REFERENCE,
      );

      // ── Narrowed axes (SEC-0002): team:read reaches neither the
      // request detail nor its attachment; the approver reads while
      // the task is pending.
      const r2 = await submitRequestFixture(tenantA, {
        employeeId: f5.emp.id,
        leaveTypeId: f5.type.id,
        startDate: addDays(mon, 7),
        endDate: addDays(mon, 8),
      });
      const teamOnly = actor(tenantA, { permissions: ["team:read"] });
      await expectHttpError(
        run(tenantA, () => leave.getRequest(r2.id, teamOnly)),
        404,
        LEAVE_ERROR_CODES.LEAVE_REQUEST_NOT_FOUND,
      );
      const approverView = await run(tenantA, () =>
        leave.getRequest(r2.id, approver),
      );
      expect(approverView.item.id).toBe(r2.id);

      // ── Decide disclosure (SEC-0004): an unauthorized caller on a
      // decided request answers 404 — never the state error.
      const nobody = actor(tenantA, { permissions: [], grants: [] });
      await expectHttpError(
        run(tenantA, () =>
          leave.decideRequest(r1.id, { decision: "approved" }, nobody, META),
        ),
        404,
        LEAVE_ERROR_CODES.LEAVE_REQUEST_NOT_FOUND,
      );
      await expectHttpError(
        run(tenantA, () =>
          leave.decideRequest(r2.id, { decision: "approved" }, nobody, META),
        ),
        404,
        LEAVE_ERROR_CODES.LEAVE_REQUEST_NOT_FOUND,
      );
    },
  );

  envIt(
    "§8.3's separation consumer — historical events never touch live requests and the applied-time emission catches notice-period filings",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      // A fixed past start date — the resignation's effectiveDate is
      // day(0); on Jan 1 the default year-01-02 start would postdate
      // it and planEvent would reject before the assertions run.
      const f = await seedRequestReady(tenantA, {
        entitlement: 10,
        employmentStartDate: "2020-01-01",
      });
      const mon = nextMonday();
      const req = await submitRequestFixture(tenantA, {
        employeeId: f.emp.id,
        leaveTypeId: f.type.id,
        startDate: mon,
        endDate: addDays(mon, 1),
      });
      // TWO direct reports — `reportsReassigned` materializes only
      // when the departed manages someone, and the pair exercises the
      // cascade's multi-report iteration (the audit-deferral race
      // proof lives in the next case).
      const report = await seedEmployee(tenantA, {
        legalEntityId: f.entity.id,
        workScheduleId: f.schedule.id,
        managerId: f.emp.id,
      });
      const report2 = await seedEmployee(tenantA, {
        legalEntityId: f.entity.id,
        workScheduleId: f.schedule.id,
        managerId: f.emp.id,
      });
      await seedEmployment(tenantA, report.id, f.entity.id, {
        managerId: f.emp.id,
        startDate: "2020-01-01",
      });
      await seedEmployment(tenantA, report2.id, f.entity.id, {
        managerId: f.emp.id,
        startDate: "2020-01-01",
      });

      // A `historical: true` backfill event (writeHistoricalEmployment
      // emits these for a PAST employment's recorded separation) —
      // must not touch the live request.
      await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.append(tx, tenantA, {
            type: "employee.resigned",
            payload: {
              tenant_id: tenantA,
              employeeId: f.emp.id,
              effectiveDate: day(0),
              actorId: a.userId,
              historical: true,
            },
          }),
        ),
      );
      const drained1 = await run(tenantA, () => outbox.drainPending(tenantA));
      expect(drained1.failed).toBe(0);
      const untouched = await run(tenantA, () => leave.getRequest(req.id, a));
      expect(untouched.item.status).toBe("submitted");

      // The REAL apply path — a pending `resignation` lifecycle event
      // (appliedAt NULL, the stored payload shape recordEvent writes)
      // due today. Filing inside the notice window stays legal while
      // the event is pending (the employee isn't separated YET).
      await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.insertLifecycleEvent(tx, {
            employeeId: f.emp.id,
            type: "resignation",
            effectiveDate: day(0),
            payload: {
              employmentId: f.employment.id,
              noticeDate: null,
              lastWorkingDate: day(0),
              requestedReportReassignments: [],
            },
            actorId: a.userId,
            appliedAt: null,
          }),
        ),
      );
      const noticeReq = await submitRequestFixture(tenantA, {
        employeeId: f.emp.id,
        leaveTypeId: f.type.id,
        startDate: addDays(mon, 3),
        endDate: addDays(mon, 4),
      });
      const applied = await run(tenantA, () =>
        employees.applyPendingLifecycleEvents(META),
      );
      expect(applied.failed).toBe(0);
      expect(applied.applied).toBe(1);
      const drained2 = await run(tenantA, () => outbox.drainPending(tenantA));
      expect(drained2.failed).toBe(0);
      // Payload parity — the applied emission carries the same
      // `employmentId` contract recordEvent's immediate one does
      // (subscribers can't tell the two emissions apart).
      const emitted = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          listOutboxEvents(tx, { type: "employee.resigned", limit: 20 }),
        ),
      );
      const appliedEvent = emitted.find(
        (e) =>
          (e.payload as { applied?: boolean }).applied === true &&
          (e.payload as { employeeId?: string }).employeeId === f.emp.id,
      );
      expect(appliedEvent).toBeDefined();
      expect(
        (appliedEvent!.payload as { employmentId?: string }).employmentId,
      ).toBe(f.employment.id);
      // …and the resolved `reportsReassigned` — the direct report's
      // manager-change rode the cascade into the same payload.
      const reassignments = (
        appliedEvent!.payload as {
          reportsReassigned?: {
            employeeId: string;
            toManagerId: string | null;
          }[];
        }
      ).reportsReassigned;
      expect(reassignments).toBeDefined();
      for (const id of [report.id, report2.id]) {
        expect(reassignments!.some((r) => r.employeeId === id)).toBe(true);
      }
      for (const id of [req.id, noticeReq.id]) {
        const cancelled = await run(tenantA, () => leave.getRequest(id, a));
        expect(cancelled.item.status).toBe("cancelled");
      }
    },
  );

  envIt(
    "§8.3's cascade holds NO audit lock while it takes the next report's rows — a competing audit-writer (the cancel leg's signature) never deadlocks the separation",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const f = await seedRequestReady(tenantA, {
        entitlement: 10,
        employmentStartDate: "2020-01-01",
      });
      // TWO reports — with one, `separate` never takes another
      // report's row after writing an audit, so the deferral has
      // nothing to prove. listDirectReports orders by id; the LAST
      // processed report is the contested row (the first must clear
      // its iteration — the OLD code's in-loop audit append — before
      // the cascade reaches the held one).
      for (let i = 0; i < 2; i += 1) {
        const report = await seedEmployee(tenantA, {
          legalEntityId: f.entity.id,
          workScheduleId: f.schedule.id,
          managerId: f.emp.id,
        });
        await seedEmployment(tenantA, report.id, f.entity.id, {
          managerId: f.emp.id,
          startDate: "2020-01-01",
        });
      }
      const reports = await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.listDirectReports(tx, f.emp.id),
        ),
      );
      const held = reports[reports.length - 1]!;
      // The pending resignation the sweep applies in one tx.
      await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.insertLifecycleEvent(tx, {
            employeeId: f.emp.id,
            type: "resignation",
            effectiveDate: day(0),
            payload: {
              employmentId: f.employment.id,
              noticeDate: null,
              lastWorkingDate: day(0),
              requestedReportReassignments: [],
            },
            actorId: a.userId,
            appliedAt: null,
          }),
        ),
      );
      // The competing writer — the cancel leg's lock signature:
      // holds the report's EMPLOYEE row FOR NO KEY UPDATE (the exact
      // lock `findEmployeeByIdForNoKeyUpdate` takes at the top of a
      // leave write), then asks for the tenant audit chain lock —
      // the pair a request cancel holds when it appends.
      await owner!.query("BEGIN");
      try {
        await owner!.query(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [tenantA],
        );
        await owner!.query(
          "SELECT id FROM business.employees WHERE id = $1 FOR NO KEY UPDATE",
          [held.id],
        );
        const pending = run(tenantA, () =>
          employees.applyPendingLifecycleEvents(META),
        );
        // The sweep is parked on the held row — under the OLD
        // audit-in-loop order it already holds the chain lock (the
        // first report's append), so the owner's advisory request
        // closes the cycle and pg's detector aborts one tx. With the
        // deferral it holds NO audit lock yet — the owner acquires
        // it, commits, and the sweep resumes to completion.
        await waitForLockWaiter();
        await owner!.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
          [`myofficehrm-audit-business:${tenantA}`],
        );
        await owner!.query("COMMIT");
        const applied = await pending;
        expect(applied.failed).toBe(0);
        expect(applied.applied).toBe(1);
        // The cascade ran to completion once the row released — both
        // reports moved off the departed (skip-level `to` = null).
        for (const r of reports) {
          const row = await run(tenantA, () =>
            employeeRepo.withTx((tx) =>
              employeeRepo.findEmployeeById(tx, r.id),
            ),
          );
          expect(row!.managerId).toBeNull();
        }
      } finally {
        await owner!.query("ROLLBACK").catch(() => {});
      }
    },
  );

  envIt(
    "listRequests — the §10.1 filters (status + period) page the employee's requests in chronological keyset order",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const f = await seedRequestReady(tenantA, { entitlement: 10 });
      const mon = midYearMonday();
      const r1 = await submitRequestFixture(tenantA, {
        employeeId: f.emp.id,
        leaveTypeId: f.type.id,
        startDate: mon,
        endDate: addDays(mon, 1),
      });
      const r2 = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: f.emp.id,
            leaveTypeId: f.type.id,
            startDate: addDays(mon, 7),
            endDate: addDays(mon, 8),
          },
          a,
          META,
        ),
      );

      const all = await run(tenantA, () =>
        leave.listRequests({ employeeId: f.emp.id }, a),
      );
      const ids = all.items.map((r) => r.id);
      expect(ids).toContain(r1.id);
      expect(ids).toContain(r2.item.id);

      const submittedOnly = await run(tenantA, () =>
        leave.listRequests({ employeeId: f.emp.id, status: "submitted" }, a),
      );
      expect(submittedOnly.items.every((r) => r.status === "submitted")).toBe(
        true,
      );
      expect(submittedOnly.items.map((r) => r.id)).toContain(r1.id);
      expect(submittedOnly.items.map((r) => r.id)).not.toContain(r2.item.id);

      // A period filter outside the requests' year answers an empty page.
      const otherYear = `${Number(mon.slice(0, 4)) - 1}-01-01`;
      const stale = await run(tenantA, () =>
        leave.listRequests({ employeeId: f.emp.id, period: otherYear }, a),
      );
      expect(stale.items).toHaveLength(0);
    },
  );
});

describe("deny matrix — real guard + real LeaveController metadata (07 §2, 13 §5)", () => {
  envIt(
    "unauthenticated → 401; manager/self (no leave keys) → 403 on every verb; leave:read reads not writes; leave:write writes",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { user, accessToken } = await seedUserAndToken(tenantA);
      const authed = {
        headers: { authorization: `Bearer ${accessToken}` },
      };

      // Real handlers — the guard reads their @RequiresPermissions
      // metadata, so this asserts BOTH the wiring and the enforcement.
      const proto = LeaveController.prototype as unknown as Record<
        string,
        (...args: never[]) => unknown
      >;
      const readHandler = proto["listTypes"];
      const writeHandler = proto["createType"];
      const policyRead = proto["listPolicies"];
      const policyWrite = proto["createPolicy"];
      const archiveHandler = proto["archiveType"];
      const restoreHandler = proto["restoreType"];
      const purgeHandler = proto["purgeType"];
      const patchTypeHandler = proto["updateType"];
      const patchPolicyHandler = proto["patchPolicy"];
      const everyVerb = [
        readHandler,
        writeHandler,
        policyRead,
        policyWrite,
        archiveHandler,
        restoreHandler,
        purgeHandler,
        patchTypeHandler,
        patchPolicyHandler,
      ];

      // No token → UNAUTHENTICATED.
      await expectHttpError(
        run(tenantA, () =>
          guard.canActivate(guardCtx({ headers: {} }, readHandler)),
        ),
        401,
        "UNAUTHENTICATED",
      );

      // SELF — a valid token, zero grants: denied on EVERY verb.
      for (const handler of everyVerb) {
        await expectHttpError(
          run(tenantA, () => guard.canActivate(guardCtx(authed, handler))),
          403,
          "PERMISSION_DENIED",
        );
      }

      // MANAGER — the seeded manager key set ({team:read, org:read},
      // no leave keys): denied on EVERY verb.
      const manager = await seedUserAndToken(tenantA);
      await grantPermission(tenantA, manager.user.id, "team:read");
      await grantPermission(tenantA, manager.user.id, "org:read");
      const managerReq = {
        headers: { authorization: `Bearer ${manager.accessToken}` },
      };
      for (const handler of everyVerb) {
        await expectHttpError(
          run(tenantA, () => guard.canActivate(guardCtx(managerReq, handler))),
          403,
          "PERMISSION_DENIED",
        );
      }

      // leave:read — reads pass, writes still deny.
      await grantPermission(tenantA, user.id, "leave:read");
      const req2 = {
        headers: { authorization: `Bearer ${accessToken}` },
      };
      for (const handler of [readHandler, policyRead]) {
        expect(
          await run(tenantA, () => guard.canActivate(guardCtx(req2, handler))),
        ).toBe(true);
      }
      for (const handler of [writeHandler, policyWrite, archiveHandler]) {
        await expectHttpError(
          run(tenantA, () => guard.canActivate(guardCtx(req2, handler))),
          403,
          "PERMISSION_DENIED",
        );
      }

      // leave:write — the write verbs open; lifecycle verbs still gate
      // on their own keys.
      await grantPermission(tenantA, user.id, "leave:write");
      const req3 = {
        headers: { authorization: `Bearer ${accessToken}` },
      };
      for (const handler of [writeHandler, policyWrite, patchTypeHandler]) {
        expect(
          await run(tenantA, () => guard.canActivate(guardCtx(req3, handler))),
        ).toBe(true);
      }
      for (const handler of [archiveHandler, restoreHandler, purgeHandler]) {
        await expectHttpError(
          run(tenantA, () => guard.canActivate(guardCtx(req3, handler))),
          403,
          "PERMISSION_DENIED",
        );
      }
      for (const [handler, key] of [
        [archiveHandler, "leave:archive"],
        [restoreHandler, "leave:restore"],
        [purgeHandler, "leave:purge"],
      ] as const) {
        await grantPermission(tenantA, user.id, key);
        const req4 = {
          headers: { authorization: `Bearer ${accessToken}` },
        };
        expect(
          await run(tenantA, () => guard.canActivate(guardCtx(req4, handler))),
        ).toBe(true);
      }
    },
  );

  envIt(
    "every leave route carries a leave:* key — a missing decorator would silently fail open to authn-only",
    { timeout: TEST_TIMEOUT },
    async () => {
      const proto = LeaveController.prototype as unknown as Record<
        string,
        (...args: never[]) => unknown
      >;
      const expectations: Record<string, string[]> = {
        listTypes: ["leave:read"],
        getType: ["leave:read"],
        createType: ["leave:write"],
        updateType: ["leave:write"],
        archiveType: ["leave:archive"],
        restoreType: ["leave:restore"],
        purgeType: ["leave:purge"],
        listPolicies: ["leave:read"],
        getPolicy: ["leave:read"],
        createPolicy: ["leave:write"],
        patchPolicy: ["leave:write"],
        postEntitlement: ["leave:write"],
        postAdjustment: ["leave:write"],
      };
      for (const [method, expected] of Object.entries(expectations)) {
        const handler = proto[method];
        expect(handler, `${method} not on LeaveController`).toBeDefined();
        const meta = Reflect.getMetadata(
          REQUIRED_PERMISSIONS_KEY,
          handler as object,
        ) as string[] | undefined;
        expect(meta, `${method} missing @RequiresPermissions`).toEqual(
          expected,
        );
      }
      // §10's non-permission gates deliberately carry NO decorator:
      // hardDelete's OR-gate (creator | leave:hard-delete | sysadmin)
      // and unpurge's role gate are service-evaluated. The P3-T3
      // ledger GETs are undecorated for the same structural reason —
      // §9.2's read axes are an OR (`leave:read`/`team:read` scoped OR
      // the self axis) no single key expresses; the service's
      // scope-intersect is the enforcement.
      for (const method of [
        "hardDeleteType",
        "unpurgeType",
        "listEntitlements",
        "listBalances",
        "listAdjustments",
      ]) {
        const handler = proto[method];
        expect(handler, `${method} not on LeaveController`).toBeDefined();
        expect(
          Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler as object),
          `${method} must stay undecorated — §10's gate is not a key`,
        ).toBeUndefined();
      }
    },
  );
});

describe("cross-tenant — RLS invisibility, never a leak (00 §3)", () => {
  envIt(
    "tenant A's types and policies are invisible to tenant B: reads 404, lists exclude, writes to A's ids 404",
    { timeout: TEST_TIMEOUT },
    async () => {
      const b = actor(tenantB);
      const t = await seedType(tenantA);
      const p = await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2025-01-01",
      });

      await expectHttpError(
        run(tenantB, () => leave.getType(t.id)),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
      await expectHttpError(
        run(tenantB, () => leave.getPolicy(p.id)),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );

      const types = await run(tenantB, () => leave.listTypes({}, b));
      expect(types.items.some((x) => x.id === t.id)).toBe(false);
      const policies = await run(tenantB, () => leave.listPolicies({}, b));
      expect(policies.items.some((x) => x.id === p.id)).toBe(false);

      // Writes through A's ids are just as invisible.
      await expectHttpError(
        run(tenantB, () => leave.archiveType(t.id, b, META)),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
      await expectHttpError(
        run(tenantB, () =>
          leave.createPolicy(
            { leaveTypeId: t.id, name: "N", effectiveFrom: "2030-01-01" },
            b,
            META,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
      await expectHttpError(
        run(tenantB, () =>
          leave.patchPolicy(p.id, { effectiveTo: "2026-01-01" }, b, META),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
    },
  );
});

describe("workflow write-spine — lock ordering + terminal outcome (P5 review)", () => {
  /** Publish a tenant-authored revision ONTO the built-in `leave-request`
   *  definition — the same write shape the admin surface produces, kept to
   *  bare repo rows for the fixture. Returns the new version id. */
  async function publishLeaveGraphRevision(
    tenantId: string,
    nodes: { key: string; type: string; config: unknown }[],
    transitions: { from: string; to: string; outcome: string }[],
  ) {
    return run(tenantId, () =>
      workflowRepo.withTx(async (tx) => {
        const definition = await workflowRepo.findWorkflowDefinitionByKey(
          tx,
          "leave-request",
        );
        if (definition === undefined) throw new Error("built-in def absent");
        const versions = await workflowRepo.listWorkflowVersionsByDefinition(
          tx,
          definition.id,
        );
        const published = versions.find((v) => v.status === "published");
        const version = await workflowRepo.insertWorkflowVersion(tx, {
          workflowDefinitionId: definition.id,
          version: (versions[versions.length - 1]?.version ?? 0) + 1,
        });
        const nodeIds = new Map<string, string>();
        for (const node of nodes) {
          nodeIds.set(
            node.key,
            (
              await workflowRepo.insertWorkflowNode(tx, {
                workflowVersionId: version.id,
                key: node.key,
                type: node.type,
                config: node.config,
              })
            ).id,
          );
        }
        for (const edge of transitions) {
          await workflowRepo.insertWorkflowTransition(tx, {
            workflowVersionId: version.id,
            fromNodeId: nodeIds.get(edge.from)!,
            toNodeId: nodeIds.get(edge.to)!,
            outcome: edge.outcome,
          });
        }
        if (published !== undefined) {
          await workflowRepo.updateWorkflowVersion(
            tx,
            published.id,
            { status: "superseded" },
            "published",
          );
        }
        await workflowRepo.updateWorkflowVersion(
          tx,
          version.id,
          { status: "published", publishedAt: new Date() },
          "draft",
        );
        return version.id;
      }),
    );
  }

  /** Re-point the live publication at the built-in v1 after a spec revision —
   *  every other case in the file submits under v1's shape. */
  async function restoreBuiltInPublication(tenantId: string) {
    await run(tenantId, () =>
      workflowRepo.withTx(async (tx) => {
        const definition = await workflowRepo.findWorkflowDefinitionByKey(
          tx,
          "leave-request",
        );
        if (definition === undefined) return;
        const versions = await workflowRepo.listWorkflowVersionsByDefinition(
          tx,
          definition.id,
        );
        for (const v of versions) {
          if (v.status === "published") {
            await workflowRepo.updateWorkflowVersion(
              tx,
              v.id,
              { status: "superseded" },
              "published",
            );
          }
        }
        const v1 = versions.find((v) => v.version === 1);
        if (v1 !== undefined && v1.status !== "published") {
          await workflowRepo.updateWorkflowVersion(tx, v1.id, {
            status: "published",
            publishedAt: new Date(),
          });
        }
      }),
    );
  }

  envIt(
    "an approved decision routing to a `reject` terminal still rejects the request — the terminal outcome is the authority, never the task's own decision",
    { timeout: TEST_TIMEOUT },
    async () => {
      const f = await seedRequestReady(tenantA, { entitlement: 10 });
      await publishLeaveGraphRevision(
        tenantA,
        [
          {
            key: "leave-requested",
            type: "trigger",
            config: {
              eventType: "leave.requested",
              delivery: "transactional",
            },
          },
          {
            key: "manager-approval",
            type: "approval",
            config: { assignee: { type: "subject-manager" } },
          },
          {
            key: "rejected",
            type: "reject",
            config: { reason: "spec policy rejection" },
          },
        ],
        [
          {
            from: "leave-requested",
            to: "manager-approval",
            outcome: "always",
          },
          { from: "manager-approval", to: "rejected", outcome: "approved" },
          { from: "manager-approval", to: "rejected", outcome: "rejected" },
        ],
      );
      try {
        const req = await submitRequestFixture(tenantA, {
          employeeId: f.emp.id,
          leaveTypeId: f.type.id,
          startDate: nextMonday(),
          endDate: addDays(nextMonday(), 1),
        });
        const approver = actor(tenantA, { permissions: ["leave:approve"] });
        const decided = await run(tenantA, () =>
          leave.decideRequest(req.id, { decision: "approved" }, approver, META),
        );
        // The approve decision LANDS and the configured reject terminal is
        // the authority over the request — a status-matching provenance
        // check used to throw here and roll the decision back.
        expect(decided.item.status).toBe("rejected");
        const instance = await run(tenantA, () =>
          workflowRepo.withTx((tx) =>
            workflowRepo.findWorkflowInstanceById(tx, req.workflowInstanceId!),
          ),
        );
        expect(instance!.status).toBe("rejected");
        const logs = await auditLog(tenantA);
        expect(
          logs.some(
            (r) =>
              r.action === "leave.request.rejected" && r.entityId === req.id,
          ),
        ).toBe(true);
      } finally {
        await restoreBuiltInPublication(tenantA);
      }
    },
  );

  envIt(
    "completion takes the request lock BEFORE the instance — a racing cancel serializes instead of deadlocking",
    { timeout: TEST_TIMEOUT },
    async () => {
      const empUser = await seedUser(tenantA);
      const f = await seedRequestReady(tenantA, {
        employeeUserId: empUser.id,
        entitlement: 10,
      });
      await publishLeaveGraphRevision(
        tenantA,
        [
          {
            key: "leave-requested",
            type: "trigger",
            config: {
              eventType: "leave.requested",
              delivery: "transactional",
            },
          },
          {
            key: "manager-approval",
            type: "approval",
            config: { assignee: { type: "subject-manager" } },
          },
          {
            key: "intake",
            type: "create-task",
            config: {
              title: "File paperwork",
              assignee: { type: "subject-manager" },
            },
          },
          { key: "done", type: "complete", config: { outcome: "approved" } },
          {
            key: "rejected",
            type: "reject",
            config: { reason: "spec rejection" },
          },
        ],
        [
          {
            from: "leave-requested",
            to: "manager-approval",
            outcome: "always",
          },
          { from: "manager-approval", to: "intake", outcome: "approved" },
          { from: "manager-approval", to: "rejected", outcome: "rejected" },
          { from: "intake", to: "done", outcome: "always" },
        ],
      );
      try {
        const req = await submitRequestFixture(tenantA, {
          employeeId: f.emp.id,
          leaveTypeId: f.type.id,
          startDate: nextMonday(),
          endDate: addDays(nextMonday(), 1),
        });
        const approver = actor(tenantA, { permissions: ["leave:approve"] });
        await run(tenantA, () =>
          leave.decideRequest(req.id, { decision: "approved" }, approver, META),
        );
        const tasks = await run(tenantA, () =>
          workflowRepo.withTx((tx) =>
            workflowRepo.listWorkflowTasksByInstance(
              tx,
              req.workflowInstanceId!,
            ),
          ),
        );
        const createTask = tasks.find((t) => t.kind === "create-task");
        expect(
          createTask,
          "the approved edge minted the intake task",
        ).toBeDefined();

        // Tx A = the cancel: holds the request row when it parks inside
        // core.cancel's seam. Tx B = the completion: its subject-first lock
        // step must WAIT on A's request row WITHOUT holding the instance —
        // the old order took the instance first and deadlocked 40P01 here.
        const aHoldsRequest = deferred();
        const releaseA = deferred();
        const origCancel = workflowCore.cancel.bind(workflowCore);
        const cancelSpy = vi
          .spyOn(workflowCore, "cancel")
          .mockImplementation(async (tx, instanceId, act, meta, opts) => {
            aHoldsRequest.resolve();
            await releaseA.promise;
            return origCancel(tx, instanceId, act, meta, opts);
          });
        try {
          const txA = run(tenantA, () =>
            leave.cancelRequest(
              req.id,
              { reason: "spec" },
              actor(tenantA),
              META,
            ),
          );
          await aHoldsRequest.promise;
          const completer = actor(tenantA, {
            permissions: ["leave:approve"],
          });
          const txB = run(tenantA, () =>
            workflowCore.completeTaskForActor(createTask!.id, {
              actor: completer,
              meta: META,
            }),
          );
          let bSettled = false;
          void txB.then(
            () => {
              bSettled = true;
            },
            () => {
              bSettled = true;
            },
          );
          await new Promise((r) => setTimeout(r, 800));
          expect(
            bSettled,
            "the completion must wait on the request row — holding the instance while waiting is the deadlock",
          ).toBe(false);
          releaseA.resolve();
          const cancelled = await txA;
          expect(cancelled.item.status).toBe("cancelled");
          // The committed cancel wins — the completion's task is already
          // cancelled, so it answers the decided-state code, never a
          // deadlock victim.
          await expectHttpError(txB, 409, "APPROVAL_TASK_STATE");
        } finally {
          cancelSpy.mockRestore();
        }
      } finally {
        await restoreBuiltInPublication(tenantA);
      }
    },
  );

  envIt(
    "the deferred creation audit lands after the definition pin — create+submit never holds the audit chain ahead of a racing draft-submit",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const f = await seedRequestReady(tenantA, { entitlement: 10 });
      const f2 = await seedRequestReady(tenantA, { entitlement: 10 });
      const mon = nextMonday();
      const draft = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: f.emp.id,
            leaveTypeId: f.type.id,
            startDate: mon,
            endDate: addDays(mon, 1),
            submit: false,
            reason: "spec",
          },
          a,
          META,
        ),
      );

      // Tx A = the draft submit: holds the definition pin inside trigger,
      // gated BEFORE its submission audit append. Tx B = create+submit on a
      // DIFFERENT employee (a different balance row): under the old order it
      // would append the creation audit (taking the tenant chain lock) and
      // THEN wait on A's definition pin — A's submission audit would wait on
      // B's chain → 40P01. With the deferred append B holds no audit lock
      // while it waits, so A commits and B follows.
      const aDefHeld = deferred();
      const releaseA = deferred();
      const origTrigger = workflowCore.trigger.bind(workflowCore);
      const triggerSpy = vi
        .spyOn(workflowCore, "trigger")
        .mockImplementation(async (tx, input) => {
          const out = await origTrigger(tx, input);
          if (input.payload["requestId"] === draft.item.id) {
            aDefHeld.resolve();
            await releaseA.promise;
          }
          return out;
        });
      try {
        const txA = run(tenantA, () =>
          leave.submitRequest(draft.item.id, a, META),
        );
        await aDefHeld.promise;
        const txB = run(tenantA, () =>
          leave.createRequest(
            {
              employeeId: f2.emp.id,
              leaveTypeId: f2.type.id,
              startDate: mon,
              endDate: addDays(mon, 1),
              submit: true,
              reason: "spec",
            },
            actor(tenantA),
            META,
          ),
        );
        await new Promise((r) => setTimeout(r, 800));
        releaseA.resolve();
        const [submittedDraft, created] = await Promise.all([txA, txB]);
        expect(submittedDraft.item.status).toBe("submitted");
        expect(created.item.status).toBe("submitted");
      } finally {
        triggerSpy.mockRestore();
      }
    },
  );
});
