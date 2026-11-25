import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@myofficehrm/ui";
import { Bell, ChevronRight, Menu, Search } from "lucide-react";
import { useLocation } from "react-router";

import { pageTitleFor } from "../../config/nav";
import type { ShellSession } from "../../hooks/use-shell-session";
import { ModeToggle } from "../mode-toggle";
import { UserMenu, UserMenuFailed, UserMenuSkeleton } from "./user-menu";

/** Opens the ⌘K palette — the same `moh:command-palette` window event
 *  the prototype used, so the header button and the key chord share
 *  one open path. */
export function openCommandPalette(): void {
  window.dispatchEvent(new Event("moh:command-palette"));
}

/**
 * Top chrome (P2-T1 port) — mobile menu toggle, tenant + breadcrumb,
 * the ⌘K search affordance, notifications, the light/dark
 * `ModeToggle` (the prototype index page's icon button), and the
 * session user menu. There is deliberately no chrome-level scheme
 * picker: org colour scheme is admin-set per-tenant (spec `17` §9
 * ThemeToken), not a per-user control — its administration lands with
 * the Organization → Colour scheme card.
 *
 * Adaptations from the prototype: the breadcrumb's tenant segment is
 * the resolved display name (catalog `name`, `slug` fallback — real
 * session data, not a fixture string); the
 * bell opens an honest empty state — no notifications feed exists yet
 * and mock entries would be fake data; the dead help button is dropped
 * (a control that does nothing is a defect — the sidebar footer keeps
 * the prototype's disabled "Help & support" affordance).
 */
export function AppHeader({
  session,
  onToggleMenu,
}: {
  session: ShellSession;
  onToggleMenu: () => void;
}) {
  const { pathname } = useLocation();
  const title = pageTitleFor(pathname, session.nav);
  const tenantLabel = session.tenant?.name ?? session.tenant?.slug;

  return (
    <header className="sticky top-0 z-20 flex h-[66px] items-center justify-between gap-4 border-b border-border bg-card px-4 sm:px-6 lg:px-10">
      <div className="flex min-w-0 items-center gap-3">
        <button
          onClick={onToggleMenu}
          aria-label="Toggle navigation"
          className="grid size-9 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground lg:hidden"
        >
          <Menu size={20} />
        </button>
        <nav
          className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
          aria-label="Breadcrumb"
        >
          {tenantLabel === undefined ? null : (
            <>
              <span className="hidden truncate sm:inline">{tenantLabel}</span>
              <ChevronRight size={14} className="hidden sm:inline" />
            </>
          )}
          <b className="font-semibold text-foreground">{title}</b>
        </nav>
      </div>

      <div className="flex items-center gap-2">
        <button
          onClick={openCommandPalette}
          className="hidden h-9 w-60 items-center gap-2 rounded-lg border border-input bg-background px-2.5 text-muted-foreground transition-colors hover:border-accent-30 hover:text-foreground md:flex"
        >
          <Search size={16} />
          <span className="min-w-0 flex-1 text-left text-sm">
            Jump to a page…
          </span>
          <kbd className="rounded border border-border px-1.5 py-0.5 text-[9px] text-muted-foreground">
            ⌘ K
          </kbd>
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              aria-label="Notifications"
              className="grid size-9 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <Bell size={19} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-80 p-3">
            <DropdownMenuLabel className="text-sm font-semibold text-foreground">
              Notifications
            </DropdownMenuLabel>
            <DropdownMenuItem
              disabled
              className="justify-center text-xs text-muted-foreground"
            >
              No notifications yet.
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <ModeToggle />

        {session.failed ? (
          <UserMenuFailed onRetry={session.retry} />
        ) : session.me === null ? (
          <UserMenuSkeleton />
        ) : (
          <UserMenu me={session.me} tenantName={tenantLabel} />
        )}
      </div>
    </header>
  );
}
