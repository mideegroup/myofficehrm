import type { LucideIcon } from "lucide-react";
import { t } from "../i18n";
import {
  Bell,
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
 * Application navigation — nav-as-data. One session-gated structure feeds
 * the sidebar, launcher, top navigation, module sidemenus, palette, and
 * breadcrumbs. Gates mirror authorization: a failed permission/feature/
 * module gate makes the entry absent, never merely hidden. A route-less
 * entry is an unshipped module and renders as a disabled affordance.
 */

interface NavGate {
  permission?: string;
  feature?: string;
  module?: string;
}

export interface AppNavChild extends NavGate {
  key?: string;
  label: string;
  to?: string;
  badge?: number | string;
  section?: string;
}

export interface AppNavItem extends NavGate {
  key?: string;
  label: string;
  icon: LucideIcon;
  to?: string;
  badge?: number | string;
  badgeKey?: "unreadNotifications";
  children?: AppNavChild[];
}

export interface AppNavGroup {
  key?: string;
  title: string;
  icon?: LucideIcon;
  badge?: number;
  items: AppNavItem[];
}

/** Owner-decided launcher IA. Paths are stable; already-shipped
 *  operational pages not named by the high-level IA stay reachable in
 *  their owning module rather than becoming deep-link-only regressions. */
export const appNavGroups: AppNavGroup[] = [
  {
    key: "workspace",
    title: "Workspace",
    items: [
      {
        key: "dashboard",
        label: "Dashboard",
        icon: LayoutDashboard,
        to: "/",
      },
      {
        key: "notifications",
        label: "Notifications",
        icon: Bell,
        to: "/notifications",
        module: "notifications",
        badgeKey: "unreadNotifications",
      },
    ],
  },
  {
    key: "hr",
    title: "HR",
    icon: Users,
    items: [
      {
        key: "people",
        label: "People",
        icon: Users,
        children: [
          {
            key: "employee",
            label: "Employees",
            to: "/employees",
            permission: "employee:read",
          },
          { key: "clients", label: "Clients" },
          { key: "contacts", label: "Contacts" },
          { key: "suppliers", label: "Suppliers" },
        ],
      },
      {
        key: "recruitment",
        label: "Recruitment",
        icon: Inbox,
        children: [
          { key: "job-orders", label: "Job Orders" },
          { key: "post-jobs", label: "Post Jobs" },
          { key: "recruitment-settings", label: "Settings" },
        ],
      },
      {
        key: "onboarding",
        label: "Onboarding",
        icon: Inbox,
        children: [
          { key: "shortlists", label: "Shortlists" },
          { key: "interviews", label: "Interviews" },
          { key: "employee-checks", label: "Employee Checks" },
          { key: "onboard", label: "Onboard" },
        ],
      },
      { key: "benefits", label: "Benefits", icon: ShieldCheck },
      {
        key: "training-development",
        label: "Training & Development",
        icon: CalendarCheck,
      },
      { key: "termination", label: "Termination", icon: CircleUserRound },
    ],
  },
  {
    key: "time-leave",
    title: "Time & Leave",
    icon: Clock3,
    items: [
      {
        key: "leave",
        label: "Leave",
        icon: CalendarDays,
        to: "/leave",
        module: "leave",
      },
      {
        key: "approvals",
        label: "Approvals",
        icon: Inbox,
        to: "/approvals",
        module: "approvals",
      },
      {
        key: "team",
        label: "Team",
        icon: Users,
        to: "/team",
        permission: "team:read",
        module: "leave",
      },
      { key: "attendance", label: "Time & Attendance", icon: Clock3 },
    ],
  },
  {
    key: "payroll",
    title: "Payroll",
    icon: Wallet,
    items: [
      { key: "payroll", label: "Payroll Processing", icon: Wallet },
      { key: "billing", label: "Billing", icon: FileSpreadsheet },
    ],
  },
  {
    key: "reports",
    title: "Reports",
    icon: FileSpreadsheet,
    items: [
      {
        key: "admin-reports",
        label: "Reports",
        icon: FileSpreadsheet,
        to: "/admin/reports",
        permission: "report:read",
      },
    ],
  },
  {
    key: "administration",
    title: "Administration",
    icon: Settings2,
    items: [
      {
        key: "studio",
        label: "Studio",
        icon: LayoutGrid,
        permission: "studio:read",
        children: [
          { key: "studio-fields", label: "Fields", to: "/studio/fields" },
          { key: "studio-forms", label: "Form Builder", to: "/studio/forms" },
          { key: "studio-menus", label: "Menu Builder", to: "/studio/menus" },
          {
            key: "studio-dashboards",
            label: "Dashboard Builder",
            to: "/studio/dashboards",
          },
          {
            key: "studio-themes",
            label: "Theme Builder",
            to: "/studio/themes",
          },
          {
            key: "studio-layout",
            label: "Layout Builder",
            to: "/studio/layout",
          },
          {
            key: "studio-definitions",
            label: "Import/Export",
            to: "/studio/definitions",
          },
        ],
      },
      {
        key: "security",
        label: "Security",
        icon: ShieldCheck,
        permission: "settings:write",
        children: [
          { key: "security-groups", label: "Groups" },
          { key: "security-roles", label: "Roles" },
          { key: "security-password-policy", label: "Password Policy" },
          { key: "security-2fa", label: "2FA" },
          { key: "security-sso", label: "SSO" },
        ],
      },
      {
        key: "maintenance",
        label: "Maintenance",
        icon: Settings2,
        children: [
          {
            key: "admin-workflows",
            label: "Workflows",
            to: "/admin/workflows",
            permission: "workflow:read",
          },
          {
            key: "admin-leave",
            label: "Leave configuration",
            to: "/admin/leave",
            permission: "leave:read",
            module: "leave",
          },
          {
            key: "admin-lookup-data",
            label: "Lookup Data",
            to: "/admin/lookup-data",
            permission: "lookup-data:read",
          },
          {
            key: "admin-record-locks",
            label: "Locked records",
            to: "/admin/record-locks",
            permission: "record-locks:read",
          },
        ],
      },
    ],
  },
];

export interface NavSession {
  permissions: ReadonlySet<string>;
  features: Readonly<Record<string, boolean>>;
  modules: Readonly<Record<string, boolean>>;
}

/** The shared gate predicate — route guards and nav filtering evaluate
 *  exactly the same permission/feature/module conjunction. */
export function navGateVisible(gate: NavGate, session: NavSession): boolean {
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

export function navItemVisible(item: NavGate, session: NavSession): boolean {
  return navGateVisible(item, session);
}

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
        .flatMap((item) => {
          const children = item.children?.filter((child) =>
            navGateVisible(child, session),
          );
          // A container with no surviving children is empty chrome and
          // drops; a route-less leaf is an unshipped module and stays.
          if (
            item.to === undefined &&
            (item.children?.length ?? 0) > 0 &&
            (children?.length ?? 0) === 0
          ) {
            return [];
          }
          const badge = badgeFor(item, badges);
          return [
            {
              ...item,
              ...(children === undefined ? {} : { children }),
              ...(badge === undefined ? {} : { badge }),
            },
          ];
        }),
    }))
    .filter((group) => group.items.length > 0);
}

