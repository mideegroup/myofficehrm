import { Module } from "@nestjs/common";

import { BffModule } from "./bff/bff.module.js";
import { CatalogModule } from "./catalog/catalog.module.js";
import { HrmModule } from "./hrm/hrm.module.js";
import { PayrollModule } from "./payroll/payroll.module.js";
import { PlatformModule } from "./platform/platform.module.js";
import { SharedModule } from "./shared/shared.module.js";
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
    PayrollModule,
    BffModule,
  ],
})
export class AppModule {}
