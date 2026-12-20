import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { PlatformExecutor } from "@myofficehrm/db-catalog";
import {
  backdateProvisioningJob,
  deleteProvisioningFixtureRows,
  findEntitlementByTenant,
  listMembershipsForTenant,
  listProvisioningJobs,
  listTenants,
  PROVISIONING_STEPS,
  selectTenantBySlug,
} from "@myofficehrm/db-catalog";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { normalizeEmail } from "../../shared/auth/password-policy.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../../shared/crypto/tenant-key-store.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import type { TenantId } from "@myofficehrm/types";

import { EntitlementCheckService } from "../../shared/entitlement/entitlement-check.service.js";
import { PlatformAuditWriter } from "../audit/platform-audit-writer.js";
import { EntitlementService } from "../entitlement/entitlement.service.js";
import {
  PLATFORM_EXECUTOR,
  platformExecutorProvider,
} from "../platform-executor.js";
import { TenantDirectoryPortsModule } from "../tenant-directory-ports.module.js";
import {
  ProvisioningKillSignal,
  ProvisioningService,
  type ProvisionInput,
} from "./provisioning.service.js";
import {
  WELCOME_MAILER,
  type WelcomeMailer,
  type WelcomeNotice,
} from "./welcome.js";

/**
 * Provisioning acceptance suite (P1-T5, `08` §4): concurrent same-slug
 * provisions, kill-and-resume at every step boundary, terminal failure,
 * the first-run/operator gate, and the fixed-tenant pin.
 *
 * DB-gated like the executor/auth specs: needs BUSINESS_DATABASE_URL +
 * CATALOG_DATABASE_URL against a bootstrapped, migrated database (the CI
 * `integration` stage provides both). Everything runs through the REAL
 * Nest DI tree — SharedModule + the real platform executor + the real
 * shared TenantSeedRepository — with only the delivery seam faked
 * (`RecordingWelcomeMailer`, the WELCOME_MAILER port's test double).
 * Business-side assertions go through AuthRepository under
 * `TenantContext.run({source: "job"})` — the sanctioned job path
 * (adr/0007 cond 11), so RLS scoping is the production path, not a
 * double.
 *
 * Every provision call carries a valid `setupToken` — the spec boots in
 * operator mode (`PROVISIONING_SETUP_TOKEN` set) so gate behaviour is a
 * controllable input, not a function of test ordering.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 120_000;
const SETUP_TOKEN = "spec-setup-token-0123456789abcdef";
const SEED_PERMISSION_KEYS = [
  "user:invite",
  "team:read",
  "employee:read",
  "compensation:read",
  "field:salary:read",
  "settings:write",
];

class RecordingWelcomeMailer implements WelcomeMailer {
  sent: WelcomeNotice[] = [];
  failWith: string | undefined;

  sendWelcome(notice: WelcomeNotice): Promise<void> {
    if (this.failWith !== undefined) {
      const message = this.failWith;
      this.failWith = undefined;
      return Promise.reject(new Error(message));
    }
    this.sent.push(notice);
    return Promise.resolve();
  }
}

let app: INestApplicationContext;
let platform: PlatformExecutor;
let provisioner: ProvisioningService;
let mailer: RecordingWelcomeMailer;
let context: TenantContext;
let repo: AuthRepository;
let entitlementCheck: EntitlementCheckService;
// Second context for the TENANT_FIXED_ID suite — shares the URL-keyed
// runtime pool, so it stays open until the outer afterAll (closing it
// early would end the pool the main context still uses).
let fixedApp: INestApplicationContext | undefined;
let ambientFixedId: string | undefined;

// Fixture bookkeeping — every tenant the suite creates, for teardown.
const fixtureTenants: { tenantId: string; adminEmail: string }[] = [];

async function boot(): Promise<INestApplicationContext> {
  const [{ SharedModule }] = await Promise.all([
    import("../../shared/shared.module.js"),
  ]);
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
    // The production global directory port is load-bearing for adr/0010:
    // the provisioning seed/refresh steps call withTenant() outside an
    // ambient tenant context, so the routing executor must fall back to
    // the real catalog directory rather than silently assuming default.
    imports: [SharedModule, SpecCryptoModule, TenantDirectoryPortsModule],
    providers: [
      platformExecutorProvider,
      PlatformAuditWriter,
      ProvisioningService,
      EntitlementService,
      { provide: WELCOME_MAILER, useClass: RecordingWelcomeMailer },
    ],
  })
  class TestProvisioningModule {}
  const ctx = await NestFactory.createApplicationContext(
    TestProvisioningModule,
    { logger: false },
  );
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

function input(slug: string): ProvisionInput {
  return {
    slug,
    name: `Org ${slug}`,
    adminEmail: `admin-${slug}@spec.invalid`,
    adminDisplayName: "Spec Admin",
    setupToken: SETUP_TOKEN,
  };
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

async function jobsFor(tenantId: string) {
  const rows = await platform.run((db) => listProvisioningJobs(db, tenantId));
  const order = new Map(
    PROVISIONING_STEPS.map((s, i) => [s as string, i] as const),
  );
  return rows.sort(
    (a, b) => (order.get(a.step) ?? 99) - (order.get(b.step) ?? 99),
  );
}

/** The full "no duplicate effects" assertion pack for a converged run. */
async function assertConvergedOnce(
  tenantId: string,
  inp: ProvisionInput,
  options?: { welcomeNotices?: number },
): Promise<void> {
  const jobs = await jobsFor(tenantId);
  expect(jobs).toHaveLength(PROVISIONING_STEPS.length);
  expect(jobs.map((j) => j.status)).toEqual(
    Array(PROVISIONING_STEPS.length).fill("done"),
  );

  await run(tenantId, async () => {
    const admin = await repo.findUserByNormalizedEmail(
      normalizeEmail(inp.adminEmail),
    );
    expect(admin).toBeDefined();
    expect(admin!.status).toBe("invited");
    expect(admin!.userType).toBe("user");
    expect(admin!.platformUserId).toBeNull();
    expect(admin!.email).toBe(inp.adminEmail);

    // adr/0009's bootstrap principal is the first tenant row and the
    // honest author of every seed write. The literal is the contract —
    // catalog tests deliberately do not import the business package.
    const systemPrincipalId = "00000000-0000-0000-0000-000000000001";
    const system = await repo.findUserById(systemPrincipalId);
    expect(system).toBeDefined();
    expect(system).toMatchObject({
      id: systemPrincipalId,
      userType: "system_job",
      platformUserId: null,
      isVisible: false,
      status: "active",
      createdBy: systemPrincipalId,
    });
    expect(admin!.createdBy).toBe(systemPrincipalId);

    const invites = await repo.listUserTokensForUser(admin!.id);
    expect(invites.filter((t) => t.status === "pending")).toHaveLength(1);

    const role = await repo.findRoleByKey("tenant-admin");
    expect(role).toBeDefined();
    expect(role!.createdBy).toBe(systemPrincipalId);
    const alumni = await repo.findRoleByKey("alumni");
    expect(alumni).toBeDefined();
    expect(alumni!.isSystem).toBe(true);
    expect(alumni!.createdBy).toBe(systemPrincipalId);
    for (const key of SEED_PERMISSION_KEYS) {
      expect(await repo.findPermissionByKey(key), key).toBeDefined();
    }
    expect(await repo.getSecurityPolicy()).toBeDefined();
  });

  // adr/0008: provisioning creates NO Account and NO membership — the
  // invited admin creates/links an Account at invite acceptance, which
  // writes the index row.
  const memberships = await platform.run((db) =>
    listMembershipsForTenant(db, tenantId),
  );
  expect(memberships).toEqual([]);

  const entitlement = await platform.run((db) =>
    findEntitlementByTenant(db, tenantId),
  );
  expect(entitlement?.planCode).toBe("free");

  // P1-T6 — the `entitlement` step also resolves the FIRST snapshot:
  // a converged tenant is born with its TenantSetting cache populated.
  const snapshot = await run(tenantId, () => entitlementCheck.snapshot());
  expect(snapshot).toBeDefined();
  expect(snapshot!.source).toBe("catalog");
  expect(snapshot!.planCode).toBe("free");

  expect(mailer.sent.filter((n) => n.tenantId === tenantId)).toHaveLength(
    options?.welcomeNotices ?? 1,
  );
}

