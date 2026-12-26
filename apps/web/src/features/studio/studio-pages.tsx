import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  EmptyState,
  Field,
  PageIntro,
  ReasonDialog,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Textarea,
  toast,
} from "@myofficehrm/ui";
import { LayoutGrid } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import { useShell } from "../../hooks/use-shell";
import { t } from "../../i18n";
import { studioApi } from "../../services/studio";
import type { StudioRegistry } from "../../types/studio";
import { MenuBuilderPage } from "./menu-builder-page";
import { StudioErrorDetails, validationRows } from "./studio-error-details";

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
  const status =
    selected === null ? "" : String(selected.status ?? selected.state ?? "");
  const editable =
    view === activeView && status === "draft" && can("studio:write");
  const save = () => {
    if (selected === null || !editable || !editorJson.valid) return;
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
  /** Every lifecycle action routes through `pendingAction` → a
   *  ConfirmDialog/ReasonDialog — nothing calls `action`/`remove` from a
   *  bare onClick. */
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const runAction = (reason?: string) => {
    if (selected === null || pendingAction === null) return;
    const verb = pendingAction;
    setPendingAction(null);
    const body = verb === "purge" ? { reason } : undefined;
    action(selected.id, verb, body).then(() => {
      setError(null);
      setSelected(null);
      refresh();
    }, setError);
  };
  const runHardDelete = () => {
    if (selected === null) return;
    setPendingAction(null);
    remove(selected.id).then(() => {
      setError(null);
      setSelected(null);
      refresh();
    }, setError);
  };
  const confirmCopy = (verb: string) => {
    switch (verb) {
      case "publish":
        return {
          title: t("studio.confirm.publish"),
          description: t("studio.confirm.publishBody"),
          confirmLabel: t("studio.publish"),
          destructive: false,
        };
      case "unpublish":
        return {
          title: t("studio.confirm.unpublish"),
          description: t("studio.confirm.unpublishBody"),
          confirmLabel: t("studio.unpublish"),
          destructive: false,
        };
      case "revise":
        return {
          title: t("studio.confirm.revise"),
          description: t("studio.confirm.reviseBody", {
            version: String(selected?.version ?? ""),
          }),
          confirmLabel: t("studio.revise"),
          destructive: false,
        };
      case "archive":
        return {
          title: t("studio.confirm.archive"),
          description: t("studio.confirm.archiveBody"),
          confirmLabel: t("studio.archive"),
          destructive: true,
        };
      case "restore":
        return {
          title: t("studio.confirm.restore"),
          description: t("studio.confirm.restoreBody"),
          confirmLabel: t("studio.restore"),
          destructive: false,
        };
      case "unpurge":
        return {
          title: t("studio.confirm.unpurge"),
          description: t("studio.confirm.unpurgeBody"),
          confirmLabel: t("studio.unpurge"),
          destructive: false,
        };
      case "apply":
        return {
          title: t("studio.confirm.apply"),
          description: t("studio.confirm.applyBody"),
          confirmLabel: t("studio.applyTheme"),
          destructive: false,
        };
      default:
        return {
          title: t("studio.confirm.generic"),
          description: undefined,
          confirmLabel: t("common.save"),
          destructive: false,
        };
    }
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
            readOnly={!editable}
            onChange={(event) => setText(event.target.value)}
            className="min-h-72 font-mono text-xs"
          />
          <StudioErrorDetails error={error} />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={!editable || !editorJson.valid}
              onClick={save}
            >
              {t("common.save")}
            </Button>
            {view === activeView &&
            status === "draft" &&
            can("studio:publish") ? (
              <>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setPendingAction("publish")}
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
                onClick={() => setPendingAction("unpublish")}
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
                onClick={() => setPendingAction("revise")}
              >
                {t("studio.revise")}
              </Button>
            ) : null}
            {view === activeView && can("studio:archive") ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setPendingAction("archive")}
              >
                {t("studio.archive")}
              </Button>
            ) : null}
            {view === "archived" && can("studio:restore") ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setPendingAction("restore")}
              >
                {t("studio.restore")}
              </Button>
            ) : null}
            {view === "archived" && can("studio:purge") ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setPendingAction("purge")}
              >
                {t("studio.purge")}
              </Button>
            ) : null}
            {view === "purged" && can("studio:purge") ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setPendingAction("unpurge")}
              >
                {t("studio.unpurge")}
              </Button>
            ) : null}
            {view === activeView &&
            (status === "draft" || status === "superseded") &&
            can("studio:hard-delete") ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setPendingAction("hardDelete")}
              >
                {t("studio.hardDelete")}
              </Button>
            ) : null}
            {kind === "theme" ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setPendingAction("apply")}
              >
                {t("studio.applyTheme")}
              </Button>
            ) : null}
          </div>
        </Card>
      )}
      {pendingAction === "purge" ? (
        <ReasonDialog
          open
          onOpenChange={(open) => !open && setPendingAction(null)}
          title={t("studio.confirm.purge")}
          description={t("studio.confirm.purgeBody")}
          reasonLabel={t("studio.purgeReason")}
          confirmLabel={t("studio.purge")}
          destructive
          onConfirm={(reason) => runAction(reason)}
        />
      ) : null}
      {pendingAction === "hardDelete" ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setPendingAction(null)}
          title={t("studio.hardDelete")}
          description={t("studio.hardDeleteConfirm", {
            key: selected?.key ?? selected?.id ?? "",
          })}
          confirmLabel={t("studio.hardDelete")}
          destructive
          onConfirm={runHardDelete}
        />
      ) : null}
      {pendingAction !== null &&
      pendingAction !== "purge" &&
      pendingAction !== "hardDelete" ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setPendingAction(null)}
          title={confirmCopy(pendingAction).title}
          description={confirmCopy(pendingAction).description}
          confirmLabel={confirmCopy(pendingAction).confirmLabel}
          destructive={confirmCopy(pendingAction).destructive}
          onConfirm={() => runAction()}
        />
      ) : null}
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
  return <MenuBuilderPage />;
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

