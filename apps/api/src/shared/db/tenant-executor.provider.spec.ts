import "reflect-metadata";

import type {
  DynamicModule,
  INestApplicationContext,
  Type,
} from "@nestjs/common";
import { Global, Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import type { TenantId } from "@myofficehrm/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { validateEnv } from "../config/env.schema.js";
import { TenantContext } from "../tenancy/tenant-context.js";
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from "../tenancy/tenant-directory.js";
import { TENANT_EXECUTOR, tenantExecutorProvider } from "./tenant-executor.js";
import type { TenantExecutor } from "./tenant-executor.js";

const tenantId = "00000000-0000-4000-8000-0000000000aa" as TenantId;
const ENV_KEYS = [
  "CATALOG_DATABASE_URL",
  "BUSINESS_DATABASE_URL",
  "BUSINESS_DATABASE_URLS",
] as const;

@Module({ providers: [tenantExecutorProvider, TenantContext] })
class SharedLikeModule {}

/**
 * Module-composition proof for adr/0010: the routing seam remains inside
 * shared/, while only the TENANT_DIRECTORY port crosses from catalog/. The
 * non-default fixture is deliberate — routing rejects it before any pool or
 * business transaction opens, so these are unit proofs with no database.
 */
describe("tenantExecutorProvider composition", () => {
  const saved = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const key of ENV_KEYS) saved.set(key, process.env[key]);
    process.env.CATALOG_DATABASE_URL =
      "postgresql://app_runtime:x@localhost:5432/spec";
    process.env.BUSINESS_DATABASE_URL =
      "postgresql://app_runtime:x@localhost:5432/spec";
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    saved.clear();
  });

  async function boot(
    directory?: TenantDirectory,
  ): Promise<INestApplicationContext> {
    const modules: Array<
      Type<unknown> | DynamicModule | Promise<DynamicModule>
    > = [
      ConfigModule.forRoot({
        isGlobal: true,
        cache: true,
        validate: validateEnv,
      }),
      SharedLikeModule,
    ];
    if (directory !== undefined) {
      @Global()
      @Module({
        providers: [{ provide: TENANT_DIRECTORY, useValue: directory }],
        exports: [TENANT_DIRECTORY],
      })
      class SpecDirectoryPortsModule {}
      modules.push(SpecDirectoryPortsModule);
    }

    @Module({ imports: modules, providers: [] })
    class TestPlacementModule {}
    const app = await NestFactory.createApplicationContext(
      TestPlacementModule,
      {
        logger: false,
      },
    );
    await app.init();
    return app;
  }

  it("keeps a shared-only composition bootable while sparse placement fails closed", async () => {
    delete process.env.BUSINESS_DATABASE_URLS;
    const app = await boot();
    try {
      const executor = app.get<TenantExecutor>(TENANT_EXECUTOR);
      const context = app.get(TenantContext);
      await expect(
        context.run({ tenantId, source: "job" }, () =>
          executor.withTenant(tenantId, async () => "must-not-run"),
        ),
      ).rejects.toMatchObject({ reason: "placement-unreadable" });
    } finally {
      await app.close();
    }
  });

  it("receives the global TENANT_DIRECTORY port across the shared/catalog boundary", async () => {
    process.env.BUSINESS_DATABASE_URLS = JSON.stringify({
      "cluster-a": "postgresql://app_runtime:x@localhost:5432/spec-dedicated",
    });
    const directory: TenantDirectory = {
      findTenantById: async () => ({
        id: tenantId,
        slug: "spec-tenant",
        name: "Spec Tenant",
        status: "active",
        isolationTier: "dedicated",
        dbClusterKey: "cluster-a",
      }),
      findTenantBySlug: async () => undefined,
      listActiveTenants: async () => [],
    };
    const app = await boot(directory);
    try {
      const executor = app.get<TenantExecutor>(TENANT_EXECUTOR);
      const context = app.get(TenantContext);
      // cluster-a IS configured, so reaching this refusal proves the sparse
      // context resolved the directory row across the global-port boundary;
      // an absent binding would fail earlier as placement-unreadable.
      await expect(
        context.run({ tenantId, source: "job" }, () =>
          executor.withTenant(tenantId, async () => "must-not-run"),
        ),
      ).rejects.toMatchObject({ reason: "cluster-deferred" });
    } finally {
      await app.close();
    }
  });
});
