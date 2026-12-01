import { ApiError } from "../services/api";
import type { FormDescriptor } from "../types/studio";

interface DetailRow {
  path?: unknown;
  code?: unknown;
  message?: unknown;
}

export function studioFieldErrors(
  error: unknown,
  descriptor: FormDescriptor,
): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  const rows = Array.isArray(error.details)
    ? (error.details as DetailRow[])
    : [];
  const out: Record<string, string> = {};
  for (const row of rows) {
    if (typeof row.path !== "string") continue;
    let key: string | undefined;
    if (row.path.startsWith("customFields.")) {
      const customKey = row.path.slice("customFields.".length).split(".")[0];
      key = descriptor.sections
        .flatMap((section) => section.fields)
        .find(
          (field) => field.valueKey === customKey || field.key === customKey,
        )?.key;
    } else {
      const root = row.path.split(".")[0] ?? row.path;
      key = descriptor.sections
        .flatMap((section) => section.fields)
        .find((field) => field.key === root || field.bindingRef === root)?.key;
    }
    const message =
      typeof row.message === "string"
        ? row.message
        : String(row.code ?? "Invalid value");
    // Unmappable rows must not vanish — the form-level summary renders
    // them under the synthetic `__form` key (a server rejection the user
    // can neither see nor act on is a silent failure).
    out[key ?? "__form"] = message;
  }
  return out;
}
