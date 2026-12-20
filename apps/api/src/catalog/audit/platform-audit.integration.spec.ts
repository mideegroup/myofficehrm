import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  acquirePlatformAuditLock,
  attemptPlatformAuditRowDelete,
  attemptPlatformAuditRowUpdate,
  deleteProvisioningFixtureRows,
  deleteTenantsBySlug,
  insertPlatformAuditLog,
  insertTenant,
  listPlatformAuditLogs,
  selectPlatformAuditHead,
} from "@myofficehrm/db-catalog";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { seedSystemPrincipalFixture } from "../../shared/testing/principal-fixtures.js";
import { EntitlementService } from "../entitlement/entitlement.service.js";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";
import type { PlatformExecutor } from "@myofficehrm/db-catalog";
import type { TenantId } from "@myofficehrm/types";
import { PlatformAuditWriter } from "./platform-audit-writer.js";

/**
 * The platform-chain suite (P1-T7, spec 03 §8 PlatformAuditLog): the
 * GLOBAL chain — one advisory-lock key, one prev_hash linkage across
 * every platform action. Proves a real platform write lands a chained
 * row (entitlement change — spec 14 §6's "no silent operator access"),
 * the grant posture holds for app_runtime, and the verifier flags a
 * forged row at exactly its position.
 *
 * DB-gated like the provisioning suite: needs BUSINESS_DATABASE_URL +
 * CATALOG_DATABASE_URL (CI `integration` provides both). Rows persist
 * past teardown BY DESIGN — the append-only posture means spec rows
 * remain valid chain members (fictional data only). The destructive
 * tamper case never commits: it poisons the chain inside one
 * transaction, verifies exactly that uncommitted row-set, then rolls
 * back, so the suite is rerun-idempotent on the SAME database while
 * the production chain stays genuinely global.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;
const SLUG_PREFIX = `audit-spec-${randomUUID().slice(0, 8)}-`;

let ambientFixedId: string | undefined;
let app: INestApplicationContext;
let platform: PlatformExecutor;
let platformAudit: PlatformAuditWriter;
let entitlement: EntitlementService;
let context: TenantContext;
let authRepo: AuthRepository;
const fixtureTenantIds: string[] = [];
const fixtureSlugs: string[] = [];

async function boot(): Promise<INestApplicationContext> {
  const [{ CatalogModule }, { SharedModule }] = await Promise.all([
    import("../catalog.module.js"),
    import("../../shared/shared.module.js"),
  ]);
  @Module({ imports: [SharedModule, CatalogModule] })
  class TestPlatformAuditModule {}
  const ctx = await NestFactory.createApplicationContext(
    TestPlatformAuditModule,
    { logger: false },
  );
  await ctx.init();
  return ctx;
}

function pgCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null; depth += 1) {
    if (typeof current !== "object") return undefined;
    const code = (current as { code?: string }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

beforeAll(async () => {
  if (!DB) return;
  ambientFixedId = process.env.TENANT_FIXED_ID;
  delete process.env.TENANT_FIXED_ID;
  app = await boot();
  platform = app.get(PLATFORM_EXECUTOR);
  platformAudit = app.get(PlatformAuditWriter);
  entitlement = app.get(EntitlementService);
  context = app.get(TenantContext);
  authRepo = app.get(AuthRepository);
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

afterAll(async () => {
  if (ambientFixedId !== undefined)
    process.env.TENANT_FIXED_ID = ambientFixedId;
  else delete process.env.TENANT_FIXED_ID;
  if (app !== undefined) {
    // Fixture tenants + their catalog rows; audit rows persist (append-only).
    await platform.run((db) =>
      deleteProvisioningFixtureRows(db, fixtureTenantIds),
    );
    await platform.run((db) => deleteTenantsBySlug(db, fixtureSlugs));
    await app.close();
  }
});

describe("platform audit chain (P1-T7)", () => {
  envIt(
    "concurrent appends serialize into one contiguous global chain",
    async () => {
      const before = (await platformAudit.verify()).rows;
      const N = 6;
      await Promise.all(
        Array.from({ length: N }, (_, i) =>
          platformAudit.record({
            action: "spec.concurrent",
            actorType: "system_job",
            entityType: "spec",
            newValues: { attempt: i },
          }),
        ),
      );
      const after = await platformAudit.verify();
      expect(after.ok).toBe(true);
      // `>= before + N`, not `===`: the chain is a SHARED global ledger —
      // a parallel spec file legitimately appends its own rows into the
      // same window (P2-T14's erase spec writes tenant.dek.*/tenant.erase.*
      // rows through the real PlatformAuditWriter). Chain validity
      // (`after.ok` — contiguous prev_hash linkage) is the serialization
      // proof; the count only bounds that all N of THIS spec's appends
      // landed, which foreign appends can only increase.
      expect(after.rows).toBeGreaterThanOrEqual(before + N);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "a real platform write lands a chained row — updateCatalogEntitlement (spec 14 §6)",
    async () => {
      // The operator-visible action: a SaaS entitlement change must
      // produce an auditable row in the same commit — "no silent
      // operator access" is about exactly these writes.
      const slug = `${SLUG_PREFIX}entitlement`;
      const tenantId = await platform.transaction(async (tx) =>
        insertTenant(tx, {
          slug,
          name: "Audit Spec Tenant",
          status: "active",
        }),
      );
      fixtureTenantIds.push(tenantId);
      fixtureSlugs.push(slug);
      await run(tenantId, () => seedSystemPrincipalFixture(authRepo));
      await platform.transaction(async (tx) => {
        await entitlement.updateCatalogEntitlement(
          tenantId,
          { planCode: "spec-plan", features: { "spec.feature": true } },
          tx,
        );
      });

      const rows = await platform.run((db) => listPlatformAuditLogs(db));
      const row = rows.find(
        (r) => r.action === "entitlement.updated" && r.entityId === tenantId,
      );
      expect(row).toBeDefined();
      expect(row!.seq).not.toBeNull();
      expect(row!.entityType).toBe("tenant");
      const next = row!.newValues as Record<string, unknown>;
      expect(next.planCode).toBe("spec-plan");
      const result = await platformAudit.verify();
      expect(result.ok).toBe(true);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "grant posture: app_runtime cannot UPDATE or DELETE platform chain rows (42501)",
    async () => {
      const rows = await platform.run((db) => listPlatformAuditLogs(db));
      const row = rows.at(-1);
      expect(row).toBeDefined();
      const updateError = await platform
        .run((db) =>
          attemptPlatformAuditRowUpdate(db, row!.id, { tampered: true }),
        )
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(pgCode(updateError)).toBe("42501");
      const deleteError = await platform
        .run((db) => attemptPlatformAuditRowDelete(db, row!.id))
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(pgCode(deleteError)).toBe("42501");
    },
    TEST_TIMEOUT,
  );

  envIt(
    "tamper detection: a forged row is flagged at exactly its chain position",
    async () => {
      const before = await platformAudit.verify();
      expect(before.ok).toBe(true);
      // Lock + head + insert in ONE tx — the writer's own discipline, so
      // the forged row lands at a deterministic chain position. The tx
      // then rolls back deliberately: tamper evidence is proven against
      // the same uncommitted row-set the production verifier would read,
      // without leaving the append-only shared chain poisoned for the
      // next run. A thrown assertion is NOT the sentinel and still fails
      // the test; only the sentinel means the expected rollback happened.
      const rollback = new Error("platform-audit-spec-rollback");
      let forgedId: string | undefined;
      await expect(
        platform.transaction(async (tx) => {
          await acquirePlatformAuditLock(tx);
          const head = await selectPlatformAuditHead(tx);
          const forged = await insertPlatformAuditLog(tx, {
            id: randomUUID(),
            seq: (head?.seq ?? 0) + 1,
            actorId: null,
            actorType: "system_job",
            action: "spec.forged",
            entityType: null,
            entityId: null,
            timestamp: new Date(),
            changedFields: null,
            previousValues: null,
            newValues: { forged: true },
            requestId: null,
            ip: null,
            userAgent: null,
            prevHash: head?.hash ?? null,
            hash: "f".repeat(64),
          });
          forgedId = forged.id;
          const result = await platformAudit.verify(tx);
          expect(result.ok).toBe(false);
          expect(result.divergence?.reason).toMatch(/hash/);
          expect(result.divergence?.id).toBe(forged.id);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      expect(forgedId).toEqual(expect.any(String));
      const after = await platformAudit.verify();
      expect(after.ok).toBe(true);
    },
    TEST_TIMEOUT,
  );
});
