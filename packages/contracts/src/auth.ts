/**
 * Auth wire shapes — spec 13 §4/§5 canon + D7's two client flows (web =
 * httpOnly refresh cookie + CSRF, access tokens in memory; BFF/mobile =
 * OIDC-shaped body token flow), in the adr/0008 two-step exchange:
 *
 *   1. global login → a PLATFORM access token (`aud=platform`) + the
 *      platform refresh credential + `memberships[]` (or an MFA
 *      challenge first);
 *   2. `POST /auth/select-tenant` → a TENANT access token (`aud=tenant`,
 *      bound to a tenant session) for one tenant.
 *
 * Server + clients share these types; implementations import them,
 * never redefine (P1-T4, adr/0006, adr/0008).
 */

/**
 * Pragmatic email syntax validation for NEW address input — shared by the
 * api DTOs and the web forms so a malformed value is rejected before
 * submission, never after a write. One `@`, a dot-atom local part (no
 * whitespace, no leading/trailing/consecutive dots), and a dotted domain
 * of alphanumeric/hyphen labels within DNS limits (≤63 chars each, no
 * leading/trailing hyphens).
 * This is deliberately stricter than the lookup-only DTOs (login/reset
 * request): a malformed address accepted as a NEW primary/recovery row
 * replaces a working verified one with a mailbox that can never receive
 * mail — `pat@example..com` passes naive `@`-and-a-dot checks exactly
 * that way.
 */
export function isValidEmailAddress(value: string): boolean {
  if (value.length < 3 || value.length > 320) return false;
  const at = value.indexOf("@");
  if (at <= 0 || at !== value.lastIndexOf("@")) return false;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  if (local.length > 64 || domain.length > 255) return false;
  if (!/^[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+$/.test(local)) return false;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    return false;
  }
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  return labels.every(
    (label) =>
      label.length <= 63 &&
      /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label),
  );
}

/** Canon `error.code` values the auth surface emits (stable machines). */
export const AUTH_ERROR_CODES = {
  /** Credential failures — ONE shape for unknown account, wrong
   *  password, locked, and non-active accounts: no enumeration oracle. */
  INVALID_CREDENTIALS: "INVALID_CREDENTIALS",
  /** No/invalid/expired access or refresh credential presented — also
   *  every token-audience mismatch (platform ↔ tenant). */
  UNAUTHENTICATED: "UNAUTHENTICATED",
  /** Authenticated but missing a required `resource:action` key. */
  PERMISSION_DENIED: "PERMISSION_DENIED",
  /** Account/invite token invalid, used, revoked, or expired. */
  INVALID_USER_TOKEN: "INVALID_USER_TOKEN",
  /** New password fails complexity or history rules. */
  PASSWORD_POLICY_VIOLATION: "PASSWORD_POLICY_VIOLATION",
  /** Invite target already has a principal in this tenant. */
  USER_EXISTS: "USER_EXISTS",
  /** Invite accept as a new person, but an Account already owns the
   *  address — sign in, then accept. */
  ACCOUNT_EXISTS: "ACCOUNT_EXISTS",
  /** MFA challenge/expired or the code failed. */
  MFA_FAILED: "MFA_FAILED",
  /** CSRF token missing/mismatched on a cookie-authenticated mutation. */
  CSRF_FAILED: "CSRF_FAILED",
  /** Rate limit hit — `Retry-After` + `X-RateLimit-*` set. */
  RATE_LIMITED: "RATE_LIMITED",
  /** select-tenant: unknown tenant and non-member are indistinguishable
   *  (adr/0008 constant shape). */
  TENANT_ACCESS_DENIED: "TENANT_ACCESS_DENIED",
  /** select-tenant: the tenant requires MFA and the Account has none —
   *  enroll globally, then retry. */
  MFA_ENROLLMENT_REQUIRED: "MFA_ENROLLMENT_REQUIRED",
  /** select-tenant: MFA enrolled but this platform session is not
   *  MFA-verified — the body carries a step-up challenge. */
  MFA_STEP_UP_REQUIRED: "MFA_STEP_UP_REQUIRED",
  /** Principal status: the requested lifecycle transition is not allowed
   *  (including any transition out of terminal `revoked`, disabling an
   *  unaccepted invitation, or activating an unlinked principal). */
  PRINCIPAL_STATUS_INVALID: "PRINCIPAL_STATUS_INVALID",
} as const;
export type AuthErrorCode =
  (typeof AUTH_ERROR_CODES)[keyof typeof AUTH_ERROR_CODES];

/** The tenant-entry error codes (`select-tenant`, spec 13 §4). */
export type TenantEntryErrorCode =
  | typeof AUTH_ERROR_CODES.TENANT_ACCESS_DENIED
  | typeof AUTH_ERROR_CODES.MFA_ENROLLMENT_REQUIRED
  | typeof AUTH_ERROR_CODES.MFA_STEP_UP_REQUIRED;

/** `MFA_STEP_UP_REQUIRED` error `details` — the step-up challenge. */
export interface MfaStepUpDetails {
  /** Short-lived challenge for `POST /auth/mfa/step-up`. */
  mfaChallenge: string;
  mfaChallengeExpiresIn: number;
}

/** The person's global Account (catalog — adr/0008). */
export interface AccountView {
  id: string;
  /** The current primary (sign-in) address — the old address while a
   *  change awaits confirmation. */
  email: string;
  /** Whether the current primary address is verified. */
  emailVerified: boolean;
  /** The recovery address, or null when none is configured. */
  recoveryEmail: string | null;
  /** Whether the recovery address is verified — password reset uses it
   *  only when this is true. */
  recoveryEmailVerified: boolean;
  /** The staged recovery-replacement target awaiting its verification
   *  token, or null when no replacement is pending. While set, the
   *  current `recoveryEmail` is still the effective one — the staged
   *  address takes over only when its verification completes. */
  pendingRecoveryEmail: string | null;
  /** The pending primary-change target awaiting its verification token,
   *  or null when no change is pending. */
  pendingPrimaryEmail: string | null;
  displayName: string;
  status: string;
  mfaEnabled: boolean;
}

