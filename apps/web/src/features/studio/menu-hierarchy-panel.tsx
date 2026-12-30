import {
  Badge,
  Button,
  Card,
  CardContent,
  ConfirmDialog,
  StatusPill,
  Textarea,
  cn,
} from "@myofficehrm/ui";
import {
  ArrowDown,
  ArrowUp,
  CirclePlus,
  ListTree,
  Plus,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useUnsavedChangesGuard } from "../../hooks/use-unsaved-changes-guard";
import { t } from "../../i18n";
import { valuesEqual } from "../../lib/merge-draft";
import { ApiError } from "../../services/api";
import { studioApi } from "../../services/studio";
import type {
  MenuItemInput,
  MenuVersionSummary,
  StudioMenuDefinition,
  StudioRegistry,
} from "../../types/studio";
import { MenuItemSheet, type MenuItemDraft } from "./menu-item-sheet";
import {
  EMPTY_JSON_BUFFER,
  editJsonBuffer,
  reconcileJsonBuffer,
  seedJsonBuffer,
} from "./menu-json-buffer";
import {
  artifactOf,
  builtinNavIndex,
  canMoveNode,
  detailItemsToInput,
  groupArtifacts,
  insertNode,
  isLive,
  itemsToTree,
  moveNode,
  treeToItems,
  type MenuTreeNode,
  type WithMenuLock,
} from "./menu-write-path";
import {
  MenuConflictDialog,
  MenuStaleActionDialog,
  actOnMenu,
  menuContentRecord,
  useConcurrentController,
  viewWrite,
  type MenuContentRecord,
} from "./menu-concurrency";
import { StudioErrorDetails } from "./studio-error-details";

type SheetState =
  | { kind: "closed" }
  | { kind: "node"; node: MenuTreeNode }
  | { kind: "new"; parentKey: string | null };

type PendingConfirm =
  | { kind: "delete-subtree"; node: MenuTreeNode }
  | { kind: "publish" }
  | { kind: "discard-copy" };

const humanizeRoute = (routeId: string): string =>
  routeId
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

/** Immutable tree surgery — the edit-mode mutations all run through
 *  these so dirty detection (serialized compare) stays truthful. */
function removeNode(
  tree: MenuTreeNode[],
  key: string,
): { tree: MenuTreeNode[]; node: MenuTreeNode | null } {
  let removed: MenuTreeNode | null = null;
  const filter = (level: MenuTreeNode[]): MenuTreeNode[] =>
    level
      .filter((node) => {
        if (node.key === key) {
          removed = node;
          return false;
        }
        return true;
      })
      .map((node) => ({ ...node, children: filter(node.children) }));
  return { tree: filter(tree), node: removed };
}

function updateNode(
  tree: MenuTreeNode[],
  key: string,
  patch: MenuItemDraft,
): MenuTreeNode[] {
  return tree.map((node) => {
    if (node.key === key) {
      return {
        ...node,
        label: patch.label,
        icon: patch.icon,
        routeId: patch.routeId,
        badge: patch.badge,
        requiredPermission: patch.requiredPermission,
        requiredModule: patch.requiredModule,
      };
    }
    return { ...node, children: updateNode(node.children, key, patch) };
  });
}

