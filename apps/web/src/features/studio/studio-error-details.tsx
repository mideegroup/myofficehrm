import { Alert } from "@myofficehrm/ui";

import { t } from "../../i18n";
import { ApiError } from "../../services/api";

interface DetailRow {
  path?: unknown;
  code?: unknown;
  message?: unknown;
}

export function validationRows(error: unknown): Array<{
  path: string;
  code: string;
  message: string;
}> {
  if (!(error instanceof ApiError) || !Array.isArray(error.details)) return [];
  return (error.details as DetailRow[])
    .filter((row) => typeof row.path === "string")
    .map((row) => ({
      path: row.path as string,
      code: typeof row.code === "string" ? row.code : "validation-error",
      message:
        typeof row.message === "string"
          ? row.message
          : t("errors.VALIDATION_FAILED"),
    }));
}

export function StudioErrorDetails({ error }: { error: unknown }) {
  if (error == null) return null;
  const rows = validationRows(error);
  const headline =
    error instanceof ApiError
      ? `${error.code}: ${error.message}`
      : error instanceof Error
        ? error.message
        : t("errors.NETWORK_ERROR");
  return (
    <Alert tone="danger" title={headline}>
      {rows.length === 0 ? null : (
        <ul className="space-y-1.5">
          {rows.map((row, index) => (
            <li
              key={`${row.path}-${row.code}-${index}`}
              className="grid gap-x-3 gap-y-0.5 font-mono text-xs md:grid-cols-[minmax(0,1fr)_auto]"
            >
              <span className="truncate text-foreground">{row.path}</span>
              <span className="text-destructive">{row.code}</span>
              <span className="text-foreground md:col-span-2">
                {row.message}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Alert>
  );
}
