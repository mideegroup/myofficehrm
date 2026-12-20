import type { TenantExecutor } from "@myofficehrm/db-business";
import { describe, expect, it, vi } from "vitest";

import { BusinessPoolRegistry } from "./business-pool-registry.js";
import type { getRuntimePool } from "./runtime-pool.js";

const defaultUrl = "postgresql://app_runtime:x@localhost:5432/defaultdb";
const clusterUrl = "postgresql://app_runtime:x@localhost:5432/clusterdb";

function harness() {
  const pool = {} as ReturnType<typeof getRuntimePool>;
  const poolForUrl = vi.fn(() => pool);
  const executors: TenantExecutor[] = [];
  const createExecutor = vi.fn(() => {
    const executor = { withTenant: vi.fn() } as TenantExecutor;
    executors.push(executor);
    return executor;
  });
  return { pool, poolForUrl, createExecutor, executors };
}

describe("BusinessPoolRegistry — one executor per configured logical cluster", () => {
  it("creates the default executor lazily once and caches it by cluster key", () => {
    const { poolForUrl, createExecutor, executors } = harness();
    const registry = new BusinessPoolRegistry(
      defaultUrl,
      {},
      { poolForUrl, createExecutor },
    );

    expect(poolForUrl).not.toHaveBeenCalled();
    const first = registry.executorFor("default");
    const second = registry.executorFor("default");

    expect(second).toBe(first);
    expect(executors).toHaveLength(1);
    expect(poolForUrl).toHaveBeenCalledTimes(1);
    expect(poolForUrl).toHaveBeenCalledWith(defaultUrl);
    expect(createExecutor).toHaveBeenCalledTimes(1);
  });

  it("caches additional configured clusters independently — one per key, never per tenant", () => {
    const { poolForUrl, createExecutor } = harness();
    const registry = new BusinessPoolRegistry(
      defaultUrl,
      { "cluster-a": clusterUrl },
      { poolForUrl, createExecutor },
    );

    expect(registry.hasCluster("cluster-a")).toBe(true);
    const first = registry.executorFor("cluster-a");
    expect(registry.executorFor("cluster-a")).toBe(first);
    expect(registry.executorFor("default")).not.toBe(first);
    expect(poolForUrl).toHaveBeenCalledTimes(2);
    expect(createExecutor).toHaveBeenCalledTimes(2);
  });

  it("fails closed for an unconfigured logical key without naming a URL", () => {
    const registry = new BusinessPoolRegistry(defaultUrl);
    expect(() => registry.executorFor("missing-cluster")).toThrowError(
      /missing-cluster/,
    );
    expect(() => registry.executorFor("missing-cluster")).toThrowError(
      /not configured/,
    );
  });

  it("rejects default redefinition and invalid URLs without echoing connection strings", () => {
    expect(
      () => new BusinessPoolRegistry(defaultUrl, { default: clusterUrl }),
    ).toThrow(/reserved cluster key 'default'/);

    let message = "";
    try {
      new BusinessPoolRegistry(defaultUrl, { "cluster-a": "not a url" });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("cluster-a");
    expect(message).not.toContain(clusterUrl);
    expect(message).not.toContain("app_runtime:x");
  });
});