export function MenuHierarchyPanel({
  record,
  loading,
  rows,
  can,
  registry,
  permissionOptions,
  editing,
  startingEdit,
  saving,
  onSavingChange,
  onStartEditing,
  onStopEditing,
  withLock,
  onLoaded,
  onChanged,
}: {
  record: StudioMenuDefinition | null;
  loading: boolean;
  rows: MenuVersionSummary[] | null;
  can: (permission: string) => boolean;
  registry: StudioRegistry | null;
  permissionOptions: string[];
  /** This user holds the record lock and `record` is the row to write. */
  editing: boolean;
  startingEdit: boolean;
  /** A save, publish or discard is on its way. The page keeps the
   *  selection and the tree as they are until it has settled. */
  saving: boolean;
  onSavingChange: (saving: boolean) => void;
  onStartEditing: (canonicalId: string) => void;
  /** Ends the edit session; the editing copy stays. */
  onStopEditing: () => void;
  /** Runs a publish or discard under the menu's record lock. */
  withLock: WithMenuLock;
  onLoaded: (detail: StudioMenuDefinition) => void;
  onChanged: () => void;
}) {
  const [tree, setTree] = useState<MenuTreeNode[]>([]);
  const [baseline, setBaseline] = useState("[]");
  const [view, setView] = useState<"tree" | "json">("tree");
  const [jsonBuffer, setJsonBuffer] = useState(EMPTY_JSON_BUFFER);
  const [jsonStatus, setJsonStatus] = useState<
    null | "checking" | "valid" | "parse" | unknown
  >(null);
  const [sheet, setSheet] = useState<SheetState>({ kind: "closed" });
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [error, setError] = useState<unknown>(null);

  const status = String(record?.status ?? record?.state ?? "");
  const archived = record?.deletedAt != null;
  const purged = record?.purgedAt != null;
  const live = record !== null && !archived && !purged;

  /* Every row opens read-only. Edit takes the record lock and loads the
   * row to write: the editing copy, or a never-published draft itself. */
  const isWorkspace = record?.isWorkspace === true;
  const artifact = useMemo(
    () =>
      record === null
        ? undefined
        : artifactOf(groupArtifacts(rows ?? []), record.id),
    [rows, record],
  );
  const editMode = editing && live;
  const inspectOnly = record !== null && !editMode;

  const items: MenuItemInput[] = useMemo(() => treeToItems(tree), [tree]);
  const dirty = editMode && JSON.stringify(items) !== baseline;
  /** JSON typed but not yet applied to the tree — Save would drop it. */
  const jsonPending =
    editMode && view === "json" && jsonBuffer.text !== jsonBuffer.seed;
  useUnsavedChangesGuard(dirty || jsonPending);

  /** Latest committed state for guards that resolve asynchronously. */
  const liveState = useRef({
    recordId: null as string | null,
    itemsJson: "[]",
    dirty: false,
    unsaved: false,
    jsonText: "",
  });
  useEffect(() => {
    liveState.current = {
      recordId: record?.id ?? null,
      itemsJson: JSON.stringify(items),
      dirty,
      unsaved: dirty || jsonPending,
      jsonText: jsonBuffer.text,
    };
  });

  /* `02` §10.1 — the panel's content save is a DIRECT write of the
   * loaded row (the workspace, or a never-published draft canonical).
   * The controller's baseline is the row the working tree was seeded
   * from: its rowversion rides every save as `expectedRowversion`, so a
   * stale save (another tab of the same user, or anyone after a
   * force-unlock) is rejected with 409 and opens the shared modal
   * instead of silently overwriting. */
  const seededRecord = useRef<MenuContentRecord | null>(null);
  const content = useConcurrentController<MenuContentRecord>({
    load: async () => seededRecord.current!,
    save: (draft, expectedRowversion) =>
      viewWrite(
        studioApi.patchMenu(draft.id, {
          items: draft.items,
          expectedRowversion,
        }),
        menuContentRecord,
      ),
  });
  const seedController = (next: MenuContentRecord) => {
    seededRecord.current = next;
    void content.controller.load();
  };

  /** Reseed the working tree when a different record loads, or when the
   *  same record refetches and nothing local is unsaved. A dirty tree —
   *  and JSON not applied yet, which was typed against that seed — keeps
   *  its seed token (a save then meets the 409 + merge) — unless
   *  the refetch moved only the token, never the content (e.g. a rename
   *  of the draft canonical), which rebases the token silently: the
   *  three-way merge of an unmoved field is the draft. */
  const seededRecordId = useRef<string | null>(null);
  useEffect(() => {
    const sameRecord = record !== null && record.id === seededRecordId.current;
    if (sameRecord && liveState.current.unsaved) {
      const fresh = menuContentRecord(record);
      if (valuesEqual(fresh.items, seededRecord.current?.items))
        seedController(fresh);
      return;
    }
    seededRecordId.current = record === null ? null : record.id;
    if (record !== null) seedController(menuContentRecord(record));
    const next = itemsToTree(
      record === null ? [] : detailItemsToInput(record.items),
    );
    setTree(next);
    setBaseline(JSON.stringify(treeToItems(next)));
    setSheet({ kind: "closed" });
    setPending(null);
  }, [record]);

  /** Lands a resolved conflict's items in the working tree; `saved` is
   *  the server-side state the dirty check compares against. */
  const installItems = (working: MenuItemInput[], saved: MenuItemInput[]) => {
    setTree(itemsToTree(working));
    setBaseline(JSON.stringify(treeToItems(itemsToTree(saved))));
  };

  /** Saves the working tree through the controller. Resolves with the
   *  version it wrote, or `undefined` when a 409 handed over to the
   *  conflict modal. */
  const saveItems = async (): Promise<number | undefined> => {
    content.controller.setDraft((draft) => ({ ...draft, items }));
    const outcome = await content.controller.save();
    if (outcome.status === "error") throw outcome.error;
    if (outcome.status !== "saved") return undefined;
    /* The written tree is the new saved baseline — set it before the
     * refetch lands so a normalized round-trip can't read as unsaved. */
    setBaseline(JSON.stringify(items));
    return outcome.record.rowversion;
  };

  /** Reconcile the JSON buffer against the displayed record. The buffer
   *  is a single atomic state — owner/seed/text transition together, so
   *  ownership can never lag behind the text the way split refs could
   *  (identical menus byte-sharing a buffer). The rules live in the pure
   *  reconcileJsonBuffer transition: foreign records always reseed (even
   *  byte-identical text), edited same-record buffers are preserved —
   *  blank included — and clean buffers (text === seed, including a
   *  reverted edit) follow the record's latest items. */
  useEffect(() => {
    if (view !== "json") return;
    const next = reconcileJsonBuffer(
      jsonBuffer,
      record?.id ?? null,
      JSON.stringify(items, null, 2),
    );
    if (next !== jsonBuffer) setJsonBuffer(next);
  }, [items, view, record, jsonBuffer]);

  const persistItems = async (patch: () => Promise<boolean>) => {
    onSavingChange(true);
    try {
      if (!(await patch())) return;
      setError(null);
      onStopEditing();
      onChanged();
    } catch (err) {
      setError(err);
    } finally {
      onSavingChange(false);
    }
  };

  /** Publishes or discards the version on screen. When it had changed
   *  first, the tree shows the latest one and nothing happened. */
  const act = async (
    perform: () => Promise<StudioMenuDefinition>,
  ): Promise<boolean> => {
    const detail = await actOnMenu(
      content.controller,
      menuContentRecord,
      perform,
    );
    if (detail === undefined) {
      const { baseline: current } = content.controller.getState();
      if (current !== undefined) installItems(current.items, current.items);
      /* JSON typed against the old version must not outlive it either. */
      setJsonBuffer(EMPTY_JSON_BUFFER);
      return false;
    }
    onLoaded(detail);
    return true;
  };

  /** Discards an archived menu's copy. Nobody can lock, or be editing, an
   *  archived menu, so there is no lock to take; the server refuses if the
   *  menu has been restored since. Then the live menu is shown, and
   *  discarding it is a new decision that takes the lock. */
  const discardArchived = async (
    id: string,
    version: number,
  ): Promise<boolean> => {
    try {
      return await act(() => studioApi.cancelMenuEdit(id, version, "archived"));
    } catch (err) {
      if (!(err instanceof ApiError && err.code === "STUDIO_DEF_STATE_INVALID"))
        throw err;
      onLoaded(await studioApi.getMenu(id));
      onChanged();
      throw new Error(t("studio.menuBuilder.restoredMeanwhile"));
    }
  };

  const runPending = async () => {
    if (pending === null || record === null) return;
    const kind = pending.kind;
    setPending(null);
    if (kind === "delete-subtree") {
      const { node } = pending as Extract<
        PendingConfirm,
        { kind: "delete-subtree" }
      >;
      setTree((current) => removeNode(current, node.key).tree);
      setSheet({ kind: "closed" });
      return;
    }
    /* Everything below is what the user confirmed: this menu, this tree
     * (`items`, through `saveItems`), and this version. Taking the lock
     * takes time, and nothing that happens meanwhile may redirect the
     * write or swap in content they have not seen. */
    const confirmed =
      content.controller.getState().baseline?.rowversion ?? record.rowversion;
    /* publish — PATCH the pending tree first when dirty, then publish
     * exactly the version that wrote. A stale CONTENT save (§10.1) stops
     * before publish: the conflict modal resolves it and the user
     * publishes again. */
    const run = async (): Promise<boolean> => {
      if (liveState.current.recordId !== record.id) return false;
      if (kind === "discard-copy")
        return act(() => studioApi.cancelMenuEdit(record.id, confirmed));
      const version = dirty ? await saveItems() : confirmed;
      if (version === undefined) return false;
      return act(() => studioApi.publishMenu(record.id, version));
    };
    void persistItems(async () => {
      if (!live) return discardArchived(record.id, confirmed);
      let done = false;
      await withLock(record.canonicalId, async () => {
        done = await run();
      });
      return done;
    });
  };

  const saveContent = () =>
    void persistItems(async () => (await saveItems()) !== undefined);

  /* Conflict-modal resolutions — the controller transitions first, then
   * the working tree follows the controller's resolved state. */
  const conflictTakeTheirs = () => {
    content.controller.takeTheirs();
    const { baseline: current } = content.controller.getState();
    if (current !== undefined) installItems(current.items, current.items);
    onChanged();
  };
  const conflictKeepMine = async () => {
    onSavingChange(true);
    try {
      const outcome = await content.controller.keepMine();
      if (outcome.status === "saved") {
        installItems(outcome.record.items, outcome.record.items);
        setError(null);
        onStopEditing();
        onChanged();
      } else if (outcome.status === "error") {
        setError(outcome.error);
      }
    } finally {
      onSavingChange(false);
    }
  };
  const conflictDismiss = () => {
    content.controller.dismissConflict();
    const { baseline: current, draft } = content.controller.getState();
    if (current !== undefined && draft !== undefined)
      installItems(draft.items, current.items);
  };

  /* However the edit session ended — save, Cancel, leaving the page — the
   * read-only panel shows the controller's CURRENT baseline. After a
   * dismissed conflict that is the server's record, not the detail the
   * panel originally loaded: restoring the prop instead would resurrect
   * overwritten content as a dirty draft whose save (the controller holds
   * the newer token) silently replaces the other user's work. The JSON
   * buffer goes too, or the next session would start from this one's. */
  const wasEditing = useRef(editMode);
  useEffect(() => {
    const ended = wasEditing.current && !editMode;
    wasEditing.current = editMode;
    if (!ended) return;
    setJsonBuffer(EMPTY_JSON_BUFFER);
    setJsonStatus(null);
    setSheet({ kind: "closed" });
    if (record === null || record.id !== seededRecordId.current) return;
    content.controller.revertDraft();
    const { baseline: base } = content.controller.getState();
    if (base !== undefined) installItems(base.items, base.items);
  }, [editMode]);

  const publish = () => {
    /* Cross-artifact singleton: publishing suspends the incumbent live
     * artifact — confirm whenever one exists, and for the workspace
     * overwrite itself (the live content is replaced in place). */
    setPending({ kind: "publish" });
  };

  const toggleView = () => {
    if (view === "tree") {
      setJsonBuffer(
        seedJsonBuffer(record?.id ?? null, JSON.stringify(items, null, 2)),
      );
      setJsonStatus(null);
      setView("json");
    } else setView("tree");
  };

  const parseJsonItems = (): MenuItemInput[] | null => {
    try {
      const parsed: unknown = JSON.parse(jsonBuffer.text);
      return Array.isArray(parsed) ? (parsed as MenuItemInput[]) : null;
    } catch {
      return null;
    }
  };

  const jsonSeq = useRef(0);
  const jsonRequestLive = (
    seq: number,
    recordId: string | null,
    text: string,
  ) =>
    seq === jsonSeq.current &&
    liveState.current.recordId === recordId &&
    liveState.current.jsonText === text;

  const runJsonValidate = () => {
    const parsed = parseJsonItems();
    if (parsed === null) {
      setJsonStatus("parse");
      return;
    }
    const seq = ++jsonSeq.current;
    const recordId = record?.id ?? null;
    const text = jsonBuffer.text;
    setJsonStatus("checking");
    void studioApi.validateMenu({ items: parsed }).then(
      () => {
        if (jsonRequestLive(seq, recordId, text)) setJsonStatus("valid");
      },
      (err: unknown) => {
        if (jsonRequestLive(seq, recordId, text)) setJsonStatus(err);
      },
    );
  };

  const applyJsonToTree = () => {
    const parsed = parseJsonItems();
    if (parsed === null) {
      setJsonStatus("parse");
      return;
    }
    /* Apply goes through the canonical validator first — cyclic parents,
     * dangling parentKeys, and duplicate keys would otherwise drop rows
     * inside itemsToTree (only reachable nodes serialize back out), so a
     * silent loss would land as deletions on save. There is no merge
     * step: the validated buffer installs wholesale, and the save's
     * rowversion check catches a copy that moved underneath it. */
    const seq = ++jsonSeq.current;
    const recordId = record?.id ?? null;
    const text = jsonBuffer.text;
    setJsonStatus("checking");
    void studioApi.validateMenu({ items: parsed }).then(
      () => {
        if (!jsonRequestLive(seq, recordId, text)) return;
        setTree(itemsToTree(parsed));
        setJsonStatus(null);
        setView("tree");
      },
      (err: unknown) => {
        if (jsonRequestLive(seq, recordId, text)) setJsonStatus(err);
      },
    );
  };

  const findParentKey = (level: MenuTreeNode[], key: string): string | null => {
    for (const node of level) {
      if (node.children.some((child) => child.key === key)) return node.key;
      const deeper = findParentKey(node.children, key);
      if (deeper !== null) return deeper;
    }
    return null;
  };

  /** `parentKey` must reference a row in `items[]` — so a child under a
   *  builtin root that has no override row yet first materializes a
   *  default override row for that root (builtin label/icon/position,
   *  nothing tenant-customized). */
  const ensureBuiltinRoot = (
    current: MenuTreeNode[],
    parentKey: string | null,
  ): MenuTreeNode[] => {
    if (parentKey === null) return current;
    const exists =
      current.some((n) => n.key === parentKey) ||
      current.some((n) => n.children.some((c) => c.key === parentKey));
    if (exists) return current;
    const entry = builtinNavIndex().get(parentKey);
    if (entry === undefined || entry.depth !== 1) return current;
    return insertNode(
      current,
      {
        key: entry.key,
        label: entry.defaultLabel,
        icon: entry.icon,
        position: entry.position,
        children: [],
      },
      null,
    );
  };

  const applySheet = (patch: MenuItemDraft, parentKey: string | null) => {
    if (sheet.kind === "new") {
      const node: MenuTreeNode = {
        key: patch.key,
        label: patch.label,
        icon: patch.icon,
        routeId: patch.routeId,
        badge: patch.badge,
        requiredPermission: patch.requiredPermission,
        requiredModule: patch.requiredModule,
        position: 0,
        children: [],
      };
      setTree((current) =>
        insertNode(ensureBuiltinRoot(current, parentKey), node, parentKey),
      );
      return;
    }
    if (sheet.kind !== "node") return;
    const source = sheet.node;
    const merged: MenuTreeNode = {
      ...source,
      label: patch.label,
      icon: patch.icon,
      routeId: patch.routeId,
      badge: patch.badge,
      requiredPermission: patch.requiredPermission,
      requiredModule: patch.requiredModule,
    };
    setTree((current) => {
      if (parentKey !== (findParentKey(current, source.key) ?? null)) {
        const { tree: without } = removeNode(current, source.key);
        return insertNode(
          ensureBuiltinRoot(without, parentKey),
          merged,
          parentKey,
        );
      }
      return updateNode(current, source.key, patch);
    });
    setSheet({ kind: "node", node: merged });
  };

  /** Resolved display facts for a node — builtin rows read their
   *  code-owned route/gates via the builtin index + registry. */
  const routeInfo = (node: MenuTreeNode) => {
    const builtin = builtinNavIndex().get(node.key);
    if (builtin !== undefined) {
      const route = registry?.navRoutes.find(
        (entry) => entry.path === builtin.to,
      );
      return {
        routeId: route?.routeId ?? null,
        permission: builtin.permission ?? route?.permission ?? null,
        module: builtin.module ?? route?.module ?? null,
      };
    }
    const route = registry?.navRoutes.find(
      (entry) => entry.routeId === node.routeId,
    );
    return {
      routeId: node.routeId ?? null,
      permission: node.requiredPermission ?? route?.permission ?? null,
      module: node.requiredModule ?? route?.module ?? null,
    };
  };

  const nodeRow = (
    node: MenuTreeNode,
    depth: 0 | 1,
    siblings: MenuTreeNode[],
  ) => {
    const builtin = builtinNavIndex().has(node.key);
    const info = routeInfo(node);
    const index = siblings.indexOf(node);
    const disabled = !editMode;
    return (
      <div key={node.key}>
        <div
          className={cn(
            "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm",
            depth === 1 && "ml-6",
            !editMode && "cursor-pointer hover:bg-muted/50",
            editMode && "hover:bg-muted/30",
          )}
          role="button"
          tabIndex={0}
          onClick={() => setSheet({ kind: "node", node })}
          onKeyDown={(event) => {
            if (event.key === "Enter") setSheet({ kind: "node", node });
          }}
        >
          {editMode && !builtin ? (
            // Clicks on a DISABLED button skip its onClick entirely —
            // no stopPropagation runs, and the event still bubbles to
            // the row's handler (opening the sheet). The wrapper stops
            // any click in the control strip before it can bubble.
            <span
              className="flex shrink-0 gap-0.5"
              onClick={(event) => event.stopPropagation()}
            >
              <Button
                size="icon"
                variant="ghost"
                className="size-6"
                disabled={!canMoveNode(siblings, index, -1)}
                aria-label={t("studio.menuBuilder.moveUp")}
                onClick={(event) => {
                  event.stopPropagation();
                  setTree((current) => moveNode(current, node.key, -1));
                }}
              >
                <ArrowUp size={13} aria-hidden="true" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="size-6"
                disabled={!canMoveNode(siblings, index, 1)}
                aria-label={t("studio.menuBuilder.moveDown")}
                onClick={(event) => {
                  event.stopPropagation();
                  setTree((current) => moveNode(current, node.key, 1));
                }}
              >
                <ArrowDown size={13} aria-hidden="true" />
              </Button>
            </span>
          ) : null}
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-foreground">
              {node.label}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {info.routeId !== null ? humanizeRoute(info.routeId) : node.key}
            </span>
          </span>
          {info.module !== null ? (
            <Badge variant="secondary">{info.module}</Badge>
          ) : null}
          {info.permission !== null ? (
            <Badge variant="secondary">{info.permission}</Badge>
          ) : null}
          {builtin ? (
            <Badge variant="outline">
              {t("studio.menuBuilder.builtinOverride")}
            </Badge>
          ) : null}
          {editMode &&
          depth === 0 &&
          builtinNavIndex().get(node.key)?.depth !== 2 ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={(event) => {
                event.stopPropagation();
                setSheet({ kind: "new", parentKey: node.key });
              }}
            >
              <CirclePlus
                size={15}
                className="mr-0.5 text-accent"
                aria-hidden="true"
              />
              {t("studio.menuBuilder.child")}
            </Button>
          ) : null}
          {editMode ? (
            <Button
              size="icon"
              variant="ghost"
              className="size-7 text-destructive"
              aria-label={t("studio.menuBuilder.deleteItem")}
              onClick={(event) => {
                event.stopPropagation();
                setPending({ kind: "delete-subtree", node });
              }}
            >
              <Trash2 size={14} aria-hidden="true" />
            </Button>
          ) : null}
        </div>
        {node.children.map((child) => nodeRow(child, 1, node.children))}
      </div>
    );
  };

  const pendingCopy = (): {
    title: string;
    description: string;
    confirmLabel: string;
    destructive: boolean;
  } | null => {
    if (pending === null) return null;
    switch (pending.kind) {
      case "delete-subtree": {
        const { node } = pending;
        const count = node.children.length;
        return {
          title: t("studio.menuBuilder.deleteSubtreeTitle"),
          description: builtinNavIndex().has(node.key)
            ? t("studio.menuBuilder.deleteBuiltinBody", {
                label: node.label,
                count,
              })
            : t("studio.menuBuilder.deleteSubtreeBody", {
                label: node.label,
                count,
              }),
          confirmLabel: t("studio.menuBuilder.deleteItem"),
          destructive: true,
        };
      }
      case "publish": {
        const artifacts = groupArtifacts(rows ?? []);
        const incumbent = artifacts.find(
          (a) =>
            isLive(a.canonical) &&
            a.canonical.status === "published" &&
            a.canonical.id !== record?.canonicalId,
        );
        const base = isWorkspace
          ? t("studio.menuBuilder.publishOverwriteBody", {
              name: record?.name ?? "",
            })
          : status === "suspended"
            ? t("studio.menuBuilder.republishBody", {
                name: record?.name ?? "",
              })
            : t("studio.menuBuilder.publishFresh");
        return {
          title: t("studio.menuBuilder.publishTitle"),
          description:
            incumbent === undefined
              ? base
              : `${base} ${t("studio.menuBuilder.publishSuspends", {
                  name: incumbent.canonical.name,
                })}`,
          confirmLabel: t("studio.menuBuilder.publish"),
          destructive: false,
        };
      }
      case "discard-copy":
        return {
          title: t("studio.menuBuilder.discardCopyTitle"),
          description:
            dirty || jsonPending
              ? t("studio.menuBuilder.discardCopyDirtyBody")
              : t("studio.menuBuilder.discardCopyBody"),
          confirmLabel: t("studio.menuBuilder.discardCopy"),
          destructive: true,
        };
    }
  };
  const copy = pendingCopy();

  const statusLabel = purged
    ? "Purged"
    : archived
      ? "Archived"
      : isWorkspace
        ? "Editing copy"
        : status === "published"
          ? "Published"
          : status === "suspended"
            ? "Suspended"
            : "Draft";

  return (
    <Card>
      <CardContent className="pt-5">
        {loading ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {t("studio.menuBuilder.loading")}
          </p>
        ) : record === null ? (
          <div className="py-10 text-center text-sm text-muted-foreground">
            <ListTree
              size={20}
              className="mx-auto mb-2 text-muted-foreground"
              aria-hidden="true"
            />
            {t("studio.menuBuilder.noSelection")}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-foreground">
                  {record.name}
                </h2>
                <span className="text-xs text-muted-foreground">
                  v{record.version}
                </span>
                <StatusPill status={statusLabel} />
                {!editMode ? (
                  <StatusPill status={t("studio.menuBuilder.readOnly")} />
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={toggleView}>
                  {view === "tree"
                    ? t("studio.menuBuilder.viewJson")
                    : t("studio.menuBuilder.visualHierarchy")}
                </Button>
                {live && !editMode && can("studio:write") ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={saving || startingEdit}
                    onClick={() => onStartEditing(record.canonicalId)}
                  >
                    {t("studio.menuBuilder.edit")}
                  </Button>
                ) : null}
                {isWorkspace && can("studio:write") ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={saving || startingEdit}
                    onClick={() => setPending({ kind: "discard-copy" })}
                  >
                    {t("studio.menuBuilder.discardCopy")}
                  </Button>
                ) : null}
                {live &&
                (isWorkspace ||
                  status === "draft" ||
                  (status === "suspended" &&
                    artifact?.workspace === undefined)) &&
                can("studio:publish") ? (
                  <Button
                    size="sm"
                    disabled={saving || startingEdit || jsonPending}
                    onClick={publish}
                  >
                    {status === "suspended" && !isWorkspace
                      ? t("studio.menuBuilder.republish")
                      : t("studio.menuBuilder.publish")}
                  </Button>
                ) : null}
              </div>
            </div>

            {!isWorkspace && artifact?.workspace !== undefined ? (
              <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
                {t("studio.menuBuilder.copyOpenBanner")}
              </div>
            ) : null}

            <StudioErrorDetails error={error} />

            {view === "json" ? (
              <div className="space-y-2">
                <Textarea
                  value={
                    editMode ? jsonBuffer.text : JSON.stringify(items, null, 2)
                  }
                  readOnly={!editMode}
                  onChange={(event) => {
                    setJsonBuffer((current) =>
                      editJsonBuffer(current, event.target.value),
                    );
                    setJsonStatus(null);
                  }}
                  className="min-h-72 font-mono text-xs"
                />
                {editMode ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={jsonStatus === "checking"}
                      onClick={runJsonValidate}
                    >
                      {t("studio.menuBuilder.validate")}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={applyJsonToTree}
                    >
                      {t("studio.menuBuilder.applyJson")}
                    </Button>
                    {jsonStatus === "valid" ? (
                      <StatusPill status={t("studio.menuBuilder.jsonValid")} />
                    ) : null}
                    {jsonStatus === "parse" ? (
                      <span className="text-xs text-destructive">
                        {t("studio.menuBuilder.jsonParseError")}
                      </span>
                    ) : null}
                    {typeof jsonStatus === "object" && jsonStatus !== null ? (
                      <StudioErrorDetails error={jsonStatus} />
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : tree.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {t("studio.menuBuilder.emptyTree")}
              </p>
            ) : (
              <div
                className={cn(
                  "space-y-0.5 rounded-lg border border-border p-2",
                  inspectOnly && "opacity-70",
                )}
              >
                {tree.map((node) => nodeRow(node, 0, tree))}
              </div>
            )}

            {editMode ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setSheet({ kind: "new", parentKey: null })}
                >
                  <Plus size={14} className="mr-1" aria-hidden="true" />
                  {t("studio.menuBuilder.addTopLevel")}
                </Button>
                <div className="flex items-center gap-2">
                  {dirty || jsonPending ? (
                    <span className="text-xs text-muted-foreground">
                      {t("studio.menuBuilder.unsaved")}
                    </span>
                  ) : null}
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={saving}
                    onClick={onStopEditing}
                  >
                    {t("studio.menuBuilder.cancel")}
                  </Button>
                  {dirty ? (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={saving || jsonPending}
                        onClick={saveContent}
                      >
                        {isWorkspace
                          ? t("studio.menuBuilder.saveEditingCopy")
                          : t("studio.menuBuilder.saveDraft")}
                      </Button>
                      {can("studio:publish") ? (
                        <Button
                          size="sm"
                          disabled={saving || jsonPending}
                          onClick={publish}
                        >
                          {t("studio.menuBuilder.saveAndPublish")}
                        </Button>
                      ) : null}
                    </>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        )}
      </CardContent>

      <MenuItemSheet
        open={sheet.kind !== "closed"}
        editable={editMode}
        record={record}
        node={sheet.kind === "node" ? sheet.node : null}
        defaultParentKey={sheet.kind === "new" ? sheet.parentKey : null}
        tree={tree}
        registry={registry}
        permissionOptions={permissionOptions}
        onApply={applySheet}
        onRemove={() => {
          if (sheet.kind === "node")
            setPending({ kind: "delete-subtree", node: sheet.node });
        }}
        onClose={() => setSheet({ kind: "closed" })}
      />
      {copy !== null ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setPending(null)}
          title={copy.title}
          description={copy.description}
          confirmLabel={copy.confirmLabel}
          destructive={copy.destructive}
          onConfirm={() => void runPending()}
        />
      ) : null}
      <MenuConflictDialog
        controller={content.controller}
        state={content.state}
        onTakeTheirs={conflictTakeTheirs}
        onKeepMine={() => void conflictKeepMine()}
        onDismiss={conflictDismiss}
      />
      <MenuStaleActionDialog
        controller={content.controller}
        state={content.state}
      />
    </Card>
  );
}
