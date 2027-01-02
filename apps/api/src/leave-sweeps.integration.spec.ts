import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { Global, Module, type INestApplicationContext } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { connectErasure } from "@myofficehrm/db-business";
import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import type { AuthPrincipal } from "./shared/auth/principal.js";

import { AuthRepository } from "./shared/auth/auth.repository.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
} from "./shared/testing/principal-fixtures.js";

import { ConsistencyService } from "./hrm/consistency/consistency.service.js";
import { LeaveService } from "./hrm/leave/leave.service.js";
import { LeaveSweepsService } from "./hrm/leave/leave-sweeps.service.js";
import { JobConsumersService } from "./hrm/jobs/job-consumers.service.js";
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
import { JobRepository } from "./shared/jobs/job.repository.js";
import { JobRunnerService } from "./shared/jobs/job-runner.service.js";
import { specTenantDirectory } from "./shared/jobs/spec-tenant-directory.js";
import { ConsistencyRepository } from "./shared/consistency/consistency.repository.js";
import { LeaveRepository } from "./shared/leave/leave.repository.js";
import { OrgRepository } from "./shared/org/org.repository.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";

/**
 * P3-T6 — the four `leave.*` daily sweeps + the `consistency.check`
 * domain assertions, driven through the REAL P2-T9 runner
 * (`tickTenant` claims the ensured `scheduled_jobs` rows; a throwing
 * handler lands `last_error`). Per-test isolation comes from
 * re-marking ONLY the job under test due
 * (`UPDATE scheduled_jobs.next_run_at`) — the other types stay
 * parked 24h out after the first flush tick.
 *
 * What it proves (the acceptance lines):
 *  • accrual: monthly × full eligibility pays `rate × elapsed
 *    months`; perPeriod × `daily` proration pays the service-day
 *    fraction for a mid-period hire; an employee whose
 *    `employmentType` misses the grammar accrues NOTHING; a second
 *    run posts NOTHING (delta-posting idempotency);
 *  • carryover: a prior-period remainder rolls into the new period
 *    capped + `carriedOver`-marked, a stale `submitted` request
 *    auto-cancels `period-rollover`, a NULL cap carries 0, re-run
 *    posts nothing;
 *  • carryover-expiry: the FIFO residue posts ONE `−expired`
 *    adjustment; re-run posts nothing;
 *  • presence: `active`+covering → `onLeave`, `onLeave`+uncovered →
 *    `active`, `suspended` untouched, the edge writes exactly once;
 *  • consistency.check: injected materialization drift + overdraw
 *    each land a `consistency_findings` row AND fail the job
 *    (`last_error`); repairing resolves the row by absence; a clean
 *    tenant stays silent.
 *
 * DB-gated on BUSINESS_DATABASE_URL + CATALOG_DATABASE_URL +
 * MIGRATION_DATABASE_URL (the owner-tier client seeds scheduled-job
 * due-times and injects drift — `app_runtime` never bypasses RLS).
 * KMS self-provides a scratch KEK. Lives at src root — `hrm/`
 * elements may not import `@myofficehrm/db-business` (the
 * `connectErasure` seam is the erase spec's own precedent).
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
if (DB && !process.env.KMS_MASTER_KEY) {
  process.env.KMS_MASTER_KEY = "ab".repeat(32);
}
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 120_000;

const tenantA = randomUUID() as TenantId;

const directoryModule = specTenantDirectory([
  {
    id: tenantA,
    slug: "spec-sweeps-a",
    name: "Spec Sweeps A",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
]);

let app: INestApplicationContext;
let context: TenantContext;
let authRepo: AuthRepository;
let runner: JobRunnerService;
let jobRepo: JobRepository;
let employeeRepo: EmployeeRepository;
let leaveRepo: LeaveRepository;
let orgRepo: OrgRepository;
let consistencyRepo: ConsistencyRepository;
let owner: Awaited<ReturnType<typeof connectErasure>> | undefined;

async function boot(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { HrmModule }] = await Promise.all([
    import("./shared/shared.module.js"),
    import("./hrm/hrm.module.js"),
  ]);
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
  // The JobsModule composition MINUS CatalogModule — the directory
  // stub stands in (the runner spec's own shape); the real
  // LeaveSweepsService + JobConsumersService register every handler
  // on init, so `tickTenant` drives production code end-to-end.
  @Module({
    imports: [SharedModule, HrmModule, SpecCryptoModule, directoryModule],
    providers: [JobRunnerService, LeaveSweepsService, JobConsumersService],
  })
  class TestSweepsModule {}
  const ctx = await NestFactory.createApplicationContext(TestSweepsModule, {
    logger: false,
  });
  await ctx.init();
  return ctx;
}

function run<T>(tenantId: TenantId, fn: () => Promise<T>): Promise<T> {
  return context.run({ tenantId, source: "job" }, fn);
}

/** Owner-tier mutation inside the tenant's RLS window — fixture
 *  surgery (`next_run_at`, drift injection) that `app_runtime`'s
 *  grants deliberately can't reach. */