async function cleanupTenant(tenantId: string): Promise<void> {
  await deleteTenantFixtureRows([tenantId]);
  await platform.run((db) => deleteProvisioningFixtureRows(db, [tenantId]));
}

beforeAll(async () => {
  if (!DB) return;
  process.env.PROVISIONING_SETUP_TOKEN = SETUP_TOKEN;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  // The SaaS-topology describes need TENANT_FIXED_ID unset — a
  // self-host .env pinning the fixed deployment would leak the fixed
  // path into every provision + entitlement assertion (the
  // fixed-tenant describe sets its own). Save + restore: the afterAll
  // hands the ambient value back to the shared worker.
  ambientFixedId = process.env.TENANT_FIXED_ID;
  delete process.env.TENANT_FIXED_ID;
  app = await boot();
  platform = app.get<PlatformExecutor>(PLATFORM_EXECUTOR);
  provisioner = app.get(ProvisioningService);
  mailer = app.get<RecordingWelcomeMailer>(WELCOME_MAILER);
  context = app.get(TenantContext);
  repo = app.get(AuthRepository);
  entitlementCheck = app.get(EntitlementCheckService);

  // Virgin catalog required — the fixed-tenant describe's pinned gate
  // counts EVERY non-deleted tenant, so a leftover of ANY origin closes
  // provisioning before the pinned tenant is even born. Files run
  // serially but in platform-dependent order (CI surfaced this: another
  // file's leaked tenant is indistinguishable from a crashed run's
  // residue), so the sweep covers every tenant, not just this suite's
  // slugs — the same posture as provisioning.first-run.spec.ts.
  const stale = await platform.run((db) => listTenants(db));
  for (const t of stale) {
    await cleanupTenant(t.id);
  }
});

