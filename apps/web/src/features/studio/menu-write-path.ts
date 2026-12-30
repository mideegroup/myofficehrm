import type { TakeRecordLockBody } from "@myofficehrm/contracts";

import { appNavGroups } from "../../config/nav";
import { ApiError, isConcurrentModificationApiError } from "../../services/api";
import { precondition, studioApi } from "../../services/studio";
import type {
  MenuItemInput,
  MenuItemRow,
  MenuVersionSummary,
  StudioMenuDefinition,
} from "../../types/studio";

/**
 * Menu Builder write path + pure helpers — config-engine §7's
 * canonical+workspace lifecycle.
 *
 * Every menu artifact is ONE canonical row (identity, name, lifecycle)
 * plus at most ONE workspace row (the editing copy). Content writes land
 * in exactly two places:
 *
 * - a never-published draft canonical — edited in place;
 * - the workspace — the ONLY content write path for ever-published
 *   artifacts. Checkout (`POST /:id/edit`) creates it, publish
 *   overwrites the canonical content in place and destroys it,
 *   cancel-edit destroys it unpublished.
 *
 * The editing copy is a persistent draft any Studio editor may continue.
 * Who is editing right now is a separate matter: the platform record lock
 * on the artifact ({@link menuLock}), which coordinates people and is
 * never the safety check — every write is guarded by `rowversion`.
 */

/** The artifact's record lock (config-engine §7.5) — always on the
 *  canonical record, whichever row is on screen. */
export const menuLock = (canonicalId: string): TakeRecordLockBody => ({
  recordType: "studio.menu",
  recordId: canonicalId,
});

/** Runs `action` while holding the menu's record lock. `false` when someone
 *  else holds it: the page shows who, and nothing ran. */
export type WithMenuLock = (
  canonicalId: string,
  action: () => Promise<void>,
) => Promise<boolean>;

/** The row an edit of the artifact writes to: its editing copy — opened now
 *  if there is none — or the record itself while never published. */
export async function openForEditing(
  api: Pick<MenuWriteApi, "getMenu" | "editMenu">,
  canonicalId: string,
): Promise<StudioMenuDefinition> {
  const canonical = await api.getMenu(canonicalId);
  if (canonical.workspaceId !== null) return api.getMenu(canonical.workspaceId);
  return canonical.status === "draft" ? canonical : api.editMenu(canonicalId);
}

// ── Lifecycle stamps ───────────────────────────────────────────────

/** Lifecycle stamp fields both summary rows and detail definitions
 *  carry — detail shapes may omit `purgedAt`, so `!= null` covers both. */
interface LifecycleStamps {
  deletedAt: string | null;
  purgedAt?: string | null | undefined;
}
export const isPurged = (row: LifecycleStamps): boolean => row.purgedAt != null;
export const isArchived = (row: LifecycleStamps): boolean =>
  row.purgedAt == null && row.deletedAt !== null;
export const isLive = (row: LifecycleStamps): boolean =>
  row.purgedAt == null && row.deletedAt === null;

export type MenuView = "active" | "archived" | "all";

// ── Artifact-centric grouping ──────────────────────────────────────

/** One menu artifact: the canonical row plus its editing copy when there
 *  is one. Rows arrive flat from `view=all`; grouping
 *  keys off `canonicalId` (the canonical row's own id on itself). */
export interface MenuArtifact {
  canonical: MenuVersionSummary;
  workspace: MenuVersionSummary | undefined;
}

export function groupArtifacts(rows: MenuVersionSummary[]): MenuArtifact[] {
  const canonicals = new Map<string, MenuVersionSummary>();
  const workspaces = new Map<string, MenuVersionSummary>();
  for (const row of rows) {
    if (row.isWorkspace === true) {
      if (row.canonicalId !== undefined) workspaces.set(row.canonicalId, row);
    } else {
      canonicals.set(row.id, row);
    }
  }
  return [...canonicals.values()].map((canonical) => ({
    canonical,
    workspace: workspaces.get(canonical.id),
  }));
}

/** Client-side bucketing of the single `view=all` fetch. Visibility is
 *  artifact-level — the workspace inherits its canonical row's stamps
 *  by construction (lifecycle transitions destroy it). */
export function bucketArtifacts(
  artifacts: MenuArtifact[],
  view: MenuView,
): MenuArtifact[] {
  switch (view) {
    case "active":
      return artifacts.filter((a) => isLive(a.canonical));
    case "archived":
      return artifacts.filter((a) => !isLive(a.canonical));
    case "all":
      return artifacts;
  }
}

