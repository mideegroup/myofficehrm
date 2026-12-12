import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type { MfaEnrollData } from "@myofficehrm/contracts";

import { KmsUnavailableError } from "@myofficehrm/sdk";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import type { Env } from "../../shared/config/env.schema.js";
import { mfaFailed, unauthenticated } from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import { isInteractiveUser } from "../../shared/auth/rows.js";
import { DEK_FIELD_VERSION } from "../../shared/crypto/envelope.js";
import { DekNotFoundError } from "../../shared/crypto/errors.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { auditMeta, AuthService, type RequestMeta } from "./auth.service.js";
import {
  base32Decode,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  otpauthUrl,
  parseTotpEncryptionKey,
  verifyTotp,
} from "./totp.js";

/**
 * The MFA architecture seam (`07` §1 — required for privileged roles on
 * SaaS; mechanism only in Phase 1, no user-facing recovery UX).
 *
 * - **Enrollment** (`POST /auth/mfa/enroll`): generates a TOTP secret,
 *   seals it under the TENANT's DEK (`dek1.` envelope on
 *   `users.totpSecret` — adr/0007 cond 10, P2-T4; the adr/0006
 *   deployment-key scheme is retired for new writes), and hands back
 *   the otpauth URI + one-time recovery codes (`sha256` at rest,
 *   `MfaRecoveryCode`). The user is NOT yet `mfaEnabled` — `confirm`
 *   gates it on a first good code so a mistyped enrollment can't lock
 *   the account.
 * - **Confirm** (`POST /auth/mfa/confirm`): a valid TOTP over the stored
 *   secret flips `mfaEnabled` — enrollment is committed.
 * - **Challenge verify** (`POST /auth/mfa/verify`): exchanges the
 *   `mfaChallenge` credential + a TOTP code OR a recovery code for the
 *   real session pair — the second factor gates session issuance.
 *   Recovery codes are single-use: the matching row gets `usedAt`.
 *
 * TOTP ciphertext disposition (P2-T4 — MIGRATE, adr/0006's recorded
 * successor): `dek1.` reads decrypt under the tenant DEK; legacy `v1.`
 * reads decrypt under `AUTH_TOTP_ENCRYPTION_KEY` then re-seal under the
 * DEK and persist — every legacy touch self-heals. The legacy key stays
 * required ONLY until the last `v1.` row migrates; enrollment then needs
 * `KMS_MASTER_KEY` instead.
 *
 * `dek1.` WRITES are gated on `AUTH_MFA_DEK_WRITE` (spec 14 §3
 * expand-contract): adjacent api versions share the business schema,
 * and a replica of the previous release reads `v1.` only — flipping
 * writes on while it still serves would lock out every migrated second
 * factor. Reads accept BOTH formats unconditionally; the flag is the
 * explicit rollback boundary for activating enrollment + migration.
 * The migration write itself is a ciphertext-only compare-and-set: it
 * lands only while the row still holds the legacy value just decrypted,
 * so a concurrent re-enrollment/confirm always wins and the stale
 * secret (or a stale `mfaEnabled`) is never restored.
 *
 * When no DEK/KEK is configured the MFA routes fail
 * `UNAUTHENTICATED`-family 503-equivalent — surfacing "not configured"
 * honestly rather than boot-killing the api for deployments that never
 * enroll.
 */
@Injectable()
export class MfaService {
  private readonly logger = new Logger(MfaService.name);
  private readonly encKey: Buffer | undefined;
  private readonly dekWrites: boolean;
  private readonly issuer: string;

  constructor(
    @Inject(AuthRepository)
    private readonly repository: AuthRepository,
    @Inject(AuthTokenService)
    private readonly tokens: AuthTokenService,
    @Inject(AuthService)
    private readonly auth: AuthService,
    @Inject(TenantContext)
    private readonly context: TenantContext,
    @Inject(TenantDekService)
    private readonly dek: TenantDekService,
    @Inject(ConfigService)
    config: ConfigService<Env, true>,
  ) {
    this.encKey = parseTotpEncryptionKey(
      config.get("AUTH_TOTP_ENCRYPTION_KEY", { infer: true }),
    );
    if (this.encKey === undefined) {
      this.logger.warn(
        "AUTH_TOTP_ENCRYPTION_KEY unset — legacy v1 totpSecret rows are " +
          "unreadable until the interim key is configured; new enrollment " +
          "needs only KMS_MASTER_KEY (per-tenant DEK, adr/0007 cond 10)",
      );
    }
    this.dekWrites = config.get("AUTH_MFA_DEK_WRITE", { infer: true });
    this.issuer = config.get("AUTH_MFA_ISSUER", { infer: true });
  }

