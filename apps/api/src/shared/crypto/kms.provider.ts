import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Provider } from "@nestjs/common";

import type { KMSProvider } from "@myofficehrm/sdk";

import type { Env } from "../config/env.schema.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
  UnconfiguredKmsProvider,
} from "./env-kms.provider.js";
import { SaasKmsProvider } from "./saas-kms.provider.js";

/**
 * `KMS_PROVIDER` — the DI token for the envelope-encryption vendor seam
 * (spec `06` §5). Business code injects this token and nothing else;
 * which KEK source sits behind it is a deployment decision
 * (`KMS_PROVIDER` env: `selfhosted` | `saas`).
 */
export const KMS_PROVIDER = "KMS_PROVIDER";

/**
 * Provider selection binding (07 §4). Self-hosted = `EnvKmsProvider`
 * over `KMS_MASTER_KEY` (+ `KMS_MASTER_KEY_PREVIOUS` retired KEKs for
 * rotation). An unset master key binds {@link UnconfiguredKmsProvider}
 * — fail-closed at use, never a boot kill (the adr/0006 posture).
 * A malformed key is the same fail-closed degrade with an error log —
 * a typo'd KEK must not take the deployment down.
 */
export const kmsProviderBinding: Provider = {
  provide: KMS_PROVIDER,
  inject: [ConfigService],
  useFactory: (config: ConfigService<Env, true>): KMSProvider => {
    const logger = new Logger("KmsProvider");
    const kind = config.get("KMS_PROVIDER", { infer: true });
    if (kind === "saas") {
      return new SaasKmsProvider();
    }
    const raw = config.get("KMS_MASTER_KEY", { infer: true });
    if (raw === undefined) {
      logger.warn(
        "KMS_MASTER_KEY unset — per-tenant DEK envelope encryption is " +
          "unavailable until the deployment master key is configured " +
          "(07 §4); encrypted fields and new MFA enrollment fail closed",
      );
      return new UnconfiguredKmsProvider();
    }
    try {
      const previous = (
        config.get("KMS_MASTER_KEY_PREVIOUS", { infer: true }) ?? ""
      )
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== "")
        .map((s) => parseKmsMasterKey(s));
      return new EnvKmsProvider(parseKmsMasterKey(raw), previous);
    } catch (err) {
      logger.error(
        `KMS_MASTER_KEY/KMS_MASTER_KEY_PREVIOUS malformed — DEK ` +
          `envelope encryption is fail-closed unavailable: ${err}`,
      );
      return new UnconfiguredKmsProvider();
    }
  },
};
