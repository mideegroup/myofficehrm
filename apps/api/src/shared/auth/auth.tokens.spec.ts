import type { ConfigService } from "@nestjs/config";

import type { Env } from "../config/env.schema.js";
import { describe, expect, it } from "vitest";

import { AuthTokenService } from "./auth.tokens.js";

/**
 * Token mechanics (adr/0006 as amended by adr/0008): the two HS256
 * access-token audiences (never interchangeable — verification REQUIRES
 * the expected `aud`), MFA challenges (no `tid`), refresh-credential
 * format + sha256-at-rest, invite tokens, and the CSRF HMAC derivation —
 * pure, no DB.
 */
const SECRET = "a".repeat(48);
const ACCOUNT = "00000000-0000-4000-8000-000000000a01";
const PRINCIPAL = "00000000-0000-4000-8000-000000000101";
const TENANT = "00000000-0000-4000-8000-00000000000a";
const SID = "00000000-0000-4000-8000-000000000501";
const PSID = "00000000-0000-4000-8000-000000000601";

function serviceWith(secret?: string): AuthTokenService {
  const config = {
    get: (key: string) => (key === "AUTH_TOKEN_SECRET" ? secret : undefined),
  } as unknown as ConfigService<Env, true>;
  return new AuthTokenService(config);
}

const tenantClaims = {
  sub: PRINCIPAL,
  acct: ACCOUNT,
  tid: TENANT,
  sid: SID,
  psid: PSID,
};

describe("platform access token — aud=platform", () => {
  it("signs and verifies the Account + platform session claims", async () => {
    const tokens = serviceWith(SECRET);
    const jwt = await tokens.signPlatformAccessToken({
      sub: ACCOUNT,
      psid: PSID,
    });
    await expect(tokens.verifyPlatformAccessToken(jwt)).resolves.toEqual({
      sub: ACCOUNT,
      psid: PSID,
    });
  });

  it("is rejected by the tenant verifier (audience mismatch)", async () => {
    const tokens = serviceWith(SECRET);
    const jwt = await tokens.signPlatformAccessToken({
      sub: ACCOUNT,
      psid: PSID,
    });
    await expect(tokens.verifyTenantAccessToken(jwt)).rejects.toThrow();
  });

  it("rejects a token signed with a different key, and garbage", async () => {
    const a = serviceWith(SECRET);
    const b = serviceWith("b".repeat(48));
    const jwt = await a.signPlatformAccessToken({ sub: ACCOUNT, psid: PSID });
    await expect(b.verifyPlatformAccessToken(jwt)).rejects.toThrow();
    await expect(a.verifyPlatformAccessToken("not-a-jwt")).rejects.toThrow();
  });
});

describe("tenant access token — aud=tenant", () => {
  it("signs and verifies principal/account/tenant/session claims", async () => {
    const tokens = serviceWith(SECRET);
    const jwt = await tokens.signTenantAccessToken(tenantClaims);
    await expect(tokens.verifyTenantAccessToken(jwt)).resolves.toEqual(
      tenantClaims,
    );
  });

  it("is rejected by the platform verifier (audience mismatch)", async () => {
    const tokens = serviceWith(SECRET);
    const jwt = await tokens.signTenantAccessToken(tenantClaims);
    await expect(tokens.verifyPlatformAccessToken(jwt)).rejects.toThrow();
  });
});

