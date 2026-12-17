import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router";

import { useAuth } from "./auth-context";

/**
 * Platform-session guard — for surfaces that read/write the GLOBAL
 * Account and need no entered tenant (`/account/security`). Unlike
 * `RequireAuth` this never redirects to the tenant picker: a user whose
 * last membership was revoked has no workspace to enter, and locking
 * them out of their own credential management is exactly the trap this
 * guard exists to avoid. Unauthenticated traffic still goes to /login
 * with the attempted location in `state.from`.
 */
export function RequirePlatformSession({ children }: { children: ReactNode }) {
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
