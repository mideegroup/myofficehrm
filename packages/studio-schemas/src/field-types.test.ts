import { describe, expect, it } from "vitest";

import {
  ALLOWED_CONSTRAINTS,
  constraintSchemas,
  FIELD_TYPES,
  fieldConfigSchemas,
  fieldTypeSchema,
  fieldValueSchemas,
  FILE_MIME_TYPES,
  IMAGE_MIME_TYPES,
  type FieldType,
} from "./field-types.js";

const uuid = "123e4567-e89b-42d3-a456-426614174000";
const values: Record<FieldType, unknown> = {
  text: "short text",
  textarea: "line one\nline two",
  number: 42.5,
  currency: { amountMinor: "-1250", currencyCode: "LKR" },
  date: "2026-01-31",
  "date-time": "2026-01-31T10:15:30Z",
  boolean: true,
  email: "person@example.com",
  phone: "+94771234567",
  url: "https://example.com/path",
  select: "permanent",
  "multi-select": ["permanent", "remote"],
  radio: "permanent",
  file: uuid,
  image: uuid,
  "employee-ref": uuid,
  "department-ref": uuid,
  "location-ref": uuid,
};
const options = [
  { key: "permanent", label: "Permanent" },
  { key: "remote", label: "Remote" },
];
const configs: Record<FieldType, unknown> = {
  text: { maxLength: 100 },
  textarea: { maxLength: 1000 },
  number: { integer: true },
  currency: { currencyCode: "LKR" },
  date: {},
  "date-time": {},
  boolean: {},
  email: {},
  phone: {},
  url: {},
  select: { options },
  "multi-select": { options },
  radio: { options },
  file: { maxBytes: 1024, mimeAllowlist: ["application/pdf"] },
  image: { maxBytes: 1024 },
  "employee-ref": {},
  "department-ref": {},
  "location-ref": {},
};
const validConstraints: Record<FieldType, unknown> = {
  text: { required: true, minLength: 1, maxLength: 20, pattern: "^[a-z]+$" },
  textarea: { required: true, minLength: 1, maxLength: 200 },
  number: { required: true, min: 0, max: 10 },
  currency: { required: true, min: "0", max: "1000" },
  date: { required: true, minDate: "today", maxDate: "2027-01-01" },
  "date-time": { required: true, minDate: "2026-01-01", maxDate: "today" },
  boolean: { required: true },
  email: { required: true, maxLength: 320 },
  phone: { required: true, pattern: "^\\+" },
  url: { required: true, pattern: "^https://" },
  select: { required: true },
  "multi-select": { required: true, minItems: 1, maxItems: 2 },
  radio: { required: true },
  file: { required: true, fileMaxBytes: 1024, fileMime: ["application/pdf"] },
  image: { required: true, fileMaxBytes: 1024 },
  "employee-ref": { required: true },
  "department-ref": { required: true },
  "location-ref": { required: true },
};

