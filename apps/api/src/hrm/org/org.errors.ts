import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * Org-surface error helpers (P2-T5) — canon-envelope `HttpException`s
 * with stable `error.code` values (spec 13 §5 shape; the org codes are
 * domain-local, same convention as the literal `VALIDATION_FAILED`).
 *
 * 422-class for §4 invariant rejections (cycle, entity-inconsistent
 * ancestry, inactive reference) — the spec's named class for the
 * write-time check family; 409 for uniqueness/reference conflicts.
 */
export const ORG_ERROR_CODES = {
  NOT_FOUND: "NOT_FOUND",
  ORG_REFERENCED: "ORG_REFERENCED",
  ORG_CYCLE: "ORG_CYCLE",
  ORG_ANCESTRY_MISMATCH: "ORG_ANCESTRY_MISMATCH",
  ORG_INACTIVE_REFERENCE: "ORG_INACTIVE_REFERENCE",
  ORG_DUPLICATE_CODE: "ORG_DUPLICATE_CODE",
  ORG_INVALID_TRANSITION: "ORG_INVALID_TRANSITION",
  ORG_PURGE_REASON_REQUIRED: "ORG_PURGE_REASON_REQUIRED",
} as const;

export function orgNotFound(entity: string): HttpException {
  return new HttpException(
    { code: ORG_ERROR_CODES.NOT_FOUND, message: `${entity} not found` },
    HttpStatus.NOT_FOUND,
  );
}

/** §4.3 retirement-over-deletion — the row is still referenced. */
export function orgReferenced(
  entity: string,
  referencedBy: { entity: string; count: number }[],
): HttpException {
  return new HttpException(
    {
      code: ORG_ERROR_CODES.ORG_REFERENCED,
      message: `${entity} is still referenced — retire it instead of deleting`,
      details: { referencedBy },
    },
    HttpStatus.CONFLICT,
  );
}

/** §4.1/§4.2 — a reparenting that would close the ancestor chain. */
export function orgCycle(entity: string): HttpException {
  return new HttpException(
    {
      code: ORG_ERROR_CODES.ORG_CYCLE,
      message: `${entity} ancestry would form a cycle`,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §4.2 — ancestor chain not entity-consistent with the written row. */
export function orgAncestryMismatch(detail: string): HttpException {
  return new HttpException(
    {
      code: ORG_ERROR_CODES.ORG_ANCESTRY_MISMATCH,
      message: `department ancestry is not entity-consistent: ${detail}`,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §4.3 — new writes to an inactive (or tombstoned) target reject. */
export function orgInactiveReference(field: string): HttpException {
  return new HttpException(
    {
      code: ORG_ERROR_CODES.ORG_INACTIVE_REFERENCE,
      message: `referenced ${field} is inactive — reactivate it first`,
      details: { field },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

export function orgDuplicateCode(
  entity: string,
  code: string,
  holderState?: "archived" | "purged",
): HttpException {
  return new HttpException(
    {
      code: ORG_ERROR_CODES.ORG_DUPLICATE_CODE,
      message:
        holderState === undefined
          ? `${entity} code '${code}' is already in use (codes compare normalized)`
          : `${entity} code '${code}' is in use by an ${holderState} record — codes stay reserved across lifecycle states`,
      details: { code, ...(holderState !== undefined ? { holderState } : {}) },
    },
    HttpStatus.CONFLICT,
  );
}

/**
 * §10 — a lifecycle transition attempted from an illegal state (purge
 * on a live row, restore on a never-archived row, unpurge on a
 * non-purged row, field-write to a purged row, `active` flip on an
 * archived row — state columns move through the transition endpoints
 * only).
 */
export function orgInvalidTransition(
  entity: string,
  attempted: string,
  current: string,
): HttpException {
  return new HttpException(
    {
      code: ORG_ERROR_CODES.ORG_INVALID_TRANSITION,
      message: `${entity} cannot ${attempted} while ${current} — transitions own the lifecycle state`,
      details: { attempted, current },
    },
    HttpStatus.CONFLICT,
  );
}

/** §10 — purge carries a reason in the audit payload, not a column. */
export function orgPurgeReasonRequired(entity: string): HttpException {
  return new HttpException(
    {
      code: ORG_ERROR_CODES.ORG_PURGE_REASON_REQUIRED,
      message: `${entity} purge requires a reason (recorded in the audit payload)`,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
