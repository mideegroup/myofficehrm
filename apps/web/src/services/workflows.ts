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

export type WorkflowDefinitionSummary = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  type: string;
  subjectType: string;
  latestVersion: number;
  draftVersion: { id: string; version: number; status: string } | null;
  publishedVersion: { id: string; version: number; status: string } | null;
  deletedAt: string | null;
  purgedAt: string | null;
};

export type WorkflowDefinitionDetail = {
  definition: {
    id: string;
    key: string;
    name: string;
    description: string | null;
    type: string;
    subjectType: string;
    deletedAt: string | null;
    purgedAt: string | null;
  };
  versions: Array<{
    id: string;
    version: number;
    status: string;
    schemaVersion: number;
    content: unknown;
  }>;
};

export type WorkflowValidationResult = {
  valid: boolean;
  issues: Array<{ path: string; code: string; message: string }>;
};

export type WorkflowImportReport = {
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

export const workflowApi = {
  listDefinitions: (params: Record<string, string | number | undefined> = {}) =>
    apiData<{
      items: WorkflowDefinitionSummary[];
      total: number;
      nextCursor: string | null;
    }>(`/workflow/definitions${query(params)}`),
  getDefinition: (id: string) =>
    apiData<WorkflowDefinitionDetail>(`/workflow/definitions/${id}`),
  createDefinition: (body: Record<string, unknown>) =>
    apiData<WorkflowDefinitionDetail>("/workflow/definitions", {
      method: "POST",
      body,
    }),
  patchDefinition: (id: string, body: Record<string, unknown>) =>
    apiData<WorkflowDefinitionDetail>(`/workflow/definitions/${id}`, {
      method: "PATCH",
      body,
    }),
  validateDefinition: (body: Record<string, unknown>) =>
    apiData<WorkflowValidationResult>("/workflow/definitions/validate", {
      method: "POST",
      body,
    }),
  action: (id: string, action: string, body: Record<string, unknown> = {}) =>
    apiData<WorkflowDefinitionDetail>(`/workflow/definitions/${id}/${action}`, {
      method: "POST",
      body,
    }),
  deleteDefinition: (id: string) =>
    apiData<{ deleted: boolean; id: string }>(`/workflow/definitions/${id}`, {
      method: "DELETE",
    }),
  exportDefinitions: () =>
    apiData<Record<string, unknown>>("/workflow/definitions/export"),
  importDefinitions: (body: Record<string, unknown>) =>
    apiData<WorkflowImportReport>("/workflow/definitions/import", {
      method: "POST",
      body,
    }),
  inspectInstance: (id: string) =>
    apiData<Record<string, unknown>>(`/workflow/instances/${id}`),
};
