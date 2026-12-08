import {
  PageIntro,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@myofficehrm/ui";
import { useEffect, useMemo, useState } from "react";

import { useShell } from "../../hooks/use-shell";
import { t } from "../../i18n";
import { studioApi } from "../../services/studio";
import type {
  MenuVersionSummary,
  StudioMenuDefinition,
  StudioRegistry,
} from "../../types/studio";
import { MenuHierarchyPanel } from "./menu-hierarchy-panel";
import { MenuLabelsTab } from "./menu-labels-tab";
import { MenuVersionsGrid } from "./menu-versions-grid";
import {
  fetchAllMenuVersions,
  isArchived,
  isPurged,
  liveChain,
  type MenuView,
} from "./menu-write-path";

function useRegistry() {
  const [registry, setRegistry] = useState<StudioRegistry | null>(null);
  useEffect(() => {
    studioApi.registry().then(setRegistry, () => setRegistry(null));
  }, []);
  return registry;
}

/** `/studio/menus` — the two-tab Menu Builder. Tab 1 manages the
 *  main-nav version chain (grid + hierarchy panel); Tab 2 renames the
 *  merged menu labels. Shared state lives here so a grid action can
 *  load any version into the panel — the panel itself derives
 *  editability from the record's status + permissions. */
export function MenuBuilderPage() {
  const session = useShell();
  const registry = useRegistry();
  const can = (permission: string) => session.nav.permissions.has(permission);

  const [tab, setTab] = useState("builder");
  const [view, setView] = useState<MenuView>("active");
  const [rows, setRows] = useState<MenuVersionSummary[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [record, setRecord] = useState<StudioMenuDefinition | null>(null);
  const [recordLoading, setRecordLoading] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    fetchAllMenuVersions().then(
      (next) => {
        setRows(next);
        setError(null);
      },
      (err) => {
        /* A failed list proves nothing about the chain — keep `rows`
         * null (loading) rather than an empty array that would offer
         * "Add menu" against a possibly-reserved key. */
        setError(err);
      },
    );
  }, [reload]);

  const loadRow = (row: MenuVersionSummary) => {
    setRecordLoading(true);
    studioApi.getMenu(row.id).then(
      (detail) => {
        setRecord(detail);
        setRecordLoading(false);
      },
      (err) => {
        setError(err);
        setRecordLoading(false);
      },
    );
  };

  /** Which grid bucket a detail record belongs to — computed off the
   *  record itself (not `rows`) so post-action loads are correct even
   *  before the chain refetch lands. */
  const viewOf = (detail: StudioMenuDefinition): MenuView =>
    isPurged(detail) || isArchived(detail)
      ? "archived"
      : detail.status === "superseded"
        ? "superseded"
        : "active";

  const loadDetail = (detail: StudioMenuDefinition) => {
    setRecord(detail);
    // A post-action load can land outside the current view (e.g. Revise
    // from the Superseded view mints a draft) — follow it so the grid
    // keeps showing the loaded row selected.
    if (detail.id !== record?.id && view !== "all") {
      const dest = viewOf(detail);
      if (dest !== view) setView(dest);
    }
  };

  // First paint lands on the live chain head — published beats draft.
  useEffect(() => {
    if (rows === null || record !== null) return;
    const chain = liveChain(rows);
    const preferred = chain.published ?? chain.draft ?? null;
    if (preferred !== null) loadRow(preferred);
  }, [rows]);

  /** The panel mirrors the grid's selection — when the loaded record
   *  leaves the current view bucket (the view switched, or the record's
   *  own status moved it out — unpublish/archive/purge), it clears back
   *  to the empty state instead of showing a stale record. */
  useEffect(() => {
    if (record === null || view === "all") return;
    if (viewOf(record) !== view) setRecord(null);
  }, [record, view]);

  /** Post-mutation refresh — reload the chain, re-resolve live nav, and
   *  re-read the loaded record (its items/status may have changed). The
   *  refetch applies only while the selection still points at the same
   *  record — a cross-version action (revise/restore/save-as-draft)
   *  already loaded its own detail, and the stale refetch must not
   *  clobber it when it lands later. */
  const changed = () => {
    setReload((n) => n + 1);
    session.refreshMenu();
    const id = record?.id;
    if (id !== undefined) {
      studioApi.getMenu(id).then(
        (detail) => setRecord((prev) => (prev?.id === id ? detail : prev)),
        () => undefined,
      );
    }
  };

  /** Required-permission vocabulary for the item sheet — the union of
   *  the session's permissions and every registered route gate. */
  const permissionOptions = useMemo(() => {
    const set = new Set<string>(session.nav.permissions);
    for (const route of registry?.navRoutes ?? []) {
      if (route.permission !== undefined) set.add(route.permission);
    }
    return [...set].sort();
  }, [session.nav.permissions, registry]);

  return (
    <div>
      <PageIntro
        eyebrow={t("studio.menuBuilder.eyebrow")}
        title={t("studio.menuBuilder.title")}
        description={t("studio.menuBuilder.subtitle")}
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="builder">
            {t("studio.menuBuilder.tabBuilder")}
          </TabsTrigger>
          <TabsTrigger value="labels">
            {t("studio.menuBuilder.tabLabels")}
          </TabsTrigger>
        </TabsList>
        {/* forceMount: the hierarchy panel owns an unsaved working tree —
         *  unmounting on tab switch would silently discard it. Mounted
         *  (hidden) it survives a Custom-Menu-Name detour intact. */}
        <TabsContent
          value="builder"
          forceMount
          hidden={tab !== "builder"}
          className="mt-4 space-y-4"
        >
          <MenuVersionsGrid
            rows={rows}
            error={error}
            selectedId={record?.id ?? null}
            can={can}
            view={view}
            onViewChange={setView}
            onLoad={loadRow}
            onLoaded={loadDetail}
            onChanged={changed}
          />
          <MenuHierarchyPanel
            record={record}
            loading={recordLoading}
            rows={rows}
            can={can}
            registry={registry}
            permissionOptions={permissionOptions}
            onLoaded={loadDetail}
            onChanged={changed}
          />
        </TabsContent>
        <TabsContent value="labels" className="mt-4">
          <MenuLabelsTab rows={rows} can={can} onChanged={changed} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
