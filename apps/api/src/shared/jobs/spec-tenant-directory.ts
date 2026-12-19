import type { Type } from "@nestjs/common";
import { Global, Module } from "@nestjs/common";

import {
  TENANT_DIRECTORY,
  type TenantDirectory,
  type TenantRecord,
} from "../tenancy/tenant-directory.js";

/**
 * Spec seam (DB-gated suites): bind a hermetic {@link TenantDirectory}
 * for fixture tenants that have no catalog rows. The runner uses it for
 * `tick()` fan-out; explicit tenant-id seed/audit/outbox/report paths use
 * the same fallback when a suite deliberately runs outside an ambient
 * placement-carrying context. `hrm/` spec files can't import the token
 * (the resolution-internal importNames ban), so the binding lives under
 * `shared/` where the element matrix allows it.
 *
 * The returned module is deliberately `@Global()` like production's
 * catalog-side ports module: adr/0010's routing executor is constructed
 * inside SharedModule, so a root-level provider would NOT be visible to
 * its optional directory injection. Import this module rather than
 * adding the token to a test module's `providers`.
 *
 * The array is read live on every lookup, so a suite with dynamically
 * minted fixture tenant ids may push the corresponding shared/default
 * record before that tenant is first used. Unknown ids still fail closed.
 */
export function specTenantDirectory(tenants: TenantRecord[]): Type<unknown> {
  const directory: TenantDirectory = {
    findTenantById: async (id) => tenants.find((t) => t.id === id),
    findTenantBySlug: async (slug) => tenants.find((t) => t.slug === slug),
    listActiveTenants: async () => tenants.filter((t) => t.status === "active"),
  };

  @Global()
  @Module({
    providers: [{ provide: TENANT_DIRECTORY, useValue: directory }],
    exports: [TENANT_DIRECTORY],
  })
  class SpecTenantDirectoryModule {}

  return SpecTenantDirectoryModule;
}
