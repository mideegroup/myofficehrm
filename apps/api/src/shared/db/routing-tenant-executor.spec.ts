import type { BusinessTx, TenantExecutor } from "@myofficehrm/db-business";
import type { TenantId } from "@myofficehrm/types";
import { describe, expect, it, vi } from "vitest";

import { TenantContext } from "../tenancy/tenant-context.js";
import type {
  TenantDirectory,
  TenantRecord,
} from "../tenancy/tenant-directory.js";
import { BusinessPoolRegistry } from "./business-pool-registry.js";
import { RoutingTenantExecutor } from "./routing-tenant-executor.js";
import type { getRuntimePool } from "./runtime-pool.js";
import { TenantDbResolver } from "./tenant-db-resolver.js";
import type { TenantPlacement } from "./tenant-placement.js";

const tenantId = "00000000-0000-4000-8000-0000000000aa" as TenantId;
const tenantBId = "00000000-0000-4000-8000-0000000000bb" as TenantId;

function record(id: TenantId, dbClusterKey = "default"): TenantRecord {
  return {
    id,
    slug: `spec-${id.slice(-2)}`,
    name: "Spec Tenant",
    status: "active",
    isolationTier: "shared",
    dbClusterKey,
  };
}

function innerExecutorHarness() {
  const withTenant = vi.fn(
    async (_tenantId: string, fn: (tx: BusinessTx) => Promise<unknown>) =>
      fn({} as BusinessTx),
  );
  const executor = { withTenant } as unknown as TenantExecutor;
  return { executor, withTenant };
}

function registryStub(configuredKeys: string[], executor: TenantExecutor) {
  const configured = new Set(configuredKeys);
  const executorFor = vi.fn(() => executor);
  const registry = {
    hasCluster: vi.fn((key: string) => configured.has(key)),
    executorFor,
  } as unknown as BusinessPoolRegistry;
  return { registry, executorFor };
}

function resolverStub(placement: TenantPlacement) {
  return {
    resolve: vi.fn(async () => placement),
  } as unknown as TenantDbResolver;
}

describe("RoutingTenantExecutor — adr/0010 fail-closed placement routing", () => {
  it("routes a shared/default tenant through the unchanged per-cluster executor path", async () => {
    const inner = innerExecutorHarness();
    const { registry, executorFor } = registryStub(["default"], inner.executor);
    const executor = new RoutingTenantExecutor(
      resolverStub({ isolationTier: "shared", dbClusterKey: "default" }),
      registry,
    );

    await expect(
      executor.withTenant(tenantId, async () => "executed"),
    ).resolves.toBe("executed");
    expect(executorFor).toHaveBeenCalledTimes(1);
    expect(executorFor).toHaveBeenCalledWith("default");
    expect(inner.withTenant).toHaveBeenCalledWith(
      tenantId,
      expect.any(Function),
    );
  });

  it("rejects non-default placement before opening a transaction even when that key is configured", async () => {
    const inner = innerExecutorHarness();
    const { registry, executorFor } = registryStub(
      ["default", "cluster-a"],
      inner.executor,
    );
    const executor = new RoutingTenantExecutor(
      resolverStub({ isolationTier: "dedicated", dbClusterKey: "cluster-a" }),
      registry,
    );
    const work = vi.fn(async () => "must-not-run");

    await expect(executor.withTenant(tenantId, work)).rejects.toMatchObject({
      reason: "cluster-deferred",
    });
    expect(executorFor).not.toHaveBeenCalled();
    expect(inner.withTenant).not.toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
  });

  it("rejects an unknown or unconfigured key before opening a transaction", async () => {
    const inner = innerExecutorHarness();
    const { registry, executorFor } = registryStub(["default"], inner.executor);
    const executor = new RoutingTenantExecutor(
      resolverStub({ isolationTier: "dedicated", dbClusterKey: "unknown" }),
      registry,
    );
    const work = vi.fn(async () => "must-not-run");

    await expect(executor.withTenant(tenantId, work)).rejects.toMatchObject({
      reason: "cluster-unconfigured",
    });
    expect(executorFor).not.toHaveBeenCalled();
    expect(inner.withTenant).not.toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
  });

  it("routes a sparse job-style context through the TENANT_DIRECTORY fallback", async () => {
    const context = new TenantContext();
    const directory: TenantDirectory = {
      findTenantById: vi.fn(async () => record(tenantId)),
      findTenantBySlug: vi.fn(async () => undefined),
      listActiveTenants: vi.fn(async () => []),
    };
    const inner = innerExecutorHarness();
    const { registry } = registryStub(["default"], inner.executor);
    const executor = new RoutingTenantExecutor(
      new TenantDbResolver(context, directory),
      registry,
    );

    const result = await context.run({ tenantId, source: "job" }, () =>
      executor.withTenant(tenantId, async () => "job-executed"),
    );

    expect(result).toBe("job-executed");
    expect(directory.findTenantById).toHaveBeenCalledWith(tenantId);
    expect(inner.withTenant).toHaveBeenCalledTimes(1);
  });

  it("uses one cached default executor across tenants — no per-tenant pool behavior", async () => {
    const context = new TenantContext();
    const directory: TenantDirectory = {
      findTenantById: vi.fn(async (id) => record(id)),
      findTenantBySlug: vi.fn(async () => undefined),
      listActiveTenants: vi.fn(async () => []),
    };
    const pool = {} as ReturnType<typeof getRuntimePool>;
    const poolForUrl = vi.fn(() => pool);
    const inner = innerExecutorHarness();
    const createExecutor = vi.fn(() => inner.executor);
    const registry = new BusinessPoolRegistry(
      "postgresql://app_runtime:x@localhost:5432/defaultdb",
      {},
      { poolForUrl, createExecutor },
    );
    const executor = new RoutingTenantExecutor(
      new TenantDbResolver(context, directory),
      registry,
    );

    await executor.withTenant(tenantId, async () => "a");
    await executor.withTenant(tenantBId, async () => "b");

    expect(poolForUrl).toHaveBeenCalledTimes(1);
    expect(createExecutor).toHaveBeenCalledTimes(1);
    expect(inner.withTenant).toHaveBeenCalledTimes(2);
  });

  it("propagates missing placement as fail-closed infrastructure failure before executor construction", async () => {
    const directory: TenantDirectory = {
      findTenantById: vi.fn(async () => undefined),
      findTenantBySlug: vi.fn(async () => undefined),
      listActiveTenants: vi.fn(async () => []),
    };
    const inner = innerExecutorHarness();
    const { registry, executorFor } = registryStub(["default"], inner.executor);
    const executor = new RoutingTenantExecutor(
      new TenantDbResolver(new TenantContext(), directory),
      registry,
    );

    await expect(
      executor.withTenant(tenantId, async () => "must-not-run"),
    ).rejects.toMatchObject({ reason: "placement-missing" });
    expect(executorFor).not.toHaveBeenCalled();
    expect(inner.withTenant).not.toHaveBeenCalled();
  });
});
