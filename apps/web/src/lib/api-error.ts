import { isConcurrentModificationCode } from "@myofficehrm/contracts";

import { t } from "../i18n";
import { ApiError } from "../services/api";

/**
 * Server error → surface copy (P3-T9's error contract):
 *
 * - `VALIDATION_FAILED` carries per-field `details` (`{path,message}[]`)
 *   — `fieldErrors` maps `path`'s head segment onto the form's own
 *   field names; anything unmapped lands under `_form` so the page can
 *   render it as a top-line error instead of dropping it.
 * - every other named code → `errors.<CODE>`'s friendly line, with the
 *   code itself still rendered (support/debugging). An unknown code
 *   falls back to the envelope `message` + code.
 */

export interface FieldIssue {
  path: string;
  message: string;
}

/** `error.details` when it's the per-field issue array — else []. */
export function fieldIssues(error: unknown): FieldIssue[] {
  if (!(error instanceof ApiError) || !Array.isArray(error.details)) {
    return [];
  }
  return (error.details as unknown[]).filter(
    (d): d is FieldIssue =>
      typeof d === "object" &&
      d !== null &&
      typeof (d as FieldIssue).path === "string" &&
      typeof (d as FieldIssue).message === "string",
  );
}

/**
 * `VALIDATION_FAILED.details[].path` → `Record<field, message>`.
 * `pathMap` translates server paths onto the form's field keys
 * (`"eligibility.legalEntityIds.0"` → `"legalEntityIds"` via head
 * segment when no explicit map entry). First issue wins per field.
 */
export function fieldErrors(
  error: unknown,
  pathMap: Record<string, string> = {},
): Record<string, string> {
  if (!(error instanceof ApiError) || !error.is("VALIDATION_FAILED")) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const issue of fieldIssues(error)) {
    const segments = issue.path.split(".");
    const head = segments[0] ?? issue.path;
    // `eligibility.legalEntityIds.0` → try the full path, then the
    // two-segment prefix, then the head — nested grammar fields map
    // onto the form's own sub-field keys.
    const two = segments.slice(0, 2).join(".");
    const field = pathMap[issue.path] ?? pathMap[two] ?? pathMap[head] ?? head;
    out[field] ??= issue.message;
  }
  return out;
}

/** The named-code friendly line — `errors.<CODE>` when the dictionary
 *  knows it, else the envelope message. Unknown client/transport
 *  failures get the generic network line. */
export function friendlyError(error: unknown): string {
  if (error instanceof ApiError) {
    const known = t(`errors.${error.code}`);
    if (known !== `errors.${error.code}`) return known;
    // Every domain's `<DOMAIN>_CONCURRENT_MODIFICATION` shares one line.
    if (isConcurrentModificationCode(error.code)) {
      return t("errors.CONCURRENT_MODIFICATION");
    }
    if (error.message !== "") return error.message;
    return t("errors.PROTOCOL_ERROR");
  }
  return t("errors.NETWORK_ERROR");
}

/** The display pair — friendly line + the raw code when one exists
 *  (named codes stay visible per the error-mapping contract). */
export function friendlyErrorWithCode(error: unknown): {
  message: string;
  code?: string;
} {
  if (error instanceof ApiError) {
    return { message: friendlyError(error), code: error.code };
  }
  return { message: friendlyError(error) };
}