  /**
   * Enrollment material — the encrypted secret lands on the user row
   * immediately (re-enroll overwrites) but `mfaEnabled` stays false
   * until `confirm` sees a good code. Recovery codes are REPLACED every
   * enrollment — shown once, never retrievable again.
   */
  async enroll(
    principal: AuthPrincipal,
    meta: RequestMeta,
  ): Promise<MfaEnrollData> {
    const secret = generateTotpSecret();
    let encrypted: string;
    if (this.dekWrites) {
      try {
        encrypted = await this.dek.encryptField({
          tenantId: this.context.require().tenantId,
          field: "users.totp_secret",
          plaintext: secret.base32,
        });
      } catch (err) {
        if (err instanceof KmsUnavailableError) {
          throw unauthenticated(
            "MFA is not configured on this deployment (KMS_MASTER_KEY unset)",
          );
        }
        throw err;
      }
    } else {
      // Rollout window (AUTH_MFA_DEK_WRITE=false): keep writing the
      // format every live replica can read.
      const key = this.encKey;
      if (key === undefined) {
        throw unauthenticated(
          "MFA is not configured on this deployment (AUTH_TOTP_ENCRYPTION_KEY unset)",
        );
      }
      encrypted = encryptTotpSecret(secret.base32, key);
    }
    const codes = generateRecoveryCodes();
    const previous = await this.repository.findUserById(principal.userId);

    // Secret + recovery-code replacement + audit row — ONE commit: an
    // enrollment that committed without its codes (or its audit row)
    // would be a lockout waiting to happen (P1-T7).
    await this.repository.applyMfaEnrollment({
      userId: principal.userId,
      totpSecret: encrypted,
      codeHashes: codes.map((code) =>
        this.tokens.hashToken(normalizeRecoveryCode(code)),
      ),
      audit: {
        action: "user.mfa.enrolled",
        actorId: principal.userId,
        actorType: "user",
        entityType: "user",
        entityId: principal.userId,
        changedFields: ["mfaEnabled", "totpSecret"],
        previousValues: {
          mfaEnabled: previous?.mfaEnabled ?? false,
          totpSecret: previous?.totpSecret ?? null,
        },
        newValues: { mfaEnabled: false, totpSecret: encrypted },
        ...auditMeta(meta),
      },
    });
    await this.repository.recordAuthEvent({
      eventType: "mfa-enroll",
      success: true,
      meta,
      userId: principal.userId,
    });

    return {
      otpauthUrl: otpauthUrl({
        issuer: this.issuer,
        account: principal.user.email,
        base32Secret: secret.base32,
      }),
      secret: secret.base32,
      recoveryCodes: codes,
    };
  }

  /** First good TOTP over the pending secret → `mfaEnabled` commits. */
  async confirm(
    principal: AuthPrincipal,
    code: string,
    meta: RequestMeta,
  ): Promise<void> {
    const secret = await this.loadSecret(principal.userId);
    if (secret === undefined || !verifyTotp(secret, code, Date.now())) {
      await this.repository.recordAuthEvent({
        eventType: "mfa-confirm",
        success: false,
        meta,
        failureReason: "bad-code",
        userId: principal.userId,
      });
      throw mfaFailed();
    }
    await this.repository.applyMfaEnabled(principal.userId, {
      action: "user.mfa.enabled",
      actorId: principal.userId,
      actorType: "user",
      entityType: "user",
      entityId: principal.userId,
      changedFields: ["mfaEnabled"],
      previousValues: { mfaEnabled: false },
      newValues: { mfaEnabled: true },
      ...auditMeta(meta),
    });
    await this.repository.recordAuthEvent({
      eventType: "mfa-confirm",
      success: true,
      meta,
      userId: principal.userId,
    });
  }

