import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type { MfaEnrollData } from "@myofficehrm/contracts";
import {
  consumeMfaRecoveryCode,
  findAccountById,
  insertAccountAuthEvent,
  listAccountEmails,
  listUnusedMfaRecoveryCodes,
  lockAccountById,
  markPlatformSessionMfaVerified,
  replaceMfaRecoveryCodes,
  setAccountMfa,
  setAccountMfaEnabled,
  type AccountRow,
  type PlatformDb,
  type PlatformExecutor,
  type PlatformTx,
} from "@myofficehrm/db-catalog";
import { KmsUnavailableError } from "@myofficehrm/sdk";

import {
  AuthTokenService,
  MFA_CHALLENGE_TTL_SECONDS,
} from "../../shared/auth/auth.tokens.js";
import { CredentialsService } from "../../shared/auth/credentials.service.js";
import {
  invalidCredentials,
  mfaFailed,
  unauthenticated,
} from "../../shared/auth/errors.js";
import type { PlatformPrincipal } from "../../shared/auth/principal.js";
import { auditMeta, type RequestMeta } from "../../shared/auth/request-meta.js";
import {
  base32Decode,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  otpauthUrl,
  verifyTotp,
} from "../../shared/auth/totp.js";
import type { Env } from "../../shared/config/env.schema.js";
import {
  DekNotFoundError,
  FieldCipherError,
} from "../../shared/crypto/errors.js";
import { PlatformAuditWriter } from "../audit/platform-audit-writer.js";
import { PlatformDekService } from "../crypto/platform-dek.service.js";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";
import {
  AccountAuthService,
  type IssuedPlatformTokens,
} from "./account-auth.service.js";

/**
 * Account MFA (adr/0008, `07` §1/§4) — ONE TOTP enrollment per person,
 * across every tenant:
 *
 * - **Enroll** (`POST /auth/mfa/enroll`): a TOTP secret sealed under the
 *   PLATFORM DEK (`pdek1.` envelope, purpose `account-mfa` — never a
 *   tenant `dek1.`) + one-time recovery codes (sha256 at rest). Not yet
 *   `mfaEnabled` — `confirm` gates it on a first good code.
 * - **Confirm**: a valid code flips `mfaEnabled` and marks the CALLING
 *   platform session MFA-verified (it just proved the factor).
 * - **Verify** (`POST /auth/mfa/verify`): the login challenge + a TOTP or
 *   recovery code → the platform session, born `mfaVerifiedAt = now` —
 *   MFA is verified ONCE per platform session; tenant entry never
 *   re-prompts (no double 2FA).
 * - **Step-up** (`POST /auth/mfa/step-up`): an existing platform session
 *   that select-tenant refused with `MFA_STEP_UP_REQUIRED` proves the
 *   factor and is marked verified.
 * - **Disable**: re-authentication (password + a current factor) clears
 *   the secret and the codes.
 *
 * Without a KEK (`KMS_MASTER_KEY` unset) enrollment fails honestly
 * ("not configured") rather than boot-killing deployments that never
 * enroll.
 */
@Injectable()
export class AccountMfaService {
  private readonly issuer: string;

  constructor(
    @Inject(PLATFORM_EXECUTOR) private readonly platform: PlatformExecutor,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
    @Inject(CredentialsService)
    private readonly credentials: CredentialsService,
    @Inject(PlatformDekService) private readonly dek: PlatformDekService,
    @Inject(AccountAuthService) private readonly auth: AccountAuthService,
    @Inject(PlatformAuditWriter) private readonly audit: PlatformAuditWriter,
    @Inject(ConfigService) config: ConfigService<Env, true>,
  ) {
    this.issuer = config.get("AUTH_MFA_ISSUER", { infer: true });
  }