// Per-test cleanup — every tenant goes away between tests so the
// first-run gate's `countNonDeletedTenants` reads a clean catalog (a
// leftover tenant of ANY status would close the surface for the next
// test).
afterEach(async () => {
  if (!DB) return;
  while (fixtureTenants.length > 0) {
    const { tenantId } = fixtureTenants.pop()!;
    await cleanupTenant(tenantId);
  }
});

afterAll(async () => {
  if (!DB) return;
  try {
    while (fixtureTenants.length > 0) {
      const { tenantId } = fixtureTenants.pop()!;
      await cleanupTenant(tenantId);
    }
  } finally {
    delete process.env.PROVISIONING_SETUP_TOKEN;
    if (ambientFixedId !== undefined) {
      process.env.TENANT_FIXED_ID = ambientFixedId;
    } else {
      delete process.env.TENANT_FIXED_ID;
    }
    await fixedApp?.close();
    await app.close();
  }
});

describe("concurrent same-slug provisions (08 §4 + card)", () => {
  envIt(
    "two simultaneous provisions produce exactly one tenant and both converge honest",
    { timeout: TEST_TIMEOUT },
    async () => {
      const inp = input(`cc-${randomUUID().slice(0, 8)}`);
      const [a, b] = await Promise.all([
        provisioner.provision(inp),
        provisioner.provision(inp),
      ]);
      fixtureTenants.push({
        tenantId: a.tenantId,
        adminEmail: inp.adminEmail,
      });

      expect(a.outcome).toBe("active");
      expect(b.outcome).toBe("active");
      // The loser resolved to the winner's tenant — one row, one run.
      expect(a.tenantId).toBe(b.tenantId);

      const tenant = await platform.run((db) =>
        selectTenantBySlug(db, inp.slug),
      );
      expect(tenant).toBeDefined();
      expect(tenant!.id).toBe(a.tenantId);
      expect(tenant!.status).toBe("active");

      await assertConvergedOnce(a.tenantId, inp);
      // Every response held a live invite while the admin is `invited`;
      // re-issue semantics leave exactly one pending.
      expect(a.inviteToken ?? b.inviteToken).toBeDefined();
    },
  );

  envIt(
    "re-invoking provision on an active tenant is an idempotent no-op converge",
    { timeout: TEST_TIMEOUT },
    async () => {
      const inp = input(`idem-${randomUUID().slice(0, 8)}`);
      const first = await provisioner.provision(inp);
      fixtureTenants.push({
        tenantId: first.tenantId,
        adminEmail: inp.adminEmail,
      });
      expect(first.outcome).toBe("active");

      mailer.sent = [];
      const second = await provisioner.provision(inp);
      expect(second.outcome).toBe("active");
      expect(second.tenantId).toBe(first.tenantId);
      // No step re-ran: the welcome side effect fired exactly once, ever.
      expect(mailer.sent).toHaveLength(0);
      // The still-`invited` admin gets a freshly-issued live token back.
      expect(second.inviteToken).toBeDefined();
      await assertConvergedOnce(first.tenantId, inp, { welcomeNotices: 0 });
    },
  );
});

