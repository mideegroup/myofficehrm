import { Inject, Injectable } from "@nestjs/common";

import type { AuthTokensData, MeData } from "@myofficehrm/contracts";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
import {
  isInteractiveUser,
  type InteractiveUserRow,
  type UserRow,
} from "../../shared/auth/rows.js";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AuthTokenService,
  MFA_CHALLENGE_TTL_SECONDS,
} from "../../shared/auth/auth.tokens.js";
import {
  invalidCredentials,
  passwordPolicyViolation,
} from "../../shared/auth/errors.js";
import {
  checkComplexity,
  isLockedOut,
  isPasswordExpired,
  lockoutUntil,
  normalizeEmail,
  toPolicyView,
  type PasswordPolicyView,
} from "../../shared/auth/password-policy.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { CredentialsService } from "./credentials.service.js";
import { SessionService } from "./session.service.js";

/**
 * The login/session orchestration (P1-T4 — spec `07` §1, `adr/0002`
 * as amended by `adr/0007`, `adr/0006` token mechanics):
 *
 * - **Constant-shape failures**: unknown user, wrong password, locked,
 *   and non-active accounts all surface the same `INVALID_CREDENTIALS`
 *   401 — and all pay the argon2 cost (`verifyDummy`/verify-anyway), so
 *   neither the response shape nor its timing is a user-enumeration
 *   oracle. The distinguishing reason lands in `AuthenticationEvent`.
 * - **`PasswordPolicy` consumer**: lockout
 *   (`failedLoginAttempts`/`lockedUntil` vs `lockoutAttempts`/
 *   `lockoutDurationMinutes`), expiry (`lastPasswordChangeAt` vs
 *   `expiryDays` → `passwordChangeRequired`), complexity + history on
 *   set (`PasswordPolicy` + `PasswordHistory`). Tenant row → defaults
 *   when absent.
 * - Every attempt post-resolution writes an `AuthenticationEvent` row;
 *   `userId` is nullable — failures may not resolve to a user.
 * - `mfaEnabled` users get a challenge token, not a session — the
 *   second factor gates session issuance.
 */
export interface RequestMeta {
  ip?: string;
  userAgent?: string;
  deviceInfo?: string;
  /** The request-id interceptor's value — lands on the audit row. */
  requestId?: string;
}

/**
 * Internal issue result — the wire `AuthTokensData` plus the cookie
 * material the controller sets (the csrf cookie value never appears in
 * the response body; the client gets the derived `csrfToken` only).
 */
export interface IssuedTokens {
  tokens: AuthTokensData;
  refreshToken: string;
  csrfCookieValue: string;
}

/**
 * RequestMeta → the audit row's request context (`requestId`/`ip`/
 * `userAgent`) — the three auth services share the mapping so every
 * audited flow lands the same metadata shape.
 */
export function auditMeta(meta: RequestMeta): {
  requestId?: string;
  ip?: string;
  userAgent?: string;
} {
  return {
    ...(meta.requestId === undefined ? {} : { requestId: meta.requestId }),
    ...(meta.ip === undefined ? {} : { ip: meta.ip }),
    ...(meta.userAgent === undefined ? {} : { userAgent: meta.userAgent }),
  };
}

export type LoginOutcome =
  | { mfaRequired: true; mfaChallenge: string; mfaChallengeExpiresIn: number }
  | { mfaRequired: false; issued: IssuedTokens };

/** Cap the history argon2 sweep — a huge `historyCount` can't DoS set-password. */
const HISTORY_VERIFY_CAP = 10;

@Injectable()
export class AuthService {
  constructor(
    @Inject(AuthRepository)
    private readonly repository: AuthRepository,
    @Inject(AuthTokenService)
    private readonly tokens: AuthTokenService,
    @Inject(CredentialsService)
    private readonly credentials: CredentialsService,
    @Inject(SessionService)
    private readonly sessions: SessionService,
    @Inject(TenantContext)
    private readonly context: TenantContext,
  ) {}

