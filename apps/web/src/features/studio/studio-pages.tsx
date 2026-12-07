import {
  Button,
  Card,
  Skeleton,
  Textarea,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@myofficehrm/ui";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useShell } from "../../hooks/use-shell";
import { t } from "../../i18n";
import { studioApi } from "../../services/studio";
import type { StudioRegistry } from "../../types/studio";
import { analyzeMenuDepth, type MenuDepthAnalysis } from "./menu-depth";
import { StudioErrorDetails } from "./studio-error-details";

const input = "h-9 rounded-lg border border-input bg-background px-2 text-sm";
type Row = Record<string, unknown> & {
  id: string;
  key?: string;
  state?: string;
};

function useRegistry() {
  const [registry, setRegistry] = useState<StudioRegistry | null>(null);
  useEffect(() => {
    studioApi.registry().then(setRegistry, () => setRegistry(null));
  }, []);
  return registry;
}

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">{title}</h1>
      {children}
    </div>
  );
}

function ErrorLine({ error }: { error: unknown }) {
  return <StudioErrorDetails error={error} />;
}

/* Detail responses are server-serialized trees; the PATCH schemas accept
 * only their input shapes. Project one into the other before the editor
 * sees it — otherwise the editor's own load fails its save (server `id`s,
 * `schemaVersion` metadata, menu `parentItemId` + null icons where the
 * input wants `parentKey` + absent icons). */
function projectContentForPatch(contentKey: string, detail: Row): unknown {
  if (contentKey === "__themeContent") {
    return {
      scheme: detail["scheme"],
      modeDefault: detail["modeDefault"],
      tokens: detail["tokens"] ?? {},
    };
  }
  if (contentKey === "items") {
    const rows = Array.isArray(detail["items"])
      ? (detail["items"] as Record<string, unknown>[])
      : [];
    const keyById = new Map(
      rows.map((row) => [row["id"], row["key"]] as const),
    );
    return rows.map((row) => ({
      key: row["key"],
      label: row["label"],
      ...(row["icon"] == null ? {} : { icon: row["icon"] }),
      position: row["position"],
      parentKey:
        row["parentItemId"] == null
          ? null
          : (keyById.get(row["parentItemId"]) ?? null),
      routeId: row["routeId"] ?? null,
      badge: row["badge"] ?? null,
      requiredPermission: row["requiredPermission"] ?? null,
      requiredModule: row["requiredModule"] ?? null,
    }));
  }
  if (contentKey === "widgets") {
    const rows = Array.isArray(detail["widgets"])
      ? (detail["widgets"] as Record<string, unknown>[])
      : [];
    return rows.map((row) => ({
      key: row["key"],
      componentId: row["componentId"],
      position: row["position"],
      title: row["title"] ?? null,
      dataConfig: row["dataConfig"] ?? null,
      requiredPermission: row["requiredPermission"] ?? null,
      requiredModule: row["requiredModule"] ?? null,
    }));
  }
  // form sections — strip row ids + schema metadata, keep the input axes.
  const sections = Array.isArray(detail["sections"])
    ? (detail["sections"] as Record<string, unknown>[])
    : [];
  return sections.map((section) => ({
    key: section["key"],
    title: section["title"],
    position: section["position"],
    collapsible: section["collapsible"],
    visibility: section["visibility"] ?? null,
    fields: (Array.isArray(section["fields"])
      ? (section["fields"] as Record<string, unknown>[])
      : []
    ).map((field) => ({
      key: field["key"],
      position: field["position"],
      bindingKind: field["bindingKind"],
      bindingRef: field["bindingRef"],
      overrides: field["overrides"] ?? {},
    })),
  }));
}

function parseEditorJson(text: string): { valid: boolean; value?: unknown } {
  try {
    return { valid: true, value: JSON.parse(text) as unknown };
  } catch {
    return { valid: false };
  }
}

