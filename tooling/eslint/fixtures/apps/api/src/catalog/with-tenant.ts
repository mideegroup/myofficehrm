// VIOLATION (symbol ban, P1-T2) — catalog → shared is an allowed
// element edge; only the importNames ban enforces "catalog never goes
// through withTenant()".
import { TENANT_EXECUTOR } from "../shared/db/tenant-executor.js";

export const exec = TENANT_EXECUTOR;
