import { EnvBanner } from "@myofficehrm/ui";
import { useCallback, useEffect, useState } from "react";
import { Outlet } from "react-router";

import { AppHeader } from "../components/app/app-header";
import { TopNavigation } from "../components/app/top-navigation";
import { AppSidebar } from "../components/app/app-sidebar";
import { CommandPalette } from "../components/app/command-palette";
import { ENV_BANNER_LABEL } from "../config/env";
import { visibleNavGroups } from "../config/nav";
import { guardedLeave } from "../lib/navigation-guard";
import {
  applyThemeDescriptor,
  layoutOrDefault,
  navGroupsFromMenuDescriptor,
} from "../studio/chrome";
import { useAuth } from "../features/auth/auth-context";
import { ShellSessionProvider } from "../hooks/use-shell";
import { useShellSession } from "../hooks/use-shell-session";
import { useUnreadNotificationsCount } from "../hooks/use-unread-notifications";

const COLLAPSED_KEY = "mo.sidebar.collapsed";

/**
 * App shell (P2-T1 — ported from the `myofficehrm-theme` portal-ui
 * prototype onto the real session): left menu + topbar + content
 * column, with the ⌘K palette and the config-driven env banner.
 *
 * Session wiring: `useShellSession` runs the identity + tenant reads
 * once; `visibleNavGroups` gates the nav data by the session's
 * resolved permissions (and the `TenantSetting` flag map — empty
 * today, fail-closed) — every chrome surface (sidebar, palette,
 * breadcrumbs) reads the SAME gated groups.
 */
export function AppShell() {
  const { signOut } = useAuth();
  const session = useShellSession();
  // The unread badge + bell dot read only once the capabilities row
  // says the module ships — a module-false session never fires the
  // feed read (capability gating applies to fetches too, `00` §3).
  const notificationsOn = session.nav.modules["notifications"] === true;
  const unread = useUnreadNotificationsCount(notificationsOn);
  const badges = { unreadNotifications: unread.count };
  const groups =
    session.menuDescriptor?.source === "definition"
      ? navGroupsFromMenuDescriptor(session.menuDescriptor, session.nav, badges)
      : visibleNavGroups(session.nav, badges);
  const layout = layoutOrDefault(session.layoutDescriptor);
  const topNav = layout === "top-nav" || layout === "hybrid";
  const sidebarNav = !topNav || layout === "hybrid";

  // Web Storage is optional — a browser policy can deny it while
  // session cookies still pass, and an unguarded read/write would
  // crash the shell. The read is guarded (default expanded); the
  // write rides a guarded effect so the state updater stays pure.
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem(COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const effectiveCollapsed = layout === "compact-sidebar" ? true : collapsed;
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem(COLLAPSED_KEY, collapsed ? "1" : "0");
    } catch {
      /* storage unavailable — the preference lives in memory */
    }
  }, [collapsed]);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((v) => !v);
  }, []);

  const onSignOut = useCallback(() => {
    guardedLeave(() => {
      setSigningOut(true);
      void signOut().catch(() => setSigningOut(false));
    });
  }, [signOut]);

  useEffect(() => {
    if (session.themeDescriptor !== null) {
      applyThemeDescriptor(
        session.themeDescriptor,
        session.tenant?.id ?? "unknown",
      );
    }
  }, [session.themeDescriptor, session.tenant?.id]);

  return (
    <div
      className="flex h-screen flex-col bg-background text-foreground"
      data-layout={layout}
    >
      {ENV_BANNER_LABEL === undefined ? null : (
        <EnvBanner label={ENV_BANNER_LABEL} />
      )}
      <div className="flex min-h-0 flex-1">
        {sidebarNav ? (
          <AppSidebar
            groups={groups}
            tenantName={session.tenant?.name ?? session.tenant?.slug}
            onToggleCollapsed={toggleCollapsed}
            mobileOpen={false}
            onNavigate={() => {}}
            onSignOut={onSignOut}
            signingOut={signingOut}
            collapsed={effectiveCollapsed}
          />
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col">
          <AppHeader
            session={session}
            groups={groups}
            unreadNotifications={unread.count}
            sidebarNav={sidebarNav}
          />
          {topNav ? <TopNavigation groups={groups} /> : null}
          {/* `scrollbar-gutter: stable` reserves the scrollbar lane
           *  permanently — without it, pages that switch between
           *  scrollable and non-scrollable content (e.g. Menu Builder
           *  tabs) shift every inner element sideways as the gutter
           *  appears and disappears. */}
          <main className="flex-1 overflow-y-auto [scrollbar-gutter:stable]">
            <div
              className="mx-auto w-full p-4 sm:p-6 lg:p-10"
              style={{
                // config-engine §2.6's contentWidth consumer.
                maxWidth: "var(--studio-content-width, 1600px)",
              }}
            >
              <ShellSessionProvider session={{ ...session, navGroups: groups }}>
                <Outlet />
              </ShellSessionProvider>
            </div>
          </main>
        </div>
      </div>
      <CommandPalette groups={groups} />
    </div>
  );
}
