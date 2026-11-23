// VIOLATION — bff/ delegates to domain modules + shared/ only; catalog/
// is platform-internal (entitlement reads hit the TenantSetting
// snapshot, spec 02 §4/§6). The bff allow-list omits catalog →
// default-deny.
import { catalogInternals } from "../catalog/target";

export const x = catalogInternals;
