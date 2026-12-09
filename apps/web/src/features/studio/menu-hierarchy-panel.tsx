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
  Lock,
  Plus,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useUnsavedChangesGuard } from "../../hooks/use-unsaved-changes-guard";
import { useShell } from "../../hooks/use-shell";
import { t } from "../../i18n";
import { studioApi } from "../../services/studio";
import type {
  MenuItemInput,
  MenuVersionSummary,
  StudioMenuDefinition,
  StudioRegistry,
} from "../../types/studio";
import { MenuItemSheet, type MenuItemDraft } from "./menu-item-sheet";
import { jsonBufferReseed } from "./menu-json-buffer";
import {
  artifactOf,
  builtinNavIndex,
  detailItemsToInput,
  groupArtifacts,
  isLive,
  itemsToTree,
  treeToItems,
  type MenuTreeNode,
} from "./menu-write-path";
import { StudioErrorDetails } from "./studio-error-details";

type SheetState =
  | { kind: "closed" }
  | { kind: "node"; node: MenuTreeNode }
  | { kind: "new"; parentKey: string | null };

type PendingConfirm =
  | { kind: "delete-subtree"; node: MenuTreeNode }
  | { kind: "publish" }
  | { kind: "cancel-edit" };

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

function insertNode(
  tree: MenuTreeNode[],
  node: MenuTreeNode,
  parentKey: string | null,
): MenuTreeNode[] {
  if (parentKey === null) return [...tree, node];
  return tree.map((root) =>
    root.key === parentKey
      ? { ...root, children: [...root.children, node] }
      : { ...root, children: insertNode(root.children, node, parentKey) },
  );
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

function moveNode(
  tree: MenuTreeNode[],
  key: string,
  direction: -1 | 1,
): MenuTreeNode[] {
  const index = tree.findIndex((node) => node.key === key);
  if (index !== -1) {
    const next = [...tree];
    const swap = index + direction;
    if (swap < 0 || swap >= next.length) return next;
    const [node] = next.splice(index, 1);
    next.splice(swap, 0, node!);
    return next;
  }
  return tree.map((node) => ({
    ...node,
    children: moveNode(node.children, key, direction),
  }));
}

export function MenuHierarchyPanel({
  record,
  loading,
  rows,
  can,
  registry,
  permissionOptions,
  onLoaded,
  onChanged,
}: {
  record: StudioMenuDefinition | null;
  loading: boolean;
  rows: MenuVersionSummary[] | null;
  can: (permission: string) => boolean;
  registry: StudioRegistry | null;
  permissionOptions: string[];
  onLoaded: (detail: StudioMenuDefinition) => void;
  onChanged: () => void;
}) {
  const session = useShell();
  const myUserId = session.me?.user.id ?? null;
  const [tree, setTree] = useState<MenuTreeNode[]>([]);
  const [baseline, setBaseline] = useState("[]");
  const [view, setView] = useState<"tree" | "json">("tree");
  const [jsonText, setJsonText] = useState("");
  const [jsonStatus, setJsonStatus] = useState<
    null | "checking" | "valid" | "parse" | unknown
  >(null);
  const [sheet, setSheet] = useState<SheetState>({ kind: "closed" });
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const status = String(record?.status ?? record?.state ?? "");
  const archived = record?.deletedAt != null;
  const purged = record?.purgedAt != null;
  const live = record !== null && !archived && !purged;

  /* ── canonical+workspace editing states ──────────────────────────
   * workspace row    → the editing copy: owner writes, publish/cancel
   * canonical draft  → never-published: edited in place
   * canonical pub/susp → frozen content: inspect + start editing
   * archived/purged  → inspect only */
  const isWorkspace = record?.isWorkspace === true;
  const isLockOwner =
    record !== null && record.lockedBy != null && record.lockedBy === myUserId;
  const artifact = useMemo(
    () =>
      record === null
        ? undefined
        : artifactOf(groupArtifacts(rows ?? []), record.id),
    [rows, record],
  );
  const editMode = Boolean(
    live &&
    can("studio:write") &&
    ((isWorkspace && isLockOwner) ||
      (!isWorkspace &&
        status === "draft" &&
        artifact?.workspace === undefined)),
  );
  const inspectOnly = record !== null && !editMode;

  const items: MenuItemInput[] = useMemo(() => treeToItems(tree), [tree]);
  const dirty = editMode && JSON.stringify(items) !== baseline;
  const guard = useUnsavedChangesGuard(dirty);

  /** Latest committed state for guards that resolve asynchronously. */
  const liveState = useRef({
    recordId: null as string | null,
    itemsJson: "[]",
    dirty: false,
    jsonText: "",
  });
  useEffect(() => {
    liveState.current = {
      recordId: record?.id ?? null,
      itemsJson: JSON.stringify(items),
      dirty,
      jsonText,
    };
  });

  /** Reseed the working tree when a different record loads, or when the
   *  same record refetches and nothing local is unsaved. Fail-loud
   *  means NO rebase: while an editing session is open the lock
   *  guarantees nobody else can write, so a same-record divergence is
   *  the owner's own write from another tab — saving overwrites whole
   *  content either way, and the local tree wins the screen. */
  const seededRecordId = useRef<string | null>(null);
  useEffect(() => {
    const sameRecord = record !== null && record.id === seededRecordId.current;
    if (sameRecord && liveState.current.dirty) return;
    seededRecordId.current = record === null ? null : record.id;
    const next = itemsToTree(
      record === null ? [] : detailItemsToInput(record.items),
    );
    setTree(next);
    setBaseline(JSON.stringify(treeToItems(next)));
    setSheet({ kind: "closed" });
    setPending(null);
  }, [record]);

  /** The JSON buffer's ownership bookkeeping — the textarea content is
   *  only ever valid for the record it was seeded from. */
  const jsonRecordId = useRef<string | null>(null);
  const jsonSeed = useRef("");

  /** Reseed the JSON buffer when the displayed record's identity changes
   *  — a buffer belonging to another record would overwrite this record's
   *  items wholesale on apply+save — and when the buffer is unmodified,
   *  so refetches can't silently stale it. An EDITED buffer survives
   *  same-record updates only — and clearing the field IS an edit, so the
   *  effect deliberately does NOT depend on jsonText: reseeds are driven
   *  by source changes (record/items/view) and never by the user's own
   *  typing, or Select All–Delete would resurrect the items being
   *  replaced. The current text is read through the liveState mirror,
   *  which the earlier-declared sync effect refreshes first. */
  useEffect(() => {
    if (view !== "json") return;
    const recordId = record?.id ?? null;
    const decision = jsonBufferReseed({
      bufferRecordId: jsonRecordId.current,
      recordId,
      bufferText: liveState.current.jsonText,
      seedText: jsonSeed.current,
      itemsText: JSON.stringify(items, null, 2),
    });
    if (decision === null || decision.text === liveState.current.jsonText)
      return;
    jsonRecordId.current = recordId;
    jsonSeed.current = decision.text;
    setJsonText(decision.text);
  }, [items, view, record]);

  const persistItems = async (patch: () => Promise<unknown>) => {
    setSaving(true);
    try {
      await patch();
      /* The written tree is the new saved baseline — set it before the
       * refetch lands so a normalized round-trip can't read as unsaved. */
      setBaseline(JSON.stringify(items));
      setError(null);
      onChanged();
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
    }
  };

  const startEditing = async () => {
    if (record === null) return;
    setSaving(true);
    try {
      const workspace = await studioApi.editMenu(record.id);
      setError(null);
      onChanged();
      onLoaded(workspace);
    } catch (err) {
      setError(err);
    } finally {
      setSaving(false);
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
    if (kind === "cancel-edit") {
      setSaving(true);
      try {
        const canonical = await studioApi.cancelMenuEdit(record.id);
        setError(null);
        onChanged();
        onLoaded(canonical);
      } catch (err) {
        setError(err);
      } finally {
        setSaving(false);
      }
      return;
    }
    /* publish — PATCH the pending tree first when dirty, then publish.
     * A stale rejection (the canonical moved — e.g. the owner's own
     * rename) surfaces as 409 STUDIO_EDIT_STALE with cancel/re-checkout
     * guidance; the workspace content is already saved, nothing lost. */
    void persistItems(async () => {
      if (liveState.current.dirty) {
        await studioApi.patchMenu(record.id, { items });
      }
      const detail = await studioApi.publishMenu(record.id);
      onLoaded(detail);
    });
  };

  const saveContent = () =>
    void persistItems(async () => {
      await studioApi.patchMenu(record!.id, { items });
    });

  const publish = () => {
    /* Cross-artifact singleton: publishing suspends the incumbent live
     * artifact — confirm whenever one exists, and for the workspace
     * overwrite itself (the live content is replaced in place). */
    setPending({ kind: "publish" });
  };

  const toggleView = () => {
    if (view === "tree") {
      const text = JSON.stringify(items, null, 2);
      jsonRecordId.current = record?.id ?? null;
      jsonSeed.current = text;
      setJsonText(text);
      setJsonStatus(null);
      setView("json");
    } else setView("tree");
  };

  const parseJsonItems = (): MenuItemInput[] | null => {
    try {
      const parsed: unknown = JSON.parse(jsonText);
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
    const text = jsonText;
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
     * step: the lock guarantees the editing copy cannot move underneath
     * the session, so the validated buffer installs wholesale. */
    const seq = ++jsonSeq.current;
    const recordId = record?.id ?? null;
    const text = jsonText;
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
                disabled={index === 0}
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
                disabled={index === siblings.length - 1}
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
      case "cancel-edit":
        return {
          title: t("studio.menuBuilder.cancelEditTitle"),
          description: dirty
            ? t("studio.menuBuilder.cancelEditDirtyBody")
            : t("studio.menuBuilder.cancelEditBody"),
          confirmLabel: t("studio.menuBuilder.cancelEdit"),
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

  /* Inspect-state lock messaging: a workspace exists on this artifact
   * and the viewer is not the owner (canonical inspect), or the viewer
   * is the owner looking at the canonical while their copy is open. */
  const lockedBanner = useMemo(() => {
    if (record === null || artifact?.workspace === undefined) return null;
    if (isWorkspace) {
      if (!isLockOwner) return t("studio.menuBuilder.lockedByOtherBanner");
      return null;
    }
    if (isLockOwner) return t("studio.menuBuilder.openSessionBanner");
    return t("studio.menuBuilder.lockedByOtherBanner");
  }, [record, artifact, isWorkspace, isLockOwner]);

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
                {live &&
                !isWorkspace &&
                (status === "published" || status === "suspended") &&
                artifact?.workspace === undefined &&
                can("studio:write") ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={saving}
                    onClick={() => void startEditing()}
                  >
                    {t("studio.menuBuilder.startEditing")}
                  </Button>
                ) : null}
                {live &&
                !isWorkspace &&
                artifact?.workspace !== undefined &&
                isLockOwner &&
                can("studio:write") ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={saving}
                    onClick={() => {
                      const workspace = artifact.workspace;
                      if (workspace !== undefined) {
                        setSaving(true);
                        studioApi.getMenu(workspace.id).then(
                          (detail) => {
                            setSaving(false);
                            onLoaded(detail);
                          },
                          () => setSaving(false),
                        );
                      }
                    }}
                  >
                    {t("studio.menuBuilder.openEditingCopy")}
                  </Button>
                ) : null}
                {live && isWorkspace && isLockOwner ? (
                  <>
                    {can("studio:publish") ? (
                      <Button size="sm" disabled={saving} onClick={publish}>
                        {t("studio.menuBuilder.publish")}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={saving}
                      onClick={() => setPending({ kind: "cancel-edit" })}
                    >
                      {t("studio.menuBuilder.cancelEdit")}
                    </Button>
                  </>
                ) : null}
                {live &&
                !isWorkspace &&
                status === "draft" &&
                can("studio:publish") ? (
                  <Button size="sm" disabled={saving} onClick={publish}>
                    {t("studio.menuBuilder.publish")}
                  </Button>
                ) : null}
              </div>
            </div>

            {lockedBanner !== null ? (
              <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
                <Lock size={14} aria-hidden="true" />
                {lockedBanner}
              </div>
            ) : null}

            <StudioErrorDetails error={error} />

            {view === "json" ? (
              <div className="space-y-2">
                <Textarea
                  value={editMode ? jsonText : JSON.stringify(items, null, 2)}
                  readOnly={!editMode}
                  onChange={(event) => {
                    setJsonText(event.target.value);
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
                {dirty ? (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">
                      {t("studio.menuBuilder.unsaved")}
                    </span>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={saving}
                      onClick={() => {
                        const restored = itemsToTree(
                          detailItemsToInput(record.items),
                        );
                        setTree(restored);
                      }}
                    >
                      {t("studio.menuBuilder.cancel")}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={saving}
                      onClick={saveContent}
                    >
                      {isWorkspace
                        ? t("studio.menuBuilder.saveEditingCopy")
                        : t("studio.menuBuilder.saveDraft")}
                    </Button>
                    {can("studio:publish") ? (
                      <Button size="sm" disabled={saving} onClick={publish}>
                        {t("studio.menuBuilder.saveAndPublish")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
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
      {guard}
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
    </Card>
  );
}
