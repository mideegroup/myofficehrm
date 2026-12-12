import { Inject, Injectable } from "@nestjs/common";

import type { UserRow, UserTokenRow } from "../../shared/auth/rows.js";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import {
  invalidCredentials,
  invalidUserToken,
  passwordPolicyViolation,
  userExists,
} from "../../shared/auth/errors.js";
import {
  checkComplexity,
  normalizeEmail,
  toPolicyView,
} from "../../shared/auth/password-policy.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import { auditMeta, AuthService, type RequestMeta } from "./auth.service.js";
import { CredentialsService } from "./credentials.service.js";
import { AUTH_MAILER, type AuthMailer } from "./mailer.js";
import { SessionService } from "./session.service.js";

/**
 * `UserToken` flows (spec `03` §3 — one shape for invite /
 * password-reset / email-verify): raw token is a 32-byte random value,
 * `sha256` at rest, `expiresAt` enforced, single-use status transitions
 * `pending → used | revoked | expired`.
 *
 * Delivery is out of scope — the raw token exits through the
 * `AUTH_MAILER` port (`NoopAuthMailer` today); flows never know how the
 * link is delivered.
 *
 * Token type semantics:
 * - `invite` — `email`-addressed (User may not exist yet); consume
 *   creates the `active` user + sets the password. Re-issue to a known
 *   `userId` revokes older pending invites.
 * - `passwordReset` — bound to the user; consume sets a new password
 *   through the same policy path as change, and revokes ALL sessions
 *   (`credential-change`) since the reset presumes the credential was
 *   compromised.
 * - `emailVerify` — bound to the user; consume stamps
 *   `emailVerifiedAt`. Request is idempotent-shaped: re-request
 *   revokes the previous pending token.
 *
 * `requestPasswordReset` returns ok for unknown emails — the response is
 * never an enumeration oracle (`07` §1); the difference is only the
 * absent `AuthenticationEvent`/`UserToken` row.
 */
const INVITE_TTL_HOURS = 72;
const RESET_TTL_MINUTES = 30;
const VERIFY_TTL_HOURS = 24;

@Injectable()
export class UserTokenService {
  constructor(
    @Inject(AuthRepository)
    private readonly repository: AuthRepository,
    @Inject(AuthTokenService)
    private readonly tokens: AuthTokenService,
    @Inject(CredentialsService)
    private readonly credentials: CredentialsService,
    @Inject(AuthService)
    private readonly auth: AuthService,
    @Inject(SessionService)
    private readonly sessions: SessionService,
    @Inject(AUTH_MAILER)
    private readonly mailer: AuthMailer,
  ) {}

  // ── Issue (authenticated: invite + verify-request; public: reset-request) ──

  /** Admin invites `email` — requires a permission-guarded caller. */
  async invite(
    inviter: AuthPrincipal,
    input: { email: string; displayName: string },
    meta: RequestMeta,
  ): Promise<void> {
    const normalized = normalizeEmail(input.email);
    const existing =
      await this.repository.findUserByNormalizedEmail(normalized);
    if (existing !== undefined) throw userExists();

    const raw = this.tokens.mintOpaqueToken();
    await this.repository.issueUserToken(
      {
        email: normalized,
        type: "invite",
        tokenHash: this.tokens.hashToken(raw),
        expiresAt: this.hoursFromNow(INVITE_TTL_HOURS),
        invitedBy: inviter.userId,
      },
      {
        action: "user.invite.issue",
        actorId: inviter.userId,
        actorType: "user",
        entityType: "userToken",
        changedFields: ["status"],
        newValues: { email: normalized, type: "invite", status: "pending" },
        ...auditMeta(meta),
      },
    );
    await this.mailer.sendAuthToken({
      to: normalized,
      type: "invite",
      token: raw,
      displayName: input.displayName,
    });
    await this.repository.recordAuthEvent({
      eventType: "invite",
      success: true,
      meta,
      userId: inviter.userId,
    });
  }

  /** `POST /auth/password-reset/request` — public, oracle-free. */
  async requestPasswordReset(email: string, meta: RequestMeta): Promise<void> {
    const user = await this.repository.findUserByNormalizedEmail(
      normalizeEmail(email),
    );
    if (user === undefined) return; // same response — no enumeration
    await this.issueForUser(
      user,
      "passwordReset",
      RESET_TTL_MINUTES / 60,
      // An anonymous requester has no principal — the subject is the
      // audit trail's anchor instead (`system` actor, user entity).
      {
        action: "user.password-reset.requested",
        actorType: "system_job",
        entityType: "userToken",
        changedFields: ["status"],
        newValues: {
          userId: user.id,
          type: "passwordReset",
          status: "pending",
        },
        ...auditMeta(meta),
      },
    );
    await this.repository.recordAuthEvent({
      eventType: "password-reset-request",
      success: true,
      meta,
      userId: user.id,
    });
  }

