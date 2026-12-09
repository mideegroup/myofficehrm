import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  cn,
  toast,
} from "@myofficehrm/ui";
import {
  Activity,
  Bell,
  Building2,
  CalendarCheck,
  CalendarDays,
  ChevronRight,
  CircleUserRound,
  Clock3,
  CornerUpLeft,
  FileSpreadsheet,
  Inbox,
  LayoutDashboard,
  LayoutGrid,
  Pencil,
  RotateCcw,
  Settings2,
  ShieldCheck,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { appNavGroups } from "../../config/nav";
import { useShell } from "../../hooks/use-shell";
import { t } from "../../i18n";
import { studioApi } from "../../services/studio";
import type { MenuItemInput, MenuVersionSummary } from "../../types/studio";
import { StudioErrorDetails } from "./studio-error-details";
import {
  MenuArtifactLockedError,
  builtinNavIndex,
  detailItemsToInput,
  groupArtifacts,
  listOverrides,
  publishedArtifact,
  renameItem,
  renameTenantItem,
  resetItem,
  savePublishedMenuItems,
} from "./menu-write-path";

const tileCx =
  "relative flex flex-col items-center justify-center gap-2 overflow-hidden rounded-xl border border-border px-2 py-3 text-center text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** ICON_SET name → component for tenant-row icons (registry vocabulary). */
const ICON_COMPONENTS: Record<string, LucideIcon> = {
  Activity,
  Bell,
  Building2,
  CalendarCheck,
  CalendarDays,
  CircleUserRound,
  Clock3,
  FileSpreadsheet,
  Inbox,
  LayoutDashboard,
  Settings2,
  ShieldCheck,
  Users,
  Wallet,
};

interface Tile {
  key: string;
  label: string;
  icon: LucideIcon;
  /** Drill target exists → clicking opens the next level. */
  drill?: boolean | undefined;
  /** Renameable item — builtin or tenant. Groups/CONFIGURED are locked. */
  item?: boolean | undefined;
  builtin?: boolean | undefined;
  renamed?: boolean | undefined;
  defaultLabel?: string | undefined;
}

/** One tile — drillable tiles open the next level; the corner Pencil
 *  (item tiles only) opens the inline rename. Top-level so parent
 *  re-renders don't remount it and drop an in-progress rename. */
function TileView({
  tile,
  renaming,
  editable,
  saving,
  onDrill,
  onStartRename,
  onCommit,
  onCancel,
  onReset,
}: {
  tile: Tile;
  renaming: boolean;
  editable: boolean;
  saving: boolean;
  onDrill: (key: string) => void;
  onStartRename: (key: string) => void;
  onCommit: (key: string, value: string) => void;
  onCancel: () => void;
  onReset: (key: string) => void;
}) {
  const [value, setValue] = useState(tile.label);
  const committedRef = useRef(false);

  const commit = () => {
    if (committedRef.current) return;
    committedRef.current = true;
    onCommit(tile.key, value);
    onCancel();
  };
  const cancel = () => {
    committedRef.current = true;
    onCancel();
  };
  const Icon = tile.icon;
  return (
    <div
      className={cn(
        tileCx,
        "text-foreground",
        tile.drill ? "cursor-pointer hover:bg-muted" : "hover:bg-muted/50",
      )}
      role={tile.drill ? "button" : undefined}
      tabIndex={tile.drill ? 0 : undefined}
      onClick={() => {
        if (tile.drill === true && !renaming) onDrill(tile.key);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && tile.drill === true && !renaming)
          onDrill(tile.key);
      }}
    >
      <Icon size={20} className="text-muted-foreground" aria-hidden="true" />
      {renaming ? (
        <Input
          autoFocus
          value={value}
          className="h-7 w-full text-center text-xs"
          onFocus={(event) => event.currentTarget.select()}
          disabled={saving}
          onChange={(event) => setValue(event.target.value)}
          onBlur={() => {
            // Enter/Esc set the commit flag before the unmount path can
            // fire blur a second time.
            if (!committedRef.current) commit();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            } else if (event.key === "Escape") {
              event.preventDefault();
              cancel();
            }
          }}
          onClick={(event) => event.stopPropagation()}
        />
      ) : (
        <span className="line-clamp-2 text-xs font-medium">{tile.label}</span>
      )}
      {tile.renamed === true && !renaming ? (
        <span className="flex flex-col items-center gap-0.5">
          <StatusPill
            status={t("studio.menuLabels.renamed")}
            className="px-2 py-0 text-[9px]"
          />
          <span className="text-[10px] text-muted-foreground">
            {t("studio.menuLabels.defaultName", {
              name: tile.defaultLabel ?? "",
            })}
          </span>
        </span>
      ) : null}
      {tile.drill === true ? (
        <ChevronRight
          size={13}
          aria-hidden="true"
          className="absolute bottom-1 right-1 text-muted-foreground"
        />
      ) : null}
      {tile.item === true && editable && !renaming ? (
        <span className="absolute right-1 top-1 flex gap-0.5">
          <Button
            size="icon"
            variant="ghost"
            className="size-6"
            aria-label={t("studio.menuLabels.editName")}
            onClick={(event) => {
              event.stopPropagation();
              committedRef.current = false;
              setValue(tile.label);
              onStartRename(tile.key);
            }}
          >
            <Pencil size={11} aria-hidden="true" />
          </Button>
          {tile.renamed === true ? (
            <Button
              size="icon"
              variant="ghost"
              className="size-6"
              aria-label={t("studio.menuLabels.reset")}
              onClick={(event) => {
                event.stopPropagation();
                onReset(tile.key);
              }}
            >
              <RotateCcw size={11} aria-hidden="true" />
            </Button>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

export function MenuLabelsTab({
  rows,
  can,
  onChanged,
}: {
  rows: MenuVersionSummary[] | null;
  can: (permission: string) => boolean;
  onChanged: () => void;
}) {
  const session = useShell();
  const [items, setItems] = useState<MenuItemInput[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [drill, setDrill] = useState<string[]>([]);
  const [editingKey, setEditingKey] = useState<string | null>(null);

  const published = useMemo(
    () =>
      rows === null
        ? undefined
        : publishedArtifact(groupArtifacts(rows))?.canonical,
    [rows],
  );
  /** The published artifact's open editing session, if any — §7.5
   *  blocks the labels-tab write path for EVERYONE while a workspace
   *  exists (the workspace is then the artifact's only content write
   *  path), and the surface names the lock owner. */
  const editingSession = useMemo(() => {
    if (rows === null) return undefined;
    const artifact = publishedArtifact(groupArtifacts(rows));
    return artifact?.workspace;
  }, [rows]);
  const sessionIsMine =
    editingSession !== undefined &&
    editingSession.lockedBy != null &&
    editingSession.lockedBy === session.me?.user.id;

  // Read the published canonical — the override layer every rename
  // lands on. Nothing published yet → an empty override layer; the
  // first rename bootstraps an artifact via the write router.
  useEffect(() => {
    if (published === undefined) {
      setItems([]);
      return;
    }
    studioApi
      .getMenu(published.id)
      .then((detail) => setItems(detailItemsToInput(detail.items)), setError);
  }, [published?.id, published?.version]);

  const byKey = useMemo(
    () => new Map((items ?? []).map((row) => [row.key, row])),
    [items],
  );
  const overrides = useMemo(() => listOverrides(items ?? []), [items]);
  /* The quick-write path always ends in a publish — checkout → patch
   *  the editing copy → publish — so it needs both keys. While the
   *  artifact has an open editing session the write path is blocked
   *  for everyone including the owner: the session owns the content. */
  const editable =
    can("studio:write") &&
    can("studio:publish") &&
    editingSession === undefined;

  /** The merged tile model — builtin nav plus the tenant override layer,
   *  matching how `resolveMenu` merges (display-only: the canonical
   *  merge lives on the server). */
  const levels = useMemo(() => {
    const index = builtinNavIndex();
    const workspace = appNavGroups.find((g) => g.key === "workspace");
    const moduleGroups = appNavGroups.filter((g) => g.key !== "workspace");

    const labelFor = (key: string, fallback: string) =>
      byKey.get(key)?.label ?? fallback;
    const renamedFor = (key: string, fallback: string) => {
      const row = byKey.get(key);
      return row !== undefined && row.label !== fallback;
    };

    /** CONFIGURED group — tenant roots that don't key-match a builtin. */
    const configuredRoots = (items ?? []).filter(
      (row) => row.parentKey == null && !index.has(row.key),
    );
    const tenantChildren = (key: string) =>
      (items ?? []).filter((row) => row.parentKey === key);

    const tenantTile = (row: MenuItemInput): Tile => ({
      key: row.key,
      label: row.label,
      icon:
        row.icon !== undefined && row.icon !== null
          ? (ICON_COMPONENTS[row.icon] ?? LayoutGrid)
          : LayoutGrid,
      drill: tenantChildren(row.key).length > 0,
      item: true,
    });

    const childTile = (
      group: (typeof moduleGroups)[number],
      item: (typeof group.items)[number],
      childKey: string,
    ): Tile => {
      const entry = index.get(childKey);
      const fallback = entry?.defaultLabel ?? childKey;
      return {
        key: childKey,
        label: labelFor(childKey, fallback),
        icon: item.icon ?? LayoutGrid,
        item: true,
        builtin: true,
        renamed: renamedFor(childKey, fallback),
        defaultLabel: fallback,
      };
    };

    const itemTile = (
      group: (typeof moduleGroups)[number],
      item: (typeof group.items)[number],
    ): Tile => {
      const key = item.key ?? item.label;
      const fallback = index.get(key)?.defaultLabel ?? item.label;
      const mergedChildren = [
        ...(item.children ?? [])
          .filter((c) => c.key !== undefined)
          .map((c) => c.key!),
        ...tenantChildren(key).map((row) => row.key),
      ];
      return {
        key,
        label: labelFor(key, fallback),
        icon: item.icon ?? LayoutGrid,
        drill: mergedChildren.length > 0,
        item: item.key !== undefined,
        builtin: index.has(key),
        renamed: index.has(key) && renamedFor(key, fallback),
        defaultLabel: fallback,
      };
    };

    const groupTiles: Tile[] = moduleGroups.map((group) => ({
      key: group.key ?? group.title,
      label: group.title,
      icon: group.icon ?? LayoutGrid,
      drill: true,
    }));

    const workspaceTiles: Tile[] = (workspace?.items ?? []).map((item) => {
      const key = item.key ?? item.label;
      const fallback = index.get(key)?.defaultLabel ?? item.label;
      return {
        key,
        label: labelFor(key, fallback),
        icon: item.icon ?? LayoutGrid,
        item: item.key !== undefined,
        builtin: index.has(key),
        renamed: index.has(key) && renamedFor(key, fallback),
        defaultLabel: fallback,
      };
    });

    const configuredTile: Tile = {
      key: "__configured__",
      label: t("studio.menuLabels.configured"),
      icon: LayoutGrid,
      drill: true,
    };

    const root: Tile[] = [...workspaceTiles, ...groupTiles, configuredTile];

    const levelFor = (key: string): Tile[] => {
      if (key === "__configured__") return configuredRoots.map(tenantTile);
      const group = moduleGroups.find((g) => (g.key ?? g.title) === key);
      if (group !== undefined)
        return group.items.map((i) => itemTile(group, i));
      // Item level — builtin children + tenant children under the key.
      const children: Tile[] = [];
      for (const group2 of appNavGroups) {
        for (const item of group2.items) {
          if ((item.key ?? item.label) === key) {
            for (const child of item.children ?? []) {
              if (child.key !== undefined)
                children.push(childTile(group2, item, child.key));
            }
          }
        }
      }
      for (const row of tenantChildren(key)) children.push(tenantTile(row));
      return children;
    };

    return { root, levelFor };
  }, [items, byKey]);

  const tiles = useMemo(() => {
    let level = levels.root;
    for (const key of drill) level = levels.levelFor(key);
    return level;
  }, [levels, drill]);

  const drillTile = (key: string): Tile | undefined => {
    let level = levels.root;
    for (const step of drill) level = levels.levelFor(step);
    return level.find((tile) => tile.key === key);
  };

  /** The labels write path: pass the item OPERATION through the
   *  canonical+workspace router — it applies to the TARGET's own items
   *  (the editing copy's, not just the published layer), so a rename
   *  never wipes saved content. */
  const writeItems = async (
    apply: (items: MenuItemInput[]) => MenuItemInput[],
  ) => {
    setSaving(true);
    try {
      await savePublishedMenuItems(apply);
      session.refreshMenu();
      onChanged();
      const fresh = await studioApi.listMenus({
        view: "all",
        limit: 100,
      });
      const pub = publishedArtifact(
        groupArtifacts(fresh.items as unknown as MenuVersionSummary[]),
      )?.canonical;
      if (pub !== undefined) {
        const detail = await studioApi.getMenu(pub.id);
        setItems(detailItemsToInput(detail.items));
      }
      setError(null);
      toast.success(t("studio.menuLabels.saved"));
    } catch (err) {
      /* An editing session opened between render and write — the
       * router refuses loudly. Surface the lock message; the next
       * rows refresh disables the tab properly. */
      if (err instanceof MenuArtifactLockedError) {
        setError(
          new Error(
            sessionIsMine
              ? t("studio.menuBuilder.openSessionBanner")
              : t("studio.menuBuilder.lockedByOtherBanner"),
          ),
        );
      } else {
        setError(err);
      }
    } finally {
      setSaving(false);
    }
  };

  const commitRename = (key: string, label: string) => {
    if (items === null) return;
    const trimmed = label.trim();
    const builtin = builtinNavIndex().has(key);
    const row = byKey.get(key);
    const current =
      row?.label ?? builtinNavIndex().get(key)?.defaultLabel ?? "";
    // Unchanged/empty values never write.
    if (trimmed === "" || trimmed === current) return;
    // The rename-vs-tenant-rename choice is made on the TARGET's rows
    // inside the write — the row the op lands on can differ from the
    // displayed (published) layer.
    void writeItems((current) =>
      builtin || current.every((candidate) => candidate.key !== key)
        ? renameItem(current, key, trimmed)
        : renameTenantItem(current, key, trimmed),
    );
  };

  const resetOverride = (key: string) => {
    if (items === null) return;
    void writeItems((current) => resetItem(current, key));
  };

  const breadcrumbLabel = (key: string | undefined) =>
    key === undefined || key === "__configured__"
      ? t("studio.menuLabels.allModules")
      : (drillTile(key)?.label ?? key);

  return (
    <div className="space-y-4">
      <StudioErrorDetails error={error} />
      {editingSession !== undefined ? (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          {sessionIsMine
            ? t("studio.menuBuilder.openSessionBanner")
            : t("studio.menuBuilder.lockedByOtherBanner")}
        </div>
      ) : null}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <button
              type="button"
              className={cn(
                "flex items-center gap-1 rounded-md px-1",
                drill.length > 0 &&
                  "text-accent hover:bg-accent-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              )}
              disabled={drill.length === 0}
              onClick={() => setDrill([])}
            >
              {drill.length > 0 ? (
                <CornerUpLeft size={13} aria-hidden="true" />
              ) : null}
              {t("studio.menuLabels.allModules")}
            </button>
            {drill.map((key, index) => (
              <span key={key} className="flex items-center gap-2">
                <span aria-hidden="true">›</span>
                <button
                  type="button"
                  className={cn(
                    "rounded-md px-1",
                    index < drill.length - 1 &&
                      "text-accent hover:bg-accent-10",
                  )}
                  onClick={() => setDrill(drill.slice(0, index + 1))}
                >
                  {breadcrumbLabel(key)}
                </button>
              </span>
            ))}
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {tiles.map((tile) => (
              <TileView
                key={tile.key}
                tile={tile}
                renaming={editingKey === tile.key}
                editable={editable}
                saving={saving}
                onDrill={(key) => setDrill((current) => [...current, key])}
                onStartRename={setEditingKey}
                onCommit={commitRename}
                onCancel={() => setEditingKey(null)}
                onReset={resetOverride}
              />
            ))}
          </div>
        </CardContent>
      </Card>
      {overrides.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              {t("studio.menuLabels.renamedTitle")}
              <StatusPill status={String(overrides.length)} tone="neutral" />
            </CardTitle>
            <CardDescription>
              {t("studio.menuLabels.renamedSubtitle")}
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("studio.menuLabels.colLocation")}</TableHead>
                  <TableHead>{t("studio.menuLabels.colOriginal")}</TableHead>
                  <TableHead>{t("studio.menuLabels.colCustom")}</TableHead>
                  <TableHead className="w-20" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {overrides.map((row) => (
                  <OverrideRow
                    key={row.key}
                    row={row}
                    disabled={saving || !editable}
                    onRename={(label) => {
                      if (items !== null)
                        void writeItems((current) =>
                          renameItem(current, row.key, label),
                        );
                    }}
                    onReset={() => resetOverride(row.key)}
                  />
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

/** One row of the "Renamed menus" table — Pencil flips the CUSTOM NAME
 *  cell into an inline input with the same commit semantics as tiles. */
function OverrideRow({
  row,
  disabled,
  onRename,
  onReset,
}: {
  row: {
    key: string;
    customName: string;
    originalName: string;
    location: string;
  };
  disabled: boolean;
  onRename: (label: string) => void;
  onReset: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(row.customName);
  const committedRef = useRef(false);
  const commit = () => {
    if (committedRef.current) return;
    committedRef.current = true;
    const trimmed = value.trim();
    if (trimmed !== "" && trimmed !== row.customName) onRename(trimmed);
    setEditing(false);
  };
  return (
    <TableRow>
      <TableCell className="text-muted-foreground">{row.location}</TableCell>
      <TableCell className="text-muted-foreground">
        {row.originalName}
      </TableCell>
      <TableCell>
        {editing ? (
          <Input
            autoFocus
            value={value}
            className="h-7 text-xs"
            onChange={(event) => setValue(event.target.value)}
            onBlur={() => {
              if (!committedRef.current) commit();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commit();
              } else if (event.key === "Escape") {
                event.preventDefault();
                committedRef.current = true;
                setEditing(false);
              }
            }}
          />
        ) : (
          <span className="font-medium text-foreground">{row.customName}</span>
        )}
      </TableCell>
      <TableCell className="text-right">
        <Button
          size="icon"
          variant="ghost"
          className="size-7"
          aria-label={t("studio.menuLabels.editName")}
          disabled={disabled}
          onClick={() => {
            committedRef.current = false;
            setValue(row.customName);
            setEditing(true);
          }}
        >
          <Pencil size={13} aria-hidden="true" />
        </Button>
        <Button
          size="icon"
          variant="ghost"
          className="size-7"
          aria-label={t("studio.menuLabels.reset")}
          disabled={disabled}
          onClick={onReset}
        >
          <RotateCcw size={13} aria-hidden="true" />
        </Button>
      </TableCell>
    </TableRow>
  );
}
