# @myofficehrm/web

Admin + ESS web surfaces in one React + Vite app (spec `02` §11, F11).
Consumes `packages/theme` + `packages/ui` + `packages/contracts`.

`pnpm -F @myofficehrm/web dev` serves on :5173. Scheme + dark mode persist
to `localStorage` and are restored pre-paint by the inline script in
`index.html` (spec `17` §6 — a visible theme flash is a defect).

## Auth + api transport (P1-T9, D7 / adr/0006)

- `src/services/api.ts` — canon transport: `DataEnvelope`/`ErrorEnvelope`
  unwrap, `X-Request-Id` surfacing, `AUTH_ERROR_CODES`-aware `ApiError`,
  memory-held access token (never persisted), `X-CSRF-Token` on every
  mutation, and the single-flight `/auth/refresh` that concurrent 401s
  share (parallel refreshes race the rotating credential — reuse
  detection kills the session family).
- `src/features/auth/` — `AuthProvider` (bootstrap probe → BootScreen,
  no shell flash), `RequireAuth` (deep links preserved via
  `state.from`), the login page (password → `mfaRequired` step →
  recovery-code alternate), and the `UserBadge` shell-identity read
  (`GET /auth/me`) + sign-out.

## Base URL (`00` §6 D19 — same-origin `/api/`)

The bundle carries no api URL: it calls same-origin `/api/*` and each
serving tier reverse-proxies to its configured upstream:

- **`vite dev`** — `server.proxy["/api"]` → `API_UPSTREAM`
  (default `http://localhost:3000`), with the same cookie-path
  re-scoping the image's nginx applies.
- **web image** — `default.conf.template` envsubst's
  `API_UPSTREAM` (default `http://api:3000`) into nginx
  `proxy_pass` + `proxy_cookie_path / /api/`.
- **`VITE_API_URL`** — optional escape hatch: a browser-facing api base
  baked into the bundle for direct-call deployments (needs api-side
  CORS + cross-site cookies — absent today). Leave unset.

`vitest run` covers the transport (envelope, CSRF/refresh recovery,
single-flight dedup, `Retry-After`).
