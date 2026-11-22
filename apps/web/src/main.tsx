// Import order is load-bearing: base tokens first, then the generated
// scheme blocks ([data-scheme] / .dark) so they win the cascade.
import "@myofficehrm/theme/index.css";
import "virtual:schemes.css";

import { initScheme } from "@myofficehrm/theme";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/app";

initScheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
