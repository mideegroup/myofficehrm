import { describe, expect, it, vi } from "vitest";

import { appNavGroups } from "../../config/nav";
import { ConcurrentModificationApiError } from "../../services/api";
import type {
  MenuItemInput,
  MenuVersionSummary,
  StudioMenuDefinition,
} from "../../types/studio";
import {
  MenuEditingCopyOpenError,
  TENANT_KEY_PREFIX,
  artifactOf,
  bucketArtifacts,
  builtinNavIndex,
  builtinPosition,
  canMoveNode,
  detailItemsToInput,
  displayStatus,
  effectiveLabel,
  groupArtifacts,
  insertNode,
  isTenantMenuKey,
  itemsToTree,
  listOverrides,
  moveNode,
  openForEditing,
  patchApplying,
  persistToLiveNav,
  publishedArtifact,
  renameItem,
  renameTenantItem,
  resetItem,
  slugifyKey,
  treeToItems,
  type MenuTreeNode,
  type MenuWriteApi,
  type WithMenuLock,
} from "./menu-write-path";

const row = (
  id: string,
  status: string,
  extra: Partial<MenuVersionSummary> = {},
): MenuVersionSummary => ({
  id,
  key: "main-navigation",
  name: "Main navigation",
  version: Number(id.replace(/\D/g, "")) || 1,
  status,
  publishedAt: null,
  publishedBy: null,
  createdAt: "2025-01-01T00:00:00Z",
  updatedAt: "2025-01-01T00:00:00Z",
  createdBy: null,
  deletedAt: null,
  purgedAt: null,
  rowversion: 1,
  ...extra,
});

const item = (over: Partial<MenuItemInput> = {}): MenuItemInput => ({
  key: "custom-page",
  label: "Custom page",
  position: 1,
  parentKey: null,
  routeId: "custom-page",
  ...over,
});

describe("groupArtifacts / bucketArtifacts / displayStatus", () => {
  const canonical = row("c1", "published");
  const workspace = row("w1", "published", {
    isWorkspace: true,
    canonicalId: "c1",
    baseVersion: 3,
  });

  it("pairs a workspace row with its canonical artifact", () => {
    const artifacts = groupArtifacts([workspace, canonical]);
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.canonical.id).toBe("c1");
    expect(artifacts[0]?.workspace?.id).toBe("w1");
  });

  it("never treats a workspace row as its own artifact", () => {
    const artifacts = groupArtifacts([workspace]);
    expect(artifacts).toHaveLength(0);
  });

  it("buckets by the canonical row's visibility — the workspace inherits it", () => {
    const archivedCanonical = row("c2", "draft", { deletedAt: "t" });
    const artifacts = groupArtifacts([canonical, workspace, archivedCanonical]);
    expect(
      bucketArtifacts(artifacts, "active").map((a) => a.canonical.id),
    ).toEqual(["c1"]);
    expect(
      bucketArtifacts(artifacts, "archived").map((a) => a.canonical.id),
    ).toEqual(["c2"]);
    expect(bucketArtifacts(artifacts, "all")).toHaveLength(2);
  });

  it("suspends visibility into displayStatus — superseded is gone", () => {
    expect(displayStatus(row("x", "draft"))).toBe("Draft");
    expect(displayStatus(row("x", "published"))).toBe("Published");
    expect(displayStatus(row("x", "suspended"))).toBe("Suspended");
    expect(displayStatus(row("x", "published", { deletedAt: "t" }))).toBe(
      "Archived",
    );
    expect(
      displayStatus(row("x", "published", { deletedAt: "t", purgedAt: "t" })),
    ).toBe("Purged");
  });

  it("resolves artifactOf from either row id", () => {
    const artifacts = groupArtifacts([canonical, workspace]);
    expect(artifactOf(artifacts, "c1")?.canonical.id).toBe("c1");
    expect(artifactOf(artifacts, "w1")?.canonical.id).toBe("c1");
    expect(artifactOf(artifacts, "nope")).toBeUndefined();
  });
});

