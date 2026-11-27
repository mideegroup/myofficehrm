import { Module } from "@nestjs/common";

import { SharedModule } from "../shared/shared.module.js";
import { TENANT_DIRECTORY } from "../shared/tenancy/tenant-directory.js";
import { TenantResolver } from "../shared/tenancy/tenant-resolver.js";
import { PlatformAuditWriter } from "./audit/platform-audit-writer.js";
import { CryptoModule } from "./crypto/crypto.module.js";
import { EntitlementController } from "./entitlement/entitlement.controller.js";
import { EntitlementService } from "./entitlement/entitlement.service.js";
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
 *
 * P1-T6 adds the entitlement resolver — `EntitlementService` reads the
 * SaaS source (`catalog.entitlements`) via the platform executor and
 * writes the `TenantSetting` snapshot through SharedModule's
 * `EntitlementRepository`; `EntitlementController` is the license-upload
 * + refresh admin surface (adr/0005).
 *
 * P2-T4 adds `CryptoModule` — the per-tenant DEK envelope-encryption
 * seam (adr/0007 cond 10). It is `@Global()` so business buckets can
 * inject `TenantDekService` despite the bucket → catalog import ban;
 * the platform executor powering its store stays sealed in-module.
 */
@Module({
  imports: [SharedModule, CryptoModule],
  controllers: [SetupController, EntitlementController],
  providers: [
    platformExecutorProvider,
    { provide: TENANT_DIRECTORY, useClass: CatalogTenantDirectory },
    TenantResolver,
    ProvisioningService,
    SetupRateLimitService,
    { provide: WELCOME_MAILER, useClass: NoopWelcomeMailer },
    EntitlementService,
    PlatformAuditWriter,
  ],
  exports: [
    TenantResolver,
    ProvisioningService,
    EntitlementService,
    PlatformAuditWriter,
    // P2-T9 — the job runner enumerates claimable tenants through the
    // directory port; the token export carries only the interface
    // (the platform executor inside stays sealed).
    TENANT_DIRECTORY,
  ],
})
export class CatalogModule {}
