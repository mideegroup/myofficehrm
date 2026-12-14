import {
  PASSWORD_CLASS,
  SEED_ADMIN_ROLE_KEY,
  SEED_SECURITY_POLICY,
  SEED_SYSADMIN_ROLE_KEY,
  type SecurityPolicyRow,
} from "@myofficehrm/db-business";

import type { Env } from "../config/env.schema.js";
import type { AccountCredentialFacts } from "./account-ports.js";

/**
 * The LAYERED password policy (adr/0008, spec 03 §2/§3, `07` §1) — pure
 * evaluation, living in `shared/` because both `catalog/accounts` (the
 * credential side) and the tenant-entry path (`select-tenant`, the
 * guard) consume it.
 *
 *  1. **Platform credential policy** — catalog `platform_settings` key
 *     `account.password_policy` (code defaults below when unset). Owns
 *     the ONE credential: complexity floor, history
 *     (`account_password_history`), and lockout (progressive per
 *     (account, ip) + the account-wide soft lock).
 *  2. **Tenant entry policy** — the tenant's `business.security_policies`
 *     singleton. Gates ENTRY only: the Account's non-secret password
 *     profile + last change vs the tenant floor → `passwordChangeRequired`
 *     for that tenant, never a silent pass; MFA requirements. Tenant
 *     lockout/history are retired.
 */

// ── 1. Platform credential policy ─────────────────────────────────────

export const PLATFORM_PASSWORD_POLICY_KEY = "account.password_policy";

export interface PlatformCredentialPolicy {
  minLength: number;
  requireUppercase: boolean;
  requireLowercase: boolean;
  requireDigit: boolean;
  requireSpecial: boolean;
  /** Last N hashes rejected on reuse (`account_password_history`). */
  historyCount: number;
  /** Progressive lockout keyed on (account, ip), counted from failed
   *  `login` rows in `account_auth_events` within the window. */
  lockout: {
    windowMinutes: number;
    /** Failures per (account, ip) before the progressive delay starts. */
    freeAttempts: number;
    /** Failures per (account, ip) that soft-lock that pair for the
     *  rest of the window. */
    softLockAttempts: number;
    /** Account-wide consecutive failures (any ip) before the secondary
     *  account-wide soft lock — deliberately higher, so one attacker
     *  cannot lock a person out of every tenant cheaply. */
    accountSoftLockAttempts: number;
    accountSoftLockMinutes: number;
  };
}

/** OWASP/NIST-baseline defaults when the platform setting is unset. */
export const DEFAULT_PLATFORM_CREDENTIAL_POLICY: PlatformCredentialPolicy = {
  minLength: 12,
  requireUppercase: true,
  requireLowercase: true,
  requireDigit: true,
  requireSpecial: false,
  historyCount: 5,
  lockout: {
    windowMinutes: 15,
    freeAttempts: 3,
    softLockAttempts: 10,
    accountSoftLockAttempts: 50,
    accountSoftLockMinutes: 15,
  },
};

const num = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : fallback;
const bool = (v: unknown, fallback: boolean): boolean =>
  typeof v === "boolean" ? v : fallback;

/** `platform_settings.value` JSON → policy, field-wise over defaults (a
 *  malformed key falls back rather than disabling the floor). */
export function parsePlatformCredentialPolicy(
  value: unknown,
): PlatformCredentialPolicy {
  const d = DEFAULT_PLATFORM_CREDENTIAL_POLICY;
  if (typeof value !== "object" || value === null) return d;
  const v = value as Record<string, unknown>;
  const l = (
    typeof v["lockout"] === "object" && v["lockout"] !== null
      ? v["lockout"]
      : {}
  ) as Record<string, unknown>;
  return {
    minLength: Math.max(8, num(v["minLength"], d.minLength)),
    requireUppercase: bool(v["requireUppercase"], d.requireUppercase),
    requireLowercase: bool(v["requireLowercase"], d.requireLowercase),
    requireDigit: bool(v["requireDigit"], d.requireDigit),
    requireSpecial: bool(v["requireSpecial"], d.requireSpecial),
    historyCount: num(v["historyCount"], d.historyCount),
    lockout: {
      windowMinutes: num(l["windowMinutes"], d.lockout.windowMinutes),
      freeAttempts: num(l["freeAttempts"], d.lockout.freeAttempts),
      softLockAttempts: num(l["softLockAttempts"], d.lockout.softLockAttempts),
      accountSoftLockAttempts: num(
        l["accountSoftLockAttempts"],
        d.lockout.accountSoftLockAttempts,
      ),
      accountSoftLockMinutes: num(
        l["accountSoftLockMinutes"],
        d.lockout.accountSoftLockMinutes,
      ),
    },
  };
}

