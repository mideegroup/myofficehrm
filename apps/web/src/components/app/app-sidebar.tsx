import { cn } from "@myofficehrm/ui";
import {
  CircleHelp,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { NavLink } from "react-router";

import type { AppNavGroup, AppNavItem } from "../../config/nav";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { LogoMini, LogoWordmark } from "../logo";

const ITEM_CX =
  "flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] font-medium text-muted-foreground transition-colors";

function useGuardedClick(to: string, onNavigate: () => void) {
  const guardedNav = useGuardedNavigate();
  return (e: React.MouseEvent) => {
    // Leave-guard (P2-T3): the dirty screen's dialog consults via
    // guardedLeave. Only a plain primary click is ours to consult —
    // modifier clicks (new tab/window), non-primary buttons and
    // already-handled events keep native behaviour.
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
    guardedNav(to, onNavigate);
  };
}

function NavEntry({
  item,
  collapsed,
  onNavigate,
}: {
  item: AppNavItem;
  collapsed: boolean;
  onNavigate: () => void;
}) {
  const onParentClick = useGuardedClick(item.to ?? "", onNavigate);
  const Icon = item.icon;
  const title = collapsed ? item.label : undefined;
  const rowCx = collapsed ? cn(ITEM_CX, "justify-center px-0") : ITEM_CX;
  const badge =
    item.badge == null ? null : (
      <b className="grid size-[18px] place-items-center rounded-md bg-muted text-[9px] font-bold text-accent">
        {item.badge}
      </b>
    );

  const parent =
    item.to === undefined ? (
      // No route yet — the module card owns it. Rendered as a disabled
      // affordance (aria-disabled, never a link to a 404), the prototype's
      // "not yet shipped" convention — distinct from gate-driven absence.
      // A route-less parent with children is the section header for its
      // child rows below (the Studio/Organization pattern).
      <span
        title={title}
        aria-disabled="true"
        className={cn(rowCx, "cursor-default opacity-50")}
      >
        <Icon size={17} className="shrink-0" />
        {!collapsed && (
          <>
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {badge}
          </>
        )}
      </span>
    ) : (
      <NavLink
        to={item.to}
        title={title}
        onClick={onParentClick}
        className={({ isActive }) =>
          cn(
            rowCx,
            isActive
              ? "bg-accent-10 font-semibold text-accent"
              : "hover:bg-muted hover:text-foreground",
          )
        }
      >
        <Icon size={17} className="shrink-0" />
        {!collapsed && (
          <>
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {badge}
          </>
        )}
      </NavLink>
    );

  // Children ride the parent's gate (the whole item drops when it fails).
  // They carry no icons, so the collapsed icon-rail cannot represent
  // them — they render only in the expanded sidebar; the palette and the
  // top-nav strip flatten them on every layout.
  if (collapsed || item.children === undefined || item.children.length === 0) {
    return parent;
  }
  return (
    <>
      {parent}
      {item.children.map((child) => (
        <NavChildEntry
          key={child.label}
          child={child}
          onNavigate={onNavigate}
        />
      ))}
    </>
  );
}

function NavChildEntry({
  child,
  onNavigate,
}: {
  child: {
    label: string;
    to?: string | undefined;
    badge?: number | string | undefined;
  };
  onNavigate: () => void;
}) {
  const onClick = useGuardedClick(child.to ?? "", onNavigate);
  const rowCx = cn(ITEM_CX, "pl-9 text-[12.5px]");
  const badge =
    child.badge == null ? null : (
      <b className="grid size-[18px] place-items-center rounded-md bg-muted text-[9px] font-bold text-accent">
        {child.badge}
      </b>
    );
  if (child.to === undefined) {
    return (
      <span
        aria-disabled="true"
        className={cn(rowCx, "cursor-default opacity-50")}
      >
        <span className="min-w-0 flex-1 truncate">{child.label}</span>
        {badge}
      </span>
    );
  }
  return (
    <NavLink
      to={child.to}
      onClick={onClick}
      className={({ isActive }) =>
        cn(
          rowCx,
          isActive
            ? "bg-accent-10 font-semibold text-accent"
            : "hover:bg-muted hover:text-foreground",
        )
      }
    >
      <span className="min-w-0 flex-1 truncate">{child.label}</span>
      {badge}
    </NavLink>
  );
}

/**
 * Left menu (P2-T1 port) — wordmark + collapse toggle, the resolved
 * tenant's identity card, session-gated nav groups, and the footer
 * sign-out. The `groups` prop is ALREADY filtered by
 * `visibleNavGroups` (permission/`TenantSetting` gates) — this
 * component never sees an item the session isn't authorized for.
 *
 * The tenant card is display-only: one session = one tenant (`13` §1 —
 * multi-tenant fan-in is a non-goal), so the prototype's workspace-
 * switcher dropdown became a static card; a switcher affordance with
 * no api behind it would be a dead control. The card shows the
 * resolved tenant display name (catalog `name`, `slug` fallback —
 * the only client-visible tenant label until the `/bff/v1/me`
 * surface lands).
 */
export function AppSidebar({
  groups,
  tenantName,
  collapsed,
  onToggleCollapsed,
  mobileOpen,
  onNavigate,
  onSignOut,
  signingOut,
}: {
  groups: AppNavGroup[];
  tenantName: string | undefined;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  mobileOpen: boolean;
  onNavigate: () => void;
  onSignOut: () => void;
  signingOut: boolean;
}) {
  return (
    <aside
      style={{
        // config-engine §2.6's sidebarWidth consumer — the tenant theme
        // writes --studio-sidebar-width on documentElement at paint.
        width: collapsed ? "72px" : "var(--studio-sidebar-width, 248px)",
      }}
      className={cn(
        "fixed inset-y-0 left-0 z-30 flex h-screen flex-none flex-col border-r border-border bg-card transition-all duration-200 lg:sticky lg:translate-x-0",
        mobileOpen
          ? "max-lg:translate-x-0"
          : "max-lg:invisible max-lg:-translate-x-full",
      )}
    >
      <div
        className={cn(
          "flex h-[66px] shrink-0 items-center border-b border-border",
          collapsed ? "justify-center px-0" : "justify-between px-4",
        )}
      >
        {collapsed ? (
          <div className="flex items-center gap-1.5">
            <LogoMini />
            <button
              onClick={onToggleCollapsed}
              aria-label="Expand sidebar"
              className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <PanelLeftOpen size={14} />
            </button>
          </div>
        ) : (
          <>
            <LogoWordmark />
            <button
              onClick={onToggleCollapsed}
              aria-label="Collapse sidebar"
              className="grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <PanelLeftClose size={17} />
            </button>
          </>
        )}
      </div>

      <div
        className={cn(
          "mx-3 mb-1 mt-3 flex h-[52px] items-center gap-2.5 rounded-lg border border-border bg-background px-2.5 text-left text-foreground",
          collapsed ? "justify-center px-0" : "",
        )}
        title={collapsed ? tenantName : undefined}
      >
        <span
          aria-hidden="true"
          className="grid size-8 shrink-0 place-items-center rounded-md bg-accent-10 text-xs font-extrabold text-accent"
        >
          {(tenantName ?? "·").charAt(0).toUpperCase()}
        </span>
        {!collapsed && (
          <span className="min-w-0 flex-1 text-[13px] font-semibold leading-tight">
            <span className="block truncate" data-testid="tenant-name">
              {tenantName ?? "…"}
            </span>
          </span>
        )}
      </div>

      <nav
        aria-label="Application navigation"
        className="flex-1 overflow-y-auto px-2.5 py-3"
      >
        {groups.map((group, gi) => (
          <div
            key={group.title}
            className={cn(
              gi === 0 ? "" : "mt-3 pt-3",
              gi !== 0 && collapsed ? "border-t border-border" : "",
            )}
          >
            {collapsed ? null : (
              <small className="mb-1.5 flex items-center justify-between px-2.5 text-[10px] font-bold tracking-[0.12em] text-muted-foreground">
                {group.title}
                {group.badge == null ? null : (
                  <b className="grid size-[18px] place-items-center rounded-md bg-muted text-[9px] font-bold text-accent">
                    {group.badge}
                  </b>
                )}
              </small>
            )}
            {group.items.map((item) => (
              <NavEntry
                key={item.label}
                item={item}
                collapsed={collapsed}
                onNavigate={onNavigate}
              />
            ))}
          </div>
        ))}
      </nav>

      <div className="border-t border-border px-2.5 py-2.5">
        <span
          aria-disabled="true"
          className={cn(
            "flex h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium text-muted-foreground opacity-50",
            collapsed ? "justify-center px-0" : "",
          )}
          title={collapsed ? "Help & support" : undefined}
        >
          <CircleHelp size={17} className="shrink-0" />
          {!collapsed && "Help & support"}
        </span>
        <button
          type="button"
          onClick={onSignOut}
          disabled={signingOut}
          className={cn(
            "flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50",
            collapsed ? "justify-center px-0" : "",
          )}
          title={collapsed ? "Sign out" : undefined}
        >
          <LogOut size={17} className="shrink-0" />
          {!collapsed && (signingOut ? "Signing out…" : "Sign out")}
        </button>
      </div>
    </aside>
  );
}
