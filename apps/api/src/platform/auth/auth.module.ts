import { Module } from "@nestjs/common";

import { SharedModule } from "../../shared/shared.module.js";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import { CredentialsService } from "./credentials.service.js";
import { AUTH_MAILER, NoopAuthMailer } from "./mailer.js";
import { MfaService } from "./mfa.service.js";
import { AuthRateLimitGuard } from "./rate-limit.guard.js";
import { AuthRateLimitService } from "./rate-limit.service.js";
import { SessionService } from "./session.service.js";
import { UserTokenService } from "./user-token.service.js";

/**
 * Platform auth services (P1-T4) — the business-DB identity surface:
 * credential verification, password-policy consumption, session
 * lifecycle, UserToken flows, MFA, rate limiting, and the controller.
 * Persistence lives one layer down in `shared/auth` (the driver
 * denylist bars `platform/` from `db-business`); those providers are
 * exported by `SharedModule` and injectable here.
 */
@Module({
  imports: [SharedModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    CredentialsService,
    SessionService,
    UserTokenService,
    MfaService,
    AuthRateLimitService,
    AuthRateLimitGuard,
    { provide: AUTH_MAILER, useClass: NoopAuthMailer },
  ],
})
export class AuthModule {}
