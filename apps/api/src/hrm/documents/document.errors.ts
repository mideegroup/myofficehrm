import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * Document-surface error helpers (P2-T7) — canon-envelope
 * `HttpException`s with stable `error.code` values (spec 13 §5;
 * DOCUMENT_* is the domain-local family, same convention as the
 * EMPLOYEE_/ORG_ families).
 *
 * 422-class for the upload gates (type/MIME-mismatch), 403 for the
 * clean-only serve rule (quarantine IS a permission-class answer —
 * "the bytes exist but may not leave"), 409 for the pipeline-state
 * conflicts (still scanning, invalid visibility transition, purge
 * frozen), 404 for absent/not-live rows.
 */
export const DOCUMENT_ERROR_CODES = {
  NOT_FOUND: "NOT_FOUND",
  DOCUMENT_REFERENCED: "DOCUMENT_REFERENCED",
  DOCUMENT_INVALID_TRANSITION: "DOCUMENT_INVALID_TRANSITION",
  DOCUMENT_PURGE_REASON_REQUIRED: "DOCUMENT_PURGE_REASON_REQUIRED",
  DOCUMENT_TYPE_NOT_ALLOWED: "DOCUMENT_TYPE_NOT_ALLOWED",
  DOCUMENT_TYPE_NOT_SUBMITTABLE: "DOCUMENT_TYPE_NOT_SUBMITTABLE",
  DOCUMENT_IDEMPOTENCY_CONFLICT: "DOCUMENT_IDEMPOTENCY_CONFLICT",
  DOCUMENT_MIME_MISMATCH: "DOCUMENT_MIME_MISMATCH",
  DOCUMENT_TOO_LARGE: "DOCUMENT_TOO_LARGE",
  DOCUMENT_QUARANTINED: "DOCUMENT_QUARANTINED",
  DOCUMENT_SCANNING: "DOCUMENT_SCANNING",
  DOCUMENT_INACTIVE_REFERENCE: "DOCUMENT_INACTIVE_REFERENCE",
  FILE_TOKEN_INVALID: "FILE_TOKEN_INVALID",
} as const;

export function documentNotFound(entity: string): HttpException {
  return new HttpException(
    { code: DOCUMENT_ERROR_CODES.NOT_FOUND, message: `${entity} not found` },
    HttpStatus.NOT_FOUND,
  );
}

/** §10 hard-delete gate — the row is still referenced. */
export function documentReferenced(
  entity: string,
  referencedBy: { entity: string; count: number }[],
): HttpException {
  return new HttpException(
    {
      code: DOCUMENT_ERROR_CODES.DOCUMENT_REFERENCED,
      message: `${entity} is still referenced — archive it instead of deleting`,
      details: { referencedBy },
    },
    HttpStatus.CONFLICT,
  );
}

/** §10 — a visibility transition attempted from an illegal state
 *  (purge on live, restore on never-archived, unpurge on non-purged,
 *  a PATCH against the frozen purged row). */
export function documentInvalidTransition(
  entity: string,
  attempted: string,
  current: string,
): HttpException {
  return new HttpException(
    {
      code: DOCUMENT_ERROR_CODES.DOCUMENT_INVALID_TRANSITION,
      message: `${entity} cannot ${attempted} while ${current} — transitions own the lifecycle state`,
      details: { attempted, current },
    },
    HttpStatus.CONFLICT,
  );
}

