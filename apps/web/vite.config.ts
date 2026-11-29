import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { schemeCss } from "@myofficehrm/theme/vite-plugin";
import { defineConfig, loadEnv } from "vite";

// The repo's single `.env` lives at the root — vite dev reads it here
// (envDir) and loadEnv surfaces it to this config.
const envDir = "../../";

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, envDir, "API_"), ...process.env };
  /**
   * Same-origin /api/ reverse proxy for dev (00 §6 D19, spec 14 §1):
   * the bundle calls `/api/*` on this origin; the dev server forwards
   * to the configured api upstream — the same shape the web image's
   * nginx serves in compose. `API_UPSTREAM` is the api's address for
   * the proxy (default: a host-run api on :3000); `VITE_API_URL` is the
   * separate optional BUNDLE-facing override read by the client, not a
   * proxy setting.
   */
  const apiUpstream = env["API_UPSTREAM"] ?? "http://localhost:3000";
  return {
    envDir,
    plugins: [react(), tailwindcss(), schemeCss()],
    server: {
      port: 5173,
      proxy: {
        "/api": {
          target: apiUpstream,
          changeOrigin: true,
          // /api/auth/login → http://localhost:3000/auth/login
          rewrite: (path) => path.replace(/^\/api/, ""),
          configure: (proxy) => {
            // Auth cookies minted by the api are scoped to its own
            // paths (mohr_refresh=/auth, mohr_csrf=/) — re-scope them
            // under /api/ so the browser presents them on proxied api
            // calls (mirrors the image's `proxy_cookie_path / /api/`).
            proxy.on("proxyRes", (proxyRes) => {
              const setCookie = proxyRes.headers["set-cookie"];
              if (setCookie === undefined) return;
              proxyRes.headers["set-cookie"] = setCookie.map((cookie) =>
                cookie.replace(/;\s*Path=\//i, "; Path=/api/"),
              );
            });
          },
        },
        // Signed file-content path (P2-T7) — the api mints ROOT-relative
        // download links (`/files/{id}/content?token=…`) which land on
        // the vite origin in dev; without this entry the SPA fallback
        // serves index.html for them. Pass through unchanged — the api
        // serves the path on its own root (no /api-style rewrite) —
        // and do not log: the query token IS the authorization
        // (default.conf.template silences its access log for the same
        // reason).
        "/files/": {
          target: apiUpstream,
          changeOrigin: true,
        },
      },
    },
  };
});
