import { ConfigService } from "@nestjs/config";

import { type TenantExecutor } from "@myofficehrm/db-business";

import { parseBusinessDatabaseUrls, type Env } from "../config/env.schema.js";
import { TenantContext } from "../tenancy/tenant-context.js";
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from "../tenancy/tenant-directory.js";
import { BusinessPoolRegistry } from "./business-pool-registry.js";
import { RoutingTenantExecutor } from "./routing-tenant-executor.js";
import { TenantDbResolver } from "./tenant-db-resolver.js";

/**
 * The tenant-scoped executor seam (spec 03 §11, adr/0007 conds 6–8 —
 * "single data path", adr/0010): `withTenant()` is constructed here in
 * `shared/` from `@myofficehrm/db-business` and handed to repositories via
 * the `TENANT_EXECUTOR` DI token. Business code never sees a pool, a
 * driver, a cluster URL, or the factories — only this executor.
 *
 * The provider is now the placement ROUTING executor: `TenantDbResolver`
 * reads the ambient context first and falls back to `TENANT_DIRECTORY` for
 * sparse job contexts, while `BusinessPoolRegistry` owns one lazily-created
 * executor per configured cluster. The directory port is optional only so
 * isolated shared-only test modules remain bootable; its absence fails
 * closed when placement cannot come from the ambient context, never a
 * silent fallback to `default`.
 *
 * Background jobs re-establish tenant context through the same executor
 * (adr/0007 cond 11): a job still carries only `tenant_id`; routing
 * resolves placement through context or the directory fallback before the
 * transaction-scoped RLS path opens.
 */
export const TENANT_EXECUTOR = "TENANT_EXECUTOR" as const;

export type { BusinessTx, TenantExecutor } from "@myofficehrm/db-business";

export const tenantExecutorProvider = {
  provide: TENANT_EXECUTOR,
  inject: [
    ConfigService,
    TenantContext,
    { token: TENANT_DIRECTORY, optional: true },
  ],
  useFactory: (
    config: ConfigService<Env, true>,
    context: TenantContext,
    directory: TenantDirectory | undefined,
  ): TenantExecutor => {
    const clusters = new BusinessPoolRegistry(
      config.get("BUSINESS_DATABASE_URL", { infer: true }),
      parseBusinessDatabaseUrls(
        config.get("BUSINESS_DATABASE_URLS", { infer: true }),
      ),
    );
    return new RoutingTenantExecutor(
      new TenantDbResolver(context, directory),
      clusters,
    );
  },
};
