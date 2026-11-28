import { Inject, Injectable, Optional } from "@nestjs/common";

import { KmsUnavailableError, type KMSProvider } from "@myofficehrm/sdk";

import { DEK_AUDIT, NOOP_DEK_AUDIT, type DekAudit } from "./dek-audit.js";
import { contextAad, DEK_FIELD_VERSION, openGcm, sealGcm } from "./envelope.js";
import { DekNotFoundError, FieldCipherError } from "./errors.js";
import { KMS_PROVIDER } from "./kms.provider.js";
import {
  dekWrapContext,
  TENANT_KEY_STORE,
  type TenantDekRecord,
  type TenantKeyStore,
} from "./tenant-key-store.js";

/**
 * The designated encrypted columns (spec `07` §4 — `03` §9 sensitive
 * field groups). The closed union is deliberate: sealing a column that
 * isn't on this list is a reviewed code change, not a config string —
 * the same denylist posture as audit redaction. The field name binds
 * into the envelope's AAD, so a ciphertext moved across columns fails
 * to open.
 */
export type EncryptedField =
  | "users.totp_secret"
  | "bank_accounts.account_number"
  | "bank_accounts.routing_code"
  | "tax_identifiers.value"
  | "webhook_subscriptions.secret"
  | "integration_connections.credentials";

/** The DEK `purpose` for `03` §9 sensitive fields — room for later kinds. */
export const DEK_PURPOSE_FIELDS = "fields";

/**
 * `TenantDekService` — the repository-boundary encrypt/decrypt surface
 * (roadmap §5: "envelope encryption at the repository boundary … never
 * in DTOs, never in logs/audit"). Repositories hand plaintext in and
 * get `dek1.` ciphertext out at the row layer; reads reverse it.
 *
 * The hierarchy (`03` §9): env-sealed deployment KEK (`KMSProvider`)
 * wraps per-tenant DEKs stored in `catalog.tenant_deks`; DEKs seal
 * field envelopes with `tenant|field` bound into AAD.
 *
 * Rules the surface enforces:
 *  - decrypt NEVER provisions a DEK — missing key means dead
 *    ciphertext (`DekNotFoundError`), the crypto-shred contract.
 *  - every failure to open is {@link FieldCipherError} — wrong tenant,
 *    wrong field, tampered bytes are indistinguishable by design.
 *  - plaintext DEKs live in a process-local cache keyed by row id —
 *    never logged, never persisted; {@link shred} purges them.
 */
@Injectable()
export class TenantDekService {
  /** `${tenantId}:${dekRowId}` → plaintext DEK — process-local only. */
  private readonly dekCache = new Map<string, Buffer>();

  constructor(
    @Inject(TENANT_KEY_STORE)
    private readonly store: TenantKeyStore,
    @Inject(KMS_PROVIDER)
    private readonly kms: KMSProvider,
    /**
     * P2-T14 — the DEK lifecycle audit port (`14` §6). Optional so
     * specs constructing the service by hand (InMemoryTenantKeyStore
     * posture) keep their two-argument shape; CryptoModule binds
     * `CatalogDekAudit` in production.
     */
    @Optional()
    @Inject(DEK_AUDIT)
    private readonly dekAudit?: DekAudit,
  ) {}

  private audit(): DekAudit {
    return this.dekAudit ?? NOOP_DEK_AUDIT;
  }

  /**
   * Provision the tenant's DEK for `purpose` if absent — the
   * provisioning-time hook (lazy `encryptField` also ensures). Safe to
   * call repeatedly and concurrently: the partial unique index is the
   * race arbiter.
   */
  async ensureDek(
    tenantId: string,
    purpose = DEK_PURPOSE_FIELDS,
  ): Promise<void> {
    const existing = await this.store.findActive(tenantId, purpose);
    if (existing !== undefined) return;
    const generated = await this.kms.generateDataKey(
      dekWrapContext(tenantId, purpose),
    );
    const inserted = await this.store.insert({
      tenantId,
      purpose,
      wrappedDek: generated.wrapped,
      kekId: this.kms.keyId,
    });
    if (inserted === undefined) {
      // A concurrent ensure won the claim — the winner's row is the
      // one real DEK; ours dies uninserted and the next read picks the
      // winner up. Verify it landed so a raced shred can't masquerade.
      const winner = await this.store.findActive(tenantId, purpose);
      if (winner === undefined) {
        throw new DekNotFoundError(
          "DEK claim raced and no active row exists — retry",
        );
      }
      return;
    }
    // `14` §6 — a real provisioning event lands on the platform chain;
    // the idempotent path above stays silent (lazy encryptField calls
    // ensure on every write — auditing those would spam the chain).
    await this.audit().record({
      action: "tenant.dek.ensure",
      actorType: "system",
      entityType: "tenantDek",
      entityId: inserted.id,
      changedFields: ["wrappedDek", "kekId", "status"],
      newValues: {
        tenantId,
        purpose,
        kekId: inserted.kekId,
        status: inserted.status,
      },
    });
  }

  /** Plaintext in → `dek1.` ciphertext out. Auto-provisions the DEK. */
  async encryptField(
    input: { tenantId: string; field: EncryptedField; plaintext: string },
    purpose = DEK_PURPOSE_FIELDS,
  ): Promise<string> {
    const row = await this.activeDekFor(input.tenantId, purpose, true);
    return sealGcm(
      DEK_FIELD_VERSION,
      await this.plaintextFor(row),
      fieldAad(input.tenantId, input.field),
      Buffer.from(input.plaintext, "utf8"),
    );
  }

