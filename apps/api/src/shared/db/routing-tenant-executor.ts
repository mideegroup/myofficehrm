import type { BusinessTx, TenantExecutor } from "@myofficehrm/db-business";

import type { BusinessPoolRegistry } from "./business-pool-registry.js";
import type { TenantDbResolver } from "./tenant-db-resolver.js";
import {
  DEFAULT_BUSINESS_CLUSTER_KEY,
  TenantPlacementError,
} from "./tenant-placement.js";

/**
 * The routing `TenantExecutor` (adr/0010): repositories keep the unchanged
 * `withTenant(tenantId, fn)` call shape while this seam resolves placement,
 * refuses unsafe/unavailable routes before opening a transaction, and only
 * then delegates to the per-cluster executor. Per-cluster migration
 * iteration is still deferred, so every non-`default` key is refused even
 * when its URL is configured.
 */
export class RoutingTenantExecutor implements TenantExecutor {
  constructor(
    private readonly placement: TenantDbResolver,
    private readonly clusters: BusinessPoolRegistry,
  ) {}

  async withTenant<T>(
    tenantId: string,
    fn: (tx: BusinessTx) => Promise<T>,
  ): Promise<T> {
    const placement = await this.placement.resolve(tenantId);
    const key = placement.dbClusterKey;
    if (!this.clusters.hasCluster(key)) {
      throw new TenantPlacementError(
        "cluster-unconfigured",
        `tenant placement cluster '${key}' is not configured`,
      );
    }
    if (key !== DEFAULT_BUSINESS_CLUSTER_KEY) {
      throw new TenantPlacementError(
        "cluster-deferred",
        `tenant placement cluster '${key}' is refused because per-cluster migration iteration is not available`,
      );
    }
    return this.clusters.executorFor(key).withTenant(tenantId, fn);
  }
}
