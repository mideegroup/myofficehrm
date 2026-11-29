import { describe, expect, it } from "vitest";

import {
  type AppNavGroup,
  appNavGroups,
  type NavSession,
  navItemVisible,
  pageTitleFor,
  visibleNavGroups,
} from "./nav";

/**
 * Nav-gate tests (P2-T1, `08` §7): gating is authorization-mirroring
 * data — a permission the session lacks, or a `TenantSetting` flag not
 * enabled, drops the item entirely; a group with no survivors drops
 * with it. The flags map is empty by default today (no client-visible
 * read — recorded in the card evidence), so every `feature`-keyed item
 * fails closed until the surface lands.
 */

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
  ]),
  features: {},
  modules: {
    leave: true,
    approvals: true,
    notifications: true,
  },
};

describe("navItemVisible", () => {
  it("shows ungated items to every session", () => {
    const dashboard = appNavGroups[0]!.items[0]!;
    expect(dashboard.label).toBe("Dashboard");
    expect(navItemVisible(dashboard, member)).toBe(true);
    expect(navItemVisible(dashboard, admin)).toBe(true);
  });

  it("hides permission-gated items the session lacks", () => {
    const employee = appNavGroups
      .flatMap((g) => g.items)
      .find((i) => i.label === "Employee")!;
    expect(navItemVisible(employee, member)).toBe(false);
    expect(navItemVisible(employee, admin)).toBe(true);
  });

  it("fails closed on a feature flag that is not enabled", () => {
    const item = {
      label: "X",
      icon: appNavGroups[0]!.items[0]!.icon,
      feature: "module:x",
    };
    expect(navItemVisible(item, member)).toBe(false);
    expect(
      navItemVisible(item, { ...member, features: { "module:x": true } }),
    ).toBe(true);
    expect(
      navItemVisible(item, { ...member, features: { "module:x": false } }),
    ).toBe(false);
  });

  it("fails closed on a capability module the build doesn't serve", () => {
    const leave = appNavGroups
      .flatMap((g) => g.items)
      .find((i) => i.label === "Leave" && i.to === "/leave")!;
    // module-gated: the member's empty module map hides it; the seeded
    // capability map shows it; an explicit `false` keeps it hidden.
    expect(navItemVisible(leave, member)).toBe(false);
    expect(navItemVisible(leave, admin)).toBe(true);
    expect(navItemVisible(leave, { ...admin, modules: { leave: false } })).toBe(
      false,
    );
    // The admin configuration surface rides the same module gate —
    // a leave-off build hides it even for a `leave:read` admin.
    const adminLeave = appNavGroups
      .flatMap((g) => g.items)
      .find((i) => i.to === "/admin/leave")!;
    expect(navItemVisible(adminLeave, admin)).toBe(true);
    expect(
      navItemVisible(adminLeave, { ...admin, modules: { leave: false } }),
    ).toBe(false);
  });

  it("ANDs the module gate with the permission gate", () => {
    // Team needs BOTH `team:read` and the `leave` module — either
    // failure hides it (`00` §3's enforcement posture).
    const team = appNavGroups
      .flatMap((g) => g.items)
      .find((i) => i.label === "Team")!;
    expect(navItemVisible(team, admin)).toBe(true);
    expect(navItemVisible(team, member)).toBe(false);
    expect(
      navItemVisible(team, {
        ...admin,
        permissions: new Set(["leave:read"]),
      }),
    ).toBe(false);
    expect(navItemVisible(team, { ...admin, modules: { leave: false } })).toBe(
      false,
    );
  });
});

