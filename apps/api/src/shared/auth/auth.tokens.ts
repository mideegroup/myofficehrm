import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SignJWT, jwtVerify } from "jose";

import type { Env } from "../config/env.schema.js";

/**
 * Token mechanics (adr/0006 — the normative record):
 *
 * - **Access token**: compact JWS, HS256, 15-minute TTL. Claims:
 *   `sub` (user id), `sid` (session id), `tid` (tenant id), `iss`.
 *   Verified per request against the resolved tenant context.
 * - **Refresh credential**: opaque `<sessionId>.<32B secret>` — the
 *   session-id segment lets refresh locate the row without a lookup
 *   index over hashes; at rest only `sha256(token)` is stored
 *   (spec 03 §3 `refreshTokenHash`). Absolute 30-day session expiry,
 *   rotation-on-use, strict single-live-token semantics.
 * - **MFA challenge**: HS256 JWS, `purpose: "mfa-challenge"`, 5-minute
 *   TTL — bridges password verification and the second factor without
 *   issuing a session.
 * - **CSRF**: `X-CSRF-Token` = `HMAC-SHA256("csrf:" + csrfCookie)` —
 *   double-submit bound to the httpOnly csrf cookie; an attacker can
 *   neither read the cookie nor compute the header (D7).
 * - **`UserToken` raw values + recovery codes**: 32-byte random,
 *   `sha256` at rest (`03` §3 — hashed at rest).
 *
 * The signing secret comes from `AUTH_TOKEN_SECRET`; when unset a
 * random key is generated at boot — a restart only invalidates
 * outstanding 15-minute access tokens (refresh is DB-backed), so the
 * fallback is safe for dev and honest for prod-without-a-secret-store
 * (a warning is logged either way — adr/0006).
 */

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_DAYS = 30;
export const MFA_CHALLENGE_TTL_SECONDS = 5 * 60;

const ISSUER = "myofficehrm-api";
const REFRESH_SECRET_BYTES = 32;
const USER_TOKEN_BYTES = 32;

export interface AccessTokenClaims {
  sub: string;
  sid: string;
  tid: string;
}

export interface MfaChallengeClaims {
  sub: string;
  tid: string;
}

/** FileObject download-token claims — `sub` is the FileObject id the
 *  issuance authorized. */
export interface FileTokenClaims {
  sub: string;
  tid: string;
}

@Injectable()
export class AuthTokenService {
  private readonly logger = new Logger(AuthTokenService.name);
  private readonly key: Uint8Array;

  constructor(
    @Inject(ConfigService)
    config: ConfigService<Env, true>,
  ) {
    const configured = config.get("AUTH_TOKEN_SECRET", { infer: true });
    if (configured === undefined || configured === "") {
      this.key = randomBytes(48);
      this.logger.warn(
        "AUTH_TOKEN_SECRET unset — generated an ephemeral signing key " +
          "(outstanding access tokens die at restart; refresh sessions are unaffected)",
      );
    } else {
      this.key = new TextEncoder().encode(configured);
      if (this.key.length < 32) {
        throw new Error("AUTH_TOKEN_SECRET must be at least 32 bytes");
      }
    }
  }

  // ── Access token (HS256 JWS) ────────────────────────────────────────

  async signAccessToken(claims: AccessTokenClaims): Promise<string> {
    return new SignJWT({ sid: claims.sid, tid: claims.tid })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(claims.sub)
      .setIssuer(ISSUER)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
      .sign(this.key);
  }

  async verifyAccessToken(token: string): Promise<AccessTokenClaims> {
    const { payload } = await jwtVerify(token, this.key, {
      algorithms: ["HS256"],
      issuer: ISSUER,
      requiredClaims: ["sub", "sid", "tid"],
    });
    return {
      sub: payload.sub as string,
      sid: payload["sid"] as string,
      tid: payload["tid"] as string,
    };
  }

  // ── MFA challenge (short-lived bridge, not a session) ───────────────