  async login(
    input: { email: string; password: string },
    meta: RequestMeta,
  ): Promise<LoginOutcome> {
    const user = await this.repository.findUserByNormalizedEmail(
      normalizeEmail(input.email),
    );

    if (user === undefined) {
      await this.credentials.verifyDummy(input.password);
      await this.repository.recordAuthEvent({
        eventType: "login",
        success: false,
        meta,
        failureReason: "bad-credentials",
      });
      throw invalidCredentials();
    }
    if (!isInteractiveUser(user)) {
      await this.credentials.verifyDummy(input.password);
      await this.repository.recordAuthEvent({
        eventType: "login",
        success: false,
        meta,
        failureReason: "bad-credentials",
      });
      throw invalidCredentials();
    }

    const policy = toPolicyView(await this.repository.getPasswordPolicy());
    const passwordOk = await this.credentials.verifyPassword(
      user.passwordHash,
      input.password,
    );
    const now = new Date();

    if (user.status !== "active") {
      await this.repository.recordAuthEvent({
        eventType: "login",
        success: false,
        meta,
        failureReason: "account-not-active",
        userId: user.id,
      });
      throw invalidCredentials();
    }
    if (isLockedOut(user.lockedUntil, now)) {
      await this.repository.recordAuthEvent({
        eventType: "login",
        success: false,
        meta,
        failureReason: "locked",
        userId: user.id,
      });
      throw invalidCredentials();
    }
    if (!passwordOk) {
      const attempts = user.failedLoginAttempts + 1;
      const locked = attempts >= policy.lockoutAttempts;
      await this.repository.updateLoginState(user.id, {
        failedLoginAttempts: locked ? 0 : attempts,
        ...(locked ? { lockedUntil: lockoutUntil(policy, now) } : {}),
      });
      await this.repository.recordAuthEvent({
        eventType: "login",
        success: false,
        meta,
        failureReason: locked ? "locked" : "bad-credentials",
        userId: user.id,
      });
      throw invalidCredentials();
    }

    await this.repository.updateLoginState(user.id, {
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastAccessAt: now,
    });

    if (user.mfaEnabled) {
      const mfaChallenge = await this.tokens.signMfaChallenge({
        sub: user.id,
        tid: this.tenantId(),
      });
      await this.repository.recordAuthEvent({
        eventType: "mfa-challenge",
        success: true,
        meta,
        userId: user.id,
      });
      return {
        mfaRequired: true,
        mfaChallenge,
        mfaChallengeExpiresIn: MFA_CHALLENGE_TTL_SECONDS,
      };
    }

    const issued = await this.issueTokens(user, meta, policy);
    await this.repository.recordAuthEvent({
      eventType: "login",
      success: true,
      meta,
      userId: user.id,
    });
    return { mfaRequired: false, issued };
  }

  /**
   * Shared session-issuance path — login success AND the MFA-verify
   * endpoint land here so the token pair/cookie shape is identical.
   */
  async issueTokens(
    user: InteractiveUserRow,
    meta: RequestMeta,
    policy?: PasswordPolicyView,
  ): Promise<IssuedTokens> {
    const resolved =
      policy ?? toPolicyView(await this.repository.getPasswordPolicy());
    const { session, refreshToken } = await this.sessions.issueSession(
      user,
      meta,
    );
    const accessToken = await this.tokens.signAccessToken({
      sub: user.id,
      sid: session.id,
      tid: this.tenantId(),
    });
    const csrf = this.tokens.issueCsrfMaterial();
    return {
      tokens: {
        accessToken,
        accessTokenExpiresIn: ACCESS_TOKEN_TTL_SECONDS,
        refreshToken,
        csrfToken: csrf.csrfToken,
        user: toUserView(user, resolved),
      },
      refreshToken,
      csrfCookieValue: csrf.cookieValue,
    };
  }

