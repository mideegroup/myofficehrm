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
  listTenants,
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
import type { TenantId } from "@myofficehrm/types";

import { EntitlementRepository } from "../../shared/entitlement/entitlement.repository.js";
import { PlatformAuditWriter } from "../audit/platform-audit-writer.js";
import { EntitlementService } from "../entitlement/entitlement.service.js";
import {
  PLATFORM_EXECUTOR,
  platformExecutorProvider,
} from "../platform-executor.js";
import {
  ProvisioningService,
  type ProvisionInput,
  type ProvisionResult,
} from "./provisioning.service.js";
import {
  WELCOME_MAILER,
  type WelcomeMailer,
  type WelcomeNotice,
} from "./welcome.js";

/**
 * FIRST-RUN-MODE gate coverage (P1-T5 — the self-host wizard window):
 * `PROVISIONING_SETUP_TOKEN` unset means the endpoint is open only while
 * no tenant exists — and the tightened gate counts ANY non-deleted
 * tenant (`provisioning` included), so the window shuts at tenant BIRTH,
 * not activation.
 *
 * This lives in its OWN spec file for two reasons:
 *  - `ConfigModule.forRoot` validates `process.env` once when
 *    `SharedModule` is first imported and freezes the result — a second
 *    app booted token-free inside the operator-mode suite would still
 *    see the captured token. Vitest isolates module registries per
 *    file, so this file's boot is genuinely token-free.
 *  - The gate counts EVERY non-deleted tenant — the test needs a
 *    virgin catalog, so spec files run serially (vitest.config
 *    `fileParallelism: false`) and the sweep below clears anything a
 *    crashed sibling left behind.
 *
 * DB-gated like the sibling suite.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL && !!process.env.CATALOG_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 120_000;

class RecordingWelcomeMailer implements WelcomeMailer {
  sent: WelcomeNotice[] = [];
  sendWelcome(notice: WelcomeNotice): Promise<void> {
    this.sent.push(notice);
    return Promise.resolve();
  }
}

let ambientFixedId: string | undefined;
let app: INestApplicationContext;
let platform: PlatformExecutor;
let provisioner: ProvisioningService;
let context: TenantContext;
let repo: AuthRepository;
let entitlementRepo: EntitlementRepository;

const fixtureTenants: { tenantId: string; adminEmail: string }[] = [];

function input(slug: string): ProvisionInput {
  // Deliberately NO setupToken — first-run mode has nothing to present.
  return {
    slug,
    name: `Org ${slug}`,
    adminEmail: `admin-${slug}@spec.invalid`,
    adminDisplayName: "Spec Admin",
  };
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

async function cleanupTenant(
  tenantId: string,
  adminEmail: string,
): Promise<void> {
  await context.run(
    { tenantId: tenantId as TenantId, source: "job" },
    async () => {
      const admin = await repo.findUserByNormalizedEmail(
        normalizeEmail(adminEmail),
      );
      if (admin !== undefined) await repo.deleteUser(admin.id);
      const role = await repo.findRoleByKey("tenant-admin");
      if (role !== undefined) await repo.deleteRole(role.id);
      for (const key of [
        "user:invite",
        "team:read",
        "employee:read",
        "compensation:read",
        "field:salary:read",
        "settings:write",
      ]) {
        const perm = await repo.findPermissionByKey(key);
        if (perm !== undefined) await repo.deletePermission(perm.id);
      }
      await repo.deletePasswordPolicy();
      await repo.deleteAllEvents();
      await entitlementRepo.deleteAllFor(tenantId);
    },
  );
  await platform.run((db) => deleteProvisioningFixtureRows(db, [tenantId]));
}

beforeAll(async () => {
  if (!DB) return;
  // Genuine first-run env: no operator token, before the first
  // SharedModule import freezes the validated config.
  delete process.env.PROVISIONING_SETUP_TOKEN;
  ambientFixedId = process.env.TENANT_FIXED_ID;
  delete process.env.TENANT_FIXED_ID;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);

  const { SharedModule } = await import("../../shared/shared.module.js");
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
    imports: [SharedModule, SpecCryptoModule],
    providers: [
      platformExecutorProvider,
      PlatformAuditWriter,
      ProvisioningService,
      EntitlementService,
      { provide: WELCOME_MAILER, useClass: RecordingWelcomeMailer },
    ],
  })
  class TestFirstRunModule {}
  app = await NestFactory.createApplicationContext(TestFirstRunModule, {
    logger: false,
  });
  await app.init();
  platform = app.get<PlatformExecutor>(PLATFORM_EXECUTOR);
  provisioner = app.get(ProvisioningService);
  context = app.get(TenantContext);
  repo = app.get(AuthRepository);
  entitlementRepo = app.get(EntitlementRepository);

  // Virgin catalog required — the gate counts EVERY non-deleted tenant.
  // Files run serially, so sweeping all leftovers here is safe; business
  // rows under a deleted tenant id become unreachable orphans (harmless
  // on a dedicated test DB — the point is an empty catalog.tenants).
  const stale = await platform.run((db) => listTenants(db));
  const staleIds = stale.map((t) => t.id);
  if (staleIds.length > 0) {
    await platform.run((db) => deleteProvisioningFixtureRows(db, staleIds));
  }
});

// Per-test teardown, not just afterAll: the window shuts at the FIRST
// tenant's birth, so every test needs a virgin catalog of its own.
afterEach(async () => {
  while (fixtureTenants.length > 0) {
    const { tenantId, adminEmail } = fixtureTenants.pop()!;
    await cleanupTenant(tenantId, adminEmail);
  }
  // Belt: rows a bug-under-test leaves behind (e.g. a race that births
  // two tenants) must not leak into the next test's virgin catalog.
  const leftover = await platform.run((db) => listTenants(db));
  const ids = leftover.map((t) => t.id);
  if (ids.length > 0) {
    await platform.run((db) => deleteProvisioningFixtureRows(db, ids));
  }
});

afterAll(async () => {
  if (ambientFixedId !== undefined)
    process.env.TENANT_FIXED_ID = ambientFixedId;
  else delete process.env.TENANT_FIXED_ID;
  if (!DB) return;
  try {
    const stale = await platform.run((db) => listTenants(db));
    const ids = stale.map((t) => t.id);
    if (ids.length > 0) {
      await platform.run((db) => deleteProvisioningFixtureRows(db, ids));
    }
  } finally {
    await app.close();
  }
});

describe("first-run mode — the unauthenticated wizard window", () => {
  envIt(
    "two concurrent DIFFERENT-slug provisions race — exactly one tenant is born; the loser gets SETUP_CLOSED",
    { timeout: TEST_TIMEOUT },
    async () => {
      // The TOCTOU guard: the gate's count-check is a pre-check — the
      // pg_advisory_xact_lock wrapping count+insert is the correctness
      // layer. `Promise.all` genuinely races both calls (fileParallelism
      // serializes FILES, not async work within a test).
      const a = input(`fr-a-${randomUUID().slice(0, 8)}`);
      const b = input(`fr-b-${randomUUID().slice(0, 8)}`);
      const [ra, rb] = await Promise.all([
        provisioner.provision(a).then(
          (r) => ({ ok: r }) as const,
          (e) => ({ err: e }) as const,
        ),
        provisioner.provision(b).then(
          (r) => ({ ok: r }) as const,
          (e) => ({ err: e }) as const,
        ),
      ]);
      const results = [ra, rb] as const;
      const winners = results.filter((r) => "ok" in r);
      const losers = results.filter((r) => "err" in r);

      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);
      expect(errorCode((losers[0] as { err: unknown }).err)).toBe(
        "PROVISIONING_SETUP_CLOSED",
      );

      const winner = (winners[0] as { ok: ProvisionResult }).ok;
      expect(winner.outcome).toBe("active");
      fixtureTenants.push({
        tenantId: winner.tenantId,
        adminEmail: `admin-${winner.slug}@spec.invalid`,
      });
      const loserSlug = "ok" in ra ? b.slug : a.slug;
      expect(
        await platform.run((db) => selectTenantBySlug(db, loserSlug)),
      ).toBeUndefined();
    },
  );

  envIt(
    "a different slug while a tenant is mid-`provisioning` → SETUP_CLOSED; same-slug converges",
    { timeout: TEST_TIMEOUT },
    async () => {
      const inp = input(`fr-${randomUUID().slice(0, 8)}`);
      // Kill mid-flight: the `provisioning` row is born but the tenant
      // never activated — the window must ALREADY be shut to strangers.
      await provisioner.provision(inp, { killAt: "seed" }).catch(() => {});
      const tenant = (await platform.run((db) =>
        selectTenantBySlug(db, inp.slug),
      ))!;
      expect(tenant.status).toBe("provisioning");
      fixtureTenants.push({
        tenantId: tenant.id,
        adminEmail: inp.adminEmail,
      });

      const denied = await provisioner
        .provision(input(`fr-other-${randomUUID().slice(0, 8)}`))
        .catch((e: unknown) => e);
      expect(errorCode(denied)).toBe("PROVISIONING_SETUP_CLOSED");

      // Same slug = convergence, not a new tenant — resume stays legal
      // inside the shut window (kill-resume depends on it).
      await platform.run((db) =>
        backdateProvisioningJob(db, tenant.id, "seed", 60_000),
      );
      const resumed = await provisioner.provision(inp);
      expect(resumed.outcome).toBe("active");
      expect(resumed.tenantId).toBe(tenant.id);

      // And now the window is shut for good: yet another slug is closed.
      const after = await provisioner
        .provision(input(`fr-late-${randomUUID().slice(0, 8)}`))
        .catch((e: unknown) => e);
      expect(errorCode(after)).toBe("PROVISIONING_SETUP_CLOSED");
    },
  );
});