  /** Authenticated user re-requests a verification token. */
  async requestEmailVerify(
    principal: AuthPrincipal,
    meta: RequestMeta,
  ): Promise<void> {
    const user = await this.repository.findUserById(principal.userId);
    if (user === undefined) throw invalidCredentials();
    await this.issueForUser(user, "emailVerify", VERIFY_TTL_HOURS, {
      action: "user.email-verify.requested",
      actorId: principal.userId,
      actorType: "user",
      entityType: "userToken",
      changedFields: ["status"],
      newValues: {
        userId: user.id,
        type: "emailVerify",
        status: "pending",
      },
      ...auditMeta(meta),
    });
    await this.repository.recordAuthEvent({
      eventType: "email-verify-request",
      success: true,
      meta,
      userId: user.id,
    });
  }

  private async issueForUser(
    user: UserRow,
    type: "passwordReset" | "emailVerify",
    ttlHours: number,
    audit: Parameters<AuthRepository["issueUserToken"]>[1],
  ): Promise<void> {
    if (user.email === null) {
      throw invalidUserToken();
    }
    // Re-issue semantics: older pending tokens of the type die first —
    // in the SAME transaction (revoke+insert+audit is one unit).
    const raw = this.tokens.mintOpaqueToken();
    await this.repository.issueUserToken(
      {
        userId: user.id,
        type,
        tokenHash: this.tokens.hashToken(raw),
        expiresAt: this.hoursFromNow(ttlHours),
      },
      audit,
      { userId: user.id, type, at: new Date() },
    );
    await this.mailer.sendAuthToken({
      to: user.email,
      type,
      token: raw,
      userId: user.id,
    });
  }

  // ── Consume (public — the token itself is the credential) ───────────

  /**
   * Consume an invite — two shapes (spec 03 §3):
   *  - email-addressed (T4): creates the user row (`active`,
   *    `emailVerified`) with the chosen password;
   *  - user-bound (P1-T5 provisioning): the seeded `invited` admin
   *    already exists — the token bound to it (`userId` must equal the
   *    row, so an email-only token can never complete a pre-created
   *    user) flips it `invited → active` through the same policy path.
   */
  async acceptInvite(
    input: { token: string; password: string; displayName: string },
    meta: RequestMeta,
  ): Promise<void> {
    const token = await this.requireValid(input.token, "invite");
    const email = token.email;
    if (email === undefined || email === null) throw invalidUserToken();
    const existing = await this.repository.findUserByNormalizedEmail(email);
    if (existing !== undefined) {
      if (existing.status === "invited" && token.userId === existing.id) {
        return await this.completeInvitedUser(existing, token, input, meta);
      }
      await this.consume(token, new Date(), meta);
      throw userExists();
    }

    const policy = toPolicyView(await this.repository.getPasswordPolicy());
    // A fresh user has no history rows; complexity is the enforceable
    // half — `assertPasswordAllowed` needs a row, so evaluate directly.
    const violations = checkComplexity(input.password, policy);
    if (violations.length > 0) throw passwordPolicyViolation(violations);

    const now = new Date();
    const passwordHash = await this.credentials.hashPassword(input.password);
    // User row + invite consume + audit row — one commit: the new user
    // and the token's use can never split across two transactions.
    const user = await this.repository.createUserFromInvite(
      {
        email,
        normalizedEmail: email,
        passwordHash,
        displayName: input.displayName,
        status: "active",
        emailVerifiedAt: now,
      },
      { tokenId: token.id, at: now },
      {
        action: "user.invite.accept",
        actorType: "system_job", // the accepting party is unauthenticated
        entityType: "user",
        changedFields: ["status"],
        previousValues: null,
        newValues: {
          email,
          displayName: input.displayName,
          status: "active",
          emailVerified: true,
          passwordHash,
        },
        ...auditMeta(meta),
      },
    );
    await this.repository.recordAuthEvent({
      eventType: "invite-accept",
      success: true,
      meta,
      userId: user.id,
    });
  }

  /**
   * The user-bound invite path (P1-T5): the provisioned admin exists as
   * `invited` with a placeholder hash — completion sets the real
   * credential through the policy path (`assertPasswordAllowed` handles
   * the placeholder cleanly — it verifies `false` for every candidate),
   * flips `invited → active`, stamps `emailVerifiedAt`, and keeps the
   * seeded displayName (provisioning already recorded it).
   */
  private async completeInvitedUser(
    user: UserRow,
    token: UserTokenRow,
    input: { password: string },
    meta: RequestMeta,
  ): Promise<void> {
    const policy = toPolicyView(await this.repository.getPasswordPolicy());
    await this.auth.assertPasswordAllowed(user, input.password, policy);

    const now = new Date();
    const passwordHash = await this.credentials.hashPassword(input.password);
    await this.repository.applyInvitedUserActivation({
      userId: user.id,
      newPasswordHash: passwordHash,
      at: now,
      consumeToken: { tokenId: token.id, acceptedAt: now },
      audit: {
        action: "user.invite.accept",
        actorId: user.id,
        actorType: "user",
        entityType: "user",
        entityId: user.id,
        changedFields: [
          "emailVerifiedAt",
          "lastPasswordChangeAt",
          "passwordHash",
          "status",
        ],
        previousValues: { status: "invited", passwordHash: user.passwordHash },
        newValues: {
          status: "active",
          passwordHash,
          emailVerifiedAt: now,
        },
        ...auditMeta(meta),
      },
    });
    await this.repository.recordAuthEvent({
      eventType: "invite-accept",
      success: true,
      meta,
      userId: user.id,
    });
  }

