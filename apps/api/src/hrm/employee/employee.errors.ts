import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * Employee-surface error helpers (P2-T6) — canon-envelope
 * `HttpException`s with stable `error.code` values (spec 13 §5; the
 * EMPLOYEE_* codes are domain-local, same convention as ORG_*).
 *
 * 422-class for §2/§3/§4.4 invariant rejections (number-reuse is 409 —
 * the org's conflict family; cycle/inactive-reference/invalid-event are
 * the write-time-check family); 409 for reference/unique conflicts.
 */
export const EMPLOYEE_ERROR_CODES = {
  NOT_FOUND: "NOT_FOUND",
  EMPLOYEE_REFERENCED: "EMPLOYEE_REFERENCED",
  EMPLOYEE_CYCLE: "EMPLOYEE_CYCLE",
  EMPLOYEE_INACTIVE_REFERENCE: "EMPLOYEE_INACTIVE_REFERENCE",
  EMPLOYEE_NUMBER_TAKEN: "EMPLOYEE_NUMBER_TAKEN",
  EMPLOYEE_USER_LINKED: "EMPLOYEE_USER_LINKED",
  EMPLOYEE_INVALID_TRANSITION: "EMPLOYEE_INVALID_TRANSITION",
  EMPLOYEE_INVALID_EVENT: "EMPLOYEE_INVALID_EVENT",
  EMPLOYEE_PURGE_REASON_REQUIRED: "EMPLOYEE_PURGE_REASON_REQUIRED",
  EMPLOYEE_PAST_PERIOD: "EMPLOYEE_PAST_PERIOD",
  EMPLOYEE_MANAGER_SEPARATED: "EMPLOYEE_MANAGER_SEPARATED",
  EMPLOYEE_ASSIGNMENT_CONFLICT: "EMPLOYEE_ASSIGNMENT_CONFLICT",
  EMPLOYEE_NOT_LINKED: "EMPLOYEE_NOT_LINKED",
} as const;

export function employeeNotFound(entity: string): HttpException {
  return new HttpException(
    { code: EMPLOYEE_ERROR_CODES.NOT_FOUND, message: `${entity} not found` },
    HttpStatus.NOT_FOUND,
  );
}

/** §10 hard-delete gate — the row is still referenced. */
export function employeeReferenced(
  entity: string,
  referencedBy: { entity: string; count: number }[],
): HttpException {
  return new HttpException(
    {
      code: EMPLOYEE_ERROR_CODES.EMPLOYEE_REFERENCED,
      message: `${entity} is still referenced — archive it instead of deleting`,
      details: { referencedBy },
    },
    HttpStatus.CONFLICT,
  );
}

