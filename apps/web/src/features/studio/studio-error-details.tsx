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
    <div
      role="alert"
      className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm"
    >
      <p className="font-medium text-destructive">{headline}</p>
      {rows.length === 0 ? null : (
        <ul className="space-y-1">
          {rows.map((row, index) => (
            <li
              key={`${row.path}-${row.code}-${index}`}
              className="grid gap-1 rounded-md bg-card/70 px-2 py-1 font-mono text-xs md:grid-cols-[minmax(0,1fr)_auto]"
            >
              <span className="truncate text-foreground">{row.path}</span>
              <span className="text-destructive">{row.code}</span>
              <span className="text-muted-foreground md:col-span-2">
                {row.message}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
