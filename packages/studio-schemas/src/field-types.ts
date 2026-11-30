import { z } from "zod";

import {
  fieldAccessSchema,
  isoDateSchema,
  isoDateTimeSchema,
  optionKeySchema,
  uuidSchema,
} from "./primitives.js";

export const FIELD_TYPES = [
  "text",
  "textarea",
  "number",
  "currency",
  "date",
  "date-time",
  "boolean",
  "email",
  "phone",
  "url",
  "select",
  "multi-select",
  "radio",
  "file",
  "image",
  "employee-ref",
  "department-ref",
  "location-ref",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export const fieldTypeSchema = z.enum(FIELD_TYPES);

export const moneyAmountMinorSchema = z
  .string()
  .regex(/^-?\d+$/, "expected a decimal integer string");
export const currencyCodeSchema = z
  .string()
  .regex(/^[A-Z]{3}$/, "expected ISO-4217 alpha-3");
export const currencyValueSchema = z.strictObject({
  amountMinor: moneyAmountMinorSchema,
  currencyCode: currencyCodeSchema,
});
export type CurrencyValue = z.infer<typeof currencyValueSchema>;

const boundedNumberSchema = z
  .number()
  .finite()
  .refine((value) => Math.abs(value) < 2 ** 53, "magnitude must be < 2^53");
const phoneValueSchema = z
  .string()
  .max(16)
  .regex(/^\+[1-9]\d{1,14}$/, "expected an E.164-shaped number");
const urlValueSchema = z
  .string()
  .max(2048)
  .regex(/^https?:\/\//, "expected an http(s) URL")
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch {
      return false;
    }
  }, "expected a valid URL");
export const selectOptionSchema = z.strictObject({
  key: optionKeySchema,
  label: z.string().trim().min(1).max(200),
});
export const selectOptionsSchema = z
  .array(selectOptionSchema)
  .min(1)
  .max(200)
  .refine(
    (options) =>
      new Set(options.map((option) => option.key)).size === options.length,
    "option keys must be unique",
  );
const optionKeyArraySchema = z
  .array(optionKeySchema)
  .refine((keys) => new Set(keys).size === keys.length, "keys must be unique");

export const FILE_MIME_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "text/csv",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
] as const;
export type FileMimeType = (typeof FILE_MIME_TYPES)[number];
export const IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const satisfies readonly FileMimeType[];
export const DEFAULT_FILE_MAX_BYTES = 25 * 1024 * 1024;

const uniqueMimeList = z
  .array(z.enum(FILE_MIME_TYPES))
  .min(1)
  .refine(
    (values) => new Set(values).size === values.length,
    "MIME types must be unique",
  );
const byteLimitSchema = z.number().int().positive().max(DEFAULT_FILE_MAX_BYTES);
const accessKey = { access: fieldAccessSchema.optional() } as const;

export const fieldValueSchemas = {
  text: z.string(),
  textarea: z.string(),
  number: boundedNumberSchema,
  currency: currencyValueSchema,
  date: isoDateSchema,
  "date-time": isoDateTimeSchema,
  boolean: z.boolean(),
  email: z.string().email(),
  phone: phoneValueSchema,
  url: urlValueSchema,
  select: optionKeySchema,
  "multi-select": optionKeyArraySchema,
  radio: optionKeySchema,
  file: uuidSchema,
  image: uuidSchema,
  "employee-ref": uuidSchema,
  "department-ref": uuidSchema,
  "location-ref": uuidSchema,
} as const;

