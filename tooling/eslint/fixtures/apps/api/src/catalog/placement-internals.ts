// VIOLATION — catalog → shared is matrix-allowed, but placement routing
// internals never cross into catalog/.
import { TenantDbResolver } from "../shared/db/tenant-db-resolver.js";

export const resolver = TenantDbResolver;