describe("openForEditing", () => {
  const api = (canonical: { status: string; workspaceId: string | null }) => ({
    getMenu: vi.fn(async (id: string) =>
      id === "menu"
        ? ({ id, ...canonical } as unknown as StudioMenuDefinition)
        : ({ id } as unknown as StudioMenuDefinition),
    ),
    editMenu: vi.fn(
      async () => ({ id: "minted" }) as unknown as StudioMenuDefinition,
    ),
  });

  it("continues the existing editing copy instead of opening another", async () => {
    const calls = api({ status: "published", workspaceId: "copy" });
    expect((await openForEditing(calls, "menu")).id).toBe("copy");
    expect(calls.editMenu).not.toHaveBeenCalled();
  });

  it.each(["published", "suspended"])(
    "opens a copy of a %s menu that has none",
    async (status) => {
      const calls = api({ status, workspaceId: null });
      expect((await openForEditing(calls, "menu")).id).toBe("minted");
      expect(calls.editMenu).toHaveBeenCalledWith("menu");
    },
  );

  it("edits a never-published menu in place", async () => {
    const calls = api({ status: "draft", workspaceId: null });
    expect((await openForEditing(calls, "menu")).id).toBe("menu");
    expect(calls.editMenu).not.toHaveBeenCalled();
  });
});

describe("publishedArtifact", () => {
  it("finds the live published singleton only", () => {
    const artifacts = groupArtifacts([
      row("c1", "published"),
      row("c2", "suspended"),
      row("c3", "published", { deletedAt: "t" }),
    ]);
    expect(publishedArtifact(artifacts)?.canonical.id).toBe("c1");
  });

  it("returns undefined when nothing live is published", () => {
    expect(
      publishedArtifact(groupArtifacts([row("c1", "draft")])),
    ).toBeUndefined();
  });
});

describe("builtin index", () => {
  it("exposes 1-based sibling positions for roots and children", () => {
    const index = builtinNavIndex();
    const group = appNavGroups.find((g) =>
      g.items.some((i) => i.children?.some((c) => c.key === "employee")),
    );
    expect(group).toBeDefined();
    const parent = group!.items.find((i) =>
      i.children?.some((c) => c.key === "employee"),
    )!;
    const parentPos = group!.items.indexOf(parent) + 1;
    const childPos =
      parent.children!.findIndex((c) => c.key === "employee") + 1;
    expect(index.get(parent.key!)?.position).toBe(parentPos);
    expect(index.get("employee")?.position).toBe(childPos);
    expect(index.get("employee")?.parentLabel).toBe(parent.label);
    expect(builtinPosition("employee")).toBe(childPos);
    expect(builtinPosition("no-such-key")).toBeUndefined();
  });
});

describe("listOverrides / effectiveLabel", () => {
  it("returns only builtin rows whose label differs", () => {
    const overrides = listOverrides([
      item({ key: "employee", label: "My Team", position: 2 }),
      item({ key: "employee-settings", label: "Employee Settings" }),
      item({ key: "dashboard", label: "Dashboard" }),
    ]);
    expect(overrides).toHaveLength(1);
    expect(overrides[0]).toMatchObject({
      key: "employee",
      customName: "My Team",
      originalName: builtinNavIndex().get("employee")!.defaultLabel,
    });
  });

  it("falls back to the builtin default, then the key", () => {
    expect(effectiveLabel("employee", undefined)).toBe(
      builtinNavIndex().get("employee")!.defaultLabel,
    );
    expect(effectiveLabel("employee", "Mine")).toBe("Mine");
    expect(effectiveLabel("zz-missing", undefined)).toBe("zz-missing");
  });
});