function MenuStructureHelper({
  json,
  validJson,
  analysis,
  readOnly,
  onTextChange,
}: {
  json: unknown;
  validJson: boolean;
  analysis: MenuDepthAnalysis;
  readOnly: boolean;
  onTextChange(value: string): void;
}) {
  const canEdit = validJson && Array.isArray(json) && !readOnly;
  const addItem = (parentKey: string | null) => {
    if (!canEdit || !Array.isArray(json)) return;
    const entries: unknown[] = json;
    const usedKeys = new Set(analysis.rows.map((row) => row.key));
    const baseKey = parentKey === null ? "menu-item" : "menu-child";
    let key = baseKey;
    let suffix = 2;
    while (usedKeys.has(key)) {
      key = `${baseKey}-${suffix}`;
      suffix += 1;
    }
    let position = 1;
    for (const entry of entries) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry))
        continue;
      const value = (entry as Record<string, unknown>)["position"];
      if (typeof value === "number" && Number.isInteger(value)) {
        position = Math.max(position, value + 1);
      }
    }
    onTextChange(
      JSON.stringify(
        [
          ...entries,
          {
            key,
            label: "New item",
            position,
            parentKey,
            routeId: "dashboard",
          },
        ],
        null,
        2,
      ),
    );
  };
  return (
    <TooltipProvider>
      <div className="space-y-3 rounded-lg border border-border p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="max-w-xl space-y-1">
            <h3 className="text-sm font-medium text-foreground">
              {t("studio.menuStructure")}
            </h3>
            <p className="text-xs text-muted-foreground">
              {t("studio.menuLeafRuleHint")}
            </p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            disabled={!canEdit}
            onClick={() => addItem(null)}
          >
            {t("studio.addRootItem")}
          </Button>
        </div>
        {!validJson || !Array.isArray(json) ? (
          <p className="text-xs text-muted-foreground">
            {t("studio.menuStructureInvalid")}
          </p>
        ) : analysis.rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t("studio.menuStructureEmpty")}
          </p>
        ) : (
          <div className="space-y-1">
            {analysis.rows.map((row) => (
              <div
                key={`${row.index}-${row.key}`}
                className={`flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2 py-1 text-sm ${
                  row.child ? "ml-5" : ""
                }`}
              >
                <div className="min-w-0">
                  <span className="block truncate font-medium text-foreground">
                    {row.label}
                  </span>
                  <span className="block truncate font-mono text-xs text-muted-foreground">
                    {row.key}
                    {row.parentKey === null ? "" : ` ← ${row.parentKey}`}
                  </span>
                </div>
                {row.leaf ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        tabIndex={0}
                        className="inline-flex rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <Button size="sm" variant="ghost" disabled>
                          {t("studio.addChild")}
                        </Button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t("studio.menuLeafRuleHint")}
                    </TooltipContent>
                  </Tooltip>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!canEdit}
                    onClick={() => addItem(row.key)}
                  >
                    {t("studio.addChild")}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
        {analysis.issues.length === 0 ? null : (
          <div
            role="alert"
            className="space-y-1 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
          >
            {analysis.issues.map((issue) => (
              <p key={`${issue.index}-${issue.key}`}>
                {t("studio.menuLeafError", {
                  key: issue.key,
                  label: issue.label,
                  parentKey: issue.parentKey,
                })}
              </p>
            ))}
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}

function DefinitionManager({
  kind,
  title,
  list,
  get,
  create,
  patch,
  action,
  remove,
  createBody,
  contentKey,
  activeView,
  editableKey = false,
}: {
  kind: string;
  title: string;
  list(
    view: string,
    cursor?: string,
  ): Promise<{ items: Row[]; nextCursor?: string | null }>;
  get(id: string): Promise<Row>;
  create(body: Record<string, unknown>): Promise<unknown>;
  patch(id: string, body: Record<string, unknown>): Promise<unknown>;
  action(
    id: string,
    action: string,
    body?: Record<string, unknown>,
  ): Promise<unknown>;
  remove(id: string): Promise<unknown>;
  createBody: Record<string, unknown>;
  contentKey: string;
  activeView: string;
  editableKey?: boolean;
}) {
  const session = useShell();
  const can = (permission: string) => session.nav.permissions.has(permission);
  const [view, setView] = useState(activeView);
  const [items, setItems] = useState<Row[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [createKey, setCreateKey] = useState(String(createBody["key"] ?? ""));
  const [selected, setSelected] = useState<Row | null>(null);
  const [text, setText] = useState("[]");
  const [error, setError] = useState<unknown>(null);
  const [reload, setReload] = useState(0);
  const listRef = useRef(list);
  listRef.current = list;
  useEffect(() => {
    listRef.current(view).then((page) => {
      setItems(page.items);
      setNextCursor(page.nextCursor ?? null);
    }, setError);
  }, [reload, view]);
  const refresh = () => setReload((n) => n + 1);
  const loadMore = () => {
    if (nextCursor === null) return;
    setLoadingMore(true);
    listRef.current(view, nextCursor).then((page) => {
      setItems((current) => [...(current ?? []), ...page.items]);
      setNextCursor(page.nextCursor ?? null);
      setLoadingMore(false);
    }, setError);
  };
  const open = (row: Row) => {
    get(row.id).then((detail) => {
      setSelected(detail);
      setText(
        JSON.stringify(projectContentForPatch(contentKey, detail), null, 2),
      );
    }, setError);
  };
  const editorJson = useMemo(() => parseEditorJson(text), [text]);
  const menuDepthAnalysis: MenuDepthAnalysis =
    kind === "menu" && editorJson.valid
      ? analyzeMenuDepth(editorJson.value)
      : { rows: [], issues: [] };
  const menuDepthBlocked =
    kind === "menu" && menuDepthAnalysis.issues.length > 0;
  const save = () => {
    if (selected === null || menuDepthBlocked) return;
    try {
      const content = JSON.parse(text) as unknown;
      const patchBody =
        contentKey === "__themeContent" ? content : { [contentKey]: content };
      patch(selected.id, patchBody as Record<string, unknown>).then(() => {
        setError(null);
        refresh();
      }, setError);
    } catch {
      setError(new Error(t("studio.invalidJson")));
    }
  };
  const act = (verb: string) => {
    if (selected === null) return;
    const body =
      verb === "purge"
        ? { reason: window.prompt(t("studio.purgeReason")) ?? "" }
        : {};
    if (verb === "purge" && body.reason === "") return;
    action(selected.id, verb, body).then(() => {
      setError(null);
      setSelected(null);
      refresh();
    }, setError);
  };
  const status =
    selected === null ? "" : String(selected.status ?? selected.state ?? "");
  const hardDelete = () => {
    if (selected === null) return;
    if (
      !window.confirm(
        t("studio.hardDeleteConfirm", { key: selected.key ?? selected.id }),
      )
    )
      return;
    remove(selected.id).then(() => {
      setError(null);
      setSelected(null);
      refresh();
    }, setError);
  };
  return (
    <Shell title={title}>
      <ErrorLine error={error} />
      <Card className="p-4">
        <div className="mb-3 flex items-center gap-2">
          <label
            className="text-xs text-muted-foreground"
            htmlFor={`${kind}-view`}
          >
            {t("studio.view")}
          </label>
          <select
            id={`${kind}-view`}
            aria-label={t("studio.view")}
            className={input}
            value={view}
            onChange={(event) => {
              setView(event.target.value);
              setSelected(null);
              setItems(null);
            }}
          >
            <option value={activeView}>
              {activeView === "live"
                ? t("studio.viewLive")
                : t("studio.viewActive")}
            </option>
            <option value="archived">{t("studio.viewArchived")}</option>
            <option value="purged">{t("studio.viewPurged")}</option>
          </select>
          {editableKey ? (
            <input
              aria-label={t("studio.key")}
              placeholder={t("studio.key")}
              className={input}
              value={createKey}
              onChange={(event) => setCreateKey(event.target.value)}
            />
          ) : null}
          <Button
            size="sm"
            onClick={() =>
              create(
                editableKey ? { ...createBody, key: createKey } : createBody,
              ).then(refresh, setError)
            }
          >
            {t("studio.createDraft")}
          </Button>
        </div>
        {items === null ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <>
            <table className="w-full text-sm">
              <tbody>
                {items.map((row) => (
                  <tr key={row.id} className="border-t border-border">
                    <td className="py-2">{row.key}</td>
                    <td>{String(row.status ?? row.state ?? "")}</td>
                    <td className="text-right">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => open(row)}
                      >
                        {t("common.edit")}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {nextCursor === null ? null : (
              <div className="mt-3 text-center">
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={loadingMore}
                  onClick={loadMore}
                >
                  {t("common.loadMore")}
                </Button>
              </div>
            )}
          </>
        )}
      </Card>
      {selected === null ? null : (
        <Card className="space-y-3 p-4">
          <h2 className="font-semibold">
            {selected.key} · {String(selected.status ?? selected.state ?? "")}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t("studio.wholeTreeHint", { kind })}
          </p>
          {kind === "menu" ? (
            <MenuStructureHelper
              json={editorJson.value}
              validJson={editorJson.valid}
              analysis={menuDepthAnalysis}
              readOnly={
                view !== activeView ||
                status !== "draft" ||
                !can("studio:write")
              }
              onTextChange={setText}
            />
          ) : null}
          {kind === "theme" &&
          view === activeView &&
          status === "draft" &&
          can("studio:write") ? (
            <div className="space-y-2 rounded-lg border border-border p-3">
              <label
                className="text-sm font-medium text-foreground"
                htmlFor="theme-logo-upload"
              >
                {t("studio.logoUpload")}
              </label>
              <input
                id="theme-logo-upload"
                type="file"
                accept="image/*"
                className="block text-sm text-muted-foreground"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file === undefined) return;
                  studioApi.uploadFile(file).then((uploaded) => {
                    const id = uploaded.item?.id ?? uploaded.id;
                    if (id === undefined) return;
                    try {
                      const parsed = JSON.parse(text) as Record<
                        string,
                        unknown
                      >;
                      const tokens =
                        typeof parsed["tokens"] === "object" &&
                        parsed["tokens"] !== null
                          ? (parsed["tokens"] as Record<string, unknown>)
                          : {};
                      tokens["logoFileObjectId"] = id;
                      parsed["tokens"] = tokens;
                      setText(JSON.stringify(parsed, null, 2));
                      setError(null);
                    } catch {
                      setError(new Error(t("studio.invalidJson")));
                    }
                  }, setError);
                }}
              />
              <p className="text-xs text-muted-foreground">
                {t("studio.logoUploadHint")}
              </p>
            </div>
          ) : null}
          <Textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            className="min-h-72 font-mono text-xs"
          />
          <StudioErrorDetails error={error} />
          <div className="flex flex-wrap gap-2">
            <span
              title={
                menuDepthBlocked ? t("studio.menuLeafSaveDisabled") : undefined
              }
            >
              <Button size="sm" disabled={menuDepthBlocked} onClick={save}>
                {t("common.save")}
              </Button>
            </span>
            {view === activeView &&
            status === "draft" &&
            can("studio:publish") ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => act("publish")}
                >
                  {t("studio.publish")}
                </Button>
              </>
            ) : null}
            {view === activeView &&
            status === "published" &&
            can("studio:publish") ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => act("unpublish")}
              >
                {t("studio.unpublish")}
              </Button>
            ) : null}
            {view === activeView &&
            (status === "published" || status === "superseded") &&
            can("studio:write") ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => act("revise")}
              >
                {t("studio.revise")}
              </Button>
            ) : null}
            {view === activeView && can("studio:archive") ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => act("archive")}
              >
                {t("studio.archive")}
              </Button>
            ) : null}
            {view === "archived" && can("studio:restore") ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => act("restore")}
              >
                {t("studio.restore")}
              </Button>
            ) : null}
            {view === "archived" && can("studio:purge") ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => act("purge")}
              >
                {t("studio.purge")}
              </Button>
            ) : null}
            {view === "purged" && can("studio:purge") ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => act("unpurge")}
              >
                {t("studio.unpurge")}
              </Button>
            ) : null}
            {view === activeView &&
            (status === "draft" || status === "superseded") &&
            can("studio:hard-delete") ? (
              <Button size="sm" variant="secondary" onClick={hardDelete}>
                {t("studio.hardDelete")}
              </Button>
            ) : null}
            {kind === "theme" ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => act("apply")}
              >
                {t("studio.applyTheme")}
              </Button>
            ) : null}
          </div>
        </Card>
      )}
    </Shell>
  );
}

