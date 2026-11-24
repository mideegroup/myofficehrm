import {
  SEED_PASSWORD_POLICY,
  type PasswordPolicyRow,
} from "@myofficehrm/db-business";

/**
 * `PasswordPolicy` consumer (spec 03 §3, `07` §1) — the pure evaluation
 * half, living in `shared/` because BOTH the guard (principal
 * `passwordChangeRequired`) and the platform auth services
 * (login/change/reset enforcement) consume it, and `platform/` code may
 * reach `shared/`, never the reverse.
 *
 * Resolution: the tenant-scoped `password_policies` row when present,
 * `DEFAULT_PASSWORD_POLICY` when absent (P1-T5's tenant seeding owns
 * writing the row; an absent policy must still fail closed to sane
 * defaults).
 */

export interface PasswordPolicyView {
  minLength: number;
  requireUppercase: boolean;
  requireLowercase: boolean;
  requireDigit: boolean;
  requireSpecial: boolean;
  /** Days before a password must be changed (measured from
   *  `lastPasswordChangeAt`). */
  expiryDays: number;
  /** Last N hashes rejected on reuse (`PasswordHistory`). */
  historyCount: number;
  lockoutAttempts: number;
  lockoutDurationMinutes: number;
}

/**
 * OWASP-baseline defaults — a tenant without a row still gets policy.
 * Derived from SEED_PASSWORD_POLICY (packages/db/business/src/seed.ts):
 * the value the P1-T5 seed writes IS the value an absent row falls back
 * to — one source keeps "seeded" and "absent-but-closed" identical.
 */
export const DEFAULT_PASSWORD_POLICY: PasswordPolicyView = {
  ...SEED_PASSWORD_POLICY,
};

export function toPolicyView(
  row: PasswordPolicyRow | undefined,
): PasswordPolicyView {
  if (row === undefined) return DEFAULT_PASSWORD_POLICY;
  return {
    minLength: row.minLength,
    requireUppercase: row.requireUppercase,
    requireLowercase: row.requireLowercase,
    requireDigit: row.requireDigit,
    requireSpecial: row.requireSpecial,
    expiryDays: row.expiryDays,
    historyCount: row.historyCount,
    lockoutAttempts: row.lockoutAttempts,
    lockoutDurationMinutes: row.lockoutDurationMinutes,
  };
}

/** Complexity violations — the human-readable rule ids land in details. */
export function checkComplexity(
  password: string,
  policy: PasswordPolicyView,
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

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `lastPasswordChangeAt` + `expiryDays` (spec 03 §3). A null
 * `lastPasswordChangeAt` reads as "set before tracking" — not expired
 * (the first real change stamps it).
 */
export function isPasswordExpired(
  lastPasswordChangeAt: Date | null,
  policy: PasswordPolicyView,
  now: Date,
): boolean {
  if (lastPasswordChangeAt === null) return false;
  return (
    now.getTime() - lastPasswordChangeAt.getTime() > policy.expiryDays * DAY_MS
  );
}

/** `failedLoginAttempts`/`lockedUntil` vs `lockoutAttempts`/`lockoutDurationMinutes`. */
export function isLockedOut(lockedUntil: Date | null, now: Date): boolean {
  return lockedUntil !== null && lockedUntil.getTime() > now.getTime();
}

export function lockoutUntil(policy: PasswordPolicyView, now: Date): Date {
  return new Date(now.getTime() + policy.lockoutDurationMinutes * 60 * 1000);
}

/** Lowercase+trim — the `normalizedEmail` uniqueness form (spec 03 §3). */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
