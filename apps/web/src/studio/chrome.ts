import {
  Activity,
  BarChart3,
  Bell,
  Building2,
  CalendarCheck,
  CalendarDays,
  CircleUserRound,
  Clock3,
  FileSpreadsheet,
  FileText,
  Home,
  Inbox,
  LayoutDashboard,
  LayoutGrid,
  ListChecks,
  Settings2,
  ShieldCheck,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";

import {
  filterNavGroups,
  type AppNavGroup,
  type AppNavItem,
  type NavBadges,
  type NavSession,
} from "../config/nav";
import type {
  LayoutDescriptor,
  MenuDescriptor,
  MenuItemDescriptor,
} from "../types/studio";

export { applyThemeDescriptor } from "./theme-cache";

const ICONS: Record<string, LucideIcon> = {
  activity: Activity,
  "bar-chart-3": BarChart3,
  bell: Bell,
  "building-2": Building2,
  "calendar-check": CalendarCheck,
  "calendar-days": CalendarDays,
  "circle-user-round": CircleUserRound,
  "clock-3": Clock3,
  "file-spreadsheet": FileSpreadsheet,
  "file-text": FileText,
  home: Home,
  inbox: Inbox,
  "layout-dashboard": LayoutDashboard,
  "layout-grid": LayoutGrid,
  "list-checks": ListChecks,
  "settings-2": Settings2,
  "shield-check": ShieldCheck,
  users: Users,
  wallet: Wallet,
};

function iconFor(name: string | undefined): LucideIcon {
  if (name === undefined) return LayoutGrid;
  const kebab = name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  return ICONS[name] ?? ICONS[kebab] ?? LayoutGrid;
}

function badgeSource(badge: unknown): "unreadNotifications" | undefined {
  if (typeof badge !== "object" || badge === null) return undefined;
  const row = badge as { kind?: unknown; source?: unknown };
  return row.kind === "count" && row.source === "unreadNotifications"
    ? "unreadNotifications"
    : undefined;
}

function convertItem(item: MenuItemDescriptor): AppNavItem | null {
  if (item.unresolved === true) {
    console.warn("Unresolved menu item skipped", item.key, item.reason);
    return null;
  }
  const children = item.children
    .map(convertItem)
    .filter((child): child is AppNavItem => child !== null)
    .map((child) => ({
      ...(child.key === undefined ? {} : { key: child.key }),
      label: child.label,
      ...(child.to === undefined ? {} : { to: child.to }),
      ...(child.badge === undefined ? {} : { badge: child.badge }),
      ...(child.permission === undefined
        ? {}
        : { permission: child.permission }),
      ...(child.feature === undefined ? {} : { feature: child.feature }),
      ...(child.module === undefined ? {} : { module: child.module }),
    }));
  const badgeKey = badgeSource(item.badge);
  return {
    key: item.key,
    label: item.label,
    icon: iconFor(item.icon),
    ...(item.path === undefined ? {} : { to: item.path }),
    ...(item.requiredPermission === undefined
      ? {}
      : { permission: item.requiredPermission }),
    ...(item.requiredModule === undefined
      ? {}
      : { module: item.requiredModule }),
    ...(badgeKey === undefined ? {} : { badgeKey }),
    ...(children.length === 0 ? {} : { children }),
  };
}

export function navGroupsFromMenuDescriptor(
  descriptor: MenuDescriptor,
  session: NavSession,
  badges: NavBadges,
): AppNavGroup[] {
  if (descriptor.unresolved === true) {
    console.warn("Unresolved menu descriptor", descriptor.reason);
  }
  const groups = descriptor.groups.map((group) => ({
    key: group.key,
    title: group.title,
    items: group.items
      .map(convertItem)
      .filter((item): item is AppNavItem => item !== null),
  }));
  return filterNavGroups(groups, session, badges);
}

export function layoutOrDefault(descriptor: LayoutDescriptor | null): string {
  if (descriptor?.unresolved === true) {
    console.warn(
      "Unresolved layout descriptor — left-sidebar applied",
      descriptor.reason,
    );
  }
  return descriptor?.layout ?? "left-sidebar";
}
