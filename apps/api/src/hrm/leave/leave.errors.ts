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
  LEAVE_POLICY_BACKDATED: "LEAVE_POLICY_BACKDATED",
  LEAVE_REFERENCED: "LEAVE_REFERENCED",
  LEAVE_INACTIVE_REFERENCE: "LEAVE_INACTIVE_REFERENCE",
  LEAVE_INVALID_TRANSITION: "LEAVE_INVALID_TRANSITION",
  LEAVE_PURGE_REASON_REQUIRED: "LEAVE_PURGE_REASON_REQUIRED",
  LEAVE_INSUFFICIENT_BALANCE: "LEAVE_INSUFFICIENT_BALANCE",
  LEAVE_IDEMPOTENCY_CONFLICT: "LEAVE_IDEMPOTENCY_CONFLICT",
  LEAVE_REQUEST_NOT_FOUND: "LEAVE_REQUEST_NOT_FOUND",
  LEAVE_REQUEST_STATE_INVALID: "LEAVE_REQUEST_STATE_INVALID",
  LEAVE_SCHEDULE_MISSING: "LEAVE_SCHEDULE_MISSING",
  LEAVE_HALF_DAY_NOT_ALLOWED: "LEAVE_HALF_DAY_NOT_ALLOWED",
  LEAVE_ATTACHMENT_REQUIRED: "LEAVE_ATTACHMENT_REQUIRED",
  LEAVE_OVERLAP: "LEAVE_OVERLAP",
  LEAVE_PERIOD_SPAN: "LEAVE_PERIOD_SPAN",
  LEAVE_NOT_ELIGIBLE: "LEAVE_NOT_ELIGIBLE",
  LEAVE_UNIT_MISMATCH: "LEAVE_UNIT_MISMATCH",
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

/** §3.1/§4.2 — a supersede whose `effectiveFrom` predates today
 *  rewrites elapsed window coverage the accrual sweep already posted
 *  under; posted entitlements are history, so the rewrite rejects.
 *  Backfilling into a coverage gap is unaffected. */
export function leavePolicyBackdated(): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_POLICY_BACKDATED,
      message:
        "a successor window cannot take effect before today — backdating over elapsed policy time would recompute settled accrual (leave.md §4.2)",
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

// ── P3-T5 — §10.2's request-write vocabulary (verbatim codes) ──────

/** §10.2's named not-found for the request resource — a foreign or
 *  dead request id on the GETs/transition routes answers this (the
 *  don't-disclose read gate resolves before it, so this only names a
 *  VISIBLE id that isn't there). */
export function leaveRequestNotFound(): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_REQUEST_NOT_FOUND,
      message: "LeaveRequest not found",
    },
    HttpStatus.NOT_FOUND,
  );
}

/** §8.1 — a transition attempted from a state the table forbids
 *  (submit on non-draft, decide on non-submitted, cancel on terminal).
 *  `leaveInvalidTransition`'s request-side twin — §10.2 names its own
 *  code for the state machine. */
export function leaveRequestStateInvalid(
  attempted: string,
  current: string,
): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_REQUEST_STATE_INVALID,
      message: `LeaveRequest cannot ${attempted} while '${current}'`,
      details: { attempted, current },
    },
    HttpStatus.CONFLICT,
  );
}

/** §5.2 — `workScheduleId NULL` makes day-counting impossible;
 *  recorded rather than an invented default schedule. */
export function leaveScheduleMissing(): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_SCHEDULE_MISSING,
      message:
        "employee has no work schedule — chargeable-day counting is impossible (leave.md §5.2)",
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §5.1 — `allowHalfDay = false` + a half flag set. */
export function leaveHalfDayNotAllowed(): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_HALF_DAY_NOT_ALLOWED,
      message:
        "the leave type does not allow half-day requests — remove startHalf/endHalf",
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §5.1/§11 — `requiresAttachment` + no `attachmentFileObjectId` AT
 *  SUBMIT (presence is the gate; scan state is deliberately not). */
export function leaveAttachmentRequired(): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_ATTACHMENT_REQUIRED,
      message:
        "the leave type requires an attachment — set attachmentFileObjectId before submitting",
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §5.3 — the per-date day-equivalent sum over non-terminal requests
 *  exceeded `1` on a shared chargeable date. */
export function leaveOverlap(date: string): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_OVERLAP,
      message:
        "overlaps another non-terminal request — the per-date charge would exceed 1",
      details: { date },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §5.4 — the request's `[startDate, endDate]` crosses a leave-year
 *  boundary; one request per period is the supported path. */
export function leavePeriodSpan(): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_PERIOD_SPAN,
      message:
        "request spans a leave-year boundary — submit one request per period (leave.md §5.4)",
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §3.3 — the eligibility grammar evaluated against the policy live
 *  at the evaluation date denies the employee. */
export function leaveNotEligible(): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_NOT_ELIGIBLE,
      message:
        "employee is not eligible for this leave type under the live policy (leave.md §3.3)",
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §5.1 — a body-supplied `unit` that doesn't mirror the type's unit
 *  (the fallback posture — the column copies the type, never the body). */
export function leaveUnitMismatch(): HttpException {
  return new HttpException(
    {
      code: LEAVE_ERROR_CODES.LEAVE_UNIT_MISMATCH,
      message:
        "unit does not match the leave type's unit — the type's unit governs the request shape",
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
