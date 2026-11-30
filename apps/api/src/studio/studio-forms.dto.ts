import { z } from "zod";

import { HttpException } from "@nestjs/common";

import {
  conditionOrLiteralBooleanSchema,
  FORM_TARGETS,
  formFieldOverridesSchema,
  type FormTarget,
} from "@myofficehrm/studio-schemas";
import {
  studioValidationFailed,
  type StudioValidationIssue,
} from "../shared/studio/studio.errors.js";

const definitionKeySchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z][a-z0-9-]{0,63}$/, "key must match [a-z][a-z0-9-]{0,63}");

const formTargetSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine(
    (value): value is FormTarget =>
      (FORM_TARGETS as readonly string[]).includes(value),
    { message: "key must be a FORM_TARGETS member" },
  );

export const createFormBody = z.strictObject({
  key: formTargetSchema,
});
export type CreateFormBody = z.infer<typeof createFormBody>;

const formFieldInputSchema = z.strictObject({
  key: definitionKeySchema,
  position: z.number().int(),
  bindingKind: z.enum(["builtin", "custom"]),
  bindingRef: z.string().trim().min(1).max(64),
  overrides: formFieldOverridesSchema.optional(),
});

const formSectionInputSchema = z.strictObject({
  key: definitionKeySchema,
  title: z.string().trim().min(1).max(200),
  position: z.number().int(),
  collapsible: z.boolean(),
  visibility: conditionOrLiteralBooleanSchema.nullable().optional(),
  fields: z.array(formFieldInputSchema),
});

const treeShape = {
  sections: z.array(formSectionInputSchema),
} as const;

export const patchFormBody = z.strictObject(treeShape);
export type PatchFormBody = z.infer<typeof patchFormBody>;
export type FormSectionInput = PatchFormBody["sections"][number];
export type FormFieldInput = FormSectionInput["fields"][number];

export const validateFormBody = z.strictObject({
  key: formTargetSchema,
  ...treeShape,
});
export type ValidateFormBody = z.infer<typeof validateFormBody>;

export const listFormsQuery = z.strictObject({
  key: formTargetSchema.optional(),
  view: z.enum(["live", "archived", "purged"]).default("live"),
  status: z.enum(["draft", "published", "superseded"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().optional(),
});
export type ListFormsQuery = z.infer<typeof listFormsQuery>;

export const purgeFormBody = z.strictObject({
  reason: z.string().trim().min(1).max(500),
});
export type PurgeFormBody = z.infer<typeof purgeFormBody>;

export const uuidParam = z.string().uuid();

type ZodIssueLike = {
  code?: string | undefined;
  path?: readonly (string | number | symbol)[] | undefined;
  message?: string | undefined;
  params?: unknown;
  errors?: readonly (readonly ZodIssueLike[])[] | undefined;
};

function flattenZodIssues(issues: readonly ZodIssueLike[]): ZodIssueLike[] {
  const flattened: ZodIssueLike[] = [];
  for (const issue of issues) {
    if (issue.code === "invalid_union" && issue.errors !== undefined) {
      for (const branch of issue.errors) {
        flattened.push(...flattenZodIssues(branch));
      }
    } else {
      flattened.push(issue);
    }
  }
  return flattened;
}

function documentedCode(code: string): boolean {
  return new Set([
    "unknown-component",
    "unknown-route",
    "unknown-binding",
    "unknown-field",
    "option-unknown",
    "condition-cycle",
    "depth-limit",
    "leaf-limit",
    "bad-operator",
    "bad-value-type",
    "icon-unknown",
    "scheme-unknown",
    "layout-unknown",
    "token-unknown",
    "token-not-permitted",
    "axis-unknown",
    "permission-unknown",
    "module-unknown",
    "hidden-field",
    "read-only-field",
    "unbound-field",
    "group-denied",
  ]).has(code);
}

function issueCode(issue: ZodIssueLike): string {
  const params = issue.params;
  if (typeof params === "object" && params !== null && "code" in params) {
    const code = (params as { code?: unknown }).code;
    if (typeof code === "string") {
      if (code === "axis-invalid") return "axis-unknown";
      if (documentedCode(code)) return code;
      return "bad-value-type";
    }
  }
  if (issue.path?.some((part) => part === "access") === true) {
    return "axis-unknown";
  }
  return "bad-value-type";
}

export function zodIssuesToStudio(
  issues: readonly ZodIssueLike[],
): StudioValidationIssue[] {
  return flattenZodIssues(issues).map((issue) => ({
    path: (issue.path ?? [])
      .filter(
        (part): part is string | number =>
          typeof part === "string" || typeof part === "number",
      )
      .join("."),
    code: issueCode(issue),
    message: issue.message ?? "invalid value",
  }));
}

export function parseFormInput<S extends z.ZodType>(
  schema: S,
  body: unknown,
): z.output<S> {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    throw studioValidationFailed(
      zodIssuesToStudio(parsed.error.issues as ZodIssueLike[]),
    );
  }
  return parsed.data;
}

export function uuidOrNotFound(id: string, notFound: () => HttpException) {
  const parsed = uuidParam.safeParse(id);
  if (!parsed.success) throw notFound();
  return parsed.data;
}
