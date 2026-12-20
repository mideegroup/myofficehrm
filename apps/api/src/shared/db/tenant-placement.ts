/**
 * Tenant-placement routing primitives (adr/0010) — internal to
 * `shared/db`. The logical cluster key is the routing input; URLs stay
 * env-only and never enter catalog rows, job payloads, or error text.
 */
export const DEFAULT_BUSINESS_CLUSTER_KEY = "default" as const;

/** Positive-placement cache TTL — short enough for operator correction,
 *  long enough to keep hot tenant traffic off the catalog. */
export const TENANT_PLACEMENT_CACHE_TTL_MS = 30_000;

export interface TenantPlacement {
  /** Metadata carried with placement; routing keys on dbClusterKey alone. */
  isolationTier?: string;
  dbClusterKey: string;
}

export type TenantPlacementFailureReason =
  | "placement-missing"
  | "placement-unreadable"
  | "cluster-unconfigured"
  | "cluster-deferred";

/**
 * Infrastructure/misconfiguration failure for placement routing. This is
 * deliberately NOT the public tenant-resolution failure: requests and jobs
 * fail closed instead of silently assuming `default` or returning the
 * tenant-resolution 404 envelope.
 */
export class TenantPlacementError extends Error {
  constructor(
    readonly reason: TenantPlacementFailureReason,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "TenantPlacementError";
  }
}
