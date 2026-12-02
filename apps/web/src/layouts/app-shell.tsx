import { EnvBanner } from "@myofficehrm/ui";
import { useCallback, useEffect, useState } from "react";
import { Link, Outlet } from "react-router";

import { AppHeader } from "../components/app/app-header";
import { AppSidebar } from "../components/app/app-sidebar";
import { CommandPalette } from "../components/app/command-palette";
import { ENV_BANNER_LABEL } from "../config/env";
import { visibleNavGroups } from "../config/nav";
import {
  applyThemeDescriptor,
  layoutOrDefault,
  navGroupsFromMenuDescriptor,
} from "../studio/chrome";
import { useAuth } from "../features/auth/auth-context";
import { useGuardedNavigate } from "../hooks/use-guarded-navigate";
import { ShellSessionProvider } from "../hooks/use-shell";
import { useShellSession } from "../hooks/use-shell-session";
import { useUnreadNotificationsCount } from "../hooks/use-unread-notifications";
import { t } from "../i18n";

const COLLAPSED_KEY = "mo.sidebar.collapsed";

/** Top-strip entry — the same guarded-leave binding the sidebar/palette
 *  use: a dirty screen's unsaved-changes dialog intercepts the leave
 *  instead of the strip silently discarding state (P2-T3). */
function TopNavLink({ to, label }: { to: string; label: string }) {
  const guardedNav = useGuardedNavigate();
  return (
    <Link
      to={to}
      onClick={(e) => {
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
      className="rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      {label}
    </Link>
  );
}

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
        {!topNav || layout === "hybrid" ? (
          <AppSidebar
            groups={groups}
            tenantName={session.tenant?.name ?? session.tenant?.slug}
            onToggleCollapsed={toggleCollapsed}
            mobileOpen={mobileOpen}
            onNavigate={closeMobile}
            onSignOut={onSignOut}
            signingOut={signingOut}
            collapsed={effectiveCollapsed}
          />
        ) : null}
        {mobileOpen && (!topNav || layout === "hybrid") ? (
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
          {topNav ? (
            <nav
              aria-label={t("nav.topNavigation")}
              className="flex gap-1 overflow-x-auto border-b border-border bg-card px-4 py-2"
            >
              {groups
                .flatMap((group) =>
                  group.items.flatMap((item) => {
                    // Children of route-less parents (Studio et al.) are
                    // pages in their own right — flatten them into the
                    // strip; the strip is the ONLY nav surface this layout
                    // renders (hybrid excepted), so dropping them strands
                    // the routes.
                    const rows: { to: string; label: string }[] = [];
                    if (item.to !== undefined) {
                      rows.push({ to: item.to, label: item.label });
                    }
                    for (const child of item.children ?? []) {
                      if (child.to === undefined) continue;
                      rows.push({
                        to: child.to,
                        label: `${item.label} › ${child.label}`,
                      });
                    }
                    return rows;
                  }),
                )
                .map((row) => (
                  <TopNavLink key={row.to} to={row.to} label={row.label} />
                ))}
            </nav>
          ) : null}
          <main className="flex-1 overflow-y-auto">
            <div
              className="mx-auto w-full p-4 sm:p-6 lg:p-10"
              style={{
                // config-engine §2.6's contentWidth consumer.
                maxWidth: "var(--studio-content-width, 1600px)",
              }}
            >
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
