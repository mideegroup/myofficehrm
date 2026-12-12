import { Inject, Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
import {
  isInteractiveUser,
  type InteractiveUserRow,
  type SessionRow,
} from "../../shared/auth/rows.js";
import {
  AuthTokenService,
  REFRESH_TOKEN_TTL_DAYS,
} from "../../shared/auth/auth.tokens.js";
import { unauthenticated } from "../../shared/auth/errors.js";

/**
 * `Session` lifecycle (spec `03` §3, `13` §4, `00` F8):
 *
 * - **Issue**: a session row per login/MFA-verify — the refresh
 *   credential is `<sessionId>.<32B secret>`; only `sha256(token)`
 *   persists. `deviceInfo`/`userAgent`/`ip` land for admin session
 *   views + security auditing.
 * - **Rotate-on-use**: every refresh replaces the stored hash; the
 *   row is `FOR UPDATE`-locked so concurrent refreshes serialize.
 * - **Reuse detection**: a presented credential whose hash matches
 *   neither the live row (i.e. a rotated-out or forged token on a real
 *   session) revokes the session family — `revokedReason:
 *   'reuse-detected'`. Strict single-live-token semantics are the
 *   Phase-1 choice (a grace/leeway window was considered and deferred —
 *   adr/0006 records it; clients serialize refresh).
 * - **Expiry**: absolute `expiresAt` from creation — refreshing keeps
 *   the original deadline (no sliding renewal in Phase 1).
 *
 * Every outcome lands an `AuthenticationEvent` (post-commit, own tx —
 * telemetry must outlive the attempt it describes).
 */
export interface SessionMeta {
  ip?: string;
  userAgent?: string;
  deviceInfo?: string;
}

export interface IssuedSession {
  session: SessionRow;
  refreshToken: string;
}

type RotateOutcome =
  | { kind: "rotated"; session: SessionRow; refreshToken: string }
  | {
      kind: "invalid";
      reason:
        | "unknown-session"
        | "revoked"
        | "expired"
        | "reuse-detected"
        | "inactive-user";
      userId?: string;
    };

@Injectable()
export class SessionService {
  constructor(
    @Inject(AuthRepository)
    private readonly repository: AuthRepository,
    @Inject(AuthTokenService)
    private readonly tokens: AuthTokenService,
  ) {}

  async issueSession(
    user: InteractiveUserRow,
    meta: SessionMeta,
  ): Promise<IssuedSession> {
    const now = new Date();
    const sessionId = randomUUID();
    const refreshToken = this.tokens.mintRefreshToken(sessionId);
    const session = await this.repository.createSession({
      id: sessionId,
      userId: user.id,
      refreshTokenHash: this.tokens.hashToken(refreshToken),
      ...(meta.deviceInfo === undefined ? {} : { deviceInfo: meta.deviceInfo }),
      ...(meta.userAgent === undefined ? {} : { userAgent: meta.userAgent }),
      ...(meta.ip === undefined ? {} : { ip: meta.ip }),
      lastUsedAt: now,
      expiresAt: new Date(
        now.getTime() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
      ),
    });
    return { session, refreshToken };
  }

  /**
   * Rotation with reuse detection — throws `UNAUTHENTICATED` on every
   * failure shape; the distinguishing reason lands in the event row.
   */
  async rotate(
    presentedToken: string,
    meta: SessionMeta,
  ): Promise<{
    session: SessionRow;
    user: InteractiveUserRow;
    refreshToken: string;
  }> {
    const parsed = this.tokens.parseRefreshToken(presentedToken);
    if (parsed === undefined) {
      await this.repository.recordAuthEvent({
        eventType: "token-refresh",
        success: false,
        meta,
        failureReason: "malformed",
      });
      throw unauthenticated("Invalid refresh token");
    }

    const now = new Date();
    const newToken = this.tokens.mintRefreshToken(parsed.sessionId);
    const newHash = this.tokens.hashToken(newToken);

    const outcome = await this.repository.rotateSession<RotateOutcome>(
      parsed.sessionId,
      (session) => {
        if (session === undefined) {
          return {
            action: "none",
            now,
            result: { kind: "invalid", reason: "unknown-session" },
          };
        }
        if (session.revokedAt !== null) {
          return {
            action: "none",
            now,
            result: {
              kind: "invalid",
              reason: "revoked",
              userId: session.userId,
            },
          };
        }
        if (session.expiresAt.getTime() <= now.getTime()) {
          return {
            action: "revoke",
            revokeReason: "expired",
            now,
            result: {
              kind: "invalid",
              reason: "expired",
              userId: session.userId,
            },
          };
        }
        if (
          session.refreshTokenHash !== this.tokens.hashToken(presentedToken)
        ) {
          // The critical path: a rotated-out/forged credential on a live
          // session → the WHOLE family dies (reuse detection, `13` §4).
          return {
            action: "revoke",
            revokeReason: "reuse-detected",
            now,
            result: {
              kind: "invalid",
              reason: "reuse-detected",
              userId: session.userId,
            },
          };
        }
        return {
          action: "rotate",
          newRefreshTokenHash: newHash,
          now,
          result: { kind: "rotated", session, refreshToken: newToken },
        };
      },
    );

    if (outcome.kind === "invalid") {
      await this.repository.recordAuthEvent({
        eventType: "token-refresh",
        success: false,
        meta,
        failureReason: outcome.reason,
        ...(outcome.userId === undefined ? {} : { userId: outcome.userId }),
      });
      throw unauthenticated("Invalid refresh token");
    }

    const user = await this.repository.findUserById(outcome.session.userId);
    if (
      user === undefined ||
      user.status !== "active" ||
      !isInteractiveUser(user)
    ) {
      await this.repository.revokeSession(
        outcome.session.id,
        "admin-revoke",
        new Date(),
      );
      await this.repository.recordAuthEvent({
        eventType: "token-refresh",
        success: false,
        meta,
        failureReason: "inactive-user",
        userId: outcome.session.userId,
      });
      throw unauthenticated("Invalid refresh token");
    }

    await this.repository.recordAuthEvent({
      eventType: "token-refresh",
      success: true,
      meta,
      userId: user.id,
    });
    return { session: outcome.session, user, refreshToken: newToken };
  }

  /**
   * Logout — revoke the session a refresh credential points at.
   * Idempotent by contract: unknown/dead sessions still return ok so the
   * cookie path can always clear.
   */
  async revokeForRefreshToken(
    presentedToken: string,
    meta: SessionMeta,
  ): Promise<void> {
    const parsed = this.tokens.parseRefreshToken(presentedToken);
    if (parsed === undefined) return;
    const session = await this.repository.findSession(parsed.sessionId);
    if (session === undefined || session.revokedAt !== null) return;
    // The session id is a claim in every access JWT — revoking on the
    // parsed id alone would let a leaked access token force-logout the
    // session via a forged "<sid>.anything". Require the live hash; a
    // mismatch is a silent no-op, NOT a reuse-revoke (flagging reuse on
    // a guessable id would hand the same forgery a family kill).
    if (session.refreshTokenHash !== this.tokens.hashToken(presentedToken)) {
      return;
    }
    await this.repository.revokeSession(session.id, "user-signout", new Date());
    await this.repository.recordAuthEvent({
      eventType: "logout",
      success: true,
      meta,
      userId: session.userId,
    });
  }

  async revokeAllForUser(
    userId: string,
    reason: string,
    options?: { exceptSessionId?: string },
  ): Promise<void> {
    await this.repository.revokeUserSessions(
      userId,
      reason,
      new Date(),
      options,
    );
  }
}