describe("visibleNavGroups", () => {
  it("returns the gated nav for a role-less member", () => {
    const groups = visibleNavGroups(member);
    const labels = groups.flatMap((g) => g.items.map((i) => i.label));
    expect(labels).toContain("Dashboard");
    expect(labels).not.toContain("Employee");
    expect(labels).not.toContain("Organization");
    expect(labels).not.toContain("User Management");
    expect(labels).not.toContain("Security");
    // Capability-false session: every module-gated surface absent.
    expect(labels).not.toContain("Leave");
    expect(labels).not.toContain("Approvals");
    expect(labels).not.toContain("Team");
    expect(labels).not.toContain("Notifications");
    // The whole ADMINISTRATION group gated out — no empty heading.
    expect(groups.map((g) => g.title)).not.toContain("ADMINISTRATION");
  });

  it("shows every seeded nav item to a full-permission session", () => {
    const groups = visibleNavGroups(admin);
    const labels = groups.flatMap((g) => g.items.map((i) => i.label));
    for (const expected of [
      "Dashboard",
      "Notifications",
      "Employee",
      "Leave",
      "Approvals",
      "Team",
      "Organization",
      "User Management",
      "Security",
    ]) {
      expect(labels).toContain(expected);
    }
  });

  it("applies the unread-notifications badge from live counts", () => {
    const bare = visibleNavGroups(admin)
      .flatMap((g) => g.items)
      .find((i) => i.label === "Notifications")!;
    expect(bare.badge).toBeUndefined();
    const withCount = visibleNavGroups(admin, { unreadNotifications: 7 })
      .flatMap((g) => g.items)
      .find((i) => i.label === "Notifications")!;
    expect(withCount.badge).toBe(7);
    const overflow = visibleNavGroups(admin, { unreadNotifications: 150 })
      .flatMap((g) => g.items)
      .find((i) => i.label === "Notifications")!;
    expect(overflow.badge).toBe("99+");
  });
});

describe("pageTitleFor", () => {
  it("resolves page titles from the session-reachable nav", () => {
    expect(pageTitleFor("/", member)).toBe("Dashboard");
    expect(pageTitleFor("/", admin)).toBe("Dashboard");
    expect(pageTitleFor("/unregistered", admin)).toBe("Dashboard");
  });

  it("never titles a route outside the session-filtered nav", () => {
    // `/employees` is forward-registered in `pageTitles` but its nav
    // item has no `to` yet — unreachable, so no override leaks (and a
    // gated-out member is equally title-less once it ships).
    expect(pageTitleFor("/employees", member)).toBe("Dashboard");
    expect(pageTitleFor("/employees", admin)).toBe("Dashboard");
  });

  it("withholds a gated route's title from a session lacking the gate", () => {
    // The seeded nav has no routed+permissioned item yet (the Employee
    // route ships in P2-T6), so this injects a nav where `/employees`
    // is routed and `employee:read`-gated: admin reaches it and the
    // `pageTitles` override fires; member cannot and gets the fallback.
    // Fails if `pageTitleFor` ever stops filtering by session.
    const icon = appNavGroups[0]!.items[0]!.icon;
    const nav: AppNavGroup[] = [
      {
        title: "PEOPLE",
        items: [
          { label: "Dashboard", icon, to: "/" },
          {
            label: "Employee",
            icon,
            to: "/employees",
            permission: "employee:read",
          },
        ],
      },
    ];
    expect(pageTitleFor("/employees", member, nav)).toBe("Dashboard");
    expect(pageTitleFor("/employees", admin, nav)).toBe("Employee Directory");
  });

  it("inherits the section title on a sub-route, gated the same", () => {
    // `/leave/requests/<id>` is a routed page beneath the Leave item —
    // the breadcrumb names the section, never an unrelated fallback.
    expect(pageTitleFor("/leave/requests/abc", admin)).toBe("Leave");
    // …but a module-false session still gets no title for it.
    expect(
      pageTitleFor("/leave/requests/abc", {
        ...admin,
        modules: { leave: false },
      }),
    ).toBe("Dashboard");
    // The app root is exempt from prefix-matching.
    expect(pageTitleFor("/anything", admin)).toBe("Dashboard");
  });
});
