import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * §2.3 sensitive-trio error helpers (P2-T10) — same canon-envelope
 * convention as `employee.errors.ts`/`rowset.errors.ts`.
 */
export const SENSITIVE_ERROR_CODES = {
  NOT_FOUND: "NOT_FOUND",
  COMPENSATION_OVERLAP: "COMPENSATION_OVERLAP",
  BANK_PRIMARY_CONFLICT: "BANK_PRIMARY_CONFLICT",
  TAX_IDENTIFIER_EXISTS: "TAX_IDENTIFIER_EXISTS",
} as const;

export function sensitiveNotFound(entity: string): HttpException {
  return new HttpException(
    { code: SENSITIVE_ERROR_CODES.NOT_FOUND, message: `${entity} not found` },
    HttpStatus.NOT_FOUND,
  );
}

/** §2.3 — windows for one employee MUST NOT overlap: the new window
 *  collides with a live (non-superseded) row the succession close
 *  cannot resolve. */
export function compensationOverlap(): HttpException {
  return new HttpException(
    {
      code: SENSITIVE_ERROR_CODES.COMPENSATION_OVERLAP,
      message: "a live compensation record already covers part of this window",
    },
    HttpStatus.CONFLICT,
  );
}

/** §2.3 — at most one `is_primary` per employee: the partial unique
 *  fired under a race (the demote-then-write path couldn't serialize). */
export function bankPrimaryConflict(): HttpException {
  return new HttpException(
    {
      code: SENSITIVE_ERROR_CODES.BANK_PRIMARY_CONFLICT,
      message: "another bank account is already primary for this employee",
    },
    HttpStatus.CONFLICT,
  );
}

/** §2.3 — `UNIQUE (tenant, employee, country, type)` fired: the
 *  employee already holds an identifier of this kind. */
export function taxIdentifierExists(): HttpException {
  return new HttpException(
    {
      code: SENSITIVE_ERROR_CODES.TAX_IDENTIFIER_EXISTS,
      message:
        "the employee already holds a tax identifier for this country and type",
    },
    HttpStatus.CONFLICT,
  );
}
