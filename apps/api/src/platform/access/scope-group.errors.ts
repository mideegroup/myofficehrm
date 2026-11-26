import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * Scope-group error helpers (`03` §3 scope_group_id) — canon-envelope
 * `HttpException`s, same convention as `catalog.errors.ts`/`org.errors.ts`.
 */
export const SCOPE_GROUP_ERROR_CODES = {
  NOT_FOUND: "NOT_FOUND",
  SCOPE_GROUP_NAME_IN_USE: "SCOPE_GROUP_NAME_IN_USE",
  SCOPE_GROUP_REFERENCED: "SCOPE_GROUP_REFERENCED",
  SCOPE_GROUP_INVALID_TRANSITION: "SCOPE_GROUP_INVALID_TRANSITION",
  SCOPE_GROUP_PURGE_REASON_REQUIRED: "SCOPE_GROUP_PURGE_REASON_REQUIRED",
  SCOPE_GROUP_MEMBER_INVALID: "SCOPE_GROUP_MEMBER_INVALID",
} as const;

export function scopeGroupNotFound(entity: string): HttpException {
  return new HttpException(
    { code: SCOPE_GROUP_ERROR_CODES.NOT_FOUND, message: `${entity} not found` },
    HttpStatus.NOT_FOUND,
  );
}

/** The live `name_normalized` unique — pre-checked AND translated from
 *  `23505` (a raced create lands here, never a raw 500). */
export function scopeGroupNameInUse(entity: string): HttpException {
  return new HttpException(
    {
      code: SCOPE_GROUP_ERROR_CODES.SCOPE_GROUP_NAME_IN_USE,
      message: `${entity} name is already in use by a live row`,
    },
    HttpStatus.CONFLICT,
  );
}

/** §10 reference-profile gates — archive is user_roles-gated (a live
 *  grant still resolves through the group); hard-delete additionally
 *  requires zero member rows. */
export function scopeGroupReferenced(
  entity: string,
  referencedBy: { entity: string; count: number }[],
): HttpException {
  return new HttpException(
    {
      code: SCOPE_GROUP_ERROR_CODES.SCOPE_GROUP_REFERENCED,
      message: `${entity} is still referenced`,
      details: { referencedBy },
    },
    HttpStatus.CONFLICT,
  );
}

export function scopeGroupInvalidTransition(
  entity: string,
  attempted: string,
  current: string,
): HttpException {
  return new HttpException(
    {
      code: SCOPE_GROUP_ERROR_CODES.SCOPE_GROUP_INVALID_TRANSITION,
      message: `${entity} cannot ${attempted} while ${current} — transitions own the lifecycle state`,
      details: { attempted, current },
    },
    HttpStatus.CONFLICT,
  );
}

export function scopeGroupPurgeReasonRequired(entity: string): HttpException {
  return new HttpException(
    {
      code: SCOPE_GROUP_ERROR_CODES.SCOPE_GROUP_PURGE_REASON_REQUIRED,
      message: `${entity} purge requires a reason (recorded in the audit payload)`,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

/** §10 write-side reference validation — a member bound must name a
 *  live+active org node (deleted/archived/inactive rows are never
 *  valid bound targets). */
export function scopeGroupMemberInvalid(
  entity: string,
  detail: "department" | "location",
): HttpException {
  return new HttpException(
    {
      code: SCOPE_GROUP_ERROR_CODES.SCOPE_GROUP_MEMBER_INVALID,
      message: `${entity} member's ${detail} is missing, archived, or inactive — a bound must name a live org node`,
      details: { detail },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
