import { Inject, Injectable } from "@nestjs/common";

import {
  deleteAccountEmail,
  findAccountById,
  findAccountEmailByKind,
  findAccountEmailByNormalized,
  findAccountTokenByHash,
  insertAccountEmail,
  insertAccountToken,
  isUniqueViolation,
  listAccountTokens,
  lockAccountById,
  lockAccountTokenByHash,
  markAccountToken,
  revokePendingAccountTokens,
  revokePlatformSessionsForAccount,
  updateAccountEmailAddress,
  type AccountRow,
  type PlatformDb,
  type PlatformExecutor,
  type PlatformTx,
} from "@myofficehrm/db-catalog";

import { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import { CredentialsService } from "../../shared/auth/credentials.service.js";
import {
  invalidCredentials,
  invalidUserToken,
  mfaFailed,
  unauthenticated,
  userExists,
  validationFailed,
} from "../../shared/auth/errors.js";
import { AUTH_MAILER, type AuthMailer } from "../../shared/auth/mailer.js";
import { normalizeEmail } from "../../shared/auth/password-policy.js";
import type { PlatformPrincipal } from "../../shared/auth/principal.js";
import { auditMeta, type RequestMeta } from "../../shared/auth/request-meta.js";
import { PlatformAuditWriter } from "../audit/platform-audit-writer.js";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";
import { AccountAuthService } from "./account-auth.service.js";
import { AccountMfaService } from "./account-mfa.service.js";
import { AccountTokenService } from "./account-token.service.js";

const EMAIL_CHANGE_TTL_HOURS = 24;
const EMAIL_CHANGE_REVOKE_TTL_DAYS = 7;

type ReauthenticationInput = {
  password: string;
  code?: string;
  recoveryCode?: string;
};

type ReauthenticationEvent =
  "email-change-request" | "recovery-email-add" | "recovery-email-remove";

/**
 * Account email self-service (adr/0008 "Email change and account
 * recovery", spec 07 §1) — primary-address change/verification/revoke and
 * recovery-address management on the catalog Account.
 *
 * Security invariants:
 *
 * - Every management write re-authenticates the caller with the current
 *   password, plus a fresh TOTP/recovery-code proof when the Account is
 *   MFA-enrolled. The session's existing `mfaVerifiedAt` is deliberately
 *   not a substitute.
 * - `account_emails.normalized_email` is ONE global namespace. A new
 *   primary or recovery address is rejected when any row — primary or
 *   recovery, own or another Account's — already uses it (the row being
 *   replaced is the only recovery exception).
 * - Primary change is two-token: `emailChange` verifies the NEW address;
 *   `emailChangeRevoke` (7-day TTL) notifies the OLD address with the
 *   attacker-remediation "not me" link. Re-issue revokes older pending
 *   tokens of each type.
 * - Confirm/revoke mutate the primary row in one platform transaction
 *   that locks the token and Account, re-validates the state, writes the
 *   audit row, and consumes the token. Revoke also revokes every platform
 *   session with `credential-change` semantics so tenant sessions die via
 *   the guard's psid check.
 * - Recovery rows start UNVERIFIED. Password reset already resolves only
 *   verified primary/recovery rows, so an unverified recovery row is inert
 *   without a second code path.
 */
@Injectable()
export class AccountEmailService {
  constructor(
    @Inject(PLATFORM_EXECUTOR) private readonly platform: PlatformExecutor,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
    @Inject(CredentialsService)
    private readonly credentials: CredentialsService,
    @Inject(AccountMfaService) private readonly mfa: AccountMfaService,
    @Inject(AccountAuthService) private readonly auth: AccountAuthService,
    @Inject(AccountTokenService)
    private readonly accountTokens: AccountTokenService,
    @Inject(PlatformAuditWriter) private readonly audit: PlatformAuditWriter,
    @Inject(AUTH_MAILER) private readonly mailer: AuthMailer,
  ) {}

  /** `POST /auth/email/change/request` — platform-authenticated. */
  async requestEmailChange(
    principal: PlatformPrincipal,
    input: ReauthenticationInput & { newEmail: string },
    meta: RequestMeta,
  ): Promise<void> {
    const account = await this.requireAccount(principal.accountId);
    await this.reauthenticate(account, input, meta, "email-change-request");

    const normalized = normalizeEmail(input.newEmail);
    const changeToken = this.tokens.mintOpaqueToken();
    const revokeToken = this.tokens.mintOpaqueToken();
    const now = new Date();
    let oldEmail: string;
    try {
      oldEmail = await this.platform.transaction(async (tx) => {
        const locked = await lockAccountById(tx, account.id);
        if (locked === undefined || locked.status !== "active") {
          throw unauthenticated("Session expired or revoked");
        }
        const primary = await findAccountEmailByKind(tx, account.id, "primary");
        if (primary === undefined) {
          throw unauthenticated("Session expired or revoked");
        }
        if (primary.normalizedEmail === normalized) {
          throw validationFailed([
            {
              path: "newEmail",
              message: "The new address must differ from the current one",
            },
          ]);
        }
        await this.assertAddressAvailable(tx, normalized);

        await revokePendingAccountTokens(tx, account.id, "emailChange", now);
        await revokePendingAccountTokens(
          tx,
          account.id,
          "emailChangeRevoke",
          now,
        );
        await insertAccountToken(tx, {
          platformUserId: account.id,
          type: "emailChange",
          targetEmail: normalized,
          tokenHash: this.tokens.hashToken(changeToken),
          expiresAt: new Date(
            now.getTime() + EMAIL_CHANGE_TTL_HOURS * 3_600_000,
          ),
        });
        await insertAccountToken(tx, {
          platformUserId: account.id,
          type: "emailChangeRevoke",
          targetEmail: primary.normalizedEmail,
          tokenHash: this.tokens.hashToken(revokeToken),
          expiresAt: new Date(
            now.getTime() + EMAIL_CHANGE_REVOKE_TTL_DAYS * 86_400_000,
          ),
        });
        await this.audit.append(tx, {
          action: "account.email.change-requested",
          actorId: account.id,
          actorType: "user",
          entityType: "account",
          entityId: account.id,
          changedFields: ["email"],
          // Payloads carry NO raw addresses — platform_audit_logs is
          // erasure-exempt and never scrubbed, so the forensic row holds
          // structural metadata only (the account.email.verified pattern).
          newValues: { kind: "primary", changePending: true },
          ...auditMeta(meta),
        });
        return primary.normalizedEmail;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw userExists();
      throw error;
    }

    await this.mailer.sendAuthToken({
      to: normalized,
      type: "emailChange",
      token: changeToken,
      userId: account.id,
    });
    await this.mailer.sendAuthToken({
      to: oldEmail,
      type: "emailChangeNotice",
      token: revokeToken,
      userId: account.id,
    });
    await this.auth.event(
      {
        eventType: "email-change-request",
        success: true,
        platformUserId: account.id,
      },
      meta,
    );
  }

  /** `POST /auth/email/change/confirm` — public, token-carrying. */
  async confirmEmailChange(token: string, meta: RequestMeta): Promise<void> {
    const hash = this.tokens.hashToken(token);
    type Outcome =
      { ok: true; accountId: string } | { ok: false; reason: string };
    let outcome: Outcome;
    try {
      outcome = await this.platform.transaction(
        async (tx): Promise<Outcome> => {
          const row = await lockAccountTokenByHash(tx, hash);
          if (
            row === undefined ||
            row.type !== "emailChange" ||
            row.status !== "pending" ||
            row.targetEmail === null
          ) {
            return { ok: false, reason: "invalid" };
          }
          const now = new Date();
          if (row.expiresAt.getTime() <= now.getTime()) {
            await markAccountToken(tx, row.id, { status: "expired" });
            return { ok: false, reason: "expired" };
          }
          const account = await lockAccountById(tx, row.platformUserId);
          if (account === undefined || account.status !== "active") {
            return { ok: false, reason: "account-unavailable" };
          }
          const primary = await findAccountEmailByKind(
            tx,
            account.id,
            "primary",
          );
          if (
            primary === undefined ||
            primary.normalizedEmail === row.targetEmail
          ) {
            return { ok: false, reason: "state-changed" };
          }
          const conflict = await findAccountEmailByNormalized(
            tx,
            row.targetEmail,
          );
          if (conflict !== undefined) {
            // The address became occupied after issuance. This token can never
            // honestly complete now — revoke it so a later release of the
            // address cannot resurrect the link.
            await markAccountToken(tx, row.id, {
              status: "revoked",
              usedAt: now,
            });
            return { ok: false, reason: "target-unavailable" };
          }

          const updated = await updateAccountEmailAddress(tx, primary.id, {
            email: row.targetEmail,
            normalizedEmail: row.targetEmail,
            verifiedAt: now,
          });
          if (updated === undefined) {
            return { ok: false, reason: "state-changed" };
          }
          await markAccountToken(tx, row.id, { status: "used", usedAt: now });
          await this.audit.append(tx, {
            action: "account.email.changed",
            actorId: account.id,
            actorType: "user",
            entityType: "account",
            entityId: account.id,
            changedFields: ["email", "normalizedEmail", "verifiedAt"],
            newValues: { kind: "primary", verifiedAt: updated.verifiedAt },
            ...auditMeta(meta),
          });
          return { ok: true, accountId: account.id };
        },
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw invalidUserToken();
      throw error;
    }
    if (!outcome.ok) throw invalidUserToken();
    await this.auth.event(
      {
        eventType: "email-change",
        success: true,
        platformUserId: outcome.accountId,
      },
      meta,
    );
  }

  /**
   * `POST /auth/email/change/revoke` — public, token-carrying, constant
   * shape. Unknown/consumed/expired/unactionable tokens all end as the same
   * `{ ok: true }` answer; only a live token that actually reverts the row
   * writes telemetry/audit.
   */
  async revokeEmailChange(token: string, meta: RequestMeta): Promise<void> {
    const hash = this.tokens.hashToken(token);
    type Outcome =
      | { acted: true; accountId: string }
      | { acted: false; reason: string; accountId?: string };
    let outcome: Outcome;
    try {
      outcome = await this.platform.transaction(
        async (tx): Promise<Outcome> => {
          const row = await lockAccountTokenByHash(tx, hash);
          if (
            row === undefined ||
            row.type !== "emailChangeRevoke" ||
            row.status !== "pending" ||
            row.targetEmail === null
          ) {
            return { acted: false, reason: "invalid" };
          }
          const now = new Date();
          if (row.expiresAt.getTime() <= now.getTime()) {
            await markAccountToken(tx, row.id, { status: "expired" });
            return { acted: false, reason: "expired" };
          }
          const account = await lockAccountById(tx, row.platformUserId);
          if (account === undefined || account.status === "deleted") {
            return { acted: false, reason: "account-unavailable" };
          }
          const primary = await findAccountEmailByKind(
            tx,
            account.id,
            "primary",
          );
          if (primary === undefined) {
            return { acted: false, reason: "state-changed" };
          }
          const conflict = await findAccountEmailByNormalized(
            tx,
            row.targetEmail,
          );
          if (conflict !== undefined && conflict.id !== primary.id) {
            await markAccountToken(tx, row.id, {
              status: "revoked",
              usedAt: now,
            });
            return {
              acted: false,
              reason: "target-unavailable",
              accountId: account.id,
            };
          }

          let restored = primary;
          if (primary.normalizedEmail !== row.targetEmail) {
            const updated = await updateAccountEmailAddress(tx, primary.id, {
              email: row.targetEmail,
              normalizedEmail: row.targetEmail,
              verifiedAt: now,
            });
            if (updated === undefined) {
              return { acted: false, reason: "state-changed" };
            }
            restored = updated;
          }
          const sessionsRevoked = await revokePlatformSessionsForAccount(
            tx,
            account.id,
            "credential-change",
            now,
          );
          // Confirm is PUBLIC — it needs only the token. A pending
          // verification link the attacker controls would survive the
          // session wipe and re-apply the change afterwards, so every
          // pending emailChange token dies with the revocation.
          await revokePendingAccountTokens(tx, account.id, "emailChange", now);
          await markAccountToken(tx, row.id, { status: "used", usedAt: now });
          await this.audit.append(tx, {
            action: "account.email.revoked",
            actorId: account.id,
            actorType: "user",
            entityType: "account",
            entityId: account.id,
            changedFields: ["email", "normalizedEmail", "verifiedAt"],
            newValues: {
              kind: "primary",
              verifiedAt: restored.verifiedAt,
              platformSessionsRevoked: sessionsRevoked,
            },
            ...auditMeta(meta),
          });
          return { acted: true, accountId: account.id };
        },
      );
    } catch (error) {
      // A cross-account unique race loses silently by design — the response
      // shape must not disclose whether the token or address state exists.
      // The chain-head advisory lock serializes audit seq assignment, so a
      // 23505 here is the address-conflict race in practice; the telemetry
      // re-read is best-effort and never affects the response.
      if (isUniqueViolation(error)) {
        const lost = await this.platform
          .run((db) => findAccountTokenByHash(db, hash))
          .catch(() => undefined);
        if (lost !== undefined && lost.type === "emailChangeRevoke") {
          await this.remediationConflictEvent(lost.platformUserId, meta);
        }
        return;
      }
      throw error;
    }
    if (!outcome.acted) {
      // A live revoke token whose remediation is blocked because the old
      // address is already taken is a security-relevant failure — unlike
      // noise outcomes (unknown/consumed/expired links) it earns telemetry,
      // best-effort so it can never break the constant shape.
      if (
        outcome.reason === "target-unavailable" &&
        outcome.accountId !== undefined
      ) {
        await this.remediationConflictEvent(outcome.accountId, meta);
      }
      return;
    }
    await this.auth.event(
      {
        eventType: "email-change-revoke",
        success: true,
        platformUserId: outcome.accountId,
      },
      meta,
    );
  }

  /** `POST /auth/recovery-email` — add or replace, starting unverified. */
  async setRecoveryEmail(
    principal: PlatformPrincipal,
    input: ReauthenticationInput & { email: string },
    meta: RequestMeta,
  ): Promise<void> {
    const account = await this.requireAccount(principal.accountId);
    await this.reauthenticate(account, input, meta, "recovery-email-add");

    const display = input.email.trim();
    const normalized = normalizeEmail(input.email);
    let primaryEmail: string;
    try {
      primaryEmail = await this.platform.transaction(async (tx) => {
        const locked = await lockAccountById(tx, account.id);
        if (locked === undefined || locked.status !== "active") {
          throw unauthenticated("Session expired or revoked");
        }
        const primary = await findAccountEmailByKind(tx, account.id, "primary");
        if (primary === undefined) {
          throw unauthenticated("Session expired or revoked");
        }
        const conflict = await findAccountEmailByNormalized(tx, normalized);
        const replacingSameRow =
          conflict !== undefined &&
          conflict.platformUserId === account.id &&
          conflict.kind === "recovery";
        if (conflict !== undefined && !replacingSameRow) throw userExists();

        const existing = await findAccountEmailByKind(
          tx,
          account.id,
          "recovery",
        );
        if (existing !== undefined) await deleteAccountEmail(tx, existing.id);
        await insertAccountEmail(tx, {
          platformUserId: account.id,
          email: display,
          normalizedEmail: normalized,
          kind: "recovery",
          verifiedAt: null,
        });
        await this.audit.append(tx, {
          action: "account.recovery.added",
          actorId: account.id,
          actorType: "user",
          entityType: "account",
          entityId: account.id,
          changedFields: ["recoveryEmail"],
          previousValues: { recoveryConfigured: existing !== undefined },
          newValues: { kind: "recovery", verifiedAt: null },
          ...auditMeta(meta),
        });
        return primary.email;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw userExists();
      throw error;
    }

    // Verification rides the ordinary emailVerify consumer — it resolves any
    // address row, primary or recovery. Re-issue semantics revoke the older
    // verification links, including links for the replaced recovery row.
    await this.accountTokens.issueEmailVerification(account.id, normalized);
    await this.mailer.sendAuthToken({
      to: primaryEmail,
      type: "recoveryEmailNotice",
      userId: account.id,
    });
    await this.auth.event(
      {
        eventType: "recovery-email-add",
        success: true,
        platformUserId: account.id,
      },
      meta,
    );
  }

  /** `POST /auth/recovery-email/remove` — re-authenticated removal. */
  async removeRecoveryEmail(
    principal: PlatformPrincipal,
    input: ReauthenticationInput,
    meta: RequestMeta,
  ): Promise<void> {
    const account = await this.requireAccount(principal.accountId);
    await this.reauthenticate(account, input, meta, "recovery-email-remove");

    const result = await this.platform.transaction(async (tx) => {
      const locked = await lockAccountById(tx, account.id);
      if (locked === undefined || locked.status !== "active") {
        throw unauthenticated("Session expired or revoked");
      }
      const primary = await findAccountEmailByKind(tx, account.id, "primary");
      const existing = await findAccountEmailByKind(tx, account.id, "recovery");
      if (primary === undefined || existing === undefined) {
        return { removed: false as const, primaryEmail: primary?.email ?? "" };
      }
      await deleteAccountEmail(tx, existing.id);
      // Verification links minted for the removed row must not become live
      // again if the same address is re-added inside their TTL.
      const verifyTokens = await listAccountTokens(
        tx,
        account.id,
        "emailVerify",
      );
      const now = new Date();
      for (const row of verifyTokens) {
        if (
          row.status === "pending" &&
          row.targetEmail === existing.normalizedEmail
        ) {
          await markAccountToken(tx, row.id, {
            status: "revoked",
            usedAt: now,
          });
        }
      }
      await this.audit.append(tx, {
        action: "account.recovery.removed",
        actorId: account.id,
        actorType: "user",
        entityType: "account",
        entityId: account.id,
        changedFields: ["recoveryEmail"],
        previousValues: { recoveryConfigured: true },
        newValues: { recoveryConfigured: false },
        ...auditMeta(meta),
      });
      return { removed: true as const, primaryEmail: primary.email };
    });

    if (result.removed) {
      await this.mailer.sendAuthToken({
        to: result.primaryEmail,
        type: "recoveryEmailNotice",
        userId: account.id,
      });
    }
    await this.auth.event(
      {
        eventType: "recovery-email-remove",
        success: true,
        platformUserId: account.id,
      },
      meta,
    );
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

  /** Password first, then a fresh MFA proof when enrolled. Failures are
   *  telemetry under the operation's event type; the public error shape is
   *  the existing invalid-credentials / MFA pair. */
  private async reauthenticate(
    account: AccountRow,
    input: ReauthenticationInput,
    meta: RequestMeta,
    eventType: ReauthenticationEvent,
  ): Promise<void> {
    const passwordOk =
      account.passwordHash !== null &&
      (await this.credentials.verifyPassword(
        account.passwordHash,
        input.password,
      ));
    if (!passwordOk) {
      await this.auth.event(
        {
          eventType,
          success: false,
          failureReason: "bad-credentials",
          platformUserId: account.id,
        },
        meta,
      );
      throw invalidCredentials();
    }
    if (!account.mfaEnabled) return;
    const factorOk = await this.mfa.verifyReauthenticationFactor(
      account,
      {
        ...(input.code === undefined ? {} : { code: input.code }),
        ...(input.recoveryCode === undefined
          ? {}
          : { recoveryCode: input.recoveryCode }),
      },
      meta,
    );
    if (!factorOk) {
      await this.auth.event(
        {
          eventType,
          success: false,
          failureReason: "bad-code",
          platformUserId: account.id,
        },
        meta,
      );
      throw mfaFailed();
    }
  }

  /** Best-effort telemetry for a genuinely-failed "not me" remediation —
   *  swallows its own errors so the constant-shape contract never breaks. */
  private async remediationConflictEvent(
    accountId: string,
    meta: RequestMeta,
  ): Promise<void> {
    try {
      await this.auth.event(
        {
          eventType: "email-change-revoke",
          success: false,
          failureReason: "target-conflict",
          platformUserId: accountId,
        },
        meta,
      );
    } catch {
      // Telemetry must never break the constant-shape response.
    }
  }

  private async assertAddressAvailable(
    db: PlatformDb | PlatformTx,
    normalizedEmail: string,
  ): Promise<void> {
    const conflict = await findAccountEmailByNormalized(db, normalizedEmail);
    if (conflict !== undefined) throw userExists();
  }
}
