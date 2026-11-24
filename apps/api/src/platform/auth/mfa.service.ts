import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type { MfaEnrollData } from "@myofficehrm/contracts";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import type { Env } from "../../shared/config/env.schema.js";
import { mfaFailed, unauthenticated } from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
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
 *   stores it AES-256-GCM-encrypted on `users.totpSecret`
 *   (`AUTH_TOTP_ENCRYPTION_KEY` — app-level deployment master key,
 *   adr/0006), and hands back the otpauth URI + one-time recovery codes
 *   (`sha256` at rest, `MfaRecoveryCode`). The user is NOT yet
 *   `mfaEnabled` — `confirm` gates it on a first good code so a
 *   mistyped enrollment can't lock the account.
 * - **Confirm** (`POST /auth/mfa/confirm`): a valid TOTP over the stored
 *   secret flips `mfaEnabled` — enrollment is committed.
 * - **Challenge verify** (`POST /auth/mfa/verify`): exchanges the
 *   `mfaChallenge` credential + a TOTP code OR a recovery code for the
 *   real session pair — the second factor gates session issuance.
 *   Recovery codes are single-use: the matching row gets `usedAt`.
 *
 * When `AUTH_TOTP_ENCRYPTION_KEY` is unset the MFA routes fail
 * `UNAUTHENTICATED`-family 503-equivalent — surfacing "not configured"
 * honestly rather than boot-killing the api for deployments that never
 * enroll (adr/0006 records the key strategy).
 */
@Injectable()
export class MfaService {
  private readonly logger = new Logger(MfaService.name);
  private readonly encKey: Buffer | undefined;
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
    @Inject(ConfigService)
    config: ConfigService<Env, true>,
  ) {
    this.encKey = parseTotpEncryptionKey(
      config.get("AUTH_TOTP_ENCRYPTION_KEY", { infer: true }),
    );
    if (this.encKey === undefined) {
      this.logger.warn(
        "AUTH_TOTP_ENCRYPTION_KEY unset/invalid — TOTP enrollment and " +
          "verification are unavailable until a 32-byte key is configured",
      );
    }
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
    const key = this.requireKey();
    const secret = generateTotpSecret();
    const encrypted = encryptTotpSecret(secret.base32, key);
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
    const user = await this.repository.findUserById(principal.userId);
    await this.repository.applyMfaEnabled(
      principal.userId,
      user?.totpSecret ?? null,
      {
        action: "user.mfa.enabled",
        actorId: principal.userId,
        actorType: "user",
        entityType: "user",
        entityId: principal.userId,
        changedFields: ["mfaEnabled"],
        previousValues: { mfaEnabled: false },
        newValues: { mfaEnabled: true },
        ...auditMeta(meta),
      },
    );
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
    if (user === undefined || !user.mfaEnabled || user.status !== "active") {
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
    await this.repository.markRecoveryCodeUsed(match.id, new Date());
    return true;
  }

  private async loadSecret(userId: string): Promise<Buffer | undefined> {
    const key = this.encKey;
    if (key === undefined) return undefined;
    const user = await this.repository.findUserById(userId);
    const stored = user?.totpSecret;
    if (stored === undefined || stored === null) return undefined;
    return base32Decode(decryptTotpSecret(stored, key));
  }

  private requireKey(): Buffer {
    const key = this.encKey;
    if (key === undefined) {
      throw unauthenticated(
        "MFA is not configured on this deployment (AUTH_TOTP_ENCRYPTION_KEY unset)",
      );
    }
    return key;
  }
}
