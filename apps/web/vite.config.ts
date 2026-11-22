import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { schemeCss } from "@myofficehrm/theme/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss(), schemeCss()],
  server: { port: 5173 },
});