const LAYOUT_LABEL_KEYS: Record<string, string> = {
  "left-sidebar": "studio.layout.option.leftSidebar",
  "compact-sidebar": "studio.layout.option.compactSidebar",
  "top-nav": "studio.layout.option.topNav",
  hybrid: "studio.layout.option.hybrid",
};

function layoutLabel(layout: string): string {
  const key = LAYOUT_LABEL_KEYS[layout];
  if (key !== undefined) return t(key);
  const words = layout.split("-").filter((word) => word.length > 0);
  if (words.length === 0) return layout;
  return words
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`)
    .join(" ");
}

function StudioLayoutSkeleton() {
  return (
    <Card className="max-w-3xl" aria-busy="true">
      <span className="sr-only">{t("common.loading")}</span>
      <div aria-hidden="true">
        <CardHeader>
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-4 w-full max-w-md" />
        </CardHeader>
        <CardContent className="space-y-2">
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-9 w-full sm:max-w-sm" />
          <Skeleton className="h-4 w-full max-w-sm" />
        </CardContent>
        <CardFooter className="flex-col items-start gap-3 border-t border-border pt-5 sm:flex-row sm:items-center sm:justify-between">
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-9 w-full sm:w-24" />
        </CardFooter>
      </div>
    </Card>
  );
}

export function StudioLayoutPage() {
  const [registry, setRegistry] = useState<StudioRegistry | null>(null);
  const [savedLayout, setSavedLayout] = useState<string | null>(null);
  const [layout, setLayout] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const savingRef = useRef(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    Promise.all([studioApi.registry(), studioApi.getLayout()]).then(
      ([nextRegistry, row]) => {
        if (!active) return;
        setRegistry(nextRegistry);
        setSavedLayout(row.layout);
        setLayout(row.layout);
        setSaveError(null);
        setLoading(false);
      },
      (error) => {
        if (!active) return;
        setRegistry(null);
        setLoadError(error);
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [reload]);

  const registryLayouts = useMemo(() => registry?.layouts ?? [], [registry]);
  const selectLayouts = useMemo(() => {
    if (layout !== "" && !registryLayouts.includes(layout)) {
      return [layout, ...registryLayouts];
    }
    return registryLayouts;
  }, [layout, registryLayouts]);
  const dirty = savedLayout !== null && layout !== savedLayout;
  const layoutValidationError = useMemo(
    () =>
      validationRows(saveError).find((row) => row.path === "layout")?.message,
    [saveError],
  );
  const canSave =
    dirty && registryLayouts.includes(layout) && !loading && !saving;
  const retry = () => setReload((n) => n + 1);

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSave || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    studioApi
      .putLayout(layout)
      .then(
        (row) => {
          setSavedLayout(row.layout);
          setLayout(row.layout);
          toast.success(t("studio.layout.saved"));
        },
        (error) => setSaveError(error),
      )
      .finally(() => {
        savingRef.current = false;
        setSaving(false);
      });
  };

  return (
    <div className="space-y-6">
      <PageIntro
        eyebrow={t("studio.layout.eyebrow")}
        title={t("studio.layoutTitle")}
        description={t("studio.layout.description")}
      />

      {loading ? (
        <StudioLayoutSkeleton />
      ) : loadError !== null ? (
        <div className="max-w-3xl space-y-3">
          <StudioErrorDetails error={loadError} />
          <Button type="button" variant="secondary" size="sm" onClick={retry}>
            {t("common.retry")}
          </Button>
        </div>
      ) : registryLayouts.length === 0 ? (
        <Card className="max-w-3xl">
          <EmptyState
            icon={LayoutGrid}
            title={t("studio.layout.emptyTitle")}
            description={t("studio.layout.emptyDescription")}
            action={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={retry}
              >
                {t("common.retry")}
              </Button>
            }
            className="px-5"
          />
        </Card>
      ) : (
        <Card className="max-w-3xl">
          <form onSubmit={save} aria-busy={saving}>
            <CardHeader>
              <CardTitle>{t("studio.layout.cardTitle")}</CardTitle>
              <CardDescription>
                {t("studio.layout.cardDescription")}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              {saveError === null ? null : (
                <StudioErrorDetails error={saveError} />
              )}
              <Field
                label={t("studio.layout.fieldLabel")}
                htmlFor="studio-layout"
                description={t("studio.layout.fieldHelp")}
                error={layoutValidationError}
              >
                <Select
                  value={layout}
                  onValueChange={setLayout}
                  disabled={saving}
                >
                  <SelectTrigger
                    id="studio-layout"
                    aria-invalid={layoutValidationError !== undefined}
                    aria-describedby={
                      layoutValidationError === undefined
                        ? "studio-layout-desc"
                        : "studio-layout-err"
                    }
                    className="w-full sm:max-w-sm"
                  >
                    <SelectValue placeholder={t("studio.layout.placeholder")} />
                  </SelectTrigger>
                  <SelectContent>
                    {selectLayouts.map((row) => (
                      <SelectItem key={row} value={row}>
                        {layoutLabel(row)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </CardContent>
            <CardFooter className="flex-col items-start gap-3 border-t border-border pt-5 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-muted-foreground" aria-live="polite">
                {dirty ? t("studio.layout.unsaved") : t("studio.layout.clean")}
              </p>
              <Button
                type="submit"
                variant="accent"
                disabled={!canSave}
                className="w-full sm:w-auto"
              >
                {saving ? t("common.saving") : t("studio.layout.save")}
              </Button>
            </CardFooter>
          </form>
        </Card>
      )}
    </div>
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
