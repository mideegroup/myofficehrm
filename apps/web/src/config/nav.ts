import type { LucideIcon } from "lucide-react";
import {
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
  LayoutGrid,
  Settings2,
  ShieldCheck,
  Users,
  Wallet,
} from "lucide-react";

/**
 * Application navigation — nav-as-data (P2-T1, ported from the
 * `myofficehrm-theme` `feature/portal-ui` prototype's `lib/nav.ts`).
 * The single source for the left menu, the ⌘K palette, module
 * sidemenus, and header breadcrumbs — one structure, every chrome
 * surface reads it, so they can never drift apart.
 *
 * Gating is data too (`02` §6, `03` §8): `permission` names the
 * resolved `resource:action` key the session must hold, `feature`
 * names the `TenantSetting` feature flag (`module:<name>`/`cap:<name>`,
 * adr/0005) that must be enabled. An item that fails either gate is
 * ABSENT — `visibleNavGroups` drops it — because hidden-but-present UI
 * is styling, not authorization (`00` §3 locates enforcement
 * server-side; the nav mirrors what the session is authorized to
 * reach).
 *
 * An item with no `to` is a module that has not shipped — the sidebar
 * renders it as a disabled affordance (prototype convention), never a
 * dead link to a 404. Only `to`-bearing entries become palette
 * commands for the same reason.
 */

export interface AppNavChild {
  label: string;
  to?: string;
  badge?: number | string;
  /** Divider label in the module sidemenu — starts a new section;
   *  consecutive items sharing it group together. */
  section?: string;
}

export interface AppNavItem {
  label: string;
  icon: LucideIcon;
  to?: string;
  badge?: number | string;
  /** Resolved `resource:action` key the session must hold to see this. */
  permission?: string;
  /**
   * `TenantSetting` feature key required to see this (feature on/off —
   * `02` §6). The `13` §3 capabilities read carries the tenant's flag
   * map verbatim; an unlisted flag hides the item — fail-closed,
   * matching `isFeatureEnabled` (an unlisted feature is not entitled).
   */
  feature?: string;
  /**
   * `capabilities.modules` key required to see this (P3-T9 — `13` §3's
   * ship-list; a module this build doesn't serve reads `false` and
   * the item is absent). Capability gating is enforcement (`00` §3):
   * the route ALSO refuses via `RequireGate` — hiding alone is never
   * authorization.
   */
  module?: string;
  /**
   * Live badge source — `unreadNotifications` resolves to the shell's
   * unread count when `visibleNavGroups` is passed `badges`.
   */
  badgeKey?: "unreadNotifications";
  children?: AppNavChild[];
}

export interface AppNavGroup {
  title: string;
  badge?: number;
  items: AppNavItem[];
}

export const appNavGroups: AppNavGroup[] = [
  {
    title: "WORKSPACE",
    items: [
      { label: "Dashboard", icon: LayoutDashboard, to: "/" },
      {
        label: "Notifications",
        icon: Bell,
        to: "/notifications",
        module: "notifications",
        badgeKey: "unreadNotifications",
      },
    ],
  },
  {
    title: "PEOPLE",
    items: [
      // The P2-T6 employee surface owns the route; the seeded
      // `employee:read` key is the canonical gate — a role-less member
      // never sees the item (the e2e nav spec asserts this).
      {
        label: "Employee",
        icon: CircleUserRound,
        to: "/employees",
        permission: "employee:read",
      },
      { label: "Work Schedules", icon: CalendarCheck },
      { label: "Workflows", icon: Activity },
    ],
  },
  {
    title: "TIME & LEAVE",
    items: [
      {
        label: "Leave",
        icon: CalendarDays,
        to: "/leave",
        module: "leave",
      },
      {
        label: "Approvals",
        icon: Inbox,
        to: "/approvals",
        module: "approvals",
      },
      {
        label: "Team",
        icon: Users,
        to: "/team",
        permission: "team:read",
        module: "leave",
      },
      { label: "Attendance", icon: Clock3 },
    ],
  },
  {
    title: "PAYROLL",
    items: [
      {
        label: "Payroll",
        icon: Wallet,
        children: [
          { label: "Pay Type" },
          { label: "Pay Group" },
          { label: "Pay Process" },
          { label: "Payroll Settings" },
        ],
      },
    ],
  },
  {
    title: "ADMINISTRATION",
    items: [
      {
        label: "Workflows",
        icon: Activity,
        to: "/admin/workflows",
        permission: "workflow:read",
      },
      {
        label: "Reports",
        icon: FileSpreadsheet,
        to: "/admin/reports",
        permission: "report:read",
      },
      {
        label: "Leave",
        icon: Settings2,
        to: "/admin/leave",
        permission: "leave:read",
        module: "leave",
      },
      {
        label: "Organization",
        icon: Building2,
        permission: "settings:write",
        children: [
          { label: "Company" },
          { label: "Localization" },
          { label: "Notifications" },
          { label: "Colour scheme" },
        ],
      },
      {
        label: "User Management",
        icon: CircleUserRound,
        permission: "user:invite",
        children: [
          { label: "Users" },
          { label: "Roles" },
          { label: "Permissions" },
          { label: "Defaults" },
        ],
      },
      {
        label: "Studio",
        icon: LayoutGrid,
        permission: "studio:read",
        children: [
          { label: "Fields", to: "/studio/fields" },
          { label: "Form builder", to: "/studio/forms" },
          { label: "Menu builder", to: "/studio/menus" },
          { label: "Dashboard builder", to: "/studio/dashboards" },
          { label: "Theme builder", to: "/studio/themes" },
          { label: "Layout", to: "/studio/layout" },
          { label: "Export / import", to: "/studio/definitions" },
        ],
      },
      {
        label: "Security",
        icon: ShieldCheck,
        permission: "settings:write",
        children: [
          { label: "Password Policy" },
          { label: "Session timeout" },
          { label: "Two-factor authentication" },
          { label: "SSO" },
        ],
      },
    ],
  },
];

