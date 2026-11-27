import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * Import-surface error helpers (P2-T9, employee-core §7) — canon-
 * envelope `HttpException`s, EMPLOYEE_*-family convention. Import-state
 * rejects are 409s (state transition conflicts); content/gate rejects
 * are 422s.
 */
export const IMPORT_ERROR_CODES = {
  IMPORT_ACTIVE_EXISTS: "IMPORT_ACTIVE_EXISTS",
  IMPORT_INVALID_STATE: "IMPORT_INVALID_STATE",
  IMPORT_INVALID: "IMPORT_INVALID",
} as const;

/** §7.4 — one active import per tenant; a second stage while a job sits
 *  in staged|validating|importing rejects (the partial unique is the
 *  race-proof floor beneath this friendly check). */
export function importActiveExists(activeId: string): HttpException {
  return new HttpException(
    {
      code: IMPORT_ERROR_CODES.IMPORT_ACTIVE_EXISTS,
      message:
        "an import is already active for this tenant — one import per " +
        "tenant at a time (§7.4)",
      details: { activeImportId: activeId },
    },
    HttpStatus.CONFLICT,
  );
}

/** A confirm/read on a row in the wrong state (confirming a staged or
 *  done job — the dry-run must exist first; terminal states are final). */
export function importInvalidState(
  action: string,
  status: string,
): HttpException {
  return new HttpException(
    {
      code: IMPORT_ERROR_CODES.IMPORT_INVALID_STATE,
      message: `cannot ${action} an import in status '${status}'`,
    },
    HttpStatus.CONFLICT,
  );
}

/** §7.4 caps + file-level rejects that surface at stage time (a file
 *  too large fails before a job row exists). */
export function importInvalid(detail: string): HttpException {
  return new HttpException(
    { code: IMPORT_ERROR_CODES.IMPORT_INVALID, message: detail },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
