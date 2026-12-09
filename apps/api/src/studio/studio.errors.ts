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

/** config-engine §10.3's composite-definition error surface. */
export const STUDIO_DEF_ERROR_CODES = {
  NOT_FOUND: "STUDIO_DEF_NOT_FOUND",
  STATE_INVALID: "STUDIO_DEF_STATE_INVALID",
  PUBLISH_CONFLICT: "STUDIO_PUBLISH_CONFLICT",
  EDIT_STALE: "STUDIO_EDIT_STALE",
  ARTIFACT_LOCKED: "STUDIO_ARTIFACT_LOCKED",
  MENU_NAME_IN_USE: "STUDIO_MENU_NAME_IN_USE",
} as const;

export function studioDefNotFound(): HttpException {
  return new HttpException(
    {
      code: STUDIO_DEF_ERROR_CODES.NOT_FOUND,
      message: "Studio definition not found",
    },
    HttpStatus.NOT_FOUND,
  );
}

export function studioDefStateInvalid(
  attempted: string,
  current: string,
): HttpException {
  return new HttpException(
    {
      code: STUDIO_DEF_ERROR_CODES.STATE_INVALID,
      message: `Studio definition cannot ${attempted} while ${current}`,
      details: { attempted, current },
    },
    HttpStatus.CONFLICT,
  );
}

export function studioPublishConflict(): HttpException {
  return new HttpException(
    {
      code: STUDIO_DEF_ERROR_CODES.PUBLISH_CONFLICT,
      message: "Another publish won the singleton-published race",
    },
    HttpStatus.CONFLICT,
  );
}

export function studioEditStale(
  baseVersion: number,
  canonicalVersion: number,
): HttpException {
  return new HttpException(
    {
      code: STUDIO_DEF_ERROR_CODES.EDIT_STALE,
      message:
        "The canonical artifact moved after this editing copy was checked out — cancel, re-checkout, and redo the edit",
      details: { baseVersion, canonicalVersion },
    },
    HttpStatus.CONFLICT,
  );
}

/** §7.5 ownership-scoped artifact lock. The payload identifies the owner
 *  so surfaces can name the holder without a second lookup; `lockedByName`
 *  is best-effort display metadata, `lockedBy` is the stable identity. */
export function studioArtifactLocked(lock: {
  lockedBy: string | null;
  lockedAt: Date;
  lockedByName?: string | undefined;
}): HttpException {
  const owner =
    lock.lockedByName ??
    (lock.lockedBy === null ? "another user" : `user ${lock.lockedBy}`);
  return new HttpException(
    {
      code: STUDIO_DEF_ERROR_CODES.ARTIFACT_LOCKED,
      message: `Studio artifact is currently being edited by ${owner}`,
      details: {
        lockedBy: lock.lockedBy,
        lockedAt: lock.lockedAt.toISOString(),
        ...(lock.lockedByName === undefined
          ? {}
          : { lockedByName: lock.lockedByName }),
      },
    },
    HttpStatus.CONFLICT,
  );
}

export function studioMenuNameInUse(name: string): HttpException {
  return new HttpException(
    {
      code: STUDIO_DEF_ERROR_CODES.MENU_NAME_IN_USE,
      message: `Menu name '${name}' is already in use across all visibility states`,
      details: { name },
    },
    HttpStatus.CONFLICT,
  );
}

export function studioThemeNotPublished(): HttpException {
  return new HttpException(
    {
      code: "STUDIO_THEME_NOT_PUBLISHED",
      message:
        "Studio theme definition must be published before it can be applied",
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
