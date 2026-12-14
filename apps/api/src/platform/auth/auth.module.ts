import { Module } from "@nestjs/common";

import { SharedModule } from "../../shared/shared.module.js";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import { UserTokenService } from "./user-token.service.js";

/**
 * Tenant-side auth (adr/0008): `me`, invite issue, tenant sessions,
 * principal status, SecurityPolicy administration — all tenant-scoped,
 * all through `shared/auth`'s `withTenant()` repositories. The global
 * Account surface (credentials, platform sessions, MFA, select-tenant,
 * invite accept) lives in `catalog/accounts`.
 */
@Module({
  imports: [SharedModule],
  controllers: [AuthController],
  providers: [AuthService, UserTokenService],
})
export class AuthModule {}
