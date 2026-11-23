import type { ConfigService } from "@nestjs/config";

import type { Env } from "../config/env.schema.js";
import { describe, expect, it } from "vitest";

import { AuthTokenService } from "./auth.tokens.js";

/**
 * Token mechanics (adr/0006): HS256 access JWTs, MFA challenges,
 * refresh-credential format + sha256-at-rest, and the CSRF
 * HMAC derivation — pure, no DB.
 */
const SECRET = "a".repeat(48);

function serviceWith(secret?: string): AuthTokenService {
  const config = {
    get: (key: string) => (key === "AUTH_TOKEN_SECRET" ? secret : undefined),
  } as unknown as ConfigService<Env, true>;
  return new AuthTokenService(config);
}

describe("access token — HS256 JWS", () => {
  it("signs and verifies sub/sid/tid claims", async () => {
    const tokens = serviceWith(SECRET);
    const jwt = await tokens.signAccessToken({
      sub: "user-1",
      sid: "session-1",
      tid: "tenant-1",
    });
    const claims = await tokens.verifyAccessToken(jwt);
    expect(claims).toEqual({
      sub: "user-1",
      sid: "session-1",
      tid: "tenant-1",
    });
  });

  it("rejects a token signed with a different key", async () => {
    const a = serviceWith(SECRET);
    const b = serviceWith("b".repeat(48));
    const jwt = await a.signAccessToken({
      sub: "u",
      sid: "s",
      tid: "t",
    });
    await expect(b.verifyAccessToken(jwt)).rejects.toThrow();
  });

  it("rejects garbage", async () => {
    const tokens = serviceWith(SECRET);
    await expect(tokens.verifyAccessToken("not-a-jwt")).rejects.toThrow();
  });
});

describe("mfa challenge — short-lived bridge, not a session", () => {
  it("round-trips and rejects access tokens as challenges", async () => {
    const tokens = serviceWith(SECRET);
    const challenge = await tokens.signMfaChallenge({
      sub: "user-1",
      tid: "tenant-1",
    });
    const claims = await tokens.verifyMfaChallenge(challenge);
    expect(claims).toEqual({ sub: "user-1", tid: "tenant-1" });

    const access = await tokens.signAccessToken({
      sub: "u",
      sid: "s",
      tid: "t",
    });
    await expect(tokens.verifyMfaChallenge(access)).rejects.toThrow();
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
    const jwt = await tokens.signAccessToken({ sub: "u", sid: "s", tid: "t" });
    await expect(tokens.verifyAccessToken(jwt)).resolves.toMatchObject({
      sub: "u",
    });
  });
});