async function withOwner<T>(fn: () => Promise<T>): Promise<T> {
  await owner!.query("BEGIN");
  await owner!.query(
    "SELECT set_config('app.current_tenant_id', $1::text, true)",
    [tenantA],
  );
  try {
    const out = await fn();
    await owner!.query("COMMIT");
    return out;
  } catch (e) {
    await owner!.query("ROLLBACK").catch(() => {});
    throw e;
  }
}

const markDue = (type: string) =>
  withOwner(() =>
    owner!.query(
      `UPDATE business.scheduled_jobs SET run_at = now() WHERE type = $1`,
      [type],
    ),
  );

const jobError = async (type: string): Promise<string | null> =>
  withOwner(async () => {
    const { rows } = await owner!.query(
      `SELECT last_error FROM business.scheduled_jobs WHERE type = $1`,
      [type],
    );
    return (
      (rows[0] as { last_error: string | null } | undefined)?.last_error ?? null
    );
  });

// ── Fixture helpers ──────────────────────────────────────────────────

const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const year = () => day(0).slice(0, 4);
const currentPeriod = () => `${year()}-01-01`;
const priorPeriod = () => `${Number(year()) - 1}-01-01`;
let seq = 0;
const code = (p: string) =>
  `${p}${(++seq).toString(36)}${Date.now().toString(36).slice(-4)}`;

const META = { requestId: randomUUID() } as const;

