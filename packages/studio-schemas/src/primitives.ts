import { z } from "zod";

export const DEFINITION_KEY_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;
export const CUSTOM_FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
export const OPTION_KEY_PATTERN = DEFINITION_KEY_PATTERN;
export const PERMISSION_KEY_PATTERN = /^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/;

export const definitionKeySchema = z
  .string()
  .regex(DEFINITION_KEY_PATTERN, "expected [a-z][a-z0-9-]{0,63}");
export const customFieldKeySchema = z
  .string()
  .regex(CUSTOM_FIELD_KEY_PATTERN, "expected [a-z][a-z0-9_]{0,63}");
export const optionKeySchema = z
  .string()
  .regex(OPTION_KEY_PATTERN, "expected a normalized option key");
export const conditionFieldKeySchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/, "expected a sibling field key");
export const permissionKeySchema = z
  .string()
  .regex(PERMISSION_KEY_PATTERN, "expected resource:action");
export const uuidSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    "expected uuid",
  );
export const isoDateSchema = z.iso.date();
export const isoDateTimeSchema = z.iso.datetime({ offset: true });

export const FIELD_GROUPS = [
  "compensation",
  "financial",
  "identity",
  "documents",
  "notes",
] as const;
export type FieldGroup = (typeof FIELD_GROUPS)[number];
export const fieldGroupSchema = z.enum(FIELD_GROUPS);

export const ACCESS_AXIS_PRINCIPALS = ["admin", "self", "manager"] as const;
export const fieldAccessAxisSchema = z.union([
  z.enum(ACCESS_AXIS_PRINCIPALS),
  z
    .string()
    .regex(
      /^permission:[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/,
      "expected permission:<resource:action>",
    ),
]);
export type FieldAccessAxis = z.infer<typeof fieldAccessAxisSchema>;

export function accessAxisIsSubset(
  write: FieldAccessAxis,
  read: FieldAccessAxis,
): boolean {
  return write === read;
}

export const fieldAccessSchema = z
  .strictObject({
    read: fieldAccessAxisSchema,
    write: fieldAccessAxisSchema,
  })
  .superRefine((access, ctx) => {
    if (!accessAxisIsSubset(access.write, access.read)) {
      ctx.addIssue({
        code: "custom",
        message: "write axis must be a subset of the read axis",
        path: ["write"],
        params: { code: "axis-invalid" },
      });
    }
  });
export type FieldAccess = z.infer<typeof fieldAccessSchema>;

export const DEFAULT_FIELD_ACCESS: FieldAccess = {
  read: "admin",
  write: "admin",
};
