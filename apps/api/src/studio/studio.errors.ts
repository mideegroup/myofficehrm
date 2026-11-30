import { HttpException, HttpStatus } from "@nestjs/common";

/** config-engine §10.3's field-definition error surface. */
export const STUDIO_FIELD_ERROR_CODES = {
  NOT_FOUND: "NOT_FOUND",
  KEY_IN_USE: "STUDIO_FIELD_KEY_IN_USE",
  FROZEN: "STUDIO_FIELD_FROZEN",
  REFERENCED: "STUDIO_FIELD_REFERENCED",
  IDEMPOTENCY_CONFLICT: "STUDIO_IDEMPOTENCY_CONFLICT",
  STATE_INVALID: "STUDIO_FIELD_STATE_INVALID",
} as const;

export function studioFieldNotFound(): HttpException {
  return new HttpException(
    {
      code: STUDIO_FIELD_ERROR_CODES.NOT_FOUND,
      message: "Custom field not found",
    },
    HttpStatus.NOT_FOUND,
  );
}

export function studioFieldKeyInUse(
  key: string,
  target: string,
): HttpException {
  return new HttpException(
    {
      code: STUDIO_FIELD_ERROR_CODES.KEY_IN_USE,
      message: `Custom field key '${key}' is already in use for target '${target}' across all visibility states`,
      details: { key, target },
    },
    HttpStatus.CONFLICT,
  );
}

export function studioFieldFrozen(fields: string[]): HttpException {
  return new HttpException(
    {
      code: STUDIO_FIELD_ERROR_CODES.FROZEN,
      message:
        "the field is referenced by a form binding or a stored value — type and fieldGroup are frozen",
      details: { fields },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

export function studioFieldReferenced(
  referencedBy: { entity: string; count: number }[],
): HttpException {
  return new HttpException(
    {
      code: STUDIO_FIELD_ERROR_CODES.REFERENCED,
      message:
        "Custom field is still referenced — archive it instead of deleting",
      details: { referencedBy },
    },
    HttpStatus.CONFLICT,
  );
}

export function studioIdempotencyConflict(): HttpException {
  return new HttpException(
    {
      code: STUDIO_FIELD_ERROR_CODES.IDEMPOTENCY_CONFLICT,
      message:
        "Idempotency-Key was already used with a different request payload",
    },
    HttpStatus.CONFLICT,
  );
}

export function studioFieldStateInvalid(
  attempted: string,
  current: string,
): HttpException {
  return new HttpException(
    {
      code: STUDIO_FIELD_ERROR_CODES.STATE_INVALID,
      message: `Custom field cannot ${attempted} while ${current}`,
      details: { attempted, current },
    },
    HttpStatus.CONFLICT,
  );
}