  /** Consume a reset token — new password via the policy path. */
  async resetPassword(
    input: { token: string; newPassword: string },
    meta: RequestMeta,
  ): Promise<void> {
    const token = await this.requireValid(input.token, "passwordReset");
    const userId = token.userId;
    if (userId === null) throw invalidUserToken();
    const user = await this.repository.findUserById(userId);
    if (user === undefined || user.status !== "active") {
      throw invalidUserToken();
    }

    const policy = toPolicyView(await this.repository.getPasswordPolicy());
    await this.auth.assertPasswordAllowed(user, input.newPassword, policy);

    const now = new Date();
    const newHash = await this.credentials.hashPassword(input.newPassword);
    // Compromise semantics: EVERY session dies — and the token consume
    // rides the SAME commit (a token left pending after the rotation
    // would be replayable). One atomic unit, one audit row (P1-T7).
    await this.repository.applyCredentialChange({
      userId: user.id,
      newPasswordHash: newHash,
      previousPasswordHash: user.passwordHash,
      at: now,
      consumeToken: { tokenId: token.id },
      audit: {
        action: "user.password.reset",
        actorId: user.id,
        actorType: "user",
        entityType: "user",
        entityId: user.id,
        changedFields: ["lastPasswordChangeAt", "passwordHash"],
        previousValues: { passwordHash: user.passwordHash },
        newValues: { passwordHash: newHash, lastPasswordChangeAt: now },
        ...auditMeta(meta),
      },
    });
    await this.repository.recordAuthEvent({
      eventType: "password-reset",
      success: true,
      meta,
      userId: user.id,
    });
  }

  /** Consume a verification token — stamps `emailVerifiedAt`. */
  async verifyEmail(token: string, meta: RequestMeta): Promise<void> {
    const row = await this.requireValid(token, "emailVerify");
    const userId = row.userId;
    if (userId === null) throw invalidUserToken();
    const now = new Date();
    await this.repository.applyEmailVerified({
      userId,
      at: now,
      consumeTokenId: row.id,
      audit: {
        action: "user.email.verified",
        actorId: userId,
        actorType: "user",
        entityType: "user",
        entityId: userId,
        changedFields: ["emailVerifiedAt"],
        previousValues: { emailVerifiedAt: null },
        newValues: { emailVerifiedAt: now },
        ...auditMeta(meta),
      },
    });
    await this.repository.recordAuthEvent({
      eventType: "email-verify",
      success: true,
      meta,
      userId,
    });
  }

  // ── Shared validation ────────────────────────────────────────────────

  /**
   * The single-use gate: `pending` + unexpired or the token is dead.
   * An expired-but-still-pending row is lazily flipped to `expired`
   * (the `03` §3 status is truthful, not just the check).
   */
  private async requireValid(
    rawToken: string,
    type: string,
  ): Promise<UserTokenRow> {
    const row = await this.repository.findUserTokenByHash(
      this.tokens.hashToken(rawToken),
    );
    if (row === undefined || row.type !== type || row.status !== "pending") {
      throw invalidUserToken();
    }
    if (row.expiresAt.getTime() <= Date.now()) {
      await this.repository.markUserToken(row.id, { status: "expired" });
      throw invalidUserToken();
    }
    return row;
  }

  private async consume(
    token: UserTokenRow,
    at: Date,
    meta: RequestMeta,
    acceptedUserId?: string,
  ): Promise<void> {
    // Invite rows may pre-date the user — `acceptedAt` records when the
    // address owner consumed it. The state flip is audited: a burned
    // invite is a security-relevant write, not a bookkeeping detail.
    await this.repository.markUserToken(
      token.id,
      {
        status: "used",
        usedAt: at,
        ...(acceptedUserId === undefined ? {} : { acceptedAt: at }),
      },
      {
        action: "user.invite.consumed",
        actorType: "system_job",
        entityType: "userToken",
        changedFields: ["status"],
        previousValues: { status: "pending" },
        newValues: { status: "used" },
        ...auditMeta(meta),
      },
    );
  }

  private hoursFromNow(hours: number): Date {
    return new Date(Date.now() + hours * 60 * 60 * 1000);
  }
}