/** The live published artifact — tenant-wide singleton by the partial
 *  unique, so at most one ever matches. */
export function publishedArtifact(
  artifacts: MenuArtifact[],
): MenuArtifact | undefined {
  return artifacts.find(
    (a) => isLive(a.canonical) && a.canonical.status === "published",
  );
}

/** The artifact a row id belongs to — either row addresses it. */
export function artifactOf(
  artifacts: MenuArtifact[],
  rowId: string,
): MenuArtifact | undefined {
  return artifacts.find(
    (a) => a.canonical.id === rowId || a.workspace?.id === rowId,
  );
}

/** The StatusPill label for a canonical row — visibility wins over the
 *  lifecycle status. Workspace rows display as editing copies through
 *  `displayWorkspaceStatus` instead. */
export function displayStatus(
  row: LifecycleStamps & { status: string },
): string {
  if (isPurged(row)) return "Purged";
  if (isArchived(row)) return "Archived";
  if (row.status === "published") return "Published";
  if (row.status === "suspended") return "Suspended";
  return "Draft";
}

export const WORKSPACE_STATUS_LABEL = "Editing copy";

// ── Builtin nav index (client mirror of the api's code-owned nav) ───

export interface BuiltinNavEntry {
  key: string;
  defaultLabel: string;
  /** Breadcrumb location — `Group` for roots, `Group › Parent` for children. */
  location: string;
  groupKey: string;
  groupTitle: string;
  parentLabel?: string | undefined;
  /** 1-based sibling index — the position a rename-only override row must
   *  carry so the merge does not reorder the builtin item. */
  position: number;
  icon?: string | undefined;
  to?: string | undefined;
  permission?: string | undefined;
  module?: string | undefined;
  depth: 1 | 2;
}

let builtinIndex: Map<string, BuiltinNavEntry> | null = null;

/** Lucide components carry the registry icon name on `displayName`. */
const iconNameOf = (icon: unknown): string | undefined =>
  (icon as { displayName?: string; name?: string } | undefined)?.displayName ??
  (icon as { name?: string } | undefined)?.name;

export function builtinNavIndex(): Map<string, BuiltinNavEntry> {
  if (builtinIndex !== null) return builtinIndex;
  const index = new Map<string, BuiltinNavEntry>();
  for (const group of appNavGroups) {
    group.items.forEach((item, position) => {
      if (item.key !== undefined) {
        index.set(item.key, {
          key: item.key,
          defaultLabel: item.label,
          location: group.title,
          groupKey: group.key ?? group.title,
          groupTitle: group.title,
          position: position + 1,
          icon: iconNameOf(item.icon),
          to: item.to,
          permission: item.permission,
          module: item.module,
          depth: 1,
        });
      }
      (item.children ?? []).forEach((child, childPosition) => {
        if (child.key === undefined) return;
        index.set(child.key, {
          key: child.key,
          defaultLabel: child.label,
          location: `${group.title} › ${item.label}`,
          groupKey: group.key ?? group.title,
          groupTitle: group.title,
          parentLabel: item.label,
          position: childPosition + 1,
          to: child.to,
          permission: child.permission ?? item.permission,
          module: child.module ?? item.module,
          depth: 2,
        });
      });
    });
  }
  builtinIndex = index;
  return index;
}

/** The builtin item's 1-based sibling index — required on rename-only
 *  override rows so renames do not reorder. */
export function builtinPosition(key: string): number | undefined {
  return builtinNavIndex().get(key)?.position;
}

// ── items[] ↔ tree ─────────────────────────────────────────────────

export interface MenuTreeNode {
  key: string;
  label: string;
  icon?: string | undefined;
  routeId?: string | null | undefined;
  badge?: unknown;
  requiredPermission?: string | null | undefined;
  requiredModule?: string | null | undefined;
  position: number;
  children: MenuTreeNode[];
}

/** Detail `items[]` (id-keyed `parentItemId`) → PATCH input rows
 *  (key-keyed `parentKey`). Verbatim field pass-through — stored builtin
 *  rows already carry their code-owned route/gate values, so emitting
 *  them back satisfies the merge's "equal or absent" rule. */