function specActor(tenantId: TenantId): AuthPrincipal {
  const permissions = new Set(["leave:read", "leave:write"]);
  return {
    userId: TEST_ACTOR_PRINCIPAL_ID as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId,
    user: {
      email: "sweeps-spec@example.invalid",
      displayName: "Sweeps Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set<string>(),
    scope: {
      grants: [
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

async function seedEntity(tenantId: TenantId) {
  return run(tenantId, () =>
    orgRepo.withTx((tx) =>
      orgRepo.insertLegalEntity(tx, {
        name: `Entity ${code("E")}`,
        code: code("ENT"),
        country: "LK",
        currencyCode: "LKR",
        timezone: "UTC",
        active: true,
      }),
    ),
  );
}

async function seedEmployee(
  tenantId: TenantId,
  extra: {
    status?: EmployeeStatus;
    legalEntityId?: string;
    workScheduleId?: string;
    holidayCalendarId?: string;
  } = {},
) {
  return run(tenantId, () =>
    employeeRepo.withTx((tx) =>
      employeeRepo.insertEmployee(tx, {
        firstName: "Spec",
        lastName: `Emp-${code("E")}`,
        status: extra.status ?? "active",
        ...(extra.legalEntityId === undefined
          ? {}
          : { legalEntityId: extra.legalEntityId }),
        ...(extra.workScheduleId === undefined
          ? {}
          : { workScheduleId: extra.workScheduleId }),
        ...(extra.holidayCalendarId === undefined
          ? {}
          : { holidayCalendarId: extra.holidayCalendarId }),
        createdBy: null,
      } as never),
    ),
  );
}

async function seedEmployment(
  tenantId: TenantId,
  employeeId: string,
  legalEntityId: string,
  extra: { startDate?: string; employmentType?: string } = {},
) {
  return run(tenantId, () =>
    employeeRepo.withTx((tx) =>
      employeeRepo.insertEmployment(tx, {
        employeeId,
        legalEntityId,
        employeeNumber: `E${code("N")}`,
        status: "active",
        startDate: extra.startDate ?? `${year()}-01-02`,
        ...(extra.employmentType === undefined
          ? {}
          : { employmentType: extra.employmentType }),
      } as never),
    ),
  );
}

async function seedType(
  tenantId: TenantId,
  extra: { unit?: "day" | "hour"; allowNegativeBalance?: boolean } = {},
) {
  const created = await run(tenantId, () =>
    app
      .get(LeaveService)
      .createType(
        { code: code("LT"), name: `Type ${code("T")}`, ...extra },
        specActor(tenantId),
        META as never,
      ),
  );
  return created.item;
}

async function seedPolicy(
  tenantId: TenantId,
  leaveTypeId: string,
  extra: Record<string, unknown>,
) {
  const created = await run(tenantId, () =>
    app.get(LeaveService).createPolicy(
      {
        leaveTypeId,
        name: `Policy ${code("P")}`,
        effectiveFrom: "2024-01-01",
        ...extra,
      } as never,
      specActor(tenantId),
      META as never,
    ),
  );
  return created.item;
}

/** Entitlement + the materialized recompute — the Σ-consistent way to
 *  seed "the closing period accrued N". */
async function seedEntitlement(
  tenantId: TenantId,
  key: { employeeId: string; leaveTypeId: string; period: string },
  amount: string,
  carriedOver?: string,
) {
  return run(tenantId, () =>
    leaveRepo.withTx(async (tx) => {
      await leaveRepo.ensureLeaveBalance(tx, key);
      const row = await leaveRepo.insertLeaveEntitlement(tx, {
        ...key,
        amount,
        ...(carriedOver === undefined ? {} : { carriedOver }),
      });
      await leaveRepo.recomputeLeaveBalance(tx, key, "01-01");
      return row;
    }),
  );
}

async function seedBalance(
  tenantId: TenantId,
  key: { employeeId: string; leaveTypeId: string; period: string },
) {
  return run(tenantId, () =>
    leaveRepo.withTx((tx) => leaveRepo.ensureLeaveBalance(tx, key)),
  );
}

async function countEntitlements(
  tenantId: TenantId,
  key: { employeeId: string; leaveTypeId: string; period: string },
): Promise<number> {
  return withOwner(async () => {
    const { rows } = await owner!.query(
      `SELECT count(*)::int AS n FROM business.leave_entitlements
        WHERE employee_id = $1 AND leave_type_id = $2 AND period = $3
          AND deleted_at IS NULL AND purged_at IS NULL`,
      [key.employeeId, key.leaveTypeId, key.period],
    );
    return (rows[0] as { n: number }).n;
  });
}

async function listFindings(
  tenantId: TenantId,
  status: "open" | "resolved" = "open",
) {
  return run(tenantId, () =>
    consistencyRepo.withTx((tx) =>
      consistencyRepo.listFindingsPage(tx, { status, limit: 100 }),
    ),
  );
}

// ── Suite ────────────────────────────────────────────────────────────

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.JOBS_RUNNER_ENABLED = "false";
  app = await boot();
  context = app.get(TenantContext);
  authRepo = app.get(AuthRepository);
  runner = app.get(JobRunnerService);
  jobRepo = app.get(JobRepository);
  employeeRepo = app.get(EmployeeRepository);
  leaveRepo = app.get(LeaveRepository);
  orgRepo = app.get(OrgRepository);
  consistencyRepo = app.get(ConsistencyRepository);
  owner = await connectErasure(process.env.MIGRATION_DATABASE_URL!);
  await run(tenantA, () => seedActorPrincipalFixtures(authRepo));
  // The flush tick — ensures every sweep row ONCE so subsequent
  // `markDue` ticks run exactly the job under test.
  await runner.tickTenant(tenantA);
});

afterAll(async () => {
  if (!DB) return;
  try {
    // Leave rows first — `leave_requests.employee_id` RESTRICT blocks
    // the employee purge while requests still name them.
    await owner!.query(
      `SELECT set_config('app.current_tenant_id', $1::text, false)`,
      [tenantA],
    );
    // FK order: leave/jobs rows first (they RESTRICT on employees &
    // policies), then the employee purge, then the org tables the
    // employee rows referenced (RESTRICT both directions).
    for (const table of [
      "leave_requests",
      "leave_adjustments",
      "leave_entitlements",
      "leave_balances",
      "consistency_findings",
      "scheduled_jobs",
      "leave_policies",
      "leave_types",
      "employments",
    ]) {
      await owner!.query(`DELETE FROM business.${table} WHERE tenant_id = $1`, [
        tenantA,
      ]);
    }
    await run(tenantA, () =>
      jobRepo.withTx((tx) => employeeRepo.purgeEmployeeData(tx)),
    );
    for (const table of ["work_schedules", "legal_entities"]) {
      await owner!.query(`DELETE FROM business.${table} WHERE tenant_id = $1`, [
        tenantA,
      ]);
    }
  } finally {
    await owner?.end().catch(() => {});
    await app.close();
  }
});

describe("leave.accrual (§4.2 delta-posting)", () => {
  envIt(
    "monthly × eligible pays rate × elapsed months; ineligible pays nothing; a second run posts nothing",
    { timeout: TEST_TIMEOUT },
    async () => {
      const entity = await seedEntity(tenantA);
      const type = await seedType(tenantA);
      await seedPolicy(tenantA, type.id, {
        effectiveFrom: `${year()}-01-01`,
        accrualRate: 2,
        accrualFrequency: "monthly",
        eligibility: { employmentTypes: ["permanent"] },
      });
      const eligible = await seedEmployee(tenantA, {
        legalEntityId: entity.id,
      });
      // §3.2's "completed calendar month of eligible service" — a
      // Jan-2 start ticks at the FIRST completed month (Feb), never
      // at the January month-end (the month wasn't fully served).
      await seedEmployment(tenantA, eligible.id, entity.id, {
        startDate: `${year()}-01-02`,
        employmentType: "permanent",
      });
      const ineligible = await seedEmployee(tenantA, {
        legalEntityId: entity.id,
      });
      await seedEmployment(tenantA, ineligible.id, entity.id, {
        startDate: `${year()}-01-02`,
        employmentType: "contractor",
      });
      await markDue("leave.accrual");
      await runner.tickTenant(tenantA);

      // Expected: month-end points ≤ today whose month was FULLY
      // eligible service — January is partial (started Jan 2), so
      // only months ≥ Feb count.
      let points = 0;
      for (let m = 1; m <= 12; m += 1) {
        const end = new Date(Date.UTC(Number(year()), m, 0))
          .toISOString()
          .slice(0, 10);
        if (m >= 2 && end <= day(0)) points += 1;
      }
      const key = {
        employeeId: eligible.id,
        leaveTypeId: type.id,
        period: currentPeriod(),
      };
      const balance = await run(tenantA, () =>
        leaveRepo.withTx((tx) => leaveRepo.findLeaveBalance(tx, key)),
      );
      // Zero due points ⇒ no posting AND no balance row (the sweep
      // returns before ensureLeaveBalance) — absent row ≡ zero accrued.
      expect(Number(balance?.entitled ?? 0)).toBe(2 * points);
      expect(
        await countEntitlements(tenantA, {
          ...key,
          employeeId: ineligible.id,
        }),
      ).toBe(0);

      // Double-run — delta 0 ⇒ no new posting.
      await markDue("leave.accrual");
      await runner.tickTenant(tenantA);
      // One entitlement row only when points actually accrued; early in
      // the year zero completed months ⇒ zero postings on both runs.
      expect(await countEntitlements(tenantA, key)).toBe(points > 0 ? 1 : 0);
      const after = await run(tenantA, () =>
        leaveRepo.withTx((tx) => leaveRepo.findLeaveBalance(tx, key)),
      );
      expect(Number(after?.entitled ?? 0)).toBe(2 * points);
    },
  );

  envIt(
    "perPeriod × daily proration pays the eligible-service-day fraction",
    { timeout: TEST_TIMEOUT },
    async () => {
      const entity = await seedEntity(tenantA);
      const type = await seedType(tenantA);
      await seedPolicy(tenantA, type.id, {
        effectiveFrom: `${year()}-01-01`,
        accrualRate: 14,
        accrualFrequency: "perPeriod",
        prorationRule: "daily",
      });
      const emp = await seedEmployee(tenantA, { legalEntityId: entity.id });
      // Start on the period's first day so the perPeriod accrual point
      // is due on any run date — a mid-year start only accrues once the
      // employment has begun, leaving no row for this assertion.
      const start = `${year()}-01-01`;
      await seedEmployment(tenantA, emp.id, entity.id, { startDate: start });
      await markDue("leave.accrual");
      await runner.tickTenant(tenantA);

      const key = {
        employeeId: emp.id,
        leaveTypeId: type.id,
        period: currentPeriod(),
      };
      const periodDays =
        Date.parse(`${Number(year()) + 1}-01-01T00:00:00Z`) / 86_400_000 -
        Date.parse(`${year()}-01-01T00:00:00Z`) / 86_400_000;
      const serviceDays =
        Date.parse(`${Number(year()) + 1}-01-01T00:00:00Z`) / 86_400_000 -
        Date.parse(`${start}T00:00:00Z`) / 86_400_000;
      // rate × days/days, rounded half-up ONCE at posting onto the
      // day-unit quantum (0.5).
      const expected = Math.round(((14 * serviceDays) / periodDays) * 2) / 2;
      const balance = await run(tenantA, () =>
        leaveRepo.withTx((tx) => leaveRepo.findLeaveBalance(tx, key)),
      );
      expect(Number(balance?.entitled)).toBe(expected);
    },
  );
});

describe("leave.carryover (§4.4 rollover)", () => {
  envIt(
    "remainder carries capped + marked, stale submitted auto-cancels, NULL cap carries 0, re-run is quiet",
    { timeout: TEST_TIMEOUT },
    async () => {
      const entity = await seedEntity(tenantA);
      const capped = await seedType(tenantA);
      await seedPolicy(tenantA, capped.id, {
        effectiveFrom: `${Number(year()) - 1}-01-01`,
        accrualRate: 10,
        accrualFrequency: "perPeriod",
        carryoverCap: 6,
      });
      const open = await seedType(tenantA);
      await seedPolicy(tenantA, open.id, {
        effectiveFrom: `${Number(year()) - 1}-01-01`,
        accrualRate: 10,
        accrualFrequency: "perPeriod",
        carryoverCap: null,
      });
      const emp = await seedEmployee(tenantA, { legalEntityId: entity.id });
      await seedEmployment(tenantA, emp.id, entity.id, {
        startDate: `${Number(year()) - 1}-06-01`,
      });
      // Closing-period state: 9 entitled, 2 taken (an approved request
      // inside the prior period) → available 7 → carry min(7, 6) = 6.
      // The stale submitted (2.00 pending) is EXCLUDED from available —
      // an impl that subtracts pending would carry min(5, 6) = 5.
      const priorKey = {
        employeeId: emp.id,
        leaveTypeId: capped.id,
        period: priorPeriod(),
      };
      const priorYear = priorPeriod().slice(0, 4);
      await seedEntitlement(tenantA, priorKey, "9.00");
      await run(tenantA, () =>
        leaveRepo.withTx(async (tx) => {
          await leaveRepo.insertLeaveRequest(tx, {
            employeeId: emp.id,
            leaveTypeId: capped.id,
            startDate: `${priorYear}-07-07`,
            endDate: `${priorYear}-07-08`,
            unit: "day",
            amount: "2.00",
            status: "approved",
          });
          await leaveRepo.recomputeLeaveBalance(tx, priorKey, "01-01");
        }),
      );
      // Stale submitted — startDate in the closing period.
      const stale = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          leaveRepo.insertLeaveRequest(tx, {
            employeeId: emp.id,
            leaveTypeId: capped.id,
            startDate: `${priorYear}-08-01`,
            endDate: `${priorYear}-08-01`,
            unit: "day",
            amount: "2.00",
            status: "submitted",
          }),
        ),
      );
      // NULL-cap pair — a bare balance row (available ≠ 0) still
      // carries ZERO.
      const openPrior = {
        employeeId: emp.id,
        leaveTypeId: open.id,
        period: priorPeriod(),
      };
      await seedEntitlement(tenantA, openPrior, "4.00");

      await markDue("leave.carryover");
      await runner.tickTenant(tenantA);
      expect(await jobError("leave.carryover")).toBeNull();

      const carried = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          leaveRepo.findLeaveBalance(tx, {
            employeeId: emp.id,
            leaveTypeId: capped.id,
            period: currentPeriod(),
          }),
        ),
      );
      expect(Number(carried?.entitled)).toBe(6);
      const carryRows = await withOwner(async () => {
        const { rows } = await owner!.query(
          `SELECT amount, carried_over, source_policy_id FROM business.leave_entitlements
            WHERE employee_id = $1 AND leave_type_id = $2 AND period = $3
              AND deleted_at IS NULL AND purged_at IS NULL`,
          [emp.id, capped.id, currentPeriod()],
        );
        return rows as {
          amount: string;
          carried_over: string | null;
          source_policy_id: string | null;
        }[];
      });
      expect(carryRows).toHaveLength(1);
      expect(Number(carryRows[0]!.carried_over)).toBe(6);

      // The carry's closing leg — `−6` debits the CLOSING period so
      // the moved days can't be spent twice (a backdated request
      // deriving the closing balance finds only the true residue:
      // entitled 9 + adjusted −6 − taken 2 = 1 spendable).
      const debits = await withOwner(async () => {
        const { rows } = await owner!.query(
          `SELECT amount, reason, actor_id FROM business.leave_adjustments
            WHERE employee_id = $1 AND leave_type_id = $2 AND period = $3
              AND deleted_at IS NULL AND purged_at IS NULL`,
          [emp.id, capped.id, priorPeriod()],
        );
        return rows as {
          amount: string;
          reason: string;
          actor_id: string | null;
        }[];
      });
      expect(debits).toHaveLength(1);
      expect(debits[0]!.reason).toBe("carryover");
      expect(Number(debits[0]!.amount)).toBe(-6);
      expect(debits[0]!.actor_id).toBeNull();
      const closing = await run(tenantA, () =>
        leaveRepo.withTx((tx) => leaveRepo.findLeaveBalance(tx, priorKey)),
      );
      expect(Number(closing?.adjusted)).toBe(-6);

      const staleRow = await withOwner(async () => {
        const { rows } = await owner!.query(
          `SELECT status FROM business.leave_requests WHERE id = $1`,
          [stale.id],
        );
        return rows[0] as { status: string } | undefined;
      });
      expect(staleRow?.status).toBe("cancelled");
      // `reason 'period-rollover'` rides the audit row's newValues
      // (§4.4's auto-cancel carries it — the request row has no
      // reason column).
      const reasonAudit = await withOwner(async () => {
        const { rows } = await owner!.query(
          `SELECT count(*)::int AS n FROM business.audit_logs
            WHERE entity_id = $1 AND action = 'leave.request.cancelled'
              AND new_values->>'reason' = 'period-rollover'`,
          [stale.id],
        );
        return (rows[0] as { n: number }).n;
      });
      expect(reasonAudit).toBe(1);

      // NULL cap ⇒ no new-period entitlement at all.
      expect(
        await countEntitlements(tenantA, {
          employeeId: emp.id,
          leaveTypeId: open.id,
          period: currentPeriod(),
        }),
      ).toBe(0);

      // Re-run — the closing period is settled; nothing posts again.
      await markDue("leave.carryover");
      await runner.tickTenant(tenantA);
      expect(
        await countEntitlements(tenantA, {
          employeeId: emp.id,
          leaveTypeId: capped.id,
          period: currentPeriod(),
        }),
      ).toBe(1);
    },
  );
});

