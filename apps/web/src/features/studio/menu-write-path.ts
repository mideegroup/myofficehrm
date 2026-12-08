import { appNavGroups } from "../../config/nav";
import { ApiError } from "../../services/api";
import { studioApi } from "../../services/studio";
import type {
  MenuItemInput,
  MenuItemRow,
  MenuVersionSummary,
  StudioMenuDefinition,
} from "../../types/studio";

/**
 * Menu Builder write path + pure helpers (absorbs `menu-depth.ts`).
 *
 * The `items[]` payload is the tenant-override layer only — builtin
 * key-matched rows are display overrides, never copies of the code nav.
 * The two persist routers decide WHERE a content write lands:
 *
 * - `persistToPublished` — writes that must go live (label renames,
 *   published edits). Prefers the published row (published+draft
 *   coexist → the write hits published only), then draft → publish,
 *   then revise-latest-superseded → publish, then create → publish.
 * - `persistToDraft` — "save as draft" from a published record: an
 *   existing draft is overwritten in place, otherwise `revise(source)`
 *   mints one and the items land on it.
 *
 * Version rows are minted ONLY by explicit revise/create — renames and
 * in-place published edits never create versions.
 */

// ── Lifecycle bucketing ────────────────────────────────────────────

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

export type MenuView = "active" | "superseded" | "archived" | "all";

/** Client-side bucketing of the single `view=all` fetch. `all` returns
 *  every row the server sent — for non-sysadmins the server has already
 *  excluded purged rows, so this is "non-purged" for them while still
 *  letting a sysadmin reach the purged actions. */
export function bucketByView(
  rows: MenuVersionSummary[],
  view: MenuView,
): MenuVersionSummary[] {
  switch (view) {
    case "active":
      return rows.filter(
        (row) =>
          isLive(row) && (row.status === "draft" || row.status === "published"),
      );
    case "superseded":
      return rows.filter((row) => isLive(row) && row.status === "superseded");
    case "archived":
      return rows.filter(isArchived);
    case "all":
      return rows;
  }
}

export interface MenuChain {
  draft: MenuVersionSummary | undefined;
  published: MenuVersionSummary | undefined;
  superseded: MenuVersionSummary[];
}

/** The live version chain — archived/purged rows never participate in
 *  write routing. */
export function liveChain(
  rows: MenuVersionSummary[],
  chainKey?: string,
): MenuChain {
  const live = rows.filter(
    (row) => isLive(row) && (chainKey === undefined || row.key === chainKey),
  );
  return {
    draft: live.find((row) => row.status === "draft"),
    published: live.find((row) => row.status === "published"),
    superseded: live
      .filter((row) => row.status === "superseded")
      .sort((a, b) => b.version - a.version),
  };
}

/** The StatusPill label for a version row — visibility wins over the
 *  lifecycle status. */
export function displayStatus(
  row: LifecycleStamps & { status: string },
): string {
  if (isPurged(row)) return "Purged";
  if (isArchived(row)) return "Archived";
  if (row.status === "published") return "Published";
  if (row.status === "superseded") return "Superseded";
  return "Draft";
}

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
    level.sort((a, b) => a.position - b.position);
    for (const node of level) sortLevel(node.children);
  };
  sortLevel(roots);
  return roots;
}

/** Tree → PATCH `items[]`. Position is recomputed as the 1-based sibling
 *  index per group for tenant rows. Builtin-keyed rows are different:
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
    nodes.forEach((node, index) => {
      const builtin = builtinNavIndex().get(node.key);
      const routeId =
        node.routeId ?? (builtin === undefined ? null : undefined);
      out.push({
        key: node.key,
        label: node.label,
        ...(node.icon === undefined || node.icon === null
          ? {}
          : { icon: node.icon }),
        position: builtin === undefined ? index + 1 : node.position,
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
    });
  };
  walk(tree, null);
  return out;
}

/** A field-level conflict from `mergeMenuItems` — both the saved copy
 *  and the working copy changed the same field of the same item
 *  differently (or one side's whole-row change collided with the
 *  other's). The merged output keeps the LOCAL value provisionally so
 *  the administrator's edits are never silently overwritten; the
 *  conflict list is what explicit resolution acts on. */
export interface MenuMergeConflict {
  key: string;
  /** A `MenuItemInput` field, or `"(item)"` for whole-row collisions
   *  (concurrent add of the same key, server-removal of a locally
   *  edited row, local removal of a server-edited row). */
  field: string;
  /** The freshly saved value — `undefined` when the row is gone
   *  server-side. */
  server: unknown;
  /** The working-copy value — `undefined` when the local edit removed
   *  the row. */
  local: unknown;
}

export interface MenuMergeResult {
  merged: MenuItemInput[];
  conflicts: MenuMergeConflict[];
}

const MERGE_FIELDS = [
  "label",
  "icon",
  "position",
  "parentKey",
  "routeId",
  "badge",
  "requiredPermission",
  "requiredModule",
] as const;

const mergeFieldEq = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

