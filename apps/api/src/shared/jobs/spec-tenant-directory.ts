import type { Provider } from "@nestjs/common";

import {
  TENANT_DIRECTORY,
  type TenantDirectory,
  type TenantRecord,
} from "../tenancy/tenant-directory.js";

/**
 * Spec seam (DB-gated suites): the runner enumerates tenants through
 * the {@link TenantDirectory} port — a suite binds its fixture tenants
 * here so `tick()`'s fan-out stays hermetic without the catalog.
 * `hrm/` spec files can't import the token (the resolution-internal
 * importNames ban), so the binding lives under `shared/` where the
 * element matrix allows it.
 */
export function specTenantDirectory(tenants: TenantRecord[]): Provider {
  const directory: TenantDirectory = {
    findTenantById: async (id) => tenants.find((t) => t.id === id),
    findTenantBySlug: async (slug) => tenants.find((t) => t.slug === slug),
    listActiveTenants: async () => tenants.filter((t) => t.status === "active"),
  };
  return { provide: TENANT_DIRECTORY, useValue: directory };
}
