import { Inject, Injectable } from "@nestjs/common";

import {
  deleteTenantDeks,
  findActiveTenantDek,
  insertTenantDek,
  listDecryptableTenantDeks,
  listTenantDeksForRewrap,
  type PlatformExecutor,
  updateTenantDekWrap,
} from "@myofficehrm/db-catalog";

import type {
  TenantDekRecord,
  TenantKeyStore,
} from "../../shared/crypto/tenant-key-store.js";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";

/**
 * `TENANT_KEY_STORE` implementation — `catalog.tenant_deks` through the
 * platform executor ONLY (the `CatalogTenantDirectory` pattern): the
 * port is defined in `shared/`, the impl lives where the platform
 * executor exists. No business file can reach this class — the element
 * matrix denies bucket → catalog imports — so the wrapped-DEK store is
 * structurally unreachable except through the provider seam.
 *
 * `TenantDekRow` maps onto `TenantDekRecord` field-for-field.
 */
@Injectable()
export class CatalogTenantKeyStore implements TenantKeyStore {
  constructor(
    @Inject(PLATFORM_EXECUTOR)
    private readonly executor: PlatformExecutor,
  ) {}

  findActive(
    tenantId: string,
    purpose: string,
  ): Promise<TenantDekRecord | undefined> {
    return this.executor.run((db) =>
      findActiveTenantDek(db, tenantId, purpose),
    );
  }

  listDecryptable(
    tenantId: string,
    purpose: string,
  ): Promise<TenantDekRecord[]> {
    return this.executor.run((db) =>
      listDecryptableTenantDeks(db, tenantId, purpose),
    );
  }

  insert(input: {
    tenantId: string;
    purpose: string;
    wrappedDek: string;
    kekId: string;
    status?: string;
  }): Promise<TenantDekRecord | undefined> {
    return this.executor.run((db) => insertTenantDek(db, input));
  }

  listForRewrap(currentKekId: string): Promise<TenantDekRecord[]> {
    return this.executor.run((db) => listTenantDeksForRewrap(db, currentKekId));
  }

  updateWrap(
    id: string,
    input: { wrappedDek: string; kekId: string; rotatedAt?: Date | null },
  ): Promise<void> {
    return this.executor.run((db) => updateTenantDekWrap(db, id, input));
  }

  deleteForTenant(tenantId: string): Promise<number> {
    return this.executor.run((db) => deleteTenantDeks(db, tenantId));
  }
}
