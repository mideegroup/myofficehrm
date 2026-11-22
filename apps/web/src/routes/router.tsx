import { createBrowserRouter } from "react-router";
import { DashboardPage } from "../features/dashboard/dashboard-page";
import { AppShell } from "../layouts/app-shell";
import { NotFoundPage } from "./not-found";

export const router = createBrowserRouter([
  {
    path: "/",
    element: <AppShell />,
    children: [
      { index: true, element: <DashboardPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
]);
