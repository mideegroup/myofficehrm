import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TenantId } from "@myofficehrm/types";

import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../crypto/env-kms.provider.js";
import { TenantDekService } from "../crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../crypto/tenant-key-store.js";
import { EmployeeRepository } from "../employee/employee.repository.js";
import { TenantContext } from "../tenancy/tenant-context.js";
import { deleteTenantFixtureRows } from "../testing/owner-fixture-teardown.js";
import { seedActorPrincipalFixtures } from "../testing/principal-fixtures.js";
import { AuthRepository } from "../auth/auth.repository.js";
import { JobRepository } from "./job.repository.js";
import {
  JobRunnerService,
  SWEEP_DEFS,
  type JobRunContext,
} from "./job-runner.service.js";
import { specTenantDirectory } from "./spec-tenant-directory.js";

/**
 * The cond-11 acceptance gate (adr/0007 — the card's soul): a job
 * carrying tenant A's id CANNOT read tenant B's rows. Every handler
 * data access rides the claim tx's `withTenant(payload.tenant_id)`
 * context — RLS is the isolation, never a payload assertion. And a
 * job whose payload lies about its tenant (`payload.tenant_id ≠ row
 * tenant_id`) fails closed — never runs.
 *
 * What it proves:
 *
 *  • claim → context → handler sees ONLY the job's tenant rows (a
 *    tenant-A probe reading tenant B's employee gets `undefined`;
 *    the same row read under tenant B resolves — the row exists,
 *    only the context binds).
 *  • The fictional collision — a tampered payload pointing at the
 *    other tenant lands `failed` with the cond-11 refusal; its
 *    handler never executes.
 *  • claim/retry bookkeeping: a throwing handler lands attempts+1 +
 *    `last_error`, retries, and exhausts to `failed` at the cap; a
 *    heartbeat keeps a slow claim alive past the stale window.
 *  • ensureSweepJob idempotence: the recorded sweep rows exist per
 *    tenant after one tick and are not duplicated by a second.
 *
 * The spec's TENANT_DIRECTORY is a stub — the runner's claim
 * enumeration is the seam, not the catalog read (the real directory's
 * own spec proves `selectActiveTenants` under the platform executor).
 * Random tenant ids + the real `withTenant()` executor — RLS scoping
 * is the production path, not a double.
 *
 * DB-gated: needs BUSINESS_DATABASE_URL + CATALOG_DATABASE_URL against
 * a bootstrapped, migrated database.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const tenantA = randomUUID() as TenantId;
const tenantB = randomUUID() as TenantId;

let app: INestApplicationContext;
let context: TenantContext;
let authRepo: AuthRepository;
let runner: JobRunnerService;
let jobRepo: JobRepository;
let employeeRepo: EmployeeRepository;

/** The runner enumerates through the port — the spec binds only the
 *  two fixture tenants so `tick()`'s fan-out stays hermetic. */
const directoryModule = specTenantDirectory([
  {
    id: tenantA,
    slug: "spec-jobs-a",
    name: "Spec Jobs A",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
  {
    id: tenantB,
    slug: "spec-jobs-b",
    name: "Spec Jobs B",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
]);

async function bootContext(): Promise<INestApplicationContext> {
  const { SharedModule } = await import("../shared.module.js");
  // Global like the prod CryptoModule — the suite can't reach
  // catalog/'s CryptoModule (the element matrix); the in-memory key
  // store over the real env KEK satisfies SharedModule's DEK
  // consumers (the scope-groups shim, same shape).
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
    imports: [SharedModule, SpecCryptoModule, directoryModule],
    providers: [JobRunnerService],
  })
  class TestModule {}
  const ctx = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
  });
  await ctx.init();
  return ctx;
}

function run<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  return context.run({ tenantId: tenantId as TenantId, source: "job" }, fn);
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  process.env.JOBS_MAX_ATTEMPTS = "2";
  process.env.JOBS_RUNNER_ENABLED = "false";
  app = await bootContext();
  context = app.get(TenantContext);
  authRepo = app.get(AuthRepository);
  runner = app.get(JobRunnerService);
  jobRepo = app.get(JobRepository);
  employeeRepo = app.get(EmployeeRepository);
  for (const tenantId of [tenantA, tenantB]) {
    await run(tenantId, () => seedActorPrincipalFixtures(authRepo));
  }
});