export { StudioFieldsPage } from "./studio-fields-page";

export function StudioFormsPage() {
  return (
    <DefinitionManager
      kind="form"
      title={t("studio.formsTitle")}
      contentKey="sections"
      createBody={{ key: "employee" }}
      activeView="live"
      list={(view, cursor) =>
        studioApi.listForms({
          key: "employee",
          limit: 50,
          view,
          cursor,
        }) as unknown as Promise<{ items: Row[] }>
      }
      get={(id) => studioApi.getForm(id) as unknown as Promise<Row>}
      create={(body) => studioApi.createForm(body)}
      patch={(id, body) => studioApi.patchForm(id, body)}
      action={(id, verb, body) => studioApi.formAction(id, verb, body)}
      remove={(id) => studioApi.deleteForm(id)}
    />
  );
}
export function StudioMenusPage() {
  return (
    <DefinitionManager
      kind="menu"
      title={t("studio.menusTitle")}
      contentKey="items"
      createBody={{ key: "main-nav" }}
      activeView="active"
      list={(view, cursor) =>
        studioApi.listMenus({ limit: 50, view, cursor }) as unknown as Promise<{
          items: Row[];
        }>
      }
      get={(id) => studioApi.getMenu(id) as unknown as Promise<Row>}
      create={(body) => studioApi.createMenu(body)}
      patch={(id, body) => studioApi.patchMenu(id, body)}
      action={(id, verb, body) => studioApi.menuAction(id, verb, body)}
      remove={(id) => studioApi.deleteMenu(id)}
    />
  );
}
export function StudioDashboardsPage() {
  return (
    <DefinitionManager
      kind="dashboard"
      title={t("studio.dashboardsTitle")}
      contentKey="widgets"
      createBody={{ key: "home" }}
      activeView="active"
      list={(view, cursor) =>
        studioApi.listDashboards({
          limit: 50,
          view,
          cursor,
        }) as unknown as Promise<{
          items: Row[];
        }>
      }
      get={(id) => studioApi.getDashboard(id) as unknown as Promise<Row>}
      create={(body) => studioApi.createDashboard(body)}
      patch={(id, body) => studioApi.patchDashboard(id, body)}
      action={(id, verb, body) => studioApi.dashboardAction(id, verb, body)}
      remove={(id) => studioApi.deleteDashboard(id)}
    />
  );
}

