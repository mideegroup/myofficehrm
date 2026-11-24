import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * Provisioning/setup error factory — canon envelope shape
 * (spec 13 §5: `{ code, message, details? }` → `CanonExceptionFilter`
 * wraps it as the error body). Codes are literals on the PROVISIONING_*
 * family so the setup wizard + operators can distinguish "closed" from
 * "forbidden" from "still running" without parsing prose.
 */
export const PROVISIONING_ERROR_CODES = {
  SETUP_CLOSED: "PROVISIONING_SETUP_CLOSED",
  SETUP_FORBIDDEN: "PROVISIONING_SETUP_FORBIDDEN",
  CONFLICT: "PROVISIONING_CONFLICT",
  IN_PROGRESS: "PROVISIONING_IN_PROGRESS",
  FAILED: "PROVISIONING_FAILED",
} as const;

/** First-run window has shut (another tenant exists; no operator token). */
export function provisioningSetupClosed(): HttpException {
  return new HttpException(
    {
      code: PROVISIONING_ERROR_CODES.SETUP_CLOSED,
      message: "Tenant provisioning is closed — a tenant already exists",
    },
    HttpStatus.FORBIDDEN,
  );
}

/** `PROVISIONING_SETUP_TOKEN` is configured and the presented token lost. */
export function provisioningSetupForbidden(): HttpException {
  return new HttpException(
    {
      code: PROVISIONING_ERROR_CODES.SETUP_FORBIDDEN,
      message: "A valid x-setup-token header is required to provision",
    },
    HttpStatus.FORBIDDEN,
  );
}

/** The deployment's pinning makes the request unresolvable (fixed-id vs slug). */
export function provisioningConflict(message: string): HttpException {
  return new HttpException(
    { code: PROVISIONING_ERROR_CODES.CONFLICT, message },
    HttpStatus.CONFLICT,
  );
}

/** A live runner owns a step — caller should retry, not start another race. */
export function provisioningInProgress(tenantId: string): HttpException {
  return new HttpException(
    {
      code: PROVISIONING_ERROR_CODES.IN_PROGRESS,
      message: "Provisioning is already in progress for this tenant",
      details: { tenantId },
    },
    HttpStatus.CONFLICT,
  );
}

/** A step landed `failed` — tenant stays `provisioning`; the trace is the payload. */
export function provisioningFailed(
  tenantId: string,
  failedStep: string | undefined,
  error: string | undefined,
): HttpException {
  return new HttpException(
    {
      code: PROVISIONING_ERROR_CODES.FAILED,
      message: "Tenant provisioning failed",
      details: { tenantId, failedStep, error },
    },
    HttpStatus.INTERNAL_SERVER_ERROR,
  );
}
