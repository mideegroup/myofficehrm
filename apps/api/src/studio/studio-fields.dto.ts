import { z } from "zod";

import {
  CUSTOM_FIELD_KEY_PATTERN,
  FIELD_GROUPS,
  FORM_TARGETS,
} from "@myofficehrm/studio-schemas";
import { validationFailed } from "../shared/auth/errors.js";

const trimmed = z.string().trim();
const keySchema = z
  .string()
  .transform((value) => value.trim().toLowerCase())
  .refine((value) => CUSTOM_FIELD_KEY_PATTERN.test(value), {
    message: "expected [a-z][a-z0-9_]{0,63}",
  });

export const createFieldBody = z.strictObject({
  key: keySchema,
  target: z.enum(FORM_TARGETS),
  type: z.string(),
  label: trimmed.min(1).max(200),
  helpText: trimmed.min(1).max(1000).nullish(),
  fieldGroup: z.enum(FIELD_GROUPS).nullish(),
  config: z.record(z.string(), z.unknown()).optional(),
});
export type CreateFieldBody = z.output<typeof createFieldBody>;

/** §2.2/§3.2 — `key` and `target` are absent, not merely ignored: a
 *  rename is delete+recreate, never PATCH. */
export const patchFieldBody = z.strictObject({
  type: z.string().optional(),
  label: trimmed.min(1).max(200).optional(),
  helpText: trimmed.min(1).max(1000).nullable().optional(),
  fieldGroup: z.enum(FIELD_GROUPS).nullable().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});
export type PatchFieldBody = z.output<typeof patchFieldBody>;

export const listFieldsQuery = z.strictObject({
  view: z.enum(["list", "archived", "purged"]).optional(),
  target: z.enum(FORM_TARGETS).optional(),
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type ListFieldsQuery = z.output<typeof listFieldsQuery>;

export const purgeFieldBody = z.strictObject({
  reason: trimmed.min(1).max(1000),
});
export const uuidParam = z.string().uuid();

export function parseBody<S extends z.ZodType>(
  schema: S,
  body: unknown,
): z.output<S> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw validationFailed(
      result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    );
  }
  return result.data;
}
