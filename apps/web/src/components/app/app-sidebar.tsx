import { cn } from "@myofficehrm/ui";
import {
  CircleHelp,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { NavLink, useLocation } from "react-router";

import type { AppNavGroup, AppNavItem } from "../../config/nav";
import {
  MINI_SIDEBAR_GROUP_KEYS,
  MINI_SIDEBAR_ITEM_KEYS,
} from "../../layouts/module-nav-layout";
import { navItemLandingTo, navItemMatchesPath } from "../../config/nav";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { LogoMini, LogoWordmark } from "../logo";
import { AppLauncher } from "./app-launcher";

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
  groupKey,
  collapsed,
  onNavigate,
}: {
  item: AppNavItem;
  groupKey?: string | undefined;
  collapsed: boolean;
  onNavigate: () => void;
}) {
  const location = useLocation();
  const landingTo = navItemLandingTo(item);
  const onClick = useGuardedClick(landingTo ?? "", onNavigate);
  const Icon = item.icon;
  const title = collapsed ? item.label : undefined;
  const rowCx = collapsed ? cn(ITEM_CX, "justify-center px-0") : ITEM_CX;
  const active = navItemMatchesPath(item, location.pathname);
  const badge =
    item.badge == null ? null : (
      <b className="grid size-[18px] place-items-center rounded-md bg-muted text-[9px] font-bold text-accent">
        {item.badge}
      </b>
    );

  if (landingTo === undefined) {
    // No shipped route anywhere beneath the item — the established
    // unshipped-module affordance. Structural parents whose children DO
    // ship land on their first child instead (no route moves).
    return (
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
    );
  }

  // Tenant-configured parents (and any future parent without a
  // mini-sidebar binding) keep their children inline — the mini-sidebar
  // bindings only exist for the builtin module routes, so without this
  // fallback a configured child's only desktop sidebar access vanishes.
  const miniSidebarBound =
    (item.key !== undefined && MINI_SIDEBAR_ITEM_KEYS.has(item.key)) ||
    (groupKey !== undefined && MINI_SIDEBAR_GROUP_KEYS.has(groupKey));
  const inlineChildren =
    !collapsed && !miniSidebarBound ? (item.children ?? []) : [];

  return (
    <>
      <NavLink
        to={landingTo}
        title={title}
        onClick={onClick}
        className={cn(
          rowCx,
          active
            ? "bg-accent-10 font-semibold text-accent"
            : "hover:bg-muted hover:text-foreground",
        )}
      >
        <Icon size={17} className="shrink-0" />
        {!collapsed && (
          <>
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {badge}
          </>
        )}
      </NavLink>
      {inlineChildren.length > 0 ? (
        <div className="ml-6 border-l border-border pl-2">
          {inlineChildren.map((child) => (
            <InlineChildRow
              key={child.key ?? child.label}
              child={child}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      ) : null}
    </>
  );
}

function InlineChildRow({
  child,
  onNavigate,
}: {
  child: AppNavItem["children"] extends (infer C)[] | undefined ? C : never;
  onNavigate: () => void;
}) {
  const location = useLocation();
  const onClick = useGuardedClick(child.to ?? "", onNavigate);
  if (child.to === undefined) {
    return (
      <span
        aria-disabled="true"
        className={cn(ITEM_CX, "h-8 cursor-default text-xs opacity-50")}
      >
        <span className="min-w-0 flex-1 truncate">{child.label}</span>
      </span>
    );
  }
  const childActive =
    location.pathname === child.to ||
    location.pathname.startsWith(`${child.to}/`);
  return (
    <NavLink
      to={child.to}
      onClick={onClick}
      aria-current={childActive ? "page" : undefined}
      className={cn(
        ITEM_CX,
        "h-8 text-xs",
        childActive
          ? "bg-accent-10 font-semibold text-accent"
          : "hover:bg-muted hover:text-foreground",
      )}
    >
      <span className="min-w-0 flex-1 truncate">{child.label}</span>
    </NavLink>
  );
}

/**
 * Left menu (P2-T1 port) — launcher + wordmark + collapse toggle, the
 * resolved tenant's identity card, session-gated nav groups, and the
 * footer sign-out. The `groups` prop is ALREADY filtered by
 * `visibleNavGroups` (permission/`TenantSetting` gates) — this
 * component never sees an item the session isn't authorized for.
 *
 * Builtin parent module rows do not expand their children inline:
 * children live in the module mini-sidebar once the parent destination
 * opens. Parents without a mini-sidebar binding — tenant-configured
 * items above all — keep inline child rows so the desktop sidebar flow
 * never loses a configured shortcut. A route-less structural parent
 * lands on its first shipped child, preserving every existing URL.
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
          collapsed ? "justify-center px-0" : "justify-between px-3",
        )}
      >
        {collapsed ? (
          <div className="flex flex-col items-center gap-0.5">
            <div className="flex items-center gap-1">
              <AppLauncher groups={groups} />
              <LogoMini />
            </div>
            <button
              onClick={onToggleCollapsed}
              aria-label="Expand sidebar"
              className="grid size-5 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <PanelLeftOpen size={13} />
            </button>
          </div>
        ) : (
          <>
            <div className="flex min-w-0 items-center gap-2">
              <AppLauncher groups={groups} />
              <LogoWordmark />
            </div>
            <button
              onClick={onToggleCollapsed}
              aria-label="Collapse sidebar"
              className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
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
                groupKey={group.key}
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