  /**
   * `dek1.` ciphertext → plaintext. Consults every decryptable row
   * (active, then mid-rotation 'retired' stragglers); a wrong tenant,
   * field, or byte-flip surfaces as {@link FieldCipherError}, a missing
   * key set as {@link DekNotFoundError}.
   */
  async decryptField(
    input: { tenantId: string; field: EncryptedField; ciphertext: string },
    purpose = DEK_PURPOSE_FIELDS,
  ): Promise<string> {
    if (!input.ciphertext.startsWith(`${DEK_FIELD_VERSION}.`)) {
      throw new FieldCipherError("unrecognized field envelope");
    }
    const rows = await this.store.listDecryptable(input.tenantId, purpose);
    if (rows.length === 0) {
      throw new DekNotFoundError(
        `no decryptable DEK for tenant ${input.tenantId} purpose ${purpose}`,
      );
    }
    const aad = fieldAad(input.tenantId, input.field);
    for (const row of rows) {
      try {
        const dek = await this.plaintextFor(row);
        return openGcm(DEK_FIELD_VERSION, dek, aad, input.ciphertext).toString(
          "utf8",
        );
      } catch (err) {
        // Config-level failures are not cipher failures — propagate so
        // the caller maps "unavailable" (503-class), not "corrupt" (500).
        if (err instanceof KmsUnavailableError) throw err;
        // unwrap/open failure under this row — try the next decryptable key
      }
    }
    throw new FieldCipherError("field envelope failed to decrypt");
  }

  /**
   * Crypto-shred (adr/0007 cond 12 primitive): delete every DEK row the
   * tenant owns + purge process-held plaintext. From this call on, the
   * tenant's ciphertext is unrecoverable — the erasure floor `14` §5
   * composes over this.
   */
  async shred(tenantId: string): Promise<number> {
    const deleted = await this.store.deleteForTenant(tenantId);
    const prefix = `${tenantId}:`;
    for (const key of this.dekCache.keys()) {
      if (key.startsWith(prefix)) this.dekCache.delete(key);
    }
    await this.audit().record({
      action: "tenant.dek.shred",
      actorType: "system",
      entityType: "tenant",
      entityId: tenantId,
      changedFields: ["status"],
      newValues: { tenantId, dekRowsDeleted: deleted },
    });
    return deleted;
  }

  /**
   * KEK-rotation sweep (`07` §4): every active row stamped with a
   * different `kek_id` is re-wrapped under the CURRENT KEK and
   * re-stamped. Requires the provider to still resolve the old key
   * (`KMS_MASTER_KEY_PREVIOUS` on self-hosted). Returns rows re-wrapped.
   * Field DEKs and ciphertext are untouched — the DEK never changes,
   * only its seal.
   */
  async rewrapStaleDeks(): Promise<number> {
    const stale = await this.store.listForRewrap(this.kms.keyId);
    for (const row of stale) {
      const wrapped = await this.kms.rewrap(
        row.wrappedDek,
        dekWrapContext(row.tenantId, row.purpose),
      );
      await this.store.updateWrap(row.id, {
        wrappedDek: wrapped,
        kekId: this.kms.keyId,
      });
      await this.audit().record({
        action: "tenant.dek.rewrap",
        actorType: "system",
        entityType: "tenantDek",
        entityId: row.id,
        changedFields: ["wrappedDek", "kekId", "rotatedAt"],
        previousValues: { kekId: row.kekId, tenantId: row.tenantId },
        newValues: {
          kekId: this.kms.keyId,
          tenantId: row.tenantId,
          purpose: row.purpose,
        },
      });
    }
    return stale.length;
  }

  /**
   * The tenant's active DEK row — creating it on the write path when
   * `create` is set. Read-only paths pass `false`: decrypt must never
   * conjure keys (post-shred reads must fail, not resurrect).
   */
  private async activeDekFor(
    tenantId: string,
    purpose: string,
    create: boolean,
  ): Promise<TenantDekRecord> {
    if (create) await this.ensureDek(tenantId, purpose);
    const row = await this.store.findActive(tenantId, purpose);
    if (row === undefined) {
      throw new DekNotFoundError(
        `no active DEK for tenant ${tenantId} purpose ${purpose}`,
      );
    }
    return row;
  }

  /**
   * The row's plaintext DEK — cache hit or KEK unwrap. The unwrap is
   * context-bound (`tenant`+`purpose` AAD): a row transplanted to a
   * different tenant fails here rather than yielding a usable key.
   */
  private async plaintextFor(row: TenantDekRecord): Promise<Buffer> {
    const cacheKey = `${row.tenantId}:${row.id}`;
    const hit = this.dekCache.get(cacheKey);
    if (hit !== undefined) return hit;
    const dek = Buffer.from(
      await this.kms.unwrap(
        row.wrappedDek,
        dekWrapContext(row.tenantId, row.purpose),
      ),
    );
    this.dekCache.set(cacheKey, dek);
    return dek;
  }
}

function fieldAad(tenantId: string, field: string): Buffer {
  return contextAad({ field, tenant: tenantId });
}
