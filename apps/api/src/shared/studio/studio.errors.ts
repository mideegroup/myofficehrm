import { HttpException, HttpStatus } from "@nestjs/common";

/** config-engine §10.3's engine-owned error surface. Grammar failures ride
 *  `VALIDATION_FAILED` with `details[].code`; the newer-grammar write gate is
 *  the standalone 422. */
export const STUDIO_ERROR_CODES = {
  NOT_FOUND: "NOT_FOUND",
  SCHEMA_VERSION_UNSUPPORTED: "SCHEMA_VERSION_UNSUPPORTED",
} as const;

export interface StudioValidationIssue {
  path: string;
  code: string;
  message: string;
}

export function studioValidationFailed(
  issues: readonly StudioValidationIssue[],
): HttpException {
  return new HttpException(
    {
      code: "VALIDATION_FAILED",
      message: "Studio value validation failed",
      details: issues,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

export function studioSchemaVersionUnsupported(
  kind: string,
  schemaVersion: number,
): HttpException {
  return new HttpException(
    {
      code: STUDIO_ERROR_CODES.SCHEMA_VERSION_UNSUPPORTED,
      message: `${kind} schema version ${schemaVersion} is newer than this engine supports`,
      details: { kind, schemaVersion },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

export function studioHostNotFound(entity: string): HttpException {
  return new HttpException(
    { code: STUDIO_ERROR_CODES.NOT_FOUND, message: `${entity} not found` },
    HttpStatus.NOT_FOUND,
  );
}
