import { useCallback, type MouseEvent } from "react";
import { useLocation, useNavigate } from "react-router";

import { guardedLeave } from "../lib/navigation-guard";

/**
 * The router binding of `navigationGuard` (P2-T3): returns a
 * `navigate`-shaped function that consults the registered dirty-form
 * guard before leaving. Every in-shell navigation surface (sidebar,
 * module rail, palette) routes through this so a dirty screen's
 * unsaved-changes dialog intercepts the leave instead of the link
 * silently discarding state.
 *
 * A navigation to the CURRENT path is not a leave — nothing unmounts,
 * nothing is discarded — so it bypasses the guard entirely: the
 * caller's extras still fire (closing a drawer/menu), but no history
 * entry is pushed — `navigate("/")` on `/` would leave Back pointing
 * at the same screen.
 *
 * `extras` runs inside the guarded callback — side effects that belong
 * to the navigation itself (closing a mobile menu) so they don't fire
 * when the guard defers the leave.
 */
export function useGuardedNavigate() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  return useCallback(
    (to: string, extras?: () => void) => {
      if (to === pathname) {
        extras?.();
        return;
      }
      guardedLeave(() => {
        extras?.();
        navigate(to);
      });
    },
    [navigate, pathname],
  );
}

/** `useGuardedNavigate` as a link's click handler. Only a plain primary
 *  click is ours to consult — modifier clicks (new tab/window),
 *  non-primary buttons and already-handled events keep native
 *  behaviour. */
export function useGuardedClick(to: string, extras?: () => void) {
  const guardedNav = useGuardedNavigate();
  return (e: MouseEvent) => {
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
    guardedNav(to, extras);
  };
}