describe("leave.carryover-expiry (§4.5 FIFO residue)", () => {
  envIt(
    "posts one −expired adjustment on the due period; re-run posts nothing",
    { timeout: TEST_TIMEOUT },
    async () => {
      const entity = await seedEntity(tenantA);
      const type = await seedType(tenantA);
      await seedPolicy(tenantA, type.id, {
        effectiveFrom: `${Number(year()) - 1}-01-01`,
        accrualRate: 10,
        accrualFrequency: "perPeriod",
        carryoverCap: 10,
        carryoverExpiryMonths: 1,
      });
      const emp = await seedEmployee(tenantA, { legalEntityId: entity.id });
      await seedEmployment(tenantA, emp.id, entity.id, {
        startDate: `${Number(year()) - 1}-06-01`,
      });
      // Prior period: 6 carried in, 1 taken → residue 5 expires.
      const key = {
        employeeId: emp.id,
        leaveTypeId: type.id,
        period: priorPeriod(),
      };
      await seedEntitlement(tenantA, key, "6.00", "6.00");
      await run(tenantA, () =>
        leaveRepo.withTx(async (tx) => {
          await leaveRepo.insertLeaveRequest(tx, {
            employeeId: emp.id,
            leaveTypeId: type.id,
            startDate: `${priorPeriod()}`.slice(0, 4) + "-07-07",
            endDate: `${priorPeriod()}`.slice(0, 4) + "-07-07",
            unit: "day",
            amount: "1.00",
            status: "approved",
          });
          await leaveRepo.recomputeLeaveBalance(tx, key, "01-01");
        }),
      );

      await markDue("leave.carryover-expiry");
      await runner.tickTenant(tenantA);

      const adjustments = await withOwner(async () => {
        const { rows } = await owner!.query(
          `SELECT amount, reason, actor_id FROM business.leave_adjustments
            WHERE employee_id = $1 AND leave_type_id = $2 AND period = $3
              AND deleted_at IS NULL AND purged_at IS NULL`,
          [emp.id, type.id, priorPeriod()],
        );
        return rows as {
          amount: string;
          reason: string;
          actor_id: string | null;
        }[];
      });
      const expiry = adjustments.filter((a) => a.reason === "carryover-expiry");
      expect(expiry).toHaveLength(1);
      expect(Number(expiry[0]!.amount)).toBe(-5);
      expect(expiry[0]!.actor_id).toBeNull();

      await markDue("leave.carryover-expiry");
      await runner.tickTenant(tenantA);
      const again = await withOwner(async () => {
        const { rows } = await owner!.query(
          `SELECT count(*)::int AS n FROM business.leave_adjustments
            WHERE employee_id = $1 AND leave_type_id = $2 AND period = $3
              AND reason = 'carryover-expiry'
              AND deleted_at IS NULL AND purged_at IS NULL`,
          [emp.id, type.id, priorPeriod()],
        );
        return (rows[0] as { n: number }).n;
      });
      expect(again).toBe(1);
    },
  );
});

