import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router";

import { useAuth } from "./auth-context";

/**
 * Route guard — unauthenticated traffic goes to /login with the
 * attempted location in `state.from` so deep links (e.g. /employees)
 * return to their target after sign-in. `booting` never reaches here:
 * AuthProvider gates the whole tree on the bootstrap probe.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth();
  const location = useLocation();

  if (status !== "authenticated") {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: location.pathname + location.search }}
      />
    );
  }
  return children;
}
