import {
  createTenantExecutor,
  type TenantExecutor,
} from "@myofficehrm/db-business";

import { getRuntimePool } from "./runtime-pool.js";
import {
  DEFAULT_BUSINESS_CLUSTER_KEY,
  TenantPlacementError,
} from "./tenant-placement.js";

type RuntimePool = ReturnType<typeof getRuntimePool>;

type PoolForUrl = (url: string) => RuntimePool;
type ClusterExecutorFactory = (pool: RuntimePool) => TenantExecutor;

export interface BusinessPoolRegistryDependencies {
  poolForUrl?: PoolForUrl;
  createExecutor?: ClusterExecutorFactory;
}

/**
 * Internal cluster executor registry (adr/0010). It resolves logical
 * cluster keys to the deployment's env-only URLs and creates at most one
 * tenant executor per configured cluster — never one per tenant. Raw
 * pools and URLs stay inside `shared/db`; callers receive only the
 * routing executor behind the unchanged `TenantExecutor` contract.
 */
export class BusinessPoolRegistry {
  private readonly urls: Readonly<Record<string, string>>;
  private readonly executors = new Map<string, TenantExecutor>();
  private readonly poolForUrl: PoolForUrl;
  private readonly createExecutor: ClusterExecutorFactory;

  constructor(
    defaultUrl: string,
    additionalUrls: Readonly<Record<string, string>> = {},
    dependencies: BusinessPoolRegistryDependencies = {},
  ) {
    this.poolForUrl = dependencies.poolForUrl ?? getRuntimePool;
    this.createExecutor = dependencies.createExecutor ?? createTenantExecutor;

    const urls: Record<string, string> = {};
    BusinessPoolRegistry.assertUrl(DEFAULT_BUSINESS_CLUSTER_KEY, defaultUrl);
    urls[DEFAULT_BUSINESS_CLUSTER_KEY] = defaultUrl;
    for (const [key, url] of Object.entries(additionalUrls)) {
      if (key.length === 0) {
        throw new Error("BusinessPoolRegistry cluster keys must be non-empty");
      }
      if (key === DEFAULT_BUSINESS_CLUSTER_KEY) {
        throw new Error(
          "BusinessPoolRegistry additional URLs must not redefine the reserved cluster key 'default'",
        );
      }
      BusinessPoolRegistry.assertUrl(key, url);
      urls[key] = url;
    }
    this.urls = Object.freeze(urls);
  }

  hasCluster(key: string): boolean {
    return Object.hasOwn(this.urls, key);
  }

  executorFor(key: string): TenantExecutor {
    const url = this.urls[key];
    if (url === undefined) {
      throw new TenantPlacementError(
        "cluster-unconfigured",
        `tenant placement cluster '${key}' is not configured`,
      );
    }
    const cached = this.executors.get(key);
    if (cached !== undefined) return cached;
    const executor = this.createExecutor(this.poolForUrl(url));
    this.executors.set(key, executor);
    return executor;
  }

  private static assertUrl(key: string, url: string): void {
    if (typeof url !== "string" || url.length === 0) {
      throw new Error(
        `BusinessPoolRegistry cluster '${key}' requires a non-empty connection URL`,
      );
    }
    try {
      new URL(url);
    } catch {
      throw new Error(
        `BusinessPoolRegistry cluster '${key}' requires a valid connection URL`,
      );
    }
  }
}