describe("leave.presence (§8.4 converge)", () => {
  envIt(
    "active+covering → onLeave, onLeave+uncovered → active, suspended untouched; edges write once",
    { timeout: TEST_TIMEOUT },
    async () => {
      const entity = await seedEntity(tenantA);
      const type = await seedType(tenantA);
      const toLeave = await seedEmployee(tenantA, {
        legalEntityId: entity.id,
      });
      const returning = await seedEmployee(tenantA, {
        legalEntityId: entity.id,
        status: "onLeave",
      });
      const suspended = await seedEmployee(tenantA, {
        legalEntityId: entity.id,
        status: "suspended",
      });
      // A window straddling any tz-shifted "today" (±3d).
      const covering = { start: day(-3), end: day(3) };
      await run(tenantA, () =>
        leaveRepo.withTx(async (tx) => {
          await leaveRepo.insertLeaveRequest(tx, {
            employeeId: toLeave.id,
            leaveTypeId: type.id,
            startDate: covering.start,
            endDate: covering.end,
            unit: "day",
            amount: "5.00",
            status: "approved",
          });
          await leaveRepo.insertLeaveRequest(tx, {
            employeeId: suspended.id,
            leaveTypeId: type.id,
            startDate: covering.start,
            endDate: covering.end,
            unit: "day",
            amount: "5.00",
            status: "approved",
          });
        }),
      );

      await markDue("leave.presence");
      await runner.tickTenant(tenantA);

      const status = async (id: string) =>
        run(tenantA, () =>
          employeeRepo.withTx(async (tx) => {
            const e = await employeeRepo.findEmployeeById(tx, id);
            return e?.status;
          }),
        );
      expect(await status(toLeave.id)).toBe("onLeave");
      expect(await status(returning.id)).toBe("active");
      expect(await status(suspended.id)).toBe("suspended");

      // Second tick — converged employees emit NO duplicate edges:
      // the edge seam only writes when the flip lands (statuses
      // already hold → no outbox, no audit).
      const edgeCount = async () =>
        withOwner(async () => {
          const { rows } = await owner!.query(
            `SELECT count(*)::int AS n FROM business.outbox_events
              WHERE type IN ('leave.onleave.started','leave.onleave.ended')
                AND payload->>'employeeId' = ANY($1)`,
            [[toLeave.id, returning.id, suspended.id]],
          );
          return (rows[0] as { n: number }).n;
        });
      const edgesBefore = await edgeCount();
      expect(edgesBefore).toBe(2); // started + ended from the first tick
      await markDue("leave.presence");
      await runner.tickTenant(tenantA);
      expect(await edgeCount()).toBe(edgesBefore);
      expect(await status(toLeave.id)).toBe("onLeave");
      expect(await status(returning.id)).toBe("active");
      expect(await status(suspended.id)).toBe("suspended");
    },
  );
});

