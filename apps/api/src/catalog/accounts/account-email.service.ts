import { Inject, Injectable } from "@nestjs/common";

import {
  deleteAccountEmail,
  findAccountEmailByKind,
  findAccountEmailByNormalized,
  findAccountTokenByHash,
  insertAccountAuthEvent,
  insertAccountEmail,
  insertAccountToken,
  isUniqueViolation,
  listAccountEmails,
  listAccountTokens,
  lockAccountById,
  lockAccountTokenByHash,
  markAccountToken,
  revokeNewerPendingAccountTokens,
  revokePendingAccountTokens,
  revokePlatformSessionsForAccount,
  updateAccountEmailAddress,
  updateAccountLoginState,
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
import {
  isLockedOut,
  normalizeEmail,
} from "../../shared/auth/password-policy.js";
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

/** Re-auth failure inside the write tx: the event commits (nothing else
 *  was written yet) and the error is thrown after commit. */
type ReauthResult = { ok: true } | { ok: false; error: unknown };

/**
 * Account email self-service (adr/0008 "Email change and account
 * recovery", spec 07 §1) — primary-address change/verification/revoke and
 * recovery-address management on the catalog Account.
 *
 * Security invariants:
 *
 * - **Lock ordering**: a transaction that needs both locks takes the
 *   ACCOUNT row lock FIRST, then token rows. Confirm/revoke discover the
 *   Account id through an unlocked pre-read (token rows are never
 *   deleted, so the id is stable), lock the Account, then lock and
 *   re-validate the token — the pre-read is advisory only. Without this
 *   ordering, overlapping confirm/revoke/re-issue hold different token
 *   rows while waiting on each other's Account lock and PostgreSQL
 *   deadlocks one of them.
 * - **Re-authentication happens INSIDE the write transaction** against
 *   the locked Account row: the password/MFA state being checked cannot
 *   change underneath the commit (a concurrent password change
 *   serializes on the same row lock). Recovery-code consumption writes
 *   through the tx too, so a write rejected afterwards (conflicting
 *   address, validation failure) rolls the consumption back — a rejected
 *   edit never burns a one-use code. Re-auth failure commits ONLY its
 *   telemetry event, never a mutation.
 * - Re-auth failures count toward the SAME account-wide soft lock as
 *   login failures (`failedLoginAttempts`/`lockedUntil`), and a live
 *   lock refuses re-authentication before any verification — the
 *   sensitive-write routes are not a password oracle outside the
 *   lockout. MFA-factor failures do not count: the factor is only
 *   reachable behind a correct password.
 * - `account_emails.normalized_email` is ONE global namespace. A new
 *   primary or recovery address is rejected when any row — primary or
 *   recovery, own or another Account's — already uses it (the row being
 *   replaced is the only recovery exception).
 * - Primary change is two-token: `emailChange` verifies the NEW address;
 *   `emailChangeRevoke` (7-day TTL) notifies the OLD address with the
 *   attacker-remediation "not me" link. Re-issue revokes older pending
 *   `emailChange` verification links only — a revoke token is the
 *   remediation contract for its own transition and dies ONLY by use or
 *   natural expiry. Otherwise an attacker who confirmed one change could
 *   burn the victim's live reversal link simply by requesting another.
 * - Confirm/revoke mutate the primary row in one platform transaction
 *   that locks Account then token, re-validates the state, writes the
 *   audit row, and consumes the token. Revoke also revokes every platform
 *   session with `credential-change` semantics so tenant sessions die via
 *   the guard's psid check — INCLUDING when the revert itself is blocked
 *   because the old address was re-taken (an unverified recovery row
 *   anywhere is enough to occupy it). That conflict path kills the
 *   attacker's access without reverting, and leaves the revoke token
 *   PENDING so the victim's remediation completes if the conflict
 *   resolves inside the token's lifetime.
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
    const normalized = normalizeEmail(input.newEmail);
    const changeToken = this.tokens.mintOpaqueToken();
    const revokeToken = this.tokens.mintOpaqueToken();
    const now = new Date();
    type Outcome =
      | { ok: true; oldEmail: string; accountId: string }
      | { ok: false; error: unknown };
    let outcome: Outcome;
    try {
      outcome = await this.platform.transaction(
        async (tx): Promise<Outcome> => {
          const account = await lockAccountById(tx, principal.accountId);
          if (account === undefined || account.status !== "active") {
            throw unauthenticated("Session expired or revoked");
          }
          const reauth = await this.reauthenticateInTx(
            tx,
            account,
            input,
            meta,
            "email-change-request",
          );
          if (!reauth.ok) return reauth;
          const primary = await findAccountEmailByKind(
            tx,
            account.id,
            "primary",
          );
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

          // Re-issue retires older pending VERIFICATION links of both
          // parties' in-flight changes — but never emailChangeRevoke:
          // the "not me" link is the remediation contract for its own
          // transition and survives re-issue until use or expiry.
          await revokePendingAccountTokens(tx, account.id, "emailChange", now);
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
          return {
            ok: true,
            oldEmail: primary.normalizedEmail,
            accountId: account.id,
          };
        },
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw userExists();
      throw error;
    }
    if (!outcome.ok) throw outcome.error;

    await this.mailer.sendAuthToken({
      to: normalized,
      type: "emailChange",
      token: changeToken,
      userId: outcome.accountId,
    });
    await this.mailer.sendAuthToken({
      to: outcome.oldEmail,
      type: "emailChangeNotice",
      token: revokeToken,
      userId: outcome.accountId,
    });
    await this.auth.event(
      {
        eventType: "email-change-request",
        success: true,
        platformUserId: outcome.accountId,
      },
      meta,
    );
  }

  /** `POST /auth/email/change/confirm` — public, token-carrying. */
  async confirmEmailChange(token: string, meta: RequestMeta): Promise<void> {
    const hash = this.tokens.hashToken(token);
    // Unlocked pre-read — Account-id discovery + garbage rejection only;
    // the authoritative validation re-runs on the locked row inside the tx.
    const peek = await this.platform.run((db) =>
      findAccountTokenByHash(db, hash),
    );
    if (peek === undefined || peek.type !== "emailChange") {
      throw invalidUserToken();
    }
    type Outcome =
      { ok: true; accountId: string } | { ok: false; reason: string };
    let outcome: Outcome;
    try {
      outcome = await this.platform.transaction(
        async (tx): Promise<Outcome> => {
          // Account lock FIRST (the service-wide lock ordering), then the
          // token row — see the class header.
          const account = await lockAccountById(tx, peek.platformUserId);
          if (account === undefined || account.status !== "active") {
            return { ok: false, reason: "account-unavailable" };
          }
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
    const peek = await this.platform.run((db) =>
      findAccountTokenByHash(db, hash),
    );
    if (peek === undefined || peek.type !== "emailChangeRevoke") {
      return; // constant shape — a garbage token is indistinguishable
    }
    type Outcome =
      | { acted: true; accountId: string }
      | { acted: false; reason: string; accountId?: string };
    let outcome: Outcome;
    try {
      outcome = await this.platform.transaction(
        async (tx): Promise<Outcome> => {
          const account = await lockAccountById(tx, peek.platformUserId);
          if (account === undefined || account.status === "deleted") {
            return { acted: false, reason: "account-unavailable" };
          }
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
            // The old address is occupied again — ANY row, even an
            // unverified recovery one, is enough: the revert would either
            // fail on the unique index or hand the victim's sign-in to
            // whoever controls that row. The revert is impossible, but the
            // "not me" click still means compromise — so every platform
            // session dies and pending verification links are retired
            // exactly as in a full remediation. The token itself stays
            // PENDING: if the conflict clears inside its lifetime the
            // victim's retry can still complete the revert.
            await revokePlatformSessionsForAccount(
              tx,
              account.id,
              "credential-change",
              now,
            );
            await revokePendingAccountTokens(
              tx,
              account.id,
              "emailChange",
              now,
            );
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
          // The remediation COMPLETED — the primary now rests at the
          // address this token restored (or never left). NEWER revoke
          // links belong to later transitions of the chain: left alive,
          // such a link lets a former mailbox holder re-walk the victim's
          // restoration and regain sign-in/password-reset authority over
          // the account, so a completed remediation retires them. OLDER
          // links restore strictly earlier states — deeper remediations
          // of the same chain — and must survive: otherwise a compromised
          // intermediate mailbox could click first and burn the original
          // owner's way back. (The consumed token is already `used`, so
          // the sweep cannot self-revoke; the conflict path above
          // deliberately does NOT sweep — there the victim's own
          // alternates may still be their only way back.)
          await revokeNewerPendingAccountTokens(
            tx,
            account.id,
            "emailChangeRevoke",
            row.createdAt,
            now,
          );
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
    const display = input.email.trim();
    const normalized = normalizeEmail(input.email);
    type Outcome =
      | { ok: true; primaryEmail: string; accountId: string }
      | { ok: false; error: unknown };
    let outcome: Outcome;
    try {
      outcome = await this.platform.transaction(
        async (tx): Promise<Outcome> => {
          const account = await lockAccountById(tx, principal.accountId);
          if (account === undefined || account.status !== "active") {
            throw unauthenticated("Session expired or revoked");
          }
          const reauth = await this.reauthenticateInTx(
            tx,
            account,
            input,
            meta,
            "recovery-email-add",
          );
          if (!reauth.ok) return reauth;
          const primary = await findAccountEmailByKind(
            tx,
            account.id,
            "primary",
          );
          if (primary === undefined) {
            throw unauthenticated("Session expired or revoked");
          }
          const conflict = await findAccountEmailByNormalized(tx, normalized);
          const replacingSameRow =
            conflict !== undefined &&
            conflict.platformUserId === account.id &&
            conflict.kind === "recovery";

          const existing = await findAccountEmailByKind(
            tx,
            account.id,
            "recovery",
          );

          if (existing !== undefined && existing.verifiedAt !== null) {
            // ── Replacing a VERIFIED recovery row: STAGE the replacement
            // instead of writing it. The verified row is the account's
            // working password-reset path — deleting it before the
            // replacement verifies would leave the account with NO
            // recovery path in the interim, and permanently so wherever
            // verification delivery is unavailable. The pending
            // replacement lives only in the verification token; the
            // emailVerify consumer performs the atomic swap.
            if (existing.normalizedEmail === normalized) {
              throw validationFailed([
                {
                  path: "email",
                  message: "The new address must differ from the current one",
                },
              ]);
            }
            if (!this.mailer.canDeliver()) {
              throw validationFailed([
                {
                  path: "email",
                  message:
                    "This deployment cannot deliver verification mail — the current recovery address stays in place",
                },
              ]);
            }
            if (conflict !== undefined) throw userExists();
            // One logical replacement is pending at a time: re-requesting
            // retires every other staged link (their targets match no row
            // by construction), so the user's LATEST intent is the only
            // one a stray click can complete. Row-backed verification
            // links are untouched.
            await this.revokeOrphanedVerifyTokens(tx, account.id);
            await this.audit.append(tx, {
              action: "account.recovery.replace-requested",
              actorId: account.id,
              actorType: "user",
              entityType: "account",
              entityId: account.id,
              changedFields: ["recoveryEmail"],
              newValues: { kind: "recovery", staged: true },
              ...auditMeta(meta),
            });
            return {
              ok: true,
              primaryEmail: primary.email,
              accountId: account.id,
            };
          }

          // ── No verified row in place: the direct write destroys
          //    nothing (an unverified row was never a reset target).
          if (conflict !== undefined && !replacingSameRow) throw userExists();
          if (existing !== undefined) await deleteAccountEmail(tx, existing.id);
          await insertAccountEmail(tx, {
            platformUserId: account.id,
            email: display,
            normalizedEmail: normalized,
            kind: "recovery",
            verifiedAt: null,
          });

          // The replaced row is gone — its pending verification links now
          // target NO row, which the emailVerify consumer reads as a STAGED
          // replacement: a click on the former mailbox's link would install
          // that address as the VERIFIED recovery, handing it reset
          // authority. The fresh write supersedes them — sweep exactly as
          // removal does.
          await this.revokeOrphanedVerifyTokens(tx, account.id);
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
          return {
            ok: true,
            primaryEmail: primary.email,
            accountId: account.id,
          };
        },
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw userExists();
      throw error;
    }
    if (!outcome.ok) throw outcome.error;

    // Verification rides the ordinary emailVerify consumer — it resolves any
    // address row, primary or recovery. Re-issue semantics revoke the older
    // verification links, including links for the replaced recovery row.
    await this.accountTokens.issueEmailVerification(
      outcome.accountId,
      normalized,
    );
    await this.mailer.sendAuthToken({
      to: outcome.primaryEmail,
      type: "recoveryEmailNotice",
      userId: outcome.accountId,
    });
    await this.auth.event(
      {
        eventType: "recovery-email-add",
        success: true,
        platformUserId: outcome.accountId,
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
    type Outcome =
      | { ok: true; removed: boolean; primaryEmail: string; accountId: string }
      | { ok: false; error: unknown };
    const outcome = await this.platform.transaction(
      async (tx): Promise<Outcome> => {
        const account = await lockAccountById(tx, principal.accountId);
        if (account === undefined || account.status !== "active") {
          throw unauthenticated("Session expired or revoked");
        }
        const reauth = await this.reauthenticateInTx(
          tx,
          account,
          input,
          meta,
          "recovery-email-remove",
        );
        if (!reauth.ok) return reauth;
        const primary = await findAccountEmailByKind(tx, account.id, "primary");
        const existing = await findAccountEmailByKind(
          tx,
          account.id,
          "recovery",
        );
        if (primary === undefined || existing === undefined) {
          return {
            ok: true,
            removed: false,
            primaryEmail: primary?.email ?? "",
            accountId: account.id,
          };
        }
        await deleteAccountEmail(tx, existing.id);
        // Verification links minted for the removed row must not become live
        // again if the same address is re-added inside their TTL — and a
        // STAGED replacement link (target matches no row) must die with the
        // removal too: the user just said they want no recovery address, so
        // a stale staged click must not recreate one. A pending link whose
        // target still matches a surviving row (an unverified primary) is
        // untouched.
        await this.revokeOrphanedVerifyTokens(tx, account.id);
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
        return {
          ok: true,
          removed: true,
          primaryEmail: primary.email,
          accountId: account.id,
        };
      },
    );
    if (!outcome.ok) throw outcome.error;

    if (outcome.removed) {
      await this.mailer.sendAuthToken({
        to: outcome.primaryEmail,
        type: "recoveryEmailNotice",
        userId: outcome.accountId,
      });
    }
    await this.auth.event(
      {
        eventType: "recovery-email-remove",
        success: true,
        platformUserId: outcome.accountId,
      },
      meta,
    );
  }

  /**
   * Password first, then a fresh MFA proof when enrolled — inside the
   * caller's write transaction, against the LOCKED Account row (see the
   * class header). Failure writes ONLY its telemetry event (and the
   * lockout counter) and returns the error to throw after the tx commits,
   * so the audit trail survives while no mutation does.
   *
   * Password failures count toward the account-wide soft lock with the
   * login path's exact semantics, and a live lock refuses verification —
   * these routes are not a password-check oracle outside the lockout.
   * Success resets the counter as login does.
   */
  private async reauthenticateInTx(
    tx: PlatformTx,
    account: AccountRow,
    input: ReauthenticationInput,
    meta: RequestMeta,
    eventType: ReauthenticationEvent,
  ): Promise<ReauthResult> {
    const now = new Date();
    const fail = async (
      failureReason: string,
      error: unknown,
    ): Promise<ReauthResult> => {
      await insertAccountAuthEvent(tx, {
        eventType,
        success: false,
        failureReason,
        platformUserId: account.id,
        ip: meta.ip ?? null,
        userAgent: meta.userAgent ?? null,
      });
      return { ok: false, error };
    };

    if (isLockedOut(account.lockedUntil, now)) {
      return fail("account-soft-lock", invalidCredentials());
    }

    const passwordOk =
      account.passwordHash !== null &&
      (await this.credentials.verifyPassword(
        account.passwordHash,
        input.password,
      ));
    if (!passwordOk) {
      // Inside the write tx by construction — the policy read MUST use
      // the same connection: a nested pool read here is exactly the
      // starvation pattern the tx-threading exists to close.
      const policy = await this.auth.credentialPolicy(tx);
      const attempts = account.failedLoginAttempts + 1;
      const locked = attempts >= policy.lockout.accountSoftLockAttempts;
      await updateAccountLoginState(tx, account.id, {
        failedLoginAttempts: locked ? 0 : attempts,
        ...(locked
          ? {
              lockedUntil: new Date(
                now.getTime() + policy.lockout.accountSoftLockMinutes * 60_000,
              ),
            }
          : {}),
      });
      return fail(
        locked ? "account-soft-lock" : "bad-credentials",
        invalidCredentials(),
      );
    }

    if (account.failedLoginAttempts > 0 || account.lockedUntil !== null) {
      await updateAccountLoginState(tx, account.id, {
        failedLoginAttempts: 0,
        lockedUntil: null,
      });
    }

    if (!account.mfaEnabled) return { ok: true };
    const factorOk = await this.mfa.verifyReauthenticationFactorInTx(
      tx,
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
      return fail("bad-code", mfaFailed());
    }
    return { ok: true };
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

  /** Retire every pending verification link whose target no longer
   *  matches an address row of the Account. Rowless targets are read as
   *  STAGED recovery replacements by the emailVerify consumer, so any
   *  write that orphans a verification target — removal, replacement,
   *  re-request — must sweep them or a stale click installs an address
   *  the user just moved away from as their verified recovery. Links
   *  whose target still matches a surviving row (an unverified primary)
   *  are untouched. */
  private async revokeOrphanedVerifyTokens(
    tx: PlatformTx,
    accountId: string,
  ): Promise<void> {
    const remaining = new Set(
      (await listAccountEmails(tx, accountId)).map((e) => e.normalizedEmail),
    );
    const now = new Date();
    for (const row of await listAccountTokens(tx, accountId, "emailVerify")) {
      if (
        row.status === "pending" &&
        row.targetEmail !== null &&
        !remaining.has(row.targetEmail)
      ) {
        await markAccountToken(tx, row.id, { status: "revoked", usedAt: now });
      }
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
