// VIOLATION — the composition root wires modules; it never constructs or
// imports the routing executor class itself.
import { RoutingTenantExecutor } from "./shared/db/routing-tenant-executor.js";

export const executor = RoutingTenantExecutor;