/** One tenant the Account belongs to — from the derived membership
 *  index; `select-tenant` always re-verifies the principal. */
export interface MembershipView {
  tenantId: string;
  slug: string;
  name: string;
  /** Principal status mirror: invited | active | disabled. */
  status: string;
  lastAccessedAt: string | null;
}

/** The platform token set issued at login / MFA verify / refresh. */
export interface PlatformTokensData {
  /** Short-lived `aud=platform` bearer (memory-held by web clients). */
  accessToken: string;
  /** Seconds until the access token expires. */
  accessTokenExpiresIn: number;
  /**
   * Opaque rotating platform refresh credential (`<psid>.<secret>`) —
   * present ONLY on the explicit body-transport flow
   * (`tokenTransport: "body"`, spec 13 §4). The cookie flow omits it:
   * the credential rides the httpOnly `mohr_refresh` cookie, and a body
   * token is never preferred where the cookie is presented.
   */
  refreshToken?: string;
  /** Value to send as `X-CSRF-Token` on cookie-authenticated mutations. */
  csrfToken: string;
  account: AccountView;
  memberships: MembershipView[];
  /**
   * The Account's pinned default-tenant preference, or null. This is a
   * selection hint only — it grants nothing, and tenant entry re-verifies
   * every use authoritatively.
   */
  defaultTenantId: string | null;
  /**
   * Set when exactly one active membership exists, the deployment is pinned
   * to one tenant (`TENANT_FIXED_ID`), or the Account's default tenant is
   * currently eligible — the client goes straight to `select-tenant` for
   * this tenant (adr/0008 auto-select).
   */
  autoSelectTenantId: string | null;
}

/** Login completed — platform session issued. */
export interface LoginSuccessData extends PlatformTokensData {
  mfaRequired: false;
}

/** Password verified but a second factor is required before a session. */
export interface MfaRequiredData {
  mfaRequired: true;
  /** Short-lived challenge credential for `POST /auth/mfa/verify`. */
  mfaChallenge: string;
  /** Seconds until the challenge expires. */
  mfaChallengeExpiresIn: number;
}

export type LoginResultData = LoginSuccessData | MfaRequiredData;

/** `PUT /auth/default-tenant` body. */
export interface SetDefaultTenantRequest {
  tenantId: string;
}

/**
 * `PUT /auth/default-tenant` success. The write is a pure Account
 * preference: it grants nothing, is validated only against the membership
 * index, and every use of the preference is re-verified at tenant-entry
 * time. A failed preference write never gates tenant entry. The nullable
 * field mirrors the specified preference wire shape even though the
 * explicit-pin success path echoes a non-null tenant id.
 */
export interface SetDefaultTenantData {
  defaultTenantId: string | null;
}

/** `POST /auth/select-tenant` body. */
export interface SelectTenantRequest {
  tenantId: string;
  /** Optional client hint, currently ignored. The server derives the live
   *  tenant session from the authenticated platform session; this field
   *  cannot select, restore or authorize a session. */
  tenantSessionId?: string;
}

/** The tenant principal view inside one tenant. */
export interface PrincipalView {
  id: string;
  email: string | null;
  displayName: string;
  status: string;
}

/** `POST /auth/select-tenant` success — the tenant token for ONE tenant. */
export interface SelectTenantData {
  /** Short-lived `aud=tenant` bearer (memory-held by web clients). */
  accessToken: string;
  accessTokenExpiresIn: number;
  tenantId: string;
  tenantSlug: string;
  tenantName: string;
  tenantSessionId: string;
  principal: PrincipalView;
  /** This tenant's password entry policy is not met (profile/age) —
   *  never a silent pass. */
  passwordChangeRequired: boolean;
}

/** `GET /auth/me` (tenant route) — the principal inside the tenant. */
export interface MeData {
  user: PrincipalView & {
    emailVerified: boolean;
    mfaEnabled: boolean;
    passwordChangeRequired: boolean;
  };
  accountId: string;
  tenantId: string;
  tenantSessionId: string;
  permissions: string[];
}

/** `GET /auth/account` (platform route) — the Account + memberships. */
export interface AccountMeData {
  account: AccountView;
  memberships: MembershipView[];
  /** The Account's pinned default-tenant preference (a selection hint
   *  only — never tenant authorization), or null. */
  defaultTenantId: string | null;
  mfaVerified: boolean;
}

/** `GET /auth/csrf` — mints the csrf cookie + returns the header token. */
export interface CsrfTokenData {
  csrfToken: string;
}

/** MFA enrollment material — shown once, never retrievable again. */
export interface MfaEnrollData {
  /** otpauth:// URI for authenticator enrollment. */
  otpauthUrl: string;
  /** base32 secret for manual entry. */
  secret: string;
  /** One-time recovery codes — plaintext shown only here, hashed at rest. */
  recoveryCodes: string[];
}

/** `POST /auth/invite/accept` result. */
export interface InviteAcceptData {
  tenantId: string;
  /** A new Account was created (the invitee was not signed in). */
  accountCreated: boolean;
}

/** Tenant-admin "active sessions" row (`GET /auth/sessions`). */
export interface TenantSessionView {
  id: string;
  userId: string;
  deviceInfo: string | null;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
}
