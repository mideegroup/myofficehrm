import { describe, expect, it } from "vitest";

import { appNavGroups } from "../../config/nav";
import type { MenuItemInput, MenuVersionSummary } from "../../types/studio";
import {
  applyMergeServerValues,
  bucketByView,
  builtinNavIndex,
  builtinPosition,
  detailItemsToInput,
  displayStatus,
  effectiveLabel,
  itemsToTree,
  liveChain,
  listOverrides,
  mergeMenuItems,
  persistToDraft,
  persistToPublished,
  renameItem,
  renameTenantItem,
  resetItem,
  slugifyKey,
  treeToItems,
  type MenuWriteApi,
} from "./menu-write-path";

const row = (
  id: string,
  status: string,
  extra: Partial<MenuVersionSummary> = {},
): MenuVersionSummary => ({
  id,
  key: "main-nav",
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

describe("bucketByView / displayStatus", () => {
  const rows = [
    row("v1", "draft"),
    row("v2", "published"),
    row("v3", "superseded"),
    row("v4", "draft", { deletedAt: "2025-02-01T00:00:00Z" }),
    row("v5", "draft", {
      deletedAt: "2025-02-01T00:00:00Z",
      purgedAt: "2025-03-01T00:00:00Z",
    }),
  ];

  it("buckets active = live draft+published, superseded live-only, archived by deletedAt", () => {
    expect(bucketByView(rows, "active").map((r) => r.id)).toEqual(["v1", "v2"]);
    expect(bucketByView(rows, "superseded").map((r) => r.id)).toEqual(["v3"]);
    expect(bucketByView(rows, "archived").map((r) => r.id)).toEqual(["v4"]);
    expect(bucketByView(rows, "all")).toHaveLength(5);
  });

  it("lets visibility win over lifecycle status in displayStatus", () => {
    expect(displayStatus(row("x", "draft"))).toBe("Draft");
    expect(displayStatus(row("x", "published"))).toBe("Published");
    expect(displayStatus(row("x", "superseded"))).toBe("Superseded");
    expect(displayStatus(row("x", "published", { deletedAt: "t" }))).toBe(
      "Archived",
    );
    expect(
      displayStatus(row("x", "published", { deletedAt: "t", purgedAt: "t" })),
    ).toBe("Purged");
  });
});

describe("liveChain", () => {
  it("excludes archived/purged and sorts superseded newest-first", () => {
    const chain = liveChain([
      row("v1", "draft"),
      row("v2", "published"),
      row("v3", "superseded"),
      row("v4", "superseded"),
      row("v9", "superseded", { deletedAt: "t" }),
    ]);
    expect(chain.draft?.id).toBe("v1");
    expect(chain.published?.id).toBe("v2");
    expect(chain.superseded.map((r) => r.id)).toEqual(["v4", "v3"]);
  });

  it("scopes routing rows to the requested chain key", () => {
    const chain = liveChain(
      [
        row("v1", "draft", { key: "main-navigation" }),
        row("v2", "draft", { key: "operations" }),
        row("v3", "published", { key: "operations" }),
      ],
      "operations",
    );
    expect(chain.draft?.id).toBe("v2");
    expect(chain.published?.id).toBe("v3");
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
  it("kebab-cases, forces a leading letter, suffixes collisions", () => {
    const used = new Set(["my-page", "my-page-2", "item"]);
    expect(slugifyKey("My Page!", new Set())).toBe("my-page");
    expect(slugifyKey("My Page!", used)).toBe("my-page-3");
    expect(slugifyKey("123 numbers", new Set())).toBe("item-123-numbers");
    expect(slugifyKey("!!!", new Set())).toBe("item");
    expect(slugifyKey("!!!", used)).toBe("item-2");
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
    // Tenant roots recompute against the flat root list…
    expect(byKey.get("page-a")?.position).toBe(1);
    expect(byKey.get("page-b")?.position).toBe(3);
    // …but builtin rows keep their in-group index — emitting the flat
    // index would silently reorder them in the resolved nav.
    expect(byKey.get("employee")?.position).toBe(1);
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

describe("persistToPublished", () => {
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
  const stub = () => {
    const calls: string[] = [];
    let lastPatched: unknown;
    const api: MenuWriteApi = {
      getMenu: async (id) => {
        calls.push(`get:${id}`);
        return { id, items: [detailRow("saved")] } as never;
      },
      createMenu: async () => {
        calls.push("create");
        return { id: "new" } as never;
      },
      patchMenu: async (id, items) => {
        calls.push(`patch:${id}`);
        lastPatched = items;
      },
      menuAction: async (id, action) => {
        calls.push(`${action}:${id}`);
        return { id: action === "revise" ? "rev" : id } as never;
      },
    };
    return { api, calls, patched: () => lastPatched };
  };
  const append = (items: MenuItemInput[]) => [...items, item()];

  it("PATCHes published in place when it exists (ignores a coexisting draft)", async () => {
    const { api, calls } = stub();
    await persistToPublished(
      api,
      [row("d", "draft"), row("p", "published")],
      append,
    );
    expect(calls).toEqual(["get:p", "patch:p"]);
  });

  it("patches the draft then publishes when draft-only", async () => {
    const { api, calls } = stub();
    await persistToPublished(api, [row("d", "draft")], append);
    expect(calls).toEqual(["get:d", "patch:d", "publish:d"]);
  });

  it("applies the operation to the target's own items", async () => {
    const { api, patched } = stub();
    await persistToPublished(api, [row("d", "draft")], append);
    // The draft's saved row survives — the op merges, never replaces.
    expect(patched()).toHaveLength(2);
    expect((patched() as MenuItemInput[])[0]?.key).toBe("saved");
  });

  it("revises the latest superseded then publishes when nothing live publishes", async () => {
    const { api, calls } = stub();
    await persistToPublished(
      api,
      [row("v1", "superseded"), row("v2", "superseded")],
      append,
    );
    expect(calls).toEqual(["revise:v2", "get:rev", "patch:rev", "publish:rev"]);
  });

  it("creates → patches → publishes when no chain exists", async () => {
    const { api, calls } = stub();
    await persistToPublished(api, [], append);
    expect(calls).toEqual(["create", "get:new", "patch:new", "publish:new"]);
  });

  it("targets the tenant-wide published row even when other chains have drafts", async () => {
    const { api, calls } = stub();
    await persistToPublished(
      api,
      [
        row("d", "draft", { key: "operations" }),
        row("p", "published", { key: "main-navigation" }),
      ],
      append,
    );
    expect(calls).toEqual(["get:p", "patch:p"]);
  });

  it("reuses the draft when exactly one chain has live rows", async () => {
    const { api, calls } = stub();
    await persistToPublished(
      api,
      [
        row("d", "draft", { key: "operations" }),
        row("x", "superseded", { key: "operations", deletedAt: "t" }),
      ],
      append,
    );
    expect(calls).toEqual(["get:d", "patch:d", "publish:d"]);
  });

  it("refuses to guess a chain when several chains have live rows and none is published", async () => {
    const { api, calls } = stub();
    await expect(
      persistToPublished(
        api,
        [
          row("d1", "draft", { key: "operations" }),
          row("d2", "draft", { key: "people" }),
        ],
        append,
      ),
    ).rejects.toThrow(/multiple live menu chains/);
    expect(calls).toEqual([]);
  });
});

describe("persistToDraft", () => {
  it("overwrites an existing draft in place", async () => {
    const calls: string[] = [];
    const api: MenuWriteApi = {
      getMenu: async (id) => ({ id, kind: "menu" }) as never,
      createMenu: async () => ({}) as never,
      patchMenu: async (id) => {
        calls.push(`patch:${id}`);
      },
      menuAction: async (id, action) => {
        calls.push(`${action}:${id}`);
        return { id: "rev" } as never;
      },
    };
    const draft = await persistToDraft(
      api,
      [row("d", "draft"), row("p", "published")],
      [item()],
      "p",
    );
    expect(calls).toEqual(["patch:d"]);
    expect(draft).toMatchObject({ id: "d" });
  });

  it("revises the source when no draft exists", async () => {
    const calls: string[] = [];
    const api: MenuWriteApi = {
      getMenu: async (id) => ({ id }) as never,
      createMenu: async () => ({}) as never,
      patchMenu: async (id) => {
        calls.push(`patch:${id}`);
      },
      menuAction: async (id, action) => {
        calls.push(`${action}:${id}`);
        return { id: "rev" } as never;
      },
    };
    await persistToDraft(api, [row("p", "published")], [item()], "p");
    expect(calls).toEqual(["revise:p", "patch:rev"]);
  });
});

describe("mergeMenuItems", () => {
  it("lands a saved rename alongside an unrelated local add", () => {
    const base = [item({ key: "employee", label: "Employees" })];
    const server = [item({ key: "employee", label: "My Team" })];
    const local = [
      item({ key: "employee", label: "Employees" }),
      item({ key: "new-child", parentKey: "employee", position: 1 }),
    ];
    const { merged, conflicts } = mergeMenuItems(base, server, local);
    const byKey = new Map(merged.map((i) => [i.key, i]));
    expect(conflicts).toEqual([]);
    expect(byKey.get("employee")?.label).toBe("My Team");
    expect(byKey.get("new-child")?.label).toBe("Custom page");
  });

  it("reports divergent same-field edits and keeps local provisionally", () => {
    const base = [item({ key: "employee", label: "Employees" })];
    const server = [item({ key: "employee", label: "My Team" })];
    const local = [item({ key: "employee", label: "Crew" })];
    const { merged, conflicts } = mergeMenuItems(base, server, local);
    expect(merged[0]?.label).toBe("Crew");
    expect(conflicts).toEqual([
      { key: "employee", field: "label", server: "My Team", local: "Crew" },
    ]);
  });

  it("takes the saved value for a field only the server changed, even on a locally edited row", () => {
    const base = [item({ key: "employee", label: "Employees", icon: "users" })];
    const server = [item({ key: "employee", label: "My Team", icon: "users" })];
    const local = [item({ key: "employee", label: "Employees", icon: "star" })];
    const { merged, conflicts } = mergeMenuItems(base, server, local);
    expect(conflicts).toEqual([]);
    expect(merged[0]).toMatchObject({ label: "My Team", icon: "star" });
  });

  it("drops a server-removed row the local copy did not edit", () => {
    const base = [item({ key: "a" }), item({ key: "b" })];
    const server = [item({ key: "a" })];
    const local = [item({ key: "a" }), item({ key: "b" })];
    const { merged, conflicts } = mergeMenuItems(base, server, local);
    expect(merged.map((i) => i.key)).toEqual(["a"]);
    expect(conflicts).toEqual([]);
  });

  it("conflicts when the server removed a locally edited row", () => {
    const base = [item({ key: "a" }), item({ key: "b" })];
    const server = [item({ key: "a" })];
    const local = [item({ key: "a" }), item({ key: "b", label: "Edited" })];
    const { merged, conflicts } = mergeMenuItems(base, server, local);
    expect(merged.map((i) => i.key)).toEqual(["a", "b"]);
    expect(conflicts).toEqual([
      {
        key: "b",
        field: "(item)",
        server: undefined,
        local: expect.objectContaining({ label: "Edited" }),
      },
    ]);
  });

  it("keeps a server-added row and conflicts a locally removed row the server edited", () => {
    const base = [item({ key: "a" })];
    const server = [
      item({ key: "a", label: "Renamed" }),
      item({ key: "s-new" }),
    ];
    const local: MenuItemInput[] = [];
    const { merged, conflicts } = mergeMenuItems(base, server, local);
    expect(merged.map((i) => i.key)).toEqual(["s-new"]);
    expect(conflicts).toEqual([
      {
        key: "a",
        field: "(item)",
        server: expect.objectContaining({ label: "Renamed" }),
        local: undefined,
      },
    ]);
  });

  it("restores a default builtin anchor when a dropped override still parents merged children", () => {
    /* Rename saved → unsaved child added → the labels tab resets the
     * name (resetItem deletes the rename-only row server-side). The
     * merge drops the unchanged parent row but the child still
     * references it — restore a builtin-default anchor so the child
     * stays nested instead of promoting to the root on the next
     * itemsToTree, and so the saved parentItemId still resolves. */
    const base = [item({ key: "people", label: "Team" })];
    const server: MenuItemInput[] = [];
    const local = [
      item({ key: "people", label: "Team" }),
      item({
        key: "leave-shortcut",
        label: "Leave",
        parentKey: "people",
        position: 1,
        routeId: "leave",
      }),
    ];
    const { merged, conflicts } = mergeMenuItems(base, server, local);
    const byKey = new Map(merged.map((i) => [i.key, i]));
    expect(conflicts).toEqual([]);
    expect(byKey.get("people")).toMatchObject({
      label: builtinNavIndex().get("people")!.defaultLabel,
      parentKey: null,
      position: builtinNavIndex().get("people")!.position,
    });
    expect(byKey.get("leave-shortcut")?.parentKey).toBe("people");
    /* Tree shape: the shortcut nests under the restored anchor, not
     * promoted to a root sibling. */
    const tree = itemsToTree(merged);
    expect(tree.map((node) => node.key)).toEqual(["people"]);
    expect(tree[0]?.children.map((node) => node.key)).toEqual([
      "leave-shortcut",
    ]);
  });

  it("leaves orphan promotion for parents that are not builtin", () => {
    const base = [item({ key: "tenant-parent" })];
    const server: MenuItemInput[] = [];
    const local = [
      item({
        key: "kid",
        parentKey: "tenant-parent",
        routeId: "leave",
      }),
    ];
    const { merged } = mergeMenuItems(base, server, local);
    expect(merged.map((i) => i.key)).toEqual(["kid"]);
    const tree = itemsToTree(merged);
    expect(tree.map((node) => node.key)).toEqual(["kid"]);
  });

  it("can combine individually valid parent edits into a cycle — merged rows need validation", () => {
    /* JSON moved B under A while a saved edit moved A under B —
     * different rows, no field conflict, but the merged parents form a
     * cycle. itemsToTree drops unreachable nodes, so an unvalidated
     * merge would silently delete BOTH links on publish (the panel
     * validates merged rows before they touch the tree). */
    const base = [item({ key: "a" }), item({ key: "b" })];
    const server = [item({ key: "a", parentKey: "b" }), item({ key: "b" })];
    const local = [item({ key: "a" }), item({ key: "b", parentKey: "a" })];
    const { merged, conflicts } = mergeMenuItems(base, server, local);
    expect(conflicts).toEqual([]);
    expect(itemsToTree(merged)).toEqual([]);
  });

  it("applyMergeServerValues resolves conflicts to the saved side", () => {
    const items = [
      item({ key: "employee", label: "Crew" }),
      item({ key: "b", label: "Edited" }),
      item({ key: "s-only" }),
    ];
    const resolved = applyMergeServerValues(items, [
      { key: "employee", field: "label", server: "My Team", local: "Crew" },
      {
        key: "b",
        field: "(item)",
        server: undefined,
        local: item({ key: "b", label: "Edited" }),
      },
    ]);
    const byKey = new Map(resolved.map((i) => [i.key, i]));
    expect(byKey.get("employee")?.label).toBe("My Team");
    expect(byKey.has("b")).toBe(false);
    expect(byKey.get("s-only")?.label).toBe("Custom page");
  });
});
