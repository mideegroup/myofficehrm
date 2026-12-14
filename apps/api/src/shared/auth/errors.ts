import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * Canon-envelope auth errors (spec 13 §5). The `code` field is what
 * `CanonExceptionFilter` emits; codes are the contract constants so
 * clients can switch on them.
 *
 * `invalidCredentials()` is deliberately ONE shape: unknown user, wrong
 * password, locked, and non-active accounts all surface the same 401 —
 * the response is never a user-enumeration oracle (`07` §1). The
 * distinguishing detail lands in `AccountAuthEvent.failureReason`
 * instead (platform telemetry, not a public answer).
 */
export function invalidCredentials(): HttpException {
  return new HttpException(
    {
      code: AUTH_ERROR_CODES.INVALID_CREDENTIALS,
      message: "Invalid credentials",
    },
    HttpStatus.UNAUTHORIZED,
  );
}

export function unauthenticated(
  message = "Authentication required",
): HttpException {
  return new HttpException(
    { code: AUTH_ERROR_CODES.UNAUTHENTICATED, message },
    HttpStatus.UNAUTHORIZED,
  );
}

export function permissionDenied(missing: string[]): HttpException {
  return new HttpException(
    {
      code: AUTH_ERROR_CODES.PERMISSION_DENIED,
      message: "Missing required permission",
      details: { required: missing },
    },
    HttpStatus.FORBIDDEN,
  );
}

export function invalidUserToken(): HttpException {
  return new HttpException(
    {
      code: AUTH_ERROR_CODES.INVALID_USER_TOKEN,
      message: "The token is invalid or has expired",
    },
    HttpStatus.BAD_REQUEST,
  );
}

export function passwordPolicyViolation(violations: string[]): HttpException {
  return new HttpException(
    {
      code: AUTH_ERROR_CODES.PASSWORD_POLICY_VIOLATION,
      message: "The new password does not satisfy the password policy",
      details: { violations },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

export function mfaFailed(): HttpException {
  return new HttpException(
    {
      code: AUTH_ERROR_CODES.MFA_FAILED,
      message: "MFA verification failed",
    },
    HttpStatus.UNAUTHORIZED,
  );
}

export function csrfFailed(): HttpException {
  return new HttpException(
    {
      code: AUTH_ERROR_CODES.CSRF_FAILED,
      message: "CSRF token missing or invalid",
    },
    HttpStatus.FORBIDDEN,
  );
}

export function rateLimited(retryAfterSeconds: number): HttpException {
  return new HttpException(
    {
      code: AUTH_ERROR_CODES.RATE_LIMITED,
      message: "Too many requests",
      details: { retryAfterSeconds },
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
}

export function userExists(): HttpException {
  return new HttpException(
    {
      code: AUTH_ERROR_CODES.USER_EXISTS,
      message: "A user with this email already exists",
    },
    HttpStatus.CONFLICT,
  );
}

/**
 * select-tenant's constant-shape denial (adr/0008): unknown tenant,
 * suspended tenant, and non-member/inactive principal are ONE answer —
 * the response is never a tenant-membership oracle.
 */
export function tenantAccessDenied(): HttpException {
  return new HttpException(
    {
      code: AUTH_ERROR_CODES.TENANT_ACCESS_DENIED,
      message: "Access to this tenant is not available",
    },
    HttpStatus.FORBIDDEN,
  );
}

/** The tenant requires MFA and the Account is not enrolled. */
export function mfaEnrollmentRequired(): HttpException {
  return new HttpException(
    {
      code: AUTH_ERROR_CODES.MFA_ENROLLMENT_REQUIRED,
      message:
        "This tenant requires multi-factor authentication — enroll first",
    },
    HttpStatus.FORBIDDEN,
  );
}

/** Enrolled, but this platform session has not passed MFA — the body
 *  carries the step-up challenge. */
export function mfaStepUpRequired(details: {
  mfaChallenge: string;
  mfaChallengeExpiresIn: number;
}): HttpException {
  return new HttpException(
    {
      code: AUTH_ERROR_CODES.MFA_STEP_UP_REQUIRED,
      message: "Verify your second factor to enter this tenant",
      details,
    },
    HttpStatus.UNAUTHORIZED,
  );
}

/** Invite accept as a new person, but an Account owns the address. */
export function accountExists(): HttpException {
  return new HttpException(
    {
      code: AUTH_ERROR_CODES.ACCOUNT_EXISTS,
      message: "An account already exists for this address — sign in first",
    },
    HttpStatus.CONFLICT,
  );
}

/** Principal lifecycle transition rejected — 409, state conflict. */
export function principalStatusInvalid(): HttpException {
  return new HttpException(
    {
      code: AUTH_ERROR_CODES.PRINCIPAL_STATUS_INVALID,
      message: "The principal status transition is not allowed",
    },
    HttpStatus.CONFLICT,
  );
}

export function validationFailed(
  issues: { path: string; message: string }[],
): HttpException {
  return new HttpException(
    {
      code: "VALIDATION_FAILED",
      message: "Request validation failed",
      details: issues,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