/**
 * The session's authorization surface for nav gating. `permissions` is
 * the resolved `resource:action` set from `GET /auth/me` (role-derived,
 * refreshed per request server-side). `features` is the TenantSetting
 * flag map verbatim from `GET /bff/v1/capabilities` (`13` §3 — P3-T9
 * wires the read the P2-T1 seam anticipated). `modules` is the same
 * read's build ship-list — a module the build doesn't serve gates its
 * items out. Empty maps hide `feature`-/`module`-gated items, which is
 * the fail-closed semantics `isFeatureEnabled` uses — an unlisted
 * flag/module is not entitled, never assumed on.
 */
export interface NavSession {
  permissions: ReadonlySet<string>;
  features: Readonly<Record<string, boolean>>;
  modules: Readonly<Record<string, boolean>>;
}

/** The gate — pure so the unit suite asserts every branch (`08` §7).
 *  permission + feature + module AND together — every named gate must
 *  pass for the item to render. */
export function navItemVisible(item: AppNavItem, session: NavSession): boolean {
  return navGateVisible(item, session);
}

/** The gate predicate on bare keys — route guards evaluate the same
 *  logic `navItemVisible` does without fabricating a nav item. */
export function navGateVisible(
  gate: { permission?: string; feature?: string; module?: string },
  session: NavSession,
): boolean {
  if (
    gate.permission !== undefined &&
    !session.permissions.has(gate.permission)
  ) {
    return false;
  }
  if (gate.feature !== undefined && session.features[gate.feature] !== true) {
    return false;
  }
  if (gate.module !== undefined && session.modules[gate.module] !== true) {
    return false;
  }
  return true;
}

/** Live badge inputs — `badgeKey`d items resolve their count here. */
export interface NavBadges {
  unreadNotifications?: number | undefined;
}

function badgeFor(
  item: AppNavItem,
  badges: NavBadges,
): number | string | undefined {
  if (item.badgeKey === "unreadNotifications") {
    const count = badges.unreadNotifications ?? 0;
    return count > 99 ? "99+" : count > 0 ? count : undefined;
  }
  return item.badge;
}

export function filterNavGroups(
  nav: AppNavGroup[],
  session: NavSession,
  badges: NavBadges = {},
): AppNavGroup[] {
  return nav
    .map((group) => ({
      ...group,
      items: group.items
        .filter((item) => navItemVisible(item, session))
        .map((item) => {
          const badge = badgeFor(item, badges);
          return badge === undefined ? item : { ...item, badge };
        }),
    }))
    .filter((group) => group.items.length > 0);
}

/**
 * The session-filtered nav — gated items are absent (never styled
 * away) and a group with no surviving items drops with it, so an
 * empty section heading never renders. `badges` carries live counts
 * (the unread-notifications dot) — resolved per `badgeKey`.
 */
export function visibleNavGroups(
  session: NavSession,
  badges: NavBadges = {},
): AppNavGroup[] {
  return filterNavGroups(appNavGroups, session, badges);
}

/**
 * Breadcrumb title overrides for routes whose page title is not the
 * nav label (nav "Employee" → page "Employee Directory").
 */
export const pageTitles: Record<string, string> = {
  "/": "Dashboard",
  "/employees": "Employee Directory",
  "/admin/leave": "Leave configuration",
};

/** Resolve a breadcrumb title against the SESSION-filtered nav — a
 *  gated-out member never gets a title for a route they can't reach
 *  (a forward-registered `/employees` must not title the NotFound
 *  surface). `pageTitles` overrides apply once the route proves
 *  reachable in the session's groups; unlisted paths fall back to the
 *  app root title. */
export function pageTitleFor(
  pathname: string,
  session: NavSession,
  nav: AppNavGroup[] = appNavGroups,
): string {
  for (const group of filterNavGroups(nav, session)) {
    for (const item of group.items) {
      if (item.to === pathname) return pageTitles[pathname] ?? item.label;
      for (const child of item.children ?? []) {
        if (child.to === pathname) return child.label;
      }
      // Sub-routes inherit the section title — a gated-out member
      // never gets here (the item dropped out above), and the app
      // root is exempt: "/" would prefix-match everything.
      if (
        item.to !== undefined &&
        item.to !== "/" &&
        pathname.startsWith(`${item.to}/`)
      ) {
        return pageTitles[item.to] ?? item.label;
      }
    }
  }
  return pageTitles["/"] ?? "Dashboard";
}
