import { Skeleton } from "@myofficehrm/ui";
import type { ReactNode } from "react";

import { navGateVisible } from "../../config/nav";
import { useShell } from "../../hooks/use-shell";
import { ErrorPage } from "../../routes/error-page";

/**
 * The route-side half of nav gating (P3-T9, `00` §3): hiding a nav
 * item is never authorization — the ROUTE also refuses when the
 * session lacks the gate. `module`/`permission`/`feature` name the
 * same keys `AppNavItem` declares; the check reuses `navGateVisible`
 * so a route can never disagree with its nav entry.
 *
 * While the session reads are in flight the gate renders a content
 * skeleton (the gate can't evaluate yet); a failed session read gets
 * the shell's retry surface rather than a false 403.
 */
export function RequireGate({
  module,
  permission,
  feature,
  children,
}: {
  module?: string;
  permission?: string;
  feature?: string;
  children: ReactNode;
}) {
  const session = useShell();
  const ready = session.me !== null && session.capabilities !== null;

  if (!ready) {
    return session.failed ? (
      <ErrorPage code="500" />
    ) : (
      <div className="space-y-4" aria-busy="true">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  const visible = navGateVisible(
    {
      ...(module === undefined ? {} : { module }),
      ...(permission === undefined ? {} : { permission }),
      ...(feature === undefined ? {} : { feature }),
    },
    session.nav,
  );

  return visible ? children : <ErrorPage code="403" />;
}