describe("consistency.check (§6.4 + §11 + the findings surface)", () => {
  envIt(
    "injected drift lands a finding + fails the job; repairing resolves it; clean stays silent",
    { timeout: TEST_TIMEOUT },
    async () => {
      // Clean baseline — the flush tick already ran clean; confirm.
      const baseline = await listFindings(tenantA);
      expect(baseline.filter((f) => f.kind.startsWith("leave."))).toHaveLength(
        0,
      );

      const entity = await seedEntity(tenantA);
      const type = await seedType(tenantA);
      const emp = await seedEmployee(tenantA, { legalEntityId: entity.id });
      const key = {
        employeeId: emp.id,
        leaveTypeId: type.id,
        period: currentPeriod(),
      };
      await seedEntitlement(tenantA, key, "8.00");
      // Drift #1 — materialized entitled ≠ Σ sources.
      const balance = await run(tenantA, () =>
        leaveRepo.withTx((tx) => leaveRepo.findLeaveBalance(tx, key)),
      );
      await withOwner(() =>
        owner!.query(
          `UPDATE business.leave_balances SET entitled = 0 WHERE id = $1`,
          [balance!.id],
        ),
      );
      // Drift #2 — overdraw: taken > entitled+adjusted on a
      // !allowNegativeBalance type (the seeded type defaults false).
      const overType = await seedType(tenantA);
      const overEmp = await seedEmployee(tenantA, {
        legalEntityId: entity.id,
      });
      const overKey = {
        employeeId: overEmp.id,
        leaveTypeId: overType.id,
        period: currentPeriod(),
      };
      await seedBalance(tenantA, overKey);
      await run(tenantA, () =>
        leaveRepo.withTx(async (tx) => {
          await leaveRepo.insertLeaveRequest(tx, {
            employeeId: overEmp.id,
            leaveTypeId: overType.id,
            startDate: `${year()}-07-07`,
            endDate: `${year()}-07-07`,
            unit: "day",
            amount: "1.00",
            status: "approved",
          });
          await leaveRepo.recomputeLeaveBalance(tx, overKey, "01-01");
        }),
      );

      await markDue("consistency.check");
      await runner.tickTenant(tenantA);

      const findings = await listFindings(tenantA);
      const kinds = findings.map((f) => f.kind);
      // The job FAILED — the finding channel still fires (asserted
      // first: its message IS the scan's digest when this fails).
      const consistencyErr = await jobError("consistency.check");
      if (kinds.length === 0 && consistencyErr !== null) {
        console.log("[spec] consistency.check last_error:", consistencyErr);
      }
      expect(consistencyErr).not.toBeNull();
      expect(kinds).toContain("leave.balance.entitled");
      expect(kinds).toContain("leave.balance.overdraw");
      // And the admin surface reads it back.
      const page = await run(tenantA, () =>
        app.get(ConsistencyService).listFindings({ status: "open" }),
      );
      expect(page.items.length).toBeGreaterThanOrEqual(2);

      // Repair the materialization drift; the overdraw stays.
      await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          leaveRepo.recomputeLeaveBalance(tx, key, "01-01"),
        ),
      );
      await markDue("consistency.check");
      await runner.tickTenant(tenantA);
      const after = await listFindings(tenantA);
      expect(after.map((f) => f.kind)).not.toContain("leave.balance.entitled");
      expect(after.map((f) => f.kind)).toContain("leave.balance.overdraw");
      const resolved = await listFindings(tenantA, "resolved");
      expect(
        resolved.map((f) => f.kind).includes("leave.balance.entitled"),
      ).toBe(true);
    },
  );
});
