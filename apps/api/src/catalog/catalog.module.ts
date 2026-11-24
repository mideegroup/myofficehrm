import { Module } from "@nestjs/common";

import { SharedModule } from "../shared/shared.module.js";
import { TENANT_DIRECTORY } from "../shared/tenancy/tenant-directory.js";
import { TenantResolver } from "../shared/tenancy/tenant-resolver.js";
import { platformExecutorProvider } from "./platform-executor.js";
import { ProvisioningService } from "./provisioning/provisioning.service.js";
import { SetupController } from "./provisioning/setup.controller.js";
import { SetupRateLimitService } from "./provisioning/setup-rate-limit.service.js";
import { NoopWelcomeMailer, WELCOME_MAILER } from "./provisioning/welcome.js";
import { CatalogTenantDirectory } from "./tenant-directory.js";

/**
 * Catalog-DB modules — the platform executor is constructed here
 * (`platformExecutorProvider`) and consumed only inside this module:
 * it is never exported, never re-exported through `shared/` (AGENTS.md
 * structural asymmetry). What crosses the boundary is the shared/
 * `TenantResolver`, instantiated here because its `TENANT_DIRECTORY`
 * dependency only exists in this module's context — the resolver's
 * policy lives in `shared/`; the catalog read it needs lives here.
 *
 * P1-T5 adds the provisioner — the job ledger + orchestrator + the
 * catalog-side steps (`insertTenant`/`registerStub`/`entitlement`/
 * `activate`) — plus the setup-wizard seam (`SetupController`). The
 * business-side `seed` step arrives through SharedModule's exported
 * `TenantSeedRepository` — the only executor boundary crossing the
 * matrix allows.
 */
@Module({
  imports: [SharedModule],
  controllers: [SetupController],
  providers: [
    platformExecutorProvider,
    { provide: TENANT_DIRECTORY, useClass: CatalogTenantDirectory },
    TenantResolver,
    ProvisioningService,
    SetupRateLimitService,
    { provide: WELCOME_MAILER, useClass: NoopWelcomeMailer },
  ],
  exports: [TenantResolver, ProvisioningService],
})
export class CatalogModule {}
