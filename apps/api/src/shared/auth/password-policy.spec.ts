import { describe, expect, it } from "vitest";

import {
  checkComplexity,
  DEFAULT_PASSWORD_POLICY,
  isLockedOut,
  isPasswordExpired,
  lockoutUntil,
  normalizeEmail,
  toPolicyView,
} from "./password-policy.js";

/**
 * `PasswordPolicy` evaluation (03 §3, 07 §1) — the pure half: complexity
 * rules, expiry from `lastPasswordChangeAt` × `expiryDays`, lockout
 * windows, and the row → defaults resolution.
 */
const DAY = 24 * 60 * 60 * 1000;

describe("toPolicyView — tenant row first, defaults when absent", () => {
  it("returns DEFAULT_PASSWORD_POLICY for an absent row", () => {
    expect(toPolicyView(undefined)).toEqual(DEFAULT_PASSWORD_POLICY);
  });
});

describe("checkComplexity", () => {
  const policy = {
    ...DEFAULT_PASSWORD_POLICY,
    minLength: 12,
    requireUppercase: true,
    requireLowercase: true,
    requireDigit: true,
    requireSpecial: true,
  };

  it("accepts a password satisfying every rule", () => {
    expect(checkComplexity("Str0ng!Passw0rd", policy)).toEqual([]);
  });

  it("reports each violated rule", () => {
    expect(checkComplexity("weak", policy)).toEqual([
      "min-length",
      "require-uppercase",
      "require-digit",
      "require-special",
    ]);
  });

  it("skips rules the policy does not require", () => {
    const relaxed = {
      ...policy,
      requireUppercase: false,
      requireDigit: false,
      requireSpecial: false,
    };
    expect(checkComplexity("alllowercase", relaxed)).toEqual([]);
  });
});

describe("isPasswordExpired — lastPasswordChangeAt vs expiryDays", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const policy = { ...DEFAULT_PASSWORD_POLICY, expiryDays: 90 };

  it("is not expired inside the window", () => {
    const changed = new Date(now.getTime() - 89 * DAY);
    expect(isPasswordExpired(changed, policy, now)).toBe(false);
  });

  it("is expired past the window", () => {
    const changed = new Date(now.getTime() - 91 * DAY);
    expect(isPasswordExpired(changed, policy, now)).toBe(true);
  });

  it("null lastPasswordChangeAt reads as not-expired", () => {
    expect(isPasswordExpired(null, policy, now)).toBe(false);
  });
});

describe("lockout — failedLoginAttempts/lockedUntil vs policy", () => {
  const now = new Date("2026-01-01T00:00:00Z");

  it("is locked only while lockedUntil is in the future", () => {
    expect(isLockedOut(new Date(now.getTime() + 60_000), now)).toBe(true);
    expect(isLockedOut(new Date(now.getTime() - 60_000), now)).toBe(false);
    expect(isLockedOut(null, now)).toBe(false);
  });

  it("lockoutUntil applies lockoutDurationMinutes", () => {
    const until = lockoutUntil(
      { ...DEFAULT_PASSWORD_POLICY, lockoutDurationMinutes: 15 },
      now,
    );
    expect(until.getTime() - now.getTime()).toBe(15 * 60 * 1000);
  });
});

describe("normalizeEmail", () => {
  it("lowercases and trims", () => {
    expect(normalizeEmail("  Jane.Doe@Example.COM ")).toBe(
      "jane.doe@example.com",
    );
  });
});
