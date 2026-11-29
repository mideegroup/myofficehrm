import { EnvBanner } from "@myofficehrm/ui";
import { useCallback, useEffect, useState } from "react";
import { Outlet } from "react-router";

import { AppHeader } from "../components/app/app-header";
import { AppSidebar } from "../components/app/app-sidebar";
import { CommandPalette } from "../components/app/command-palette";
import { ENV_BANNER_LABEL } from "../config/env";
import { visibleNavGroups } from "../config/nav";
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
  const groups = visibleNavGroups(session.nav, {
    unreadNotifications: unread.count,
  });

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
  const [mobileOpen, setMobileOpen] = useState(false);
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

  const closeMobile = useCallback(() => setMobileOpen(false), []);

  const onSignOut = useCallback(() => {
    setSigningOut(true);
    void signOut().catch(() => setSigningOut(false));
  }, [signOut]);

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      {ENV_BANNER_LABEL === undefined ? null : (
        <EnvBanner label={ENV_BANNER_LABEL} />
      )}
      <div className="flex min-h-0 flex-1">
        <AppSidebar
          groups={groups}
          tenantName={session.tenant?.name ?? session.tenant?.slug}
          collapsed={collapsed}
          onToggleCollapsed={toggleCollapsed}
          mobileOpen={mobileOpen}
          onNavigate={closeMobile}
          onSignOut={onSignOut}
          signingOut={signingOut}
        />
        {mobileOpen ? (
          <button
            aria-label="Close navigation"
            onClick={closeMobile}
            className="fixed inset-0 z-20 bg-foreground/40 lg:hidden"
          />
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col">
          <AppHeader
            session={session}
            unreadNotifications={unread.count}
            onToggleMenu={() => setMobileOpen((v) => !v)}
          />
          <main className="flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-[1600px] p-4 sm:p-6 lg:p-10">
              <ShellSessionProvider session={session}>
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
