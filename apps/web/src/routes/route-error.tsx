import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import { useRouteError } from "react-router";

import { ApiError } from "../services/api";
import { ErrorPage } from "./error-page";

/**
 * Router `errorElement` (P2-T2) — render failures land here instead of
 * React Router's default error surface. A thrown `PERMISSION_DENIED`
 * `ApiError` (a future loader/guard refusing the surface) maps to the
 * 403 page; anything else is the 500 shape with its retry affordance.
 *
 * `standalone` centers it full-viewport — used on the top-level routes
 * (login, the password-reset pair, and the `/` shell route itself,
 * where the shell chrome may be the thing that failed). Inside the
 * shell, `ErrorPage`'s own `min-h-[60vh]` fill carries it.
 */
export function RouteError({ standalone = false }: { standalone?: boolean }) {
  const error = useRouteError();
  const code =
    error instanceof ApiError && error.is(AUTH_ERROR_CODES.PERMISSION_DENIED)
      ? "403"
      : "500";
  if (!standalone) return <ErrorPage code={code} />;
  return (
    <main className="grid min-h-screen place-items-center bg-background px-6">
      <div className="w-full max-w-[560px]">
        <ErrorPage code={code} />
      </div>
    </main>
  );
}
