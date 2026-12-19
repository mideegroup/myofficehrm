// VIOLATION — hrm → shared is matrix-allowed, so only the adr/0010
// symbol/specifier confinement catches the internal pool registry.
import { BusinessPoolRegistry } from "../shared/db/business-pool-registry.js";

export const registry = BusinessPoolRegistry;
