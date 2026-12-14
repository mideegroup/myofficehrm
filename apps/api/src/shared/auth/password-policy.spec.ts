import { describe, expect, it } from "vitest";

import {
  applySaasPrivilegedMfaPolicy,
  checkComplexity,
  DEFAULT_PLATFORM_CREDENTIAL_POLICY,
  DEFAULT_SECURITY_POLICY,
  evaluateMfaEntry,
  isLockedOut,
  normalizeEmail,
  parsePlatformCredentialPolicy,
  passwordChangeRequired,
  passwordProfile,
  progressiveDelayMs,
  toSecurityPolicyView,
} from "./password-policy.js";

/**
 * The layered password policy (adr/0008, 03 §2/§3, 07 §1) — the pure
 * half: the platform credential policy (complexity, progressive delay,
 * soft lock) and the tenant ENTRY policy (profile/age →
 * passwordChangeRequired; the fail-closed MFA/SSO decision).
 */
const DAY = 24 * 60 * 60 * 1000;

describe("platform credential policy", () => {
  it("defaults when the platform setting is unset; field-wise over defaults", () => {
    expect(parsePlatformCredentialPolicy(undefined)).toEqual(
      DEFAULT_PLATFORM_CREDENTIAL_POLICY,
    );
    const p = parsePlatformCredentialPolicy({
      minLength: 16,
      lockout: { softLockAttempts: 4 },
      historyCount: "bogus",
    });
    expect(p.minLength).toBe(16);
    expect(p.lockout.softLockAttempts).toBe(4);
    expect(p.lockout.windowMinutes).toBe(
      DEFAULT_PLATFORM_CREDENTIAL_POLICY.lockout.windowMinutes,
    );
    expect(p.historyCount).toBe(
      DEFAULT_PLATFORM_CREDENTIAL_POLICY.historyCount,
    );
  });

  it("never lowers the length floor below 8", () => {
    expect(parsePlatformCredentialPolicy({ minLength: 2 }).minLength).toBe(8);
  });

  it("progressive delay: free attempts, then doubling, capped", () => {
    const policy = DEFAULT_PLATFORM_CREDENTIAL_POLICY;
    const free = policy.lockout.freeAttempts;
    expect(progressiveDelayMs(free - 1, policy)).toBe(0);
    expect(progressiveDelayMs(free, policy)).toBe(1000);
    expect(progressiveDelayMs(free + 1, policy)).toBe(2000);
    expect(progressiveDelayMs(free + 20, policy)).toBe(30_000);
  });
});

