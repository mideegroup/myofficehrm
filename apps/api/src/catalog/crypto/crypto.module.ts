import { Global, Module } from "@nestjs/common";

import {
  KMS_PROVIDER,
  kmsProviderBinding,
} from "../../shared/crypto/kms.provider.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { TENANT_KEY_STORE } from "../../shared/crypto/tenant-key-store.js";
import { platformExecutorProvider } from "../platform-executor.js";
import { CatalogTenantKeyStore } from "./catalog-tenant-key-store.js";

/**
 * The envelope-encryption module (adr/0007 cond 10 / spec `07` §4).
 *
 * `@Global()` is deliberate and load-bearing: `platform/` (and later
 * `hrm/`/`payroll/` — P2-T10's repositories) must inject
 * `TenantDekService`, but the element matrix denies every
 * business-bucket → `catalog/` import, so no file outside catalog can
 * add this module to its imports. Global registration is how the seam
 * crosses that boundary — the same reason `ConfigModule` is global.
 *
 * What stays sealed inside: `platformExecutorProvider` is provided
 * here (never exported) so `CatalogTenantKeyStore` is the ONLY code
 * that can touch `catalog.tenant_deks` — the store cannot be reached
 * without the provider.
 */
@Global()
@Module({
  providers: [
    platformExecutorProvider,
    kmsProviderBinding,
    { provide: TENANT_KEY_STORE, useClass: CatalogTenantKeyStore },
    TenantDekService,
  ],
  exports: [TenantDekService, TENANT_KEY_STORE, KMS_PROVIDER],
})
export class CryptoModule {}
