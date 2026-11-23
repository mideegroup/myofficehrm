// VIOLATION (symbol ban, P1-T2) — resolution runs once in middleware;
// domain code never re-resolves even though shared/ is reachable.
import { TenantResolver } from "../shared/tenancy/tenant-resolver.js";

export const resolver = TenantResolver;
