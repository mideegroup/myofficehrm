/**
 * Auth wire shapes — spec 13 §5 envelope canon + D7's two client flows
 * (web = httpOnly cookie + CSRF; BFF/mobile = OIDC-shaped token flow).
 * Server + future clients share these types; implementations import
 * them, never redefine (P1-T4, adr/0006).
 */

/** Canon `error.code` values the auth surface emits (stable machines). */
export const AUTH_ERROR_CODES = {
  /** Credential failures — ONE shape for unknown user, wrong password,
   *  locked, and non-active accounts: no user-enumeration oracle. */
  INVALID_CREDENTIALS: "INVALID_CREDENTIALS",
  /** No/invalid/expired access or refresh credential presented. */
  UNAUTHENTICATED: "UNAUTHENTICATED",
  /** Authenticated but missing a required `resource:action` key. */
  PERMISSION_DENIED: "PERMISSION_DENIED",
  /** UserToken (invite/reset/verify) invalid, used, revoked, or expired. */
  INVALID_USER_TOKEN: "INVALID_USER_TOKEN",
  /** New password fails complexity or history rules. */
  PASSWORD_POLICY_VIOLATION: "PASSWORD_POLICY_VIOLATION",
  /** Invite target already has a user row in this tenant. */
  USER_EXISTS: "USER_EXISTS",
  /** MFA challenge/expired or the code failed. */
  MFA_FAILED: "MFA_FAILED",
  /** CSRF token missing/mismatched on a cookie-authenticated mutation. */
  CSRF_FAILED: "CSRF_FAILED",
  /** Fixed-window rate limit hit — `Retry-After` + `X-RateLimit-*` set. */
  RATE_LIMITED: "RATE_LIMITED",
} as const;
export type AuthErrorCode =
  (typeof AUTH_ERROR_CODES)[keyof typeof AUTH_ERROR_CODES];

/** Principal view the api returns for an authenticated user. */
export interface AuthUserView {
  id: string;
  email: string;
  displayName: string;
  status: string;
  emailVerified: boolean;
  mfaEnabled: boolean;
  /** true when `lastPasswordChangeAt` is older than policy `expiryDays`. */
  passwordChangeRequired: boolean;
}

/** The token pair + metadata issued at login/refresh (OIDC-shaped). */
export interface AuthTokensData {
  /** Short-lived bearer access JWT (memory-held by web clients). */
  accessToken: string;
  /** Seconds until the access token expires. */
  accessTokenExpiresIn: number;
  /**
   * Opaque rotating refresh credential (`<sessionId>.<secret>`) —
   * present ONLY on the explicit body-transport flow
   * (`tokenTransport: "body"` opt-in, spec 13 §4). The default cookie
   * flow omits it: the credential rides the httpOnly `mohr_refresh`
   * cookie and a body token is never preferred where the cookie is
   * presented (review 2026-11-28 S4 / P2-T13).
   */
  refreshToken?: string;
  /** Value to send as `X-CSRF-Token` on cookie-authenticated mutations. */
  csrfToken: string;
  user: AuthUserView;
}

/** Login completed — full session issued. */
export interface LoginSuccessData extends AuthTokensData {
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

/** `GET /auth/me` — identity + resolved `resource:action` keys. */
export interface MeData {
  user: AuthUserView;
  sessionId: string;
  permissions: string[];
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
