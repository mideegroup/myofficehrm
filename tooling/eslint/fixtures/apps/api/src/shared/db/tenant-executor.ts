// TARGET + CONTROL — the withTenant() executor seam (P1-T2). Domain code may
// import TENANT_EXECUTOR / TenantExecutor / BusinessTx (the DI contract);
// tenantExecutorProvider + the factory are construction-only. It is also the
// adr/0010 internal composition seam, so sibling placement imports must stay
// lint-clean HERE while every non-shared/db importer is denied.
// (Fixtures are espree-parsed — names stand in for the real types.)
import { BusinessPoolRegistry } from "./business-pool-registry.js";
import { RoutingTenantExecutor } from "./routing-tenant-executor.js";
import { TenantDbResolver } from "./tenant-db-resolver.js";
import { TenantPlacementError } from "./tenant-placement.js";

export const TENANT_EXECUTOR = "TENANT_EXECUTOR";
export const tenantExecutorProvider = {};
export const TenantExecutor = {};
export const BusinessTx = {};
export const construction = [
  BusinessPoolRegistry,
  TenantDbResolver,
  RoutingTenantExecutor,
  TenantPlacementError,
];
