// TARGET — server-side resolution internals (P1-T2). Middleware-level:
// never importable by domain code even though shared/ is reachable.
export class TenantResolver {}
export class TenantUnresolvedError extends Error {}
export const TENANT_UNRESOLVED_CODE = "TENANT_UNRESOLVED";