  async enroll(
    principal: PlatformPrincipal,
    meta: RequestMeta,
  ): Promise<MfaEnrollData> {
    const account = await this.requireAccount(principal.accountId);
    if (account.mfaEnabled) {
      // Re-enrolling would drop the enrolled factor until confirm — a
      // session holder could downgrade MFA; disable (re-auth) first.
      throw new HttpException(
        {
          code: "MFA_ALREADY_ENABLED",
          message: "MFA is already enabled — disable it first to re-enroll",
        },
        HttpStatus.CONFLICT,
      );
    }
    const secret = generateTotpSecret();
    let sealed: string;
    try {
      sealed = await this.dek.encryptField({
        purpose: "account-mfa",
        field: "platform_users.totp_secret",
        accountId: account.id,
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
    const codes = generateRecoveryCodes();
    // Secret + recovery-code replacement + audit row — ONE commit: an
    // enrollment without its codes is a lockout waiting to happen.
    await this.platform.transaction(async (tx) => {
      await lockAccountById(tx, account.id);
      await setAccountMfa(tx, account.id, {
        mfaEnabled: false,
        totpSecret: sealed,
      });
      await replaceMfaRecoveryCodes(
        tx,
        account.id,
        codes.map((c) => this.tokens.hashToken(normalizeRecoveryCode(c))),
      );
      await this.audit.append(tx, {
        action: "account.mfa.enrolled",
        actorId: account.id,
        actorType: "user",
        entityType: "account",
        entityId: account.id,
        changedFields: ["mfaEnabled", "totpSecret"],
        newValues: { mfaEnabled: false, totpSecret: sealed },
        ...auditMeta(meta),
      });
    });
    await this.auth.event(
      { eventType: "mfa-enroll", success: true, platformUserId: account.id },
      meta,
    );
    const emails = await this.platform.run((db) =>
      listAccountEmails(db, account.id),
    );
    return {
      otpauthUrl: otpauthUrl({
        issuer: this.issuer,
        account: emails.find((e) => e.kind === "primary")?.email ?? account.id,
        base32Secret: secret.base32,
      }),
      secret: secret.base32,
      recoveryCodes: codes,
    };
  }

  async confirm(
    principal: PlatformPrincipal,
    code: string,
    meta: RequestMeta,
  ): Promise<void> {
    const account = await this.requireAccount(principal.accountId);
    const secret = await this.loadSecret(account);
    if (secret === undefined || !verifyTotp(secret, code, Date.now())) {
      await this.auth.event(
        {
          eventType: "mfa-confirm",
          success: false,
          failureReason: "bad-code",
          platformUserId: account.id,
        },
        meta,
      );
      throw mfaFailed();
    }
    await this.platform.transaction(async (tx) => {
      await setAccountMfaEnabled(tx, account.id, true);
      await markPlatformSessionMfaVerified(
        tx,
        principal.platformSessionId,
        new Date(),
      );
      await this.audit.append(tx, {
        action: "account.mfa.enabled",
        actorId: account.id,
        actorType: "user",
        entityType: "account",
        entityId: account.id,
        changedFields: ["mfaEnabled"],
        previousValues: { mfaEnabled: false },
        newValues: { mfaEnabled: true },
        ...auditMeta(meta),
      });
    });
    await this.auth.event(
      { eventType: "mfa-confirm", success: true, platformUserId: account.id },
      meta,
    );
  }

  /** Disable — re-authentication: password AND a current factor. */
  async disable(
    principal: PlatformPrincipal,
    input: { password: string; code?: string; recoveryCode?: string },
    meta: RequestMeta,
  ): Promise<void> {
    const account = await this.requireAccount(principal.accountId);
    const passwordOk =
      account.passwordHash !== null &&
      (await this.credentials.verifyPassword(
        account.passwordHash,
        input.password,
      ));
    if (!passwordOk) throw invalidCredentials();
    if (
      !account.mfaEnabled ||
      !(await this.verifyFactor(account, input, meta))
    ) {
      await this.auth.event(
        {
          eventType: "mfa-disable",
          success: false,
          failureReason: "bad-code",
          platformUserId: account.id,
        },
        meta,
      );
      throw mfaFailed();
    }
    await this.platform.transaction(async (tx) => {
      await setAccountMfa(tx, account.id, {
        mfaEnabled: false,
        totpSecret: null,
      });
      await replaceMfaRecoveryCodes(tx, account.id, []);
      await this.audit.append(tx, {
        action: "account.mfa.disabled",
        actorId: account.id,
        actorType: "user",
        entityType: "account",
        entityId: account.id,
        changedFields: ["mfaEnabled", "totpSecret"],
        previousValues: { mfaEnabled: true },
        newValues: { mfaEnabled: false, totpSecret: null },
        ...auditMeta(meta),
      });
    });
    await this.auth.event(
      { eventType: "mfa-disable", success: true, platformUserId: account.id },
      meta,
    );
  }

  /** The login second step — challenge + factor → platform session. */
  async verifyChallenge(
    input: { challenge: string; code?: string; recoveryCode?: string },
    meta: RequestMeta,
  ): Promise<IssuedPlatformTokens> {
    let claims;
    try {
      claims = await this.tokens.verifyMfaChallenge(
        input.challenge,
        "mfa-challenge",
      );
    } catch {
      await this.auth.event(
        {
          eventType: "mfa-verify",
          success: false,
          failureReason: "bad-challenge",
        },
        meta,
      );
      throw unauthenticated("Invalid or expired MFA challenge");
    }
    const account = await this.platform.run((db) =>
      findAccountById(db, claims.sub),
    );
    if (
      account === undefined ||
      !account.mfaEnabled ||
      account.status !== "active"
    ) {
      await this.auth.event(
        {
          eventType: "mfa-verify",
          success: false,
          failureReason: "not-enabled",
          platformUserId: claims.sub,
        },
        meta,
      );
      throw unauthenticated("Invalid or expired MFA challenge");
    }
    // Credential-epoch check: the challenge is a stateless artifact of
    // authentication-in-progress authorized under the credential state
    // at mint time. A password change/reset or a completed sign-in email
    // change revokes every SESSION — the same state move must also kill
    // half-completed authentication, or a challenge minted under the old
    // credentials (with factor access) still completes into a fresh
    // session after the victim remediates. Step-up challenges need no
    // check here: they bind to a live platform session, which credential
    // revocation already kills.
    if (
      account.credentialsChangedAt !== null &&
      (claims.iatms ?? 0) <= account.credentialsChangedAt.getTime()
    ) {
      await this.auth.event(
        {
          eventType: "mfa-verify",
          success: false,
          failureReason: "credentials-changed",
          platformUserId: account.id,
        },
        meta,
      );
      throw unauthenticated("Invalid or expired MFA challenge");
    }
    if (!(await this.verifyFactor(account, input, meta))) {
      await this.auth.event(
        {
          eventType: "mfa-verify",
          success: false,
          failureReason: "bad-code",
          platformUserId: account.id,
        },
        meta,
      );
      throw mfaFailed();
    }
    const issued = await this.auth.issuePlatformSession(account, meta, {
      mfaVerifiedAt: new Date(),
    });
    await this.auth.event(
      { eventType: "mfa-verify", success: true, platformUserId: account.id },
      meta,
    );
    await this.auth.event(
      { eventType: "login", success: true, platformUserId: account.id },
      meta,
    );
    return issued;
  }

  /** The select-tenant step-up challenge for an existing session. */
  async stepUpChallenge(
    accountId: string,
    platformSessionId: string,
  ): Promise<{ mfaChallenge: string; mfaChallengeExpiresIn: number }> {
    return {
      mfaChallenge: await this.tokens.signMfaChallenge({
        sub: accountId,
        purpose: "mfa-step-up",
        psid: platformSessionId,
      }),
      mfaChallengeExpiresIn: MFA_CHALLENGE_TTL_SECONDS,
    };
  }

  /** Step-up: the CALLING platform session proves the factor and is
   *  marked MFA-verified; the challenge must name this session. */
  async stepUp(
    principal: PlatformPrincipal,
    input: { challenge: string; code?: string; recoveryCode?: string },
    meta: RequestMeta,
  ): Promise<void> {
    let claims;
    try {
      claims = await this.tokens.verifyMfaChallenge(
        input.challenge,
        "mfa-step-up",
      );
    } catch {
      throw unauthenticated("Invalid or expired MFA challenge");
    }
    if (
      claims.sub !== principal.accountId ||
      claims.psid !== principal.platformSessionId
    ) {
      throw unauthenticated("Invalid or expired MFA challenge");
    }
    const account = await this.requireAccount(principal.accountId);
    if (
      !account.mfaEnabled ||
      !(await this.verifyFactor(account, input, meta))
    ) {
      await this.auth.event(
        {
          eventType: "mfa-verify",
          success: false,
          failureReason: "step-up-bad-code",
          platformUserId: account.id,
        },
        meta,
      );
      throw mfaFailed();
    }
    await this.platform.run((db) =>
      markPlatformSessionMfaVerified(
        db,
        principal.platformSessionId,
        new Date(),
      ),
    );
    await this.auth.event(
      { eventType: "mfa-verify", success: true, platformUserId: account.id },
      meta,
    );
  }

  /**
   * Re-authentication factor check for sensitive self-service writes
   * (email/recovery changes) — TOTP, or a single-use recovery code. This
   * is deliberately a fresh proof: a session's existing mfaVerifiedAt
   * does not substitute for the factor prompt these operations require.
   *
   * Everything writes through the caller's tx: the recovery-code lookup,
   * consumption, and telemetry roll back when a write is rejected after
   * the factor proof (a conflicting address, a validation failure) — a
   * rejected edit must not burn a one-use code. The atomic conditional
   * UPDATE keeps the one-use guarantee under concurrent submissions: the
   * loser's consume matches zero rows.
   */
  async verifyReauthenticationFactorInTx(
    tx: PlatformTx,
    account: AccountRow,
    input: { code?: string; recoveryCode?: string },
    meta: RequestMeta,
  ): Promise<boolean> {
    if (input.code !== undefined) {
      const secret = await this.loadSecret(account, tx);
      return secret !== undefined && verifyTotp(secret, input.code, Date.now());
    }
    if (input.recoveryCode === undefined) return false;
    const hash = this.tokens.hashToken(
      normalizeRecoveryCode(input.recoveryCode),
    );
    const unused = await listUnusedMfaRecoveryCodes(tx, account.id);
    const match = unused.find((row) => row.codeHash === hash);
    const consumed =
      match !== undefined &&
      (await consumeMfaRecoveryCode(tx, match.id, new Date()));
    await insertAccountAuthEvent(tx, {
      eventType: "recovery-code",
      success: consumed,
      platformUserId: account.id,
      ...(consumed ? {} : { failureReason: "bad-code" }),
      ip: meta.ip ?? null,
      userAgent: meta.userAgent ?? null,
    });
    return consumed;
  }

  /** TOTP, or a single-use recovery code (consumed atomically). */
  private async verifyFactor(
    account: AccountRow,
    input: { code?: string; recoveryCode?: string },
    meta: RequestMeta,
  ): Promise<boolean> {
    if (input.code !== undefined) {
      const secret = await this.loadSecret(account);
      return secret !== undefined && verifyTotp(secret, input.code, Date.now());
    }
    if (input.recoveryCode === undefined) return false;
    const hash = this.tokens.hashToken(
      normalizeRecoveryCode(input.recoveryCode),
    );
    const unused = await this.platform.run((db) =>
      listUnusedMfaRecoveryCodes(db, account.id),
    );
    const match = unused.find((row) => row.codeHash === hash);
    const consumed =
      match !== undefined &&
      (await this.platform.run((db) =>
        consumeMfaRecoveryCode(db, match.id, new Date()),
      ));
    await this.auth.event(
      {
        eventType: "recovery-code",
        success: consumed,
        platformUserId: account.id,
        ...(consumed ? {} : { failureReason: "bad-code" }),
      },
      meta,
    );
    return consumed;
  }

  /** The sealed secret → key bytes; `undefined` = unreadable/absent.
   *  `db` threads the caller's transaction into the DEK key lookup so
   *  in-transaction verification never waits on a second pooled
   *  connection (the pool-starvation pattern). */
  private async loadSecret(
    account: AccountRow,
    db?: PlatformDb | PlatformTx,
  ): Promise<Buffer | undefined> {
    if (account.totpSecret === null) return undefined;
    try {
      return base32Decode(
        await this.dek.decryptField({
          purpose: "account-mfa",
          field: "platform_users.totp_secret",
          accountId: account.id,
          ciphertext: account.totpSecret,
          ...(db === undefined ? {} : { db }),
        }),
      );
    } catch (err) {
      if (
        err instanceof DekNotFoundError ||
        err instanceof FieldCipherError ||
        err instanceof KmsUnavailableError
      ) {
        return undefined;
      }
      throw err;
    }
  }

  private async requireAccount(accountId: string): Promise<AccountRow> {
    const account = await this.platform.run((db) =>
      findAccountById(db, accountId),
    );
    if (account === undefined || account.status !== "active") {
      throw unauthenticated("Session expired or revoked");
    }
    return account;
  }
}