/** Complexity violations — the human-readable rule ids land in details. */
export function checkComplexity(
  password: string,
  policy: Pick<
    PlatformCredentialPolicy,
    | "minLength"
    | "requireUppercase"
    | "requireLowercase"
    | "requireDigit"
    | "requireSpecial"
  >,
): string[] {
  const violations: string[] = [];
  if (password.length < policy.minLength) violations.push("min-length");
  if (policy.requireUppercase && !/[A-Z]/.test(password))
    violations.push("require-uppercase");
  if (policy.requireLowercase && !/[a-z]/.test(password))
    violations.push("require-lowercase");
  if (policy.requireDigit && !/[0-9]/.test(password))
    violations.push("require-digit");
  if (policy.requireSpecial && !/[^A-Za-z0-9]/.test(password))
    violations.push("require-special");
  return violations;
}

/**
 * The non-secret password profile recorded at set time (spec 03 §2):
 * length + character-class bitmask (lower=1|upper=2|digit=4|special=8).
 */
export function passwordProfile(password: string): {
  length: number;
  classes: number;
} {
  let classes = 0;
  if (/[a-z]/.test(password)) classes |= PASSWORD_CLASS.lower;
  if (/[A-Z]/.test(password)) classes |= PASSWORD_CLASS.upper;
  if (/[0-9]/.test(password)) classes |= PASSWORD_CLASS.digit;
  if (/[^A-Za-z0-9]/.test(password)) classes |= PASSWORD_CLASS.special;
  return { length: Math.min(password.length, 32767), classes };
}

/**
 * Progressive delay for the next attempt from (account, ip) given the
 * failures already counted in the window: zero for the first
 * `freeAttempts`, then doubling from 1s, capped at 30s. Returned in ms.
 */
export function progressiveDelayMs(
  failures: number,
  policy: PlatformCredentialPolicy,
): number {
  const over = failures - policy.lockout.freeAttempts;
  if (over < 0) return 0;
  return Math.min(30_000, 1000 * 2 ** over);
}

/** `lockedUntil` in the future — the account-wide soft lock. */
export function isLockedOut(lockedUntil: Date | null, now: Date): boolean {
  return lockedUntil !== null && lockedUntil.getTime() > now.getTime();
}

/** Lowercase+trim — the `normalizedEmail` uniqueness form (spec 03 §2/§3). */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// ── 2. Tenant entry policy (business.security_policies) ───────────────

export interface SecurityPolicyView {
  requireMfa: boolean;
  allowedMfaMethods: readonly string[];
  sessionIdleMinutes: number;
  sessionAbsoluteMinutes: number;
  ssoEnforced: boolean;
  minPasswordLength: number;
  requiredPasswordClasses: number;
  maxPasswordAgeDays: number | null;
}

/**
 * Sane defaults when a tenant has no row — derived from
 * SEED_SECURITY_POLICY so "seeded" and "absent-but-closed" agree.
 */
export const DEFAULT_SECURITY_POLICY: SecurityPolicyView = {
  ...SEED_SECURITY_POLICY,
};

