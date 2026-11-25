import type { KmsEncryptionContext } from "@myofficehrm/sdk";

/**
 * `TENANT_KEY_STORE` — the persistence port for wrapped-DEK rows
 * (`catalog.tenant_deks`, spec `03` §2 TenantDek). The port lives in
 * `shared/` so {@link TenantDekService} is storage-blind; the only
 * product implementation is `CatalogTenantKeyStore` in `catalog/crypto`
 * — the platform-executor side no business file can import.
 *
 * What the store holds is `wrappedDek` — the DEK sealed under the KEK.
 * Key material never crosses this port.
 */
export const TENANT_KEY_STORE = "TENANT_KEY_STORE";

/** A `tenant_deks` row. `status`: 'active' | 'retired'. */
export interface TenantDekRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly purpose: string;
  readonly wrappedDek: string;
  readonly kekId: string;
  readonly status: string;
  readonly createdAt: Date;
  readonly rotatedAt: Date | null;
}

export interface TenantKeyStore {
  /** The tenant's current write DEK for `purpose`, if provisioned. */
  findActive(
    tenantId: string,
    purpose: string,
  ): Promise<TenantDekRecord | undefined>;

  /**
   * Every row that may still decrypt for this tenant+purpose — active
   * first, then 'retired' rows (a mid-rotation DEK must keep opening
   * its stragglers until the re-encryption sweep deletes it).
   */
  listDecryptable(
    tenantId: string,
    purpose: string,
  ): Promise<TenantDekRecord[]>;

  /**
   * Claim-insert a wrapped DEK under the `tenant_deks_active_key`
   * partial unique index. Returns `undefined` when a concurrent
   * provision won the race — the loser re-reads the winner's row.
   */
  insert(input: {
    tenantId: string;
    purpose: string;
    wrappedDek: string;
    kekId: string;
    status?: string;
  }): Promise<TenantDekRecord | undefined>;

  /**
   * Every DECRYPTABLE row (active + 'retired' stragglers) stamped with
   * a DIFFERENT `kekId` — the KEK-rotation sweep's worklist. A retired
   * DEK still protects ciphertext, so omitting it would pin the old KEK
   * as a decryption dependency.
   */
  listForRewrap(currentKekId: string): Promise<TenantDekRecord[]>;

  /**
   * Persist a re-wrapped blob + the KEK id it was sealed under.
   * `rotatedAt` omitted → stamped now; an explicit value restores a
   * prior stamp (spec restore paths only — sweeps always re-stamp).
   */
  updateWrap(
    id: string,
    input: { wrappedDek: string; kekId: string; rotatedAt?: Date | null },
  ): Promise<void>;

  /**
   * Crypto-shred (adr/0007 cond 12): delete EVERY DEK row the tenant
   * owns regardless of status — no tombstone, no recoverable material.
   * Returns the deleted count.
   */
  deleteForTenant(tenantId: string): Promise<number>;
}

/**
 * The wrap context for a DEK row — what the KEK operation authenticates.
 * `purpose` + `tenant` sorted into AAD: a blob transplanted across
 * tenants or purposes fails unwrap.
 */
export function dekWrapContext(
  tenantId: string,
  purpose: string,
): KmsEncryptionContext {
  return { purpose, tenant: tenantId };
}

/**
 * In-memory reference impl — the spec seam for service-level tests and
 * for module wiring that cannot reach the catalog store (platform
 * specs). Honest storage semantics, no persistence: shred deletes,
 * races resolve through the same insert-undefined contract.
 */
export class InMemoryTenantKeyStore implements TenantKeyStore {
  private readonly rows = new Map<string, TenantDekRecord>();

  findActive(
    tenantId: string,
    purpose: string,
  ): Promise<TenantDekRecord | undefined> {
    const row = [...this.rows.values()].find(
      (r) =>
        r.tenantId === tenantId &&
        r.purpose === purpose &&
        r.status === "active",
    );
    return Promise.resolve(row);
  }

  listDecryptable(
    tenantId: string,
    purpose: string,
  ): Promise<TenantDekRecord[]> {
    const rows = [...this.rows.values()].filter(
      (r) =>
        r.tenantId === tenantId &&
        r.purpose === purpose &&
        (r.status === "active" || r.status === "retired"),
    );
    rows.sort((a, b) =>
      a.status === b.status ? 0 : a.status === "active" ? -1 : 1,
    );
    return Promise.resolve(rows);
  }

  insert(input: {
    tenantId: string;
    purpose: string;
    wrappedDek: string;
    kekId: string;
    status?: string;
  }): Promise<TenantDekRecord | undefined> {
    const status = input.status ?? "active";
    if (
      status === "active" &&
      [...this.rows.values()].some(
        (r) =>
          r.tenantId === input.tenantId &&
          r.purpose === input.purpose &&
          r.status === "active",
      )
    ) {
      return Promise.resolve(undefined);
    }
    const row: TenantDekRecord = {
      id: `mem-${this.rows.size + 1}-${input.tenantId}`,
      tenantId: input.tenantId,
      purpose: input.purpose,
      wrappedDek: input.wrappedDek,
      kekId: input.kekId,
      status,
      createdAt: new Date(),
      rotatedAt: null,
    };
    this.rows.set(row.id, row);
    return Promise.resolve(row);
  }

  listForRewrap(currentKekId: string): Promise<TenantDekRecord[]> {
    return Promise.resolve(
      [...this.rows.values()].filter(
        (r) =>
          (r.status === "active" || r.status === "retired") &&
          r.kekId !== currentKekId,
      ),
    );
  }

  updateWrap(
    id: string,
    input: { wrappedDek: string; kekId: string; rotatedAt?: Date | null },
  ): Promise<void> {
    const row = this.rows.get(id);
    if (row !== undefined) {
      this.rows.set(id, {
        ...row,
        wrappedDek: input.wrappedDek,
        kekId: input.kekId,
        rotatedAt: input.rotatedAt === undefined ? new Date() : input.rotatedAt,
      });
    }
    return Promise.resolve();
  }

  deleteForTenant(tenantId: string): Promise<number> {
    let count = 0;
    for (const [id, row] of this.rows) {
      if (row.tenantId === tenantId) {
        this.rows.delete(id);
        count += 1;
      }
    }
    return Promise.resolve(count);
  }
}
