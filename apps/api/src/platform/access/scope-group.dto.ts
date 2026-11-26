import { z } from "zod";

/**
 * Scope-group request DTOs (`03` §3 scope_group_id, employee-core §8)
 * — zod at the controller edge, same convention as `org.dto.ts`.
 *
 * Nullable-ref convention: `undefined` = field absent (leave
 * unchanged on PATCH), explicit `null` = clear it.
 */
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const nameField = z.string().trim().min(1).max(100);

export const scopeGroupListQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  /** §10's lifecycle view — absent = the live List view. */
  view: z.enum(["list", "archived", "purged"]).optional(),
});
export type ScopeGroupListQuery = z.infer<typeof scopeGroupListQuery>;

export const scopeGroupCreateBody = z.object({
  name: nameField,
  description: z.string().trim().max(500).nullable().optional(),
});
export type ScopeGroupCreateBody = z.infer<typeof scopeGroupCreateBody>;

export const scopeGroupPatchBody = scopeGroupCreateBody.partial().extend({
  /** The `active` flag flips via PATCH on live rows (distinct
   *  activate/deactivate audit — org precedent); on ARCHIVED rows it
   *  moves only via restore (service enforces). */
  active: z.boolean().optional(),
});
export type ScopeGroupPatchBody = z.infer<typeof scopeGroupPatchBody>;

/** One bound per member row — exactly one of departmentId/locationId
 *  (the CHECK's contract expressed at the edge). */
export const memberAddBody = z
  .object({
    departmentId: uuid.optional(),
    locationId: uuid.optional(),
  })
  .refine(
    (b) => (b.departmentId === undefined) !== (b.locationId === undefined),
    { message: "exactly one of departmentId / locationId" },
  );
export type MemberAddBody = z.infer<typeof memberAddBody>;

export const purgeBody = z.object({
  /** §10: a purge REASON — the field must be present; blank falls to
   *  the service's domain 422 (shape vs rule split, org precedent). */
  reason: z.string().trim().max(500),
});
export type PurgeBody = z.infer<typeof purgeBody>;

export const uuidParam = uuid;
