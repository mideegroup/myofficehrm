import { Global, Module } from "@nestjs/common";

import {
  MEMBERSHIP_INDEX,
  PLATFORM_SESSION_DIRECTORY,
} from "../../shared/auth/account-ports.js";
import { platformExecutorProvider } from "../platform-executor.js";
import {
  CatalogMembershipIndex,
  CatalogPlatformSessionDirectory,
} from "./account-ports.js";

/**
 * The cross-store auth ports (adr/0008, spec 03 §11) — the `CryptoModule`
 * posture: `@Global()` is load-bearing because the shared `AuthGuard`
 * (PLATFORM_SESSION_DIRECTORY) and the business buckets that link/unlink
 * principals (MEMBERSHIP_INDEX) must inject them, but the element matrix
 * denies every bucket → `catalog/` import. Only the TOKENS cross; the
 * platform executor powering them is provided here and never exported.
 */
@Global()
@Module({
  providers: [
    platformExecutorProvider,
    {
      provide: PLATFORM_SESSION_DIRECTORY,
      useClass: CatalogPlatformSessionDirectory,
    },
    { provide: MEMBERSHIP_INDEX, useClass: CatalogMembershipIndex },
  ],
  exports: [PLATFORM_SESSION_DIRECTORY, MEMBERSHIP_INDEX],
})
export class AccountPortsModule {}