export function detailItemsToInput(items: MenuItemRow[]): MenuItemInput[] {
  const keyById = new Map(items.map((item) => [item.id, item.key] as const));
  return items.map((item) => ({
    key: item.key,
    label: item.label,
    ...(item.icon === null ? {} : { icon: item.icon }),
    position: item.position,
    parentKey:
      item.parentItemId === null
        ? null
        : (keyById.get(item.parentItemId) ?? null),
    routeId: item.routeId,
    badge: item.badge ?? null,
    requiredPermission: item.requiredPermission,
    requiredModule: item.requiredModule,
  }));
}

const isBuiltinNode = (node: MenuTreeNode): boolean =>
  builtinNavIndex().has(node.key);

/** Sibling display order. Tenant rows and key-matched builtin rows never
 *  compete for position in the resolved nav — the merge applies a
 *  builtin row in place inside its code group and appends tenant roots to
 *  the CONFIGURED group — so an interleaving of the two cannot be stored.
 *  The tree lists them as two runs: tenant rows, then builtin rows, each
 *  by position. Ties deliberately compare equal: the sort is stable, so
 *  they keep the server's order, which live nav also renders. Breaking
 *  them by key here would follow JavaScript string order, not the
 *  database collation, and the next save would persist the swap. */
const compareSiblings = (a: MenuTreeNode, b: MenuTreeNode): number =>
  Number(isBuiltinNode(a)) - Number(isBuiltinNode(b)) ||
  a.position - b.position;

export function itemsToTree(items: MenuItemInput[]): MenuTreeNode[] {
  const nodes = new Map<string, MenuTreeNode>();
  const parentKeyOf = new Map<string, string | null>();
  for (const item of items) {
    if (nodes.has(item.key)) continue;
    nodes.set(item.key, {
      key: item.key,
      label: item.label,
      icon: item.icon,
      routeId: item.routeId,
      badge: item.badge,
      requiredPermission: item.requiredPermission,
      requiredModule: item.requiredModule,
      position: item.position,
      children: [],
    });
    parentKeyOf.set(item.key, item.parentKey ?? null);
  }
  const roots: MenuTreeNode[] = [];
  for (const [key, node] of nodes) {
    const parentKey = parentKeyOf.get(key) ?? null;
    const parent = parentKey === null ? undefined : nodes.get(parentKey);
    if (parent !== undefined && parent !== node) {
      parent.children.push(node);
    } else {
      // Dangling or self-referencing parents collapse to root — the
      // server's canonical validator owns the real diagnostic.
      roots.push(node);
    }
  }
  const sortLevel = (level: MenuTreeNode[]): void => {
    level.sort(compareSiblings);
    for (const node of level) sortLevel(node.children);
  };
  sortLevel(roots);
  return roots;
}

/** Appends a node to a level, keeping tenant rows ahead of builtin rows. */
function insertSibling(
  siblings: MenuTreeNode[],
  node: MenuTreeNode,
): MenuTreeNode[] {
  const tenant = siblings.filter((sibling) => !isBuiltinNode(sibling));
  const builtin = siblings.filter(isBuiltinNode);
  return isBuiltinNode(node)
    ? [...tenant, ...[...builtin, node].sort(compareSiblings)]
    : [...tenant, node, ...builtin];
}

export function insertNode(
  tree: MenuTreeNode[],
  node: MenuTreeNode,
  parentKey: string | null,
): MenuTreeNode[] {
  if (parentKey === null) return insertSibling(tree, node);
  return tree.map((root) =>
    root.key === parentKey
      ? { ...root, children: insertSibling(root.children, node) }
      : { ...root, children: insertNode(root.children, node, parentKey) },
  );
}

/** Whether a move changes anything the merge can represent: only tenant
 *  rows reorder, and only against a neighbouring tenant row. */
export function canMoveNode(
  siblings: MenuTreeNode[],
  index: number,
  direction: -1 | 1,
): boolean {
  const node = siblings[index];
  const neighbour = siblings[index + direction];
  return (
    node !== undefined &&
    neighbour !== undefined &&
    !isBuiltinNode(node) &&
    !isBuiltinNode(neighbour)
  );
}

export function moveNode(
  tree: MenuTreeNode[],
  key: string,
  direction: -1 | 1,
): MenuTreeNode[] {
  const index = tree.findIndex((node) => node.key === key);
  if (index !== -1) {
    const next = [...tree];
    if (!canMoveNode(tree, index, direction)) return next;
    const [node] = next.splice(index, 1);
    next.splice(index + direction, 0, node!);
    return next;
  }
  return tree.map((node) => ({
    ...node,
    children: moveNode(node.children, key, direction),
  }));
}

