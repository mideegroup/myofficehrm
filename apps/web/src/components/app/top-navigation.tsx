import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  cn,
} from "@myofficehrm/ui";
import { ChevronDown } from "lucide-react";
import { Link, useLocation } from "react-router";

import {
  findNavGroup,
  moduleNavItems,
  type AppNavChild,
  type AppNavGroup,
  type AppNavItem,
} from "../../config/nav";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { t } from "../../i18n";

const STRIP_CX =
  "inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-sm text-muted-foreground";

type StripEntry =
  | {
      kind: "leaf";
      key: string;
      label: string;
      to?: string | undefined;
      badge?: number | string | undefined;
    }
  | {
      kind: "item-menu";
      key: string;
      label: string;
      badge?: number | string | undefined;
      rows: AppNavChild[];
    }
  | {
      kind: "group-menu";
      key: string;
      label: string;
      badge?: number | string | undefined;
      items: AppNavItem[];
    };

function active(pathname: string, to: string | undefined): boolean {
  return (
    to !== undefined &&
    (pathname === to || (to !== "/" && pathname.startsWith(`${to}/`)))
  );
}

/** An item with children is a jump menu of its module rows (the same
 *  rows the mini-sidebar renders); a childless item stays a leaf. */
function entryForItem(item: AppNavItem): StripEntry {
  const base = {
    key: item.key ?? item.label,
    label: item.label,
    ...(item.badge === undefined ? {} : { badge: item.badge }),
  };
  if ((item.children?.length ?? 0) === 0) {
    return {
      ...base,
      kind: "leaf",
      ...(item.to === undefined ? {} : { to: item.to }),
    };
  }
  return { ...base, kind: "item-menu", rows: moduleNavItems(item) };
}

/** A group is a menu of its items — items with children cascade into
 *  submenus. The single-leaf group collapses to a direct link so a
 *  one-destination module never costs two clicks. */
function entryForGroup(group: AppNavGroup): StripEntry {
  const base = {
    key: group.key ?? group.title,
    label: group.title,
    ...(group.badge === undefined ? {} : { badge: group.badge }),
  };
  if (
    group.items.length === 1 &&
    (group.items[0]?.children?.length ?? 0) === 0
  ) {
    return {
      ...base,
      kind: "leaf",
      ...(group.items[0]?.to === undefined ? {} : { to: group.items[0]?.to }),
    };
  }
  return { ...base, kind: "group-menu", items: group.items };
}

/** Strip composition is the owner-decided key-module set, but every
 *  label, route, gate, and dropdown row resolves from the session-gated
 *  nav data — when the tenant menu definition restructures the tree,
 *  the strip and its menus follow automatically. Non-builtin groups a
 *  tenant menu appends surface at the end of the strip. */
function stripEntries(groups: AppNavGroup[]): StripEntry[] {
  const entries: StripEntry[] = [];
  const pushItem = (groupKey: string, itemKey: string) => {
    const item = findNavGroup(groups, groupKey)?.items.find(
      (row) => row.key === itemKey,
    );
    if (item !== undefined) entries.push(entryForItem(item));
  };
  const pushGroup = (groupKey: string) => {
    const group = findNavGroup(groups, groupKey);
    if (group !== undefined) entries.push(entryForGroup(group));
  };

  pushItem("workspace", "dashboard");
  pushItem("workspace", "notifications");
  pushItem("hr", "people");
  pushItem("hr", "recruitment");
  pushItem("hr", "termination");
  pushGroup("time-leave");
  pushGroup("payroll");
  pushGroup("reports");
  pushGroup("administration");

  const builtin = new Set([
    "workspace",
    "hr",
    "time-leave",
    "payroll",
    "reports",
    "administration",
  ]);
  for (const group of groups) {
    if (group.key !== undefined && builtin.has(group.key)) continue;
    entries.push(entryForGroup(group));
  }
  return entries;
}

function RowBadge({ value }: { value: number | string | undefined }) {
  if (value == null) return null;
  return (
    <b className="grid min-w-[18px] place-items-center rounded-md bg-muted px-1 text-[9px] font-bold text-accent">
      {value}
    </b>
  );
}

/** One leaf row inside a dropdown — a guarded navigation when routed,
 *  or the dimmed unshipped-module affordance when route-less. */
