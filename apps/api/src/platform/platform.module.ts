import { Module } from "@nestjs/common";

import { AuthModule } from "./auth/auth.module.js";

/**
 * Business-DB platform services bucket (spec 02 §5) — services that
 * operate on tenant-scoped rows through `withTenant()`. P1-T4 lands the
 * first member: the auth surface.
 */
@Module({
  imports: [AuthModule],
})
export class PlatformModule {}