const mergeItemEq = (a: MenuItemInput, b: MenuItemInput): boolean =>
  a.key === b.key && MERGE_FIELDS.every((f) => mergeFieldEq(a[f], b[f]));

/** Three-way rebase of the working item list onto a freshly fetched
 *  saved snapshot: `base` is the snapshot the working copy diverged
 *  from, `server` the latest saved items, `local` the working copy.
 *  Server-side edits land wherever the local edit touched a different
 *  field/row — a label rename on an item the administrator did not
 *  edit survives, and publishing the working copy can't undo it. Rows
 *  added on either side are kept; rows removed on the server leave
 *  unless the local edit also touched that row (a conflict). */
export function mergeMenuItems(
  base: MenuItemInput[],
  server: MenuItemInput[],
  local: MenuItemInput[],
): MenuMergeResult {
  const baseMap = new Map(base.map((i) => [i.key, i]));
  const serverMap = new Map(server.map((i) => [i.key, i]));
  const localMap = new Map(local.map((i) => [i.key, i]));
  const conflicts: MenuMergeConflict[] = [];
  const merged: MenuItemInput[] = [];

  for (const l of local) {
    const b = baseMap.get(l.key);
    const s = serverMap.get(l.key);
    if (b === undefined) {
      /* Locally added. A divergent server add under the same key is a
       * whole-row conflict; provisional local stays in the output. */
      if (s !== undefined && !mergeItemEq(s, l)) {
        conflicts.push({ key: l.key, field: "(item)", server: s, local: l });
      }
      merged.push(l);
      continue;
    }
    if (s === undefined) {
      /* Server removed the row. Unchanged locally → the removal wins;
       * edited locally → conflict, provisional local keeps the row. */
      if (!mergeItemEq(b, l)) {
        conflicts.push({
          key: l.key,
          field: "(item)",
          server: undefined,
          local: l,
        });
        merged.push(l);
      }
      continue;
    }
    /* Present on all three sides — merge field by field: server wins
     * fields only it changed, local keeps fields only it changed,
     * divergent edits on one field report a conflict (local kept
     * provisionally). */
    const out: MenuItemInput = { ...l };
    for (const field of MERGE_FIELDS) {
      const bv = b[field];
      const sv = s[field];
      const lv = l[field];
      if (mergeFieldEq(sv, lv) || mergeFieldEq(bv, sv)) continue;
      if (mergeFieldEq(bv, lv)) {
        (out as unknown as Record<string, unknown>)[field] = sv;
      } else {
        conflicts.push({ key: l.key, field, server: sv, local: lv });
      }
    }
    merged.push(out);
  }

  for (const s of server) {
    if (!localMap.has(s.key) && !baseMap.has(s.key)) merged.push(s);
  }
  for (const b of base) {
    if (localMap.has(b.key)) continue;
    /* Locally removed — the removal wins unless the server edited the
     * same row, which reports a conflict (provisional local keeps it
     * gone). */
    const s = serverMap.get(b.key);
    if (s !== undefined && !mergeItemEq(b, s)) {
      conflicts.push({
        key: b.key,
        field: "(item)",
        server: s,
        local: undefined,
      });
    }
  }

  /* A builtin override row the merge dropped can still be the parent of
   * surviving children — e.g. a label reset deleted the rename-only row
   * while an unsaved child sat under it. The key names a live builtin
   * item, so restore a default anchor (inherited route/gates, builtin
   * position, default label — the reset stays won) instead of letting
   * itemsToTree promote the orphan to the root; the stored child row
   * needs the parent row present for its parentItemId to resolve. */
  const mergedKeys = new Set(merged.map((item) => item.key));
  const anchored = new Set<string>();
  for (const item of merged) {
    const parentKey = item.parentKey;
    if (parentKey === null || parentKey === undefined) continue;
    if (mergedKeys.has(parentKey) || anchored.has(parentKey)) continue;
    const entry = builtinNavIndex().get(parentKey);
    if (entry === undefined) continue;
    anchored.add(parentKey);
    merged.push({
      key: parentKey,
      label: entry.defaultLabel,
      position: entry.position,
      parentKey: null,
    });
  }

  return { merged, conflicts };
}

/** Resolution half of `mergeMenuItems`: overwrite the conflicted
 *  fields/rows with the saved (server) values. Whole-row conflicts take
 *  the server row — or drop it when the server removed it. */
export function applyMergeServerValues(
  items: MenuItemInput[],
  conflicts: MenuMergeConflict[],
): MenuItemInput[] {
  const byKey = new Map(items.map((i) => [i.key, { ...i }]));
  for (const c of conflicts) {
    if (c.field === "(item)") {
      if (c.server === undefined) byKey.delete(c.key);
      else byKey.set(c.key, c.server as MenuItemInput);
      continue;
    }
    const row = byKey.get(c.key);
    if (row !== undefined)
      (row as unknown as Record<string, unknown>)[c.field] = c.server;
  }
  return [...byKey.values()];
}