/** Tree → PATCH `items[]`. Position is recomputed per level for tenant
 *  rows as the dense 1-based index among TENANT siblings only — counting
 *  builtin rows would let a move past one save as a no-op, or collide
 *  with its stored position. Builtin-keyed rows are different:
 *  their `position` is the in-group index the merge sorts by
 *  (`existing.position = item.position` in the engine), so the stored
 *  group index round-trips untouched — emitting the flat index would
 *  silently reorder builtin items in the resolved nav. Optional fields
 *  are emitted ONLY when set — for key-matched builtin rows an explicit
 *  null would conflict with the code-owned value, while an absent key
 *  inherits it; for tenant rows a missing routeId still surfaces the
 *  server's "requires routeId" issue via the emitted null. */
export function treeToItems(tree: MenuTreeNode[]): MenuItemInput[] {
  const out: MenuItemInput[] = [];
  const walk = (nodes: MenuTreeNode[], parentKey: string | null): void => {
    let tenantPosition = 0;
    for (const node of nodes) {
      const builtin = builtinNavIndex().get(node.key);
      const routeId =
        node.routeId ?? (builtin === undefined ? null : undefined);
      out.push({
        key: node.key,
        label: node.label,
        ...(node.icon === undefined || node.icon === null
          ? {}
          : { icon: node.icon }),
        position: builtin === undefined ? ++tenantPosition : node.position,
        parentKey: builtin === undefined ? parentKey : null,
        ...(routeId === undefined ? {} : { routeId }),
        ...(node.badge === undefined || node.badge === null
          ? {}
          : { badge: node.badge }),
        ...(node.requiredPermission === undefined ||
        node.requiredPermission === null ||
        builtin !== undefined
          ? {}
          : { requiredPermission: node.requiredPermission }),
        ...(node.requiredModule === undefined ||
        node.requiredModule === null ||
        builtin !== undefined
          ? {}
          : { requiredModule: node.requiredModule }),
      });
      walk(node.children, node.key);
    }
  };
  walk(tree, null);
  return out;
}

/** Reserved namespace for tenant-authored menu keys. The code-owned nav
 *  never uses it, so a generated key cannot land on a builtin item OR
 *  group key (`hr`, `reports`, … — the server rejects those). Builtin
 *  override rows are the exception: they key-match, so they carry the
 *  builtin key verbatim and never pass through `slugifyKey`. */
export const TENANT_KEY_PREFIX = "custom-menu-";

/** A key acceptable for a NEW tenant item. Stored items predating the
 *  prefix keep their keys — a key is identity and is never rewritten. */
export const isTenantMenuKey = (key: string): boolean =>
  key.length <= 64 && /^custom-menu-[a-z0-9][a-z0-9-]*$/.test(key);

/** Prefixed kebab-case key from a label, suffixed `-1`, `-2`, … on
 *  collision (the caller's `used` set should include builtin keys). The
 *  base is capped at 60 chars to leave the suffix room under the
 *  64-char key limit. */