describe("checkComplexity", () => {
  const policy = {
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

describe("passwordProfile — the non-secret profile recorded at set time", () => {
  it("records length + the lower|upper|digit|special bitmask", () => {
    expect(passwordProfile("abc")).toEqual({ length: 3, classes: 1 });
    expect(passwordProfile("aB3!")).toEqual({ length: 4, classes: 15 });
  });
});

describe("tenant entry policy — passwordChangeRequired", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const policy = {
    ...DEFAULT_SECURITY_POLICY,
    minPasswordLength: 14,
    requiredPasswordClasses: 1 | 2 | 4,
    maxPasswordAgeDays: 90,
  };
  const ok = {
    passwordProfileLength: 16,
    passwordProfileClasses: 7,
    lastPasswordChangeAt: new Date(now.getTime() - 10 * DAY),
  };

  it("passes a profile meeting the floor", () => {
    expect(passwordChangeRequired(ok, policy, now)).toBe(false);
  });

  it("fails a short profile, a missing class, or an aged password", () => {
    expect(
      passwordChangeRequired({ ...ok, passwordProfileLength: 12 }, policy, now),
    ).toBe(true);
    expect(
      passwordChangeRequired({ ...ok, passwordProfileClasses: 3 }, policy, now),
    ).toBe(true);
    expect(
      passwordChangeRequired(
        { ...ok, lastPasswordChangeAt: new Date(now.getTime() - 91 * DAY) },
        policy,
        now,
      ),
    ).toBe(true);
  });

  it("a password-less (SSO-only) Account never fails the password half", () => {
    expect(
      passwordChangeRequired(
        {
          passwordProfileLength: null,
          passwordProfileClasses: null,
          lastPasswordChangeAt: null,
        },
        policy,
        now,
      ),
    ).toBe(false);
  });

  it("defaults when the tenant has no row", () => {
    expect(toSecurityPolicyView(undefined)).toEqual(DEFAULT_SECURITY_POLICY);
  });
});

describe("tenant entry policy — evaluateMfaEntry (fail-closed)", () => {
  const base = { ...DEFAULT_SECURITY_POLICY, requireMfa: true };

  it("not required → enter", () => {
    expect(
      evaluateMfaEntry({
        policy: DEFAULT_SECURITY_POLICY,
        mfaEnabled: false,
        mfaVerifiedAt: null,
      }),
    ).toEqual({ kind: "enter" });
  });

  it("required + not enrolled → enrollment required", () => {
    expect(
      evaluateMfaEntry({
        policy: base,
        mfaEnabled: false,
        mfaVerifiedAt: null,
      }),
    ).toEqual({ kind: "enrollment-required" });
  });

  it("required + enrolled + unverified session → step-up", () => {
    expect(
      evaluateMfaEntry({ policy: base, mfaEnabled: true, mfaVerifiedAt: null }),
    ).toEqual({ kind: "step-up-required" });
  });

  it("required + verified session → enter (no double 2FA)", () => {
    expect(
      evaluateMfaEntry({
        policy: base,
        mfaEnabled: true,
        mfaVerifiedAt: new Date(),
      }),
    ).toEqual({ kind: "enter" });
  });

  it("enrolled method not allowed → denied; sso_enforced → denied", () => {
    expect(
      evaluateMfaEntry({
        policy: { ...base, allowedMfaMethods: [] },
        mfaEnabled: true,
        mfaVerifiedAt: new Date(),
      }),
    ).toEqual({ kind: "denied", reason: "mfa-method-not-allowed" });
    expect(
      evaluateMfaEntry({
        policy: { ...DEFAULT_SECURITY_POLICY, ssoEnforced: true },
        mfaEnabled: true,
        mfaVerifiedAt: new Date(),
      }),
    ).toEqual({ kind: "denied", reason: "sso-enforced" });
  });
});

describe("role-based MFA when DEPLOYMENT_TOPOLOGY=saas", () => {
  const baseNoMfa = { ...DEFAULT_SECURITY_POLICY, requireMfa: false };
  const decide = (input: {
    roleKeys?: readonly string[];
    topology?: Parameters<typeof applySaasPrivilegedMfaPolicy>[1];
    policy?: typeof baseNoMfa;
    mfaEnabled: boolean;
    mfaVerifiedAt: Date | null;
  }) =>
    evaluateMfaEntry({
      policy: applySaasPrivilegedMfaPolicy(
        input.policy ?? baseNoMfa,
        input.topology ?? "saas",
        input.roleKeys,
      ),
      mfaEnabled: input.mfaEnabled,
      mfaVerifiedAt: input.mfaVerifiedAt,
    });

  it("tenant-admin → enrollment required when MFA is disabled", () => {
    expect(
      decide({
        roleKeys: ["tenant-admin"],
        mfaEnabled: false,
        mfaVerifiedAt: null,
      }),
    ).toEqual({ kind: "enrollment-required" });
  });

  it("system-administrator → enrollment required when MFA is disabled", () => {
    expect(
      decide({
        roleKeys: ["system-administrator"],
        mfaEnabled: false,
        mfaVerifiedAt: null,
      }),
    ).toEqual({ kind: "enrollment-required" });
  });

  it("tenant-admin → step-up required when enrolled but the session is unverified", () => {
    expect(
      decide({
        roleKeys: ["tenant-admin"],
        mfaEnabled: true,
        mfaVerifiedAt: null,
      }),
    ).toEqual({ kind: "step-up-required" });
  });

  it("system-administrator → step-up required when enrolled but the session is unverified", () => {
    expect(
      decide({
        roleKeys: ["system-administrator"],
        mfaEnabled: true,
        mfaVerifiedAt: null,
      }),
    ).toEqual({ kind: "step-up-required" });
  });

  it.each(["tenant-admin", "system-administrator"])(
    "%s → enter when MFA is verified",
    (roleKey) => {
      expect(
        decide({
          roleKeys: [roleKey],
          mfaEnabled: true,
          mfaVerifiedAt: new Date(),
        }),
      ).toEqual({ kind: "enter" });
    },
  );

  it("non-privileged roles with tenant requireMfa=false → enter", () => {
    expect(
      decide({
        roleKeys: ["manager"],
        mfaEnabled: false,
        mfaVerifiedAt: null,
      }),
    ).toEqual({ kind: "enter" });
  });

  it("no roles with tenant requireMfa=false → enter", () => {
    expect(
      decide({ roleKeys: [], mfaEnabled: false, mfaVerifiedAt: null }),
    ).toEqual({ kind: "enter" });
  });

  it("undefined roleKeys with tenant requireMfa=false → enter", () => {
    expect(decide({ mfaEnabled: false, mfaVerifiedAt: null })).toEqual({
      kind: "enter",
    });
  });

  it.each(["selfhosted", "dedicated"] as const)(
    "DEPLOYMENT_TOPOLOGY=%s does not imply MFA for privileged roles",
    (topology) => {
      expect(
        decide({
          topology,
          roleKeys: ["tenant-admin"],
          mfaEnabled: false,
          mfaVerifiedAt: null,
        }),
      ).toEqual({ kind: "enter" });
    },
  );

  it("a privileged role under a tenant-wide requireMfa=true policy still follows the same outcome machine", () => {
    expect(
      decide({
        policy: { ...baseNoMfa, requireMfa: true },
        roleKeys: ["tenant-admin"],
        mfaEnabled: false,
        mfaVerifiedAt: null,
      }),
    ).toEqual({ kind: "enrollment-required" });
  });

  it("a legacy empty method list does not lock out a verified privileged administrator", () => {
    expect(
      decide({
        policy: { ...baseNoMfa, allowedMfaMethods: [] },
        roleKeys: ["tenant-admin"],
        mfaEnabled: true,
        mfaVerifiedAt: new Date(),
      }),
    ).toEqual({ kind: "enter" });
  });
});

describe("isLockedOut — the account-wide soft lock", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  it("is locked only while lockedUntil is in the future", () => {
    expect(isLockedOut(new Date(now.getTime() + 60_000), now)).toBe(true);
    expect(isLockedOut(new Date(now.getTime() - 60_000), now)).toBe(false);
    expect(isLockedOut(null, now)).toBe(false);
  });
});

describe("normalizeEmail", () => {
  it("lowercases and trims", () => {
    expect(normalizeEmail("  Jane.Doe@Example.COM ")).toBe(
      "jane.doe@example.com",
    );
  });
});