describe("renameItem / renameTenantItem / resetItem", () => {
  it("edits an existing row in place", () => {
    const next = renameItem(
      [item({ key: "employee", label: "My Team" })],
      "employee",
      "The Crew",
    );
    expect(next).toHaveLength(1);
    expect(next[0]?.label).toBe("The Crew");
  });

  it("synthesizes a rename-only override with builtinPosition for builtin keys", () => {
    const next = renameItem([], "employee", "My Team");
    expect(next).toHaveLength(1);
    expect(next[0]).toEqual({
      key: "employee",
      label: "My Team",
      position: builtinPosition("employee"),
      parentKey: null,
    });
  });

  it("is a no-op for unknown keys", () => {
    expect(renameItem([], "not-a-key", "X")).toEqual([]);
    expect(renameTenantItem([item()], "missing", "Y")).toHaveLength(1);
  });

  it("drops a pure rename row on reset", () => {
    const items = renameItem([], "employee", "My Team");
    expect(resetItem(items, "employee")).toEqual([]);
  });

  it("keeps the row with the default label when other overrides exist", () => {
    const items = renameItem([], "employee", "My Team").map((r) => ({
      ...r,
      badge: { kind: "count", source: "unreadNotifications" },
    }));
    const next = resetItem(items, "employee");
    expect(next).toHaveLength(1);
    expect(next[0]?.label).toBe(
      builtinNavIndex().get("employee")!.defaultLabel,
    );
    expect(next[0]?.badge).toEqual({
      kind: "count",
      source: "unreadNotifications",
    });
  });

  it("keeps a rename row that has children", () => {
    const items = [
      ...renameItem([], "employee", "My Team"),
      item({ key: "kid", parentKey: "employee", position: 1 }),
    ];
    const next = resetItem(items, "employee");
    expect(next.find((r) => r.key === "employee")?.label).toBe(
      builtinNavIndex().get("employee")!.defaultLabel,
    );
  });
});

describe("slugifyKey", () => {
  it("prefixes every generated key, so a label naming a builtin group is safe", () => {
    const used = new Set(builtinNavIndex().keys());
    expect(slugifyKey("HR", used)).toBe("custom-menu-hr");
    expect(slugifyKey("Payroll", used)).toBe("custom-menu-payroll");
    expect(slugifyKey("My Page!", used)).toBe("custom-menu-my-page");
    expect(slugifyKey("123 numbers", used)).toBe("custom-menu-123-numbers");
  });

  it("suffixes collisions from -1 upwards", () => {
    const used = new Set<string>();
    const keys = Array.from({ length: 4 }, () => {
      const key = slugifyKey("HR", used);
      used.add(key);
      return key;
    });
    expect(keys).toEqual([
      "custom-menu-hr",
      "custom-menu-hr-1",
      "custom-menu-hr-2",
      "custom-menu-hr-3",
    ]);
  });

  it("falls back to custom-menu-item for labels with no ASCII slug", () => {
    for (const label of ["", "   ", "!!!", "වැටුප්"])
      expect(slugifyKey(label, new Set())).toBe("custom-menu-item");
    expect(slugifyKey("!!!", new Set(["custom-menu-item"]))).toBe(
      "custom-menu-item-1",
    );
  });

  it("keeps long labels inside the 64-char key limit, suffix included", () => {
    const base = slugifyKey("x".repeat(200), new Set());
    const next = slugifyKey("x".repeat(200), new Set([base]));
    expect(next).toBe(`${base}-1`);
    expect(isTenantMenuKey(base) && isTenantMenuKey(next)).toBe(true);
  });

  it("no code-owned group or item key uses the reserved prefix", () => {
    const codeKeys = [
      ...appNavGroups.map((group) => group.key ?? ""),
      ...builtinNavIndex().keys(),
    ];
    expect(codeKeys.filter((key) => key.startsWith(TENANT_KEY_PREFIX))).toEqual(
      [],
    );
  });
});

describe("isTenantMenuKey", () => {
  it("accepts prefixed kebab-case keys only", () => {
    expect(isTenantMenuKey("custom-menu-hr-1")).toBe(true);
    for (const key of [
      "hr",
      "my-page",
      "custom-menu-",
      "custom-menu--x",
      "custom-menu-HR",
      `custom-menu-${"x".repeat(53)}`,
    ])
      expect(isTenantMenuKey(key)).toBe(false);
  });
});