export function toSecurityPolicyView(
  row: SecurityPolicyRow | undefined,
): SecurityPolicyView {
  if (row === undefined) return DEFAULT_SECURITY_POLICY;
  return {
    requireMfa: row.requireMfa,
    allowedMfaMethods: row.allowedMfaMethods,
    sessionIdleMinutes: row.sessionIdleMinutes,
    sessionAbsoluteMinutes: row.sessionAbsoluteMinutes,
    ssoEnforced: row.ssoEnforced,
    minPasswordLength: row.minPasswordLength,
    requiredPasswordClasses: row.requiredPasswordClasses,
    maxPasswordAgeDays: row.maxPasswordAgeDays,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Password half of the entry policy — `true` = this tenant requires a
 * password change: the profile is shorter than `minPasswordLength`, is
 * missing a `requiredPasswordClasses` bit, or the last change is older
 * than `maxPasswordAgeDays`. A password-less (SSO-only) Account with no
 * profile never fails the password half. A null `lastPasswordChangeAt`
 * on a password Account reads as "set before tracking" — not aged.
 */
export function passwordChangeRequired(
  facts: Pick<
    AccountCredentialFacts,
    "passwordProfileLength" | "passwordProfileClasses" | "lastPasswordChangeAt"
  >,
  policy: SecurityPolicyView,
  now: Date,
): boolean {
  if (facts.passwordProfileLength !== null) {
    if (facts.passwordProfileLength < policy.minPasswordLength) return true;
  }
  if (facts.passwordProfileClasses !== null) {
    const required = policy.requiredPasswordClasses;
    if ((facts.passwordProfileClasses & required) !== required) return true;
  }
  if (
    policy.maxPasswordAgeDays !== null &&
    facts.lastPasswordChangeAt !== null
  ) {
    if (
      now.getTime() - facts.lastPasswordChangeAt.getTime() >
      policy.maxPasswordAgeDays * DAY_MS
    ) {
      return true;
    }
  }
  return false;
}

export type MfaEntryDecision =
  | { kind: "enter" }
  | { kind: "enrollment-required" }
  | { kind: "step-up-required" }
  | { kind: "denied"; reason: "mfa-method-not-allowed" | "sso-enforced" };

/**
 * The seeded privileged roles for which SaaS implies MFA (07 §1). Role-key
 * based, not permission-key based: canon binds the privilege to the roles
 * themselves (`03` §10); tenants can grant individual permissions without
 * accidentally widening the MFA mandate to custom bundles.
 */
export const SAAS_PRIVILEGED_ROLE_KEYS: readonly string[] = [
  SEED_ADMIN_ROLE_KEY,
  SEED_SYSADMIN_ROLE_KEY,
];

/**
 * Apply the SaaS privileged-role MFA mandate to a tenant entry policy.
 * Topology is explicit configuration, never inferred from the tenant
 * resolution source: self-hosted and dedicated deployments keep the
 * tenant-controlled `requireMfa` flag, while SaaS strengthens it for the
 * seeded privileged roles only. The pure policy object stays the input to
 * `evaluateMfaEntry`, so MFA outcomes remain single-sourced.
 */
export function applySaasPrivilegedMfaPolicy(
  policy: SecurityPolicyView,
  deploymentTopology: Env["DEPLOYMENT_TOPOLOGY"],
  roleKeys?: readonly string[],
): SecurityPolicyView {
  const privileged =
    roleKeys?.some((key) => SAAS_PRIVILEGED_ROLE_KEYS.includes(key)) ?? false;
  if (!(deploymentTopology === "saas" && privileged)) return policy;
  return {
    ...policy,
    requireMfa: true,
    // Rows written before the SaaS policy-write guard may carry an empty
    // method list. TOTP is the only supported method, so the mandate heals
    // that legacy state to the default rather than converting it into an
    // unrecoverable privileged-administrator lockout.
    allowedMfaMethods:
      policy.allowedMfaMethods.length === 0
        ? ["totp"]
        : policy.allowedMfaMethods,
  };
}

/**
 * The fail-closed MFA/SSO half of the entry policy (adr/0008):
 *  - `ssoEnforced` → denied (reserved — there is no SSO path yet);
 *  - MFA required and the Account not enrolled → enrollment required;
 *  - enrolled with a method the tenant does not allow → denied;
 *  - required + enrolled but the platform session not MFA-verified →
 *    step-up required;
 *  - otherwise enter — an MFA-verified session enters immediately (no
 *    double 2FA).
 */
export function evaluateMfaEntry(input: {
  policy: SecurityPolicyView;
  mfaEnabled: boolean;
  mfaVerifiedAt: Date | null;
  /** Enrolled method — TOTP is the only method today. */
  method?: "totp";
}): MfaEntryDecision {
  const { policy } = input;
  if (policy.ssoEnforced) return { kind: "denied", reason: "sso-enforced" };
  if (!policy.requireMfa) return { kind: "enter" };
  if (!input.mfaEnabled) return { kind: "enrollment-required" };
  if (!policy.allowedMfaMethods.includes(input.method ?? "totp")) {
    return { kind: "denied", reason: "mfa-method-not-allowed" };
  }
  if (input.mfaVerifiedAt === null) return { kind: "step-up-required" };
  return { kind: "enter" };
}
