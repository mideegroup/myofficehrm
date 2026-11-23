// CONTROL — the names business code legitimately imports: the
// TENANT_EXECUTOR token + tx names for DI, and TenantContext for the
// ambient request context. Both edges must stay silent.
import {
  TENANT_EXECUTOR,
  BusinessTx,
  TenantExecutor,
} from "../shared/db/tenant-executor.js";
import { TenantContext } from "../shared/tenancy/tenant-context.js";

export const work = [TENANT_EXECUTOR, TenantContext, BusinessTx, TenantExecutor];