  /**
   * The login second step — `mfaChallenge` + TOTP/recovery → session.
   * A recovery code is consumed on success (single-use).
   */
  async verifyChallenge(
    input: { challenge: string; code?: string; recoveryCode?: string },
    meta: RequestMeta,
  ) {
    let claims;
    try {
      claims = await this.tokens.verifyMfaChallenge(input.challenge);
    } catch {
      await this.repository.recordAuthEvent({
        eventType: "mfa-verify",
        success: false,
        meta,
        failureReason: "bad-challenge",
      });
      throw unauthenticated("Invalid or expired MFA challenge");
    }
    if (claims.tid !== this.context.require().tenantId) {
      await this.repository.recordAuthEvent({
        eventType: "mfa-verify",
        success: false,
        meta,
        failureReason: "tenant-mismatch",
      });
      throw unauthenticated("Invalid or expired MFA challenge");
    }

    const user = await this.repository.findUserById(claims.sub);
    if (
      user === undefined ||
      !user.mfaEnabled ||
      user.status !== "active" ||
      !isInteractiveUser(user)
    ) {
      await this.repository.recordAuthEvent({
        eventType: "mfa-verify",
        success: false,
        meta,
        failureReason: "not-enabled",
        userId: claims.sub,
      });
      throw unauthenticated("Invalid or expired MFA challenge");
    }
    const secret = await this.loadSecret(user.id);
    if (secret === undefined) {
      await this.repository.recordAuthEvent({
        eventType: "mfa-verify",
        success: false,
        meta,
        failureReason: "not-configured",
        userId: user.id,
      });
      throw unauthenticated("Invalid or expired MFA challenge");
    }

    let ok = false;
    if (input.code !== undefined) {
      ok = verifyTotp(secret, input.code, Date.now());
    } else if (input.recoveryCode !== undefined) {
      ok = await this.consumeRecoveryCode(user.id, input.recoveryCode);
    }
    if (!ok) {
      await this.repository.recordAuthEvent({
        eventType: "mfa-verify",
        success: false,
        meta,
        failureReason: "bad-code",
        userId: user.id,
      });
      throw mfaFailed();
    }

    await this.repository.recordAuthEvent({
      eventType: "mfa-verify",
      success: true,
      meta,
      userId: user.id,
    });
    await this.repository.recordAuthEvent({
      eventType: "login",
      success: true,
      meta,
      userId: user.id,
    });
    return this.auth.issueTokens(user, meta);
  }

  /**
   * Single-use consumption — the code hash is looked up among unused
   * rows; a match gets `usedAt` atomically so a second submission dies.
   */
  private async consumeRecoveryCode(
    userId: string,
    presented: string,
  ): Promise<boolean> {
    const hash = this.tokens.hashToken(normalizeRecoveryCode(presented));
    const unused = await this.repository.listUnusedRecoveryCodes(userId);
    const match = unused.find((row) => row.codeHash === hash);
    if (match === undefined) return false;
    await this.repository.markRecoveryCodeUsed(match.id, new Date(), userId);
    return true;
  }

  /**
   * The stored secret → usable key bytes, by envelope version:
   *  - `dek1.` — the tenant-DEK envelope (`07` §4 designated field).
   *  - `v1.` — the adr/0006 interim deployment-key envelope: decrypt,
   *    then (when `AUTH_MFA_DEK_WRITE` is on) re-seal + persist under
   *    the tenant DEK via a ciphertext-only compare-and-set — every
   *    legacy read self-heals without ever touching `mfaEnabled` or the
   *    recovery codes. The re-seal is best-effort: a DEK outage defers
   *    the migration, never the login; a lost compare-and-set re-reads
   *    the row once so a concurrently replaced secret is never verified
   *    against stale material.
   * `undefined` = unreadable (no key material for the envelope's scheme,
   * or the row changed under both read passes).
   */
  private async loadSecret(userId: string): Promise<Buffer | undefined> {
    const tenantId = this.context.require().tenantId;
    for (let attempt = 0; attempt < 2; attempt++) {
      const user = await this.repository.findUserById(userId);
      const stored = user?.totpSecret;
      if (user === undefined || stored === undefined || stored === null) {
        return undefined;
      }

      if (stored.startsWith(`${DEK_FIELD_VERSION}.`)) {
        try {
          const plaintext = await this.dek.decryptField({
            tenantId,
            field: "users.totp_secret",
            ciphertext: stored,
          });
          return base32Decode(plaintext);
        } catch (err) {
          if (
            err instanceof DekNotFoundError ||
            err instanceof KmsUnavailableError
          ) {
            return undefined;
          }
          throw err;
        }
      }

      const key = this.encKey;
      if (key === undefined) return undefined;
      const plaintext = decryptTotpSecret(stored, key);
      // Rollout gate: while adjacent api versions share the schema,
      // legacy rows stay put — only reads span both formats.
      if (!this.dekWrites) return base32Decode(plaintext);
      try {
        const migrated = await this.dek.encryptField({
          tenantId,
          field: "users.totp_secret",
          plaintext,
        });
        const swapped = await this.repository.migrateTotpSecret(
          userId,
          stored,
          migrated,
        );
        if (swapped) return base32Decode(plaintext);
        // CAS lost — a concurrent enrollment/confirm rewrote the row;
        // the loop re-reads the CURRENT value rather than verify
        // against a secret that may have been replaced.
      } catch (err) {
        // Never interpolate the error object — a failed Drizzle write
        // carries the ciphertext in its query parameters.
        this.logger.warn(
          `totpSecret DEK migration deferred for user ${userId} — the ` +
            `legacy row stays readable while the DEK is unavailable ` +
            `(${err instanceof Error ? err.name : "unknown error"})`,
        );
        return base32Decode(plaintext);
      }
    }
    // Back-to-back compare-and-set losses mean the row is being actively
    // rewritten — soft-fail; the next request reads a settled value.
    return undefined;
  }
}