/** §4.4 — a manager assignment that would close the upward chain. */
export function employeeCycle(entity: string): HttpException {
  return new HttpException(
    {
      code: EMPLOYEE_ERROR_CODES.EMPLOYEE_CYCLE,
      message: `${entity} manager chain would form a cycle`,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** A written reference that doesn't resolve live — org ref inactive/
 *  missing, or a manager that is tombstoned/separated. */
export function employeeInactiveReference(field: string): HttpException {
  return new HttpException(
    {
      code: EMPLOYEE_ERROR_CODES.EMPLOYEE_INACTIVE_REFERENCE,
      message: `referenced ${field} does not resolve to a live row`,
      details: { field },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §2.1 — a number once bound is permanently retired (normalize-
 *  compare across every employment row, every lifecycle state). */
export function employeeNumberTaken(employeeNumber: string): HttpException {
  return new HttpException(
    {
      code: EMPLOYEE_ERROR_CODES.EMPLOYEE_NUMBER_TAKEN,
      message: `employeeNumber '${employeeNumber}' is already bound — numbers are never reused`,
      details: { employeeNumber },
    },
    HttpStatus.CONFLICT,
  );
}

/** §2.1 — the User is already linked to a different Employee. */
export function employeeUserLinked(): HttpException {
  return new HttpException(
    {
      code: EMPLOYEE_ERROR_CODES.EMPLOYEE_USER_LINKED,
      message: "userId is already linked to another employee",
    },
    HttpStatus.CONFLICT,
  );
}

/**
 * §10 — a visibility transition attempted from an illegal state
 * (purge on a live row, restore on a never-archived row, unpurge on a
 * non-purged row, write to a purged row). The visibility layer owns
 * `deleted_at`/`purged_at`; domain `status` moves only through §3.2
 * events.
 */
export function employeeInvalidTransition(
  entity: string,
  attempted: string,
  current: string,
): HttpException {
  return new HttpException(
    {
      code: EMPLOYEE_ERROR_CODES.EMPLOYEE_INVALID_TRANSITION,
      message: `${entity} cannot ${attempted} while ${current} — transitions own the lifecycle state`,
      details: { attempted, current },
    },
    HttpStatus.CONFLICT,
  );
}

/** §3.2 — a lifecycle event that fails its per-type guard (wrong
 *  current status, no active employment, rehire of a non-separated
 *  employee, event type that isn't a recordable transition). */
export function employeeInvalidEvent(detail: string): HttpException {
  return new HttpException(
    {
      code: EMPLOYEE_ERROR_CODES.EMPLOYEE_INVALID_EVENT,
      message: `lifecycle event cannot be recorded: ${detail}`,
      details: { detail },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** Historical vs invalid: a coherent-but-ended period isn't an error —
 *  it's a confirmation gate. The caller resubmits with
 *  `confirmHistorical` (or records through Employment History) to land
 *  the reconstructed past period; malformed input stays a plain 422. */
export function employeePastPeriod(): HttpException {
  return new HttpException(
    {
      code: EMPLOYEE_ERROR_CODES.EMPLOYEE_PAST_PERIOD,
      message:
        "the employment period has already ended — confirm to create this historical employee record (confirmHistorical: true), or record it through Employment History",
      details: { confirm: "confirmHistorical" },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §3.2 forward guard — an assignment write whose target can't hold it
 *  at the effective date: no employment period covers the date, or a
 *  separation recorded on that period lands on/before it. The UI
 *  resolves by choosing another manager (or a coherent date). */
export function employeeManagerSeparated(
  detail: string,
  details: Record<string, unknown>,
): HttpException {
  return new HttpException(
    {
      code: EMPLOYEE_ERROR_CODES.EMPLOYEE_MANAGER_SEPARATED,
      message: `manager assignment cannot be recorded: ${detail}`,
      details,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §3.2 retroactive guard — the separation's date collides with
 *  assignments naming the departing manager: current reports whose
 *  assignment postdates it, pending assignment events that would land
 *  a reporter under them, and scheduled employments that would
 *  activate under them. Resolve each — per-report overrides, a
 *  correction on the pending event, retargeting the scheduled row —
 *  then resubmit. `details` discriminates by kind for the UI. */
export function employeeAssignmentConflict(details: {
  conflictingReports: { employeeId: string; assignedSince: string }[];
  pendingAssignments: {
    employeeId: string;
    eventId: string;
    effectiveDate: string;
  }[];
  scheduledEmployments: {
    employeeId: string;
    employmentId: string;
    startDate: string;
  }[];
}): HttpException {
  const total =
    details.conflictingReports.length +
    details.pendingAssignments.length +
    details.scheduledEmployments.length;
  return new HttpException(
    {
      code: EMPLOYEE_ERROR_CODES.EMPLOYEE_ASSIGNMENT_CONFLICT,
      message: `separation cannot be recorded — ${total} manager assignment(s) conflict with the date; reassign or remove them first`,
      details,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §2.1 — the ESS self axis needs a `user_id → employee` link; an
 *  unlinked principal has no profile to read or write (`/me` itself
 *  answers `employee: null`, never this — the error is for the
 *  self-scoped resources past it). */
export function employeeNotLinked(): HttpException {
  return new HttpException(
    {
      code: EMPLOYEE_ERROR_CODES.EMPLOYEE_NOT_LINKED,
      message: "no employee record is linked to this user",
    },
    HttpStatus.NOT_FOUND,
  );
}

/** §10 — purge carries a reason in the audit payload, not a column. */
export function employeePurgeReasonRequired(entity: string): HttpException {
  return new HttpException(
    {
      code: EMPLOYEE_ERROR_CODES.EMPLOYEE_PURGE_REASON_REQUIRED,
      message: `${entity} purge requires a reason (recorded in the audit payload)`,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
