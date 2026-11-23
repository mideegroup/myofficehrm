// TARGET — the withTenant() executor seam (P1-T2). Domain code may
// import TENANT_EXECUTOR / TenantExecutor / BusinessTx (the DI contract);
// tenantExecutorProvider + the factory are construction-only.
// (Fixtures are espree-parsed — names stand in for the real types.)
export const TENANT_EXECUTOR = "TENANT_EXECUTOR";
export const tenantExecutorProvider = {};
export const TenantExecutor = {};
export const BusinessTx = {};
