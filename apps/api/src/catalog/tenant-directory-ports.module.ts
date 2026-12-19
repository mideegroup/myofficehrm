import { Global, Module } from "@nestjs/common";

import { TENANT_DIRECTORY } from "../shared/tenancy/tenant-directory.js";
import { platformExecutorProvider } from "./platform-executor.js";
import { CatalogTenantDirectory } from "./tenant-directory.js";

/**
 * The tenant-directory port module (adr/0010) — the `AccountPortsModule`
 * pattern. `@Global()` is load-bearing because the routing executor is
 * constructed inside `shared/` and sparse job contexts need the directory
 * fallback there, while the element matrix denies `shared/ → catalog/`.
 * Only the `TENANT_DIRECTORY` token crosses; the platform executor powering
 * it is provided here and never exported.
 */
@Global()
@Module({
  providers: [
    platformExecutorProvider,
    { provide: TENANT_DIRECTORY, useClass: CatalogTenantDirectory },
  ],
  exports: [TENANT_DIRECTORY],
})
export class TenantDirectoryPortsModule {}