describe("mfa challenge — short-lived bridge, not a session", () => {
  it("round-trips without a tenant and rejects access tokens as challenges", async () => {
    const tokens = serviceWith(SECRET);
    const challenge = await tokens.signMfaChallenge({
      sub: ACCOUNT,
      purpose: "mfa-challenge",
    });
    const claims = await tokens.verifyMfaChallenge(challenge, "mfa-challenge");
    expect(claims).toEqual({
      sub: ACCOUNT,
      purpose: "mfa-challenge",
      iatms: expect.any(Number),
    });
    expect(claims).not.toHaveProperty("tid");

    const access = await tokens.signPlatformAccessToken({
      sub: ACCOUNT,
      psid: PSID,
    });
    await expect(
      tokens.verifyMfaChallenge(access, "mfa-challenge"),
    ).rejects.toThrow();
    // A challenge is never an access token either.
    await expect(tokens.verifyPlatformAccessToken(challenge)).rejects.toThrow();
  });

  it("purposes are pinned — a login challenge is not a step-up challenge", async () => {
    const tokens = serviceWith(SECRET);
    const login = await tokens.signMfaChallenge({
      sub: ACCOUNT,
      purpose: "mfa-challenge",
    });
    await expect(
      tokens.verifyMfaChallenge(login, "mfa-step-up"),
    ).rejects.toThrow();
    const stepUp = await tokens.signMfaChallenge({
      sub: ACCOUNT,
      purpose: "mfa-step-up",
      psid: PSID,
    });
    await expect(
      tokens.verifyMfaChallenge(stepUp, "mfa-step-up"),
    ).resolves.toEqual({
      sub: ACCOUNT,
      purpose: "mfa-step-up",
      psid: PSID,
      iatms: expect.any(Number),
    });
  });
});

describe("refresh credential — opaque, sha256 at rest", () => {
  it("mints <sessionId>.<secret> and parses it back", () => {
    const tokens = serviceWith(SECRET);
    const raw = tokens.mintRefreshToken("session-1");
    expect(raw.startsWith("session-1.")).toBe(true);
    expect(tokens.parseRefreshToken(raw)).toEqual({
      sessionId: "session-1",
      secret: raw.slice("session-1.".length),
    });
    expect(raw.length).toBeGreaterThan(40);
  });

  it("parse rejects malformed shapes", () => {
    const tokens = serviceWith(SECRET);
    expect(tokens.parseRefreshToken("nosep")).toBeUndefined();
    expect(tokens.parseRefreshToken(".hastail")).toBeUndefined();
    expect(tokens.parseRefreshToken("head.")).toBeUndefined();
  });

  it("hashToken is sha256 hex — the stored form is never the raw token", () => {
    const tokens = serviceWith(SECRET);
    const hash = tokens.hashToken("session-1.secret");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain("session-1");
  });
});

describe("invite token — names its tenant for platform-scoped acceptance", () => {
  it("mints <tenantId>.<secret> and parses the tenant back", () => {
    const tokens = serviceWith(SECRET);
    const raw = tokens.mintInviteToken(TENANT);
    expect(raw.startsWith(`${TENANT}.`)).toBe(true);
    expect(tokens.parseInviteToken(raw)).toEqual({ tenantId: TENANT });
    expect(tokens.parseInviteToken("not-a-uuid.secret")).toBeUndefined();
    expect(tokens.parseInviteToken("nosep")).toBeUndefined();
  });
});

describe("csrf material — HMAC bound to the httpOnly cookie", () => {
  it("derives a deterministic token; verifies it constant-time", () => {
    const tokens = serviceWith(SECRET);
    const { cookieValue, csrfToken } = tokens.issueCsrfMaterial();
    expect(tokens.deriveCsrfToken(cookieValue)).toBe(csrfToken);
    expect(tokens.verifyCsrfToken(cookieValue, csrfToken)).toBe(true);
    expect(tokens.verifyCsrfToken(cookieValue, "forged")).toBe(false);
    expect(tokens.verifyCsrfToken("other-cookie", csrfToken)).toBe(false);
  });
});

describe("ephemeral key fallback (adr/0006)", () => {
  it("generates a random key when AUTH_TOKEN_SECRET is unset", async () => {
    const tokens = serviceWith(undefined);
    const jwt = await tokens.signPlatformAccessToken({
      sub: ACCOUNT,
      psid: PSID,
    });
    await expect(tokens.verifyPlatformAccessToken(jwt)).resolves.toMatchObject({
      sub: ACCOUNT,
    });
  });
});
