import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * §6 row-set error helpers (P2-T8) — same canon-envelope convention
 * as `employee.errors.ts`.
 */
export const ROWSET_ERROR_CODES = {
  NOT_FOUND: "NOT_FOUND",
  DELEGATION_OVERLAP: "DELEGATION_OVERLAP",
  CONTACT_PRIMARY_CONFLICT: "CONTACT_PRIMARY_CONFLICT",
  SKILL_ALREADY_HELD: "SKILL_ALREADY_HELD",
} as const;

export function rowsetNotFound(entity: string): HttpException {
  return new HttpException(
    { code: ROWSET_ERROR_CODES.NOT_FOUND, message: `${entity} not found` },
    HttpStatus.NOT_FOUND,
  );
}

/** §6's single-primary invariant — the partial unique index fired:
 *  another contact already holds `is_primary` for this employee. */
export function contactPrimaryConflict(): HttpException {
  return new HttpException(
    {
      code: ROWSET_ERROR_CODES.CONTACT_PRIMARY_CONFLICT,
      message: "another contact is already primary for this employee",
    },
    HttpStatus.CONFLICT,
  );
}

/** §6 catalog pattern — `UNIQUE (employee, skill)` fired: the employee
 *  already holds the resolved catalog skill (reuse-on-write attaches
 *  the SAME row; one row per employee per skill). */
export function skillAlreadyHeld(): HttpException {
  return new HttpException(
    {
      code: ROWSET_ERROR_CODES.SKILL_ALREADY_HELD,
      message: "the employee already holds this skill",
    },
    HttpStatus.CONFLICT,
  );
}

/** §6's overlap rule — a live delegation already covers
 *  (delegator, scope) over an intersecting window. */
export function delegationOverlap(): HttpException {
  return new HttpException(
    {
      code: ROWSET_ERROR_CODES.DELEGATION_OVERLAP,
      message:
        "An active delegation already covers this delegator and scope over an intersecting window",
    },
    HttpStatus.CONFLICT,
  );
}
