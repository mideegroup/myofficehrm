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
 * Token mechanics (adr/0006 as amended by adr/0008 — the normative
 * record):
 *
 * - **Two access-token audiences**, compact JWS, HS256, 15-minute TTL,
 *   never interchangeable — verification REQUIRES the expected `aud`:
 *   - `platform` — `sub` = Account id, `psid` = platform session. Minted
 *     by global login / refresh / MFA verify; accepted ONLY on
 *     `@PlatformScope()` routes.
 *   - `tenant` — `sub` = tenant principal (`business.users.id`), `acct`
 *     = Account id, `tid` = tenant, `sid` = tenant session, `psid` =
 *     the parent platform session. Minted ONLY by `select-tenant` after
 *     the authoritative membership check; its `tid` is a tenant-resolution
 *     source (adr/0008).
 * - **Refresh credential**: opaque `<platformSessionId>.<32B secret>` —
 *   the session-id segment lets refresh locate the catalog
 *   `platform_sessions` row; at rest only `sha256(token)` is stored.
 *   Absolute 30-day expiry, rotation-on-use, strict single-live-token.
 * - **MFA challenge**: HS256 JWS, `purpose: "mfa-challenge"` (login) or
 *   `"mfa-step-up"` (an existing platform session, `psid` bound), 5-min
 *   TTL — no `tid`: MFA is an Account property, verified once per
 *   platform session.
 * - **CSRF**: `X-CSRF-Token` = `HMAC-SHA256("csrf:" + csrfCookie)`.
 * - **Opaque tokens** (account reset/verify, recovery codes): 32-byte
 *   random, `sha256` at rest. Invite tokens embed their tenant
 *   (`<tenantId>.<secret>`) because acceptance is platform-scoped and the
 *   token row is a tenant-scoped (RLS) business row.
 *
 * The signing secret comes from `AUTH_TOKEN_SECRET`; when unset a random
 * key is generated at boot — a restart only invalidates outstanding
 * 15-minute access tokens (refresh is DB-backed).
 */

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_DAYS = 30;
export const MFA_CHALLENGE_TTL_SECONDS = 5 * 60;

export const PLATFORM_AUDIENCE = "platform" as const;
export const TENANT_AUDIENCE = "tenant" as const;

const ISSUER = "myofficehrm-api";
const REFRESH_SECRET_BYTES = 32;
const OPAQUE_TOKEN_BYTES = 32;

/** `aud=platform` — the Account's global access token. */
export interface PlatformAccessClaims {
  /** Account id (`catalog.platform_users.id`). */
  sub: string;
  /** Platform session id. */
  psid: string;
}

/** `aud=tenant` — the tenant-entry access token. */
export interface TenantAccessClaims {
  /** Tenant principal id (`business.users.id`). */
  sub: string;
  /** Account id. */
  acct: string;
  /** Tenant id — a resolution source (adr/0008). */
  tid: string;
  /** Tenant session id (`business.sessions.id`). */
  sid: string;
  /** Parent platform session id. */
  psid: string;
}

export type MfaChallengePurpose = "mfa-challenge" | "mfa-step-up";

export interface MfaChallengeClaims {
  /** Account id. */
  sub: string;
  purpose: MfaChallengePurpose;
  /** Step-up only — the platform session the verification lands on. */
  psid?: string;
  /** Millisecond-precision issued-at — populated by verification; the
   *  credential-epoch check rejects challenges minted before the last
   *  credential-state change. Absent at mint input (set by the signer). */
  iatms?: number;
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

  // ── Platform access token (aud=platform) ────────────────────────────

  async signPlatformAccessToken(claims: PlatformAccessClaims): Promise<string> {
    return new SignJWT({ psid: claims.psid })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(claims.sub)
      .setAudience(PLATFORM_AUDIENCE)
      .setIssuer(ISSUER)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
      .sign(this.key);
  }

  /** Throws unless the token is a valid, unexpired `aud=platform` JWS. */
  async verifyPlatformAccessToken(
    token: string,
  ): Promise<PlatformAccessClaims> {
    const { payload } = await jwtVerify(token, this.key, {
      algorithms: ["HS256"],
      issuer: ISSUER,
      audience: PLATFORM_AUDIENCE,
      requiredClaims: ["sub", "psid", "aud"],
    });
    return { sub: payload.sub as string, psid: payload["psid"] as string };
  }

