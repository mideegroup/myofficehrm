# `@myofficehrm/e2e` — the web e2e harness (P1-T10)

Spec `08` §6's browser tier: a real-browser suite driving the canonical
compose install (`14` §1) end-to-end — the same `/api/` same-origin
proxy, cookie re-scoping, and tenant host-resolution a shipped
deployment serves (D19, adr/0006, adr/0004).

## Decisions (recorded per the card)

- **Runner: Playwright (`@playwright/test` 1.65.x, exact-pinned).**
  The D7 session model is unsimulatable below the browser — httpOnly
  refresh cookie + memory-only access token + HMAC double-submit CSRF —
  so the harness needs real browser contexts: cookie-jar realism,
  multi-context for the cross-tab spec, and trace/screenshot/video
  artifacts that make a red run debuggable without a rerun. Chromium
  only is sufficient for Phase 1.
- **Home: `tooling/e2e`** (the `tooling/*` workspace glob covers it).
  The scenarios span api + web + seed orchestration — not a web-app
  unit concern — and a dedicated package keeps turbo's `test` lane
  (unit/integration, no services) cleanly separated from the e2e lane.
  `apps/web` colocation was the alternative; it would have wed the
  compose/seed orchestration to the UI package.
- **No `test` script that runs playwright.** Turbo's `test` pipeline
  picks up every package's `test` — a playwright-invoking one would
  run in the unit lane with no services and red. The suite is `pnpm -F
  @myofficehrm/e2e test:e2e` (CI invokes `pnpm exec playwright test`
  from this directory); `test` is a stub that prints the pointer, so
  the unit lane passes trivially while the e2e lane owns the suite.

## Bring-up

```bash
# From the repo root — the lane is its own compose project + volume.
# compose.override.yml null-unsets the keys that must stay absent
# (the ${VAR:-} empty-string trap — see its header).
docker compose -p e2e \
  -f docker-compose.yml -f tooling/e2e/compose.override.yml \
  --env-file tooling/e2e/compose.env up --build -d
pnpm exec playwright install --with-deps chromium   # once per machine
pnpm -F @myofficehrm/e2e test:e2e
docker compose -p e2e down -v                        # teardown
```

