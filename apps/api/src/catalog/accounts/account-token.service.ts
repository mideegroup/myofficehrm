import { Inject, Injectable } from "@nestjs/common";

import {
  deleteAccountEmail,
  findAccountById,
  findAccountByVerifiedEmail,
  findAccountTokenByHash,
  findAccountEmailByNormalized,
  insertAccountEmail,
  insertAccountToken,
  listAccountEmails,
  listAccountTokens,
  lockAccountById,
  lockAccountTokenByHash,
  markAccountEmailVerified,
  markAccountToken,
  revokePendingAccountTokensForTarget,
  type AccountRow,
  type AccountTokenType,
  type PlatformExecutor,
} from "@myofficehrm/db-catalog";

import { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import { invalidUserToken } from "../../shared/auth/errors.js";
import { AUTH_MAILER, type AuthMailer } from "../../shared/auth/mailer.js";
import { normalizeEmail } from "../../shared/auth/password-policy.js";
import type { PlatformPrincipal } from "../../shared/auth/principal.js";
import { auditMeta, type RequestMeta } from "../../shared/auth/request-meta.js";
import { PlatformAuditWriter } from "../audit/platform-audit-writer.js";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";
import { AccountAuthService } from "./account-auth.service.js";

const RESET_TTL_MINUTES = 30;
const VERIFY_TTL_HOURS = 24;

/** Credential recovery never widens lifecycle state: active stays active,
 *  invited stays invited, and disabled/deleted stay closed. */
function isPasswordResettable(account: AccountRow): boolean {
  return account.status === "active" || account.status === "invited";
}

/**
 * Account tokens (adr/0008, spec 03 §2 AccountToken) — password reset
 * and email verification on the catalog Account (the tenant invite
 * stays tenant-side). Raw tokens are 32-byte random, sha256 at rest,
 * single-use `pending → used | revoked | expired`; delivery exits
 * through `AUTH_MAILER`.
 *
 * Password reset is delivered ONLY to the VERIFIED sign-in (primary)
 * address — strict sign-in-email-only self-service: a verified recovery
 * address never receives a normal reset (recovery-address-based recovery
 * is a separate future workflow — adr/0008, V1 gate). Completing a reset
 * revokes every platform session and never disables MFA. ACTIVE and
 * INVITED Accounts are resettable; the reset preserves `invited` status,
 * so credential recovery never becomes sign-in capability before a valid
 * invitation links and activates the Account. The request is oracle-free:
 * an unknown/unverified address answers `ok` like a known one. The
 * operator seam ({@link mintPasswordResetForOperator}) is the deliberate
 * exception to strict-primary RESOLUTION — a trusted operator may locate
 * the Account by any verified address, and nothing is ever delivered to
 * it: the raw token answers the operator alone.
 */
@Injectable()
export class AccountTokenService {
  constructor(
    @Inject(PLATFORM_EXECUTOR) private readonly platform: PlatformExecutor,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
    @Inject(AccountAuthService) private readonly auth: AccountAuthService,
    @Inject(PlatformAuditWriter) private readonly audit: PlatformAuditWriter,
    @Inject(AUTH_MAILER) private readonly mailer: AuthMailer,
  ) {}

  /** `POST /auth/password-reset/request` — public, oracle-free. */
  async requestPasswordReset(email: string, meta: RequestMeta): Promise<void> {
    const normalized = normalizeEmail(email);
    // Strict sign-in-email-only: a normal password reset never routes
    // through a verified recovery address — recovery-address-based
    // recovery is a separate workflow (docs/adr/0008, V1 gate).
    const found = await this.platform.run((db) =>
      findAccountByVerifiedEmail(db, normalized, { kind: "primary" }),
    );
    if (found === undefined || !isPasswordResettable(found.account)) {
      await this.auth.event(
        {
          eventType: "password-reset-request",
          success: false,
          failureReason:
            found === undefined
              ? "unverified-or-unknown"
              : "account-not-active",
          ...(found === undefined
            ? { emailAttempted: normalized }
            : { platformUserId: found.account.id }),
        },
        meta,
      );
      return; // same response — no enumeration
    }
    await this.issue(
      found.account.id,
      "passwordReset",
      found.email.normalizedEmail,
      {
        ttlMs: RESET_TTL_MINUTES * 60_000,
      },
    );
    await this.auth.event(
      {
        eventType: "password-reset-request",
        success: true,
        platformUserId: found.account.id,
      },
      meta,
    );
  }

  /**
   * Consume a reset token: the target address must STILL be a verified
   * address of the Account, the new password passes the platform policy,
   * then ONE platform tx sets the credential, revokes every platform
   * session (`credential-change` — every tenant session dies via psid),
   * consumes the token, and audits. MFA and Account status are untouched —
   * in particular, an INVITED Account recovers its credential without
   * becoming sign-in capable.
   */
  async resetPassword(
    input: { token: string; newPassword: string },
    meta: RequestMeta,
  ): Promise<void> {
    const hash = this.tokens.hashToken(input.token);
    // Unlocked pre-read — garbage rejection only; the commit unit
    // re-locks and revalidates under the Account row lock.
    const peek = await this.platform.run((db) =>
      findAccountTokenByHash(db, hash),
    );
    if (
      peek === undefined ||
      peek.type !== "passwordReset" ||
      peek.status !== "pending"
    ) {
      throw invalidUserToken();
    }
    if (peek.expiresAt.getTime() <= Date.now()) {
      await this.platform.run((db) =>
        markAccountToken(db, peek.id, { status: "expired" }),
      );
      throw invalidUserToken();
    }
    const account = await this.platform.run((db) =>
      findAccountById(db, peek.platformUserId),
    );
    const targetEmail = peek.targetEmail;
    if (
      account === undefined ||
      !isPasswordResettable(account) ||
      targetEmail === null ||
      !(await this.auth.isVerifiedAddressOf(account.id, targetEmail))
    ) {
      throw invalidUserToken();
    }
    const newHash = await this.auth.assertAndHash(account, input.newPassword);
    await this.platform.transaction(async (tx) => {
      // Account lock FIRST, then the token row — the catalog lock ordering
      // (account-email.service.ts header): token-first here would deadlock
      // against the email-change confirm/revoke consumers.
      const lockedAccount = await lockAccountById(tx, account.id);
      const token = await lockAccountTokenByHash(tx, hash);
      if (token === undefined || token.status !== "pending") {
        throw invalidUserToken();
      }
      // Re-lock and re-validate in the commit unit: a concurrent erase must
      // not receive a fresh credential, and a concurrent activation/race must
      // not let this write resurrect or alter an unexpected Account state.
      // `applyCredential` never writes `status`, so a still-invited Account
      // remains invited through the reset.
      const target = await findAccountEmailByNormalized(tx, targetEmail);
      if (
        lockedAccount === undefined ||
        !isPasswordResettable(lockedAccount) ||
        target === undefined ||
        target.platformUserId !== account.id ||
        target.verifiedAt === null
      ) {
        throw invalidUserToken();
      }
      // The consuming token is marked used FIRST: applyCredential
      // retires every other pending reset link (and the pending
      // email-change verifications) authorized inside the compromise
      // window, and the sweep must not catch this one on the way.
      await markAccountToken(tx, token.id, {
        status: "used",
        usedAt: new Date(),
      });
      await this.auth.applyCredential(
        tx,
        lockedAccount,
        newHash,
        input.newPassword,
        meta,
        {
          action: "account.password.reset",
        },
      );
    });
    await this.auth.event(
      {
        eventType: "password-reset",
        success: true,
        platformUserId: account.id,
      },
      meta,
    );
  }

  /**
   * Re-send verification for the Account's unverified addresses — and
   * for a STAGED recovery replacement, whose target matches no row by
   * construction. Re-issuing is target-scoped: refreshing one link never
   * burns another address's live verification.
   */
  async requestEmailVerify(
    principal: PlatformPrincipal,
    meta: RequestMeta,
  ): Promise<void> {
    const [emails, verifyTokens] = await this.platform.run(async (db) => {
      const rows = await listAccountEmails(db, principal.accountId);
      const tokens = await listAccountTokens(
        db,
        principal.accountId,
        "emailVerify",
      );
      return [rows, tokens] as const;
    });
    const rowTargets = new Set(emails.map((e) => e.normalizedEmail));
    const targets = new Set(
      emails.filter((e) => e.verifiedAt === null).map((e) => e.normalizedEmail),
    );
    for (const token of verifyTokens) {
      if (
        token.status === "pending" &&
        token.targetEmail !== null &&
        !rowTargets.has(token.targetEmail)
      ) {
        targets.add(token.targetEmail);
      }
    }
    for (const target of targets) {
      await this.issue(principal.accountId, "emailVerify", target, {
        ttlMs: VERIFY_TTL_HOURS * 3_600_000,
      });
    }
    await this.auth.event(
      {
        eventType: "email-verify-request",
        success: true,
        platformUserId: principal.accountId,
      },
      meta,
    );
  }

  /**
   * Consume a verification token — stamps the address `verified_at`.
   *
   * Two shapes share the `emailVerify` type:
   * - a token whose target matches an EXISTING row verifies it in place
   *   (first verification of a primary or a directly-added recovery row);
   * - a token whose target matches NO row is a STAGED recovery
   *   replacement (setRecoveryEmail never disturbs a working verified
   *   row): consuming it atomically swaps the recovery row for the new
   *   address, already verified. The swap re-validates the global
   *   namespace and requires a recovery row to still exist — removal
   *   wins over a stale staged link.
   *
   * Lock ordering follows the catalog discipline — Account row first,
   * then the token row — so this consumer cannot deadlock against the
   * email-change confirm/revoke consumers.
   */
  async verifyEmail(token: string, meta: RequestMeta): Promise<void> {
    const hash = this.tokens.hashToken(token);
    // Unlocked pre-read — Account-id discovery + garbage rejection only.
    const peek = await this.platform.run((db) =>
      findAccountTokenByHash(db, hash),
    );
    if (peek === undefined || peek.type !== "emailVerify") {
      throw invalidUserToken();
    }
    const accountId = await this.platform.transaction(async (tx) => {
      const account = await lockAccountById(tx, peek.platformUserId);
      if (account === undefined || account.status === "deleted") {
        throw invalidUserToken();
      }
      const row = await lockAccountTokenByHash(tx, hash);
      if (
        row === undefined ||
        row.type !== "emailVerify" ||
        row.status !== "pending" ||
        row.targetEmail === null
      ) {
        throw invalidUserToken();
      }
      const now = new Date();
      if (row.expiresAt.getTime() <= now.getTime()) {
        await markAccountToken(tx, row.id, { status: "expired" });
        return undefined;
      }
      const emails = await listAccountEmails(tx, account.id);
      const email = emails.find((e) => e.normalizedEmail === row.targetEmail);
      if (email !== undefined) {
        await markAccountEmailVerified(tx, email.id, now);
        await markAccountToken(tx, row.id, { status: "used", usedAt: now });
        await this.audit.append(tx, {
          action: "account.email.verified",
          actorId: row.platformUserId,
          actorType: "user",
          entityType: "account",
          entityId: row.platformUserId,
          changedFields: ["verifiedAt"],
          newValues: { kind: email.kind, verifiedAt: now },
          ...auditMeta(meta),
        });
        return row.platformUserId;
      }

      // No row carries the target — a staged recovery replacement.
      // A failure here RETIRES the link and then answers with the
      // expiration sentinel: throwing inside the transaction would roll
      // the revocation back, leaving a link live that can complete once
      // the blocking state clears — the error must be raised after the
      // commit, exactly like the expired-token path.
      const recovery = emails.find((e) => e.kind === "recovery");
      if (recovery === undefined) {
        // The recovery row was removed after staging — removal intent
        // wins; the stale link dies instead of recreating the row.
        await markAccountToken(tx, row.id, { status: "revoked", usedAt: now });
        return undefined;
      }
      const conflict = await findAccountEmailByNormalized(tx, row.targetEmail);
      if (conflict !== undefined) {
        // Another Account occupied the address after staging — this link
        // can never honestly complete, so it dies rather than lying in
        // wait for the address to be released.
        await markAccountToken(tx, row.id, { status: "revoked", usedAt: now });
        return undefined;
      }
      await deleteAccountEmail(tx, recovery.id);
      await insertAccountEmail(tx, {
        platformUserId: account.id,
        email: row.targetEmail,
        normalizedEmail: row.targetEmail,
        kind: "recovery",
        verifiedAt: now,
      });
      await markAccountToken(tx, row.id, { status: "used", usedAt: now });
      await this.audit.append(tx, {
        action: "account.recovery.replaced",
        actorId: row.platformUserId,
        actorType: "user",
        entityType: "account",
        entityId: row.platformUserId,
        changedFields: ["recoveryEmail"],
        newValues: { kind: "recovery", verifiedAt: now, staged: true },
        ...auditMeta(meta),
      });
      return row.platformUserId;
    });
    if (accountId === undefined) throw invalidUserToken();
    await this.auth.event(
      { eventType: "email-verify", success: true, platformUserId: accountId },
      meta,
    );
  }

  /**
   * The operator path (`invite.js reset`) — mints a reset token for the
   * Account behind a VERIFIED address and returns the raw value to the
   * operator (no enumeration concern: it answers the operator).
   * `undefined` = no active/invited Account owns a verified address.
   * Resolution is deliberately kind-less — the operator may locate the
   * Account by ANY verified address (primary or recovery): nothing is
   * ever delivered to it (`deliver: false`), so no access accrues to
   * that mailbox. This is the admin-assisted shape the strict
   * sign-in-only doctrine exempts — the primary-only rule governs the
   * public self-service form, not the trusted operator channel.
   */
  async mintPasswordResetForOperator(
    email: string,
  ): Promise<
    { token: string; expiresAt: Date; accountId: string } | undefined
  > {
    const normalized = normalizeEmail(email);
    const found = await this.platform.run((db) =>
      findAccountByVerifiedEmail(db, normalized),
    );
    if (found === undefined || !isPasswordResettable(found.account)) {
      return undefined;
    }
    const expiresAt = new Date(Date.now() + RESET_TTL_MINUTES * 60_000);
    const token = await this.issue(
      found.account.id,
      "passwordReset",
      found.email.normalizedEmail,
      { ttlMs: RESET_TTL_MINUTES * 60_000, deliver: false },
    );
    return { token, expiresAt, accountId: found.account.id };
  }

  /**
   * Issue + deliver a verification token for one address row (primary or
   * recovery). Recovery enrollment uses this after replacing the row; the
   * generic resend path uses {@link requestEmailVerify}.
   */
  async issueEmailVerification(
    accountId: string,
    target: string,
  ): Promise<void> {
    await this.issue(accountId, "emailVerify", target, {
      ttlMs: VERIFY_TTL_HOURS * 3_600_000,
    });
  }

  /** Mint + store + deliver one token (re-issue revokes older pending). */
  private async issue(
    accountId: string,
    type: AccountTokenType,
    target: string,
    opts: { ttlMs: number; deliver?: boolean },
  ): Promise<string> {
    const raw = this.tokens.mintOpaqueToken();
    await this.platform.transaction(async (tx) => {
      // Account lock FIRST — the catalog lock ordering. The re-issue
      // update below locks the existing token row and the insert needs a
      // key-share on the Account (foreign-key check); consumers like
      // resetPassword hold the account row lock while waiting on the same
      // token. Without this lock the two orderings invert — issuance
      // holds the token and waits on the account while confirmation
      // holds the account and waits on the token — and PostgreSQL aborts
      // one request with a deadlock error.
      await lockAccountById(tx, accountId);
      // Scoped to the TARGET: re-issuing verification for one address
      // must not burn a live verification link staged for another —
      // independent pending verifications coexist by design.
      await revokePendingAccountTokensForTarget(
        tx,
        accountId,
        type,
        target,
        new Date(),
      );
      await insertAccountToken(tx, {
        platformUserId: accountId,
        type,
        targetEmail: target,
        tokenHash: this.tokens.hashToken(raw),
        expiresAt: new Date(Date.now() + opts.ttlMs),
      });
    });
    if (opts.deliver !== false) {
      await this.mailer.sendAuthToken({
        to: target,
        type: type === "passwordReset" ? "passwordReset" : "emailVerify",
        token: raw,
        userId: accountId,
      });
    }
    return raw;
  }
}
