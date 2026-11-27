import type { MiddlewareConsumer, NestModule } from "@nestjs/common";
import { Module, RequestMethod } from "@nestjs/common";

import { BffModule } from "./bff/bff.module.js";
import { CatalogModule } from "./catalog/catalog.module.js";
import { HrmModule } from "./hrm/hrm.module.js";
import { JobsModule } from "./jobs.module.js";
import { PayrollModule } from "./payroll/payroll.module.js";
import { PlatformModule } from "./platform/platform.module.js";
import { SharedModule } from "./shared/shared.module.js";
import { TenantResolutionMiddleware } from "./shared/tenancy/tenant-resolution.middleware.js";
import { StudioModule } from "./studio/studio.module.js";

/**
 * Root module — composition root for the spec 02 §5 bucket layout.
 * Cross-cutting seams (config, request-id, error envelope, health) live in
 * SharedModule; domain buckets are empty boundaries until Phase 1+.
 */
@Module({
  imports: [
    SharedModule,
    CatalogModule,
    PlatformModule,
    StudioModule,
    HrmModule,
    JobsModule,
    PayrollModule,
    BffModule,
  ],
})
export class AppModule implements NestModule {
  /**
   * Tenant resolution runs before every tenant-scoped route — its
   * dependencies straddle two modules (`shared/` resolver + context,
   * `catalog/`'s TENANT_DIRECTORY), so the composition root is where it
   * is wired. `/health` is excluded: liveness must not depend on a
   * resolvable tenant or a reachable catalog (P1-T2). Later
   * pre-tenant surfaces (auth discovery, platform ops) get their own
   * exclusion or scope when they land.
   */
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(TenantResolutionMiddleware)
      .exclude(
        "health",
        // The setup-wizard routes are pre-tenant by definition (spec 14
        // §1–2): a fresh deployment has no `active` tenant to resolve —
        // the service's own first-run/operator gate is the guard.
        { path: "setup/status", method: RequestMethod.GET },
        { path: "setup/provision", method: RequestMethod.POST },
      )
      .forRoutes("*");
  }
}