`compose.env` is the committed lane environment: `POSTGRES_DB=e2e`
(scratch schema), non-default host ports (`WEB_PORT=18080`,
`API_PORT=13000`), `PROVISIONING_SETUP_TOKEN` (operator mode — required
for tenant #2), pinned `AUTH_TOKEN_SECRET`/`KMS_MASTER_KEY`
(the spec mints a validly-signed expired challenge), `AUTH_RATE_LIMIT_MAX=500`
(all proxied calls share one client-ip bucket), and
`TENANT_HOST_MAP` — `127.0.0.1 → e2e-alpha`, `e2e-beta.test →
e2e-beta`. The web nginx forwards the request's `Host`, so beta rides
an explicit `Host` header on request contexts — a second loopback IP
(127.0.0.2) works on Linux but not under Docker Desktop's Windows
port forwarder, and the header is uniform everywhere. (A browser on
beta would add `--host-resolver-rules=MAP e2e-beta.test 127.0.0.1`;
no spec needs it today — browser scenarios run on alpha.)
`TENANT_FIXED_ID` is deliberately unset: a fixed deployment is
single-tenant and `08` §2 requires >= 2.

`globalSetup` (before the suite, idempotent): restarts the api container
→ waits for `/api/health` via the proxy → provisions both tenants
through `dist/provision.js` in the api container → accepts each admin's
invite → lands the role-less fixture users through the headless
`dist/invite.js invite` operator seam consumed through the real
invite-accept endpoint → resets fixture MFA state in the catalog Account
tables (a stale lane keeps enrollment — `canLogin` returns true on
`mfaRequired`, so re-runs without `down -v` must converge back to
unenrolled) → writes `.auth/fixtures.json` (tenant ids).

The restart is deliberate, not cosmetic: the auth rate limiter is a
fixed-window in-process memory limiter (the single-instance phase
posture), so immediate reruns inherit the prior minute's residual
credential-route hits in the same api process. There is no database
bucket for SQL to reset; restarting the disposable lane's api is the
honest reset seam and lets back-to-back runs converge without `down -v`.

## Scenarios (runnable now) → `08` §6

| Spec | `08` §6 row | Asserts |
| --- | --- | --- |
| `login.spec.ts` | login | `/` → boot → `/login` → credentials → shell + `GET /auth/me` identity → sign-out → `/login`; wrong-password AND unknown-user render the identical generic `INVALID_CREDENTIALS` message (no-enumeration contract). The ONE UI-login in the suite — everything else bootstraps programmatically. |
| `deny.spec.ts` | permission restrictions | Role-less member → `POST /auth/invite` → 403 `PERMISSION_DENIED` (`details.required` = `user:invite`); admin → 201 (permission-scoped, not a dead route); alpha tenant Bearer under beta's host → 401; beta's global Account credential under alpha's host verifies but exposes no usable workspace because the host-bound membership projection is empty, and explicit beta `select-tenant` through alpha's host is 403 `TENANT_ACCESS_DENIED` (adr/0008). Chosen because it's Phase-1-real: canon seeds only `tenant-admin` (all permissions), so a role-less user is the only non-admin shape today, and `00` §3 locates enforcement server-side — no permission-gated UI surface exists yet to assert on. |
| `mfa.spec.ts` | MFA flow | Enroll + confirm through platform-scope api routes using the platform token; UI password step → MFA step; a validly-signed but EXPIRED Account challenge → "Session expired — sign in again." + reset to the password form (the P1-T9 carry); then the live TOTP verify lands the shell. |
| `password-reset.spec.ts` | password reset / invite UX | Oracle-free forgot-password request for real and ghost users; a reset token minted through the operator `dist/invite.js reset` seam round-trips through the browser confirm UI and rotates the catalog Account credential. |
| `csrf-tabs.spec.ts` | cross-tab behaviour | Two tabs sharing the cookie jar; the second boot's csrf mint rotates the pair under the first tab's memory token → its mutation heals (`[403, 201]` on the wire) instead of killing the session; sign-out propagates (revoked refresh credential → other tab fails closed to `/login`). |

## Backlog annotation (`08` §6 → phases)

| `08` §6 row | Phase | Why not now |
| --- | --- | --- |
| Employee CRUD + CSV import | P2 | Employee surfaces don't exist yet. |
| Custom field / form rendering | P4 | Studio config layer lands there. |
| Leave request/approve flow | P3 | Leave module lands there. |
| Entitlement gating (feature on/off) | P1-T6+ / later | The check primitive shipped; no entitled domain surface exists to toggle yet. |
| Rate-limit 429 UX | P1 (follow-up) | Assertable now but needs a low-limit second compose lane to avoid starving the suite — a dedicated lane, not a knob on this one. |
| Invite UI beyond acceptance | P1 (follow-up) | Invite acceptance and password reset are covered; broader invite-management UX lands with the Phase-1 self-service/admin surfaces. |

## Flake hygiene

- Deterministic seeds: fictional pinned credentials + tenant slugs in
  `e2e-env.ts`; no clock/random dependence (the one `Date.now()` is a
  throwaway invitee email, never an assertion input).
- No `waitForTimeout`/sleeps anywhere — `waitForURL`,
  `waitForResponse`, `expect().toBeVisible()` only.
- Session bootstrap is programmatic (`POST /auth/login` →
  `POST /auth/select-tenant` → request context `storageState()`), with
  the helper retaining separate platform and tenant access tokens;
  exactly one spec exercises the UI form.
- `retries: 1` in CI (`0` locally), serial workers, trace on first
  retry + screenshot/video on failure.
