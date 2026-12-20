import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PlatformExecutor } from "@myofficehrm/db-catalog";
import type { TenantId } from "@myofficehrm/types";
import {
  deleteProvisioningFixtureRows,
  insertEntitlement,
  insertTenant,
  updateEntitlement,
} from "@myofficehrm/db-catalog";

import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../../shared/crypto/tenant-key-store.js";
import { EntitlementCheckService } from "../../shared/entitlement/entitlement-check.service.js";
import { EntitlementRepository } from "../../shared/entitlement/entitlement.repository.js";
import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import { seedSystemPrincipalFixture } from "../../shared/testing/principal-fixtures.js";
import { baselineSnapshot } from "../../shared/entitlement/snapshot.js";
import { PlatformAuditWriter } from "../audit/platform-audit-writer.js";
import {
  PLATFORM_EXECUTOR,
  platformExecutorProvider,
} from "../platform-executor.js";
import { TenantDirectoryPortsModule } from "../tenant-directory-ports.module.js";
import { EntitlementService } from "./entitlement.service.js";

/**
 * SaaS-topology coverage (P1-T6, adr/0005) — TENANT_FIXED_ID unset:
 * catalog `Entitlement` is the source, the snapshot is the cache, the
 * refresh seam is the invalidation. DB-gated like the provisioner
 * suite; the self-hosted/license half lives in
 * entitlement.self-hosted.spec.ts (its own frozen env).
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;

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
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

let app: INestApplicationContext;
let context: TenantContext;
let authRepo: AuthRepository;
let platform: PlatformExecutor;
let entitlement: EntitlementService;
let check: EntitlementCheckService;
let settings: EntitlementRepository;
let ambientFixedId: string | undefined;

const tenantIds: string[] = [];

beforeAll(async () => {
  if (!DB) return;
  // Enforce the doc contract above — TENANT_FIXED_ID unset: a
  // self-host .env that pins the fixed-tenant deployment would
  // otherwise leak the fixed path into every SaaS assertion. Save +
  // restore so the shared worker's ambient env is unchanged for
  // sibling spec files.
  ambientFixedId = process.env.TENANT_FIXED_ID;
  delete process.env.TENANT_FIXED_ID;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);

  const { SharedModule } = await import("../../shared/shared.module.js");
  @Module({
    // Real catalog rows back these fixtures; the production global port is
    // the placement fallback for the explicit tenant-id refresh/check path.
    imports: [SharedModule, SpecCryptoModule, TenantDirectoryPortsModule],
    providers: [
      platformExecutorProvider,
      PlatformAuditWriter,
      EntitlementService,
    ],
  })
  class TestEntitlementModule {}
  app = await NestFactory.createApplicationContext(TestEntitlementModule, {
    logger: false,
  });
  await app.init();
  context = app.get(TenantContext);
  authRepo = app.get(AuthRepository);
  platform = app.get<PlatformExecutor>(PLATFORM_EXECUTOR);
  entitlement = app.get(EntitlementService);
  check = app.get(EntitlementCheckService);
  settings = app.get(EntitlementRepository);
});

afterAll(async () => {
  if (!DB) return;
  try {
    // Teardown is not a placement-routing assertion: carry the same
    // fully-resolved shared/default context the fixture uses. This also
    // covers the zero-catalog-read proof's deliberately catalog-less
    // business-only tenant without weakening the runtime fallback rule.
    for (const id of tenantIds) {
      await run(id, () => settings.deleteAllFor(id));
    }
    await deleteTenantFixtureRows(tenantIds);
    await platform.run((db) => deleteProvisioningFixtureRows(db, tenantIds));
  } finally {
    await app.close();
    if (ambientFixedId !== undefined) {
      process.env.TENANT_FIXED_ID = ambientFixedId;
    }
  }
});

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

async function fixtureTenant(features: Record<string, boolean> = {}) {
  const tenantId = await platform.run((db) =>
    insertTenant(db, {
      slug: `ent-${randomUUID().slice(0, 8)}`,
      name: "Spec Org",
      planCode: "pro",
    }),
  );
  tenantIds.push(tenantId);
  await run(tenantId, () => seedSystemPrincipalFixture(authRepo));
  await platform.run((db) =>
    insertEntitlement(db, { tenantId, planCode: "pro" }),
  );
  if (Object.keys(features).length > 0) {
    await platform.run((db) => updateEntitlement(db, tenantId, { features }));
  }
  return tenantId;
}

describe("SaaS resolve — catalog row → TenantSetting snapshot", () => {
  envIt(
    "refreshSnapshot writes the snapshot the check path answers",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await fixtureTenant({ "module:payroll-lk": true });
      const snapshot = await entitlement.refreshSnapshot(tenantId);

      expect(snapshot.source).toBe("catalog");
      expect(snapshot.planCode).toBe("pro");
      expect(snapshot.features["module:payroll-lk"]).toBe(true);
      expect(await check.hasFeatureFor(tenantId, "module:payroll-lk")).toBe(
        true,
      );
      expect(await check.hasFeatureFor(tenantId, "module:expenses")).toBe(
        false,
      );
    },
  );

  envIt(
    "a catalog Entitlement change propagates through updateCatalogEntitlement — mutation + refresh are one wired call",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await fixtureTenant();
      await entitlement.refreshSnapshot(tenantId);
      expect(await check.hasFeatureFor(tenantId, "cap:push-relay")).toBe(false);

      // The wired mutation surface — ops/billing paths call this, never
      // the raw updateEntitlement query + a separately-remembered refresh.
      const refreshed = await entitlement.updateCatalogEntitlement(tenantId, {
        features: { "cap:push-relay": true },
        validUntil: new Date("2027-06-30T00:00:00Z"),
      });

      expect(refreshed.features["cap:push-relay"]).toBe(true);
      expect(refreshed.validUntil).toBe("2027-06-30T00:00:00.000Z");
      expect(refreshed.graceDeadline).toBe("2027-07-30T00:00:00.000Z");
      expect(await check.hasFeatureFor(tenantId, "cap:push-relay")).toBe(true);
    },
  );

  envIt(
    "a raw catalog change followed by refreshSnapshot propagates — the explicit seam works below the wired surface",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await fixtureTenant();
      await entitlement.refreshSnapshot(tenantId);

      // Simulates a mutation written outside the service (ops SQL, a
      // future importer): the refresh seam still resolves the change.
      await platform.run((db) =>
        updateEntitlement(db, tenantId, {
          features: { "cap:mobile-app": true },
        }),
      );
      const refreshed = await entitlement.refreshSnapshot(tenantId);

      expect(refreshed.features["cap:mobile-app"]).toBe(true);
      expect(await check.hasFeatureFor(tenantId, "cap:mobile-app")).toBe(true);
    },
  );

  envIt(
    "a tenant with no Entitlement row resolves the free baseline",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await platform.run((db) =>
        insertTenant(db, {
          slug: `ent-${randomUUID().slice(0, 8)}`,
          name: "Spec Org",
        }),
      );
      tenantIds.push(tenantId);
      await run(tenantId, () => seedSystemPrincipalFixture(authRepo));
      const snapshot = await entitlement.refreshSnapshot(tenantId);
      expect(snapshot.planCode).toBe("free");
      expect(snapshot.features).toEqual({});
      expect(await check.statusFor(tenantId)).toBe("active");
    },
  );
});

describe("zero-catalog-read proof — the check path (spec 14 §4)", () => {
  envIt(
    "EntitlementCheckService answers from a module graph with NO platform executor at all",
    { timeout: TEST_TIMEOUT },
    async () => {
      // Boot a context whose ONLY providers are SharedModule's — no
      // platformExecutorProvider exists here, so any code path reaching
      // for catalog would fail DI resolution outright.
      const { SharedModule } = await import("../../shared/shared.module.js");
      @Module({ imports: [SharedModule, SpecCryptoModule] })
      class BusinessOnlyModule {}
      const isolated = await NestFactory.createApplicationContext(
        BusinessOnlyModule,
        { logger: false },
      );
      await isolated.init();
      expect(() => isolated.get(PLATFORM_EXECUTOR)).toThrow();

      const isolatedCheck = isolated.get(EntitlementCheckService);
      const isolatedRepo = isolated.get(EntitlementRepository);
      const isolatedContext = isolated.get(TenantContext);
      const tenantId = randomUUID(); // needs no catalog row — pure business path
      tenantIds.push(tenantId);
      await run(tenantId, () => seedSystemPrincipalFixture(authRepo));
      const snap = baselineSnapshot("catalog", "pro", new Date());
      snap.features = { "module:payroll-lk": true };
      // The isolated module has neither a platform executor nor even a
      // directory double. A fully-resolved placement context is therefore
      // the honest business-only fixture; the proof remains that no
      // platform-executor token exists in this graph at all.
      await isolatedContext.run(
        {
          tenantId: tenantId as TenantId,
          isolationTier: "shared",
          dbClusterKey: "default",
          source: "job",
        },
        async () => {
          await isolatedRepo.writeSnapshotFor(tenantId, snap);
          expect(
            await isolatedCheck.hasFeatureFor(tenantId, "module:payroll-lk"),
          ).toBe(true);
          expect(await isolatedCheck.hasFeatureFor(tenantId, "module:x")).toBe(
            false,
          );
          await isolatedRepo.deleteAllFor(tenantId);
        },
      );
      // No isolated.close(): the runtime pool registry is a
      // process-global singleton keyed by URL, so closing this second
      // context runs SharedModule's pool-lifecycle hook and ends the
      // pool the parent context still needs for afterAll teardown
      // ("Cannot use a pool after calling end"). The context holds no
      // other real resource — it dies with the vitest worker.
    },
  );
});