/** Kebab-case key from a label — `[a-z][a-z0-9-]{0,63}`-shaped, suffixed
 *  on collision (the caller's `used` set should include builtin keys). */
export function slugifyKey(label: string, used: ReadonlySet<string>): string {
  let base = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!/^[a-z]/.test(base)) base = base === "" ? "item" : `item-${base}`;
  base = base.slice(0, 60).replace(/-+$/g, "");
  if (base === "") base = "item";
  if (!used.has(base)) return base;
  let suffix = 2;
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

// ── Persist routers ────────────────────────────────────────────────

/** The API surface the routers need — injected so the routing math is
 *  unit-testable without the network. */
export interface MenuWriteApi {
  getMenu(id: string): Promise<StudioMenuDefinition>;
  createMenu(): Promise<StudioMenuDefinition>;
  patchMenu(id: string, items: MenuItemInput[]): Promise<unknown>;
  menuAction(
    id: string,
    action: "publish" | "revise" | "unpublish",
  ): Promise<StudioMenuDefinition>;
}

export const studioMenuApi: MenuWriteApi = {
  getMenu: (id) => studioApi.getMenu(id),
  /* The bootstrap name must survive archived/purged chains still holding
   * "Main navigation" — the server owns uniqueness, so retry with a
   * numeric suffix on the canon conflict instead of surfacing a dead-end
   * 409 on a write the operator never named. */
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
    throw new Error("no available menu chain name");
  },
  patchMenu: (id, items) => studioApi.patchMenu(id, { items }),
  menuAction: (id, action) => studioApi.menuAction(id, action),
};

/** Writes that must go live. Published exists → PATCH it in place;
 *  draft-only → PATCH then publish; superseded-only → revise the latest
 *  → PATCH → publish; nothing → create → PATCH → publish.
 *  `apply` receives the TARGET's own items — never a different layer's —
 *  so a draft or superseded version's saved content survives the write. */
export async function persistToPublished(
  api: MenuWriteApi,
  rows: MenuVersionSummary[],
  apply: (items: MenuItemInput[]) => MenuItemInput[],
): Promise<void> {
  const write = async (id: string, publish: boolean) => {
    const detail = await api.getMenu(id);
    await api.patchMenu(id, apply(detailItemsToInput(detail.items)));
    if (publish) await api.menuAction(id, "publish");
  };
  /* The published row is a tenant-wide singleton, so the primary target is
   * unambiguous regardless of how many chains exist. */
  const published = rows
    .filter(isLive)
    .find((row) => row.status === "published");
  if (published !== undefined) {
    await write(published.id, false);
    return;
  }
  /* Nothing published: the fallback paths (reuse a draft, revise a
   * superseded head) were designed for the single-chain world. They stay
   * sound only when the tenant's live rows belong to exactly ONE chain —
   * picking the first draft across chains could publish an unrelated
   * chain's work-in-progress as the live navigation. Genuine ambiguity
   * fails loudly; the operator uses the chain-aware builder instead. */
  const chainKeys = new Set(rows.filter(isLive).map((row) => row.key));
  if (chainKeys.size > 1) {
    throw new Error(
      "multiple live menu chains exist and none is published — publish or edit a chain explicitly in the menu builder",
    );
  }
  const chain = liveChain(rows, rows.filter(isLive)[0]?.key);
  if (chain.draft !== undefined) {
    await write(chain.draft.id, true);
    return;
  }
  const latest = chain.superseded[0];
  if (latest !== undefined) {
    const draft = await api.menuAction(latest.id, "revise");
    // Revise copies the source items verbatim — apply lands on them.
    await write(draft.id, true);
    return;
  }
  const created = await api.createMenu();
  await write(created.id, true);
}

/** "Save as draft" from a published/superseded record — overwrite the
 *  live draft when one exists, otherwise revise the source and PATCH
 *  the minted draft. Returns the draft detail for the panel to load. */
export async function persistToDraft(
  api: MenuWriteApi,
  rows: MenuVersionSummary[],
  items: MenuItemInput[],
  sourceId?: string,
): Promise<StudioMenuDefinition> {
  const chain = liveChain(rows);
  if (chain.draft !== undefined) {
    await api.patchMenu(chain.draft.id, items);
    return api.getMenu(chain.draft.id);
  }
  const source =
    sourceId !== undefined
      ? rows.filter(isLive).find((row) => row.id === sourceId)
      : (chain.published ?? chain.superseded[0]);
  if (source === undefined) throw new Error("no source version to revise");
  const draft = await api.menuAction(source.id, "revise");
  await api.patchMenu(draft.id, items);
  return api.getMenu(draft.id);
}

/** Cursor-walk `GET /studio/menus?view=all` once — the version chain is
 *  small but the helper never truncates silently. */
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
 *  `persistToPublished`. Callers run `session.refreshMenu()` after. */
export async function savePublishedMenuItems(
  apply: (items: MenuItemInput[]) => MenuItemInput[],
): Promise<void> {
  const rows = await fetchAllMenuVersions();
  await persistToPublished(studioMenuApi, rows, apply);
}