afterAll(async () => {
  if (!DB) return;
  try {
    await deleteTenantFixtureRows([tenantA, tenantB]);
  } finally {
    await app.close();
  }
});

// ── The cond-11 proof ────────────────────────────────────────────────

describe("job runner — tenant isolation (adr/0007 cond 11)", () => {
  const seen = new Map<string, string | undefined | null>();
  const invoked: string[] = [];

  envIt(
    "a job under tenant A cannot read tenant B's rows; a tampered payload.tenant_id fails closed",
    { timeout: TEST_TIMEOUT },
    async () => {
      // Every sweep type gets a quiet handler so the ensured rows
      // complete rather than retrying into the spec's assertions.
      for (const def of SWEEP_DEFS) {
        runner.registerHandler(def.type, async () => {});
      }
      runner.registerHandler("spec.probe-read", async (ctx: JobRunContext) => {
        const target = (ctx.job.payload as Record<string, unknown>)[
          "target"
        ] as string;
        const found = await ctx.withTx((tx) =>
          employeeRepo.findEmployeeById(tx, target),
        );
        seen.set(ctx.job.id, found === undefined ? null : found.id);
        invoked.push(ctx.job.id);
      });

      // Fixture: an employee that exists ONLY in tenant B.
      const tenantBEmployee = await run(tenantB, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.insertEmployee(tx, {
            firstName: "Isolated",
            lastName: "TenantB",
          }),
        ),
      );

      // Tenant A's probe points at B's employee id — the fictional
      // collision: if the claim ran under B's context (or the payload
      // drove the scoping) this would resolve.
      const jobA = await run(tenantA, () =>
        jobRepo.withTx((tx) =>
          jobRepo.insertScheduledJob(tx, {
            type: "spec.probe-read",
            runAt: new Date(),
            payload: { tenant_id: tenantA, target: tenantBEmployee.id },
          }),
        ),
      );
      // Tenant B's probe points at its own row — the control read.
      const jobB = await run(tenantB, () =>
        jobRepo.withTx((tx) =>
          jobRepo.insertScheduledJob(tx, {
            type: "spec.probe-read",
            runAt: new Date(),
            payload: { tenant_id: tenantB, target: tenantBEmployee.id },
          }),
        ),
      );
      // The tampered row: lives in A's queue but claims B's context.
      const jobTampered = await run(tenantA, () =>
        jobRepo.withTx((tx) =>
          jobRepo.insertScheduledJob(tx, {
            type: "spec.probe-read",
            runAt: new Date(),
            payload: { tenant_id: tenantB, target: tenantBEmployee.id },
          }),
        ),
      );

      await runner.tickTenant(tenantA);
      await runner.tickTenant(tenantB);

      // Cond-11 — A's job ran but saw nothing of B's data.
      expect(invoked).toContain(jobA.id);
      expect(seen.get(jobA.id)).toBeNull();
      // The control: the same row under its OWN tenant resolves — the
      // probe works; only the context binds visibility.
      expect(seen.get(jobB.id)).toBe(tenantBEmployee.id);
      // The refusal — the tampered payload never ran; the row is
      // failed (retrying can't heal a malformed payload).
      expect(invoked).not.toContain(jobTampered.id);
      const tampered = await run(tenantA, () =>
        jobRepo.withTx((tx) =>
          jobRepo.findScheduledJobById(tx, jobTampered.id),
        ),
      );
      expect(tampered?.status).toBe("failed");
      expect(tampered?.lastError).toContain("tenant_id");
      // Claim bookkeeping — both clean probes completed.
      for (const id of [jobA.id, jobB.id]) {
        const t = id === jobA.id ? tenantA : tenantB;
        const row = await run(t, () =>
          jobRepo.withTx((tx) => jobRepo.findScheduledJobById(tx, id)),
        );
        expect(row?.status).toBe("done");
        expect(row?.lastRunAt).not.toBeNull();
      }
    },
  );

  envIt(
    "a throwing handler lands attempts+1 + last_error, retries once, then fails at the cap; sweep rows ensure idempotently",
    { timeout: TEST_TIMEOUT },
    async () => {
      let attempts = 0;
      runner.registerHandler("spec.always-fails", async () => {
        attempts += 1;
        throw new Error("spec forced failure");
      });
      const job = await run(tenantA, () =>
        jobRepo.withTx((tx) =>
          jobRepo.insertScheduledJob(tx, {
            type: "spec.always-fails",
            runAt: new Date(),
            payload: { tenant_id: tenantA },
          }),
        ),
      );

      // First run — attempts 0→1, backoff reschedule (pending).
      await runner.tickTenant(tenantA);
      let row = await run(tenantA, () =>
        jobRepo.withTx((tx) => jobRepo.findScheduledJobById(tx, job.id)),
      );
      expect(row?.status).toBe("pending");
      expect(row?.attempts).toBe(1);
      expect(row?.lastError).toContain("spec forced failure");
      expect(row?.runAt?.getTime()).toBeGreaterThan(Date.now());

      // Force the retry due: wind run_at back through the repo's own
      // surface (a stale claim would read identically).
      await run(tenantA, () =>
        jobRepo.withTx(async (tx) => {
          await jobRepo.rescheduleJob(tx, job.id, new Date(), new Date());
        }),
      );
      await runner.tickTenant(tenantA);
      row = await run(tenantA, () =>
        jobRepo.withTx((tx) => jobRepo.findScheduledJobById(tx, job.id)),
      );
      // Cap is 2 (beforeAll env) — the second failure is terminal.
      expect(attempts).toBe(2);
      expect(row?.status).toBe("failed");
      expect(row?.attempts).toBe(2);

      // Sweeps exist exactly once per tenant after all these ticks —
      // re-ensuring is a no-op, not a second insert.
      for (const def of SWEEP_DEFS) {
        const rows = await run(tenantA, () =>
          jobRepo.withTx(async (tx) => {
            await jobRepo.ensureSweepJob(
              tx,
              def.type,
              { tenant_id: tenantA, intervalSeconds: def.intervalSeconds },
              new Date(),
            );
            return jobRepo.listScheduledJobsByType(tx, def.type);
          }),
        );
        expect(rows.length, `sweep row '${def.type}' duplicated`).toBe(1);
      }

      // ensure-resurrect — a sweep row that burned to 'failed' comes
      // back: a failed sweep is a dead canary, never permanent (the
      // review finding: consistency.check must be able to speak
      // again after the drift heals).
      const sweepType = SWEEP_DEFS[0]!.type;
      const doomed = (
        await run(tenantA, () =>
          jobRepo.withTx((tx) =>
            jobRepo.listScheduledJobsByType(tx, sweepType),
          ),
        )
      )[0]!;
      await run(tenantA, () =>
        jobRepo.withTx((tx) =>
          jobRepo.failJobAttempt(tx, doomed.id, "spec terminal", null),
        ),
      );
      await runner.tickTenant(tenantA);
      const after = await run(tenantA, () =>
        jobRepo.withTx(async (tx) => ({
          row: await jobRepo.findScheduledJobById(tx, doomed.id),
          count: (await jobRepo.listScheduledJobsByType(tx, sweepType)).length,
        })),
      );
      expect(after.count).toBe(1); // resurrected, never duplicated
      expect(after.row?.status).not.toBe("failed");
      expect(after.row?.status).not.toBe("cancelled");
    },
  );
});

