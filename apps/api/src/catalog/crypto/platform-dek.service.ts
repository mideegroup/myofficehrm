import { Inject, Injectable, Optional } from "@nestjs/common";

import {
  findActivePlatformDek,
  insertPlatformDek,
  listDecryptablePlatformDeks,
  listPlatformDeksForRewrap,
  updatePlatformDekWrap,
  type PlatformDekRow,
  type PlatformExecutor,
} from "@myofficehrm/db-catalog";
import { KmsUnavailableError, type KMSProvider } from "@myofficehrm/sdk";

import {
  DEK_AUDIT,
  NOOP_DEK_AUDIT,
  type DekAudit,
} from "../../shared/crypto/dek-audit.js";
import { contextAad, openGcm, sealGcm } from "../../shared/crypto/envelope.js";
import {
  DekNotFoundError,
  FieldCipherError,
} from "../../shared/crypto/errors.js";
import { KMS_PROVIDER } from "../../shared/crypto/kms.provider.js";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";

/** The platform-DEK field envelope version (adr/0008, spec 03 §2). */
export const PLATFORM_DEK_FIELD_VERSION = "pdek1";

/** Platform DEK purposes — the closed set (sealing a new kind is a
 *  reviewed change, not a config string). */
export type PlatformDekPurpose = "account-mfa";

/** The designated platform-sealed columns. */
export type PlatformEncryptedField = "platform_users.totp_secret";

/**
 * `PlatformDekService` — the platform-scope sibling of `TenantDekService`
 * (adr/0008, spec 03 §2 PlatformDek): a cross-tenant secret (an
 * Account's TOTP seed) cannot be sealed under any one tenant's DEK, so
 * it is sealed under a platform DEK (`catalog.platform_deks`, purpose
 * `account-mfa`) wrapped by the SAME `KMSProvider`/KEK. Envelope prefix
 * `pdek1.`; the AAD binds scope + purpose + field + the owning Account,
 * so a ciphertext moved to another Account (or opened with a tenant DEK,
 * or a tenant `dek1.` envelope fed here) fails authentication.
 *
 * Reachable only inside `catalog/` — the store is the platform executor;
 * business code has no path to it. Never shredded by tenant or Account
 * erasure (every Account's ciphertext depends on the one DEK).
 */
@Injectable()
export class PlatformDekService {
  /** dek row id → plaintext DEK — process-local only, never logged. */
  private readonly dekCache = new Map<string, Buffer>();

  constructor(
    @Inject(PLATFORM_EXECUTOR) private readonly executor: PlatformExecutor,
    @Inject(KMS_PROVIDER) private readonly kms: KMSProvider,
    @Optional() @Inject(DEK_AUDIT) private readonly dekAudit?: DekAudit,
  ) {}

  /** Provision the purpose's active DEK if absent — idempotent and
   *  concurrency-safe (the partial unique arbitrates). */
  async ensureDek(purpose: PlatformDekPurpose): Promise<void> {
    const existing = await this.executor.run((db) =>
      findActivePlatformDek(db, purpose),
    );
    if (existing !== undefined) return;
    const generated = await this.kms.generateDataKey(wrapContext(purpose));
    const inserted = await this.executor.run((db) =>
      insertPlatformDek(db, {
        purpose,
        wrappedDek: generated.wrapped,
        kekId: this.kms.keyId,
      }),
    );
    if (inserted === undefined) {
      const winner = await this.executor.run((db) =>
        findActivePlatformDek(db, purpose),
      );
      if (winner === undefined) {
        throw new DekNotFoundError(
          "platform DEK claim raced and no active row exists — retry",
        );
      }
      return;
    }
    await (this.dekAudit ?? NOOP_DEK_AUDIT).record({
      action: "platform.dek.ensure",
      actorType: "system_job",
      entityType: "platformDek",
      entityId: inserted.id,
      changedFields: ["wrappedDek", "kekId", "status"],
      newValues: { purpose, kekId: inserted.kekId, status: inserted.status },
    });
  }

  /** Plaintext → `pdek1.` ciphertext bound to `accountId`. */
  async encryptField(input: {
    purpose: PlatformDekPurpose;
    field: PlatformEncryptedField;
    accountId: string;
    plaintext: string;
  }): Promise<string> {
    await this.ensureDek(input.purpose);
    const row = await this.executor.run((db) =>
      findActivePlatformDek(db, input.purpose),
    );
    if (row === undefined) {
      throw new DekNotFoundError(`no active platform DEK for ${input.purpose}`);
    }
    return sealGcm(
      PLATFORM_DEK_FIELD_VERSION,
      await this.plaintextFor(row),
      fieldAad(input.purpose, input.field, input.accountId),
      Buffer.from(input.plaintext, "utf8"),
    );
  }

  /** `pdek1.` ciphertext → plaintext; never provisions a DEK. */
  async decryptField(input: {
    purpose: PlatformDekPurpose;
    field: PlatformEncryptedField;
    accountId: string;
    ciphertext: string;
  }): Promise<string> {
    if (!input.ciphertext.startsWith(`${PLATFORM_DEK_FIELD_VERSION}.`)) {
      throw new FieldCipherError("unrecognized platform field envelope");
    }
    const rows = await this.executor.run((db) =>
      listDecryptablePlatformDeks(db, input.purpose),
    );
    if (rows.length === 0) {
      throw new DekNotFoundError(
        `no decryptable platform DEK for ${input.purpose}`,
      );
    }
    const aad = fieldAad(input.purpose, input.field, input.accountId);
    for (const row of rows) {
      try {
        return openGcm(
          PLATFORM_DEK_FIELD_VERSION,
          await this.plaintextFor(row),
          aad,
          input.ciphertext,
        ).toString("utf8");
      } catch (err) {
        if (err instanceof KmsUnavailableError) throw err;
      }
    }
    throw new FieldCipherError("platform field envelope failed to decrypt");
  }

  /** KEK-rotation sweep (`07` §4) — re-wrap rows sealed by another KEK. */
  async rewrapStaleDeks(): Promise<number> {
    const stale = await this.executor.run((db) =>
      listPlatformDeksForRewrap(db, this.kms.keyId),
    );
    for (const row of stale) {
      const wrapped = await this.kms.rewrap(
        row.wrappedDek,
        wrapContext(row.purpose),
      );
      await this.executor.run((db) =>
        updatePlatformDekWrap(db, row.id, {
          wrappedDek: wrapped,
          kekId: this.kms.keyId,
        }),
      );
    }
    return stale.length;
  }

  private async plaintextFor(row: PlatformDekRow): Promise<Buffer> {
    const hit = this.dekCache.get(row.id);
    if (hit !== undefined) return hit;
    const dek = Buffer.from(
      await this.kms.unwrap(row.wrappedDek, wrapContext(row.purpose)),
    );
    this.dekCache.set(row.id, dek);
    return dek;
  }
}

/** KEK wrap context — `scope=platform` keeps a platform DEK from ever
 *  unwrapping under a tenant context (and vice versa). */
function wrapContext(purpose: string): Record<string, string> {
  return { scope: "platform", purpose };
}

function fieldAad(purpose: string, field: string, accountId: string): Buffer {
  return contextAad({ scope: "platform", purpose, field, account: accountId });
}
