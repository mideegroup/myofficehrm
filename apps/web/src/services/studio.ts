import type { ExpectedRowversion } from "@myofficehrm/contracts";

import { api } from "./api";

async function apiData<T>(
  path: string,
  options?: Parameters<typeof api>[1],
): Promise<T> {
  return (await api<T>(path, options)).data;
}
import type {
  DashboardDescriptor,
  FormDescriptor,
  ImportReport,
  LayoutDescriptor,
  MenuDescriptor,
  StudioDashboardDefinition,
  StudioFieldItem,
  StudioFormDefinition,
  StudioList,
  StudioMenuDefinition,
  StudioRegistry,
  StudioThemeDefinition,
  ThemeDescriptor,
} from "../types/studio";

const query = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
};

const idem = () => crypto.randomUUID();

/** The optional `02` §10.1 precondition, omitted when absent. */
export const precondition = (
  expectedRowversion: number | undefined,
): Partial<ExpectedRowversion> =>
  expectedRowversion === undefined ? {} : { expectedRowversion };

export const studioApi = {
  registry: () => apiData<StudioRegistry>("/studio/registry"),
  resolveForm: (target: string, surface: "admin" | "self") =>
    apiData<FormDescriptor>(
      `/studio/resolve/form${query({ target, surface })}`,
    ),
  resolveMenu: () => apiData<MenuDescriptor>("/studio/resolve/menu"),
  resolveDashboard: (key = "home") =>
    apiData<DashboardDescriptor>(`/studio/resolve/dashboard${query({ key })}`),
  resolveTheme: () => apiData<ThemeDescriptor>("/studio/resolve/theme"),
  resolveLayout: () => apiData<LayoutDescriptor>("/studio/resolve/layout"),
  getLayout: () => apiData<{ layout: string }>("/studio/layout"),
  putLayout: (layout: string) =>
    apiData<{ layout: string }>("/studio/layout", {
      method: "PUT",
      body: { layout },
    }),

  listFields: (params: Record<string, string | number | undefined> = {}) =>
    apiData<StudioList<StudioFieldItem>>(`/studio/fields${query(params)}`),
  getField: (id: string) => apiData<StudioFieldItem>(`/studio/fields/${id}`),
  createField: (body: Record<string, unknown>) =>
    apiData<StudioFieldItem>("/studio/fields", {
      method: "POST",
      body,
      idempotencyKey: idem(),
    }),
  patchField: (id: string, body: Record<string, unknown>) =>
    apiData<{ item: StudioFieldItem }>(`/studio/fields/${id}`, {
      method: "PATCH",
      body,
    }),
  fieldAction: (
    id: string,
    action: string,
    body: Record<string, unknown> = {},
  ) =>
    apiData<{ item?: StudioFieldItem }>(`/studio/fields/${id}/${action}`, {
      method: "POST",
      body,
    }),
  deleteField: (id: string) =>
    apiData<{ deleted?: boolean }>(`/studio/fields/${id}`, {
      method: "DELETE",
    }),

  listForms: (params: Record<string, string | number | undefined> = {}) =>
    apiData<StudioList<StudioFormDefinition>>(`/studio/forms${query(params)}`),
  getForm: (id: string) => apiData<StudioFormDefinition>(`/studio/forms/${id}`),
  createForm: (body: Record<string, unknown>) =>
    apiData<StudioFormDefinition>("/studio/forms", {
      method: "POST",
      body,
      idempotencyKey: idem(),
    }),
  patchForm: (id: string, body: Record<string, unknown>) =>
    apiData<{ item: StudioFormDefinition }>(`/studio/forms/${id}`, {
      method: "PATCH",
      body,
    }),
  validateForm: (body: Record<string, unknown>) =>
    apiData<{ valid: boolean }>("/studio/forms/validate", {
      method: "POST",
      body,
    }),
  formAction: (
    id: string,
    action: string,
    body: Record<string, unknown> = {},
  ) =>
    apiData<StudioFormDefinition>(`/studio/forms/${id}/${action}`, {
      method: "POST",
      body,
      idempotencyKey: idem(),
    }),
  deleteForm: (id: string) =>
    apiData<{ deleted?: boolean }>(`/studio/forms/${id}`, {
      method: "DELETE",
    }),

  listMenus: (params: Record<string, string | number | undefined> = {}) =>
    apiData<StudioList<StudioMenuDefinition>>(`/studio/menus${query(params)}`),
  getMenu: (id: string) => apiData<StudioMenuDefinition>(`/studio/menus/${id}`),
  createMenu: (body: { name: string }) =>
    apiData<StudioMenuDefinition>("/studio/menus", {
      method: "POST",
      body,
      idempotencyKey: idem(),
    }),
  /* `02` §10.1 — menu writes carry the addressed row's
   * `expectedRowversion` (optional until the precondition becomes
   * mandatory). Checkout takes none: it changes nothing. */
  patchMenu: (
    id: string,
    body: { items: unknown[] } & Partial<ExpectedRowversion>,
  ) =>
    apiData<StudioMenuDefinition>(`/studio/menus/${id}`, {
      method: "PATCH",
      body,
    }),
  validateMenu: (body: { items: unknown[] }) =>
    apiData<{ valid: boolean }>("/studio/menus/validate", {
      method: "POST",
      body,
    }),
  /** Legacy generic action helper — retained for the archive/restore/
   *  purge visibility verbs until the grid fully types them. New
   *  lifecycle code uses the typed verbs below. */
  menuAction: (
    id: string,
    action: string,
    body: Record<string, unknown> = {},
  ) =>
    apiData<StudioMenuDefinition>(`/studio/menus/${id}/${action}`, {
      method: "POST",
      body,
      idempotencyKey: idem(),
    }),
  /** §7 canonical+workspace verb set — checkout creates the editing copy,
   *  cancel destroys it, publish overwrites the canonical record in place. */
  editMenu: (id: string) =>
    apiData<StudioMenuDefinition>(`/studio/menus/${id}/edit`, {
      method: "POST",
      body: {},
      idempotencyKey: idem(),
    }),
  /** `expectedVisibility` — for a discard without the record lock: refused
   *  (`STUDIO_DEF_STATE_INVALID`) once the menu is no longer archived. */
  cancelMenuEdit: (
    id: string,
    expectedRowversion?: number,
    expectedVisibility?: "archived",
  ) =>
    apiData<StudioMenuDefinition>(`/studio/menus/${id}/cancel-edit`, {
      method: "POST",
      body: {
        ...precondition(expectedRowversion),
        ...(expectedVisibility === undefined ? {} : { expectedVisibility }),
      },
    }),
  publishMenu: (id: string, expectedRowversion?: number) =>
    apiData<StudioMenuDefinition>(`/studio/menus/${id}/publish`, {
      method: "POST",
      body: precondition(expectedRowversion),
    }),
  unpublishMenu: (id: string, expectedRowversion?: number) =>
    apiData<StudioMenuDefinition>(`/studio/menus/${id}/unpublish`, {
      method: "POST",
      body: precondition(expectedRowversion),
    }),
  renameMenu: (id: string, name: string, expectedRowversion?: number) =>
    apiData<StudioMenuDefinition>(`/studio/menus/${id}/rename`, {
      method: "POST",
      body: { name, ...precondition(expectedRowversion) },
    }),
  deleteMenu: (id: string) =>
    apiData<{ deleted?: boolean }>(`/studio/menus/${id}`, {
      method: "DELETE",
    }),

  listDashboards: (params: Record<string, string | number | undefined> = {}) =>
    apiData<StudioList<StudioDashboardDefinition>>(
      `/studio/dashboards${query(params)}`,
    ),
  getDashboard: (id: string) =>
    apiData<StudioDashboardDefinition>(`/studio/dashboards/${id}`),
  createDashboard: (body: Record<string, unknown>) =>
    apiData<StudioDashboardDefinition>("/studio/dashboards", {
      method: "POST",
      body,
      idempotencyKey: idem(),
    }),
  patchDashboard: (id: string, body: Record<string, unknown>) =>
    apiData<{ item: StudioDashboardDefinition }>(`/studio/dashboards/${id}`, {
      method: "PATCH",
      body,
    }),
  dashboardAction: (
    id: string,
    action: string,
    body: Record<string, unknown> = {},
  ) =>
    apiData<StudioDashboardDefinition>(`/studio/dashboards/${id}/${action}`, {
      method: "POST",
      body,
      idempotencyKey: idem(),
    }),
  deleteDashboard: (id: string) =>
    apiData<{ deleted?: boolean }>(`/studio/dashboards/${id}`, {
      method: "DELETE",
    }),

  listThemes: (params: Record<string, string | number | undefined> = {}) =>
    apiData<StudioList<StudioThemeDefinition>>(
      `/studio/themes${query(params)}`,
    ),
  getTheme: (id: string) =>
    apiData<StudioThemeDefinition>(`/studio/themes/${id}`),
  createTheme: (body: Record<string, unknown>) =>
    apiData<StudioThemeDefinition>("/studio/themes", {
      method: "POST",
      body,
      idempotencyKey: idem(),
    }),
  patchTheme: (id: string, body: Record<string, unknown>) =>
    apiData<{ item: StudioThemeDefinition }>(`/studio/themes/${id}`, {
      method: "PATCH",
      body,
    }),
  themeAction: (
    id: string,
    action: string,
    body: Record<string, unknown> = {},
  ) =>
    apiData<StudioThemeDefinition>(`/studio/themes/${id}/${action}`, {
      method: "POST",
      body,
      idempotencyKey: idem(),
    }),
  deleteTheme: (id: string) =>
    apiData<{ deleted?: boolean }>(`/studio/themes/${id}`, {
      method: "DELETE",
    }),

  exportDefinitions: (kinds?: string[]) =>
    apiData<Record<string, unknown>>(
      `/studio/definitions/export${query({ kinds: kinds?.join(",") })}`,
    ),
  importDefinitions: (body: {
    formatVersion: number;
    dryRun: boolean;
    definitions: unknown[];
  }) =>
    apiData<ImportReport>("/studio/definitions/import", {
      method: "POST",
      body,
      idempotencyKey: idem(),
    }),

  uploadFile: async (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return apiData<{ item?: { id: string }; id?: string }>(
      "/bff/v1/leave/requests/attachments",
      { method: "POST", body: form },
    );
  },
};