function NavMenuRow({ row }: { row: AppNavChild }) {
  const guardedNav = useGuardedNavigate();
  const { pathname } = useLocation();
  if (row.to === undefined) {
    return (
      <DropdownMenuItem disabled aria-disabled="true">
        <span className="min-w-0 flex-1 truncate">{row.label}</span>
        <RowBadge value={row.badge} />
      </DropdownMenuItem>
    );
  }
  const to = row.to;
  return (
    <DropdownMenuItem
      aria-current={active(pathname, to) ? "page" : undefined}
      onSelect={() => guardedNav(to)}
    >
      <span className="min-w-0 flex-1 truncate">{row.label}</span>
      <RowBadge value={row.badge} />
    </DropdownMenuItem>
  );
}

/** A group's item row — a cascading submenu when the item has children,
 *  otherwise a direct jump-menu row. */
function GroupMenuRow({ item }: { item: AppNavItem }) {
  const rows = moduleNavItems(item);
  if ((item.children?.length ?? 0) > 0) {
    const Icon = item.icon;
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <Icon size={14} aria-hidden="true" className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="min-w-44">
          {rows.map((row) => (
            <NavMenuRow key={row.key ?? row.label} row={row} />
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }
  return (
    <NavMenuRow
      row={{
        ...(item.key === undefined ? {} : { key: item.key }),
        label: item.label,
        ...(item.to === undefined ? {} : { to: item.to }),
        ...(item.badge === undefined ? {} : { badge: item.badge }),
      }}
    />
  );
}

function StripMenuTrigger({
  label,
  badge,
}: {
  label: string;
  badge: number | string | undefined;
}) {
  return (
    <DropdownMenuTrigger asChild>
      <button
        type="button"
        className={cn(
          STRIP_CX,
          "hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground",
        )}
      >
        {label}
        <RowBadge value={badge} />
        <ChevronDown size={13} aria-hidden="true" />
      </button>
    </DropdownMenuTrigger>
  );
}

function StripEntryView({ entry }: { entry: StripEntry }) {
  const guardedNav = useGuardedNavigate();
  const { pathname } = useLocation();

  if (entry.kind === "leaf") {
    if (entry.to === undefined) {
      return (
        <span
          aria-disabled="true"
          className={cn(STRIP_CX, "cursor-default opacity-50")}
        >
          {entry.label}
          <RowBadge value={entry.badge} />
        </span>
      );
    }
    const to = entry.to;
    return (
      <Link
        to={to}
        aria-current={active(pathname, to) ? "page" : undefined}
        onClick={(e) => {
          // Same consult contract as the sidebar — plain primary clicks
          // only; modifier clicks keep native new-tab behaviour.
          if (
            e.defaultPrevented ||
            e.button !== 0 ||
            e.metaKey ||
            e.ctrlKey ||
            e.shiftKey ||
            e.altKey
          ) {
            return;
          }
          e.preventDefault();
          guardedNav(to);
        }}
        className={cn(
          STRIP_CX,
          "hover:bg-muted hover:text-foreground",
          active(pathname, to) ? "font-semibold text-accent" : "",
        )}
      >
        {entry.label}
        <RowBadge value={entry.badge} />
      </Link>
    );
  }

  return (
    <DropdownMenu>
      <StripMenuTrigger label={entry.label} badge={entry.badge} />
      <DropdownMenuContent align="start" className="min-w-44">
        {entry.kind === "item-menu"
          ? entry.rows.map((row) => (
              <NavMenuRow key={row.key ?? row.label} row={row} />
            ))
          : entry.items.map((item) => (
              <GroupMenuRow key={item.key ?? item.label} item={item} />
            ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Desktop key-module strip (top-nav/hybrid shells). Every menu is a
 *  jump menu resolved from the session-gated nav tree — the backend
 *  menu definition drives labels, order, children, and disabled rows;
 *  nothing about the dropdown contents is hardcoded. The Radix menu
 *  primitive owns roving focus, arrow/typeahead keys, Esc + focus
 *  return, outside-click close, and the aria-expanded/haspopup wiring. */
export function TopNavigation({ groups }: { groups: AppNavGroup[] }) {
  return (
    <nav
      aria-label={t("nav.topNavigation")}
      className="hidden gap-1 overflow-x-auto border-b border-border bg-card px-4 py-2 lg:flex"
    >
      {stripEntries(groups).map((entry) => (
        <StripEntryView key={entry.key} entry={entry} />
      ))}
    </nav>
  );
}
