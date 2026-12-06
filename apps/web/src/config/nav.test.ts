import { describe, expect, it } from "vitest";

import {
  appNavGroups,
  findNavItem,
  moduleNavItems,
  type NavSession,
  navItemLandingTo,
  navItemMatchesPath,
  navItemVisible,
  pageTitleFor,
  visibleNavGroups,
} from "./nav";

const member: NavSession = {
  permissions: new Set(),
  features: {},
  modules: {},
};
const admin: NavSession = {
  permissions: new Set([
    "employee:read",
    "settings:write",
    "user:invite",
    "leave:read",
    "team:read",
    "workflow:read",
    "report:read",
    "studio:read",
  ]),
  features: {},
  modules: { leave: true, approvals: true, notifications: true },
};

describe("nav gating", () => {
  it("shows ungated entries and hides permission-gated entries", () => {
    const dashboard = appNavGroups[0]!.items[0]!;
    expect(navItemVisible(dashboard, member)).toBe(true);
    const people = findNavItem(appNavGroups, "people")!;
    const employees = people.children!.find((row) => row.key === "employee")!;
    expect(navItemVisible(employees, member)).toBe(false);
    expect(navItemVisible(employees, admin)).toBe(true);
  });

  it("fails closed on feature and module gates", () => {
    const icon = appNavGroups[0]!.items[0]!.icon;
    const item = { label: "X", icon, feature: "module:x", module: "x" };
    expect(navItemVisible(item, member)).toBe(false);
    expect(
      navItemVisible(item, {
        ...member,
        features: { "module:x": true },
        modules: { x: true },
      }),
    ).toBe(true);
  });

  it("filters children independently and drops empty containers", () => {
    const groups = visibleNavGroups(member);
    const people = findNavItem(groups, "people");
    expect(people).toBeDefined();
    expect(people?.children?.some((row) => row.key === "employee")).toBe(false);
    expect(people?.children?.some((row) => row.key === "clients")).toBe(true);
    expect(findNavItem(groups, "maintenance")).toBeUndefined();
    const labels = groups.flatMap((group) =>
      group.items.map((item) => item.label),
    );
    expect(labels).toContain("Dashboard");
    expect(labels).toContain("Time & Attendance");
    expect(labels).not.toContain("Notifications");
    expect(labels).not.toContain("Studio");
  });

  it("keeps shipped entries visible to the full session and resolves badges", () => {
    const groups = visibleNavGroups(admin, { unreadNotifications: 120 });
    for (const key of [
      "people",
      "recruitment",
      "onboarding",
      "termination",
      "leave",
      "attendance",
      "payroll",
      "admin-reports",
      "studio",
      "security",
      "maintenance",
    ]) {
      expect(findNavItem(groups, key), key).toBeDefined();
    }
    expect(findNavItem(groups, "notifications")?.badge).toBe("99+");
  });
});

describe("module hierarchy", () => {
  it("models Recruitment and Onboarding as sibling parent items", () => {
    const recruitment = findNavItem(appNavGroups, "recruitment")!;
    const onboarding = findNavItem(appNavGroups, "onboarding")!;
    expect(recruitment.children?.map((row) => row.label)).toEqual([
      "Job Orders",
      "Post Jobs",
      "Settings",
    ]);
    expect(onboarding.children?.map((row) => row.label)).toEqual([
      "Shortlists",
      "Interviews",
      "Employee Checks",
      "Onboard",
    ]);
  });

  it("lands structural parents on their first shipped child without moving routes", () => {
    const groups = visibleNavGroups(admin);
    expect(navItemLandingTo(findNavItem(groups, "people")!)).toBe("/employees");
    expect(navItemLandingTo(findNavItem(groups, "studio")!)).toBe(
      "/studio/fields",
    );
    expect(
      navItemLandingTo(findNavItem(groups, "recruitment")!),
    ).toBeUndefined();
    expect(
      navItemLandingTo(findNavItem(groups, "onboarding")!),
    ).toBeUndefined();
  });

  it("marks a parent active for every descendant route", () => {
    const studio = findNavItem(visibleNavGroups(admin), "studio")!;
    expect(navItemMatchesPath(studio, "/studio/fields")).toBe(true);
    expect(navItemMatchesPath(studio, "/studio/menus")).toBe(true);
    expect(navItemMatchesPath(studio, "/employees")).toBe(false);
  });

  it("derives module rows without repeating route-less parent chrome", () => {
    const rows = moduleNavItems(
      findNavItem(visibleNavGroups(admin), "studio")!,
    );
    expect(rows.map((row) => row.to)).toContain("/studio/fields");
    expect(rows.map((row) => row.label)).toContain("Layout Builder");
    expect(rows.some((row) => row.label === "Studio")).toBe(false);
  });
});

describe("pageTitleFor", () => {
  it("resolves exact and nested child routes only when reachable", () => {
    expect(pageTitleFor("/employees", member)).toBe("Dashboard");
    expect(pageTitleFor("/employees", admin)).toBe("Employee Directory");
    expect(pageTitleFor("/employees/abc", admin)).toBe("Employees");
    expect(pageTitleFor("/leave/requests/abc", admin)).toBe("Leave");
    expect(
      pageTitleFor("/leave/requests/abc", {
        ...admin,
        modules: { ...admin.modules, leave: false },
      }),
    ).toBe("Dashboard");
  });
});
