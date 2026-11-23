// TARGET — the catalog-read port (P1-T2). shared/ owns the interface;
// catalog/ implements it through the platform executor. Domain code
// never touches it — resolution runs once in middleware.
export const TENANT_DIRECTORY = "TENANT_DIRECTORY";
export const TenantDirectory = {};
export const TenantRecord = {};
