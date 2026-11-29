import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * Leave-surface error helpers (P3-T2 — leave.md §10.2) — canon-envelope
 * `HttpException`s with stable `error.code` values, same convention as
 * `org.errors.ts`. §10.2 names two of them verbatim
 * (`LEAVE_TYPE_CODE_IN_USE`, `LEAVE_POLICY_OVERLAP`); the rest mirror
 * the org domain-local family (`LEAVE_REFERENCED`,
 * `LEAVE_INACTIVE_REFERENCE`, `LEAVE_INVALID_TRANSITION`,
 * `LEAVE_PURGE_REASON_REQUIRED`).
 *
 * 422-class for §2/§3 invariant rejections (inactive reference,
 * window overlap, a §3.1-violating PATCH — the spec's named class for
 * the write-time check family); 409 for uniqueness/lifecycle
 * conflicts.
 */
export const LEAVE_ERROR_CODES = {
  NOT_FOUND: "NOT_FOUND",
  LEAVE_TYPE_CODE_IN_USE: "LEAVE_TYPE_CODE_IN_USE",
  LEAVE_POLICY_OVERLAP: "LEAVE_POLICY_OVERLAP",
  LEAVE_REFERENCED: "LEAVE_REFERENCED",
  LEAVE_INACTIVE_REFERENCE: "LEAVE_INACTIVE_REFERENCE",
  LEAVE_INVALID_TRANSITION: "LEAVE_INVALID_TRANSITION",
  LEAVE_PURGE_REASON_REQUIRED: "LEAVE_PURGE_REASON_REQUIRED",
  LEAVE_INSUFFICIENT_BALANCE: "LEAVE_INSUFFICIENT_BALANCE",
  LEAVE_IDEMPOTENCY_CONFLICT: "LEAVE_IDEMPOTENCY_CONFLICT",
} as const;

export function leaveNotFound(entity: string): HttpException {
  return new HttpException(
    { code: LEAVE_ERROR_CODES.NOT_FOUND, message: `${entity} not found` },
    HttpStatus.NOT_FOUND,
  );
}

/** §2.1/§10's FOREVER code-reservation — a holder in ANY lifecycle
 *  state (incl. archived/purged) still owns its normalized code; the
 *  copy names an invisible holder's state. */
export function leaveTypeCodeInUse(
  code: string,
  holderState?: "archived" | "purged",
): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_TYPE_CODE_IN_USE,
      message:
        holderState === undefined
          ? `LeaveType code '${code}' is already in use (codes compare normalized)`
          : `LeaveType code '${code}' is in use by an ${holderState} record — codes stay reserved across lifecycle states`,
      details: { code, ...(holderState !== undefined ? { holderState } : {}) },
    },
    HttpStatus.CONFLICT,
  );
}

/** §10.2 verbatim — `[effective_from, effective_to)` windows for one
 *  type MUST NOT overlap; the succession write's overlap check
 *  produces this (a candidate that can't be absorbed as the
 *  predecessor-close is a hard reject, not a silent reshuffle). */
export function leavePolicyOverlap(): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      message:
        "LeavePolicy window overlaps an existing window for this leave type",
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §10's zero-reference gate — hard delete on a referenced type must
 *  surface the domain error, never let the RESTRICT FK fire. */
export function leaveReferenced(
  entity: string,
  referencedBy: { entity: string; count: number }[],
): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_REFERENCED,
      message: `${entity} is still referenced — archive it instead of deleting`,
      details: { referencedBy },
    },
    HttpStatus.CONFLICT,
  );
}

/** §2.1 — a new write referencing an inactive (or archived) type
 *  rejects; existing references stay valid history. The same check
 *  governs the eligibility grammar's `legalEntityIds` resolution. */
export function leaveInactiveReference(field: string): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_INACTIVE_REFERENCE,
      message: `referenced ${field} is inactive — reactivate it first`,
      details: { field },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §10 — a lifecycle transition attempted from an illegal state
 *  (purge on a live row, restore on a never-archived row, unpurge on a
 *  non-purged row, field-write to a purged row, `active` flip on an
 *  archived row). */
export function leaveInvalidTransition(
  entity: string,
  attempted: string,
  current: string,
): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_INVALID_TRANSITION,
      message: `${entity} cannot ${attempted} while ${current} — transitions own the lifecycle state`,
      details: { attempted, current },
    },
    HttpStatus.CONFLICT,
  );
}

/** §10 — purge carries a reason in the audit payload, not a column. */
export function leavePurgeReasonRequired(entity: string): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_PURGE_REASON_REQUIRED,
      message: `${entity} purge requires a reason (recorded in the audit payload)`,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §4.6 — a spend (or a negative adjustment's post) whose result
 *  drives `available < 0` requires the type's `allowNegativeBalance`;
 *  there is no admin bypass. `available`/`attempted` are decimal
 *  strings for the response body — integer quantum counts upstream. */
export function leaveInsufficientBalance(
  available: string,
  attempted: string,
): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_INSUFFICIENT_BALANCE,
      message:
        "insufficient balance — posting would drive available negative and the leave type does not allow overdraw",
      details: { available, attempted },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §10.1's `Idempotency-Key` convention + F-LEAVE-3's reuse rule — a
 *  claimed key whose stored mint can't answer THIS post (a foreign
 *  reuse — different employee, different shape — or only a dead row)
 *  is a hard 409, never a silent second post. */
export function leaveIdempotencyConflict(): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_IDEMPOTENCY_CONFLICT,
      message:
        "Idempotency-Key is already claimed by a different posting — a replay must carry the identical shape",
    },
    HttpStatus.CONFLICT,
  );
}