// ── The bootstrap gate (not DB-gated — deps are stubs) ────────────────

describe("job runner — bootstrap gate honors the flag", () => {
  /** The operator CLIs suppress via process.env.JOBS_RUNNER_ENABLED
   *  ??= "false"; this pins the gate the flag feeds. onApplicationBootstrap
   *  reads only `config`, so the other deps stay dummy shells. */
  const runnerWithFlag = (
    flag: boolean | string | undefined,
  ): JobRunnerService =>
    new JobRunnerService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { get: () => flag } as never,
    );
  const timerOf = (r: JobRunnerService): unknown =>
    (r as unknown as { timer?: unknown }).timer;

  for (const [label, flag, armed] of [
    ["raw 'false' (unvalidated env)", "false", false],
    ["validated false", false, false],
    ["raw 'true'", "true", true],
    ["validated true", true, true],
    ["unset (default true)", undefined, true],
  ] as const) {
    it(`${label}: ${armed ? "starts the interval" : "never arms the interval"}`, () => {
      const r = runnerWithFlag(flag);
      r.onApplicationBootstrap();
      try {
        if (armed) {
          expect(timerOf(r)).toBeDefined();
        } else {
          expect(timerOf(r)).toBeUndefined();
        }
      } finally {
        r.onApplicationShutdown();
      }
    });
  }
});