export function StudioThemesPage() {
  const registry = useRegistry();
  return (
    <>
      <RegistryHint registry={registry} />
      <DefinitionManager
        kind="theme"
        title={t("studio.themesTitle")}
        contentKey="__themeContent"
        createBody={{
          key: "tenant",
          scheme: "default",
          modeDefault: "system",
          tokens: {},
        }}
        editableKey
        activeView="active"
        list={(view, cursor) =>
          studioApi.listThemes({
            limit: 50,
            view,
            cursor,
          }) as unknown as Promise<{
            items: Row[];
          }>
        }
        get={(id) => studioApi.getTheme(id) as unknown as Promise<Row>}
        create={(body) => studioApi.createTheme(body)}
        patch={(id, body) => studioApi.patchTheme(id, body)}
        action={(id, verb, body) => studioApi.themeAction(id, verb, body)}
        remove={(id) => studioApi.deleteTheme(id)}
      />
    </>
  );
}

function RegistryHint({ registry }: { registry: StudioRegistry | null }) {
  if (registry === null) return null;
  return (
    <p className="text-xs text-muted-foreground">
      {t("studio.registryTokens")}: {registry.permittedThemeTokens.join(", ")}
    </p>
  );
}

export function StudioLayoutPage() {
  const registry = useRegistry();
  const [layout, setLayout] = useState("left-sidebar");
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    studioApi.getLayout().then((row) => setLayout(row.layout), setError);
  }, []);
  return (
    <Shell title={t("studio.layoutTitle")}>
      <ErrorLine error={error} />
      <Card className="flex max-w-xl gap-3 p-4">
        <select
          className={input}
          value={layout}
          onChange={(e) => setLayout(e.target.value)}
        >
          {(registry?.layouts ?? []).map((row) => (
            <option key={row} value={row}>
              {row}
            </option>
          ))}
        </select>
        <Button
          onClick={() =>
            studioApi.putLayout(layout).then(() => setError(null), setError)
          }
        >
          {t("common.save")}
        </Button>
      </Card>
    </Shell>
  );
}

