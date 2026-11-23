import { Module } from "@nestjs/common";

import { SharedModule } from "../shared/shared.module.js";
import { TENANT_DIRECTORY } from "../shared/tenancy/tenant-directory.js";
import { TenantResolver } from "../shared/tenancy/tenant-resolver.js";
import { platformExecutorProvider } from "./platform-executor.js";
import { CatalogTenantDirectory } from "./tenant-directory.js";

/**
 * Catalog-DB modules — the platform executor is constructed here
 * (`platformExecutorProvider`) and consumed only inside this module:
 * it is never exported, never re-exported through `shared/` (AGENTS.md
 * structural asymmetry). What crosses the boundary is the shared/
 * `TenantResolver`, instantiated here because its `TENANT_DIRECTORY`
 * dependency only exists in this module's context — the resolver's
 * policy lives in `shared/`; the catalog read it needs lives here.
 */
@Module({
  imports: [SharedModule],
  providers: [
    platformExecutorProvider,
    { provide: TENANT_DIRECTORY, useClass: CatalogTenantDirectory },
    TenantResolver,
  ],
  exports: [TenantResolver],
})
export class CatalogModule {}
