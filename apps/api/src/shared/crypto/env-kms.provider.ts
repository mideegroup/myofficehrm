import { createHash, randomBytes } from "node:crypto";

import {
  KmsCryptoError,
  KmsUnavailableError,
  type GeneratedDataKey,
  type KmsEncryptionContext,
  type KMSProvider,
} from "@myofficehrm/sdk";

import { contextAad, KEK_WRAP_VERSION, openGcm, sealGcm } from "./envelope.js";

const DEK_BYTES = 32;
const KEK_BYTES = 32;

/**
 * `KMS_MASTER_KEY` parse — the same grammar as
 * `AUTH_TOTP_ENCRYPTION_KEY` (adr/0006): 64-char hex or base64, 32
 * bytes either way. `KMS_MASTER_KEY_PREVIOUS` is a comma-separated
 * list in the same grammar — the retired KEKs a rotation can still
 * unwrap (see {@link EnvKmsProvider}).
 */
export function parseKmsMasterKey(raw: string): Buffer {
  const value = raw.trim();
  const buf = /^[0-9a-fA-F]{64}$/.test(value)
    ? Buffer.from(value, "hex")
    : Buffer.from(value, "base64");
  if (buf.length !== KEK_BYTES) {
    throw new KmsUnavailableError(
      "KMS_MASTER_KEY must be 64 hex chars or base64 of 32 bytes",
    );
  }
  return buf;
}

/**
 * Self-hosted `KMSProvider` — the deployment master key, customer-managed
 * and sealed via env (`07` §4: the KEK comes from env/sealed config,
 * NEVER a DB row; this class holds it in memory only). Wrap = AES-256-GCM
 * `kek1` envelope; unwrap = authenticated open under the same key and
 * the caller's context AAD.
 *
 * KEK rotation (`07` §4): the constructor takes `previous` keys — KEKs
 * retired by earlier rotations that still seal live `wrapped_dek` rows.
 * `unwrap` tries the current key first, then each previous in order;
 * `rewrap` unwraps under whichever held and re-seals under the CURRENT
 * key, letting {@link TenantDekService.rewrapStaleDeks} migrate rows to
 * the new `kek_id`. The rotation protocol on self-hosted:
 *   1. move the old `KMS_MASTER_KEY` value to `KMS_MASTER_KEY_PREVIOUS`
 *      and set the new key; restart.
 *   2. run the rewrap sweep — every row's blob is re-sealed and its
 *      `kek_id` re-stamped to the new fingerprint.
 *   3. once `listTenantDeksForRewrap` is empty, drop the previous key.
 * `keyId` is a truncated SHA-256 fingerprint of the CURRENT key —
 * metadata for the `kek_id` stamp, never key material.
 */
export class EnvKmsProvider implements KMSProvider {
  readonly keyId: string;
  private readonly current: Buffer;
  private readonly previous: Buffer[];

  constructor(current: Buffer, previous: Buffer[] = []) {
    if (current.length !== KEK_BYTES) {
      throw new KmsUnavailableError(
        "deployment master key must be exactly 32 bytes",
      );
    }
    if (previous.some((k) => k.length !== KEK_BYTES)) {
      throw new KmsUnavailableError(
        "every KMS_MASTER_KEY_PREVIOUS entry must be exactly 32 bytes",
      );
    }
    this.current = current;
    this.previous = previous;
    this.keyId = `env:${createHash("sha256").update(current).digest("hex").slice(0, 12)}`;
  }

  generateDataKey(context: KmsEncryptionContext): Promise<GeneratedDataKey> {
    const dek = randomBytes(DEK_BYTES);
    return Promise.resolve({
      plaintext: new Uint8Array(dek),
      wrapped: sealGcm(
        KEK_WRAP_VERSION,
        this.current,
        contextAad(context),
        dek,
      ),
    });
  }

  wrap(
    plaintextDek: Uint8Array,
    context: KmsEncryptionContext,
  ): Promise<string> {
    return Promise.resolve(
      sealGcm(
        KEK_WRAP_VERSION,
        this.current,
        contextAad(context),
        Buffer.from(plaintextDek),
      ),
    );
  }

  unwrap(wrapped: string, context: KmsEncryptionContext): Promise<Uint8Array> {
    const aad = contextAad(context);
    for (const key of [this.current, ...this.previous]) {
      try {
        return Promise.resolve(
          new Uint8Array(openGcm(KEK_WRAP_VERSION, key, aad, wrapped)),
        );
      } catch {
        // wrong KEK for this blob — fall through to the next retired key
      }
    }
    return Promise.reject(
      new KmsCryptoError(
        "wrapped DEK failed to unwrap — wrong KEK, wrong context, or tampered envelope",
      ),
    );
  }

  async rewrap(
    wrapped: string,
    context: KmsEncryptionContext,
  ): Promise<string> {
    const dek = await this.unwrap(wrapped, context);
    return this.wrap(dek, context);
  }
}

/**
 * The fail-closed provider for `KMS_PROVIDER=selfhosted` with no
 * `KMS_MASTER_KEY` — boot survives (the TOTP-key precedent: not
 * configured is an honest state, never a crash), every op reports it.
 */
export class UnconfiguredKmsProvider implements KMSProvider {
  readonly keyId = "unconfigured";

  private unavailable(): never {
    throw new KmsUnavailableError(
      "KMS_MASTER_KEY unset — the deployment master key is required for " +
        "DEK operations (07 §4); set it via env/sealed config — never a DB row",
    );
  }

  generateDataKey(): Promise<GeneratedDataKey> {
    this.unavailable();
  }
  wrap(): Promise<string> {
    this.unavailable();
  }
  unwrap(): Promise<Uint8Array> {
    this.unavailable();
  }
  rewrap(): Promise<string> {
    this.unavailable();
  }
}