  // ── Tenant access token (aud=tenant) ────────────────────────────────

  async signTenantAccessToken(claims: TenantAccessClaims): Promise<string> {
    return new SignJWT({
      acct: claims.acct,
      tid: claims.tid,
      sid: claims.sid,
      psid: claims.psid,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(claims.sub)
      .setAudience(TENANT_AUDIENCE)
      .setIssuer(ISSUER)
      .setIssuedAt()
      .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
      .sign(this.key);
  }

  /** Throws unless the token is a valid, unexpired `aud=tenant` JWS. */
  async verifyTenantAccessToken(token: string): Promise<TenantAccessClaims> {
    const { payload } = await jwtVerify(token, this.key, {
      algorithms: ["HS256"],
      issuer: ISSUER,
      audience: TENANT_AUDIENCE,
      requiredClaims: ["sub", "acct", "tid", "sid", "psid", "aud"],
    });
    return {
      sub: payload.sub as string,
      acct: payload["acct"] as string,
      tid: payload["tid"] as string,
      sid: payload["sid"] as string,
      psid: payload["psid"] as string,
    };
  }

  // ── MFA challenge (short-lived bridge, not a session) ───────────────

  async signMfaChallenge(claims: MfaChallengeClaims): Promise<string> {
    return new SignJWT({
      purpose: claims.purpose,
      // Millisecond-precision issuance stamp — the credential-epoch check
      // needs finer granularity than the second-precision JWT iat, or a
      // legitimate challenge minted in the same second as a credential
      // change would false-reject (and the inverse ambiguity would leave
      // a same-second attack window).
      iatms: Date.now(),
      ...(claims.psid === undefined ? {} : { psid: claims.psid }),
    })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(claims.sub)
      .setIssuer(ISSUER)
      .setIssuedAt()
      .setExpirationTime(`${MFA_CHALLENGE_TTL_SECONDS}s`)
      .sign(this.key);
  }

  async verifyMfaChallenge(
    token: string,
    purpose: MfaChallengePurpose,
  ): Promise<MfaChallengeClaims> {
    const { payload } = await jwtVerify(token, this.key, {
      algorithms: ["HS256"],
      issuer: ISSUER,
      requiredClaims: ["sub", "purpose"],
    });
    // An access token carries `aud`; a challenge never does — the two
    // can never stand in for each other.
    if (payload.aud !== undefined || payload["purpose"] !== purpose) {
      throw new Error(`not an ${purpose} token`);
    }
    if (purpose === "mfa-step-up" && typeof payload["psid"] !== "string") {
      throw new Error("step-up challenge without a platform session");
    }
    return {
      sub: payload.sub as string,
      purpose,
      iatms: typeof payload["iatms"] === "number" ? payload["iatms"] : 0,
      ...(typeof payload["psid"] === "string" ? { psid: payload["psid"] } : {}),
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
    if (payload.aud !== undefined || payload["purpose"] !== "file-content") {
      throw new Error("not a file-content token");
    }
    return {
      sub: payload.sub as string,
      tid: payload["tid"] as string,
    };
  }

  // ── Refresh credential (opaque; sha256 at rest) ─────────────────────

  /**
   * `<platformSessionId>.<secret>` — the session-id segment is the row
   * locator; only sha256 of the whole string is stored, so a DB read
   * never yields a usable token.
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

  // ── Opaque tokens (sha256 at rest) ──────────────────────────────────

  mintOpaqueToken(): string {
    return randomBytes(OPAQUE_TOKEN_BYTES).toString("base64url");
  }

  /**
   * Invite token — `<tenantId>.<secret>`. Acceptance is platform-scoped
   * (no tenant context), so the token names the tenant whose RLS'd
   * `user_tokens` row to look up; the sha256 of the WHOLE string is the
   * stored hash, so the tenant segment is not forgeable onto another
   * tenant's row. The tenant id is a lookup target, never a resolution
   * source — the row match inside `withTenant()` is the authority.
   */
  mintInviteToken(tenantId: string): string {
    return `${tenantId}.${this.mintOpaqueToken()}`;
  }

  parseInviteToken(raw: string): { tenantId: string } | undefined {
    const dot = raw.indexOf(".");
    if (dot <= 0 || dot === raw.length - 1) return undefined;
    const tenantId = raw.slice(0, dot);
    return /^[0-9a-f-]{36}$/i.test(tenantId) ? { tenantId } : undefined;
  }
}
