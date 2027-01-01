import { z } from "zod";

/** Lookup Data request schemas (`02` §10.2, D27). zod owns wire shape;
 *  service validation owns existence, lifecycle, and semantic rules. */
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());

const listCode = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/);

/** Module is plain classification/filter text only (`03` §8): the wire
 *  validates non-empty bounded text, never membership in a registry, a
 *  canonical identifier grammar, ownership, or availability. */
const moduleName = z.string().trim().min(1).max(64);

const optionalDescription = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .nullable()
  .optional();

const expectedRowversion = z.number().int().min(1);

export const lookupDataListListQuery = z.strictObject({
  state: z.enum(["active", "inactive", "archived"]).optional(),
  search: z.string().trim().min(1).max(1000).optional(),
  module: moduleName.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().min(1).optional(),
});
export type LookupDataListListQuery = z.infer<typeof lookupDataListListQuery>;

export const lookupDataValueListQuery = z.strictObject({
  state: z.enum(["active", "inactive", "archived"]).optional(),
  search: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().min(1).optional(),
});
export type LookupDataValueListQuery = z.infer<typeof lookupDataValueListQuery>;

export const lookupDataListCreateBody = z.strictObject({
  code: listCode,
  name: z.string().trim().min(1).max(100),
  description: optionalDescription,
  module: moduleName.nullable().optional(),
  childCode: listCode.nullable().optional(),
  active: z.boolean().optional(),
});
export type LookupDataListCreateBody = z.infer<typeof lookupDataListCreateBody>;

export const lookupDataListPatchBody = z
  .strictObject({
    expectedRowversion,
    name: z.string().trim().min(1).max(100).optional(),
    description: optionalDescription,
    module: moduleName.nullable().optional(),
    childCode: listCode.nullable().optional(),
  })
  .refine(
    (body) =>
      body.name !== undefined ||
      body.description !== undefined ||
      body.module !== undefined ||
      body.childCode !== undefined,
    { message: "at least one mutable field is required" },
  );
export type LookupDataListPatchBody = z.infer<typeof lookupDataListPatchBody>;

/** `position` is stored in a PostgreSQL `integer` (int4) column — migration
 *  0094. An out-of-range integer would pass a bare `z.number().int()` and
 *  then fail the insert with PG 22003 as an unexpected 500, so the wire
 *  schema carries the storage range. Negative positions are legitimate
 *  ordering before zero; the column itself has no tighter CHECK. */
const position = z.number().int().min(-2147483648).max(2147483647);

export const lookupDataValueCreateBody = z.strictObject({
  label: z.string().trim().min(1).max(100),
  position: position.optional(),
  active: z.boolean().optional(),
});
export type LookupDataValueCreateBody = z.infer<
  typeof lookupDataValueCreateBody
>;

export const lookupDataValuePatchBody = z
  .strictObject({
    expectedRowversion,
    label: z.string().trim().min(1).max(100).optional(),
    position: position.optional(),
  })
  .refine((body) => body.label !== undefined || body.position !== undefined, {
    message: "at least one mutable field is required",
  });
export type LookupDataValuePatchBody = z.infer<typeof lookupDataValuePatchBody>;

export const lookupDataLifecycleBody = z.strictObject({
  expectedRowversion,
});
export type LookupDataLifecycleBody = z.infer<typeof lookupDataLifecycleBody>;

export const uuidParam = uuid;