export const fieldConfigSchemas = {
  text: z.strictObject({
    maxLength: z.number().int().positive().optional(),
    ...accessKey,
  }),
  textarea: z.strictObject({
    maxLength: z.number().int().positive().optional(),
    ...accessKey,
  }),
  number: z.strictObject({
    integer: z.boolean().optional(),
    ...accessKey,
  }),
  currency: z.strictObject({
    currencyCode: currencyCodeSchema.optional(),
    ...accessKey,
  }),
  date: z.strictObject({ ...accessKey }),
  "date-time": z.strictObject({ ...accessKey }),
  boolean: z.strictObject({ ...accessKey }),
  email: z.strictObject({ ...accessKey }),
  phone: z.strictObject({ ...accessKey }),
  url: z.strictObject({ ...accessKey }),
  select: z.strictObject({ options: selectOptionsSchema, ...accessKey }),
  "multi-select": z.strictObject({
    options: selectOptionsSchema,
    ...accessKey,
  }),
  radio: z.strictObject({ options: selectOptionsSchema, ...accessKey }),
  file: z.strictObject({
    maxBytes: byteLimitSchema.optional(),
    mimeAllowlist: uniqueMimeList.optional(),
    ...accessKey,
  }),
  image: z.strictObject({
    maxBytes: byteLimitSchema.optional(),
    ...accessKey,
  }),
  "employee-ref": z.strictObject({ ...accessKey }),
  "department-ref": z.strictObject({ ...accessKey }),
  "location-ref": z.strictObject({ ...accessKey }),
} as const;

export type FieldConfig<T extends FieldType = FieldType> = z.infer<
  (typeof fieldConfigSchemas)[T]
>;
export type FieldValue<T extends FieldType = FieldType> = z.infer<
  (typeof fieldValueSchemas)[T]
>;