describe("kill-and-resume at every step boundary", () => {
  for (const step of PROVISIONING_STEPS) {
    envIt(
      `kill at '${step}' → the abandoned run leaves 'running'; resume converges to active, no duplicate effects`,
      { timeout: TEST_TIMEOUT },
      async () => {
        const inp = input(
          `kr-${step.toLowerCase()}-${randomUUID().slice(0, 8)}`,
        );

        const killed = await provisioner
          .provision(inp, { killAt: step })
          .catch((e: unknown) => e);
        expect(killed).toBeInstanceOf(ProvisioningKillSignal);

        if (step === "insertTenant") {
          // Died before the create tx — nothing exists to resume from.
          expect(
            await platform.run((db) => selectTenantBySlug(db, inp.slug)),
          ).toBeUndefined();
        } else {
          const tenant = (await platform.run((db) =>
            selectTenantBySlug(db, inp.slug),
          ))!;
          expect(tenant.status).toBe("provisioning");
          const job = (
            await platform.run((db) => listProvisioningJobs(db, tenant.id))
          ).find((j) => j.step === step)!;
          expect(job.status).toBe("running");
          expect(job.attempts).toBe(1);
          // Age the abandoned claim past the stale threshold — the
          // reclaim rule's kill-simulation half.
          await platform.run((db) =>
            backdateProvisioningJob(db, tenant.id, step, 60_000),
          );
        }

        const result = await provisioner.provision(inp);
        fixtureTenants.push({
          tenantId: result.tenantId,
          adminEmail: inp.adminEmail,
        });
        expect(result.outcome).toBe("active");
        const tenant = (await platform.run((db) =>
          selectTenantBySlug(db, inp.slug),
        ))!;
        expect(tenant.status).toBe("active");

        await assertConvergedOnce(tenant.id, inp);
        if (step !== "insertTenant") {
          const job = (await jobsFor(tenant.id)).find((j) => j.step === step)!;
          expect(job.attempts).toBeGreaterThanOrEqual(2);
        }
      },
    );
  }
});

