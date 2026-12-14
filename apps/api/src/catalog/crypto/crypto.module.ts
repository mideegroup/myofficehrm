import { Global, Module } from "@nestjs/common";

import { DEK_AUDIT } from "../../shared/crypto/dek-audit.js";
import {
  KMS_PROVIDER,
  kmsProviderBinding,
} from "../../shared/crypto/kms.provider.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { TENANT_KEY_STORE } from "../../shared/crypto/tenant-key-store.js";
import { platformExecutorProvider } from "../platform-executor.js";
import { CatalogTenantKeyStore } from "./catalog-tenant-key-store.js";
import { CatalogDekAudit } from "./dek-audit.js";
import { PlatformDekService } from "./platform-dek.service.js";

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
    // P2-T14 — DEK lifecycle events land on the platform audit chain
    // (14 §6). Binding stays module-internal: the writer can't be
    // injected here (SharedModule dep would cycle the graph), so the
    // audit uses the extracted append core over the same executor.
    { provide: DEK_AUDIT, useClass: CatalogDekAudit },
    TenantDekService,
    // adr/0008 — the platform-scope DEK (purpose 'account-mfa', `pdek1.`)
    // over catalog.platform_deks; same KEK/provider, same audit port.
    PlatformDekService,
  ],
  exports: [
    TenantDekService,
    PlatformDekService,
    TENANT_KEY_STORE,
    KMS_PROVIDER,
  ],
})
export class CryptoModule {}
