import {
  Button,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetCloseButton,
  SheetContent,
  StatusPill,
  UnsavedChangesDialog,
  cn,
} from "@myofficehrm/ui";
import { BADGE_SOURCES, ESS_MODULES } from "@myofficehrm/studio-schemas";
import { Check, ChevronsUpDown, Pencil, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { useUnsavedChangesGuard } from "../../hooks/use-unsaved-changes-guard";
import { t } from "../../i18n";
import type { StudioMenuDefinition, StudioRegistry } from "../../types/studio";
import {
  builtinNavIndex,
  displayStatus,
  isTenantMenuKey,
  slugifyKey,
  type MenuTreeNode,
} from "./menu-write-path";

const NONE = "__none__";

/** Fields a Sheet Apply hands back — the panel merges them into the
 *  in-memory tree (Apply never writes to the API). */
export interface MenuItemDraft {
  key: string;
  label: string;
  icon?: string | undefined;
  routeId?: string | null | undefined;
  badge: unknown;
  requiredPermission?: string | null | undefined;
  requiredModule?: string | null | undefined;
}

const humanizeRoute = (routeId: string): string =>
  routeId
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

export function MenuItemSheet({
  open,
  editable,
  record,
  node,
  defaultParentKey,
  tree,
  registry,
  permissionOptions,
  onApply,
  onRemove,
  onClose,
}: {
  open: boolean;
  /** The loaded record is editable — existing items then open read-only
   *  with an Edit affordance that flips the fields into inputs
   *  (read-by-default, edit-in-place). `false` → inspect-only, no Edit. */
  editable: boolean;
  /** The loaded menu version — powers the header summary (name, version,
   *  status) just like the prototype's employee summary block. */
  record: StudioMenuDefinition | null;
  /** Existing node being edited/inspected; `null` → creating a new item. */
  node: MenuTreeNode | null;
  /** Preset parent for a new item (`+ Add child` seeds the root). */
  defaultParentKey: string | null;
  /** The whole in-memory tree — parent options + key collision set. */
  tree: MenuTreeNode[];
  registry: StudioRegistry | null;
  permissionOptions: string[];
  onApply: (draft: MenuItemDraft, parentKey: string | null) => void;
  /** Remove the open node — the panel routes through its confirm dialog. */
  onRemove: () => void;
  onClose: () => void;
}) {
  const isNew = node === null;
  const builtin =
    node !== null && builtinNavIndex().has(node.key)
      ? builtinNavIndex().get(node.key)
      : undefined;

  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState("");
  const [parentKey, setParentKey] = useState<string | null>(null);
  const [routeId, setRouteId] = useState<string | null>(null);
  const [module, setModule] = useState<string | null>(null);
  const [permission, setPermission] = useState<string | null>(null);
  const [icon, setIcon] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [keyTouched, setKeyTouched] = useState(false);
  const [badge, setBadge] = useState(false);
  const [routeQuery, setRouteQuery] = useState("");
  const [routeOpen, setRouteOpen] = useState(false);
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);

  /** The node's parent key today — found in the tree by walking roots. */
  const currentParentKey = useMemo(() => {
    if (node === null) return null;
    for (const root of tree) {
      if (root.children.some((child) => child.key === node.key))
        return root.key;
    }
    return null;
  }, [node, tree, open]);

  const usedKeys = useMemo(() => {
    const used = new Set<string>(builtinNavIndex().keys());
    const walk = (nodes: MenuTreeNode[]): void => {
      for (const candidate of nodes) {
        used.add(candidate.key);
        walk(candidate.children);
      }
    };
    walk(tree);
    if (node !== null) used.delete(node.key);
    return used;
  }, [tree, node, open]);

  /** Eligible parents = top-level rows that are valid merge parents.
   *  The merge only rejects depth-2 parents, so group roots (roots with
   *  children) are valid targets — the seeded `+ Child` parent must stay
   *  selectable. Depth-2 builtin rows are excluded: they render as
   *  roots in the tree (overrides are stored with `parentKey: null`)
   *  but `parentIsMergedLeaf` rejects them on save. Builtin roots with
   *  no override row in the doc are offered too — the panel
   *  materializes the parent's override row on apply. The node's own
   *  row is excluded; a node with children can never be reparented
   *  (its children would hit depth 3) → select disabled. */
  const nodeHasChildren = (node?.children.length ?? 0) > 0;
  const parentOptions = useMemo(() => {
    const known = new Set(
      tree.flatMap((root) => [root.key, ...root.children.map((c) => c.key)]),
    );
    const roots = tree.filter(
      (root) =>
        root.key !== node?.key && builtinNavIndex().get(root.key)?.depth !== 2,
    );
    const missing = [...builtinNavIndex().values()].filter(
      (entry) => entry.depth === 1 && !known.has(entry.key),
    );
    return [
      ...roots.map((root) => ({ key: root.key, label: root.label })),
      ...missing.map((entry) => ({
        key: entry.key,
        label: t("studio.menuItem.builtinParent", {
          label: entry.defaultLabel,
        }),
      })),
    ];
  }, [tree, node]);

  /** Seed fields from the node — runs on open and on mid-edit Cancel
   *  (Cancel restores the last-applied values, it does not close). */
  const reset = () => {
    setLabel(node?.label ?? "");
    setParentKey(node === null ? defaultParentKey : currentParentKey);
    setRouteId(node?.routeId ?? null);
    setModule(node?.requiredModule ?? null);
    setPermission(node?.requiredPermission ?? null);
    setIcon(node?.icon ?? null);
    setKey(node?.key ?? "");
    setKeyTouched(node !== null);
    setBadge(
      typeof node?.badge === "object" && node.badge !== null
        ? true
        : node?.badge != null,
    );
    setRouteQuery("");
    setRouteOpen(false);
  };

  useEffect(() => {
    if (!open) return;
    reset();
    // New items have nothing to inspect — straight into editing.
    setEditing(node === null && editable);
  }, [open]);

  const suggestedKey = useMemo(
    () => slugifyKey(label, usedKeys),
    [label, usedKeys],
  );
  const effectiveKey = keyTouched ? key : suggestedKey;

  const filteredRoutes = useMemo(() => {
    const routes = registry?.navRoutes ?? [];
    const query = routeQuery.trim().toLowerCase();
    if (query === "") return routes;
    return routes.filter(
      (route) =>
        route.routeId.toLowerCase().includes(query) ||
        route.path.toLowerCase().includes(query),
    );
  }, [registry, routeQuery]);

  const readOnly = !editing;
  const codeOwned = builtin !== undefined;

  /** The values `reset()` seeds — the sheet's clean baseline. After an
   *  Apply the panel swaps in the merged node, so the baseline moves to
   *  the applied values and the fields read clean again. */
  const badgeSeed =
    typeof node?.badge === "object" && node.badge !== null
      ? true
      : node?.badge != null;
  const sheetDirty =
    editing &&
    (label !== (node?.label ?? "") ||
      parentKey !== (node === null ? defaultParentKey : currentParentKey) ||
      routeId !== (node?.routeId ?? null) ||
      module !== (node?.requiredModule ?? null) ||
      permission !== (node?.requiredPermission ?? null) ||
      icon !== (node?.icon ?? null) ||
      key !== (node?.key ?? "") ||
      badge !== badgeSeed);

  /** Prototype convention: closing mid-edit asks first — Discard runs
   *  the close, Keep editing drops it. Apply/seeded fields stay clean.
   *  The sheet's own close stays this LOCAL interception: close ≠
   *  leave — a clean sheet must close freely even while the hierarchy
   *  tree underneath holds unsaved edits. App-level navigation and
   *  browser Back/Forward are the platform guard's job below. */
  const requestClose = () => {
    if (sheetDirty) setPendingLeave(() => onClose);
    else onClose();
  };

  /* Platform leave protection (spec 18 §5): while this sheet is
   *  dirty, sidebar/command-palette navigation consults the shared
   *  registry and browser Back/Forward is intercepted by the
   *  POP-scoped blocker — both funnel into the same canonical dialog.
   *  Rendered here at the component root (outside the Sheet) so the
   *  dialog node exists even when this sheet is closed or clean: the
   *  single data-router blocker can be owned by this instance while
   *  the dirty surface is the hierarchy panel underneath.
   *
   *  The dirty flag is masked by `open`: the sheet stays mounted after
   *  closing and its fields reset only when reopened, so a discarded
   *  close would otherwise leave the registration dirty forever —
   *  every later navigation prompting for an editor nobody can see.
   *  A closed sheet holds no protectable state by construction: the
   *  close either ran through the Discard confirmation (edits
   *  abandoned deliberately) or through Apply/Cancel. */
  const guard = useUnsavedChangesGuard(open && sheetDirty);

  const keyValid = isNew
    ? isTenantMenuKey(effectiveKey)
    : /^[a-z][a-z0-9-]{0,63}$/.test(effectiveKey);
  const keyFree = !usedKeys.has(effectiveKey);
  /* The destination is required for a CHILD item only — a child is a
   * leaf with nowhere else to go, while a top-level item may be a
   * routeless group header (its children carry the destinations); an
   * empty routeless root is legal to save and drops out at render. */
  const effectiveParentKey = nodeHasChildren ? currentParentKey : parentKey;
  const canApply =
    !readOnly &&
    label.trim() !== "" &&
    keyValid &&
    keyFree &&
    (codeOwned || routeId !== null || effectiveParentKey === null);

  const apply = () => {
    if (!canApply) return;
    onApply(
      {
        key: effectiveKey,
        label: label.trim(),
        icon: icon ?? undefined,
        routeId: codeOwned ? undefined : routeId,
        badge: badge ? { kind: "count", source: BADGE_SOURCES[0] } : undefined,
        requiredPermission: codeOwned ? undefined : permission,
        requiredModule: codeOwned ? undefined : module,
      },
      effectiveParentKey,
    );
    // Existing items return to read mode (fields keep the applied
    // values); a new item has nothing to show, so the sheet closes.
    if (isNew) onClose();
    else setEditing(false);
  };

  const cancel = () => {
    if (isNew) {
      requestClose();
      return;
    }
    reset();
    setEditing(false);
  };

  /** Prototype field pattern: a bordered row — muted label left, bold
   *  value in read mode or the input in edit mode on the right. */
  const row = (
    labelText: string,
    display: string,
    control: ReactNode,
    required = false,
  ) => (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3.5 py-2.5">
      <span className="shrink-0 text-xs text-muted-foreground">
        {labelText}
        {required ? (
          <span className="ml-0.5 text-destructive" aria-hidden="true">
            *
          </span>
        ) : null}
      </span>
      {editing ? (
        control
      ) : (
        <b className="min-w-0 truncate text-right text-[13px] font-semibold">
          {display}
        </b>
      )}
    </div>
  );

  /** Read-mode display values — code-owned fields fall back to the
   *  builtin's resolved route/gates instead of rendering "None". */
  const noneLabel = t("studio.menuItem.none");
  const builtinRouteId =
    builtin !== undefined
      ? registry?.navRoutes.find((route) => route.path === builtin.to)?.routeId
      : undefined;
  const parentLabel =
    parentKey === null
      ? t("studio.menuItem.topLevel")
      : (tree.find((root) => root.key === parentKey)?.label ??
        builtinNavIndex().get(parentKey)?.defaultLabel ??
        parentKey);
  const destinationLabel =
    routeId !== null
      ? humanizeRoute(routeId)
      : builtinRouteId !== undefined
        ? humanizeRoute(builtinRouteId)
        : noneLabel;
  const moduleLabel = module ?? builtin?.module ?? noneLabel;
  const permissionLabel = permission ?? builtin?.permission ?? noneLabel;
  const iconLabel = icon ?? builtin?.icon ?? noneLabel;
  const recordName = (record?.key ?? "")
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("-");

  return (
    <>
      <Sheet open={open} onOpenChange={(next) => !next && requestClose()}>
        <SheetContent className="gap-0 p-0">
          <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-card px-5 py-4">
            <h2 className="truncate text-base font-semibold">
              {t("studio.menuItem.manageNavigation")}
            </h2>
            <SheetCloseButton />
          </div>
          <div className="flex flex-col items-center border-b border-border px-5 py-6 text-center">
            <h2 className="text-lg font-semibold tracking-tight">
              {recordName}
            </h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {t("studio.menuItem.version", { version: record?.version ?? 0 })}
            </p>
            {record !== null ? (
              <span className="mt-2.5">
                <StatusPill
                  status={displayStatus({
                    status: String(record.status ?? record.state ?? ""),
                    deletedAt: record.deletedAt,
                    purgedAt: record.purgedAt ?? null,
                  })}
                />
              </span>
            ) : null}
            {editable && !isNew && !editing ? (
              <div className="mt-4 flex gap-2">
                <Button
                  variant="secondary"
                  className="h-9"
                  onClick={() => setEditing(true)}
                >
                  <Pencil size={15} aria-hidden="true" />
                  {t("studio.menuBuilder.edit")}
                </Button>
                <Button variant="secondary" className="h-9" onClick={onRemove}>
                  <Trash2 size={15} aria-hidden="true" />
                  {t("studio.menuItem.remove")}
                </Button>
              </div>
            ) : null}
          </div>
          <div className="flex-1 overflow-y-auto p-5">
            <span className="text-[10px] font-bold tracking-[0.12em] text-muted-foreground">
              {t("studio.menuItem.menuDetails")}
            </span>
            <div className="mt-3 space-y-2.5">
              {row(
                t("studio.menuItem.menuLabel"),
                label,
                <Input
                  id="menu-item-label"
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                  className="h-8 w-56 text-right text-[13px]"
                />,
                true,
              )}
              {row(
                t("studio.menuItem.parentMenu"),
                parentLabel,
                <Select
                  value={nodeHasChildren ? NONE : (parentKey ?? NONE)}
                  onValueChange={(value) =>
                    setParentKey(value === NONE ? null : value)
                  }
                  disabled={codeOwned || nodeHasChildren}
                >
                  <SelectTrigger
                    id="menu-item-parent"
                    className="h-8 w-56 text-[13px]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>
                      {t("studio.menuItem.topLevel")}
                    </SelectItem>
                    {parentOptions.map((root) => (
                      <SelectItem key={root.key} value={root.key}>
                        {root.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>,
              )}
              {row(
                t("studio.menuItem.destination"),
                destinationLabel,
                <Popover open={routeOpen} onOpenChange={setRouteOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      id="menu-item-destination"
                      variant="secondary"
                      className="h-8 w-56 justify-between font-normal text-[13px]"
                      disabled={codeOwned}
                      type="button"
                    >
                      <span className="truncate">
                        {routeId === null ? noneLabel : humanizeRoute(routeId)}
                      </span>
                      <ChevronsUpDown
                        size={14}
                        className="shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-[340px] p-2" align="start">
                    <Input
                      value={routeQuery}
                      onChange={(event) => setRouteQuery(event.target.value)}
                      placeholder={t("studio.menuItem.destinationSearch")}
                      className="mb-2 h-8"
                    />
                    <div className="max-h-56 overflow-y-auto">
                      {/* None only exists for a top-level item — a pure
                          group header. A child (depth 2) is a leaf and
                          must land on a page. */}
                      {effectiveParentKey === null ? (
                        <button
                          type="button"
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent-10",
                            routeId === null && "bg-accent-10",
                          )}
                          onClick={() => {
                            setRouteId(null);
                            setRouteOpen(false);
                          }}
                        >
                          <span className="block truncate font-medium">
                            {noneLabel}
                          </span>
                          {routeId === null ? (
                            <Check size={14} className="shrink-0 text-accent" />
                          ) : null}
                        </button>
                      ) : null}
                      {filteredRoutes.length === 0 ? (
                        <p className="px-2 py-3 text-xs text-muted-foreground">
                          {t("studio.menuItem.destinationEmpty")}
                        </p>
                      ) : (
                        filteredRoutes.map((route) => (
                          <button
                            key={route.routeId}
                            type="button"
                            className={cn(
                              "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent-10",
                              route.routeId === routeId && "bg-accent-10",
                            )}
                            onClick={() => {
                              setRouteId(route.routeId);
                              setRouteOpen(false);
                            }}
                          >
                            <span className="min-w-0">
                              <span className="block truncate font-medium">
                                {humanizeRoute(route.routeId)}
                              </span>
                              <span className="block truncate font-mono text-xs text-muted-foreground">
                                {route.path}
                              </span>
                            </span>
                            {route.routeId === routeId ? (
                              <Check
                                size={14}
                                className="shrink-0 text-accent"
                              />
                            ) : null}
                          </button>
                        ))
                      )}
                    </div>
                  </PopoverContent>
                </Popover>,
                !codeOwned && effectiveParentKey !== null,
              )}
              {row(
                t("studio.menuItem.module"),
                moduleLabel,
                <Select
                  value={module ?? NONE}
                  onValueChange={(value) =>
                    setModule(value === NONE ? null : value)
                  }
                  disabled={codeOwned}
                >
                  <SelectTrigger
                    id="menu-item-module"
                    className="h-8 w-56 text-[13px]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>
                      {t("studio.menuItem.none")}
                    </SelectItem>
                    {ESS_MODULES.map((entry) => (
                      <SelectItem key={entry} value={entry}>
                        {entry}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>,
              )}
              {row(
                t("studio.menuItem.permission"),
                permissionLabel,
                <Select
                  value={permission ?? NONE}
                  onValueChange={(value) =>
                    setPermission(value === NONE ? null : value)
                  }
                  disabled={codeOwned}
                >
                  <SelectTrigger
                    id="menu-item-permission"
                    className="h-8 w-56 text-[13px]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>
                      {t("studio.menuItem.none")}
                    </SelectItem>
                    {permissionOptions.map((entry) => (
                      <SelectItem key={entry} value={entry}>
                        {entry}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>,
              )}
              {row(
                t("studio.menuItem.icon"),
                iconLabel,
                <Select
                  value={icon ?? NONE}
                  onValueChange={(value) =>
                    setIcon(value === NONE ? null : value)
                  }
                >
                  <SelectTrigger
                    id="menu-item-icon"
                    className="h-8 w-56 text-[13px]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>
                      {t("studio.menuItem.none")}
                    </SelectItem>
                    {(registry?.iconSet ?? []).map((entry) => (
                      <SelectItem key={entry} value={entry}>
                        {entry}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>,
              )}
              {row(
                t("studio.menuItem.badge"),
                badge ? t("studio.menuItem.badgeUnread") : noneLabel,
                <Select
                  value={badge ? BADGE_SOURCES[0] : NONE}
                  onValueChange={(value) => setBadge(value !== NONE)}
                >
                  <SelectTrigger
                    id="menu-item-badge"
                    className="h-8 w-56 text-[13px]"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>
                      {t("studio.menuItem.none")}
                    </SelectItem>
                    {BADGE_SOURCES.map((source) => (
                      <SelectItem key={source} value={source}>
                        {source === "unreadNotifications"
                          ? t("studio.menuItem.badgeUnread")
                          : source}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>,
              )}
              <details className="rounded-lg border border-border p-3">
                <summary className="cursor-pointer text-sm font-medium text-foreground">
                  {t("studio.menuItem.advanced")}
                </summary>
                <div className="mt-3 space-y-2.5">
                  {row(
                    t("studio.menuItem.key"),
                    keyTouched ? key : suggestedKey,
                    <Input
                      id="menu-item-key"
                      value={keyTouched ? key : suggestedKey}
                      readOnly={!isNew}
                      onChange={(event) => {
                        setKeyTouched(true);
                        setKey(event.target.value);
                      }}
                      className="h-8 w-56 font-mono text-xs"
                    />,
                    true,
                  )}
                  {!keyValid || !keyFree ? (
                    <p className="text-xs text-destructive">
                      {t("studio.menuItem.keyInvalid")}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      {t("studio.menuItem.keyHint")}
                    </p>
                  )}
                </div>
              </details>
            </div>
          </div>
          {editing ? (
            <div className="flex items-center justify-end gap-2.5 border-t border-border px-5 py-3.5">
              <Button variant="ghost" onClick={cancel}>
                {t("studio.menuBuilder.cancel")}
              </Button>
              <Button
                className="bg-accent-70 font-bold hover:bg-accent-90"
                disabled={!canApply}
                onClick={apply}
              >
                {t("studio.menuItem.saveChanges")}
              </Button>
            </div>
          ) : null}
        </SheetContent>
      </Sheet>
      <UnsavedChangesDialog
        open={pendingLeave !== null}
        onDiscard={() => {
          const leave = pendingLeave;
          setPendingLeave(null);
          leave?.();
        }}
        onCancel={() => setPendingLeave(null)}
      />
      {guard}
    </>
  );
}