export function StudioDefinitionsPage() {
  const [bundle, setBundle] = useState("");
  const [report, setReport] = useState<unknown>(null);
  const [error, setError] = useState<unknown>(null);
  const run = (dryRun: boolean) => {
    try {
      const parsed = JSON.parse(bundle) as {
        formatVersion?: number;
        definitions?: unknown[];
      };
      studioApi
        .importDefinitions({
          formatVersion: parsed.formatVersion ?? 1,
          dryRun,
          definitions: parsed.definitions ?? [],
        })
        .then(setReport, setError);
    } catch {
      setError(new Error("Invalid JSON"));
    }
  };
  return (
    <Shell title={t("studio.definitionsTitle")}>
      <ErrorLine error={error} />
      <Card className="space-y-3 p-4">
        <div className="flex gap-2">
          <Button
            size="sm"
            onClick={() =>
              studioApi
                .exportDefinitions()
                .then(
                  (data) => setBundle(JSON.stringify(data, null, 2)),
                  setError,
                )
            }
          >
            {t("studio.export")}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => run(true)}>
            {t("studio.dryRun")}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => run(false)}>
            {t("studio.applyImport")}
          </Button>
        </div>
        <Textarea
          value={bundle}
          onChange={(e) => setBundle(e.target.value)}
          className="min-h-72 font-mono text-xs"
        />
        <pre className="max-h-72 overflow-auto rounded-lg bg-muted p-3 text-xs">
          {report == null ? "" : JSON.stringify(report, null, 2)}
        </pre>
      </Card>
    </Shell>
  );
}
