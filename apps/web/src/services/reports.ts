import { api } from "./api";

async function apiData<T>(
  path: string,
  options?: Parameters<typeof api>[1],
): Promise<T> {
  return (await api<T>(path, options)).data;
}

const query = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
};

export type ReportDefinitionSummary = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  dataSource: string;
  latestVersion: number;
  draftVersion: { id: string; version: number; status: string } | null;
  publishedVersion: { id: string; version: number; status: string } | null;
  deletedAt: string | null;
  purgedAt: string | null;
};

export type ReportVersionDetail = {
  id: string;
  version: number;
  status: string;
  schemaVersion: number;
  name: string;
  description: string | null;
  dataSource: string;
  publishedAt: string | null;
  publishedBy: string | null;
  content: {
    dataSource: string;
    definition: Record<string, unknown>;
  };
};

export type ReportDefinitionDetail = {
  definition: {
    id: string;
    key: string;
    name: string;
    description: string | null;
    dataSource: string;
    latestVersion: number;
    deletedAt: string | null;
    purgedAt: string | null;
  };
  versions: ReportVersionDetail[];
};

export type ReportValidationResult = {
  valid: boolean;
  issues: Array<{ path: string; code: string; message: string }>;
};

export type ReportImportReport = {
  mode: "dry-run" | "apply";
  defs: Array<{
    kind: string;
    key: string;
    action: string;
    migrated: boolean;
    applied: boolean;
    errors: Array<{ path: string; code: string; message: string }>;
  }>;
};

/** §15.2 — the table response is the caller-effective truth: columns are
 *  post-omission, cells are typed JSON values. The UI renders this verbatim —
 *  it never re-derives permissions client-side because the server already
 *  applied them; an omitted column simply is not present. */
export type ReportTableResponse = {
  columns: Array<{ key: string; label: string; type: string }>;
  rows: Array<{ id: string; cells: Record<string, unknown> }>;
  nextCursor: string | null;
  governor: { rowLimit: number; timedOut: boolean };
};

export type ReportExecution = {
  id: string;
  reportDefinitionId: string;
  reportVersion: number;
  requestedBy: string | null;
  format: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  rowCount: number | null;
  byteSize: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  idempotencyKey: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
};

export const reportApi = {
  listDefinitions: (params: Record<string, string | number | undefined> = {}) =>
    apiData<{
      items: ReportDefinitionSummary[];
      total: number;
      nextCursor: string | null;
    }>(`/reports/definitions${query(params)}`),
  getDefinition: (id: string) =>
    apiData<ReportDefinitionDetail>(`/reports/definitions/${id}`),
  createDefinition: (body: Record<string, unknown>) =>
    apiData<ReportDefinitionDetail>("/reports/definitions", {
      method: "POST",
      body,
    }),
  patchDefinition: (id: string, body: Record<string, unknown>) =>
    apiData<ReportDefinitionDetail>(`/reports/definitions/${id}`, {
      method: "PATCH",
      body,
    }),
  validateDefinition: (body: Record<string, unknown>) =>
    apiData<ReportValidationResult>("/reports/definitions/validate", {
      method: "POST",
      body,
    }),
  action: (id: string, action: string, body: Record<string, unknown> = {}) =>
    apiData<ReportDefinitionDetail>(`/reports/definitions/${id}/${action}`, {
      method: "POST",
      body,
    }),
  deleteDefinition: (id: string) =>
    apiData<{ deleted: boolean; id: string }>(`/reports/definitions/${id}`, {
      method: "DELETE",
    }),
  exportDefinitions: () =>
    apiData<Record<string, unknown>>("/reports/definitions/export"),
  importDefinitions: (body: Record<string, unknown>) =>
    apiData<ReportImportReport>("/reports/definitions/import", {
      method: "POST",
      body,
    }),
  query: (id: string, body: { cursor?: string; pageSize?: number } = {}) =>
    apiData<ReportTableResponse>(`/reports/definitions/${id}/query`, {
      method: "POST",
      body,
    }),
  requestExport: (id: string) =>
    apiData<ReportExecution>(`/reports/definitions/${id}/export`, {
      method: "POST",
    }),
  getExecution: (id: string) =>
    apiData<ReportExecution>(`/reports/executions/${id}`),
  cancelExecution: (id: string) =>
    apiData<ReportExecution>(`/reports/executions/${id}/cancel`, {
      method: "POST",
    }),
  issueDownload: (id: string) =>
    apiData<{ url: string; expiresIn: number }>(
      `/reports/executions/${id}/download`,
      { method: "POST" },
    ),
};
