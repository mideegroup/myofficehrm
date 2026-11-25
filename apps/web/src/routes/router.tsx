import { createBrowserRouter } from "react-router";
import { LoginPage } from "../features/auth/login-page";
import { ForgotPasswordPage } from "../features/auth/forgot-password-page";
import { ResetPasswordPage } from "../features/auth/reset-password-page";
import { RequireAuth } from "../features/auth/require-auth";
import { DashboardPage } from "../features/dashboard/dashboard-page";
import { AppShell } from "../layouts/app-shell";
import { ErrorPage } from "./error-page";
import { RouteError } from "./route-error";

/**
 * Route table. The pathless inner route is a boundary-only layer: its
 * `errorElement` renders render failures in place of the `<Outlet/>`
 * so the shell chrome survives a broken page (React Router supplies
 * the `<Outlet/>` for element-less routes). `403` is the explicit
 * permission-denied target future guards navigate to; `*` is the
 * route catch-all.
 */
export const router = createBrowserRouter([
  {
    path: "/login",
    element: <LoginPage />,
    errorElement: <RouteError standalone />,
  },
  {
    path: "/forgot-password",
    element: <ForgotPasswordPage />,
    errorElement: <RouteError standalone />,
  },
  {
    path: "/reset-password",
    element: <ResetPasswordPage />,
    errorElement: <RouteError standalone />,
  },
  {
    path: "/",
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    errorElement: <RouteError standalone />,
    children: [
      {
        errorElement: <RouteError />,
        children: [
          { index: true, element: <DashboardPage /> },
          { path: "403", element: <ErrorPage code="403" /> },
          { path: "*", element: <ErrorPage code="404" /> },
        ],
      },
    ],
  },
]);
