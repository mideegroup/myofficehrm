import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router";

import { useAuth } from "./auth-context";

/**
 * Route guard (adr/0008) — unauthenticated traffic goes to /login with
 * the attempted location in `state.from` so deep links return to their
 * target after sign-in. An authenticated platform session that has not
 * entered a tenant goes to the tenant picker (or the MFA enrollment gate
 * when the chosen tenant demands it). `booting` never reaches here:
 * AuthProvider gates the whole tree on the bootstrap probe.
 */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status, tenant, entryGate } = useAuth();
  const location = useLocation();
  const from = location.pathname + location.search;

  if (status !== "authenticated") {
    return <Navigate to="/login" replace state={{ from }} />;
  }
  if (tenant === null) {
    return (
      <Navigate
        to={
          entryGate?.kind === "mfa-enrollment"
            ? "/mfa-enroll"
            : "/select-tenant"
        }
        replace
        state={{ from }}
      />
    );
  }
  return children;
}