  async signMfaChallenge(claims: MfaChallengeClaims): Promise<string> {
    return new SignJWT({ tid: claims.tid, purpose: "mfa-challenge" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(claims.sub)
      .setIssuer(ISSUER)
      .setIssuedAt()
      .setExpirationTime(`${MFA_CHALLENGE_TTL_SECONDS}s`)
      .sign(this.key);
  }

  async verifyMfaChallenge(token: string): Promise<MfaChallengeClaims> {
    const { payload } = await jwtVerify(token, this.key, {
      algorithms: ["HS256"],
      issuer: ISSUER,
      requiredClaims: ["sub", "tid", "purpose"],
    });
    if (payload["purpose"] !== "mfa-challenge") {
      throw new Error("not an mfa-challenge token");
    }
    return {
      sub: payload.sub as string,
      tid: payload["tid"] as string,
    };
  }

  // ── FileObject download token (P2-T7 — the §8.2 signed-URL half) ──

  /**
   * The signed half of the download gate: `purpose: "file-content"`,
   * `sub` = the FileObject id issuance authorized, `tid` = the tenant.
   * TTL is caller-supplied (`FILE_DOWNLOAD_TTL_SECONDS`) — short by
   * contract; the audit row lands at MINT time, so replay inside the
   * window is by design (that is what "issued" means).
   */
  async signFileToken(
    claims: FileTokenClaims,
    ttlSeconds: number,
  ): Promise<string> {
    return new SignJWT({ tid: claims.tid, purpose: "file-content" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(claims.sub)
      .setIssuer(ISSUER)
      .setIssuedAt()
      .setExpirationTime(`${ttlSeconds}s`)
      .sign(this.key);
  }

  async verifyFileToken(token: string): Promise<FileTokenClaims> {
    const { payload } = await jwtVerify(token, this.key, {
      algorithms: ["HS256"],
      issuer: ISSUER,
      requiredClaims: ["sub", "tid", "purpose"],
    });
    if (payload["purpose"] !== "file-content") {
      throw new Error("not a file-content token");
    }
    return {
      sub: payload.sub as string,
      tid: payload["tid"] as string,
    };
  }

  // ── Refresh credential (opaque; sha256 at rest) ─────────────────────

  /**
   * `<sessionId>.<secret>` — the session-id segment is the row locator;
   * only sha256 of the whole string is stored, so a DB read never
   * yields a usable token.
   */
  mintRefreshToken(sessionId: string): string {
    const secret = randomBytes(REFRESH_SECRET_BYTES).toString("base64url");
    return `${sessionId}.${secret}`;
  }

  parseRefreshToken(
    token: string,
  ): { sessionId: string; secret: string } | undefined {
    const dot = token.indexOf(".");
    if (dot <= 0 || dot === token.length - 1) return undefined;
    return { sessionId: token.slice(0, dot), secret: token.slice(dot + 1) };
  }

  hashToken(raw: string): string {
    return createHash("sha256").update(raw, "utf8").digest("hex");
  }

  // ── CSRF (double-submit bound to the httpOnly csrf cookie) ──────────

  issueCsrfMaterial(): { cookieValue: string; csrfToken: string } {
    const cookieValue = randomBytes(32).toString("base64url");
    return { cookieValue, csrfToken: this.deriveCsrfToken(cookieValue) };
  }

  deriveCsrfToken(cookieValue: string): string {
    return createHmac("sha256", this.key)
      .update(`csrf:${cookieValue}`, "utf8")
      .digest("base64url");
  }

  verifyCsrfToken(cookieValue: string, presented: string): boolean {
    const expected = this.deriveCsrfToken(cookieValue);
    const a = Buffer.from(expected);
    const b = Buffer.from(presented);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  // ── UserToken raw values / recovery codes (sha256 at rest) ──────────

  mintOpaqueToken(): string {
    return randomBytes(USER_TOKEN_BYTES).toString("base64url");
  }
}
