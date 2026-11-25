import { useCallback } from "react";
import { useNavigate } from "react-router";

import { guardedLeave } from "../lib/navigation-guard";

/**
 * The router binding of `navigationGuard` (P2-T3): returns a
 * `navigate`-shaped function that consults the registered dirty-form
 * guard before leaving. Every in-shell navigation surface (sidebar,
 * module rail, palette) routes through this so a dirty screen's
 * unsaved-changes dialog intercepts the leave instead of the link
 * silently discarding state.
 *
 * `extras` runs inside the guarded callback — side effects that belong
 * to the navigation itself (closing a mobile menu) so they don't fire
 * when the guard defers the leave.
 */
export function useGuardedNavigate() {
  const navigate = useNavigate();
  return useCallback(
    (to: string, extras?: () => void) => {
      guardedLeave(() => {
        extras?.();
        navigate(to);
      });
    },
    [navigate],
  );
}
