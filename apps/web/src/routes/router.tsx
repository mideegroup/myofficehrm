import { createBrowserRouter, type RouteObject } from "react-router";
import { LoginPage } from "../features/auth/login-page";
import { ForgotPasswordPage } from "../features/auth/forgot-password-page";
import { ResetPasswordPage } from "../features/auth/reset-password-page";
import { EmailChangeConfirmPage } from "../features/auth/email-change-confirm-page";
import { MfaEnrollPage } from "../features/auth/mfa-enroll-page";
import { RequireAuth } from "../features/auth/require-auth";
import { TenantPickerPage } from "../features/auth/tenant-picker-page";
import { DashboardPage } from "../features/dashboard/dashboard-page";
import { EmployeeDetailPage } from "../features/employees/employee-detail-page";
import { EmployeesPage } from "../features/employees/employees-page";
import { AccountSecurityStandalone } from "../features/account/account-security-standalone";
import { RequirePlatformSession } from "../features/auth/require-platform-session";
import { LockedRecordsPage } from "../features/record-locks/locked-records-page";
import { LookupDataDetailPage } from "../features/admin/lookup-data/lookup-data-detail-page";
import { LookupDataPage } from "../features/admin/lookup-data/lookup-data-page";
import { ProfilePage } from "../features/profile/profile-page";
import {
  StudioDashboardsPage,
  StudioDefinitionsPage,
  StudioFieldsPage,
  StudioFormsPage,
  StudioLayoutPage,
  StudioMenusPage,
  StudioThemesPage,
} from "../features/studio/studio-pages";
import { NavigationGuardHost } from "../components/app/navigation-guard-host";
import { RequireGate } from "../components/app/require-gate";
import { AdminLeavePage } from "../features/leave/admin-leave-page";
import { WorkflowAdminPage } from "../features/workflows/workflow-admin-page";
import { ReportAdminPage } from "../features/reports/report-admin-page";
import { ApprovalsPage } from "../features/leave/approvals-page";
import { LeavePage } from "../features/leave/leave-page";
import { RequestDetailPage } from "../features/leave/request-detail-page";
import { RequestFormPage } from "../features/leave/request-form-page";
import { TeamPage } from "../features/leave/team-page";
import { NotificationsPage } from "../features/notifications/notifications-page";
import { AppShell } from "../layouts/app-shell";
import {
  MaintenanceModuleLayout,
  PeopleModuleLayout,
  StudioModuleLayout,
  TimeLeaveModuleLayout,
} from "../layouts/module-nav-layout";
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
const routes: RouteObject[] = [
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
  // PR-D — the emailed email-change links land here (public,
  // token-carrying): confirm verifies the NEW address.
  {
    path: "/email-change/confirm",
    element: <EmailChangeConfirmPage />,
    errorElement: <RouteError standalone />,
  },
  // adr/0008 — the second step of the token exchange (platform session,
  // no tenant entered yet) and the MFA enrollment gate.
  {
    path: "/select-tenant",
    element: <TenantPickerPage />,
    errorElement: <RouteError standalone />,
  },
  {
    path: "/mfa-enroll",
    element: <MfaEnrollPage />,
    errorElement: <RouteError standalone />,
  },
  // The Account self-service surface is platform-scoped, not tenant
  // work — it stands outside the app shell behind a platform-session
  // guard so a user with no usable membership can still reach their
  // credentials (the shell requires an entered tenant).
  {
    path: "/account/security",
    element: (
      <RequirePlatformSession>
        <AccountSecurityStandalone />
      </RequirePlatformSession>
    ),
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
          {
            element: <TimeLeaveModuleLayout />,
            children: [
              {
                path: "leave",
                element: (
                  <RequireGate module="leave">
                    <LeavePage />
                  </RequireGate>
                ),
              },
              {
                path: "leave/new",
                element: (
                  <RequireGate module="leave">
                    <RequestFormPage />
                  </RequireGate>
                ),
              },
              {
                path: "leave/requests/:id",
                element: (
                  <RequireGate module="leave">
                    <RequestDetailPage />
                  </RequireGate>
                ),
              },
              {
                path: "leave/requests/:id/edit",
                element: (
                  <RequireGate module="leave">
                    <RequestFormPage edit />
                  </RequireGate>
                ),
              },
              {
                path: "approvals",
                element: (
                  <RequireGate module="approvals">
                    <ApprovalsPage />
                  </RequireGate>
                ),
              },
              {
                path: "team",
                element: (
                  <RequireGate module="leave" permission="team:read">
                    <TeamPage />
                  </RequireGate>
                ),
              },
            ],
          },
          {
            path: "notifications",
            element: (
              <RequireGate module="notifications">
                <NotificationsPage />
              </RequireGate>
            ),
          },
          {
            element: <PeopleModuleLayout />,
            children: [
              {
                path: "employees",
                element: (
                  <RequireGate permission="employee:read">
                    <EmployeesPage />
                  </RequireGate>
                ),
              },
              {
                path: "employees/:id",
                element: (
                  <RequireGate permission="employee:read">
                    <EmployeeDetailPage />
                  </RequireGate>
                ),
              },
            ],
          },
          { path: "profile", element: <ProfilePage /> },
          {
            element: <MaintenanceModuleLayout />,
            children: [
              {
                path: "admin/leave",
                element: (
                  <RequireGate module="leave" permission="leave:read">
                    <AdminLeavePage />
                  </RequireGate>
                ),
              },
              {
                path: "admin/workflows",
                element: (
                  <RequireGate permission="workflow:read">
                    <WorkflowAdminPage />
                  </RequireGate>
                ),
              },
              {
                path: "admin/lookup-data",
                element: (
                  <RequireGate permission="lookup-data:read">
                    <LookupDataPage />
                  </RequireGate>
                ),
              },
              {
                path: "admin/lookup-data/:listId",
                element: (
                  <RequireGate permission="lookup-data:read">
                    <LookupDataDetailPage />
                  </RequireGate>
                ),
              },
              {
                path: "admin/record-locks",
                element: (
                  <RequireGate permission="record-locks:read">
                    <LockedRecordsPage />
                  </RequireGate>
                ),
              },
            ],
          },
          {
            path: "admin/reports",
            element: (
              <RequireGate permission="report:read">
                <ReportAdminPage />
              </RequireGate>
            ),
          },
          {
            element: <StudioModuleLayout />,
            children: [
              {
                path: "studio/fields",
                element: (
                  <RequireGate permission="studio:read">
                    <StudioFieldsPage />
                  </RequireGate>
                ),
              },
              {
                path: "studio/forms",
                element: (
                  <RequireGate permission="studio:read">
                    <StudioFormsPage />
                  </RequireGate>
                ),
              },
              {
                path: "studio/menus",
                element: (
                  <RequireGate permission="studio:read">
                    <StudioMenusPage />
                  </RequireGate>
                ),
              },
              {
                path: "studio/dashboards",
                element: (
                  <RequireGate permission="studio:read">
                    <StudioDashboardsPage />
                  </RequireGate>
                ),
              },
              {
                path: "studio/themes",
                element: (
                  <RequireGate permission="studio:read">
                    <StudioThemesPage />
                  </RequireGate>
                ),
              },
              {
                path: "studio/layout",
                element: (
                  <RequireGate permission="studio:read">
                    <StudioLayoutPage />
                  </RequireGate>
                ),
              },
              {
                path: "studio/definitions",
                element: (
                  <RequireGate permission="studio:read">
                    <StudioDefinitionsPage />
                  </RequireGate>
                ),
              },
            ],
          },
          { path: "403", element: <ErrorPage code="403" /> },
          { path: "*", element: <ErrorPage code="404" /> },
        ],
      },
    ],
  },
];

/** The guard host is the root of every route, so it also covers the
 *  screens that stand outside `AppShell` (`/account/security`). */
export const router = createBrowserRouter([
  { element: <NavigationGuardHost />, children: routes },
]);
