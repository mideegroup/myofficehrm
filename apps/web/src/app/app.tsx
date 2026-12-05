import { Toaster } from "@myofficehrm/ui";
import { RouterProvider } from "react-router/dom";
import { AuthProvider } from "../features/auth/auth-context";
import { router } from "../routes/router";

/** App root — providers wrap the router mount here as they land (spec 02 §11).
 *  `<Toaster/>` mounts the package's sonner surface so toast-reporting
 *  patterns (`FileUpload`, `SettingsCard` saves) have somewhere to
 *  render (P2-T3 feedback taxonomy). */
export function App() {
  return (
    <AuthProvider>
      <RouterProvider router={router} />
      <Toaster />
    </AuthProvider>
  );
}