describe("§3.1 field type vocabulary", () => {
  it("ships exactly the 18 recorded types", () => {
    expect(FIELD_TYPES).toEqual([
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
    ]);
  });

  it.each(FIELD_TYPES)("round-trips the %s value and config shape", (type) => {
    expect(fieldValueSchemas[type].parse(values[type])).toEqual(values[type]);
    expect(fieldConfigSchemas[type].parse(configs[type])).toEqual(
      configs[type],
    );
  });

  it.each(FIELD_TYPES)(
    "accepts exactly the %s allowed constraint set",
    (type) => {
      const parsed = constraintSchemas[type].parse(
        validConstraints[type],
      ) as Record<string, unknown>;
      expect(Object.keys(parsed).sort()).toEqual(
        Object.keys(validConstraints[type] as Record<string, unknown>).sort(),
      );
      for (const key of Object.keys(parsed)) {
        expect(ALLOWED_CONSTRAINTS[type]).toContain(key);
      }
    },
  );

  it.each(FIELD_TYPES)(
    "rejects an operator outside the %s allowed set",
    (type) => {
      expect(
        constraintSchemas[type].safeParse({ definitelyNotAnOperator: true })
          .success,
      ).toBe(false);
    },
  );

  it("encodes currency structurally without a parseMoney dependency", () => {
    expect(
      fieldValueSchemas.currency.safeParse({
        amountMinor: "123",
        currencyCode: "USD",
      }).success,
    ).toBe(true);
    expect(
      fieldValueSchemas.currency.safeParse({
        amountMinor: 123,
        currencyCode: "USD",
      }).success,
    ).toBe(false);
    expect(
      fieldValueSchemas.currency.safeParse({
        amountMinor: "12.3",
        currencyCode: "USD",
      }).success,
    ).toBe(false);
    expect(
      fieldValueSchemas.currency.safeParse({
        amountMinor: "123",
        currencyCode: "usd",
      }).success,
    ).toBe(false);
  });

  it("normalizes the select-family option grammar", () => {
    expect(fieldConfigSchemas.select.safeParse({ options }).success).toBe(true);
    expect(fieldConfigSchemas.select.safeParse({ options: [] }).success).toBe(
      false,
    );
    expect(
      fieldConfigSchemas.select.safeParse({
        options: [...options, { key: "permanent", label: "Duplicate" }],
      }).success,
    ).toBe(false);
    expect(
      fieldConfigSchemas.select.safeParse({
        options: Array.from({ length: 201 }, (_, index) => ({
          key: `o${index}`,
          label: `Option ${index}`,
        })),
      }).success,
    ).toBe(false);
  });

  it("bounds number values below 2^53", () => {
    expect(fieldValueSchemas.number.safeParse(2 ** 53 - 1).success).toBe(true);
    expect(fieldValueSchemas.number.safeParse(2 ** 53).success).toBe(false);
    expect(fieldValueSchemas.number.safeParse(Number.NaN).success).toBe(false);
  });

  it("fixes file and image MIME vocabulary", () => {
    expect(FILE_MIME_TYPES).toContain("application/pdf");
    expect(IMAGE_MIME_TYPES).toEqual(["image/jpeg", "image/png", "image/webp"]);
    expect(
      fieldConfigSchemas.image.safeParse({ mimeAllowlist: ["image/png"] })
        .success,
    ).toBe(false);
    expect(
      fieldConfigSchemas.file.safeParse({
        mimeAllowlist: ["application/x-msdownload"],
      }).success,
    ).toBe(false);
  });

  it("rejects unsafe or non-compiling constraint regexes by construction", () => {
    expect(
      constraintSchemas.text.safeParse({
        pattern: "^(a)" + String.fromCharCode(92) + "1$",
      }).success,
    ).toBe(false);
    expect(
      constraintSchemas.text.safeParse({ pattern: "(?<=prefix)value" }).success,
    ).toBe(false);
    expect(constraintSchemas.text.safeParse({ pattern: "(?" }).success).toBe(
      false,
    );
    expect(
      constraintSchemas.text.safeParse({ pattern: "a".repeat(257) }).success,
    ).toBe(false);
  });

  it("rejects inverted ranges", () => {
    expect(
      constraintSchemas.number.safeParse({ min: 10, max: 2 }).success,
    ).toBe(false);
    expect(
      constraintSchemas.currency.safeParse({ min: "10", max: "2" }).success,
    ).toBe(false);
    expect(
      constraintSchemas.date.safeParse({
        minDate: "2027-01-01",
        maxDate: "2026-01-01",
      }).success,
    ).toBe(false);
  });

  it("reports malformed currency bounds as validation issues without throwing", () => {
    expect(() =>
      constraintSchemas.currency.safeParse({ min: "10.50", max: "2000" }),
    ).not.toThrow();
    expect(
      constraintSchemas.currency.safeParse({ min: "10.50", max: "2000" })
        .success,
    ).toBe(false);
    expect(
      constraintSchemas.currency.safeParse({ min: "2000", max: "abc" }).success,
    ).toBe(false);
    expect(
      constraintSchemas.currency.safeParse({ min: "100", max: "2000" }).success,
    ).toBe(true);
  });

  it("has no type:custom or later-vocabulary escape hatch", () => {
    for (const type of [
      "custom",
      "formula",
      "calculated",
      "rich-text",
      "repeatable-group",
    ]) {
      expect(fieldTypeSchema.safeParse(type).success).toBe(false);
    }
  });

  it("is closed against unknown config keys", () => {
    expect(
      fieldConfigSchemas.text.safeParse({
        maxLength: 10,
        script: "alert(1)",
      }).success,
    ).toBe(false);
  });
});
