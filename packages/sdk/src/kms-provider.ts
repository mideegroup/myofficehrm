/**
 * `KMSProvider` — the envelope-encryption vendor seam (spec `06` §5
 * provider interfaces; `07` §4; adr/0007 cond 10). Versioned like
 * spec `13`: breaking this interface is a major.
 *
 * What it abstracts: the **key-encryption key (KEK)** layer of the
 * per-tenant DEK hierarchy — generating data-encryption keys (DEKs)
 * and wrapping/unwrapping them under the deployment's KEK. The
 * provider knows nothing about tenants, tables, or rows: the caller
 * binds semantics through `context`, which every wrap operation
 * authenticates into the ciphertext (AES-GCM AAD for the built-in
 * impls; a real KMS maps it onto its encryption-context).
 *
 * Two KEK sources exist by canon:
 *   - self-hosted — the deployment master key, customer-managed,
 *     sealed via env/sealed config, NEVER stored in the DB
 *     (`EnvKmsProvider` in `apps/api/src/shared/crypto/`).
 *   - SaaS — a managed KMS. The adapter boundary is this interface;
 *     the hosted-tier impl lands behind it without shape changes.
 *
 * Premium/vendor implementations register against THIS interface —
 * business code must never couple to a vendor client (`06` §5).
 */

/**
 * Wrap/unwrap binding — the authenticated context of a key operation.
 * String-keyed pairs serialized deterministically into the AAD, so a
 * wrapped DEK only unwraps under the context it was wrapped for
 * (a row transplanted across tenant/purpose fails authentication).
 */
export interface KmsEncryptionContext {
  readonly [key: string]: string;
}

/** Output of {@link KMSProvider.generateDataKey}. */
export interface GeneratedDataKey {
  /**
   * The new DEK — secret key material. Never log it, never persist
   * it; only `wrapped` may reach storage.
   */
  readonly plaintext: Uint8Array;
  /** The DEK wrapped under the active KEK — ciphertext-safe to store. */
  readonly wrapped: string;
}

/**
 * The provider is absent or unusable — e.g. the deployment master
 * key was never configured, or the SaaS adapter has no backend yet.
 * Callers must treat this as fail-closed: the operation it gated
 * cannot proceed, but the process keeps running (the TOTP-key
 * precedent in adr/0006 — "not configured" is an honest state,
 * never a boot crash and never a silent no-op).
 */
export class KmsUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KmsUnavailableError";
  }
}

/**
 * A wrap/unwrap operation failed cryptographically — wrong KEK,
 * wrong context, or a corrupted/tampered envelope. Distinct from
 * {@link KmsUnavailableError}: the provider was reachable and the
 * ciphertext itself failed authentication.
 */
export class KmsCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KmsCryptoError";
  }
}

export interface KMSProvider {
  /**
   * Stable identifier of the ACTIVE KEK — stamped onto wrapped-DEK
   * rows so a KEK rotation is detectable (`kek_id` column). The
   * identifier is metadata, never key material: env impls use a
   * truncated fingerprint, real adapters use the KMS key id.
   */
  readonly keyId: string;

  /**
   * Generate a fresh DEK and return it with its wrapped form —
   * the "data key" primitive every DEK lifecycle begins with.
   */
  generateDataKey(context: KmsEncryptionContext): Promise<GeneratedDataKey>;

  /** Wrap an existing DEK under the active KEK. */
  wrap(
    plaintextDek: Uint8Array,
    context: KmsEncryptionContext,
  ): Promise<string>;

  /**
   * Unwrap a stored wrapped-DEK. Throws {@link KmsCryptoError} on a
   * wrong KEK, a wrong/mismatched `context`, or a tampered envelope —
   * never returns partial material.
   */
  unwrap(wrapped: string, context: KmsEncryptionContext): Promise<Uint8Array>;

  /**
   * Re-wrap a stored wrapped-DEK under the CURRENT active KEK — the
   * KEK-rotation primitive (`07` §4): unwrap under the row's previous
   * KEK, wrap under the new. Rotation means the provider must hold
   * (or be able to resolve) the prior KEK for the read — how a real
   * adapter sources old key versions is adapter-internal.
   */
  rewrap(wrapped: string, context: KmsEncryptionContext): Promise<string>;
}