export function slugifyKey(label: string, used: ReadonlySet<string>): string {
  const slug = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = `${TENANT_KEY_PREFIX}${slug || "item"}`
    .slice(0, 60)
    .replace(/-+$/, "");
  if (!used.has(base)) return base;
  let suffix = 1;
  while (used.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/** The label a merged menu item shows — a tenant row's label is already
 *  the override; absence means the builtin default. */
export function effectiveLabel(key: string, label: string | undefined): string {
  return label ?? builtinNavIndex().get(key)?.defaultLabel ?? key;
}

// ── Label overrides (the "Custom Menu Name" write side) ────────────

export interface MenuLabelOverride {
  key: string;
  customName: string;
  originalName: string;
  location: string;
}

/** Key-matched rows whose label differs from the builtin default — the
 *  "Renamed menus" table source. */
export function listOverrides(items: MenuItemInput[]): MenuLabelOverride[] {
  const index = builtinNavIndex();
  const out: MenuLabelOverride[] = [];
  for (const row of items) {
    const entry = index.get(row.key);
    if (entry === undefined || row.label === entry.defaultLabel) continue;
    out.push({
      key: row.key,
      customName: row.label,
      originalName: entry.defaultLabel,
      location: entry.location,
    });
  }
  return out;
}

/** Rename one item — upserts a rename-only override row for builtin keys
 *  (carrying `builtinPosition` so the merge does not reorder) or edits
 *  the existing tenant row in place. */
export function renameItem(
  items: MenuItemInput[],
  key: string,
  label: string,
): MenuItemInput[] {
  if (items.some((row) => row.key === key)) {
    return items.map((row) => (row.key === key ? { ...row, label } : row));
  }
  const position = builtinPosition(key);
  if (position === undefined) return items;
  return [...items, { key, label, position, parentKey: null }];
}

/** Rename a tenant-authored (CONFIGURED) item — the row must exist; a
 *  missing key is a no-op rather than a synthesized row without a route. */
export function renameTenantItem(
  items: MenuItemInput[],
  key: string,
  label: string,
): MenuItemInput[] {
  return items.map((row) => (row.key === key ? { ...row, label } : row));
}

/** Reset a builtin rename: label returns to the builtin default. The row
 *  is dropped entirely when it carries no other override (default icon,
 *  no badge, default position, no dependent children); otherwise it
 *  stays with the default label and simply drops out of `listOverrides`. */
export function resetItem(
  items: MenuItemInput[],
  key: string,
): MenuItemInput[] {
  const entry = builtinNavIndex().get(key);
  if (entry === undefined) return items;
  const row = items.find((candidate) => candidate.key === key);
  if (row === undefined) return items;
  const hasChildren = items.some((candidate) => candidate.parentKey === key);
  const iconIsDefault = row.icon === undefined || row.icon === entry.icon;
  const noBadge = row.badge === undefined || row.badge === null;
  const positionIsDefault = row.position === entry.position;
  if (!hasChildren && iconIsDefault && noBadge && positionIsDefault) {
    return items.filter((candidate) => candidate.key !== key);
  }
  return items.map((candidate) =>
    candidate.key === key
      ? { ...candidate, label: entry.defaultLabel }
      : candidate,
  );
}

// ── The canonical+workspace write routers ──────────────────────────

/** The API surface the routers need — injected so the routing math is
 *  unit-testable without the network. */
export interface MenuWriteApi {
  getMenu(id: string): Promise<StudioMenuDefinition>;
  createMenu(): Promise<StudioMenuDefinition>;
  /** `expectedRowversion` — the `02` §10.1 token of the row just read. */
  patchMenu(
    id: string,
    items: MenuItemInput[],
    expectedRowversion?: number,
  ): Promise<StudioMenuDefinition>;
  editMenu(id: string): Promise<StudioMenuDefinition>;
  publishMenu(
    id: string,
    expectedRowversion?: number,
  ): Promise<StudioMenuDefinition>;
}

export const studioMenuApi: MenuWriteApi = {
  getMenu: (id) => studioApi.getMenu(id),
  /* The bootstrap name must survive archived/purged artifacts still
   * holding "Main navigation" — the server owns uniqueness, so retry
   * with a numeric suffix on the canon conflict instead of surfacing a
   * dead-end 409 on a write the operator never named. */
  createMenu: async () => {
    for (let attempt = 1; attempt <= 20; attempt += 1) {
      const name =
        attempt === 1 ? "Main navigation" : `Main navigation ${attempt}`;
      try {
        return await studioApi.createMenu({ name });
      } catch (err) {
        if (err instanceof ApiError && err.code === "STUDIO_MENU_NAME_IN_USE")
          continue;
        throw err;
      }
    }
    throw new Error("no available menu artifact name");
  },
  patchMenu: (id, items, expectedRowversion) =>
    studioApi.patchMenu(id, { items, ...precondition(expectedRowversion) }),
  editMenu: (id) => studioApi.editMenu(id),
  publishMenu: (id, expectedRowversion) =>
    studioApi.publishMenu(id, expectedRowversion),
};

/** The labels-tab write is BLOCKED for everyone while the artifact has an
 *  editing copy: the copy is then its only content write path, and
 *  publishing it from here would put someone's draft live. */
export class MenuEditingCopyOpenError extends Error {
  constructor() {
    super("menu artifact has an editing copy");
    this.name = "MenuEditingCopyOpenError";
  }
}

/** `02` §10.1 — the router's content write sends the token of the row it
 *  just read. Its "draft" is an item OPERATION, not a record snapshot:
 *  on a 409 the operation re-applies to the conflict's `current` (the row
 *  as it now stands) and retries ONCE with that token — the
 *  operation-level merge, which keeps the other writer's content. A
 *  second 409 surfaces to the caller. Resolves with the saved row. */
export async function patchApplying(
  api: MenuWriteApi,
  target: StudioMenuDefinition,
  apply: (items: MenuItemInput[]) => MenuItemInput[],
): Promise<StudioMenuDefinition> {
  try {
    return await api.patchMenu(
      target.id,
      apply(detailItemsToInput(target.items)),
      target.rowversion,
    );
  } catch (err) {
    /* A BARE conflict (no `current` — the caller lost read authorization)
     * has nothing to re-apply onto: no second PATCH ever issues (it
     * would carry undefined id/token), and the original error surfaces
     * the server's conflict message. */
    if (!isConcurrentModificationApiError(err) || err.current === undefined)
      throw err;
    const current = err.current as StudioMenuDefinition;
    return api.patchMenu(
      current.id,
      apply(detailItemsToInput(current.items)),
      current.rowversion,
    );
  }
}

/** The menu a quick write lands on: the published one, else the tenant's
 *  only live menu. `undefined` when there is none — or no single choice. */
export function quickWriteTarget(
  artifacts: MenuArtifact[],
): MenuArtifact | undefined {
  const published = publishedArtifact(artifacts);
  if (published !== undefined) return published;
  const live = artifacts.filter((a) => isLive(a.canonical));
  return live.length === 1 ? live[0] : undefined;
}

/** Write items into the live navigation — the labels-tab/quick-write
 *  path. Routing under the canonical+workspace lifecycle:
 *
 * - the published artifact exists and has NO workspace → checkout →
 *   patch the editing copy → publish (the only content write path for
 *   ever-published artifacts);
 * - the published artifact HAS a workspace → MenuEditingCopyOpenError:
 *   publish or discard it in the builder first;
 * - nothing published → exactly one live draft/suspended canonical is
 *   patched (drafts in place, suspended via checkout) and published;
 *   genuine ambiguity or absence → create → patch → publish.
 *
 * `apply` receives the TARGET's own items so existing content survives
 * the write. The menu's record lock is held from reading that content
 * until it is live: a never-published draft has no editing copy to show
 * that someone is working on it, and this would publish their draft.
 * `false` when someone else holds the lock. */
export async function persistToLiveNav(
  api: MenuWriteApi,
  rows: MenuVersionSummary[],
  apply: (items: MenuItemInput[]) => MenuItemInput[],
  withLock: WithMenuLock,
): Promise<boolean> {
  const artifacts = groupArtifacts(rows);

  /** Publishes exactly what it wrote: an edit that got in between makes
   *  the publish stale instead of going live unseen. */
  const write = (
    canonicalId: string,
    open: (id: string) => Promise<StudioMenuDefinition>,
  ) =>
    withLock(canonicalId, async () => {
      const target = await open(canonicalId);
      const { rowversion } = await patchApplying(api, target, apply);
      await api.publishMenu(target.id, rowversion);
    });

  const target = quickWriteTarget(artifacts);
  if (target !== undefined) {
    if (target.workspace !== undefined) throw new MenuEditingCopyOpenError();
    /* Never-published — edited in place, then first publish. Otherwise the
     * content is frozen, so checkout → patch → publish. */
    return write(
      target.canonical.id,
      target.canonical.status === "draft" ? api.getMenu : api.editMenu,
    );
  }
  /* Picking across artifacts could publish an unrelated artifact's
   * work-in-progress as the live navigation. */
  if (artifacts.some((a) => isLive(a.canonical))) {
    throw new Error(
      "multiple live menu artifacts exist and none is published — publish or edit one explicitly in the menu builder",
    );
  }
  return write((await api.createMenu()).id, api.getMenu);
}

/** Cursor-walk `GET /studio/menus?view=all` once — artifacts are few
 *  but the helper never truncates silently. */
export async function fetchAllMenuVersions(): Promise<MenuVersionSummary[]> {
  const rows: MenuVersionSummary[] = [];
  let cursor: string | undefined;
  do {
    const page = await studioApi.listMenus({
      view: "all",
      limit: 100,
      cursor,
    });
    rows.push(...(page.items as unknown as MenuVersionSummary[]));
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return rows;
}

/** The labels-tab write: route the item operation through
 *  `persistToLiveNav`. Callers run `session.refreshMenu()` after. */
export async function savePublishedMenuItems(
  apply: (items: MenuItemInput[]) => MenuItemInput[],
  withLock: WithMenuLock,
): Promise<boolean> {
  const rows = await fetchAllMenuVersions();
  return persistToLiveNav(studioMenuApi, rows, apply, withLock);
}
