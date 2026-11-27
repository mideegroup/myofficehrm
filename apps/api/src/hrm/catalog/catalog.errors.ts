import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * §6 tenant-catalog error helpers (P2-T8 retrofit) — canon-envelope
 * `HttpException`s, same convention as `org.errors.ts`.
 */
export const CATALOG_ERROR_CODES = {
  NOT_FOUND: "NOT_FOUND",
  CATALOG_REFERENCED: "CATALOG_REFERENCED",
  CATALOG_INVALID_TRANSITION: "CATALOG_INVALID_TRANSITION",
  CATALOG_PURGE_REASON_REQUIRED: "CATALOG_PURGE_REASON_REQUIRED",
  CATALOG_MERGE_TARGET_INVALID: "CATALOG_MERGE_TARGET_INVALID",
} as const;

export function catalogNotFound(entity: string): HttpException {
  return new HttpException(
    { code: CATALOG_ERROR_CODES.NOT_FOUND, message: `${entity} not found` },
    HttpStatus.NOT_FOUND,
  );
}

/** §10 reference-profile gate (archiveRequiresZeroReferences) — a
 *  referenced catalog row must merge first; the RESTRICT FKs
 *  backstop. */
export function catalogReferenced(
  entity: string,
  referencedBy: { entity: string; count: number }[],
): HttpException {
  return new HttpException(
    {
      code: CATALOG_ERROR_CODES.CATALOG_REFERENCED,
      message: `${entity} is still referenced — merge it into another row first`,
      details: { referencedBy },
    },
    HttpStatus.CONFLICT,
  );
}

export function catalogInvalidTransition(
  entity: string,
  attempted: string,
  current: string,
): HttpException {
  return new HttpException(
    {
      code: CATALOG_ERROR_CODES.CATALOG_INVALID_TRANSITION,
      message: `${entity} cannot ${attempted} while ${current} — transitions own the lifecycle state`,
      details: { attempted, current },
    },
    HttpStatus.CONFLICT,
  );
}

export function catalogPurgeReasonRequired(entity: string): HttpException {
  return new HttpException(
    {
      code: CATALOG_ERROR_CODES.CATALOG_PURGE_REASON_REQUIRED,
      message: `${entity} purge requires a reason (recorded in the audit payload)`,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** Merge rules — self-merge, and merge-into-archived (the one-hop
 *  pointer rule: redirect chains never form). */
export function catalogMergeTargetInvalid(
  entity: string,
  detail: "self" | "archived" | "purged",
): HttpException {
  return new HttpException(
    {
      code: CATALOG_ERROR_CODES.CATALOG_MERGE_TARGET_INVALID,
      message:
        detail === "self"
          ? `${entity} cannot merge into itself`
          : `${entity} merge target is ${detail} — merge into a live row (redirects resolve one hop, never a chain)`,
      details: { detail },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
