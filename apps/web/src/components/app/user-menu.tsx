import type { MeData } from "@myofficehrm/contracts";
import {
  Avatar,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@myofficehrm/ui";
import {
  ArrowLeftRight,
  ChevronDown,
  LogOut,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { useNavigate } from "react-router";

import { useAuth } from "../../features/auth/auth-context";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { t } from "../../i18n";
import { guardedLeave } from "../../lib/navigation-guard";

/** "Alpha Admin" → "AA" — avatar initials from the session name. */
function initialsOf(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  const initials = parts
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
  return initials === "" ? "?" : initials;
}

/**
 * Header user menu (P2-T1) — identity from `GET /auth/me` (name +
 * email), the resolved tenant line (`/tenancy/context` `name`,
 * `slug` fallback — the plan line is not client-visible until `13`
 * §1's `/bff/v1/me` lands; recorded in the card evidence), and sign-out
 * through the existing `useAuth().signOut` path — RequireAuth takes
 * the /login redirect from the context transition.
 *
 * There is no per-user scheme control by design — org colour scheme
 * is admin-set per-tenant (`17` §9), administered by the Organization →
 * Colour scheme card; light/dark stays in header chrome (`ModeToggle`).
 */
export function UserMenu({
  me,
  tenantName,
}: {
  me: MeData;
  tenantName: string | undefined;
}) {
  const { signOut, switchTenant, memberships } = useAuth();
  // Guarded (P2-T3): a dirty screen's unsaved-changes dialog intercepts
  // the leave instead of the menu silently discarding in-progress edits.
  const guardedNav = useGuardedNavigate();
  const navigate = useNavigate();
  const name = me.user.displayName;
  // adr/0008 — leaving the tenant keeps the platform session; the
  // picker re-enters through select-tenant (the server re-verifies).
  const canSwitch = memberships.filter((m) => m.status === "active").length > 1;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          aria-label="User menu"
          className="flex items-center gap-2 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-muted"
        >
          <Avatar initials={initialsOf(name)} size="sm" />
          <span className="hidden text-[13px] font-semibold leading-tight text-foreground sm:block">
            {name}
          </span>
          <ChevronDown
            size={14}
            className="hidden text-muted-foreground sm:block"
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-sm font-semibold text-foreground">
          {name}
          <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
            {me.user.email}
          </span>
          {tenantName === undefined ? null : (
            <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
              Workspace: {tenantName}
            </span>
          )}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => guardedNav("/profile")}>
          <UserRound size={14} aria-hidden="true" />
          {t("userMenu.profile")}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => guardedNav("/account/security")}>
          <ShieldCheck size={14} aria-hidden="true" />
          {t("userMenu.accountSecurity")}
        </DropdownMenuItem>
        {canSwitch && (
          <DropdownMenuItem
            onSelect={() =>
              guardedLeave(
                () =>
                  void switchTenant().then(() => navigate("/select-tenant")),
              )
            }
          >
            <ArrowLeftRight size={14} aria-hidden="true" />
            Switch organization
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => guardedLeave(() => void signOut())}>
          <LogOut size={14} aria-hidden="true" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Identity read still in flight (the placeholder UserBadge's loading
 *  affordance carried forward). */
export function UserMenuSkeleton() {
  return (
    <div
      className="flex items-center gap-3"
      role="status"
      aria-label="Loading identity"
    >
      <span className="size-7 animate-pulse rounded-full bg-muted" />
      <span className="hidden h-4 w-24 animate-pulse rounded bg-muted sm:block" />
    </div>
  );
}

/** Identity read failed — the retry affordance UserBadge established;
 *  a dead session never reaches here (`onSessionCleared` → guard). */
export function UserMenuFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex items-center gap-2" role="alert">
      <span className="text-xs text-muted-foreground">
        Identity unavailable
      </span>
      <Button variant="ghost" size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}