/** The session-filtered nav — gated entries are absent and empty groups
 *  drop with them. Every chrome surface consumes this output (or the
 *  server-born-filtered menu descriptor equivalent). */
export function visibleNavGroups(
  session: NavSession,
  badges: NavBadges = {},
): AppNavGroup[] {
  return filterNavGroups(appNavGroups, session, badges);
}

export function findNavItem(
  groups: AppNavGroup[],
  key: string,
): AppNavItem | undefined {
  for (const group of groups) {
    const item = group.items.find((row) => row.key === key);
    if (item !== undefined) return item;
  }
  return undefined;
}

export function navItemLandingTo(item: AppNavItem): string | undefined {
  if (item.to !== undefined) return item.to;
  return item.children?.find((child) => child.to !== undefined)?.to;
}

export function navItemMatchesPath(
  item: AppNavItem,
  pathname: string,
): boolean {
  const matches = (to: string | undefined) =>
    to !== undefined &&
    (pathname === to || (to !== "/" && pathname.startsWith(`${to}/`)));
  return (
    matches(item.to) || (item.children ?? []).some((child) => matches(child.to))
  );
}

export function findNavGroup(
  groups: AppNavGroup[],
  key: string,
): AppNavGroup | undefined {
  return groups.find((group) => group.key === key);
}

