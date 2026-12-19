import type { TenantId } from "@myofficehrm/types";

/**
 * The narrow catalog-read seam tenant resolution depends on
 * (spec 02 §4, adr/0007): "request → `Tenant` row → `tenant_id`
 * context". `shared/` owns resolution policy but can never reach the
 * catalog itself — `catalog/` implements this port through the platform
 * executor and registers it under `TENANT_DIRECTORY`. That indirection
 * is what keeps the platform executor out of `shared/`'s import graph —
 * there is no path from here to catalog data except through this
 * interface.
 */
export const TENANT_DIRECTORY = "TENANT_DIRECTORY" as const;

/** The subset of `catalog.tenants` resolution and placement routing return. */
export interface TenantRecord {
  id: TenantId;
  slug: string;
  name: string;
  status: string;
  /** Metadata carried with placement; `dbClusterKey` is the routing key. */
  isolationTier: string;
  dbClusterKey: string;
}

export interface TenantDirectory {
  findTenantById(id: TenantId): Promise<TenantRecord | undefined>;
  findTenantBySlug(slug: string): Promise<TenantRecord | undefined>;
  /** P2-T9 — the job runner's claim enumeration: tenants whose work is
   *  runnable (`active` + not deleted — a suspended tenant's jobs wait
   *  out the state). The runner iterates this set, claims per-tenant
   *  under `withTenant()`, and never sees cross-tenant rows. */
  listActiveTenants(): Promise<TenantRecord[]>;
}
