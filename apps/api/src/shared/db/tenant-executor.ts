import { ConfigService } from "@nestjs/config";

import {
  createTenantExecutor,
  type TenantExecutor,
} from "@myofficehrm/db-business";

import type { Env } from "../config/env.schema.js";
import { getRuntimePool } from "./runtime-pool.js";

/**
 * The tenant-scoped executor seam (spec 03 §11, adr/0007 conds 6–8 —
 * "single data path"): `withTenant()` is constructed here in `shared/`
 * from `@myofficehrm/db-business` and handed to repositories via the
 * `TENANT_EXECUTOR` DI token. Business code never sees the pool, a
 * driver, or the factory — only this executor.
 *
 * Background jobs re-establish tenant context through the same executor
 * (adr/0007 cond 11): a job carries `tenant_id` in its payload and calls
 * `withTenant(tenantId, …)` before any data access; when ambient context
 * is needed it wraps the work in `TenantContext.run(...)`.
 */
export const TENANT_EXECUTOR = "TENANT_EXECUTOR" as const;

export type { BusinessTx, TenantExecutor } from "@myofficehrm/db-business";

export const tenantExecutorProvider = {
  provide: TENANT_EXECUTOR,
  inject: [ConfigService],
  useFactory: (config: ConfigService<Env, true>): TenantExecutor =>
    createTenantExecutor(
      getRuntimePool(config.get("BUSINESS_DATABASE_URL", { infer: true })),
    ),
};