describe("itemsToTree / treeToItems", () => {
  it("round-trips a two-level structure with recomputed positions", () => {
    const items: MenuItemInput[] = [
      item({ key: "child-b", parentKey: "root", position: 7 }),
      item({ key: "root", position: 5, label: "Root" }),
      item({ key: "child-a", parentKey: "root", position: 3 }),
    ];
    const tree = itemsToTree(items);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.key).toBe("root");
    expect(tree[0]?.children.map((n) => n.key)).toEqual(["child-a", "child-b"]);
    const back = treeToItems(tree);
    const byKey = new Map(back.map((i) => [i.key, i]));
    expect(byKey.get("root")?.position).toBe(1);
    expect(byKey.get("child-a")?.position).toBe(1);
    expect(byKey.get("child-a")?.parentKey).toBe("root");
    expect(byKey.get("child-b")?.position).toBe(2);
  });

  it("collapses dangling parents to root and skips duplicate keys", () => {
    const tree = itemsToTree([
      item({ key: "a", parentKey: "ghost" }),
      item({ key: "a", position: 2 }),
    ]);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.key).toBe("a");
  });

  it("omits code-owned fields on builtin key-matched rows", () => {
    const tree = itemsToTree(renameItem([], "employee", "My Team"));
    const back = treeToItems(tree);
    expect(back[0]).toEqual({
      key: "employee",
      label: "My Team",
      position: builtinPosition("employee"),
      parentKey: null,
    });
  });

  it("keeps builtin-keyed rows on their stored group position", () => {
    const tree = itemsToTree([
      item({ key: "page-a", position: 1 }),
      item({ key: "page-b", position: 2 }),
      item({
        key: "employee",
        label: "My Team",
        position: 1,
        routeId: undefined,
      }),
    ]);
    const back = treeToItems(tree);
    const byKey = new Map(back.map((i) => [i.key, i]));
    // Tenant roots recompute among tenant roots only…
    expect(byKey.get("page-a")?.position).toBe(1);
    expect(byKey.get("page-b")?.position).toBe(2);
    // …but builtin rows keep their in-group index — emitting the flat
    // index would silently reorder them in the resolved nav.
    expect(byKey.get("employee")?.position).toBe(1);
  });

  it("numbers tenant rows densely even when builtin rows sit between them", () => {
    const node = (key: string, position: number): MenuTreeNode => ({
      key,
      label: key,
      position,
      children: [],
    });
    const back = treeToItems([
      node("people", 4),
      node("page-a", 9),
      node("dashboard", 1),
      node("page-b", 9),
    ]);
    expect(back.map((i) => [i.key, i.position])).toEqual([
      ["people", 4],
      ["page-a", 1],
      ["dashboard", 1],
      ["page-b", 2],
    ]);
  });

  it("orders each level tenant rows first, then builtin rows, by position with ties in incoming order", () => {
    const tree = itemsToTree([
      item({ key: "last", position: 3 }),
      item({ key: "people", position: 1 }),
      item({ key: "dashboard", position: 1 }),
      item({ key: "zeta", position: 2 }),
      item({ key: "beta", position: 2 }),
    ]);
    expect(tree.map((n) => n.key)).toEqual([
      "zeta",
      "beta",
      "last",
      "people",
      "dashboard",
    ]);
  });

  it("an unrelated edit never swaps tied siblings out of the server's order", () => {
    /* `en_US.utf8` sorts `abc-a` before `ab-z`; JavaScript string order is
     * the reverse. Live nav shows the server's order. */
    const served = [
      item({ key: "abc-a", position: 1 }),
      item({ key: "ab-z", position: 1 }),
      item({ key: "other", label: "Other", position: 2 }),
      item({ key: "kid-abc-a", parentKey: "other", position: 1 }),
      item({ key: "kid-ab-z", parentKey: "other", position: 1 }),
    ];
    const saved = treeToItems(
      itemsToTree(renameTenantItem(served, "other", "Renamed")),
    );
    expect(saved.map((i) => [i.key, i.position])).toEqual([
      ["abc-a", 1],
      ["ab-z", 2],
      ["other", 3],
      ["kid-abc-a", 1],
      ["kid-ab-z", 2],
    ]);
  });
});