describe("terminal failure — a failed step never half-activates", () => {
  envIt(
    "welcome throwing leaves the job 'failed' + tenant 'provisioning'; the fixed retry converges",
    { timeout: TEST_TIMEOUT },
    async () => {
      const inp = input(`tf-${randomUUID().slice(0, 8)}`);
      mailer.failWith = "smtp transport down";

      const failed = await provisioner.provision(inp);
      const tenantId = failed.tenantId;
      fixtureTenants.push({ tenantId, adminEmail: inp.adminEmail });

      expect(failed.outcome).toBe("failed");
      expect(failed.failedStep).toBe("welcome");

      const tenant = (await platform.run((db) =>
        selectTenantBySlug(db, inp.slug),
      ))!;
      // Never half-active: the tenant stays `provisioning`, the failed
      // step records the error, `activate` never ran.
      expect(tenant.status).toBe("provisioning");
      const jobs = await jobsFor(tenantId);
      expect(jobs.find((j) => j.step === "welcome")!.status).toBe("failed");
      expect(jobs.find((j) => j.step === "welcome")!.error).toContain(
        "smtp transport down",
      );
      expect(jobs.find((j) => j.step === "activate")!.status).toBe("pending");

      // Operator retry after fixing the cause — the `failed` row is
      // re-claimable while under the attempts cap.
      const retried = await provisioner.provision(inp);
      expect(retried.outcome).toBe("active");
      expect(
        (await platform.run((db) => selectTenantBySlug(db, inp.slug)))!.status,
      ).toBe("active");
      await assertConvergedOnce(tenantId, inp);
    },
  );
});

describe("the setup-wizard gate (operator mode)", () => {
  envIt(
    "missing or wrong x-setup-token → PROVISIONING_SETUP_FORBIDDEN",
    { timeout: TEST_TIMEOUT },
    async () => {
      const inp = input(`gate-${randomUUID().slice(0, 8)}`);
      const noToken = await provisioner
        .provision({ ...inp, setupToken: undefined })
        .catch((e: unknown) => e);
      expect(errorCode(noToken)).toBe("PROVISIONING_SETUP_FORBIDDEN");

      const wrongToken = await provisioner
        .provision({ ...inp, setupToken: "definitely-wrong-token" })
        .catch((e: unknown) => e);
      expect(errorCode(wrongToken)).toBe("PROVISIONING_SETUP_FORBIDDEN");
      // Nothing was provisioned on a denied call.
      expect(
        await platform.run((db) => selectTenantBySlug(db, inp.slug)),
      ).toBeUndefined();
    },
  );
});

describe("fixed-tenant deployment (TENANT_FIXED_ID)", () => {
  const FIXED_ID = randomUUID();

  envIt(
    "the provisioned tenant's id equals TENANT_FIXED_ID; a different slug is closed from tenant birth; resume converges",
    { timeout: TEST_TIMEOUT },
    async () => {
      process.env.TENANT_FIXED_ID = FIXED_ID;
      fixedApp = await boot();
      const fixedProvisioner = fixedApp.get(ProvisioningService);
      try {
        const inp = input(`fixed-${randomUUID().slice(0, 8)}`);
        // Leave the tenant mid-flight ('provisioning') — the tightened
        // gate already counts it: a different slug is CLOSED even for a
        // valid operator token (the pinned deployment is full).
        await fixedProvisioner
          .provision(inp, { killAt: "seed" })
          .catch(() => {});
        const tenant = (await platform.run((db) =>
          selectTenantBySlug(db, inp.slug),
        ))!;
        expect(tenant.id).toBe(FIXED_ID);
        expect(tenant.status).toBe("provisioning");

        const closedEarly = await fixedProvisioner
          .provision(input(`other-${randomUUID().slice(0, 8)}`))
          .catch((e: unknown) => e);
        expect(errorCode(closedEarly)).toBe("PROVISIONING_SETUP_CLOSED");

        // Resume → active; the pin stays closed to other slugs.
        await platform.run((db) =>
          backdateProvisioningJob(db, tenant.id, "seed", 60_000),
        );
        const done = await fixedProvisioner.provision(inp);
        expect(done.outcome).toBe("active");
        expect(done.tenantId).toBe(FIXED_ID);

        const closed = await fixedProvisioner
          .provision(input(`third-${randomUUID().slice(0, 8)}`))
          .catch((e: unknown) => e);
        expect(errorCode(closed)).toBe("PROVISIONING_SETUP_CLOSED");

        fixtureTenants.push({
          tenantId: FIXED_ID,
          adminEmail: inp.adminEmail,
        });
      } finally {
        delete process.env.TENANT_FIXED_ID;
      }
    },
  );
});
