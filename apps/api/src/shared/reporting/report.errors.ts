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
