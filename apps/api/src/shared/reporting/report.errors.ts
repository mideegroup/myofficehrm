import { HttpException, HttpStatus } from "@nestjs/common";

export function reportPermissionDenied(required: string[]): HttpException {
  return new HttpException(
    {
      code: "PERMISSION_DENIED",
      message: "Missing required permission",
      details: { required },
    },
    HttpStatus.FORBIDDEN,
  );
}
export function reportFieldGroupDenied(key: string): HttpException {
  return new HttpException(
    {
      code: "REPORT_FIELD_GROUP_DENIED",
      message: "A restricted report field is used structurally",
      details: { key },
    },
    HttpStatus.FORBIDDEN,
  );
}
export function reportNoReadableColumns(): HttpException {
  return new HttpException(
    {
      code: "REPORT_NO_READABLE_COLUMNS",
      message: "The report has no readable columns",
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
export function reportDefinitionInvalid(issues: unknown): HttpException {
  return new HttpException(
    {
      code: "REPORT_DEFINITION_INVALID",
      message: "The report definition is not executable",
      details: { issues },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
export function reportGovernorLimit(message: string): HttpException {
  return new HttpException(
    { code: "REPORT_GOVERNOR_LIMIT", message },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
export function reportGovernorTimeout(message: string): HttpException {
  return new HttpException(
    { code: "REPORT_GOVERNOR_TIMEOUT", message },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
export function reportNotFound(): HttpException {
  return new HttpException(
    { code: "NOT_FOUND", message: "Report definition not found" },
    HttpStatus.NOT_FOUND,
  );
}

// ── §15 definition-administration errors (P5-T8) ────────────────────

export function reportValidationFailed(issues: unknown): HttpException {
  return new HttpException(
    {
      code: "VALIDATION_FAILED",
      message: "Report definition validation failed",
      details: issues,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
export function reportConflict(
  code: string,
  message: string,
  details?: unknown,
): HttpException {
  return new HttpException(
    { code, message, ...(details === undefined ? {} : { details }) },
    HttpStatus.CONFLICT,
  );
}
export function reportDefStateInvalid(
  attempted: string,
  current: string,
): HttpException {
  return reportConflict(
    "REPORT_DEF_STATE_INVALID",
    `Report definition cannot ${attempted} while ${current}`,
    { attempted, current },
  );
}
export function reportPublishConflict(): HttpException {
  return reportConflict(
    "REPORT_PUBLISH_CONFLICT",
    "Another publish won the singleton-published race for this report",
  );
}
export function reportIdempotencyConflict(): HttpException {
  return reportConflict(
    "REPORT_IDEMPOTENCY_CONFLICT",
    "Idempotency-Key was already used with a different request payload",
  );
}
export function reportDefKeyInUse(key: string): HttpException {
  return reportConflict(
    "REPORT_DEF_KEY_IN_USE",
    `Report definition key '${key}' is already in use across all visibility states`,
    { key },
  );
}
export function reportDefReferenced(count: number): HttpException {
  return reportConflict(
    "REPORT_DEF_REFERENCED",
    "Report definition is referenced by report executions and can never be hard-deleted",
    { references: [{ entity: "reportExecution", count }] },
  );
}
export function reportImportInvalid(details: unknown): never {
  throw new HttpException(
    {
      code: "REPORT_IMPORT_INVALID",
      message: "Report import bundle is malformed",
      details,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
export function reportOutputFormatDisabled(format: string): HttpException {
  return new HttpException(
    {
      code: "REPORT_OUTPUT_FORMAT_DISABLED",
      message: `The published definition does not declare the '${format}' output format`,
      details: { format },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
