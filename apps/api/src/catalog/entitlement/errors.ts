import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * Entitlement error factory — canon envelope shape (spec 13 §5).
 * Codes are literals on the ENTITLEMENT_* family so operators and the
 * (later) admin UI can distinguish "wrong topology" from "bad token"
 * without parsing prose.
 */
export const ENTITLEMENT_ERROR_CODES = {
  SOURCE_MISMATCH: "ENTITLEMENT_SOURCE_MISMATCH",
  LICENSE_INVALID: "ENTITLEMENT_LICENSE_INVALID",
  LICENSE_TENANT_MISMATCH: "ENTITLEMENT_LICENSE_TENANT_MISMATCH",
  VERIFICATION_UNAVAILABLE: "ENTITLEMENT_VERIFICATION_UNAVAILABLE",
  CONFLICT: "ENTITLEMENT_CONFLICT",
} as const;

/** License upload/refresh against a non-fixed (SaaS) deployment. */
export function entitlementSourceMismatch(): HttpException {
  return new HttpException(
    {
      code: ENTITLEMENT_ERROR_CODES.SOURCE_MISMATCH,
      message:
        "License tokens apply to self-hosted deployments (TENANT_FIXED_ID) " +
        "— SaaS entitlements are catalog-managed",
    },
    HttpStatus.CONFLICT,
  );
}

/** Signature/issuer/claim verification failed — nothing was written. */
export function licenseInvalid(detail: string): HttpException {
  return new HttpException(
    { code: ENTITLEMENT_ERROR_CODES.LICENSE_INVALID, message: detail },
    HttpStatus.BAD_REQUEST,
  );
}

/** The token's `sub` binding names a different tenant. */
export function licenseTenantMismatch(): HttpException {
  return new HttpException(
    {
      code: ENTITLEMENT_ERROR_CODES.LICENSE_TENANT_MISMATCH,
      message: "The license token is bound to a different tenant",
    },
    HttpStatus.FORBIDDEN,
  );
}

/**
 * The verification key itself can't be imported — a deployment
 * misconfiguration (malformed ENTITLEMENT_LICENSE_PUBLIC_KEY), not a
 * bad token. Server-side: 503, not 400.
 */
export function licenseVerificationUnavailable(): HttpException {
  return new HttpException(
    {
      code: ENTITLEMENT_ERROR_CODES.VERIFICATION_UNAVAILABLE,
      message:
        "License verification is unavailable — the configured " +
        "verification key is not a valid Ed25519 public key",
    },
    HttpStatus.SERVICE_UNAVAILABLE,
  );
}

/** A tenant id that isn't the fixed deployment's own. */
export function entitlementConflict(message: string): HttpException {
  return new HttpException(
    { code: ENTITLEMENT_ERROR_CODES.CONFLICT, message },
    HttpStatus.CONFLICT,
  );
}