describe("reordering survives a save + reload", () => {
  /* The stored rows of the reported menu: `people` is an override row
   * pinned to its in-group position, tied with the first tenant root. */
  const stored = [
    item({ key: "hr-menu", label: "HR-Menu", position: 1 }),
    item({ key: "people", label: "People", position: 1 }),
    item({ key: "payroll-custom", label: "Payroll-Custom-2", position: 2 }),
    item({ key: "kid-a", parentKey: "people", position: 1 }),
    item({ key: "kid-b", parentKey: "people", position: 2 }),
  ];
  const keys = (tree: MenuTreeNode[]) => tree.map((n) => n.key);
  /** The server hands rows back ordered by (position, key). */
  const reload = (tree: MenuTreeNode[]) =>
    itemsToTree(
      treeToItems(tree).sort(
        (a, b) => a.position - b.position || a.key.localeCompare(b.key),
      ),
    );

  it("never shows a tenant row behind a builtin override it cannot pass", () => {
    expect(keys(itemsToTree(stored))).toEqual([
      "hr-menu",
      "payroll-custom",
      "people",
    ]);
  });

  it("every enabled move changes the payload and reloads as arranged", () => {
    const tree = itemsToTree(stored);
    const moved = moveNode(tree, "payroll-custom", -1);
    expect(keys(moved)).toEqual(["payroll-custom", "hr-menu", "people"]);
    expect(keys(reload(moved))).toEqual(keys(moved));
    const position = (t: MenuTreeNode[], key: string) =>
      treeToItems(t).find((row) => row.key === key)?.position;
    expect(position(moved, "payroll-custom")).toBe(1);
    expect(position(moved, "hr-menu")).toBe(2);
    expect(position(moved, "people")).toBe(1);
  });

  it("children of a builtin override reorder and reload as arranged", () => {
    const moved = moveNode(itemsToTree(stored), "kid-b", -1);
    expect(keys(reload(moved)[2]!.children)).toEqual(["kid-b", "kid-a"]);
  });

  it("refuses moves across the tenant/builtin boundary and off the ends", () => {
    const tree = itemsToTree(stored);
    expect(canMoveNode(tree, 0, -1)).toBe(false);
    expect(canMoveNode(tree, 0, 1)).toBe(true);
    expect(canMoveNode(tree, 1, 1)).toBe(false);
    expect(canMoveNode(tree, 2, -1)).toBe(false);
    expect(keys(moveNode(tree, "payroll-custom", 1))).toEqual(keys(tree));
  });

  it("a new item lands where the reload puts it — ahead of builtin rows", () => {
    const node = { label: "New", position: 0, children: [] };
    const tree = insertNode(
      insertNode(
        itemsToTree(stored),
        { ...node, key: "custom-menu-new" },
        null,
      ),
      { ...node, key: "recruitment", position: 2 },
      null,
    );
    expect(keys(tree)).toEqual([
      "hr-menu",
      "payroll-custom",
      "custom-menu-new",
      "people",
      "recruitment",
    ]);
    expect(keys(reload(tree))).toEqual(keys(tree));
  });
});

describe("detailItemsToInput", () => {
  it("maps parentItemId to parentKey", () => {
    const input = detailItemsToInput([
      {
        id: "r1",
        key: "parent",
        label: "Parent",
        icon: "users",
        position: 1,
        parentItemId: null,
        routeId: "parent",
        badge: null,
        requiredPermission: null,
        requiredModule: null,
      },
      {
        id: "r2",
        key: "kid",
        label: "Kid",
        icon: null,
        position: 1,
        parentItemId: "r1",
        routeId: "kid",
        badge: null,
        requiredPermission: "employee:read",
        requiredModule: "hr",
      },
    ]);
    expect(input[1]?.parentKey).toBe("parent");
    expect(input[0]?.parentKey).toBeNull();
  });
});

/* ── persistToLiveNav — the canonical+workspace write router ─────── */

