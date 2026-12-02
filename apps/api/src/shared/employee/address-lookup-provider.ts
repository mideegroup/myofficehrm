import { Inject, Injectable } from "@nestjs/common";

import { getTenantSetting } from "@myofficehrm/db-business";
import type {
  AddressLookupProvider,
  AddressLookupQuery,
  AddressLookupResult,
} from "@myofficehrm/sdk";

import type { BusinessTx } from "../db/tenant-executor.js";

/** TenantSetting key selecting the address-completion provider. The
 *  value is the provider's stable sdk key; absent/unknown values resolve
 *  to manual entry so an unavailable premium adapter never blocks writes. */
export const ADDRESS_LOOKUP_PROVIDER_SETTING_KEY =
  "hrm.addressLookupProvider" as const;

export const ADDRESS_LOOKUP_PROVIDER_REGISTRY =
  "ADDRESS_LOOKUP_PROVIDER_REGISTRY" as const;

/** Manual-entry implementation: always available, returns no completions.
 *  This is deliberately a real provider result — the UI/workflow continues
 *  with typed fields — not an exceptioning placeholder. */
export class NoneAddressLookupProvider implements AddressLookupProvider {
  readonly key = "none" as const;

  lookup(query: AddressLookupQuery): Promise<AddressLookupResult> {
    void query;
    return Promise.resolve({ mode: "manual", suggestions: [] });
  }
}

export const noneAddressLookupProvider = new NoneAddressLookupProvider();

/** Runtime registry behind the sdk seam. Later provider modules inject this
 *  registry and register their adapter without changing the settings key,
 *  resolution contract, or manual-entry fallback. Duplicate keys reject —
 *  provider selection must stay unambiguous. */
export class AddressLookupProviderRegistry {
  private readonly providers = new Map<string, AddressLookupProvider>([
    [noneAddressLookupProvider.key, noneAddressLookupProvider],
  ]);

  register(provider: AddressLookupProvider): void {
    if (this.providers.has(provider.key)) {
      throw new Error(
        `address lookup provider '${provider.key}' is already registered`,
      );
    }
    this.providers.set(provider.key, provider);
  }

  find(key: string): AddressLookupProvider | undefined {
    return this.providers.get(key);
  }
}

/** Resolves the tenant-selected provider behind the sdk seam. `none` is
 *  built into the registry and is also the fail-open-to-manual fallback for
 *  an absent or dangling setting. */
@Injectable()
export class AddressLookupProviderService {
  constructor(
    @Inject(ADDRESS_LOOKUP_PROVIDER_REGISTRY)
    private readonly registry: AddressLookupProviderRegistry,
  ) {}

  async resolve(tx: BusinessTx): Promise<AddressLookupProvider> {
    const row = await getTenantSetting(tx, ADDRESS_LOOKUP_PROVIDER_SETTING_KEY);
    const selected =
      row !== undefined && typeof row.value === "string" ? row.value : "none";
    return this.registry.find(selected) ?? noneAddressLookupProvider;
  }
}