  async refresh(
    presentedToken: string,
    meta: RequestMeta,
  ): Promise<IssuedTokens> {
    const { session, user, refreshToken } = await this.sessions.rotate(
      presentedToken,
      meta,
    );
    const accessToken = await this.tokens.signAccessToken({
      sub: user.id,
      sid: session.id,
      tid: this.tenantId(),
    });
    const csrf = this.tokens.issueCsrfMaterial();
    const policy = toPolicyView(await this.repository.getPasswordPolicy());
    return {
      tokens: {
        accessToken,
        accessTokenExpiresIn: ACCESS_TOKEN_TTL_SECONDS,
        refreshToken,
        csrfToken: csrf.csrfToken,
        user: toUserView(user, policy),
      },
      refreshToken,
      csrfCookieValue: csrf.cookieValue,
    };
  }

  async logout(
    presentedRefreshToken: string | undefined,
    meta: RequestMeta,
  ): Promise<void> {
    if (presentedRefreshToken !== undefined) {
      await this.sessions.revokeForRefreshToken(presentedRefreshToken, meta);
    }
  }

  me(principal: AuthPrincipal): MeData {
    return {
      user: {
        id: principal.userId,
        email: principal.user.email,
        displayName: principal.user.displayName,
        status: principal.user.status,
        emailVerified: principal.user.emailVerified,
        mfaEnabled: principal.user.mfaEnabled,
        passwordChangeRequired: principal.user.passwordChangeRequired,
      },
      sessionId: principal.sessionId,
      permissions: [...principal.permissions].sort(),
    };
  }

  async changePassword(
    principal: AuthPrincipal,
    input: { currentPassword: string; newPassword: string },
    meta: RequestMeta,
  ): Promise<void> {
    const user = await this.repository.findUserById(principal.userId);
    if (user === undefined) throw invalidCredentials();
    const ok = await this.credentials.verifyPassword(
      user.passwordHash,
      input.currentPassword,
    );
    if (!ok) {
      await this.repository.recordAuthEvent({
        eventType: "password-change",
        success: false,
        meta,
        failureReason: "bad-credentials",
        userId: user.id,
      });
      throw invalidCredentials();
    }
    const policy = toPolicyView(await this.repository.getPasswordPolicy());
    await this.assertPasswordAllowed(user, input.newPassword, policy);

    const now = new Date();
    const newHash = await this.credentials.hashPassword(input.newPassword);
    // The credential-change unit: password + history + session revoke +
    // the audit row in ONE commit (P1-T7) — every OTHER session dies so
    // a stolen one can't survive the rotation.
    await this.repository.applyCredentialChange({
      userId: user.id,
      newPasswordHash: newHash,
      previousPasswordHash: user.passwordHash,
      at: now,
      exceptSessionId: principal.sessionId,
      audit: {
        action: "user.password.change",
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
      eventType: "password-change",
      success: true,
      meta,
      userId: user.id,
    });
  }

  /**
   * Complexity + history (`PasswordPolicy` × `PasswordHistory`) — shared
   * by change/reset/invite-accept. Throws PASSWORD_POLICY_VIOLATION.
   */
  async assertPasswordAllowed(
    user: UserRow,
    candidate: string,
    policy: PasswordPolicyView,
  ): Promise<void> {
    const violations = checkComplexity(candidate, policy);
    if (violations.length > 0) throw passwordPolicyViolation(violations);

    const recent = await this.repository.listRecentPasswordHashes(
      user.id,
      Math.min(policy.historyCount, HISTORY_VERIFY_CAP),
    );
    for (const hash of [user.passwordHash, ...recent]) {
      if (await this.credentials.verifyPassword(hash, candidate)) {
        throw passwordPolicyViolation(["history-reuse"]);
      }
    }
  }

  private tenantId(): string {
    return this.context.require().tenantId;
  }
}

export function toUserView(
  user: InteractiveUserRow,
  policy: PasswordPolicyView,
): AuthTokensData["user"] {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    status: user.status,
    emailVerified: user.emailVerifiedAt !== null,
    mfaEnabled: user.mfaEnabled,
    passwordChangeRequired: isPasswordExpired(
      user.lastPasswordChangeAt,
      policy,
      new Date(),
    ),
  };
}
