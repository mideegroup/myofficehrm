/**
 * Canonical tenant seed specification (spec 03 §2/§3, 07 §2) — the
 * business-domain content the P1-T5 provisioner's `seed` step writes
 * through `withTenant()`.
 *
 * It lives here — not in `apps/api` — because it is schema-domain canon,
 * not application behaviour: the same constants that define a correctly
 * seeded tenant define the fallback shapes api code asserts against
 * (`shared/auth`'s DEFAULT_PASSWORD_POLICY derives from
 * SEED_PASSWORD_POLICY, so "seeded" and "absent-but-closed" agree on one
 * source). Everything is fictional/demo-safe (00 §3, 08 §9).
 */

/** The seeded administrator role — the seed binds the initial admin to it. */
export const SEED_ADMIN_ROLE_KEY = "tenant-admin";

export interface SeedRole {
  key: string;
  name: string;
  isSystem: boolean;
}

/**
 * Canonical role set — deliberately the minimum an operable tenant needs:
 * the administrator role only. Domain roles (employee, manager, payroll…)
 * land with the modules that define their permission surface; a
 * speculative empty role would be canon nobody enforces. `isSystem` marks
 * rows the seed owns (the admin surface must not let tenants delete the
 * role their access depends on).
 */
export const SEED_ROLES: readonly SeedRole[] = [
  { key: SEED_ADMIN_ROLE_KEY, name: "Tenant Administrator", isSystem: true },
];

/**
 * Canonical `resource:action` permission keys (07 §2) — the keys canon
 * already names: `user:invite` is enforced by the T4 invite endpoint
 * today; `employee:read` / `compensation:read` / `field:salary:read` are
 * the §3 schema-comment exemplars; `team:read` is the manager-scope key
 * (07 §2). The set grows as domain surfaces land — each module spec
 * names its own keys.
 */
export const SEED_PERMISSIONS: readonly string[] = [
  "user:invite",
  "team:read",
  "employee:read",
  "compensation:read",
  "field:salary:read",
  // P1-T6 — the entitlement/license admin surface (POST /entitlement/*);
  // the tenant admin manages org settings incl. the uploaded license.
  "settings:write",
];

/** Role → granted permission keys. The admin holds every seeded key. */
export const SEED_ROLE_PERMISSIONS: Readonly<
  Record<string, readonly string[]>
> = {
  [SEED_ADMIN_ROLE_KEY]: SEED_PERMISSIONS,
};

/**
 * The tenant PasswordPolicy singleton written at seed time — the same
 * values `shared/auth`'s DEFAULT_PASSWORD_POLICY falls back to when the
 * row is absent (07 §1 sane-defaults contract). One source of truth.
 */
export const SEED_PASSWORD_POLICY = {
  minLength: 12,
  requireUppercase: true,
  requireLowercase: true,
  requireDigit: true,
  requireSpecial: false,
  expiryDays: 365,
  historyCount: 5,
  lockoutAttempts: 5,
  lockoutDurationMinutes: 15,
} as const;

/**
 * Placeholder password hash for the provisioned admin — the T4 invite
 * model seeds NO usable credential (spec 07 §1; a plaintext or env-sourced
 * password would be a defect). This is a well-formed argon2id PHC of a
 * throwaway secret, so the login path's `verifyPassword` stays
 * well-formed and simply never matches; the real hash replaces it when
 * the admin completes `/auth/invite/accept`.
 */
export const SEED_PLACEHOLDER_PASSWORD_HASH =
  "$argon2id$v=19$m=65536,t=3,p=4$b+J4iARNfe3P59DuRMNlfw$JIZwfwBSHQj45pwWGAgHgDEaZoCvSY99gCohG49c8xk";