/** §10 — purge carries a reason in the audit payload, not a column. */
export function documentPurgeReasonRequired(entity: string): HttpException {
  return new HttpException(
    {
      code: DOCUMENT_ERROR_CODES.DOCUMENT_PURGE_REASON_REQUIRED,
      message: `${entity} purge requires a reason (recorded in the audit payload)`,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §5.1 type gate — the detected (or declared) type sits outside the
 *  allowlist. Message names the allowed classes, never the file. */
export function documentTypeNotAllowed(detail: {
  declared: string | null;
  detected: string;
}): HttpException {
  return new HttpException(
    {
      code: DOCUMENT_ERROR_CODES.DOCUMENT_TYPE_NOT_ALLOWED,
      message: "file type is not allowed for employee documents",
      details: detail,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §5.2/`13` §1 — the ESS upload gate: the type isn't
 *  `employeeSubmittable` (HR-issued contract/policy are never
 *  self-created). 422-class like the sibling type gates — the
 *  request is rejected, not forbidden. */
export function documentTypeNotSubmittable(
  documentType: string,
): HttpException {
  return new HttpException(
    {
      code: DOCUMENT_ERROR_CODES.DOCUMENT_TYPE_NOT_SUBMITTABLE,
      message: "documentType is not employee-submittable",
      details: { documentType },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §13 §5 — the `Idempotency-Key` is already claimed by a DIFFERENT
 *  request context (another employee's mint, or a row since removed):
 *  the replay can never answer this upload, so 409 — never the other
 *  mint's document. */
export function documentIdempotencyConflict(): HttpException {
  return new HttpException(
    {
      code: DOCUMENT_ERROR_CODES.DOCUMENT_IDEMPOTENCY_CONFLICT,
      message: "Idempotency-Key already consumed by a different upload",
    },
    HttpStatus.CONFLICT,
  );
}

/** §5.1 [DECIDED] — declared/detected disagreement rejects at
 *  `scanning`; the declaration is untrusted input. */
export function documentMimeMismatch(detail: {
  declared: string | null;
  detected: string;
}): HttpException {
  return new HttpException(
    {
      code: DOCUMENT_ERROR_CODES.DOCUMENT_MIME_MISMATCH,
      message:
        "the declared content type disagrees with the detected file content",
      details: detail,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** The service-side size assertion — the multer limit reports 413
 *  first; this is the belt behind it. */
export function documentTooLarge(maxBytes: number): HttpException {
  return new HttpException(
    {
      code: DOCUMENT_ERROR_CODES.DOCUMENT_TOO_LARGE,
      message: "file exceeds the maximum upload size",
      details: { maxBytes },
    },
    HttpStatus.PAYLOAD_TOO_LARGE,
  );
}

/** §5.1's serve rule — a quarantined file may never issue bytes. 403
 *  is the permission-class answer: issuance is refused, not absent. */
export function documentQuarantined(): HttpException {
  return new HttpException(
    {
      code: DOCUMENT_ERROR_CODES.DOCUMENT_QUARANTINED,
      message:
        "this file was quarantined by the malware scan and cannot be downloaded",
    },
    HttpStatus.FORBIDDEN,
  );
}

/** Issuance attempted while the pipeline hasn't reached a verdict —
 *  the file stays `scanning` (fail-queued posture), never serves. */
export function documentScanning(): HttpException {
  return new HttpException(
    {
      code: DOCUMENT_ERROR_CODES.DOCUMENT_SCANNING,
      message:
        "this file is still being scanned — download issuance is unavailable until the scan completes",
    },
    HttpStatus.CONFLICT,
  );
}

/** A write referencing a row that isn't live — the §10 reference
 *  validation (an archived employee can't receive new documents). */
export function documentInactiveReference(field: string): HttpException {
  return new HttpException(
    {
      code: DOCUMENT_ERROR_CODES.DOCUMENT_INACTIVE_REFERENCE,
      message: `referenced ${field} does not resolve to a live row`,
      details: { field },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** The signed-URL fetch half — a token that doesn't verify, is
 *  expired, is for another file, or names another tenant. */
export function fileTokenInvalid(): HttpException {
  return new HttpException(
    {
      code: DOCUMENT_ERROR_CODES.FILE_TOKEN_INVALID,
      message: "the download token is invalid or has expired",
    },
    HttpStatus.FORBIDDEN,
  );
}
