import type { TenantId } from "@myofficehrm/types";

import { TenantContext } from "../tenancy/tenant-context.js";
import type { TenantDirectory } from "../tenancy/tenant-directory.js";
import {
  TENANT_PLACEMENT_CACHE_TTL_MS,
  TenantPlacementError,
  type TenantPlacement,
} from "./tenant-placement.js";

interface PositivePlacementCacheEntry {
  placement: TenantPlacement;
  expiresAt: number;
}

/**
 * Placement lookup seam (adr/0010) — internal to `shared/db`.
 *
 * Resolution order is exact:
 *  1. the ambient TenantContext when it is for the same tenant and
 *     carries `dbClusterKey` (normal host/token request resolution);
 *  2. otherwise `TENANT_DIRECTORY` (sparse job/test contexts carry only
 *     `tenant_id`), with positive placement cached briefly.
 *
 * Negative results are never cached, and absence of the directory is a
 * fail-closed infrastructure error — never an implicit `default`.
 */
export class TenantDbResolver {
  private readonly positiveCache = new Map<
    string,
    PositivePlacementCacheEntry
  >();

  constructor(
    private readonly context: TenantContext,
    private readonly directory: TenantDirectory | undefined,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async resolve(tenantId: string): Promise<TenantPlacement> {
    const ambient = this.context.get();
    if (ambient?.tenantId === tenantId && ambient.dbClusterKey !== undefined) {
      return TenantDbResolver.requireReadablePlacement(
        ambient.dbClusterKey,
        ambient.isolationTier,
      );
    }

    const cached = this.positiveCache.get(tenantId);
    if (cached !== undefined) {
      if (cached.expiresAt > this.now()) return cached.placement;
      this.positiveCache.delete(tenantId);
    }

    if (this.directory === undefined) {
      throw new TenantPlacementError(
        "placement-unreadable",
        "tenant placement is unavailable because TENANT_DIRECTORY is not bound",
      );
    }

    let record: Awaited<ReturnType<TenantDirectory["findTenantById"]>>;
    try {
      record = await this.directory.findTenantById(tenantId as TenantId);
    } catch (cause) {
      throw new TenantPlacementError(
        "placement-unreadable",
        "tenant placement lookup through TENANT_DIRECTORY failed",
        { cause },
      );
    }
    if (record === undefined) {
      throw new TenantPlacementError(
        "placement-missing",
        "tenant placement is missing because TENANT_DIRECTORY returned no tenant row",
      );
    }

    const placement = TenantDbResolver.requireReadablePlacement(
      record.dbClusterKey,
      record.isolationTier,
    );
    this.positiveCache.set(tenantId, {
      placement,
      expiresAt: this.now() + TENANT_PLACEMENT_CACHE_TTL_MS,
    });
    return placement;
  }

  private static requireReadablePlacement(
    dbClusterKey: unknown,
    isolationTier: unknown,
  ): TenantPlacement {
    if (typeof dbClusterKey !== "string" || dbClusterKey.length === 0) {
      throw new TenantPlacementError(
        "placement-unreadable",
        "tenant placement is unreadable because dbClusterKey is absent or empty",
      );
    }
    if (isolationTier !== undefined && typeof isolationTier !== "string") {
      throw new TenantPlacementError(
        "placement-unreadable",
        "tenant placement is unreadable because isolationTier is malformed",
      );
    }
    const placement: TenantPlacement = { dbClusterKey };
    if (typeof isolationTier === "string") {
      placement.isolationTier = isolationTier;
    }
    return placement;
  }
}