function itemAsChild(item: AppNavItem): AppNavChild | undefined {
  /* A routeless item with children is a pure container — its own row
   * already heads the group (submenu trigger, mini-sidebar title), so
   * no self row. A ROUTED parent still owns a destination the container
   * chrome only opens: emit it as an explicit "Open {label}" row so a
   * configured child can never strand the parent's own route — the
   * label disambiguates it from the header (the raw-label self row
   * surfaced as a duplicated entry under its own header). */
  if ((item.children?.length ?? 0) > 0) {
    if (item.to === undefined) return undefined;
    return {
      ...(item.key === undefined ? {} : { key: item.key }),
      label: t("nav.openItem", { label: item.label }),
      to: item.to,
      ...(item.badge === undefined ? {} : { badge: item.badge }),
      ...(item.permission === undefined ? {} : { permission: item.permission }),
      ...(item.feature === undefined ? {} : { feature: item.feature }),
      ...(item.module === undefined ? {} : { module: item.module }),
    };
  }
  if (item.to === undefined) {
    return {
      ...(item.key === undefined ? {} : { key: item.key }),
      label: item.label,
      ...(item.badge === undefined ? {} : { badge: item.badge }),
    };
  }
  return {
    ...(item.key === undefined ? {} : { key: item.key }),
    label: item.label,
    to: item.to,
    ...(item.badge === undefined ? {} : { badge: item.badge }),
    ...(item.permission === undefined ? {} : { permission: item.permission }),
    ...(item.feature === undefined ? {} : { feature: item.feature }),
    ...(item.module === undefined ? {} : { module: item.module }),
  };
}

/** Third-level rows for ModuleLayout. An item contributes its own route
 *  first (when routed) and then its children; a group flattens its items
 *  in order. Callers pass the already session-gated nav. */
export function moduleNavItems(
  source: AppNavItem | AppNavGroup,
): AppNavChild[] {
  if ("items" in source) {
    return source.items.flatMap((item) => moduleNavItems(item));
  }
  const root = itemAsChild(source);
  return [
    ...(root === undefined ? [] : [root]),
    ...(source.children ?? []).map((child) => ({ ...child })),
  ];
}

const GROUP_ICONS: Record<string, LucideIcon> = {
  hr: Users,
  "time-leave": Clock3,
  payroll: Wallet,
  reports: FileSpreadsheet,
  administration: Settings2,
};

export function navGroupIcon(group: AppNavGroup): LucideIcon {
  return group.icon ?? GROUP_ICONS[group.key ?? ""] ?? LayoutGrid;
}

export const pageTitles: Record<string, string> = {
  "/": "Dashboard",
  "/employees": "Employee Directory",
  "/admin/leave": "Leave configuration",
};

/** Resolve a breadcrumb title against the session-filtered nav. Exact
 *  child matches and child detail prefixes are included because the
 *  launcher IA nests routes such as `/employees` below People. */
export function pageTitleFor(
  pathname: string,
  session: NavSession,
  nav: AppNavGroup[] = appNavGroups,
): string {
  for (const group of filterNavGroups(nav, session)) {
    for (const item of group.items) {
      if (item.to === pathname) return pageTitles[pathname] ?? item.label;
      for (const child of item.children ?? []) {
        if (child.to === pathname) return pageTitles[pathname] ?? child.label;
        if (
          child.to !== undefined &&
          child.to !== "/" &&
          pathname.startsWith(`${child.to}/`)
        ) {
          return child.label;
        }
      }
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
