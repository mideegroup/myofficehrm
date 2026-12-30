import {
  PageIntro,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@myofficehrm/ui";
import type { RecordLock } from "@myofficehrm/contracts";
import { useEffect, useMemo, useRef, useState } from "react";

import { RecordLockDialog } from "../../components/app/record-lock-dialog";
import { useRecordEditLock } from "../../hooks/use-record-edit-lock";
import { useShell } from "../../hooks/use-shell";
import { t } from "../../i18n";
import { guardedLeave } from "../../lib/navigation-guard";
import { lockedBy, recordLocksApi } from "../../services/record-locks";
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
  groupArtifacts,
  isArchived,
  isLive,
  isPurged,
  menuLock,
  openForEditing,
  publishedArtifact,
  studioMenuApi,
  type MenuView,
  type WithMenuLock,
} from "./menu-write-path";

function useRegistry() {
  const [registry, setRegistry] = useState<StudioRegistry | null>(null);
  useEffect(() => {
    studioApi.registry().then(setRegistry, () => setRegistry(null));
  }, []);
  return registry;
}

/** `/studio/menus` — the two-tab Menu Builder. Tab 1 manages the
 *  menu artifacts (grid + hierarchy panel); Tab 2 renames the merged
 *  menu labels. Shared state lives here so a grid action can load any
 *  row — canonical or workspace — into the panel, and so the grid and the
 *  panel share one edit session: menus are read-only until Edit takes the
 *  artifact's record lock (config-engine §7.5). */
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
  /** The panel is saving, publishing or discarding. Until that settles the
   *  selection stays put: the panel writes the record it is showing. */
  const [saving, setSaving] = useState(false);
  /** Someone else is editing the menu a publish, discard or quick rename
   *  was meant for. */
  const [blockedBy, setBlockedBy] = useState<RecordLock | undefined>();
  const panel = useRef<HTMLDivElement>(null);
  const [reveal, setReveal] = useState(0);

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

  const fetchRow = (row: MenuVersionSummary, show = false) => {
    setRecordLoading(true);
    studioApi.getMenu(row.id).then(
      (detail) => {
        setRecord(detail);
        setRecordLoading(false);
        if (show) setReveal((n) => n + 1);
      },
      (err) => {
        setError(err);
        setRecordLoading(false);
      },
    );
  };

  /** Which grid bucket a detail record belongs to — computed off the
   *  record itself (not `rows`) so post-action loads are correct even
   *  before the artifact refetch lands. */
  const viewOf = (detail: StudioMenuDefinition): MenuView =>
    isPurged(detail) || isArchived(detail) ? "archived" : "active";

  const loadDetail = (detail: StudioMenuDefinition) => {
    setRecord(detail);
    // A post-action load can land outside the current view (e.g. a
    // restore from the Archived view) — follow it so the grid keeps
    // showing the loaded row selected.
    if (view !== "all") {
      const dest = viewOf(detail);
      if (dest !== view) setView(dest);
    }
  };

  /** The canonical id of the menu being edited, or about to be. */
  const target = useRef("");
  const [openError, setOpenError] = useState<unknown>(null);
  const edit = useRecordEditLock({
    lock: () => menuLock(target.current),
    reload: async () => {
      try {
        loadDetail(await openForEditing(studioMenuApi, target.current));
        setReload((n) => n + 1);
        return true;
      } catch (err) {
        setOpenError(err);
        return false;
      }
    },
  });
  const editing =
    edit.status === "editing" && record?.canonicalId === target.current;

  const startEditing = (canonicalId: string) => {
    if (
      saving ||
      edit.status === "starting" ||
      (editing && target.current === canonicalId)
    )
      return;
    guardedLeave(() => {
      edit.stop();
      setOpenError(null);
      target.current = canonicalId;
      void edit.start();
    });
  };

  /** The edit session follows the record: once the panel shows anything but
   *  the row being edited — another menu, or the live record after a
   *  publish or discard — the lock is given back. */
  const editable =
    record !== null &&
    isLive(record) &&
    (record.isWorkspace ||
      (record.status === "draft" && record.workspaceId === null));
  useEffect(() => {
    if (edit.status === "editing" && !(editing && editable)) edit.stop();
  }, [edit.status, editing, editable]);

  /** Publishing, discarding and quick renames take the content away from
   *  whoever is editing it, so they hold the lock while they run. Someone
   *  who may publish but not edit cannot take it; `rowversion` still guards
   *  what they do.
   *
   *  The lock is taken even in an edit session: an administrator may have
   *  unlocked it since, and someone else may be editing. Taking one's own
   *  lock again just resumes it, and the session releases it. */
  const withLock: WithMenuLock = async (canonicalId, action) => {
    if (!can("studio:write")) {
      await action();
      return true;
    }
    const inSession = editing && target.current === canonicalId;
    const lock = menuLock(canonicalId);
    try {
      await recordLocksApi.take(lock);
    } catch (err) {
      const holder = lockedBy(err);
      if (holder === undefined) throw err;
      setBlockedBy(holder);
      return false;
    }
    try {
      await action();
    } finally {
      if (!inSession) void recordLocksApi.release(lock).catch(() => undefined);
    }
    return true;
  };

  /** Loading another row discards the panel's unsaved edits — ask first. */
  const loadRow = (row: MenuVersionSummary, show = false) => {
    if (saving) return;
    if (row.id === record?.id) fetchRow(row, show);
    else guardedLeave(() => fetchRow(row, show));
  };
  /** Publish and discard are decided in the panel, on the content they
   *  affect: the grid only brings it into view. */
  const review = (row: MenuVersionSummary) => loadRow(row, true);
  useEffect(() => {
    if (reveal === 0) return;
    panel.current?.scrollIntoView({ block: "start" });
    panel.current?.focus({ preventScroll: true });
  }, [reveal]);
  const changeView = (next: MenuView) => {
    if (saving) return;
    if (record === null || next === "all" || viewOf(record) === next)
      setView(next);
    else guardedLeave(() => setView(next));
  };

  // First paint lands on the live published artifact — else the first
  // live canonical (a never-published draft), else nothing. An edit on its
  // way loads its own row.
  useEffect(() => {
    if (rows === null || record !== null || edit.status !== "viewing") return;
    const artifacts = groupArtifacts(rows);
    const preferred =
      publishedArtifact(artifacts)?.canonical ??
      artifacts.find((a) => !isArchived(a.canonical) && !isPurged(a.canonical))
        ?.canonical ??
      null;
    if (preferred !== null) fetchRow(preferred);
  }, [rows]);

  /** The panel mirrors the grid's selection — when the loaded record
   *  leaves the current view bucket (the view switched, or the record's
   *  own status moved it out — unpublish/archive/purge), it clears back
   *  to the empty state instead of showing a stale record. */
  useEffect(() => {
    if (record === null || view === "all") return;
    if (viewOf(record) !== view) setRecord(null);
  }, [record, view]);

  /** Post-mutation refresh — reload the artifact rows, re-resolve live nav, and
   *  re-read the loaded record (its items/status may have changed). The
   *  refetch applies only while the selection still points at the same
   *  record — a cross-row action (checkout/publish/restore)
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
          inert={saving}
          aria-busy={saving}
          className="mt-4 space-y-4"
        >
          <MenuVersionsGrid
            rows={rows}
            error={error ?? edit.error ?? openError}
            selectedId={record?.id ?? null}
            can={can}
            view={view}
            onViewChange={changeView}
            onLoad={(row) => loadRow(row)}
            onReview={review}
            onChanged={changed}
            onEdit={startEditing}
          />
          <div
            ref={panel}
            role="region"
            aria-label={t("studio.menuBuilder.contentRegion")}
            tabIndex={-1}
            className="rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <MenuHierarchyPanel
              record={record}
              loading={recordLoading}
              rows={rows}
              can={can}
              registry={registry}
              permissionOptions={permissionOptions}
              editing={editing && editable}
              startingEdit={edit.status === "starting"}
              saving={saving}
              onSavingChange={setSaving}
              onStartEditing={startEditing}
              onStopEditing={edit.stop}
              withLock={withLock}
              onLoaded={loadDetail}
              onChanged={changed}
            />
          </div>
        </TabsContent>
        <TabsContent value="labels" className="mt-4">
          <MenuLabelsTab
            rows={rows}
            can={can}
            editingId={editing ? target.current : null}
            withLock={withLock}
            onChanged={changed}
          />
        </TabsContent>
      </Tabs>
      {edit.dialog}
      <RecordLockDialog
        lock={blockedBy}
        onClose={() => setBlockedBy(undefined)}
        onUnlocked={() => undefined}
      />
    </div>
  );
}