describe("persistToLiveNav", () => {
  const detailRow = (key: string) => ({
    id: `id-${key}`,
    key,
    label: key,
    icon: null,
    position: 1,
    parentItemId: null,
    routeId: null,
    badge: null,
    requiredPermission: null,
    requiredModule: null,
  });

  /** A stubbed MenuWriteApi recording the call sequence; rows keyed by
   *  id answer getMenu with the configured items. */
  const stub = (itemsById: Record<string, ReturnType<typeof detailRow>[]>) => {
    const calls: string[] = [];
    const api: MenuWriteApi = {
      getMenu: async (id) => {
        calls.push(`get:${id}`);
        return {
          id,
          items: itemsById[id] ?? [],
        } as never;
      },
      createMenu: async () => {
        calls.push("create");
        return { id: "created", items: [] } as never;
      },
      patchMenu: async (id) => {
        calls.push(`patch:${id}`);
        return { id, rowversion: 7 } as never;
      },
      editMenu: async (id) => {
        calls.push(`edit:${id}`);
        return { id: `${id}-workspace`, items: itemsById[id] ?? [] } as never;
      },
      publishMenu: async (id, expectedRowversion) => {
        calls.push(`publish:${id}@${expectedRowversion}`);
        return { id } as never;
      },
    };
    return { api, calls };
  };

  const applyNoop = (items: MenuItemInput[]) => items;
  const lockFree: WithMenuLock = async (_, action) => {
    await action();
    return true;
  };
  const persist = (
    api: MenuWriteApi,
    rows: MenuVersionSummary[],
    apply: (items: MenuItemInput[]) => MenuItemInput[],
    withLock = lockFree,
  ) => persistToLiveNav(api, rows, apply, withLock);

  it.each([
    ["published", ["edit:m", "patch:m-workspace", "publish:m-workspace@7"]],
    ["draft", ["get:m", "patch:m", "publish:m@7"]],
    ["suspended", ["edit:m", "patch:m-workspace", "publish:m-workspace@7"]],
  ])(
    "holds the menu's lock from reading a %s menu until it is live",
    async (status, writes) => {
      const { api, calls } = stub({ m: [detailRow("x")] });
      const saved = await persist(
        api,
        [row("m", status)],
        applyNoop,
        async (id, action) => {
          calls.push(`lock:${id}`);
          await action();
          calls.push(`release:${id}`);
          return true;
        },
      );
      expect(saved).toBe(true);
      expect(calls).toEqual(["lock:m", ...writes, "release:m"]);
    },
  );

  it("touches nothing while someone else holds the lock", async () => {
    const { api, calls } = stub({ m: [detailRow("x")] });
    const saved = await persist(
      api,
      [row("m", "draft")],
      applyNoop,
      async () => false,
    );
    expect(saved).toBe(false);
    expect(calls).toEqual([]);
  });

  it("published without a workspace → checkout → patch copy → publish exactly that", async () => {
    const { api, calls } = stub({ pub: [detailRow("existing")] });
    await persist(api, [row("pub", "published")], applyNoop);
    expect(calls).toEqual([
      "edit:pub",
      "patch:pub-workspace",
      "publish:pub-workspace@7",
    ]);
  });

  it("published WITH a workspace → MenuEditingCopyOpenError, no writes", async () => {
    const { api, calls } = stub({});
    await expect(
      persist(
        api,
        [
          row("pub", "published"),
          row("ws", "published", { isWorkspace: true, canonicalId: "pub" }),
        ],
        applyNoop,
      ),
    ).rejects.toBeInstanceOf(MenuEditingCopyOpenError);
    expect(calls).toEqual([]);
  });

  it("nothing published + one live draft → patch canonical in place, then publish", async () => {
    const { api, calls } = stub({ draft: [detailRow("x")] });
    await persist(api, [row("draft", "draft")], applyNoop);
    expect(calls).toEqual(["get:draft", "patch:draft", "publish:draft@7"]);
  });

  it("nothing published + one live suspended → checkout → patch → publish", async () => {
    const { api, calls } = stub({ susp: [detailRow("x")] });
    await persist(api, [row("susp", "suspended")], applyNoop);
    expect(calls).toEqual([
      "edit:susp",
      "patch:susp-workspace",
      "publish:susp-workspace@7",
    ]);
  });

  it("multiple live artifacts and none published → loud ambiguity, no writes", async () => {
    const { api, calls } = stub({});
    await expect(
      persist(
        api,
        [
          row("d1", "draft", { key: "alpha" }),
          row("d2", "draft", { key: "beta" }),
        ],
        applyNoop,
      ),
    ).rejects.toThrow(/multiple live menu artifacts/);
    expect(calls).toEqual([]);
  });

  it("no artifacts at all → create → patch → publish bootstrap", async () => {
    const { api, calls } = stub({});
    await persist(api, [], applyNoop);
    expect(calls).toEqual([
      "create",
      "get:created",
      "patch:created",
      "publish:created@7",
    ]);
  });

  it("the apply callback receives the TARGET's own items", async () => {
    const { api } = stub({ pub: [detailRow("existing")] });
    let seen: MenuItemInput[] = [];
    await persist(api, [row("pub", "published")], (items) => {
      seen = items;
      return items;
    });
    expect(seen.map((i) => i.key)).toEqual(["existing"]);
  });
});

