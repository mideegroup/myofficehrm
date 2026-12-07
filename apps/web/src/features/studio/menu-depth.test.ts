import { describe, expect, it } from "vitest";

import { analyzeMenuDepth } from "./menu-depth";

describe("analyzeMenuDepth", () => {
  it("flags a child below the builtin depth-2 employee leaf", () => {
    const analysis = analyzeMenuDepth([
      { key: "employee", label: "Employees", position: 1 },
      {
        key: "employee-edit",
        label: "Employee edit",
        position: 1,
        parentKey: "employee",
        routeId: "employees",
      },
    ]);

    expect(analysis.issues).toEqual([
      {
        index: 1,
        key: "employee-edit",
        label: "Employee edit",
        parentKey: "employee",
      },
    ]);
    expect(analysis.rows.find((row) => row.key === "employee")?.leaf).toBe(
      true,
    );
  });

  it("keeps children below builtin depth-1 and tenant root rows valid", () => {
    const analysis = analyzeMenuDepth([
      { key: "people", label: "People", position: 1 },
      {
        key: "employee-directory",
        label: "Employee directory",
        position: 1,
        parentKey: "people",
        routeId: "employees",
      },
      {
        key: "quick-links",
        label: "Quick links",
        position: 2,
        routeId: "dashboard",
      },
      {
        key: "quick-leave",
        label: "Leave",
        position: 2,
        parentKey: "quick-links",
        routeId: "leave",
      },
    ]);

    expect(analysis.issues).toEqual([]);
    expect(analysis.rows.find((row) => row.key === "people")?.leaf).toBe(false);
    expect(analysis.rows.find((row) => row.key === "quick-links")?.leaf).toBe(
      false,
    );
    expect(analysis.rows.find((row) => row.key === "quick-leave")?.leaf).toBe(
      true,
    );
  });

  it("flags a child below another tenant child", () => {
    const analysis = analyzeMenuDepth([
      { key: "quick-links", label: "Quick links", routeId: "dashboard" },
      {
        key: "quick-leave",
        label: "Leave",
        parentKey: "quick-links",
        routeId: "leave",
      },
      {
        key: "quick-leave-new",
        label: "New leave",
        parentKey: "quick-leave",
        routeId: "leave-new",
      },
    ]);

    expect(analysis.issues.map((issue) => issue.key)).toEqual([
      "quick-leave-new",
    ]);
  });

  it("ignores malformed rows and dangling parents for leaf diagnostics", () => {
    const analysis = analyzeMenuDepth([
      "not-a-row",
      {
        key: "orphan",
        label: "Orphan",
        parentKey: "missing-parent",
        routeId: "dashboard",
      },
    ]);

    expect(analysis.rows.map((row) => row.key)).toEqual(["orphan"]);
    expect(analysis.issues).toEqual([]);
  });
});