const requiredOnly = { required: z.boolean().optional() } as const;
const positiveInt = z.number().int().positive();
const nonNegativeInt = z.number().int().min(0);
const lengthRange = {
  minLength: nonNegativeInt.optional(),
  maxLength: positiveInt.optional(),
} as const;
const numericRange = {
  min: boundedNumberSchema.optional(),
  max: boundedNumberSchema.optional(),
} as const;
const minorRange = {
  min: moneyAmountMinorSchema.optional(),
  max: moneyAmountMinorSchema.optional(),
} as const;
export const constraintDateBoundSchema = z.union([
  z.literal("today"),
  isoDateSchema,
]);
const dateRange = {
  minDate: constraintDateBoundSchema.optional(),
  maxDate: constraintDateBoundSchema.optional(),
} as const;
export const constraintPatternSchema = z
  .string()
  .max(256)
  .refine(
    (pattern) =>
      ![...pattern].some((char, index) => {
        if (char !== String.fromCharCode(92)) return false;
        const next = pattern[index + 1];
        if (next === undefined) return false;
        return (
          (next >= "1" && next <= "9") ||
          (next === "k" && pattern[index + 2] === "<")
        );
      }),
    "backreferences are not permitted",
  )
  .refine(
    (pattern) => !/\(\?<[!=]/.test(pattern),
    "lookbehind is not permitted",
  )
  .refine((pattern) => {
    try {
      new RegExp(pattern);
      return true;
    } catch {
      return false;
    }
  }, "pattern must compile");
const fileMimeSchema = z
  .array(z.enum(FILE_MIME_TYPES))
  .min(1)
  .refine(
    (values) => new Set(values).size === values.length,
    "MIME types must be unique",
  );
const itemRange = {
  minItems: nonNegativeInt.optional(),
  maxItems: positiveInt.optional(),
} as const;

function checkNumericRange(
  value: Record<string, unknown>,
  minimumKey: string,
  maximumKey: string,
  ctx: z.RefinementCtx,
): void {
  const minimum = value[minimumKey];
  const maximum = value[maximumKey];
  if (
    typeof minimum === "number" &&
    typeof maximum === "number" &&
    minimum > maximum
  ) {
    ctx.addIssue({
      code: "custom",
      message: `${minimumKey} must not exceed ${maximumKey}`,
      path: [minimumKey],
      params: { code: "range-inverted" },
    });
  }
}

function compareIntegerStrings(left: string, right: string): number {
  const a = BigInt(left);
  const b = BigInt(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function checkMinorRange(
  value: { min?: string | undefined; max?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (
    value.min !== undefined &&
    value.max !== undefined &&
    moneyAmountMinorSchema.safeParse(value.min).success &&
    moneyAmountMinorSchema.safeParse(value.max).success &&
    compareIntegerStrings(value.min, value.max) > 0
  ) {
    ctx.addIssue({
      code: "custom",
      message: "min must not exceed max",
      path: ["min"],
      params: { code: "range-inverted" },
    });
  }
}

function checkDateRange(
  value: { minDate?: string | undefined; maxDate?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (
    value.minDate !== undefined &&
    value.maxDate !== undefined &&
    value.minDate !== "today" &&
    value.maxDate !== "today" &&
    value.minDate > value.maxDate
  ) {
    ctx.addIssue({
      code: "custom",
      message: "minDate must not exceed maxDate",
      path: ["minDate"],
      params: { code: "range-inverted" },
    });
  }
}

export const constraintSchemas = {
  text: z
    .strictObject({
      ...requiredOnly,
      ...lengthRange,
      pattern: constraintPatternSchema.optional(),
    })
    .superRefine((value, ctx) =>
      checkNumericRange(value, "minLength", "maxLength", ctx),
    ),
  textarea: z
    .strictObject({ ...requiredOnly, ...lengthRange })
    .superRefine((value, ctx) =>
      checkNumericRange(value, "minLength", "maxLength", ctx),
    ),
  number: z
    .strictObject({ ...requiredOnly, ...numericRange })
    .superRefine((value, ctx) => checkNumericRange(value, "min", "max", ctx)),
  currency: z
    .strictObject({ ...requiredOnly, ...minorRange })
    .superRefine(checkMinorRange),
  date: z
    .strictObject({ ...requiredOnly, ...dateRange })
    .superRefine(checkDateRange),
  "date-time": z
    .strictObject({ ...requiredOnly, ...dateRange })
    .superRefine(checkDateRange),
  boolean: z.strictObject({ ...requiredOnly }),
  email: z.strictObject({ ...requiredOnly, maxLength: positiveInt.optional() }),
  phone: z.strictObject({
    ...requiredOnly,
    pattern: constraintPatternSchema.optional(),
  }),
  url: z.strictObject({
    ...requiredOnly,
    pattern: constraintPatternSchema.optional(),
  }),
  select: z.strictObject({ ...requiredOnly }),
  "multi-select": z
    .strictObject({ ...requiredOnly, ...itemRange })
    .superRefine((value, ctx) =>
      checkNumericRange(value, "minItems", "maxItems", ctx),
    ),
  radio: z.strictObject({ ...requiredOnly }),
  file: z.strictObject({
    ...requiredOnly,
    fileMaxBytes: byteLimitSchema.optional(),
    fileMime: fileMimeSchema.optional(),
  }),
  image: z.strictObject({
    ...requiredOnly,
    fileMaxBytes: byteLimitSchema.optional(),
  }),
  "employee-ref": z.strictObject({ ...requiredOnly }),
  "department-ref": z.strictObject({ ...requiredOnly }),
  "location-ref": z.strictObject({ ...requiredOnly }),
} as const;

export type FieldConstraints<T extends FieldType = FieldType> = z.infer<
  (typeof constraintSchemas)[T]
>;

export const ALLOWED_CONSTRAINTS = {
  text: ["required", "minLength", "maxLength", "pattern"],
  textarea: ["required", "minLength", "maxLength"],
  number: ["required", "min", "max"],
  currency: ["required", "min", "max"],
  date: ["required", "minDate", "maxDate"],
  "date-time": ["required", "minDate", "maxDate"],
  boolean: ["required"],
  email: ["required", "maxLength"],
  phone: ["required", "pattern"],
  url: ["required", "pattern"],
  select: ["required"],
  "multi-select": ["required", "minItems", "maxItems"],
  radio: ["required"],
  file: ["required", "fileMaxBytes", "fileMime"],
  image: ["required", "fileMaxBytes"],
  "employee-ref": ["required"],
  "department-ref": ["required"],
  "location-ref": ["required"],
} as const satisfies Record<FieldType, readonly string[]>;

export const FIELD_TYPE_DEFINITIONS = Object.fromEntries(
  FIELD_TYPES.map((type) => [
    type,
    {
      valueSchema: fieldValueSchemas[type],
      configSchema: fieldConfigSchemas[type],
      constraintSchema: constraintSchemas[type],
      allowedConstraints: ALLOWED_CONSTRAINTS[type],
    },
  ]),
) as unknown as Record<
  FieldType,
  {
    valueSchema: z.ZodTypeAny;
    configSchema: z.ZodTypeAny;
    constraintSchema: z.ZodTypeAny;
    allowedConstraints: readonly string[];
  }
>;