/* ── patchApplying — 02 §10.1 token + operation replay ─────────────── */

describe("patchApplying", () => {
  const item = (key: string, label = key) => ({
    id: `id-${key}`,
    key,
    label,
    icon: null,
    position: 1,
    parentItemId: null,
    routeId: null,
    badge: null,
    requiredPermission: null,
    requiredModule: null,
  });
  const detail = (rowversion: number, items: ReturnType<typeof item>[]) =>
    ({ id: "ws", rowversion, items }) as unknown as StudioMenuDefinition;
  const rename = (items: MenuItemInput[]) =>
    items.map((i) => (i.key === "a" ? { ...i, label: "Renamed" } : i));

  const recordingApi = (failFirst?: StudioMenuDefinition) => {
    const patches: { id: string; items: MenuItemInput[]; rv?: number }[] = [];
    const api = {
      patchMenu: async (
        id: string,
        items: MenuItemInput[],
        rv?: number,
      ): Promise<unknown> => {
        patches.push({ id, items, ...(rv === undefined ? {} : { rv }) });
        if (failFirst !== undefined && patches.length === 1) {
          throw new ConcurrentModificationApiError({
            code: "STUDIO_MENU_CONCURRENT_MODIFICATION",
            message: "stale",
            status: 409,
            current: failFirst,
          });
        }
        return undefined;
      },
    } as unknown as MenuWriteApi;
    return { api, patches };
  };

  it("sends the read row's rowversion as expectedRowversion", async () => {
    const { api, patches } = recordingApi();
    await patchApplying(api, detail(4, [item("a")]), rename);
    expect(patches).toHaveLength(1);
    expect(patches[0]?.rv).toBe(4);
    expect(patches[0]?.items[0]?.label).toBe("Renamed");
  });

  it("409 → re-applies the operation to `current` and retries once with its token", async () => {
    const current = detail(6, [item("a"), item("b", "Their item")]);
    const { api, patches } = recordingApi(current);
    await patchApplying(api, detail(4, [item("a")]), rename);
    expect(patches.map((p) => p.rv)).toEqual([4, 6]);
    // The other writer's item survives; my rename lands on top of it.
    expect(patches[1]?.items.map((i) => [i.key, i.label])).toEqual([
      ["a", "Renamed"],
      ["b", "Their item"],
    ]);
  });

  it("a non-conflict failure propagates without a retry", async () => {
    const api = {
      patchMenu: vi.fn().mockRejectedValue(new Error("boom")),
    } as unknown as MenuWriteApi;
    await expect(
      patchApplying(api, detail(1, [item("a")]), rename),
    ).rejects.toThrow("boom");
    expect(api.patchMenu).toHaveBeenCalledTimes(1);
  });

  it("a BARE conflict (no `current`) rethrows the original error and never issues a second PATCH", async () => {
    /* `02` §10.1 v0.14 — the caller lost read authorization mid-session:
     * there is no fresh record to re-apply the operation onto. A retry
     * would carry undefined id/token, and reading the missing record
     * must not mask the server's conflict message with a TypeError. */
    const bare = new ConcurrentModificationApiError({
      code: "STUDIO_MENU_CONCURRENT_MODIFICATION",
      message: "The record was modified by another user since it was loaded",
      status: 409,
      current: undefined,
    });
    const api = {
      patchMenu: vi.fn().mockRejectedValue(bare),
    } as unknown as MenuWriteApi;

    const failure = await patchApplying(
      api,
      detail(4, [item("a")]),
      rename,
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(failure).toBe(bare);
    expect((failure as Error).message).toBe(
      "The record was modified by another user since it was loaded",
    );
    expect(api.patchMenu).toHaveBeenCalledTimes(1);
  });
});
