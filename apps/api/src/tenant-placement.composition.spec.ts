import "reflect-metadata";

import { Module } from "@nestjs/common";
import type { INestApplicationContext } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { TenantId } from "@myofficehrm/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { TENANT_EXECUTOR } from "./shared/db/tenant-executor.js";
import type { TenantExecutor } from "./shared/db/tenant-executor.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";

const tenantId = "00000000-0000-4000-8000-0000000000aa" as TenantId;
const ENV_KEYS = [
  "CATALOG_DATABASE_URL",
  "BUSINESS_DATABASE_URL",
  "BUSINESS_DATABASE_URLS",
  "JOBS_RUNNER_ENABLED",
] as const;

interface DirectoryInstance {
  findTenantById(id: TenantId): Promise<unknown>;
}

/**
 * Production-composition proof for adr/0010 — no database required. The
 * catalog-side TenantDirectoryPortsModule is the REAL global port module
 * and SharedModule constructs the REAL routing executor. The directory
 * row is then steered to a configured non-default key, which routing must
 * refuse before any pool/transaction opens; if the port did not reach the
 * executor inside SharedModule this would fail earlier as unreadable
 * placement instead.
 */
describe("tenant placement production module composition", () => {
  const saved = new Map<string, string | undefined>();
  let app: INestApplicationContext | undefined;

  beforeEach(() => {
    for (const key of ENV_KEYS) saved.set(key, process.env[key]);
    process.env.CATALOG_DATABASE_URL =
      "postgresql://app_runtime:x@localhost:5432/spec";
    process.env.BUSINESS_DATABASE_URL =
      "postgresql://app_runtime:x@localhost:5432/spec";
    process.env.BUSINESS_DATABASE_URLS = JSON.stringify({
      "cluster-a": "postgresql://app_runtime:x@localhost:5432/spec-dedicated",
    });
    process.env.JOBS_RUNNER_ENABLED = "false";
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    for (const key of ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    saved.clear();
  });

  it("injects the catalog global TENANT_DIRECTORY port into SharedModule's routing executor", async () => {
    // Dynamic imports are load-bearing: ConfigModule.forRoot evaluates the
    // env at module-evaluation time, after beforeEach has staged it.
    const { SharedModule } = await import("./shared/shared.module.js");
    const { CryptoModule } = await import("./catalog/crypto/crypto.module.js");
    const { TenantDirectoryPortsModule } =
      await import("./catalog/tenant-directory-ports.module.js");

    @Module({
      imports: [SharedModule, CryptoModule, TenantDirectoryPortsModule],
    })
    class TestPlacementCompositionModule {}

    app = await NestFactory.createApplicationContext(
      TestPlacementCompositionModule,
      { logger: false },
    );
    await app.init();

    const directory = app.get<DirectoryInstance>("TENANT_DIRECTORY");
    directory.findTenantById = async () => ({
      id: tenantId,
      slug: "spec-tenant",
      name: "Spec Tenant",
      status: "active",
      isolationTier: "dedicated",
      dbClusterKey: "cluster-a",
    });
    const executor = app.get<TenantExecutor>(TENANT_EXECUTOR);
    const context = app.get(TenantContext);

    await expect(
      context.run({ tenantId, source: "job" }, () =>
        executor.withTenant(tenantId, async () => "must-not-run"),
      ),
    ).rejects.toMatchObject({ reason: "cluster-deferred" });
  });
});
