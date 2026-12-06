import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  NotificationList,
  Skeleton,
  type AppNotification,
} from "@myofficehrm/ui";
import type { EssNotificationItem } from "@myofficehrm/contracts";
import {
  Ban,
  Bell,
  CalendarDays,
  CheckCircle,
  ChevronRight,
  FileWarning,
  Search,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { useLocation } from "react-router";

import { type AppNavGroup, pageTitleFor } from "../../config/nav";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import type { ShellSession } from "../../hooks/use-shell-session";
import { formatRelativeTime, t } from "../../i18n";
import { essApi } from "../../services/ess";
import { ModeToggle } from "../mode-toggle";
import { LogoWordmark } from "../logo";
import { AppLauncher } from "./app-launcher";
import { UserMenu, UserMenuFailed, UserMenuSkeleton } from "./user-menu";

/** Opens the ⌘K palette — the same `moh:command-palette` window event
 *  the prototype used, so the header button and the key chord share
 *  one open path. */
export function openCommandPalette(): void {
  window.dispatchEvent(new Event("moh:command-palette"));
}

/** Notification `type` → row icon — the outbox type's glance cue. */
const NOTIFICATION_ICONS: Record<string, LucideIcon> = {
  "leave.requested": CalendarDays,
  "leave.approved": CheckCircle,
  "leave.rejected": XCircle,
  "leave.cancelled": Ban,
  "document.expiring": FileWarning,
};

function toAppNotification(n: EssNotificationItem): AppNotification {
  return {
    icon: NOTIFICATION_ICONS[n.type] ?? Bell,
    text: n.payload.title,
    time: formatRelativeTime(n.createdAt),
    unread: n.readAt === null,
  };
}

/**
 * The bell's live feed (P3-T9) — the latest handful of the caller's
 * own notifications; the inbox page owns read-state. Fetched on open
 * so the preview never renders a stale feed; capability-false
 * sessions never see the affordance at all (`00` §3 — the dropdown
 * is the same gated surface as the nav item).
 */
function NotificationsBell({ unreadCount }: { unreadCount: number }) {
  const [items, setItems] = useState<EssNotificationItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const guardedNav = useGuardedNavigate();

  const load = () => {
    setFailed(false);
    essApi
      .listNotifications({ limit: 6 })
      .then((page) => setItems(page.items))
      .catch(() => setFailed(true));
  };

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) load();
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          aria-label={t("notifications.bell.aria")}
          className="relative grid size-9 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Bell size={19} />
          {unreadCount > 0 && (
            <i
              aria-label={t("notifications.markRead")}
              className="absolute right-1.5 top-1.5 size-2 rounded-full bg-accent"
            />
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80 p-3">
        <DropdownMenuLabel className="text-sm font-semibold text-foreground">
          {t("notifications.title")}
        </DropdownMenuLabel>
        {failed ? (
          <div className="px-2.5 py-6 text-center">
            <p className="text-xs text-muted-foreground">
              {t("errors.NETWORK_ERROR")}
            </p>
            <Button variant="secondary" size="sm" onClick={load}>
              {t("common.retry")}
            </Button>
          </div>
        ) : items === null ? (
          <div className="grid gap-2 px-2.5 py-3">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ) : (
          <NotificationList
            notifications={items.map(toAppNotification)}
            footer={
              <div className="mt-2 border-t border-border pt-2">
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full"
                  onClick={() => guardedNav("/notifications")}
                >
                  {t("notifications.viewAll")}
                </Button>
              </div>
            }
          />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Top chrome (P2-T1 port) — the additive launcher's mobile home,
 * tenant + breadcrumb, the ⌘K search affordance, notifications, the light/dark
 * `ModeToggle` (the prototype index page's icon button), and the
 * session user menu. There is deliberately no chrome-level scheme
 * picker: org colour scheme is admin-set per-tenant (spec `17` §9
 * ThemeToken), not a per-user control — its administration lands with
 * the Organization → Colour scheme card.
 *
 * Adaptations from the prototype: the breadcrumb's tenant segment is
 * the resolved display name (catalog `name`, `slug` fallback — real
 * session data, not a fixture string); the bell renders the live
 * `/bff/v1/notifications` feed under the `notifications` module
 * capability (P3-T9); the dead help button is dropped
 * (a control that does nothing is a defect — the sidebar footer keeps
 * the prototype's disabled "Help & support" affordance).
 */
export function AppHeader({
  session,
  groups,
  unreadNotifications = 0,
  sidebarNav,
}: {
  session: ShellSession;
  groups: AppNavGroup[];
  unreadNotifications?: number;
  sidebarNav: boolean;
}) {
  const { pathname } = useLocation();
  const title = pageTitleFor(pathname, session.nav, groups);
  const tenantLabel = session.tenant?.name ?? session.tenant?.slug;
  const notificationsOn = session.nav.modules["notifications"] === true;

  return (
    <header className="sticky top-0 z-20 flex h-[66px] items-center justify-between gap-4 border-b border-border bg-card px-4 sm:px-6 lg:px-10">
      <div className="flex min-w-0 items-center gap-3">
        {sidebarNav ? (
          // With a desktop sidebar the launcher lives beside the sidebar
          // logo; below lg the sidebar is absent and this is the ONLY
          // navigation control (owner ruling: no hamburger duplicate).
          <div className="lg:hidden">
            <AppLauncher groups={groups} />
          </div>
        ) : (
          // top-nav has no sidebar, so the header owns the logo pairing.
          <div className="flex items-center gap-2">
            <AppLauncher groups={groups} />
            <LogoWordmark className="hidden lg:inline-block" />
          </div>
        )}
        <nav
          className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
          aria-label="Breadcrumb"
        >
          {tenantLabel === undefined ? null : (
            <>
              <span
                className="hidden truncate sm:inline"
                data-testid="tenant-name"
              >
                {tenantLabel}
              </span>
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

        {notificationsOn && (
          <NotificationsBell unreadCount={unreadNotifications} />
        )}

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
