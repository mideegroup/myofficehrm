import { describe, expect, it } from "vitest";

import { normalizeMenuMergeItems } from "./studio-menu-merge.js";

type InputItem = { key: string } & Record<string, unknown>;

function normalize(items: readonly InputItem[]) {
  return normalizeMenuMergeItems(items, (index) => `items[${index}]`);
}

function depthIssues(items: readonly InputItem[]) {
  return normalize(items).issues.filter((issue) => issue.code === "menu-depth");
}

describe("normalizeMenuMergeItems merged depth validation", () => {
  it("rejects a routed child below the builtin depth-2 employee leaf", () => {
    const issues = depthIssues([
      { key: "employee", label: "Employees", position: 1 },
      {
        key: "employee-edit",
        label: "Employee edit",
        position: 1,
        parentKey: "employee",
        routeId: "employees",
      },
    ]);

    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("items[1].parentKey");
    expect(issues[0]?.message).toContain('Menu item "employee-edit"');
    expect(issues[0]?.message).toContain('label "Employee edit"');
    expect(issues[0]?.message).toContain(
      "items at that level are pages/destinations and cannot have children",
    );
  });

  it("allows a routed child below a key-matched builtin depth-1 item", () => {
    const issues = depthIssues([
      { key: "people", label: "People", position: 1 },
      {
        key: "employee-directory",
        label: "Employee directory",
        position: 1,
        parentKey: "people",
        routeId: "employees",
      },
    ]);

    expect(issues).toEqual([]);
  });

  it("allows a routed child below a new tenant root item", () => {
    const issues = depthIssues([
      {
        key: "quick-links",
        label: "Quick links",
        position: 1,
        routeId: "dashboard",
      },
      {
        key: "quick-leave",
        label: "Leave",
        position: 1,
        parentKey: "quick-links",
        routeId: "leave",
      },
    ]);

    expect(issues).toEqual([]);
  });

  it("rejects a child below another tenant child", () => {
    const issues = depthIssues([
      {
        key: "quick-links",
        label: "Quick links",
        position: 1,
        routeId: "dashboard",
      },
      {
        key: "quick-leave",
        label: "Leave",
        position: 1,
        parentKey: "quick-links",
        routeId: "leave",
      },
      {
        key: "quick-leave-new",
        label: "New leave",
        position: 1,
        parentKey: "quick-leave",
        routeId: "leave-new",
      },
    ]);

    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("items[2].parentKey");
    expect(issues[0]?.message).toContain('Menu item "quick-leave-new"');
  });

  it("does not duplicate depth noise for a dangling parent reference", () => {
    const issues = depthIssues([
      {
        key: "orphan",
        label: "Orphan",
        position: 1,
        parentKey: "missing-parent",
        routeId: "dashboard",
      },
    ]);

    expect(issues).toEqual([]);
  });
});

describe("normalizeMenuMergeItems tenant route rule", () => {
  const routeIssues = (items: readonly InputItem[]) =>
    normalize(items).issues.filter((issue) => issue.path.endsWith(".routeId"));

  it("allows a routeless tenant root as a group header", () => {
    expect(
      routeIssues([
        { key: "quick-links", label: "Quick Links", position: 1 },
        {
          key: "ql-dashboard",
          label: "Dashboard",
          position: 1,
          parentKey: "quick-links",
          routeId: "dashboard",
        },
      ]),
    ).toEqual([]);
  });

  it("allows a routeless tenant root with no children — it drops at render", () => {
    expect(
      routeIssues([{ key: "empty-group", label: "Empty", position: 1 }]),
    ).toEqual([]);
  });

  it("rejects a routeless tenant child — children are leaves", () => {
    const issues = routeIssues([
      { key: "quick-links", label: "Quick Links", position: 1 },
      {
        key: "ql-child",
        label: "Child",
        position: 1,
        parentKey: "quick-links",
      },
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("items[1].routeId");
    expect(issues[0]?.message).toContain("tenant child");
  });
});
