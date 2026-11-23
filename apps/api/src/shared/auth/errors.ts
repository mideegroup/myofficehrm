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
 * distinguishing detail lands in `AuthenticationEvent.failureReason`
 * instead (tenant-side telemetry, not a public answer).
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
