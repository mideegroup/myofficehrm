import {
  KmsUnavailableError,
  type GeneratedDataKey,
  type KMSProvider,
} from "@myofficehrm/sdk";

/**
 * SaaS `KMSProvider` — the recorded boundary for the hosted tier
 * (adr/0007 cond 10: "SaaS KEK via KMS"). The adapter is deliberately
 * a fail-closed stub until the hosted tier ships: `KMS_PROVIDER=saas`
 * selects it, every op reports the seam honestly rather than silently
 * falling back to a key source canon forbids.
 *
 * When the real adapter lands it implements THIS interface unchanged —
 * generate/wrap/unwrap/rewrap + `keyId` — mapping
 * `KmsEncryptionContext` onto the vendor's encryption context, with no
 * shape change below the seam (`06` §5).
 */
export class SaasKmsProvider implements KMSProvider {
  readonly keyId = "saas:unconfigured";

  private unavailable(): never {
    throw new KmsUnavailableError(
      "KMS_PROVIDER=saas but the hosted-tier KMS adapter is not " +
        "implemented — the seam is recorded (06 §5); no key material " +
        "may flow until the real adapter lands",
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
