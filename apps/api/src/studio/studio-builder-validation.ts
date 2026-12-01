import z from "zod";

import type { FormValidationIssue } from "@myofficehrm/studio-schemas";
import type { StudioValidationIssue } from "../shared/studio/studio.errors.js";

export type BuilderIssue = StudioValidationIssue & {
  details?: Record<string, unknown> | undefined;
};

export function builderIssue(
  path: string,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): BuilderIssue {
  return { path, code, message, ...(details === undefined ? {} : { details }) };
}

function leaf(path: PropertyKey[]): string {
  return String(path.at(-1) ?? "");
}

function codeForZodIssue(issue: z.ZodIssue): string {
  if (
    issue.code === "unrecognized_keys" ||
    issue.code === "invalid_key" ||
    issue.code === "invalid_element"
  ) {
    return "unknown-key";
  }
  if (issue.code === "invalid_union") return "bad-value-type";
  const params = (issue as { params?: { code?: string } }).params;
  if (params?.code === "unknown-registry-member") {
    const name = leaf(issue.path);
    if (name === "routeId") return "unknown-route";
    if (name === "componentId") return "unknown-component";
    return "unknown-key";
  }
  const name = leaf(issue.path);
  if (name === "routeId") return "unknown-route";
  if (name === "icon") return "icon-unknown";
  if (name === "componentId") return "unknown-component";
  if (name === "requiredModule") return "module-unknown";
  if (name === "scheme") return "scheme-unknown";
  return "bad-value-type";
}

export function mapValidatorIssue(issue: FormValidationIssue): BuilderIssue {
  return {
    path: issue.path
      .map((part) => (typeof part === "number" ? `[${part}]` : `.${part}`))
      .join("")
      .replace(/^\./, ""),
    code: issue.code,
    message: issue.message,
  };
}

export function builderZodIssues(
  error: z.ZodError,
  basePath = "",
): BuilderIssue[] {
  return error.issues.map((issue) => {
    const suffix = issue.path.map((part) => `[${String(part)}]`).join("");
    return builderIssue(
      `${basePath}${suffix}`,
      codeForZodIssue(issue),
      issue.message,
    );
  });
}

export function parseCanonical<T>(
  schema: z.ZodType<T>,
  value: unknown,
  basePath: string,
): { value?: T; issues: BuilderIssue[] } {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { value: parsed.data, issues: [] };
  return { issues: builderZodIssues(parsed.error, basePath) };
}
