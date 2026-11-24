import { RouterProvider } from "react-router";
import { AuthProvider } from "../features/auth/auth-context";
import { router } from "../routes/router";

/** App root — providers wrap the router mount here as they land (spec 02 §11). */
export function App() {
  return (
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>
  );
}
