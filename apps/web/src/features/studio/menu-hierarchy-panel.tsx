import {
  Badge,
  Button,
  Card,
  CardContent,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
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
import { studioApi } from "../../services/studio";
import type {
  MenuItemInput,
  MenuVersionSummary,
  StudioMenuDefinition,
  StudioRegistry,
} from "../../types/studio";
import { MenuItemSheet, type MenuItemDraft } from "./menu-item-sheet";
import {
  applyMergeServerValues,
  builtinNavIndex,
  detailItemsToInput,
  itemsToTree,
  isLive,
  liveChain,
  mergeMenuItems,
  persistToDraft,
  studioMenuApi,
  treeToItems,
  type MenuMergeConflict,
  type MenuTreeNode,
} from "./menu-write-path";
import { StudioErrorDetails } from "./studio-error-details";

type SheetState =
  | { kind: "closed" }
  | { kind: "node"; node: MenuTreeNode }
  | { kind: "new"; parentKey: string | null };

type PendingConfirm =
  | { kind: "delete-subtree"; node: MenuTreeNode }
  | { kind: "publish-replace" }
  | { kind: "overwrite-draft" }
  | { kind: "revise" };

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
  const [tree, setTree] = useState<MenuTreeNode[]>([]);
  const [baseline, setBaseline] = useState("[]");
  const [view, setView] = useState<"tree" | "json">("tree");
  const [jsonText, setJsonText] = useState("");
  const [jsonStatus, setJsonStatus] = useState<
    null | "checking" | "valid" | "parse" | unknown
  >(null);
  const [sheet, setSheet] = useState<SheetState>({ kind: "closed" });
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [mergeConflicts, setMergeConflicts] = useState<
    MenuMergeConflict[] | null
  >(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const status = String(record?.status ?? record?.state ?? "");
  const archived = record?.deletedAt != null;
  const purged = record?.purgedAt != null;
  const live = record !== null && !archived && !purged;
  /** A published-menu edit escalates to `studio:publish` server-side —
   *  a live-config write — so write-only users get the inspect view. */
  const editable =
    live &&
    (status === "draft" || (status === "published" && can("studio:publish")));
  const inspectOnly = record !== null && !editable;
  /** Editable-by-default: a live draft/published record + studio:write
   *  means the tree is always in edit mode — no separate Edit toggle.
   *  Superseded/archived/purged (or read-only users) stay inspect-only. */
  const editMode = editable && can("studio:write");

  const items: MenuItemInput[] = useMemo(() => treeToItems(tree), [tree]);
  const dirty = editMode && JSON.stringify(items) !== baseline;
  const guard = useUnsavedChangesGuard(dirty);

  /** Latest committed state for guards that resolve asynchronously —
   *  a JSON validation response or a same-version record refetch can
   *  land after the user switched records or kept typing; the guards
   *  below compare against this instead of stale render closures. */
  const liveState = useRef({
    recordId: null as string | null,
    itemsJson: "[]",
    baselineJson: "[]",
    dirty: false,
    jsonText: "",
  });
  useEffect(() => {
    liveState.current = {
      recordId: record?.id ?? null,
      itemsJson: JSON.stringify(items),
      baselineJson: baseline,
      dirty,
      jsonText,
    };
  });

  /** The record id whose items seeded the working tree — distinguishes
   *  "a different version loaded" (reseed) from "the same version was
   *  refetched" (only reseed over unsaved work when the fetch matches
   *  what the user already has — an external write must not clobber
   *  their edits). */
  const seededRecordId = useRef<string | null>(null);
  useEffect(() => {
    const next = itemsToTree(
      record === null ? [] : detailItemsToInput(record.items),
    );
    const nextItems = JSON.stringify(treeToItems(next));
    const sameRecord = record !== null && record.id === seededRecordId.current;
    if (
      sameRecord &&
      liveState.current.dirty &&
      nextItems !== liveState.current.itemsJson
    ) {
      /* An external write (e.g. a label rename on another tab) landed on
       * the version being edited — rebase the working tree onto the
       * fresh snapshot instead of either discarding the edits or saving
       * stale items over the external change. Non-overlapping edits
       * merge silently; overlapping fields keep the local value and
       * surface for explicit resolution. The baseline advances to the
       * server copy so dirty tracks only remaining local intent. */
      const { merged, conflicts } = mergeMenuItems(
        JSON.parse(liveState.current.baselineJson) as MenuItemInput[],
        treeToItems(next),
        JSON.parse(liveState.current.itemsJson) as MenuItemInput[],
      );
      setTree(itemsToTree(merged));
      setBaseline(nextItems);
      if (conflicts.length > 0) setMergeConflicts(conflicts);
      return;
    }
    seededRecordId.current = record === null ? null : record.id;
    setTree(next);
    setBaseline(nextItems);
    setSheet({ kind: "closed" });
    setPending(null);
    setMergeConflicts(null);
  }, [record]);

  /** The snapshot a JSON buffer was seeded from — the merge base when a
   *  typed-but-unapplied buffer is applied after a rebase moved the
   *  tree underneath it. Only mutations through the seed paths below
   *  may touch it, so a live apply sees the snapshot its text belongs
   *  to. */
  const jsonSeed = useRef<{
    recordId: string | null;
    items: MenuItemInput[];
    text: string;
  }>({ recordId: null, items: [], text: "" });

  /** The JSON editor seeds on view entry — but `items` can still change
   *  underneath it (a record swap lands a fresh tree, a rebase merges
   *  external edits). Reseed when the buffer is CLEAN — typed text the
   *  admin has not applied survives a same-record rebase and reconciles
   *  via mergeMenuItems on Apply. A record switch always reseeds: the
   *  buffer belongs to another version. */
  useEffect(() => {
    if (view !== "json") return;
    const recordId = record?.id ?? null;
    if (
      jsonSeed.current.recordId === recordId &&
      jsonText !== jsonSeed.current.text
    ) {
      return;
    }
    const text = JSON.stringify(items, null, 2);
    jsonSeed.current = { recordId, items, text };
    setJsonText(text);
    setJsonStatus(null);
  }, [items]);

  const persistItems = async (patch: () => Promise<unknown>) => {
    setSaving(true);
    try {
      await patch();
      /* The written tree is the new saved baseline — set it before the
       * refetch lands so a normalized round-trip can't read as
       * "external write" to the dirty guard and hold stale dirty state. */
      setBaseline(JSON.stringify(items));
      setError(null);
      onChanged();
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
      // The removed node may be open in the sheet — close it.
      setSheet({ kind: "closed" });
      return;
    }
    if (kind === "revise") {
      setSaving(true);
      try {
        const draft = await studioApi.menuAction(record.id, "revise");
        setError(null);
        onChanged();
        onLoaded(draft);
      } catch (err) {
        setError(err);
      } finally {
        setSaving(false);
      }
      return;
    }
    if (kind === "overwrite-draft") {
      setSaving(true);
      try {
        const draft = await persistToDraft(
          studioMenuApi,
          (rows ?? []).filter((row) => row.key === record.key),
          items,
          record.id,
        );
        setError(null);
        onChanged();
        onLoaded(draft);
      } catch (err) {
        setError(err);
      } finally {
        setSaving(false);
      }
      return;
    }
    // publish-replace — PATCH the draft then publish it in place.
    void persistItems(async () => {
      await studioApi.patchMenu(record.id, { items });
      await studioApi.menuAction(record.id, "publish");
    });
  };

  const saveDraft = () =>
    void persistItems(async () => {
      await studioApi.patchMenu(record!.id, { items });
    });

  const saveAsDraftFromPublished = () => {
    const draft = liveChain(rows ?? [], record?.key ?? "").draft;
    if (draft !== undefined) {
      setPending({ kind: "overwrite-draft" });
      return;
    }
    setSaving(true);
    persistToDraft(
      studioMenuApi,
      (rows ?? []).filter((row) => row.key === record!.key),
      items,
      record!.id,
    )
      .then((draftDetail) => {
        setError(null);
        onChanged();
        onLoaded(draftDetail);
      }, setError)
      .finally(() => setSaving(false));
  };

  const saveAndPublish = () => {
    const incumbent = rows?.find(
      (row) => isLive(row) && row.status === "published",
    );
    if (incumbent !== undefined) {
      setPending({ kind: "publish-replace" });
      return;
    }
    void persistItems(async () => {
      await studioApi.patchMenu(record!.id, { items });
      await studioApi.menuAction(record!.id, "publish");
    });
  };

  const publishChanges = () =>
    void persistItems(async () => {
      await studioApi.patchMenu(record!.id, { items });
    });

  const toggleView = () => {
    if (view === "tree") {
      const text = JSON.stringify(items, null, 2);
      jsonSeed.current = { recordId: record?.id ?? null, items, text };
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

  /** Monotonic token for in-flight JSON validation — only the latest
   *  request may write status or apply its tree. Together with the
   *  record/text guards this drops responses that return after a
   *  version switch or further typing. */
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
     * silent loss would land as deletions on save. On rejection the JSON
     * text and the error details stay for the user to fix. A response
     * that returns after the record or editor text changed is obsolete
     * and ignored — it must not install another version's items. */
    const seq = ++jsonSeq.current;
    const recordId = record?.id ?? null;
    const text = jsonText;
    setJsonStatus("checking");
    void studioApi.validateMenu({ items: parsed }).then(
      () => {
        if (!jsonRequestLive(seq, recordId, text)) return;
        /* Reconcile the buffer against the tree as it stands NOW — the
         * JSON may have seeded before a rebase landed server edits (a
         * labels-tab rename on the same version); installing it
         * wholesale would re-overwrite them. The seed snapshot is the
         * base, so only the admin's own JSON edits count as local
         * intent — identical fields, server wins where only it moved. */
        const itemsJson = liveState.current.itemsJson;
        const { merged, conflicts } = mergeMenuItems(
          jsonSeed.current.items,
          JSON.parse(itemsJson) as MenuItemInput[],
          parsed,
        );
        /* The merge can combine individually valid edits into an
         * invalid whole — JSON put B under A while a saved edit put A
         * under B lands as a parent cycle with no field conflict, and
         * itemsToTree silently DROPS unreachable nodes (publish would
         * then delete them). Validate the merged rows through the same
         * canonical gate before they can touch the tree; on rejection
         * the buffer and the working tree stay put. A second rebase
         * between the merge and the response invalidates it — the
         * merged set was computed against a snapshot that moved. */
        void studioApi.validateMenu({ items: merged }).then(
          () => {
            if (!jsonRequestLive(seq, recordId, text)) return;
            if (liveState.current.itemsJson !== itemsJson) return;
            setTree(itemsToTree(merged));
            if (conflicts.length > 0) setMergeConflicts(conflicts);
            setJsonStatus(null);
            setView("tree");
          },
          (err: unknown) => {
            if (jsonRequestLive(seq, recordId, text)) setJsonStatus(err);
          },
        );
      },
      (err: unknown) => {
        if (jsonRequestLive(seq, recordId, text)) setJsonStatus(err);
      },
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
      // A parent change = remove + re-insert; same-parent = in-place update.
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
    // The sheet stays open in read mode after Apply — hand it the merged
    // node so its title/reset baseline reflect the applied values.
    setSheet({ kind: "node", node: merged });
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
            <Badge variant="secondary" className="bg-accent-10 text-accent">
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
      case "publish-replace":
        return {
          title: t("studio.menuBuilder.publishTitle"),
          description: t("studio.menuBuilder.publishReplace", {
            name:
              rows?.find((row) => isLive(row) && row.status === "published")
                ?.name ?? "",
            version:
              rows?.find((row) => isLive(row) && row.status === "published")
                ?.version ?? 0,
          }),
          confirmLabel: t("studio.menuBuilder.publish"),
          destructive: false,
        };
      case "overwrite-draft":
        return {
          title: t("studio.menuBuilder.overwriteDraftTitle"),
          description: t("studio.menuBuilder.overwriteDraftBody", {
            version:
              liveChain(rows ?? [], record?.key ?? "").draft?.version ?? 0,
          }),
          confirmLabel: t("studio.menuBuilder.saveAsDraft"),
          destructive: false,
        };
      case "revise":
        return {
          title: t("studio.menuBuilder.reviseTitle"),
          description: t("studio.menuBuilder.reviseBody", {
            version: record?.version ?? 0,
          }),
          confirmLabel: t("studio.menuBuilder.revise"),
          destructive: false,
        };
    }
  };
  const copy = pendingCopy();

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
                <StatusPill
                  status={
                    purged
                      ? "Purged"
                      : archived
                        ? "Archived"
                        : status === "published"
                          ? "Published"
                          : status === "superseded"
                            ? "Superseded"
                            : "Draft"
                  }
                />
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
                (status === "published" || status === "superseded") &&
                liveChain(rows ?? [], record?.key ?? "").draft === undefined &&
                can("studio:write") ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={saving}
                    onClick={() => setPending({ kind: "revise" })}
                  >
                    {t("studio.menuBuilder.revise")}
                  </Button>
                ) : null}
              </div>
            </div>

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
                    {status === "published" ? (
                      <>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={saving}
                          onClick={saveAsDraftFromPublished}
                        >
                          {t("studio.menuBuilder.saveAsDraft")}
                        </Button>
                        <Button
                          size="sm"
                          disabled={saving}
                          onClick={publishChanges}
                        >
                          {t("studio.menuBuilder.publishChanges")}
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={saving}
                          onClick={saveDraft}
                        >
                          {t("studio.menuBuilder.saveDraft")}
                        </Button>
                        {can("studio:publish") ? (
                          <Button
                            size="sm"
                            disabled={saving}
                            onClick={saveAndPublish}
                          >
                            {t("studio.menuBuilder.saveAndPublish")}
                          </Button>
                        ) : null}
                      </>
                    )}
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
      {/* Saved-vs-working conflicts from the rebase: non-overlapping
          saved edits already merged into the tree; these fields were
          changed on BOTH sides and keep the local value pending an
          explicit choice. */}
      <Dialog
        open={mergeConflicts !== null}
        onOpenChange={(open) => !open && setMergeConflicts(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Menu changed while you were editing</DialogTitle>
            <DialogDescription>
              The saved menu was updated elsewhere — fields listed below were
              changed on both sides, so your edits were kept. Choose which value
              each keeps before you save.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-48 space-y-1 overflow-y-auto text-sm">
            {(mergeConflicts ?? []).map((c, i) => (
              <li
                key={`${c.key}:${c.field}:${i}`}
                className="flex justify-between gap-3 rounded-md bg-muted px-2 py-1"
              >
                <span className="font-medium">{c.key}</span>
                <span className="text-muted-foreground">{c.field}</span>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setMergeConflicts(null)}>
              Keep my edits
            </Button>
            <Button
              onClick={() => {
                const cs = mergeConflicts;
                if (cs !== null) {
                  setTree((current) =>
                    itemsToTree(
                      applyMergeServerValues(treeToItems(current), cs),
                    ),
                  );
                }
                setMergeConflicts(null);
              }}
            >
              Use saved values
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
