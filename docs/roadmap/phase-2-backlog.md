# Phase-2 Backlog — Employee Core

<!--
status: normative
version: 0.5
owner: product owner
class: process — execution-ready task list (spec 09 §11 task template)
depends-on: 00 (decision log — pending-owner items), 09 (§4 phase
            definition), spec/modules/employee-core (the build spec),
            adr/0007 (deferred conditions 10–12), roadmap/development-roadmap,
            roadmap/phase-1-backlog (gate carries + seed/provenance)
last-updated: 2026-11-28
-->

Spec `09` §4: "Employee (+ userId link, lifecycle events, addresses,
compensation records, bank accounts, tax identifiers) · Employment ·
LegalEntity · Departments · Positions · Grades · CostCenters · Locations ·
WorkSchedule · HolidayCalendar · Documents + FileObject pipeline · Notes ·
Contacts · Dependants · Delegation · **CSV import** · field-group
permissions live."

The normative build spec is `docs/spec/modules/employee-core.md`
(P1-T13 — authored per the roadmap §3 spec-one-phase-ahead rule). Cards
reference its section numbers (`spec §N` below) rather than re-deciding
scope here.

> **Cards describe what is LEFT** — the convention carries over from
> `phase-1-backlog`: each card is drafted from `09` §4 + the module spec
> minus what earlier phases already consumed (identity schema, executors,
> auth, audit, outbox schema gap, e2e lane).
>
> **Card format** (per `09` §11 + the Phase-1 convention): Objective /
> Context / Requirements / Acceptance / Evidence-on-completion /
> Non-goals. Evidence blocks land on completion in the awaiting-review
> posture (`feature/*` branch + PR; `development` is PR-only).
>
> **UI-port convention:** P2-T1–T3 are ports of *existing* prototype
> patterns, not new design work — the design prototype lives in the
> external repo `myofficehrm-theme` (`D:\git\myofficehrm-theme`), branch
> `feature/portal-ui`. Port = adapt onto `packages/ui`/`packages/theme`
> canon (`17` tokens; the prototype's `colourmap.json`/`colours.ts` are
> stale copies — `packages/theme` is the single source, roadmap §1.3),
> never a merge and never net-new design scope.

## Inherited gate — carried from Phase 1

Phase-2 cards must not silently decide these. Status per `00` §6 —
provisional items follow the recorded default or stop and raise per
`00` §9.

### `adr/0007` deferred conditions (owners + acceptance phases recorded in P1-T11)

| Cond | Gate | Where it bites in Phase 2 | Ordering constraint |
|------|------|---------------------------|---------------------|
| 10 | Per-tenant DEK envelope encryption (`KMSProvider`, `03` §9/`07` §4) — acceptance: before the first sensitive-field consumer | employee-core's `BankAccount`/`TaxIdentifier` **are** the recorded first consumer (spec §2.3) | **HARD ORDER — P2-T4 MUST land before P2-T10** (the bank/tax write card); compensation gates on `compensation` keys only (`03` §9 — scoped + audited, not encrypted) |
| 11 | Jobs carry `tenant_id` + re-establish `withTenant()` context — acceptance: before the first background job ships | CSV import is the recorded likely first job (spec §7.4); lifecycle future-event sweep (spec §3.3), `document.expiring` sweep + quarantine purge (spec §5.2), consistency check (spec §11) ride the same runner | The runner + contract land with the first card to ship a `ScheduledJob` consumer — P2-T9 as ordered; if an earlier card ships a job first, cond 11 moves there (recorded, not silent) |
| 12 | Scoped row export/delete + crypto-shred — acceptance: before first real tenant data / first DSR | employee-core is the first real-data module — tenants' actual staff records land here | **DISCHARGED in P2-T14** — `ERASURE_MANIFEST` + the owner-tier erasure engine + `apps/api/src/erase.ts` landed (scoped export + cascade delete + DEK shred, `03` §11/`14` §5); Phase-3's `employeeId`-keyed leave tables register into the manifest as they migrate — the coverage test fails a missing entry |
| 5 | Weekly `pg_policies` drift audit — DONE in P1-T11 (`drift-audit.yml` + runbook; cadence reduced 2026-11-30) | regression-watch only: new employee-core tables enter `policy-coverage.json` enumeration as they migrate (spec §9) | every card adding a tenant-scoped table updates the baseline in the same change |

### Pending owner (`00` §6)

| ID | Decision | Cards it touches | Blocking? |
|----|----------|------------------|-----------|
| D8 | Self-hosted push relay | none — push is a mobile-era concern (`16`, Phase 7); Phase-2 notifications are in-app/email | no — decide before the first push consumer |
| D13 | BFF deployment (embedded / separately deployable) | **DISCHARGED in P2-T11** — embedded confirmed: the `13` §1 subset mounts inside the api (`apps/api/src/bff/` → `/bff/v1/`), no separate deployable | decided |
| D14 | Eventing (transactional outbox; in-process dispatch IS the build) | **DISCHARGED in P2-T13** — decided: the P2-T6 trigger fired and passed (lifecycle events emit + drain via `outbox.drain`); queue/broker is a future scaling option | decided |
| D16 | Docs home | none — recorded decided in Phase 1; this repo IS the docs home | no |

### Verification carried (owner action)

- **Merge gating** (`08` §8 — six lanes must gate merges): verified
  **absent** in P1-T11 — the free private plan cannot enforce server-side
  branch protection (`protected:false`, protection 404, rulesets
  plan-upgrade 403). Recorded exception stands: when the plan upgrades or
  the repo goes public, `development` protection must require all six
  lanes green (gate → checks, integration, contract, e2e, security-sbom,
  images). Until then enforcement = local `pre-push` hook + PR convention.

### Phase-1 review carried — `docs/reviews/2026-11-25-phase-1-review.md`

The cloud review of `development` @ `9aa7391` (post-P1-T13 merge) was
ruled on in full by the owner; P1-T14 landed the report and applied the
dispositions. Findings → dispositions:

| Finding | Disposition |
|---------|-------------|
| B1 — Actions never ran the reviewed commit's gate | **Context, not a defect and no sign-off blocker:** the private-repo free-tier CI minutes were exhausted — a usage-limit pause, not a gate failure (the local gate was green; hosted runs resume on quota reset). Recorded for context; no finding-entry needed. |
| B2 — the inherited owner gate was open | **Ruled (R3):** D16 recorded `decided`; D8/D13/D14 stay `provisional` with their trigger-deferrals canonized in `00` §6 (mirrored in the pending-owner table above). |
| B3 — employee-core encryption contract conflict | **Ruled (R1):** `03` §9 `identity` row = scoped permission — `TaxIdentifier.value` is the group's only encrypted column; `dateOfBirth`/`personalEmail`/`Address` are scoped + audited, never column-encrypted; `CompensationRecord` scoped + audited, not encrypted (`03` §5 heading corrected). `07` §4's designated-encrypted list governs; the cond-10 hard order P2-T4→P2-T10 stands. |
| B4 — nightly workflow audits a fresh fixture | **Ruled (R2):** shipped scope recorded as the scheduled CI fixture audit (`drift-audit.yml` + runbook); live-deployment drift telemetry is a recorded pre-production gate (`14` §6 — Phase 7 / first install, `adr/0007` cond 5). |
| S1 — suspended fixed tenant kept resolving | **Fixed (P1-T14):** `TenantResolver` re-reads + re-verifies `active` per request — no cache; spec proves suspension stops resolution. |
| S2 — policy check matched identifiers, not the predicate | **Fixed (P1-T14):** canonical-predicate equality in `posture.ts` consumed by coverage + drift; partitioned parents (`relkind 'p'`) enter the relation/grant inventories. |
| S3 — TOTP already a sensitive-field consumer | **Carried into P2-T4:** the `adr/0006` interim `totpSecret` ciphertext gets an explicit disposition decision in that card's acceptance (below). |
| S4 — spec vs shipped commit boundaries | **Fixed (P1-T14):** `14` §2 records tenant-birth on `PLATFORM_EXECUTOR` + the separate `withTenant()` seed step; shipped CLI/API path distinguished from wizard/invite-stub targets. |
| N1 — protection wording contradicted | **Fixed (P1-T14):** `AGENTS.md` + the inherited-gate paragraphs reconciled to the recorded free-plan exception. |
| N2 — "both directions" read as a symmetric matrix | **Fixed (P1-T14):** `multi-tenancy.md` §8 names the exact two e2e cases. |

### Full-codebase review — `docs/reviews/2026-11-28-full-codebase-review.md`

The cloud review of `development` @ `5a80983` (post-P2-T12 merge —
Phase 0 + Phase 1 + Phase 2, migrations 0001→0060) was executed and
its verdict recorded: **the gate does not close on the shipped
evidence — two recorded proofs are dead (B2, B3), one exit criterion
is unowned (B4), and hosted CI has not run since 2026-11-25 (B1 —
owner action, not a code defect).** Two closure cards were seeded from
it: **P2-T13** (evidence, posture & docs) and **P2-T14** (cond-12
erasure). Findings → dispositions:

| Finding | Disposition |
|---------|-------------|
| B1 — hosted Actions billing failure; Phase 2 merged ungated | **Owner action** (billing/plan — no code fix exists). Interim rule recorded in P2-T13: each card's evidence names who ran the DB-gated + e2e lanes and on what commit. Branch-protection exception stands (free private plan). |
| B2 — `crypto.integration.spec.ts` can't resolve `TenantDekService` (P2-T10 added `SensitiveRepository` to `SharedModule`; the spec's root-module provider is invisible to it) — the P2-T4 real-row DEK proof is dead | **Landed in P2-T13** — the `SpecCryptoModule` `@Global()` shim (the P2-T10 pass-2 pattern) replaces the root-scope provider; the three tests execute. |
| B3 — `documents.spec.ts` compares `response.status` (the method) to a number at lines 88/98 — the spec has never been green | **Landed in P2-T13** — `status()` calls; e2e 19/19. |
| B4 — cond 12 unmet, recorded, unowned; DEK lifecycle ops write no `PlatformAuditLog` | **P2-T14** — the erasure card is the gate's own work; audit rows for `ensureDek`/`shred`/`rewrapStaleDeks` land there. |
| S1 — outbox has no production subscriber; D14 still `provisional` | **Landed in P2-T13** — D14 flipped `provisional → decided` (in-process dispatch IS the build); the gate bullet reads "emitted; first consumer is P3-T8"; outbox retention recorded as a deferral (owner: P3-T8 / Phase-3 gate). |
| S2 — posture inspector reads `pg_class.relacl` only — column-level grants invisible in BOTH directions (injected column grant uncaught; the two legitimate column grants unenumerated) | **Landed in P2-T13** — the inspector enumerates `attacl` column privileges per table/column/role; `grantExceptions` gained `columns` entries for `lifecycle_events.applied_at` + `compensation_records.effective_to`; an unlisted column grant fails `drift` (proof test in `checks.test.ts`). |
| S3 — `consistency.check` is the posture audit, not employee-core §11's data job; findings surface only in `scheduled_jobs.last_error`; `14` §6 stale | **Landed in P2-T13** — `14` §6 rewritten: `consistency.check`'s posture half IS the cond-5 live telemetry (deployment-scoped sweep); **P3-T6**'s acceptance names the §11 data assertions. |
| S4 — cookie flow returns the raw `refreshToken` in the body too (D7's httpOnly rationale defeated; the body token works off-origin 30 days) | **Landed in P2-T13** — opt-in flag `tokenTransport: "body"` on session-issuing routes; a present `mohr_refresh` cookie always forces the cookie path (no body credential returned, no body token preferred on `/auth/refresh`). |
| S5 — `NoopAuthMailer` discards invite/reset/verify tokens; the canonical install has exactly one usable account | **Landed in P2-T13** — `apps/api/src/invite.ts` (`node dist/invite.js`, the `provision.js` sibling): mints the invite/reset `user_tokens` row and prints the accept-link. Real mailer stays deferred — P3-T8 excludes email; trigger recorded. |
| S6 — P2-T10/P2-T11 evidence recorded "not executed locally"; P2-T11's acceptance says 403 where the shipped (correct) posture is 404 | **Landed in P2-T13** — evidence blocks record the cloud review ran `sensitive` 10/10 + `bff` 7/7 on `5a80983`; the acceptance text is corrected to 404 (the code was right). |
| S7 — spec `13` never updated when its first implementation shipped (missing rows, `capabilities` shape, §5 claims, §6 OpenAPI, `00` D9 stale) | **Landed in P2-T13** — `13` at shipped truth: `/me/*` rowset rows, `capabilities` shape + authenticated posture, §5 subset + recorded gaps, §6 real mechanism; `00` D9 reconciled + D20/D21 mirror the D-P2-1/D-P2-2 rulings. |
| S8 — `.env.example` ↔ compose drift (`JOBS_*` unpassed; `WEB_MAX_BODY_SIZE`/`POSTGRES_PORT` undocumented) | **Landed in P2-T13** — `JOBS_*` keys pass through to the compose api; `POSTGRES_PORT`/`WEB_MAX_BODY_SIZE` documented; the `FILE_MAX_BYTES`↔proxy-cap relationship noted. |
| S9 — compat lane still replays Phase-1 shapes only (four Phase-2 expands on existing tables added no shapes) | **Landed in P2-T13** — `compat/` files 006–014 backfill the pre-expand shapes (0054/0055/0059/0060) + the Phase-2 table set. |
| N1–N10 (stale README/"awaiting review" headings, AGENTS sdk-seam wording, KMS fixture note, own-read audit exemption, bounded-create semantics, install-surface items, `00` §9 mirroring of D-P2-1/D-P2-2, Node 22↔24, `ensureSweepJob` cancelled-resurrection note) | **Landed in P2-T13** — each fixed or decide-and-recorded (see the card's evidence). |

---

## Task cards

### P2-T1 — App shell + chrome (port from `myofficehrm-theme` `feature/portal-ui`)

**Objective:** port `AppShell`/`AppSidebar`/`AppHeader`/`ModuleLayout` +
nav-as-data from the design prototype into `apps/web`; tenant name/plan +
user menu + logout wired to the real session; nav gating by
`TenantSetting`/permissions; env banner config-driven; ⌘K palette
skeleton or a dated deferral.

**Context:** prototype sources — `src/layouts/AppShell.tsx`,
`src/layouts/ModuleLayout.tsx`, `src/components/app/{AppHeader,
AppSidebar, CommandPalette}.tsx`, `src/lib/nav.ts`. The P1-T9 surface
already ships `AuthProvider`/`RequireAuth`/`UserBadge` (`GET /auth/me`
identity + logout) — this card replaces the placeholder chrome, not the
session machinery (D19 `/api` proxy + cookies unchanged). Nav items are
data: route/label/icon + required permission key + required
`TenantSetting` feature flag (`02` §6, `03` §8) — gated, never hidden
only (`00` §3: hiding UI is not authorization).

**Requirements:**

- Adapt the four shell components + `nav.ts`-style nav definition onto
  `packages/ui` primitives + `packages/theme` tokens (`17` §§2–4) — no
  prototype token/colourmap re-import.
- User menu: identity from `GET /auth/me` + tenant name/plan line +
  logout → the existing sign-out path.
- Env banner (dev/staging/demo) driven by config, not code branches.
- ⌘K palette: skeleton wired to the nav data (or a recorded + dated
  deferral — a dead keybinding is a defect).
- e2e: a nav-chrome spec in `tooling/e2e` (shell renders, gated items
  hide, logout round-trips).
- Storybook coverage for ported chrome pieces rides where they land
  (package-level parts → `apps/storybook`; app-composed shell → the e2e
  spec is its coverage).

**Acceptance:** post-login shell = prototype chrome on real session;
nav reflects permission + feature flags; env banner config-driven; ⌘K
skeleton works or deferral recorded; e2e lane green incl. the nav spec.

**Evidence (landed — PR #46 @ `a4a719a` on `development`):**

- Gate: `pnpm turbo build typecheck lint` 45/45; `pnpm test` 31/31
  (incl. `config/nav.test.ts` — 6 gate cases: ungated-shows-all,
  permission absence drops, `feature` fail-closed both directions,
  empty-group drop, `pageTitleFor`); `pnpm
  format:check` clean. Prototype-token grep: zero
  colourmap/`colours.ts` references in the diff.
- e2e: `tests/nav-chrome.spec.ts` — alpha + beta shells in real
  browsers (beta via the `localhost` host-map alias — see below), the
  config-baked `VITE_APP_ENV=demo` banner asserted, role-less member's
  gated items absent (DOM-absent, not styled), palette command run,
  sign-out through BOTH shell paths; `login.spec.ts` tracks the
  identity moving into the user menu. Local lane run: **10/10 green**
  (4 nav-chrome + the untouched deny/mfa/csrf/login specs).
- Storybook coverage: the one package-landing piece — `EnvBanner`
  (`packages/ui` + `env-banner.stories.tsx`); the app-composed shell's
  coverage is the e2e spec per the card.
- Recorded decisions:
  - **Tenant name/plan line** — `/auth/me` carries no tenant fields.
    `TenantContextValue` + `/tenancy/context` were extended to carry
    the catalog row's `name` alongside `slug` (recorded api extension,
    canon-consistent — the resolution read already selects `name`, the
    context just stopped dropping it; `job` contexts re-establish by
    id with no catalog read, so `name` stays optional like `slug`).
    The sidebar card, breadcrumb, and menu workspace line render
    `name ?? slug` — the plan line still waits for `13` §1's
    `/bff/v1/me` (P2-T11).
  - **`TenantSetting` flag surface** — no authenticated read exposes
    feature flags to the client today. Nav data carries the `feature`
    key (canon `module:<name>`/`cap:<name>` vocabulary) and the session
    flags map is empty → `feature`-gated items fail closed, matching
    `isFeatureEnabled` (unlisted = not entitled). When a flags read
    lands (P2-T11-era), the seam is `NavSession.features`.
  - **`VITE_APP_ENV`** mirrors the `VITE_API_URL` surface — `.env.example`
    + `apps/web/Dockerfile` `ARG` + the compose build-arg passthrough
    (the one-line `docker-compose.yml` touch is recorded as the config
    seam; `vite dev` defaults to "development" so the strip shows
    locally with zero config; unset/`production` = no banner).
  - **Prototype drops** — workspace-switcher dropdown → static tenant
    card (multi-tenant fan-in is a `13` non-goal; a dead switcher is a
    dead control); `guardedLeave`/`navigationGuard` not ported (nothing
    registers guards; the file isn't in the port list — a no-op port
    would be dead code; P2-T3 lands `navigationGuard` for real);
    mock `NotificationList` → honest "No notifications yet" empty
    state; dead header help button omitted (the sidebar footer's
    disabled "Help & support" affordance keeps the prototype's own
    treatment); the "Exit demo" footer became the real sign-out.
  - **Beta browser access** — a browser can't send an explicit `Host`
    header and a fictional hostname isn't a secure context
    (`crypto.randomUUID` dies — the bootstrap refresh builds
    `Idempotency-Key` headers; observed: session never hydrates).
    `TENANT_HOST_MAP` gains `"localhost":"e2e-beta"` — a real,
    trustworthy loopback host that exercises the SAME Host-keyed
    resolution with zero shims (cookies mint naturally; the api-level
    `e2e-beta.test` Host-header path stays for the request-context
    specs).
  - **`UserBadge` superseded** by `UserMenu` (the retry affordance and
    `name="Sign out"` role carry forward — `csrf-tabs`/`login` specs
    unchanged except the menu-bound email assertion).
- ⌘K: implemented (commands derive from the SESSION-GATED groups, so
  the palette can't surface an unauthorized route) — no deferral
  needed.

**Non-goals:** net-new design work; business pages; theme/token changes;
`services/api.ts` transport changes.

---

### P2-T2 — Auth surface reskin

**Objective:** apply the prototype's `BrandPanel` + form language to the
P1-T9 login; MFA challenge step (the prototype's corrected session-TTL
semantics); `/forgot-password`; 403/404/500 error pages. Real
csrf/refresh/MFA flow unchanged — pure reskin.

**Context:** prototype `src/pages/{Login,TwoFactor,ForgotPassword,
ErrorPage}.tsx` + `src/lib/brand.ts`. P1-T9's live flow (httpOnly
cookies, HMAC CSRF, memory-only access token, single-flight refresh,
`mfaRequired` challenge JWT per `adr/0006`) is load-bearing and stays.
P1-T10's carried fix — expired challenge → "Session expired — sign in
again." — is already merged; preserve it. Carried Phase-1 follow-up:
password-reset/invite UX (the `UserToken` api routes shipped in P1-T4;
the UI surfaces didn't) — `forgot-password` lands it.

**Requirements:**

- Visual port only — `services/api.ts`, guards, cookie/CSRF/refresh
  mechanics untouched.
- `forgot-password` request/confirm against `POST /auth/password-reset/*`
  (hashed `UserToken` — display nothing enumerable).
- Error pages 403/404/500 wired at the router level.
- MFA step semantics per the prototype (challenge is a short-TTL
  credential per `adr/0006`, not a session); expired-challenge branch
  kept.
- Accessibility per `08` §7 (focus order, labels, contrast AA).

**Acceptance:** all existing auth e2e specs stay green against the
reskin; forgot-password + error pages live; no transport diff.

**Evidence (landed — PR #47 @ `51b0025` on `development`):**

- Gate: `pnpm turbo build typecheck lint` green; `pnpm test` 151
  passed (integration specs DB-gated as usual); `pnpm format:check`
  clean. Prototype-token grep: zero colourmap/`colours.ts`/hex
  references in the diff — `BrandPanel`'s radial washes + dot
  texture are Tailwind arbitrary classes on `accent-*`/`primary-*`
  theme tokens (bundle CSS verified to contain the generated
  utilities).
- e2e (`docker compose -p e2e … up --build -d` + `pnpm exec
  playwright test`): **13/13 green** — every pre-existing spec
  (`login` ×2, `deny` ×2, `mfa`, `csrf-tabs`, `nav-chrome` ×4)
  green UNMODIFIED against the reskin (the transport-diff proof),
  plus new `error-pages.spec.ts` (route catch-all renders the ported
  404 inside the shell + navigates home; `/403` renders the
  permission-denied page in-shell) and `password-reset.spec.ts`
  (request step's sent state byte-identical for a real user AND a
  ghost — no enumeration asserted in one UI session; the mailed
  token's seam is `NoopAuthMailer` so the spec plants a
  `user_tokens` `passwordReset` row, sha256(raw), exactly the
  global-setup pattern — then the confirm UI round-trips to a real
  login; the consumed token's old credential dies with it).
- Recorded decisions:
  - **`services/auth.ts` additive extension** — `authApi` gains
    `requestPasswordReset`/`confirmPasswordReset` (the reset surface
    needs an api seam; `authApi` is the canonical wrapper, matching
    `signIn`/`verifyMfa`). Additions only — `git diff` on
    `services/api.ts`, `auth-context.tsx`, `require-auth.tsx`, and
    `apps/api/src/platform/auth/` is EMPTY (grep-verified); the two
    wrappers pass `refreshOnUnauthenticated: false` so a
    dead-token/policy failure surfaces verbatim instead of racing
    the single-flight refresh.
  - **Light pin kept** — the prototype's latest commit `6abb4ff`
    pins auth surfaces to light ("dark marketing panel + light
    form — independent of app/OS theme"); `usePinLight` strips
    `.dark` while the page mounts. Confirmed with the requester over
    the alternative reading ("auth = dark").
  - **Error-boundary shape** — React Router `errorElement`s are
    per-route: auth routes carry `RouteError standalone` (no shell),
    the app root carries `standalone` too (shell itself may be the
    failure), and a pathless boundary-only inner route gives
    children an in-shell `RouteError` so page-level render failures
    keep chrome. `/403` is an explicit in-shell route (future
    permission guards navigate there); `*` is the 404 catch-all;
    `not-found.tsx` is superseded by `error-page.tsx`.
  - **MFA semantics per `adr/0006`** — TOTP ↔ recovery-code toggle
    on ONE verify flow; NO "resend"/"send again" affordance
    anywhere on the challenge step (nothing is sent); an
    `UNAUTHENTICATED` challenge expiry resets to the credentials
    step with the P1-T10 copy verbatim.
  - **No-enumeration** — the request step's post-submit surface is
    one shape ("Check your inbox / If an account exists for that
    address…"); no code path branches on whether the email resolved
    — the spec asserts it for a real user and a ghost.
  - **e2e fixture idempotence** — the reset target password is
    unique per run (`Date.now().toString(36)` suffix): the
    password-history rule (`PASSWORD_POLICY_VIOLATION` /
    `recently-used`) would collide with a fixed `NEW_PASSWORD` on
    re-runs of a live lane; `ensureResetUser` converges by probing
    the seed password, then an existence SELECT (a prior run's
    unique target is unrecoverable and unneeded), then the invite
    seam. Proven: two consecutive lane runs green.
  - **CSRF self-heal wire shape** — the first mutating call on a
    freshly booted page answers 403 `CSRF_FAILED` then the client's
    re-mint + retry (the cookie survives `clearTokens`, the memory
    token doesn't) — the same `[403, 201]` wire `csrf-tabs.spec`
    asserts; the reset spec waits for the healed 201 rather than
    the first response.
- Selector contract preserved — `#login-email`, `#login-password`,
  `#login-mfa`, "Sign in"/"Verify" accessible names, `role="alert"`
  for errors, the `07` §3 no-enumeration copy — the existing specs
  needed zero edits.
- Review pass (PR #47, Devin Review) — countdown → wall-clock
  deadline; all `17` §4 alphas → solid `accent-*` steps (gradients
  went opaque too); `required` on every required input. No-change
  replies recorded on the PR: `NoopAuthMailer` binding (P1-T4 port —
  delivery is a separate seam), `violations` bare-ids (no params to
  name the count). Second round: bloom center `accent-50`→`accent-70`
  (3.53:1 → ≥5.6:1 for the `accent-30` microcopy); countdown math →
  `mfa-countdown.ts` + unit tests. Third round: pink palette broke
  `accent-30`-on-`accent-70` (4.35:1) — small panel text →
  `accent-10` (≥6.71:1 all palettes); `accent-30` kept at display
  scale (large-text/non-text 3:1 thresholds).

**Non-goals:** auth flow logic; `adr/0006` mechanics; signup/registration
(provisioning-side surface).

---

### P2-T3 — Screen-pattern substrate (port)

**Objective:** port the prototype's shared screen layer — `StatusPill`/
status tints, `EmptyState`, `SortableHead`, `Pagination`,
`TableSkeleton`, `Sheet`, `UnsavedChangesDialog` + `navigationGuard`,
`Stepper`, `DatePicker`, `FileUpload`, the decorative-tint exception,
the feedback taxonomy — into **`packages/ui`** (decided + recorded
below); Storybook stories ride along; the e2e lane asserts one of each
pattern in-place.

**Context:** prototype `src/components/app/{StatusPill,EmptyState,
SortableHead,Pagination,TableSkeleton,Stepper,UnsavedChangesDialog,
ConfirmDialog,NotificationList,PageIntro,SettingsCard}.tsx`,
`src/components/ui/{sheet,date-picker,file-upload}.tsx`,
`src/lib/{status,tints,navigationGuard}.ts`. `17` §4's alpha exception
table governs where decorative tints are legal. `apps/storybook` is the
design-system preview over `packages/ui` (AGENTS) — shared components
belong there.

**Requirements:**

- **Home decision recorded: `packages/ui`** — storybook consumes it,
  every app surface inherits it; `apps/web` keeps only the
  router/session-bound wrappers (`navigationGuard` binds to
  react-router, `UnsavedChangesDialog` stays pure).
- Token conformance: tints/status map to `17` token roles; decorative
  tint stays inside the `17` §4 exception table; no hex in components
  (`17` §2).
- Stories for every ported pattern (states incl. loading/empty/error).
- e2e: assert one in-place use of each pattern on the real shell
  (P2-T1) — a gallery nobody mounts is dead code.
- No duplicated primitives between `packages/ui` and `apps/web`
  (`09` §12 — no duplicated components).

**Acceptance:** ported patterns in `packages/ui` + stories; guard wired
in `apps/web`; e2e pattern assertions green.

**Evidence (landed — PR #48 @ `032b29c` on `development`):**

- Gate: `pnpm turbo build typecheck lint` 45/45 green (the graph
  includes `@myofficehrm/storybook` build — the 14 new story sets
  compile under real bundling, not just editor types); `pnpm test`
  31/31 green (web vitest 26 — the `nav.test.ts` gate suite
  untouched); `pnpm format:check` clean.
- Storybook coverage — one `UI/<Name>` + `autodocs` set per ported
  pattern, colocated `*.stories.tsx` in `packages/ui/src`:
  `UI/StatusPill`, `UI/EmptyState`, `UI/SortableHead`,
  `UI/Pagination`, `UI/TableSkeleton`, `UI/Sheet`, `UI/Stepper`,
  `UI/DatePicker`, `UI/FileUpload`, `UI/ConfirmDialog`,
  `UI/UnsavedChangesDialog`, `UI/NotificationList`, `UI/PageIntro`,
  `UI/SettingsCard` (the pattern's states where it has them —
  loading/empty/error/active).
- e2e (`tooling/e2e/tests/screen-patterns.spec.ts`, **15/15 lane
  green** — every pre-existing spec green UNMODIFIED): in-place
  mounts asserted on the real shell — `PageIntro` (the dashboard's
  own h1), `NotificationList` + `EmptyState` (the bell's honest
  empty feed), `StatusPill`/`statusTints` (canonical map render),
  `Stepper` (`aria-current="step"`), `SortableHead` (aria-sort both
  directions), `Pagination` (page-2 range + `itemLabel`), in-table
  `EmptyState` (filtered-to-nothing), `TableSkeleton` (the
  `/api/tenancy/context` request is HELD mid-flight — a deterministic
  gate, never a sleep — then released into rows), `Sheet` (side
  panel), `FileUpload` (select + remove + oversize→toast),
  `DatePicker` (pick → formatted label), `SettingsCard` (dark-mode
  toggle → save → `.dark` on `<html>`; reset → `ConfirmDialog` →
  light restored), `UnsavedChangesDialog` + `navigationGuard` (dirty
  field → palette command consult → Keep editing AND Discard both
  directions → a clean consult passes through silently).
- Mount/deferral map — every pattern mounts in place EXCEPT:
  - **`FileUpload` upload destination** — selection (the component's
    contract) mounts inside the Sheet check; upload plumbing is
    P2-T7's FileObject pipeline — named on the mount itself.
  - **`avatarTintCycle`** — exported substrate in `lib/tints.ts`;
    P2-T5's avatar/category assignment is the named consumer
    (`decorativeTints` is already read by `NotificationList` icon
    chips — the bell mount shows them once a feed exists).
  - **`chartSwatches`** — deliberately NOT ported: inline-style hex
    fills; `17` §7 `colourMap` (packages/theme) is the canon for
    non-CSS surfaces.
- Recorded decisions:
  - **Status tones → token roles** — the prototype's `--status-*`
    ramp does not exist (`packages/theme` ships the global
    `--success`/`--warning`/`--destructive` tokens): `info` →
    `bg-accent-10 text-accent`, `neutral` → `bg-muted
    text-muted-foreground`, the rest ride the `17` §4 enumerated
    status-tint fills — no new tokens, no hex.
  - **`navigationGuard` split** — the pure registry
    (`setNavigationGuard`/`guardedLeave`) lives in
    `apps/web/src/lib/navigation-guard.ts`; the react-router
    bindings are `use-guarded-navigate`/`use-unsaved-changes-guard`;
    the dialog stays router-free in `packages/ui`. Consultative (not
    `useBlocker`) kept per prototype semantics — a hard blocker would
    trap the session-death `/login` redirect on a dirty form whose
    edits can no longer save.
  - **`NotificationList`** — mock `DEMO_NOTIFICATIONS` dropped (a
    fake feed is dishonest data); the prototype's router `Link`
    footer became a `footer` slot — no router import in the package.
    The bell mounts it with `notifications={[]}` → honest
    `EmptyState`.
  - **`SettingsCard`** — the demo `settingsMeta` registry
    (descriptions/choices/fictional org values baked in) replaced by
    controlled `options`/`values`; `onSave`/`onReset` are caller
    props; the reset `ConfirmDialog` stays built-in — it is part of
    the pattern.
  - **`Sheet`** — the prototype's bespoke `animate-drawer-in`
    keyframe became the Tailwind `starting:` variant
    (`@starting-style` on mount → edge slide-in); no CSS file, no
    keyframes.
  - **Mount surface** — patterns without a business screen until
    P2-T5+ mount on the dashboard's pattern-check section (the
    substrate surface P0-T5 established for exactly this purpose)
    rather than a disconnected gallery page; `SettingsCard` drives
    the one real client preference that exists
    (`localStorage["mode"]` — the same mechanism `ModeToggle`
    rides).
  - **No duplication** — `apps/web` checked for near-equivalents
    (`components/mode-toggle`, `components/app/*`): none; zero
    react-router imports inside `packages/ui`; zero hex/palette
    classes — the only alpha uses are the `17` §4 exception-table
    fills (`bg-<status>/10`, scrim, focus ring).
- Review pass (PR #48, Devin Review) — calendar grid now builds by
  calendar-day offset (DST fall-back duplicated cells); `useDarkMode`
  is one module-level store via `useSyncExternalStore` (per-hook
  copies let header/preference surfaces diverge); `FileUpload`
  enforces `accept` in the shared selection path (`.ext`/exact
  MIME/`type/*` — drops bypassed the picker); same-path navs bypass
  the guard (a nav to the current path is not a leave) and consult
  clicks are primary-button/no-modifier only; the nav table's failed
  branch owns its retry; `StatusPill` status chips pair
  `bg-<status>/10` + card `foreground` (status colour ~3:1 on tint —
  the solid colour survives as the dot); `SortableHead` `opacity-60`
  dropped (unlisted alpha); e2e month regex accepts any word length
  and the guard spec covers both consult semantics via a
  deferred-action "Simulate a leave" check; `navigation-guard.test.ts`
  pins the registry. Round 2: same-path consults no longer push a
  duplicate history entry; `useDarkMode` syncs `localStorage["mode"]`
  across tabs via the `storage` event (+ `.dark` reconcile at init);
  the clean-consult e2e awaits the Discard toast's auto-dismiss so the
  clean assertion sees a fresh toast. Round 3: the `usePinLight`
  class pin moved into the `useDarkMode` controller (`pinLight()` —
  `.dark` renders `pinned ? light : mode`, release re-syncs from the
  live preference, no snapshot to go stale against the `storage`
  sync); a two-tab e2e regression holds a workspace through theme
  writes while a pinned `/forgot-password` tab rides its session to
  the shell — writes sequenced so each event is a proven transition
  (unsequenced writes can both re-read the final value and
  early-return). e2e 16/16 green post-pass.

**Non-goals:** new component invention; marketing-site components;
`17` token changes.

---

### P2-T4 — DEK / `KMSProvider` (adr/0007 cond 10)

**Objective:** the per-tenant-DEK envelope-encryption layer (`03` §9,
`07` §4, roadmap §5 `KMSProvider`) — lands **before the first
sensitive-field consumer** (P2-T10's bank accounts + tax identifiers).

**Context:** cond 10: "Per-tenant DEK envelope encryption for sensitive
field groups. SaaS KEK via KMS; self-hosted KEK = deployment master key,
customer-managed, never stored in the DB." `06` §5 lists `KMSProvider`
as a provider interface; `07` §4 sets the rotation + redaction rules;
P1-T7's audit redaction denylist is already live; crypto-shred is the
cond-12/`14` §5 erasure floor.

**Requirements:**

- Provider seam (`KMSProvider` — `06` §5) + default implementations:
  self-hosted = env-sealed deployment master key (`07` §4 — never stored
  in the DB); SaaS adapter boundary recorded (KMS impl may be a seam
  until the hosted tier ships).
- Per-tenant DEK: generation, wrap/unwrap, storage model; encrypt/
  decrypt at the **repository boundary** (roadmap §5 — never in DTOs,
  logs, or audit payloads).
- Key-isolation proof per `08` §4: tenant A's DEK never decrypts tenant
  B's ciphertext — asserted in the security suite.
- Rotation path documented (re-encrypt path per `07` §4); crypto-shred
  proven: destroy a tenant's DEK → its ciphertext unrecoverable (the
  cond-12 erasure primitive).
- Encrypted fields stay absent from audit payloads/logs — P1-T7
  redaction verified against real ciphertext columns.
- **TOTP ciphertext disposition — decide in-card (Phase-1 review S3):**
  `users.totp_secret` ciphertext already exists under `adr/0006`'s
  interim deployment AES-GCM scheme (P1-T4 — a consciously deferred
  migration, not free plaintext). Either migrate it — cover legacy
  reads → re-encryption under `KMSProvider` → interim-key retirement —
  or record "deployment-key scheme stays for TOTP permanently" as an
  accepted exception with rationale. `07` §4 names `totpSecret` a
  designated encrypted field, so silent inheritance is not an option.

**Acceptance:** per-tenant DEK round-trips; A↛B isolation test green;
rotation + shred documented and tested; no ciphertext/key material in
logs or audit; the encrypt/decrypt contract is the surface P2-T10
consumes; the TOTP disposition is decided and covered — migrated under
`KMSProvider` (legacy read → re-encrypt → interim-key retired) or the
recorded permanent-deployment-key exception.

**Evidence (landed — PR #49 @ `8f7e161` on `development`):**

- Gate: `pnpm turbo build typecheck lint` 45/45; `pnpm format:check`
  clean; `pnpm -F @myofficehrm/api vitest run` **235 passed** against a
  bootstrapped postgres (bootstrap → apply 0001–0027 → coverage →
  drift, all PASS — `tenant_deks` enumerated platform-global in
  `policy-coverage.json`). 25 crypto tests green incl. 9 DB-gated.
- The layer: `KMSProvider` seam in `packages/sdk` (06 §5 provider
  conventions — `generateDataKey`/`wrap`/`unwrap`/`rewrap` + `keyId`,
  `KmsEncryptionContext` → AAD). `EnvKmsProvider` = the self-hosted
  deployment master key (`KMS_MASTER_KEY`, env-only, 64-hex/base64;
  `KMS_MASTER_KEY_PREVIOUS` = retired KEKs for rotation reads);
  `SaasKmsProvider` = the recorded fail-closed stub;
  `UnconfiguredKmsProvider` = unset-key fail-closed (adr/0006 posture —
  degrade, never boot-kill). `catalog.tenant_deks` via migration
  `0027` — platform-global wrapped-DEK store (`03` §2 TenantDek
  added, `03` → v1.2 — the one canon touch the card required, additive:
  §2 gained the entity the placement decision needed); FK→tenants
  ON DELETE CASCADE = structural shred; partial unique
  `(tenant_id,purpose) WHERE active` = the claim primitive.
- `TenantDekService` — the repository-boundary surface P2-T10 consumes:
  `encryptField`/`decryptField` over `dek1.<iv>.<tag>.<ct>` envelopes
  (fresh random 12-byte IV per seal — the GCM nonce rule; `{tenant,
  field}` bound in AAD); `EncryptedField` closed union = the `07` §4
  designated columns; decrypt never provisions (post-shred reads fail
  `DekNotFoundError`, not resurrect); plaintext DEKs process-local
  cache-only, purged on shred. DI: `@Global() CryptoModule` in
  `catalog/crypto` — the ONLY way the service crosses the
  bucket→catalog import ban (the same reason ConfigModule is global);
  the platform executor stays sealed in-module so the store is
  unreachable except through the seam.
- **TOTP disposition = MIGRATE, implemented** (S3): `dek1.` writes
  (enroll + lazy migration) activate via `AUTH_MFA_DEK_WRITE`; reads
  accept BOTH formats always. `loadSecret` reads `dek1.` direct, `v1.`
  via the interim key → re-seals + persists under the tenant DEK on
  that read via a ciphertext-only compare-and-set (best-effort — a DEK
  outage defers migration, never the login); interim key needed only
  for unmigrated rows. `auth-flows` plants a real `v1.` row → verify →
  stored `dek1.` → verify again DEK-only + CAS primitive on real rows.
- Proofs on real DB: A↛B isolation on real `users.totp_secret` rows +
  through real `tenant_deks`; crypto-shred → ciphertext dead
  (DekNotFound, re-provision can't reopen it — cond-12 primitive); FK
  cascade shred; KEK rotation `rewrapStaleDeks` re-seals a live row
  (old-KEK-only unwrap then fails); concurrent claim → one active row;
  tamper → FieldCipherError; redaction — real `dek1.` payloads through
  `AuditWriter` store `[REDACTED]` markers, zero ciphertext bytes in
  the serialized row.
- Rotation: KEK rotation implemented (`rewrapStaleDeks` + previous-key
  env list, runbook in `dek-envelope-encryption.md`); DEK-value
  rotation recorded as protocol — status='retired' stragglers +
  `listDecryptable` already support it; the re-encryption sweep needs
  P2-T10's columns to exist.
- Env plumbing: `KMS_PROVIDER`(selfhosted|saas)/`KMS_MASTER_KEY`/
  `KMS_MASTER_KEY_PREVIOUS` in env.schema, `.env.example`,
  docker-compose, e2e compose.env (pinned). No ciphertext/key material
  in logs — grep-verified: crypto layer logs are static strings, the
  one `${err}` is a static KmsUnavailableError; enroll's audit entry
  carries the envelope under the `totpSecret` deny key → marker.
- Flagged for owner: `KMS_PROVIDER=saas` selecting the stub today is
  the recorded fail-closed state; DEK provisioning-on-demand
  (`ensureDek` at provisioning time) is a lazy-ensure seam —
  `provisioning.service` hook recorded as follow-up, not wired.
- **PR-49 review round (7 findings, all addressed):**
  - Dockerfile missed `packages/sdk` (manifest COPY, source COPY, the
    `dist/index.js` export rewrite, AND the `.dockerignore` whitelist
    re-inclusion — it failed loudly at the COPY line as designed) —
    clean Compose builds could not resolve the new workspace dep. All
    four seams fixed; image build verified locally.
  - Lazy migration wrote the whole MFA patch (`setUserMfa`) — a
    concurrent re-enroll/confirm could be overwritten with the stale
    secret AND stale `mfaEnabled`. Now a ciphertext-only
    compare-and-set (`setUserTotpSecretIfMatch`) that lands only while
    the stored value still equals what was decrypted; a lost CAS
    re-reads the row once so a replaced secret is never verified
    against stale material. `confirm` likewise commits `mfa_enabled`
    ONLY (`setUserMfaEnabled` — no ciphertext write-back).
  - Shared-schema rollout (spec 14 §3): `dek1.` writes are gated on
    `AUTH_MFA_DEK_WRITE` (schema default `false`; compose `true` —
    single replica has no mixed-version window). Reads accept BOTH
    formats unconditionally; the flag is the rollback boundary.
  - `listTenantDeksForRewrap` covered `active` only — a `retired`
    straggler under the old KEK would pin it as a decryption
    dependency. Worklist now spans both decryptable statuses.
  - Rotation spec snapshotted/restores every wrap the catalog-global
    sweep touches — no half-rotated state on a reused test DB.
  - `openGcm` rejected empty-ct envelopes that `sealGcm("")` emits —
    now a strict 4-segment parse that accepts an empty ciphertext
    segment (empty plaintext round-trips; unit-tested).
  - The defer-log interpolated the Drizzle error object — failed-write
    params carry the ciphertext. Now logs the error NAME only.

**Non-goals:** the sensitive-field write paths themselves (P2-T10);
HSM/KMS vendor implementations beyond the seam; crypto-shred
*operations* (cond 12's export/delete suite — the shred primitive here,
the DSR flow at the phase gate).

---

### P2-T5 — Org structure (spec §4)

**Objective:** LegalEntity / Department / Position / Grade / CostCenter /
Location / WorkSchedule / HolidayCalendar (+Holiday) — migrations,
repositories, REST (`org:*`), and the spec §4 invariants.

**Context:** `03` §4 canon shapes; spec §§4.1–4.4 decisions (forest
dept trees, acyclicity, entity-consistent ancestry, normalized `code`
uniques, retirement-over-deletion); seed/demo fictional data only
(`08` §9).

**Requirements:**

- Business-schema migrations + Drizzle sets — `(tenant_id, id)` PKs,
  composite FKs, RLS+FORCE, `policy-coverage.json` enumeration
  (spec §9); normalized-code uniques per spec §§4.1–4.3.
- Invariant enforcement at write time: acyclic parent chains (entity +
  dept), dept ancestry entity-consistency, referenced-entity retirement
  (deactivate vs delete rules per spec §4.3), `WorkSchedule` pattern
  validation + `hoursPerWeek` consistency warning.
- REST per spec §10 (`org:read`/`org:write` seeded keys — the
  seed-refresh upgrade path `phase-1-backlog` P1-T6).
- Reference surfaces the employee card (P2-T6) needs: entity/dept/
  position/grade/location pickers read through `org:read`.

**Acceptance:** CRUD + every spec §4 invariant enforced server-side;
deny matrix on `org:*`; new tables in coverage + drift baselines; e2e
exercises at least the dept tree.

**Evidence (landed — PR #50 @ `7e4d180` on `development`;
scope expanded mid-card to land the platform-wide
`03` §10 four-state record lifecycle):**

- Gate: `pnpm turbo build typecheck lint` 61/61; `pnpm -F
  @myofficehrm/api vitest run` green + the DB-gated org spec run
  **29/29** against the rebuilt scratch postgres;
  `pnpm format:check` clean.
- Migration lane on the REBUILT e2e scratch DB (`127.0.0.1:15432` —
  applied migrations are checksum-verified immutable, so
  drop+recreate + `bootstrap` + `apply` ran `0001`–`0036` clean);
  `coverage` (all 9 tables enumerated — tenant-scoped + FORCE),
  `isolation`, `drift`, `compat` all PASS.
- e2e lane: `org-tree.spec.ts` **2/2** — forest build + materialized
  `path` through real HTTP auth (spec caught a real double-envelope
  on the 9 GET-single + tree handlers — `{data:{data:{…}}}`, fixed
  and re-verified live).
- **§10 lifecycle implemented:** `active`+`deleted_at`+`purged_at`+
  `created_by` on all nine org tables (Holiday included — lifecycle
  entity, `holidays→calendar` FK now RESTRICT); uniques stay global
  (codes reserve forever — restore can never collide); generic
  `lifecycleOps` transition engine — archive (`org:archive`,
  referenced rows archive fine), purge (`org:purge`, archived-only +
  required reason in the audit payload), single-restore→Active,
  bulk-restore→prompted `active` all-or-nothing, unpurge
  (`system-administrator` ROLE gate — new `AuthPrincipal.roles` via
  `listRoleKeysForUser`; purged→archived only), hard delete
  privilege-first (creator OR `org:hard-delete` OR sysadmin) +
  zero-references (`ORG_REFERENCED` counts all referencing rows);
  `?view=list|archived|purged` per collection — Purged gated at the
  read (sidebar mount = the later UI card, P2-T3 split); active-only
  reference validation; lifecycle columns transition-endpoint-only
  (`ORG_INVALID_TRANSITION` 409 — PATCH on purged, `active` on
  archived; archived rows still take field edits); distinct audit
  actions per `07` §6. Spec bumps: `03` 1.2→1.3 (§10 four-state
  rewrite, open-ended "all reference/master-data entities unless
  explicitly exempted" + §4 lifecycle note + `03:949` list
  reconciled), `07` 0.4→0.5 (retention sweeps `deleted_at`;
  `purged_at` is UI-state), employee-core 0.2→0.3 (§4.3 reconciled).
- **Invariant → rejecting-test map** (29-test
  `hrm/org/org.integration.spec.ts`, DB-gated):
  dept reparent-into-descendant / self-parent → `ORG_CYCLE`;
  cross-entity parent → `ORG_ANCESTRY_MISMATCH`; hard-delete a
  dept/location referenced by child/position/`user_roles.scope_*` →
  `ORG_REFERENCED`; inactive/archived parent or grade/entity/calendar
  reference on write → `ORG_INACTIVE_REFERENCE`; duplicate code under
  case-fold → `ORG_DUPLICATE_CODE` (naming the archived holder when
  invisible); `WorkSchedule` bad pattern rejects + `hoursPerWeek`
  mismatch warns. **Transition matrix:** archive sets `deleted_at`+
  `active=false` in one write (referenced rows archive fine);
  purge gated archived-only + reason-required (reason asserted in
  the audit payload); unpurge sysadmin-only → lands Archived never
  Active; single restore → Active; bulk restore applies the prompted
  `active` and rolls back all-or-nothing on a mixed-state set;
  hard-delete rejects under-privileged actors + referenced rows,
  succeeds for creator / `org:hard-delete` / sysadmin; the three
  views return exactly their sets (Purged is role-gated, not
  permission-gated); PATCH can't resurrect (`active` on archived or
  any patch on purged → `ORG_INVALID_TRANSITION`); archived rows
  stay point-lookup-readable but list-invisible; a live child of an
  archived parent surfaces as a tree root (never silently dropped).
- **Seed-refresh path (P1-T6 mechanism):** `org:read`/`org:write`/
  `org:archive`/`org:restore`/`org:purge`/`org:hard-delete` +
  `SEED_SYSADMIN_ROLE_KEY` = `system-administrator` (tenant admin
  bound to both roles) live in `db-business/src/seed.ts` — fresh
  installs seed them; existing tenants converge via
  `node dist/seed.js refresh --tenant <id>` (proven live on the
  pre-card e2e tenants — no re-provision, no migration).
- **Real bugs the suites caught:** naive `error.code === "23505"` —
  drizzle wraps the PG code on `error.cause`, fixed by mirroring the
  canonical cause-walking `isUniqueViolation` into `db-business`; a
  post-violation holder lookup CANNOT run on the aborted tx (`25P02`)
  — code-reservation became a deterministic pre-check, the unique
  constraint backstops the check→write race; double-envelope on
  every GET-single + the tree read (above).
- Audit: every mutation + every lifecycle transition appends
  `AuditWriter` same-tx (`org.*` distinct actions); asserted in the
  spec via `listAuditLogs`.

**Non-goals:** org-chart visualisation (V1.1); employees themselves
(P2-T6); ShiftTemplate/ShiftAssignment (V1.1 seam); the
List/Archived/Purged mini-sidebar mount — the `?view=` query surface +
read-side sysadmin gate are this card's contract work, the screens
land with the org module's UI card (the P2-T3 split).

---

### P2-T6 — Employee + Employment + lifecycle events (spec §§2–3; D14)

**Objective:** employee CRUD, employment records, the `userId` link, and
the lifecycle-event write path — the first real `OutboxEvent` consumer.

**Context:** spec §2 (link semantics, employeeNumber rules, employment
invariants) + §3 (event taxonomy, write map, append-only, dating
semantics, outbox types); `03` §5 canon shapes; `07` §4/`03` §8 audit
rules. D14 provisional default stands — transactional outbox, in-process
dispatch (`02` §7).

**Requirements:**

- Migrations: `employees`, `addresses`, `employments`,
  `lifecycle_events`, `terminations`, `outbox_events` (the D14 expand —
  `03` §8) + `policy-coverage.json`; uniques per spec §9 (incl. the
  partial `userId` link unique).
- CRUD + the §2 invariants: one active employment, number rules
  (normalize-compare uniqueness, never reuse cross-person), denormalized
  mirrors updated same-tx.
- Lifecycle write path per spec §3.2 — every event type's state
  mutation + event row + outbox event + audit in ONE transaction;
  append-only grant posture (§3.1); manager-cycle check (§4.4) incl.
  separation report-reassignment; backdated semantics per §3.3;
  future-dated recorded pending (application = the P2-T9 sweep).
- Outbox dispatcher per `02` §7 — in-process handlers now; event types
  per spec §3.4.
- Wire Employee/Employment inbound references into the `lifecycleOps`
  descriptor map (P2-T5) — the `positions`/`grades`/`costCenters`/
  `workSchedules`/`holidayCalendars` `references:` stubs are empty
  placeholders until Employee lands; the hard-delete zero-reference
  gate must count them (review nit, P2-T5).
- REST per spec §10 (`employees` + `employments` + lifecycle-events);
  permission keys per spec §8.1.

**Acceptance:** every §3.2 event type lands correct state + payload;
`employee.*` outbox events write + dispatch in-process; audit rows
chained; mirrors drift-free; deny matrix + field filtering per §8.2.

**Evidence (landed — PR #51 @ `bdbf7c6` on `development`;
the owner ruling shipped verbatim: the record-lifecycle model is
TWO ORTHOGONAL LAYERS — domain lifecycle (`status` via §3.2 events,
business truth) vs visibility lifecycle (`deletedAt`/`purgedAt`,
administrative truth) — never conflated):**

- Gate: `pnpm turbo build typecheck lint` green;
  `pnpm -F @myofficehrm/api typecheck` + `lint` clean;
  `pnpm format:check` clean. DB-gated suites **executed** on the live
  postgres (`pnpm test` skips them under turbo's env filter; run
  directly with the `.env` connection set): `hrm/employee/
  employee.integration.spec.ts` **22/22** + `hrm/org/
  org.integration.spec.ts` **34/34** — the P2-T5 profile unbroken by
  the engine generalization.
- Migration lane: `bootstrap` → `apply` ran `0001`–`0042` clean on a
  rebuilt `myofficehrm` db — the six new tables (`employees`,
  `addresses`, `employments`, `lifecycle_events` append-only —
  `GRANT SELECT, INSERT` + `REVOKE UPDATE, DELETE` + the
  `policy-coverage.json` grantException, `terminations`,
  `outbox_events`) on `(tenant_id,id)` PKs, composite RESTRICT FKs,
  RLS+FORCE; `coverage`, `isolation`, `drift` all PASS.
- **§3.2 four-write spine implemented:** `POST /employees` (hire)
  and `POST /employees/:id/lifecycle-events` (probation,
  confirmation, promotion, transfer, suspension, reinstatement,
  resignation, termination, rehire) each land state mutation +
  `lifecycle_events` row + `outbox_events` row + audit row in ONE
  tx — the spec's `expectFourWrites` asserts all three records per
  event. §3.3: backdated events apply through a per-field
  latest-mover map (a March promotion can't rewrite June's position
  — spec-proven); future-dated events record `applied_at NULL`
  (pending — the P2-T9 sweep applies; reads never self-apply).
  §4.4: manager writes walk the upward chain in-tx under the new
  `HIERARCHY_LOCK_MANAGERS=3` advisory lock — self/chain/>25-hop
  cycles reject `EMPLOYEE_CYCLE` 422; separation reassigns reports
  (skip-level default, per-report override) in the same event.
- **§2.1 invariants:** employeeNumber normalize-compare unique
  across all employments — `EMPLOYEE_NUMBER_TAKEN` 409 on a
  case-variant; one ACTIVE employment; the six employment mirrors +
  `status` resync same-tx after every applied event (no PATCH path
  can write them — drift-proof by construction); `userId` link —
  partial unique + resolve-else-422 + `EMPLOYEE_USER_LINKED` 409.
- **Two-layer domain profile (§10):** `lifecycleOps` extracted to
  `shared/lifecycle/visibility-ops.ts` — ONE engine parameterized
  per descriptor (`domainOwnedStatus` splits reference vs domain
  behavior — no divergent copies). On employees: archive/purge write
  ONLY `deletedAt`/`purgedAt` — spec asserts `status` untouched
  (suspended stays suspended behind archive) and ZERO new
  `lifecycle_events` rows (administrative events = audit only);
  restore returns the prior `status` intact; bulk restore takes
  `{ids}` only — no status prompt; unpurge + purged view are
  `system-administrator`-role-gated; hard delete = OR-gate
  (creator/`employee:hard-delete`/sysadmin) then zero references.
- **Outbox (D14 first consumer):** `shared/outbox/outbox.service.ts`
  — `append` same-tx + `drainPending` post-commit in-process
  dispatch through a per-type + `*` handler registry (queue
  transport deferred per `02` §7 provisional default); a throwing
  handler marks `attempts`/`lastError` for retry, never loses the
  row — spec-proven. `employee.hired/created/updated/deleted` +
  every §3.4 `employee.<verb>` event type lands.
- **P2-T5 stubs wired:** `positions`/`grades`/`costCenters`/
  `workSchedules`/`holidayCalendars`/`departments`/`legalEntities`
  reference counts now count employee mirror + employment inbound
  refs — spec-proven `ORG_REFERENCED` on a department/position an
  employment points at; a clean department still hard-deletes.
- **§8.2 field filtering:** `identity:read`-less callers get rows
  minus `personalEmail`/`dateOfBirth` (omitted, never 403-on-read);
  `identity:write` gates those fields + the whole `addresses`
  sub-resource (one row per `(employee,type)` upsert — spec-proven).
- **Spec edits:** `03` §10 → **v1.4** — the two-layer rewrite: the
  visibility columns are universal on tenant business entities;
  `active` is per-type (reference entities the boolean, domain
  entities their `status`); archive/purge never write `status`,
  restore preserves domain state, bulk restore has no status prompt
  on domain entities, visibility transitions are audit events not
  domain events; **the exemption clause is gone** — Employee carries
  the layer now, `User`/`EmployeeDocument` are recorded as landing
  the columns with their owning cards (the identity card and P2-T7
  respectively — NOT migrated here). `07` needed NO bump — §8's
  retention wording is layer-agnostic (sweeps `deletedAt` either
  way). `employee-core` 0.3→0.4 (§2.1 field list drops the stale
  "soft delete" wording for the domain-profile columns; §4.3 names
  the two-layer model).
- **Recorded decisions:** `workScheduleId`/`holidayCalendarId` are
  employee-owned assignment fields (the canon Employment shape
  carries no backing columns — hire + PATCH write them, no mirror
  sync); `payload.changes` is the canonical from/to shape under the
  §3.2 sketches; `applied_at` = the apply pass ran (hire/rehire run
  it at write even when the new employment is `future` — activation
  is the employment row's own status).
- **Spec-caught bugs (real ones, fixed):** `separate()` carried a
  nonsense `actorId` expression + a shared `currentPayload` hack —
  now passes actor+payload explicitly; spec itself needed fixes —
  the hard-delete "outsider" inherited the default key set (real
  OR-gate proof needs a pruned actor), purge is permission-keyed
  not role-keyed (only unpurge + the purged view bind the role),
  and teardown learned that `lifecycle_events`' append-only grant
  anchors `employees` under `app_runtime` — `purgeEmployeeData`
  deletes the deletable set + releases org references, the anchored
  pair stays like `audit_logs`, and `dropTenantFixtures` (the
  ADMIN-owned path) tears them down including the manager self-FK
  null-first.
- Audit: every write + event + visibility transition appends
  `AuditWriter` same-tx (`employee.*` + `employee.<verb>` actions);
  asserted via `listAuditLogs` in `expectFourWrites`.

**Non-goals:** the future-event application sweep + consistency job
(P2-T9 runner); documents (P2-T7); sensitive records (P2-T10); ESS
surfaces (P2-T11); compensation writes via promotion events beyond
the §3.2 seam (lands with P2-T10's store).

---

### P2-T7 — Documents + FileObject pipeline (spec §5)

**Objective:** `FileObject` upload → scan → serve pipeline +
`EmployeeDocument` — the AV seam, type/size gates, signed downloads,
download audit.

**Context:** `03` §8 FileObject state machine + §5 EmployeeDocument;
`07` §5 (AV in the upload pipeline is mandatory, not optional);
`StorageProvider` (`02` §2 — local disk default, `14` §1 self-host
baseline stays Postgres-only; S3 is a provider impl); spec §5 decisions
(allowed types, 25 MB cap, detected-MIME governs, quarantine
disposition, starter `documentType` vocabulary).

**Requirements:**

- `FileObject` + `EmployeeDocument` migrations + repositories;
  `StorageProvider` local-disk impl + the S3-compatible seam.
- Scan state machine `uploaded → scanning → clean | quarantined`;
  `AvScanner` provider port + ONE working adapter — decide and record
  (ClamAV-class compose service is the working assumption; the
  Postgres-only baseline claim survives because the adapter is an
  additive compose service, not a datastore).
- Download authorization: signed issuance, `clean`-only, `documents`
  group + sensitive flag enforced, every issuance audited (spec §8.2).
- `documentType` starter vocab + `sensitive`/`employeeSubmittable`
  flags; `expiryDate` stored (the sweep lands in P2-T9).

**Acceptance:** upload→scan→serve flow end-to-end; quarantined bytes
unreachable (403 at issuance); clean-file signed download audited;
type/size gates enforced; e2e exercises upload + download.

**Evidence (landed — PR #52 @ `7049050` on `development`):**

- Gate: `pnpm turbo build typecheck lint` 45/45 green;
  `pnpm format:check` clean; `pnpm test` green workspace-wide
  (DB-gated suites skip under turbo's env — they were **executed**
  directly with the connection set: `hrm/documents/
  document.integration.spec.ts` **18/18**, full api suite
  **352 pass / 0 fail** on a scratch `myofficehrm_p2t7` database —
  the dev DB was left untouched: its `0037` ledger hash predates
  the branch file, and the runner refuses post-apply drift).
- Migration lane: `bootstrap` → `apply` ran `0001`–`0044` clean —
  `file_objects` + `employee_documents` on `(tenant_id,id)` PKs,
  composite RESTRICT FKs, `UNIQUE(tenant_id,storage_key)` /
  `UNIQUE(tenant_id,file_object_id)`, status + documentType CHECKs,
  RLS+FORCE `FOR ALL TO PUBLIC`, `app_runtime` grants;
  `coverage`/`isolation`/`compat`/`drift` all PASS.
- **THE GATE proven:** bytes serve ONLY from `clean` — issuance
  403s a quarantined file, 409s a `scanning` one; the FETCH half
  re-checks visibility + `clean`, so a token minted at `clean`
  dies 403 the moment the file leaves `clean` or its document
  archives (gate order: visibility first, then `clean`, at both
  ends). The quarantine-flow proof is real: an EICAR-bearing
  upload lands `quarantined` + `document.file.quarantined` audit,
  rows stay (audit-visible disposition), issuance refuses, a
  forged fetch with a clean-file token refuses; the 30-day
  quarantine-purge sweep is recorded as P2-T9's (rows survive).
- **Recorded decisions:** adapter = **clamd over INSTREAM TCP**
  (`ClamAvScanner`, `node:net`, `CLAMAV_HOST`/`CLAMAV_PORT`/
  `CLAMAV_TIMEOUT_MS`) — an additive compose service, NOT a
  datastore, so `14` §1's Postgres-only baseline survives;
  `AV_SCANNER=disabled` binds `UnavailableAvScanner` (fail-closed,
  never a clean-approval backdoor). Fail posture = **fail-queued**:
  scanner unreachable/error replies/timeouts →
  `AvUnavailableError` → the file stays `scanning`, never serves;
  the issuance path lazily re-drives the scan, so a queued file
  releases WITHOUT re-upload (spec-proven both directions). S3 =
  recorded fail-closed `S3StorageProvider` stub (the
  `SaasKmsProvider` posture) until the hosted tier lands.
- **Gates enforced (employee-core §5.1 [DECIDED]):** type
  allowlist pdf/jpeg/png/webp/csv/docx/xlsx — code-level default +
  `FILE_ALLOWED_MIME` deployment replacement (never tenant-
  editable); 25 MB `FILE_MAX_BYTES` at the busboy limit AND
  re-asserted at the service — a truncated stream deletes its
  partial object, no row and no bytes; detected-MIME governs —
  `file-type` magic sniff + UTF-8 probe maps binary-silent text
  classes to `text/plain`, csv↔text declared/detected equivalence
  honored, a renamed mismatch (PNG declared application/pdf)
  REJECTS 422 `DOCUMENT_MIME_MISMATCH` with no row; a disallowed
  detected class (MZ binary) rejects too.
- **storageKey / originalName:** keys are generated uuids — the
  disk path is `<FILE_STORAGE_ROOT>/<bucket>/<uuid>` written `wx`
  (no clobber); `../../etc/passwd` as `originalName` still lands at
  the uuid (spec-proven); `originalName` is display-only —
  sanitized RFC 6266 `attachment` disposition on serve, never a
  path segment or a log line.
- **Signed issuance + audit (03 §9):** `signFileToken`
  (purpose `file-content`, `sub`=FileObject, `tid`-bound,
  `FILE_DOWNLOAD_TTL_SECONDS` 30s–1h) minted at `POST
  /documents/:id/download`; stream at `GET /files/:id/content`
  (public route — the token IS the authorization, tenant-bound
  and re-verified against live visibility+clean). Every issuance
  appends `document.download.issued` AuditLog same-tx — ip/ua/
  requestId meta, never bytes. Permissions: `documents:write`
  uploads/updates, `documents:download` issues, the `documents`
  field-group gates sensitive (non-owner sensitive reads audit
  `document.sensitive.read`; the owner's own read doesn't, §8.3).
- **§10 two-layer on EmployeeDocument:** the universal columns
  (`deleted_at`/`purged_at`/`created_by`) land here — the owning
  card `03` §10 v1.4 recorded. `lifecycleOps` descriptor with
  `domainOwnedStatus` — archive/purge write ONLY visibility
  columns (the FileObject `status` is never fabricated);
  restore/unpurge/hardDelete per the engine's matrix; hard delete
  retires doc row → file row → BYTES (spec asserts the on-disk
  object is gone).
- **Endpoints:** `POST /employees/:id/documents` (multipart
  `file` — streams through a custom multer `StorageEngine`
  straight to the provider, no 25 MB in memory; the `FileUpload`
  component's controlled `File[]` → `FormData` contract fits);
  `GET /employees/:id/documents?view=list|archived|purged`;
  `GET`/`PATCH /documents/:id`; issue + content routes above;
  archive/restore(+bulk)/purge/unpurge/`DELETE` transitions on
  `documents:*` keys seeded via `SEED_PERMISSIONS`.
- **Spec fidelity note:** the DB-gated suite drives the REAL
  `ClamAvScanner` adapter — a spec-local loopback TCP server
  speaks clamd's INSTREAM framing (`zINSTREAM\0` + length-prefixed
  chunks + zero terminator → `stream: OK`/`…FOUND`), EICAR included,
  with a kill-switch for the fail-queued proof; the compose lane's
  real clamd needs no spec double. `multer` 2.5 ships no types —
  the engine's structural file/request shapes are declared locally
  (no `@types/multer` dep); `file-type` added as an explicit dep.
- **Spec-caught fixes (real ones):** `purgeEmployeeData` now
  deletes `employee_documents`/`file_objects` ahead of the
  employees they RESTRICT AND releases `userId` — a linked spec
  employee otherwise RESTRICT-blocks the user teardown; the
  sensitive-owner fixture needs `identity:write` to hire with a
  `userId` link (the §8.2 gate is real); the AV port could NOT be
  rebound from the spec module (DocumentService resolves
  `AV_SCANNER` inside `HrmModule`) — hence the INSTREAM fake,
  which is the better evidence anyway.
- **Non-goal confirmations:** `document.expiring` + quarantine-
  purge sweeps recorded for P2-T9 (the retention rule — rows stay
  30 days, bytes never serve — is written into
  `document.errors.ts`); CSV import rides THIS FileObject gate
  (§7.1 — the import SURFACE lands with the P2-T9 runner);
  `employeeSubmittable` flag ships on the `documentType` vocab
  (contract/policy not submittable) for P2-T11's ESS surface.

**Non-goals:** `document.expiring` + quarantine-purge sweeps (P2-T9);
ESS self-upload surface (P2-T11); letters/doc-gen + e-sign (V1.1).

---

### P2-T8 — Field-group permissions live + notes/contacts/dependants/delegation (spec §§6, 8)

**Objective:** make `03` §9 field groups real — seeded keys, server-side
group filtering, the §8.3 default matrix — plus the spec §6 row set
(notes, contacts, dependants, skills, qualifications, delegation).

**Context:** `07` §2 (field-level control mandatory); spec §8.1 key
list + §8.2 semantics (omit-on-read vs 403-on-write; `team:read` subtree
intersection; download audit); spec §6 delegation rules; `UserRole`
scope columns already exist (`03` §3). Seed canon: new permission keys
land in `packages/db/business/src/seed.ts` + the `seed refresh`
re-apply path for pre-existing tenants (P1-T6 recorded precedent).

**Requirements:**

- Seed `org:*`, `employee:*` (create/import/delete), per-group
  `<group>:read|write`, `documents:download`; `tenant-admin` holds all
  (spec §8.1).
- Enforcement: grouped columns omitted on unauthorized reads, writes
  403 `PERMISSION_DENIED`; `team:read` resolves the §4.4 subtree and
  intersects with granted groups (never widens).
- §6 entities migrated + CRUD + the recorded rules (single-primary
  contact, dependent window, delegation non-overlap + expiry +
  delegation ≠ permission grant).
- Default matrix per spec §8.3 — verified in tests (admin/manager/self
  × each group).

**Acceptance:** field-group bypass attempts fail (`08` §4); the §8.3
matrix asserted row-by-row; §6 rules enforced; manager-scope tests
(`/team/*`-class reads never leak outside the reporting line).

**Evidence (landed — PR #53 @ `c504cf1` on `development`):**

- Gate: `pnpm turbo build typecheck lint` **45/45 green**;
  `pnpm format:check` clean; `pnpm test` — workspace unit suites pass
  under turbo (DB-gated suites skip under turbo's env per precedent);
  DB-gated api suite **executed directly** — **387/387** on a fresh
  migrated scratch db (`myofficehrm_spec2`: `bootstrap`→`apply`
  `0001`–`0050`, zero pre-existing data). Two env gotchas recorded
  for the next runner: `TENANT_FIXED_ID` in `.env` puts provisioning
  into self-host mode (snapshot source `community`, tenant pinned to
  the env id — **unset it** for the SaaS-path specs); and a DB reused
  across runs accumulates `platform_audit_logs` (the global chain —
  run DB specs on a fresh database).
- Migration lane: `coverage`/`isolation`/`compat`/`drift` all PASS —
  `0045`–`0050` land `employee_notes`, `emergency_contacts`,
  `employee_dependants`, `employee_skills`,
  `employee_qualifications`, `delegations` on `(tenant_id,id)` PKs,
  composite CASCADE FKs to the parent employee (valueless-without-
  parent children — `addresses` precedent, no lifecycle columns),
  RLS+FORCE, `policy-coverage.json`, `app_runtime` grants.
- **Scope-resolution design note (recorded decision):** the
  principal carries RAW `ScopedGrant[]`s (`roleKey` + `keys` +
  `scope_department_id|scope_location_id|scope_manager_id` loaded by
  `listScopedUserGrants` in the guard's `loadPrincipal` path);
  `ScopeResolver.resolve(tx, actor)` expands them INSIDE the
  caller's tenant transaction — each `scope_*` bound is one indexed
  read (`listEmployeeIdsByDepartment`/`…Location`), bounds
  INTERSECT (never union), unbounded → `"all"`; `team:read`'s set
  is computed differently — the subtree rooted at `scopeManagerId`
  when bound, else at the actor's OWN linked employee, still
  intersected with dept/location bounds (`listSubtreeEmployeeIds`
  — bounded recursive CTE, subtree roots memoized per resolve so
  two grants rooting at one manager walk once). `ownEmployeeId`
  (the §8.3 self axis) is resolved separately and never widens a
  grant. `scopeCovers`/`scopeCoversAny`/`scopeVisibleIds`/
  `scopeHoldsKey`/`scopeGroupRead|Write|Download` are pure set
  algebra over the resolved scope — **row-miss = 404, group-miss =
  403**, and a visible row denied by a privilege OR-gate is 403
  (the `hardDelete` ordering: readable → privilege-deny, invisible
  → not-found). Reads are service-gated, never guard-baked: read
  routes carry no `@RequiresPermissions` (a flat route key would
  lock out `team:read`/self principals); writes keep their
  decorators AND their scope checks. `employee:write`-class grants
  bound by `scope_*` write only within the bound — deny-on-write
  is scoped identically to read.
- **Field-group mechanism (one, not per-entity):**
  `shared/auth/field-groups.ts` — `FIELD_GROUP_KEYS` (the five
  groups + `documents:download` extra) + `GRANT_MATRIX` (§8.3 as
  executable data: admin/manager/self ×
  base/org/compensation/financial/identity/documents/notes) +
  `omitFields`/`selfGroupRead`/`selfGroupDownload`/
  `assertGroupWrite`. The employee DTO, the six §6 services, and
  the documents surface all ride it — omit-on-read (a readable
  row never 403s on a field), `PERMISSION_DENIED` on group-field
  writes, notes rides `notes:*` whole-resource.
- **Matrix→test map (`rowset.integration.spec.ts` 15/15, DB-gated):**
  §8.3-seed test — real `seedTenant` writes `manager` bound to
  exactly `{team:read, org:read}` (the matrix's base `read:subtree`
  ⇒ `team:read`, org `read` ⇒ `org:read`) and every matrix surface
  key is a real seeded permission; manager row — `team:read`
  principal reads the reporting subtree (root = own linked
  employee), never out-of-subtree rows, sees NO group fields on
  covered rows, subtree writes deny; self row — own base + identity
  + non-sensitive documents (sensitive list-withheld, direct read
  403, download issued for non-sensitive only), notes denied even
  on own row, another's row 404s; bypass row — `employee:read`+
  `employee:write` without `identity`/`notes` gets the row minus
  the fields + `PERMISSION_DENIED` on group writes + notes list/
  create 403s; scope_* rows — `scopeManagerId` roots the subtree
  at the BOUND manager; `scopeDepartmentId` bounds `employee:read`
  proven through the REAL `loadPrincipal` path (a scoped
  `user_roles` row → session → principal → bounded `list`/`get`);
  §6 sub-resources inherit parent scope (manager reads subtree
  contacts/skills, out-of-subtree 404, subtree writes 404);
  `documents:read` bounded to a manager subtree reads subtree docs.
- **§6 invariants proven:** EmergencyContact second-primary 409s
  on insert AND on promote (partial `UNIQUE … WHERE is_primary`);
  dependant inverted window 422s at `parseBody` (create) AND on a
  merged partial patch (service merges stored+patch before
  checking); delegation overlap per delegator+scope 409s
  (`findOverlappingDelegation` + `acquireDelegationLock` in-tx);
  disjoint windows + a different scope co-exist; `resolveCoverage`
  returns DISTINCT delegates (`all` covers any scope), expired/
  future/revoked rows never resolve; **delegation ≠ grant** —
  the delegate's `permissionKeysForUser` stays empty, zero
  `user_roles` writes, `actorId` records the real user; delegator
  self-service creates own coverage, a stranger 403s,
  self-delegation 422s.
- Spec-caught fixes recorded: `hardDelete` privilege-gate ordering
  (readable-row deny is 403, not 404); `resolveCoverage` duplicate
  delegates (`selectDistinct`); `file_objects.storageKey` is
  server-generated uuid (fixture passes a uuid, never a path);
  spec `actor()` fixtures across employee/org/document specs gain
  `scope.grants`; the route-metadata deny-matrix updated for
  undecorated reads (the check moved into the service, the deny
  did not). No spec headers bumped — §8.3 encoded verbatim, no
  normative correction needed.
- **Catalog retrofit (owner design-review ruling, same branch):**
  P2-T8's free-text `employee_skills.name` /
  `employee_qualifications.title` typing replaced by the
  **tenant-catalog pattern** — every curatable string-domain owns
  a concrete per-tenant catalog table (`skills`,
  `qualification_types`; NEVER polymorphic) shaped `name` +
  GENERATED `name_normalized` + `is_default` + `merged_*_id`
  self-FK + §10 reference profile. Recorded decisions:
  `name_normalized` = `lower(trim(collapse-ws(punct→space)))`
  (the app mirrors it exactly); it is a SEARCH KEY not a
  §10-reserved code — `UNIQUE(tenant_id, name_normalized) WHERE
  deleted_at IS NULL`, the partial live-only unique is deliberate;
  `category` = nullable free text on `skills` only; fuzzy =
  app-side bigram-Dice (no `pg_trgm` on the shared schema);
  `qualification_types` seeds `BSc|MSc|PhD|MBA|Professional
  Qualification|Higher Diploma|Diploma|Certificate`
  (`is_default=true`, system `created_by`) at provisioning,
  `skills` seeds EMPTY; `is_default` is picker-visibility ONLY
  (three states: live-default suggested | live-non-default usable
  | archived gone-or-merged — no status enum, no approval queue).
- **Reshaped row tables:** `employee_skills.name` → `skill_id`
  NOT NULL composite RESTRICT FK + `UNIQUE(tenant_id, employee_id,
  skill_id)` (the merge-dedupe contract); `employee_qualifications`
  gains `qualification_type_id` NOT NULL RESTRICT — `title` STAYS
  free text (type = the class, title = the specifics); NO dedupe
  unique (two BScs co-exist; merge repoint is collision-free).
  Migrations `0048`/`0049` AMENDED in place — clean schema
  history, ledger hashes change (dev DB needs drop/recreate).
- **Reuse-on-write design note:** dedupe at write time via
  `shared/catalog/` (`catalog-match.ts` normalize + Dice ranking,
  `catalog-resolve.ts` parameterized across the two tables):
  live normalized match attaches the existing row (one catalog
  row serves N employees) → fuzzy non-defaults return as
  did-you-mean → else insert `is_default=false` (`createdBy` =
  caller); archived-MERGED match redirects one hop to the target
  (archived-without-merge re-creates fresh — the recreate
  treadmill dies, re-typed names stay legal); `ON CONFLICT`
  upsert returns the same row on same-name races.
- **Merge semantics (single tx, order fixed):** repoint
  references → set `merged_*_id` tombstone → archive source —
  RESTRICT makes any other order fail loudly; merge-into-
  archived FORBIDDEN (one-hop pointer rule); skills collisions
  dedupe target-wins `max(level, years)`, loser deletes in-tx;
  qualification repoint collision-free; audit `*.merged` =
  `{from, to, rows_repointed}`; promote/demote flip
  `is_default` only.
- **Lifecycle wiring:** both catalogs on `lifecycleOps` reference
  profile + the NEW `archiveRequiresZeroReferences` descriptor
  flag — a referenced catalog row must merge-first (tightens
  §10's "references stay valid" default for catalogs);
  restoring a name re-claimed by a newer live row is a domain
  409 (`CATALOG_INVALID_TRANSITION`), never a raw 23505 —
  `write` translates the partial-unique violation.
- **Permissions + surface:** `skills:*` + `qualification-types:*`
  (read|write|archive|restore|purge|hard-delete) seeded +
  tenant-admin granted via seed refresh; employee-facing
  add-skill rides `employee:write` (§8.3 `base` surface —
  verified against GRANT_MATRIX, not assumed); REST —
  `GET|POST /skills`, `GET|POST /qualification-types`, `PATCH`,
  `POST :id/merge|promote|demote` + §10 transitions;
  `GET ?q=` returns the ranked union — exact → defaults → fuzzy →
  archived-merged redirects annotated with target — plus an
  honest `canCreateNew`.
- **Catalog spec (`catalog.integration.spec.ts` 9/9, DB-gated):**
  normalized-reuse across employees incl. non-default rows;
  archived-merged re-type attaches the target (zero new rows);
  merge repoints + tombstones + archives + dedupes collisions
  in one tx; archived row reports merged-into; merge-into-
  archived 409s; promote/demote flips suggestion only;
  suggestion ordering + `canCreateNew`; §10 lifecycle on both
  catalogs (archive blocked by inbound refs → merge-first);
  restore-after-reclaim 409; two same-type qualifications
  co-exist; tenant isolation.
- **Scope-group extension (owner design-review ruling, same
  branch):** `user_roles` gains a fourth bound —
  `scope_group_id` → `scope_groups`, a named, reusable scope
  collection. The single-value-per-row model didn't scale (20
  offices = 20 grant rows, each re-edited per new office);
  now one grant binds a maintained set — office #21 lands via
  ONE `scope_group_members` insert, zero `user_roles` writes.
  Tables (migration `0051` — new file, committed numbering
  untouched): `scope_groups` (name + GENERATED
  `name_normalized` — the catalog normalization rule — +
  `description` + §10 reference profile + live-only partial
  name unique — a search key, not a §10 code) and
  `scope_group_members` (ONE bound per row —
  `(department_id IS NULL) != (location_id IS NULL)` CHECK,
  composite RESTRICT FKs to the group AND to departments/
  locations, per-bound-type partial dedupe uniques).
  `user_roles` gains the column + composite RESTRICT FK; the
  scope-unique key gains `scope_group_id` (NULLS NOT DISTINCT
  — the drizzle-named constraint now; the dropped one was
  postgres's 63-char-truncated auto-name
  `…_scope_department_id_sc_key`). RLS+FORCE + `app_runtime`
  grants; `policy-coverage.json` needs no new entries
  (uniform DML default).
- **Resolver expansion (live, never flattened):**
  `ScopedGrant.scopeGroupId` folds through `loadPrincipal`;
  `ScopeResolver` expands group → member bounds →
  `listEmployeeIdsByDepartment`/`…Location` UNIONed into one
  bound set — memoized per resolve (two grants on one group
  walk once, like subtree roots) — then INTERSECTed with the
  row's other bounds. Within-grant intersect / across-grant
  union unchanged; a NULL-bound grant still swallows to
  `"all"`. Recorded ruling: **member = node-only** — a dept
  member is that dept's direct membership, subtree expansion
  is a deferred "subtree groups" flag (`scope_department_id`
  itself is direct-membership too — verified against
  `listEmployeeIdsByDepartment`).
- **Admin surface + lifecycle (`platform/access/`):**
  `ScopeGroupService` + `ScopeGroupController` under
  `/scope-groups` + `/:id/members` — create (live-name
  normalized dedupe → `SCOPE_GROUP_NAME_IN_USE` 409), rename/
  description/active patch, member add (live+active org-node
  validation → `SCOPE_GROUP_MEMBER_INVALID` 422; idempotent
  re-add returns the same row) + remove. §10 reference
  profile via `lifecycleOps` — archive gated on `user_roles`
  ONLY through the new `archiveReferences` descriptor slot
  (members are the group's own content — they survive for
  restore); hard-delete gates on `user_roles` + members via
  `references:`; restore-after-reclaim → domain 409
  (`SCOPE_GROUP_INVALID_TRANSITION`), never raw 23505.
  `scope-groups:read|write|archive|restore|purge|hard-delete`
  seeded; tenant-admin holds all (spec asserts
  `findPermissionByKey` on a real `seedTenant`). Org-side:
  `departmentReferences`/location `references` count
  `scopeGroupMember` bounds (mirroring `userRole`); RESTRICT
  FKs backstop. Grant assignment: `assignUserRole` accepts
  `scopeGroupId` — no REST grant endpoint exists yet; the
  repo seam carries fixtures + future endpoints.
- **Spec (`scope-groups.integration.spec.ts` 7/7, DB-gated):**
  live union expansion — a member add widens the SAME grant
  with zero `user_roles` writes (proven through the real
  `loadPrincipal` path: `user_roles.scope_group_id` → folded
  `ScopedGrant` → `ScopeResolver`), a member remove narrows;
  within-grant intersect (group ∩ location narrows to the
  overlap); across-grant union holds; a NULL-bound grant
  still resolves `"all"`; node-only member (a child-dept
  employee is NOT covered by a parent-dept member); RESTRICT
  blocks the bound dept's physical delete + the references
  gate names `scopeGroupMember`; archive blocked while a
  live grant binds the group, lands with members present,
  restore lands; the six keys seed end-to-end. Booted
  `SharedModule + PlatformModule` + the auth-flows
  `SpecCryptoModule` shim (`TenantDekService` over the
  in-memory store — platform/ can't reach catalog/'s
  CryptoModule); fixtures are repo-level rows (platform/
  can't reach hrm/ — resolution, not hire semantics, is what
  the suite proves). `0051` catch recorded: the old
  `user_roles` unique constraint carries postgres's truncated
  auto-name — DROP CONSTRAINT names it verbatim.
- **Review-pass fixes (local review, same branch):**
  `scope_groups.active` was dead weight — archive can't fire
  under `user_roles` bindings so `active=false` was the only
  suspend lever and it did nothing; `listScopeGroupMemberBounds`
  now joins the group row (`active AND deleted_at IS NULL`) —
  a deactivated group expands to ZERO bounds, which still push
  into the intersect as an empty set: suspension narrows every
  bound grant to nobody, never widens one (spec-proven:
  suspend→empty→reactivate→covered). Delegation lifecycle:
  `createDelegation` rejects dead parties — `deletedAt`/
  `purgedAt` on the delegator → `EMPLOYEE_INVALID_TRANSITION`
  409 (after the scope check, `assertRowWritable` disclose
  order), on the delegate → `VALIDATION_FAILED` 422;
  `resolveCoverage` can no longer surface a dead approver.
  `attachmentFileObjectId` validates the FileObject exists on
  create+update (domain 422 — file pipeline state deliberately
  unchecked, an attachment ref is a link not a serve). Ranker:
  with `q` typed, `default`+`redirect` buckets score-filter at
  the fuzzy threshold (unrelated promoted rows no longer crowd
  out did-you-mean matches ahead of the limit slice);
  `canCreateNew` false on empty query. §8.2 records the
  intersect rule: group keys never grant row visibility alone
  (`documents:read`-only 404s the parent — asserted in-suite).
  Suite after fixes: 4 touched files, 52/52 green.

**Non-goals:** the ESS surface exercising self grants (P2-T11);
custom-field group assignment (Phase 4, `04` §2's seam noted); report-
level field filtering (`06` §3 — Phase 5).

---

### P2-T9 — Tenant-scoped job runner + CSV import (spec §7; cond 11)

**Objective:** the `ScheduledJob` consumer — jobs carry `tenant_id` and
re-establish `withTenant()` context (`adr/0007` cond 11, the P1-T2
contract) — landed with its first real workloads: CSV employee import
+ the recorded sweeps.

**Context:** cond 11's acceptance = before the first background job
ships; this card is ordered to be it. Spec §7 decides all import
semantics (AV gate, normalization, registry, anchors, partial commit,
empty-cell rule, dry-run, caps, single-active-job). Sweep consumers
waiting on the runner: lifecycle future-event application (spec §3.3),
`document.expiring` emission (spec §5.2 / `06` §4), quarantine purge
(spec §5.2), consistency check (spec §11).

**Requirements:**

- Job runner over `scheduled_jobs` (`03` §8): payload carries
  `tenant_id`; every job re-establishes context via `withTenant()`
  before data access; claim/heartbeat/retry semantics recorded;
  fictional-collision proof — a job running under tenant A's context
  cannot see B's rows (the cond-11 test, asserted).
- CSV import per spec §§7.1–7.4 verbatim — FileObject AV gate, header
  normalization + registry, anchor matching + conflicting-keys +
  in-file dupes, update-vs-insert + empty-cells-never-clear,
  per-row-atomic partial commit, dry-run preview + confirm step,
  caps + single-active-job, `sendInvite` → `UserToken` seam.
- The four sweeps above land as the runner's other consumers (they
  share the contract — no per-sweep re-invention).

**Acceptance:** import end-to-end incl. preview + partial-commit error
report; cond-11 isolation test green; sweeps apply on schedule;
`import` rows audited + `employee.hired` events emitted per inserted
row (spec §7.3).

**Evidence (landed — PR #54 @ `63ca76b` on `development`):**

- **Tables.** Migrations `0052`–`0055`: `business.scheduled_jobs` +
  `business.import_jobs` (`03` §8 verbatim — `(tenant_id,id)` PK,
  RLS+FORCE, `policy-coverage.json`; `import_jobs` carries the §7.4
  floor — partial `UNIQUE(tenant_id) WHERE status IN
  ('staged','validating','importing')`, raced stages floor to
  `IMPORT_ACTIVE_EXISTS` 409 via `isUniqueViolation`); `file_objects.
  quarantined_at` (purge age basis + durable done-marker — NULL after
  the object delete, row survives for audit per `07` §8); a narrow
  `GRANT UPDATE(applied_at)` on `lifecycle_events` — the P2-T6
  recorded seam; column grants are `relacl`-invisible so no
  coverage/drift change was needed (verified: lane stays green).
- **Runner contract** (`shared/jobs/job-runner.service.ts` —
  in-process interval driver; the compose api IS the scheduler, a
  second replica claiming concurrently is safe via `FOR UPDATE SKIP
  LOCKED`). Per tenant per tick: reclaim `running` rows whose
  `locked_at` is older than `JOBS_STALE_SECONDS` (lost-claim reclaim)
  → idempotently ensure the five `SWEEP_DEFS` rows (`run_at` derived
  off `last_run_at` — never duplicates) → claim due rows in
  `JOBS_CLAIM_BATCH` lots → run each handler inside
  `withTenant(payload.tenant_id)` re-established AT CLAIM — the
  payload is the job's only tenant pointer and every handler data
  access rides that context. A payload `tenant_id` disagreeing with
  the row's is a `failed` job — the fictional-collision guard fails
  closed, never retries. Bookkeeping mirrors outbox discipline:
  `attempts+1`/`last_error`/exponential backoff reschedule, terminal
  `failed` at `JOBS_MAX_ATTEMPTS`; `ctx.heartbeat()` refreshes
  `locked_at` for long handlers. Claim enumeration rides
  `TENANT_DIRECTORY.listActiveTenants` (active tenants only — a
  suspended tenant's jobs wait out the state).
- **The `{type → handler}` registry** (`hrm/jobs/
  job-consumers.service.ts` — sweeps + import are consumers, never
  bespoke runners): `lifecycle.apply-pending` (§3.3 — due pending
  events apply through the EXISTING `planEvent`/apply machinery;
  per-event failure lands `last_error` and retries only the
  still-due set); `document.expiring` (§5.2/`06` §4 — emits once per
  `(documentId, leadDays)` — dedup IS the outbox table); 
  `file.quarantine-purge` (`07` §8 — provider `delete` hard-purges
  the object past 30 days, `quarantinedAt` NULL marks done);
  `consistency.check` (§11 — `PostureAuditService` diffs live
  posture vs `policy-coverage.json` through the RUNTIME connection
  via the extracted `diffPosture`; findings throw → `last_error`,
  never silent); `outbox.drain` (the crash-recovery net the card
  names — 60 s cadence catches rows a mid-drain crash left pending).
- **§7 import** (`hrm/import/`): `POST /imports/employees` stages
  FileObject + job row + `import.validate` job in ONE tx
  (`DocumentService.stageImportFile` — scan drives post-commit,
  bytes never parse before `clean`; `ensureFileScanned` re-drives
  the fail-queued posture at validate — still-`scanning` throws →
  job retry). Validate = the dry run: RFC-4180/UTF-8-BOM parse →
  header normalization onto the FIXED §7.2 registry (identity-group
  columns gate on `identity:write` AT `validating`; §2.3 sensitive
  columns exist nowhere in the registry; unknowns warn
  `column-ignored`) → anchors employeeNumber-normalized-then-
  workEmail + org refs code-then-name among live rows → the full
  `preview` + `rowErrors` on `validating`, ZERO writes. Confirm
  flips `importing` + enqueues `import.execute`: per-row atomic
  commits through `EmployeeService.hire` (inserts —
  `sendInvite` mints `User('invited')` + `UserToken` +
  `user_id` bind inside the row tx; `employee.hired` per insert)
  and `applyImportUpdate` (updates — `employee:import`-scoped,
  empty cell never clears, `from===to` diff lands `rowsSkipped`);
  row errors report, never roll back — `failed` is file/infra
  only. Caps bind at stage (10 MB) and validate (5,000 rows);
  single-active via the partial unique + a friendly pre-check.
- **Supporting seams:** `AuthRepository.principalForUserTx` — the
  job-side principal (permissions + roles + folded `user_roles`
  grants re-derived live at execute — a grant revoked between
  stage and execute binds, and `executeJob` re-asserts
  `employee:import` before a single row writes); `hire` accepts
  `{sendInvite, homeAddress}` (the §7.2 `address.*` group upserts
  the `home` row inside the row tx).
- **Cond-11 proof** (`shared/jobs/job-runner.integration.spec.ts`,
  DB-gated — the acceptance gate): a job under tenant A whose
  handler reads tenant B's employee id sees `undefined` — the same
  row resolves under B's own tick, so only the context binds
  visibility; a tampered payload `tenant_id` lands `failed` with
  the cond-11 refusal, its handler never invoked; retry/backoff/
  cap bookkeeping + sweep-ensure idempotence asserted on real
  rows. Fresh migrated scratch DB (`myofficehrm_p2t9` — the dev
  DB's applied-0043 ledger predates the merged file, so the lane
  ran against a clean bootstrap).
- **Import e2e** (`hrm/import/import.integration.spec.ts`): a real
  9-row CSV through the WHOLE pipeline on the real runner tick —
  dry-run preview lands `update/insert/error` per row with ZERO
  employee writes; confirm + execute produce
  `{rowsTotal:9, rowsInserted:2, rowsUpdated:1, rowsSkipped:6}`
  with `conflicting-keys`, `duplicate-in-file`, `anchor-missing`,
  `unresolvable-ref`, `required-empty` all reported-not-rolled-
  back; `employee.hired` outbox rows per insert; `sendInvite`
  minted `User('invited')` + pending `invite` `UserToken` +
  `employee.user_id` binds; `address.*` upserted the home row;
  a second stage during the active window 409'd and re-staged
  clean after `done`. `csv.spec.ts` — 11 pure-unit cases
  (RFC-4180 quoting/newlines/BOM, file-level rejects, registry
  normalization, strict cell coercions).
- **Runner mechanics env:** `JOBS_RUNNER_ENABLED` (off in specs —
  the suite drives `tickTenant()` deterministically),
  `JOBS_POLL_INTERVAL_MS`, `JOBS_CLAIM_BATCH`,
  `JOBS_STALE_SECONDS`, `JOBS_MAX_ATTEMPTS`,
  `JOBS_DOC_EXPIRING_LEAD_DAYS` — all in `.env.example`.
- **Gates:** `turbo build typecheck lint` 45/45 green; api suite
  401 pass / 19 env-gated skips; `pnpm format:check` clean;
  migration lane PASS (coverage — both new tables RLS+FORCE+
  policy; isolation; drift — the column grant invisible as
  designed).

**Non-goals:** sensitive-column import (spec §7.2 — deliberate);
all-or-nothing mode (decided against — spec §7.3); UI polish beyond
mapping + preview.

---

### P2-T10 — Sensitive records: compensation + bank accounts + tax identifiers (spec §2.3 — post-P2-T4)

**Objective:** `CompensationRecord`, `BankAccount`, `TaxIdentifier`
write/read paths — the DEK layer's first consumers.

**Context:** **HARD GATE — P2-T4 (DEK) MUST land before this card's
write paths** (`adr/0007` cond 10; the phase's named ordering
constraint). `compensation` is scoped+audited (no encryption); bank/
tax columns encrypt via `KMSProvider` (`03` §9). Spec §2.3 rules:
no-overlap windows, single-primary, `(country,type)` uniqueness,
append-only comp history.

**Requirements:**

- Migrations + repositories writing encrypted columns through
  `KMSProvider` only — ciphertext never in DTOs/logs/audit (`07` §4,
  roadmap §5).
- §2.3 invariants enforced; promotion-triggered comp writes consume
  the §3.2 seam from P2-T6.
- Read paths honour §8.3 grants (admin rw; self masked-read for bank);
  writes audited with redacted payloads.

**Acceptance:** bank/tax columns are ciphertext at rest (proven at the
DB, not the DTO); A↛B DEK isolation holds on real rows; masked self-
read shape verified; audit payloads carry redaction markers.

**Evidence (landed — PR #55 @ `70823c5` on `development`):**

- **DB-level ciphertext proof** (`sensitive.integration.spec.ts`,
  DB-gated on `BUSINESS_DATABASE_URL`+`CATALOG_DATABASE_URL` +
  `KMS_MASTER_KEY`): the repository's raw read of
  `bank_accounts`/`tax_identifiers` returns `dek1.` envelopes on
  `accountNumber`/`routingCode`/`value` — asserted `startsWith("dek1.")`
  AND `not.toContain(plaintext)`; `account_number_last4` is the only
  plaintext bank column (the decided masked-projection store). Holder
  reads decrypt; masked reads never do.
- **DEK isolation on real rows:** tenant A's bank envelope fails to
  open under tenant B's `TenantDekService` (`FieldCipherError`) AND
  under A's own DEK with the tax column's AAD — {tenant,field} binding
  proven both ways.
- **§8.3 matrix rows asserted on seeded principals:** admin rw
  (plaintext round-trip); manager (`team:read` on a direct report) →
  403 read / 404 write on all three surfaces (empty cells); self →
  masked bank (`••••`+last4, `masked: true`, no decrypt), plain comp +
  plain tax. Scoped `financial:read` bound to the covering department
  decrypts; an out-of-scope bound 404s at the parent gate.
- **Invariants:** succession closes the open window in-tx (predecessor's
  `effectiveTo` = successor's `effectiveFrom`); residual + backwards
  overlaps → 409 `COMPENSATION_OVERLAP`; `correction` on a dead or
  foreign row → 422; single-primary swap demotes-then-promotes in one
  tx on POST and PATCH alike; tax `(country,type)` second-row → 409
  `TAX_IDENTIFIER_EXISTS`, value rotation via PATCH re-seals the
  envelope.
- **Audit:** `employee.{bankAccount,taxIdentifier,compensation}.created`
  rows carry `[REDACTED]` for every encrypted column + `amountMinor`
  (§11's grouped-values rule); the full serialized payload scan finds
  no plaintext cred, no `dek1.` substring, no amount; non-owner reads
  audit `employee.<surface>.read`, the owner's never do.
- **§3.2 promotion seam:** immediate apply writes the record
  (`reason=promotion`, `effectiveFrom` = event date) in the event's tx
  with `payload.compensationRecordId` pre-minted; a colliding closed
  window fails the WHOLE event (no comp row, no event row — 409);
  `compensation` on the body requires `compensation:write` (403 for
  `employee:write`-only actors); a crafted pending row flows through
  `applyPendingLifecycleEvents` → re-plan → apply, landing the record
  with the payload's id; `listLifecycleEvents` strips
  `compensationRecordId` + `changes.compensation` for readers without
  `compensation:read`.
- **Recorded decisions** (spec bumps `employee-core` 0.9 / `03` 1.8):
  masked read = stored `account_number_last4` column (never derive,
  never decrypt-for-mask); comp append-only = `SELECT,INSERT` +
  `UPDATE(effective_to)` column grant (policy-coverage reason
  recorded); `supersedes_id` on the new row (read-time `supersededBy`
  derivation — no second UPDATE seam); delete = admin DELETE on
  bank/tax (scoped gate + redacted audit) and NONE on comp (the
  employee CASCADE is the only comp removal path).
- **Suite runs:** `tsc --noEmit` clean; `eslint` clean on the new
  surface; DB-gated specs authored but not executed locally (no DB env
  in this workspace — they run in CI's `integration` lane).
  **2026-11-28 full-codebase review (P2-T13, B1 interim discipline):**
  the cloud review ran `sensitive.integration.spec.ts` **10/10 green**
  on `5a80983` — the DB-gated suite is executed, not just authored.

**Non-goals:** payroll consumption (`15`/`03` §13); multi-bank payout
splitting; crypto-shred ops (phase gate).

---

### P2-T11 — ESS surface (employee-core subset, spec §10)

**Objective:** the `13` §1 Phase-2 subset on the real employee data —
own-record self-service.

**Context:** `13` §1/§5 canon; D13 embedded default; spec §10 subset
+ §8.3 self column; `02` §11 web structure — ESS rides the same
`apps/web` shell (P2-T1 chrome) — no second app.

**Requirements:**

- `GET /bff/v1/me` (+linked employee resolution via the §2.1 `userId`
  chain — unlinked employees have no ESS surface) · `GET/PATCH
  /me/profile` (Phase-2 non-grouped fields + own contacts/dependants —
  grouped self-writes await the Phase-3 approval core, spec §10) ·
  `GET /documents` + `…/{id}/content` + `POST /documents`
  (employeeSubmittable only, §5) · `GET /directory` (base fields only)
  · `GET /team` (manager subtree).
- `capabilities` advertises exactly what exists (`13` §3 — clients
  feature-degrade on the rest).
- ESS reads apply the §8.3 self column — sensitive docs + notes absent
  from own-record views by default.

**Acceptance:** a linked user reads own profile/documents/directory/
team within grants; unlinked user gets a clean no-employee response;
capabilities honest; e2e covers the own-record deny cases (another
employee's doc → 404 — the don't-disclose posture; acceptance text
corrected in P2-T13, the shipped code was always right).

**Evidence (landed — PR #56 @ `899df17` on `development`):**

- **D13 discharged — embedded confirmed.** `BffModule` mounts
  `EssController` + `EssMeController` inside the api under `/bff/v1/`
  on the cookie-session surface (`13` §4; no separate deployable, no
  token flow). The D13 pending-owner row flips to decided by this
  card.
- **`capabilities` response** (the §3 mechanism — asserted verbatim
  in the spec): `modules` = `{me,profile,documents,directory,team:
  true, leave,attendance,schedule,approvals,payslips,notifications,
  ask: false}` — the literal ship-list, unshipped surface
  present-but-false for client feature-degrade; `features` = the
  tenant's resolved entitlement snapshot; `limits` =
  `{documentUploadMaxBytes, downloadTokenTtlSeconds,
  listPageSizeMax}`; `contractVersion` = `ESS_CONTRACT_VERSION` (1).
- **`me` + `profile`:** linked principal → identity + linked
  employee + tenant; unlinked → `employee: null` (a clean response).
  The profile composite carries every §8.3 self-readable section —
  masked bank (`••••`+last4, `masked: true`) proven on a seeded
  account; notes have no self cell so no surface exists to omit.
- **`PATCH /me/profile`:** `preferredName`/`phone` write through the
  shared `writeEmployeeFields` tail (diff → row + outbox + audit —
  identical machinery to the admin PATCH). A body carrying
  `dateOfBirth` answers 422 `VALIDATION_FAILED` with the per-field
  detail naming it — and wrote NOTHING (verified: the valid sibling
  field didn't apply either — the deny is all-or-nothing).
- **Own rowsets:** contact/dependant create/list/update/delete
  through `assertSelfWritable`; another employee's row id → 404;
  unlinked principal → 404 `EMPLOYEE_NOT_LINKED` on every self write.
- **Documents:** `idCopy` upload through the real multer engine +
  INSTREAM fake → `clean`; `contract` → 422
  `DOCUMENT_TYPE_NOT_SUBMITTABLE` with the stored object dropped
  (object count unchanged). `Idempotency-Key: idem-key-1` twice →
  the FIRST mint's id, `listOwn` shows exactly one row. An
  admin-seeded `sensitive: true` doc on the same employee is absent
  from `listOwn` (in-query filter). `…/{id}/content`: own clean doc
  → `{url: "/files/<id>/content?token=…", expiresIn}`; own sensitive
  → 403; another employee's → 404. Review-pass hardening: the replay
  is context-bound — a key consumed under a DIFFERENT employee (or
  a tombstoned mint) answers 409 `DOCUMENT_IDEMPOTENCY_CONFLICT`,
  never the foreign document (spec covers the cross-employee reuse);
  and `upload`/`list` derive the `"self"` target inside the gate tx —
  one authoritative scope snapshot, no advisory pre-resolve.
- **Directory/team:** entries ship exactly the §8.3 allowlist
  (`employeeNumber`, names, `workEmail`, `status`, `jobTitle`,
  `{id,name|title}` org refs, `managerId`) — the forbidden-keys
  sweep asserts `personalEmail`/`dateOfBirth`/`phone`/`userId`/audit
  columns never reach the projection; a `termination` event drops
  the coworker from the live set. `team` answers the `team:read`
  subtree (root included); a principal holding no `team:read` grant
  → 403.
- **Recorded decisions:** (1) `capabilities` is AUTHENTICATED — the
  payload is tenant-scoped (entitlement snapshot) and the §3
  session-start call happens post-login; (2) grouped-field PATCH
  deny = 422 `VALIDATION_FAILED` per-field, all-or-nothing (never a
  silent drop, never a partial write); (3) directory scope = the
  tenant's LIVE employee set (separated excluded) — "org-scoped"
  reads as the tenant's org for Phase 2; (4) non-manager `/team` =
  403 `PERMISSION_DENIED` (manager-self-service is a granted
  capability, not an every-employee surface; a holder with an empty
  subtree pages empty); (5) `Idempotency-Key` replay answers the
  first mint (not 409) — the request already succeeded;
  (6) `/bff/v1/` is the FIRST-PARTY `13` contract namespace ONLY —
  third-party/public-API consumers get their own surface +
  machine-principal auth when that card lands (mirrored under
  D-P2-2); `AuthPrincipal`/`loadPrincipal` stay transport-agnostic —
  OIDC-token (`13` §4, mobile) and client-credential principals ride
  the same shape later, nothing couples the principal to
  cookie-session internals.
- **Suite runs:** `tsc --noEmit` + `eslint` clean; boundary
  self-test 42/42 (no matrix change — `bff → bff|shared|DOMAIN` was
  already the allow-list); DB-gated spec authored but not executed
  locally (no DB env — runs in CI's integration lane).
  **2026-11-28 full-codebase review (P2-T13, B1 interim discipline):**
  the cloud review ran `bff.integration.spec.ts` **7/7 green** on
  `5a80983` — the DB-gated suite is executed, not just authored.

**Non-goals:** approval-gated self-writes (Phase-3 core); leave/
attendance/payslip endpoints; the mobile client (`16`).

---

### P2-T12 — `docs/spec/modules/leave.md` authored (the Phase-3 gate)

**Objective:** the Phase-3 module spec authored in the Phase-2 tail —
the same authoring rule that produced this backlog's spec (roadmap §3).

**Context:** `spec/modules/README` schedule (`leave.md`: author during
Phase 2, gates Phase 3); roadmap §3 row names what it resolves —
Phase-3 approval-core scope, accrual/proration math, hourly-leave unit,
ESS leave surface detail; `03` §6 canon shapes; `09` §5 phase scope;
mirrors P1-T13's mandate.

**Requirements:** normative spec covering `09` §5 (LeaveType/
LeavePolicy/LeaveEntitlement/LeaveBalance/LeaveRequest/LeaveAdjustment,
holidays consumption, ESS leave surface, the minimal
`WorkflowInstance/Task` approval core per roadmap §2's Phase-3/5
split note + `06` §1); `spec/modules/README` row flips
`scheduled → authored`.

**Acceptance:** `leave.md` normative with canon header + `depends-on`;
the Phase-3 backlog seeded; Phase 3 opens on spec + backlog, not chat
memory. **This card closes Phase 2's build scope** — the gate's
formal exit now also requires the two closure cards below (P2-T13,
P2-T14), seeded by the 2026-11-28 full-codebase review.

**Evidence (landed — PR #57 @ `5a80983` on `development`):**

- **`docs/spec/modules/leave.md` authored — normative** (canon header:
  `status: normative`, `version: 0.1`, `depends-on` citing 00/01/02/
  03/05/06/07/08/09/13/14 + employee-core + roadmap + adr/0007 with
  section cites). 17 sections mirroring the employee-core structure;
  MUST/SHOULD/MAY normative voice; `[DECIDED]` markers on every
  resolved ambiguity.
- **Resolutions recorded:** LeaveType posture (system-seeded
  `ANNUAL`/`SICK`/`UNPAID` + tenant-authored, `code` reserved forever —
  spec §2.1); per-type `unit` denomination (§2.2); LeavePolicy
  effective-dated versioning = comp-record precedent (§3.1);
  `accrualFrequency` four-way semantics (§3.2); `eligibility` JSONB
  grammar — legalEntityIds/minTenureDays/employmentTypes (§3.3);
  accrual math (§4): quantum-count integer arithmetic (0.5d/0.25h),
  delta-posting idempotent accrual, three `prorationRule` modes,
  carryover cap/FIFO/expiry semantics, `period` = tenant-wide
  `leave.yearStart` boundary; `allowNegativeBalance` gate at submit +
  in-tx at decide (§4.6); day-counting (§5.2 `weeklyPattern` +
  holidays, `LEAVE_SCHEDULE_MISSING`), per-date charge-cap overlap
  rule (§5.3), period-boundary rejection (§5.4); balance
  materialization + write discipline + `consistency.check` assertion
  list (§6.2–6.4); `draft|submitted|approved|rejected|cancelled`
  state machine with per-transition write spines (§8.1); separation
  cascade via outbox consumer (§8.3); `active ↔ onLeave` mechanism =
  causal-tx edge writes + `leave.presence` reconciler, `suspended`/
  `separated` guarded, hour-unit never flips (§8.4).
- **The approval core is unambiguous** — spec §7: minimal
  `WorkflowInstance`/`WorkflowTask` shapes defined column-by-column
  in `platform/workflows/` (domain-agnostic `type`/`subjectType`/
  `subjectId` binding — `06` §1's same-abstraction constraint held);
  one linear manager task per instance; resolution consumes existing
  machinery (`managerId` mirror → `resolveCoverage` delegates →
  `leave:approve` parked pool); the Phase-5 boundary is an explicit
  NOT-built table (§7.2 — no definitions graph, conditions, SLA,
  escalation, chains); `workflowDefinitionId NULL` is the recorded
  backfill seam.
- **ESS surface:** `13` §1's rows verbatim with server-side semantics
  per endpoint (spec §10.2); `leave`/`approvals`/`notifications`
  capability flips named; error vocabulary enumerated; §8.3-style
  permission matrix (self reads/submits/cancels own, manager approves
  via task assignment + `team:read` scope, `leave:*` admin keys).
- **Canon findings, not forks** — four additive `03` amendments
  recorded in spec §17 (F-LEAVE-1 `leave_types.unit`, F-LEAVE-2
  `leave_requests.amount`, F-LEAVE-3 idempotency columns, F-LEAVE-4
  workflow-shapes detail), each with a recorded fallback; no canon
  shape was re-decided.
- **Index + backlog:** `spec/modules/README` row flipped
  `scheduled → authored`; `docs/roadmap/phase-3-backlog.md` seeded —
  ten cards P3-T1…T10 derived from the spec's sections (schema →
  config surfaces → ledger → approval core → requests → sweeps →
  ESS → notifications → web UI → `config-engine.md` gate), the
  inherited-gate carries (cond 12 status, D8/D14, F-LEAVE
  dispositions, merge-gating exception), four deferred cards
  (D-P3-1…4), and the Phase-3 exit gate.

**Non-goals:** Phase-3 implementation; `03`/`06`/`09` canon edits
(findings, not edits).

---

### P2-T13 — Gate closure: evidence, posture & docs (2026-11-28 review)

**Objective:** repair every finding the full-codebase review routed to
a code or docs fix — the two dead proofs (B2/B3), the posture blind
spot (S2), the credential-leak path (S4), the operator invite path
(S5), and the entire docs-drift + nits batch — so the Phase-2 gate
exits on live evidence, not asserted evidence.

**Context:** `docs/reviews/2026-11-28-full-codebase-review.md` — the
disposition table above maps each finding to this card or to P2-T14.
The review file itself lands on this branch. The review verified the
shipped code is sound where executed (sensitive suite 10/10, bff
suite 7/7, compose flows real) — this card repairs the *evidence and
posture trail*, it does not re-litigate the build.

**Requirements:**

- **B2 — restore the dead DEK proof.** `shared/crypto/
  crypto.integration.spec.ts` provides `TenantDekService` in the test
  root module, which Nest module scoping keeps invisible to
  `SharedModule`'s `SensitiveRepository` (injected at index [2]).
  Import `CryptoModule` (it is `@Global()` — `catalog/crypto/
  crypto.module.ts`) or reuse the `SpecCryptoModule` shim pattern
  P2-T10 pass 2 established; the three real-row tests (A↛B isolation,
  TOTP lazy re-seal, crypto-shred) must EXECUTE again.
- **B3 — fix the e2e spec.** `documents.spec.ts` lines 88/98 compare
  Playwright's `APIResponse.status` (the method) to a number — call
  `status()`. Confirm the lane runs 19/19.
- **S2 — column-grant posture.** Extend `posture.ts`'s inspector to
  enumerate column-level ACLs (`pg_attribute.attacl` /
  `has_column_privilege` per table/column/role); enumerate the two
  legitimate column grants in `policy-coverage.json`'s
  `grantExceptions` (`lifecycle_events.applied_at`,
  `compensation_records.effective_to`). An injected
  `GRANT UPDATE (new_values, hash, prev_hash) ON business.audit_logs`
  MUST fail `migrate drift`.
- **S4 — stop returning the refresh credential in the body on the
  cookie flow.** When the `mohr_refresh` cookie is set, the response
  body omits `refreshToken`; `/auth/refresh` stops preferring a body
  token over the cookie on the web path. The BFF/mobile body form
  survives only as an explicit opt-in (a request flag or client-type
  signal — decide and record; `13` §4's token flow is the recorded
  consumer).
- **S5 — operator invite path.** `invite.js` beside `provision.js`:
  mints an invite (or reset) `user_tokens` row and prints the
  accept-link — the minimal unblock for multi-user installs (Phase-3
  approvals need ≥2 users). The real mailer stays deferred (P3-T8
  excludes email; record the trigger).
- **S1 — honest outbox posture.** `00` §6: D14 flips
  `provisional → decided` (in-process dispatch IS the shipped build;
  its trigger — P2-T6's real consumer — has passed). Gate bullet
  reworded: "`employee.*` types emitted; first consumer is P3-T8
  notifications" — no token subscriber is built to satisfy wording.
  Outbox retention recorded as a deferral (owner: P3-T8 or the
  Phase-3 gate).
- **S3 — `14` §6 rewrite + `consistency.check` honesty.** `14` §6
  records the live in-app drift audit that now exists (the posture
  half of `consistency.check`); the per-tenant-daily posture run is
  recorded deployment-scoped or rescheduled; employee-core §11's data
  assertions (Employee↔active-Employment mirror, dangling org refs,
  primary flags) are explicitly assigned to P3-T6 — update that
  card's acceptance to name them.
- **S6 — evidence corrections.** P2-T10/P2-T11 evidence blocks name
  who ran `sensitive.integration.spec.ts` (10/10) and
  `bff.integration.spec.ts` (7/7) and on what commit. P2-T11's
  "403" acceptance text → 404 (the shipped don't-disclose posture is
  the CORRECT behavior — fix the text, never the code).
- **S7 — spec `13` to shipped truth** (before P3-T7 appends leave
  endpoints): the `/me/emergency-contacts` + `/me/dependants` rows;
  `capabilities` shape + authenticated posture in §3; §5's
  "Idempotency-Key on all mutations" + `429`/`X-RateLimit-*` claims
  corrected to the shipped subset (or the gap recorded as
  pending-endpoint scope); §6's OpenAPI claim and `00` D9 reconciled
  (the shipped contract lane is `money.test.ts` — record the real
  mechanism).
- **S8 — `.env.example` ↔ compose alignment:** `JOBS_*` keys either
  passed through or trimmed; `WEB_MAX_BODY_SIZE`/`POSTGRES_PORT`
  documented; the `FILE_MAX_BYTES`↔proxy-cap relationship recorded.
- **S9 — compat backfill:** pre-expand query shapes for the Phase-2
  expands on existing tables (0054, 0055, 0059, 0060) + the Phase-2
  table set, per `compat/README.md`'s own convention.
- **Nits batch:** N1 README's Phase-0 text; N2 the "awaiting review/
  uncommitted" evidence headings flipped at merge; N6 `AGENTS.md`'s
  sdk-seam claim corrected to what exists (three provider interfaces,
  no module registry); N8 D-P2-1/D-P2-2 rulings mirrored into `00`
  §9's decision log (the constitution's own rule — rulings live in
  the log, not only in backlog cards); N10 `ensureSweepJob`
  cancelled-resurrection documented; N3 the `KMS_MASTER_KEY` fixture
  constant reconciled with the recorded setup note; N4 own-read audit
  exemption for compensation/bank/tax recorded in `03` §9 (or
  implemented — decide); N5 bounded-grant create semantics decided
  and recorded in employee-core §8.4; N7 api port binding /
  `X-Powered-By` / duplicate `nosniff`; N9 Node 22↔24 alignment.
- **Interim evidence discipline (B1 carry):** the review-execution
  convention is recorded in this card's evidence — who ran which
  DB-gated/e2e lane, on what commit — until hosted Actions resume
  (owner action; the branch-protection exception stands).

**Acceptance:** `pnpm -F @myofficehrm/api test` exits 0 on a fresh DB
with the crypto spec's three tests EXECUTING (not skipped);
`pnpm exec playwright test` 19/19; an injected column grant fails
`migrate drift`; a cookie login returns no `refreshToken` in the body;
`node dist/invite.js` prints a usable accept-link; `13`/`14`/`00` §6
match shipped truth; every review finding carries a recorded
disposition. **This card + P2-T14 close Phase 2.**

**Evidence (2026-11-28 — prepared on `feature/p2-evidence-posture` @
`d41fbb7` + this card's diff, uncommitted for review; the landed SHA
fills at merge):**

- **B2 — dead DEK proof restored.** `shared/crypto/crypto.integration
  .spec.ts` now composes a `SpecCryptoModule` shim (the P2-T10 pass-2
  pattern: `TenantDekService` is exported from a `@Global()`-registered
  module so `SharedModule`'s `SensitiveRepository` sees it). The three
  real-row tests **execute** — A↛B envelope isolation, crypto-shred,
  audit redaction on real `dek1.` ciphertext — inside the DB-gated run
  below. (The review file's "TOTP lazy re-seal" is a different spec —
  `auth-flows` covers that path; the card text below records it as the
  review named it.)
- **B3 — e2e spec fixed.** `documents.spec.ts` calls
  `APIResponse.status()` (was comparing the method to a number —
  dead asserts). The lane runs **19/19** on the rebuilt e2e images
  (below).
- **S2 — column-grant posture.** `posture.ts` now enumerates
  column-level ACLs via `pg_attribute.attacl` per protected
  table/column/role; `policy-coverage.json`'s `grantExceptions` gained
  a `columns` map recording the two legitimate grants
  (`lifecycle_events.applied_at`, `compensation_records
  .effective_to`); `drift.ts` diffs observed-vs-baseline as
  `grant-unexpected`/`grant-missing` items; `coverage.ts` validates the
  new map shape; `checks.test.ts` gained the live injection test.
  **Injection proof (this session, `p2t13` on dek-review-pg):**
  `GRANT UPDATE (new_values,hash,prev_hash) ON business.audit_logs TO
  app_runtime` → `migrate drift` FAIL with 3 `grant-unexpected` items;
  `REVOKE` → PASS.
- **S4 — refresh credential stays out of the cookie path.** Contracts:
  `refreshToken` optional on session responses. DTOs: `tokenTransport:
  "body"` opt-in on `login` + `mfa/verify`. Controller: cookie-present
  requests never carry the body credential and `/auth/refresh` never
  prefers a body token on the cookie path; the opt-in mints
  body-transport without setting `mohr_refresh`. **Live-verified on the
  rebuilt e2e api:** cookie login → `Set-Cookie: mohr_refresh` +
  `refreshToken` absent from the body; `tokenTransport:"body"` → body
  credential, no cookie; cookie + opt-in + bogus body token → cookie
  wins, rotated session, no body credential.
- **S5 — operator invite path.** `apps/api/src/invite.ts` +
  `pnpm -F @myofficehrm/api invite <invite|reset>` and
  `node dist/invite.js` in the image (the `provision.js` sibling).
  Run-verified this session on `p2t13` AND inside `e2e-api-1`: invite
  mints an email-addressed pending token + accept shape
  (`POST /api/auth/invite/accept`); reset mints a user-bound token +
  the real `/reset-password?token=` link; unknown user/tenant → usage
  error; raw token is response-only.
- **Latent DI gap fixed (found while proving S5).**
  `JobRunnerService`/`JobConsumersService` injected `ConfigService` via
  a bare constructor param — fine under `tsc`/`vitest` metadata, but
  `tsx` emits no `design:paramtypes`, so the dev-workspace boot
  (`pnpm -F api provision|invite`) injected `undefined` and crashed in
  `onApplicationBootstrap`. Explicit `@Inject(ConfigService)` on both —
  every other injection site already uses it. Fixes the pre-existing
  `provision.ts` dev path too.
- **S1/S3 — docs reconciled.** `00` §6: D14 `provisional → decided`
  (in-process dispatch IS the build), D9 row reconciled to the real
  mechanism (contracts package + `money.test.ts` lane), D-P2-1/D-P2-2
  rulings mirrored into §9's log; backlog gate bullet reworded to
  "`employee.*` emitted; first consumer is P3-T8"; D14's pending-owner
  row discharged. `14` §6: drift-audit bullet rewritten to shipped
  truth (nightly CI fixture audit + api-side `consistency.check`
  consumer + recorded live-drift pre-production gate); P3-T6's
  acceptance already names §11's data assertions — verified.
- **S7 — spec `13` at shipped truth.** `/me/emergency-contacts` +
  `/me/dependants` + the `me` rowset rows; §3 capabilities rewritten to
  the literal shipped module map (authenticated endpoint, unshipped =
  present-but-false); §4 documents `tokenTransport:"body"` +
  cookie-wins precedence; §5 idempotency/422/rate-limit wording
  corrected to the shipped subset; §6 OpenAPI claim reconciled.
- **S8 — env pass-through.** `JOBS_*` keys reach the compose api;
  `POSTGRES_PORT`/`WEB_MAX_BODY_SIZE` documented in `.env.example`;
  the `FILE_MAX_BYTES` ↔ `WEB_MAX_BODY_SIZE` relationship noted.
- **S9 — compat backfill.** `compat/` files 006–014 cover the Phase-2
  query shapes + expand migrations 0054/0055/0059/0060;
  `dropTenantFixtures` extended for the Phase-2 table set (FK-respecting
  order — probe rows leaked before). Replay on a fresh migrated DB:
  **14/14 PASS**.
- **S6 — evidence corrections.** P2-T10/P2-T11 blocks record the cloud
  review ran `sensitive` 10/10 + `bff` 7/7 on `5a80983`; P2-T11's
  acceptance text corrected 403→404 (text-only — the shipped
  don't-disclose code was right); every "awaiting review" heading in
  the backlog/CHANGELOG/docs-README flipped to landed pointers.
- **Nits N1–N10** — README Phase-0 text refreshed; AGENTS sdk-seam
  corrected (three provider interfaces, no module registry);
  `KMS_MASTER_KEY` fixture constant now reads the effective key; `03`
  §9 records the own-read audit exemption; employee-core §8.4 records
  the bounded-create ruling; compose api binds `127.0.0.1:3000`,
  `X-Powered-By` off, `/files/` nosniff deduped via
  `proxy_hide_header`; Dockerfile + ci.yml on Node 24; `job-queries.ts`
  documents the `ensureSweepJob` cancelled-resurrection.
- **Suite runs (this session, cloud agent):** `turbo build` 15/15,
  `typecheck` + `lint` clean, `pnpm format:check` clean. Fresh scratch
  DB `p2t13` (dek-review-pg:55439, `TENANT_FIXED_ID` unset,
  `KMS_MASTER_KEY` set): all 60 migrations applied → `coverage` PASS,
  `isolation` PASS, `compat` 14/14, `drift` PASS; `db-business` vitest
  **26/26**; api vitest **440/440** (crypto spec 3/3 EXECUTE — the B2
  proof); `pnpm exec playwright test` **19/19** on the rebuilt
  e2e-api/e2e-web images (`e2e` project lane, fresh `down -v`
  deployment). Drift-injection proof above. **Interim discipline
  (B1):** all DB-gated + e2e lanes named here ran this session on the
  `feature/p2-evidence-posture` working tree; CI's lanes re-verify at
  merge.

  *Ops note:* `docker exec` on this Docker Desktop detaches ~1.3 s into
  a session — long-running `node dist/*.js` completes in the container
  but the CLI stream drops late stdout; redirect inside the container
  (`> /tmp/out.json`) and `cat` in a second exec to read operator
  output. The shipped path (`docker compose exec api node dist/…`)
  behaves identically on this machine; Linux/Docker Engine streams
  are unaffected (CI's lane runs there).

**Non-goals:** the real mailer (deferred — trigger recorded); hosted
Actions billing (owner action — B1); employee-core §11 data
assertions (P3-T6); OpenAPI generation (recorded deferral — D9
reconciled to the real mechanism); the cond-12 erasure build (P2-T14);
outbox retention implementation (recorded); branch protection
(recorded plan limitation).

---

### P2-T14 — cond 12: scoped erasure (export + cascade delete + DEK shred)

**Objective:** discharge `adr/0007` condition 12 — the scoped
export/delete + crypto-shred path exists, is operator-reachable, and
is exercised on a seeded tenant — BEFORE Phase-3's eleven
`employeeId`-keyed tables land on top of it.

**Context:** adr/0007 cond 12 + `03` §11 + `14` §5 govern the shapes;
the Phase-2 gate names it "the gate's own work if no earlier card
covered it — recorded, never silent". What exists today: ONE
primitive — `TenantDekService.shred` — with no production caller, no
scoped export, no cascade-delete path, and DEK lifecycle ops writing
no `PlatformAuditLog` (review B4). Leave spec §15's CASCADE posture is
the forward reference — this card builds the contract P3 tables
inherit.

**Requirements:**

- **Scoped export** — per-subject (employee) and per-tenant export
  producing the subject's rows across the `employeeId`/`userId`-keyed
  table set (employees, employments, addresses, contacts, dependants,
  compensation, bank, tax, documents+file metadata, lifecycle events,
  user/session rows as `03` §11 enumerates) — artifact format decided
  and recorded (JSON bundle is the natural default).
- **Cascade delete** — the subject-erasure path deleting the
  subject's rows in FK-safe order under `withTenant()`, plus the
  tenant-teardown path `14` §5 requires for tenant deletion; append-
  only exceptions (`lifecycle_events`, `compensation_records`,
  `audit_logs`) follow `03` §11's recorded posture (shred/purge, not
  history rewrite).
- **DEK shred wired** — erasure invokes `TenantDekService.shred` so
  the tenant's DEK envelope is destroyed and `dek1.` ciphertext is
  unrecoverable — the crypto-shred half of the condition.
- **Operator reachability** — a `provision.js`-sibling operator
  command (or recorded admin-surface posture if `14` §5 specifies
  one); DSR-by-operator is the Phase-2 shape — no request workflow.
- **DEK lifecycle audit** — `ensureDek`/`shred`/`rewrapStaleDeks`
  write `PlatformAuditLog` rows (`14` §6 covers operator actions;
  review B4's second half).
- **Coverage registration** — the erasure table list is enumerated
  somewhere a future card can't silently miss (a manifest or the
  spec's table index) — Phase-3's leave tables register as they
  migrate.

**Acceptance:** on a seeded tenant: export returns the subject's
rows; delete removes them (FK-complete — no orphans, no dangling
composite refs); shred destroys the DEK and post-shred ciphertext is
unreadable; `PlatformAuditLog` rows exist for the lifecycle ops;
`migrate coverage`/`drift` still PASS afterward. The inherited-gate
cond-12 row records **discharged**; the Phase-3 backlog's carry row
is updated. **This card + P2-T13 close Phase 2.**

**Evidence (2026-11-28 — prepared on `feature/p2-cond12-erasure` @
`f4aaad0` + this card's diff, uncommitted pending owner review; the
landed SHA fills at merge):**

- **The erasure contract** — `packages/db/business/src/
  erasure-manifest.ts` (`ERASURE_MANIFEST`): all 45 business tables +
  11 catalog tables either listed in FK-safe delete order with scope
  (`tenant`/`subject:employee`/`subject:user`), mode
  (`delete`/`leave-append-only`), and optional `selfNull`/
  `subject`/`subjectRelease` rules — or exempted with a recorded
  reason (`platform_audit_logs`, the `tenants` tombstone row).
  `erasure-manifest.test.ts` diffs the manifest against the live
  drizzle schema exports — **a missing entry fails the suite** (the
  `policy-coverage.json` posture; P3 cards register leave's
  `employeeId`-keyed tables as they migrate). `dropTenantFixtures`
  now iterates the manifest (deduplicated — one ordering, no second
  list); `purgeEmployeeData`'s header records the two-tier seam.
- **Two tiers, recorded** — `app_runtime` lawfully deletes only the
  runtime set; scoped erasure is **owner/migration-tier only** (the
  append-only grants exist precisely to bound it — `14` §5 records
  the credential rule). `audit_logs`: `leave-append-only` at subject
  scope (the hash chain can't be selectively pruned — redacted
  payloads + uuid refs are the residual), `delete` at tenant scope.
- **Engine** — `packages/db/business/src/erasure.ts` (`exportSubjectRows`/
  `eraseSubject`/`exportTenant`/`eraseTenant`): raw `pg` client via
  `migrate/db.ts` (the api element is lint-banned from `pg` — decrypt
  + file-byte callbacks are injected, `erase.ts` supplies them from
  `TenantDekService`/`STORAGE_PROVIDER`); tenant context pinned via
  `set_config('app.current_tenant_id', …, true)` inside tx AND
  explicit `tenant_id` filters (FORCE RLS applies to the owner too —
  belt-and-suspenders, never context-as-substitute). Subject erasure
  NULLs the `subjectRelease` pointer set (manager/scope refs) before
  row deletes — no dangling composite refs.
- **Artifact** — single JSON bundle (`formatVersion`, decrypted
  `dek1.` columns, base64 file bytes + sha256, per-table counts,
  migration-ledger position); path printed, contents never (the
  artifact is credential-bearing).
- **Tenant terminal state** — `status='deleting'` + `deleted_at`
  tombstone (the lifecycle CHECK admits no `'deleted'`; the partial
  unique releases the slug). Export-before-delete is the default —
  `--skip-export` is an explicit acknowledgement; `--confirm <slug>`
  required for the destructive verbs.
- **DEK lifecycle audit (B4's second half)** — `DEK_AUDIT` port
  (`shared/crypto/dek-audit.ts`, the `TENANT_KEY_STORE` DI shape) →
  `CatalogDekAudit` (`catalog/crypto/dek-audit.ts`) appending
  `tenant.dek.ensure|shred|rewrap` rows via the chain-append core
  extracted to `platform-audit-entry.ts` (`PlatformAuditWriter`
  delegates — avoids CatalogModule circularity); `TenantDekService`
  takes it `@Optional()` (spec shims unaffected). `erase.ts` records
  `tenant.erase.export|subject|tenant` through `PlatformAuditWriter`.
- **Operator command** — `apps/api/src/erase.ts` (the `invite.ts`
  sibling): `erase export|subject|tenant --tenant <slug> [--employee
  <id>] [--confirm <slug>] [--skip-export] [--dsn …]`; DSN chain
  `--dsn` → `ERASURE_DATABASE_URL` → `MIGRATION_DATABASE_URL` → repo
  `.env` (never in the api's standing env — cond 3); stdout-only JSON
  report; `pnpm -F @myofficehrm/api erase` script wired.
- **Lanes run (interim discipline — who/what/on what):**
  - `pnpm -F @myofficehrm/db-business test` — manifest coverage test
    green (45 business + 11 catalog tables covered, FK order proven).
  - `pnpm turbo build typecheck lint` — clean (api + db-business
    typechecks; boundary lint clean — no `pg` symbols cross into
    `api`).
  - `pnpm -F @myofficehrm/api test` — full suite green (453 + this
    card's 5 DB-gated tests executing on the scratch DB).
  - Migrate lanes on scratch DB `erasure_scratch` (fresh, bootstrapped
    + applied through 0060, `TENANT_FIXED_ID` unset, generated scratch
    `KMS_MASTER_KEY`): `coverage` / `isolation` / `compat` / `drift`
    all **PASS** — `dropTenantFixtures` tearing down through the
    manifest leaves the posture audit clean (no baseline damage).
  - `apps/api/src/erase.integration.spec.ts` — **5/5 on the real
    scratch DB**: subject export returns the rowset with `dek1.`
    columns decrypted + file bytes; subject erasure is FK-complete
    (zero `employeeId`-keyed rows, release NULLs applied, sibling
    employee's rows + DEK untouched, `audit_logs` chain retained);
    tenant erasure exports first, removes every tenant-keyed row,
    tombstones (`deleting` + `deleted_at`), shreds the DEK
    (post-shred ciphertext read → `DekNotFoundError`), deletes file
    bytes via the provider, and lands the `tenant.erase.*` +
    `tenant.dek.*` platform-audit rows; posture intact afterward.
  - `node dist/erase.js` — `export` and `tenant` verbs minted the
    JSON report end-to-end (incl. idempotent re-drive on a
    tombstoned tenant — resolves include-deleting, re-walks cleanly).
  - `pnpm format:check` — clean.
- **Review pass (same branch, uncommitted) — 4 findings, all
  applied-or-confirmed:** (1) the `tenant.erase.*` audit row now
  carries `fileRefs` (`id`/`bucket`/`storageKey` — never
  `originalName`, filename is subject PII) and the audit write was
  moved BEFORE `deleteFileBytes`, so the byte-recovery handle is
  durable through the sweep — the residual crash window is
  erase-commit→audit-record, recorded in the code comment (the api-
  side writer can't join the engine's pg tx); (2) `exportSubjectRows`
  dedupes per-table by `id` (serialized-row fallback for composite-PK
  tables) — a `user_tokens` row matching both `employee_id` and
  `user_id` rules exports once; (3) `scheduled_jobs` carries a
  subject-coverage note via a new entry-level `note` field
  (rationale, not a gate — `reason` stays the exempt contract);
  (4) user-scope deletes preceding the `users` retention check
  confirmed intentional — per-scope, not per-account, recorded in the
  engine notes. Post-fix re-verification: typecheck clean, eslint
  clean, erase spec 5/5 re-run on the scratch DB.
- **Recorded seams/non-goals honoured** — external-storage byte
  deletion beyond the local provider's `delete()` recorded as the
  non-goal seam; no DSR workflow (operator-run only); leave-table
  coverage is P3 registration, not this card.

**Non-goals:** a DSR request workflow/UI (operator-run only);
retention-policy engine; anonymized analytics exports; bulk
multi-subject erasure; leave-table coverage itself (P3 cards register
into this contract as they migrate).

---

## Deferred decision cards (surfaced in review — not Phase-2 gate scope)

### D-P2-1 — Employee numbering policy + email identity rules (spec §§2–3, §7.3 amendment)

**Objective:** settle the canonical identity + matching model that P2-T9's
review surfaced — the shipped `stale-period`/`conflicting-keys`/
`ambiguous-ref` behaviour is correct under `reuse_employee_number_on_rehire
= false` (the only policy the current schema can express); this card
records the decisions that make the model explicit and decides whether
`true` ever ships.

**Context:** employeeNumber lives on the EMPLOYMENT PERIOD
(`employments.employee_number`, unique per tenant) — `employees.
employee_number` is a mirror of the active period. `users.normalized_email`
(unique per tenant) is already the sign-in identity, linked 1:1 to the
employee via `employees.user_id`'s partial-unique index — **no new
sign-in field is needed**. `work_email`/`personal_email` stay nullable
non-unique HR contact attributes today; invites currently seed the account
email from `workEmail`.

**Business decisions required (product-level — they drive the
implementation, promote into §7.3 canon, not implementation notes):**

1. **`sign_in_email` as an import anchor** — expose the bound user's
   `normalized_email` as a derived, anchor-only registry column (never
   writable — an account is never RENAMED via CSV; the only account
   CSV touches is the `sendInvite` seam below, which mints
   `User('invited')` pending acceptance — already-shipped §7.2
   behaviour). Confirm it participates in matching at all.
2. **`work_email` uniqueness** — unique-when-populated (partial
   `UNIQUE(tenant_id, normalized) WHERE live AND not null`, NULLs coexist)
   vs. non-unique + `ambiguous-ref` forever. Restrictive migration — needs
   a dedup story for existing tenants either way.
3. **`reuse_employee_number_on_rehire = true`** — number becomes
   employee-scoped; the `employments` unique cannot express it (needs an
   `employee_numbers` entity the periods FK, keeping tenant-uniqueness at
   the DB level); `stale-period` evaporates under it. Decide whether the
   tenant setting ships at all.
4. **`sendInvite` source email** — the invite mints a `User('invited')`,
   so its email is a sign-in identifier, not an HR contact field. For a
   MATCHED account-holder the derived `sign_in_email` already exists —
   the file's value must agree with it (`conflicting-keys`). For an
   insert row or an unaccounted employee the derived value is empty —
   the file-supplied email (decision 1's column, `workEmail` fallback)
   is what the invited account is minted with. One column therefore
   means "the person's sign-in email" in both directions: where it
   exists it must match, where none exists supplying it creates an
   invited account — vs. today's unconditional `workEmail` seed.
5. **Anchor semantics to canonize in §7.3** (agreed in review — write
   them down): anchors agree-or-error (`conflicting-keys`), never
   precedence-pick; >1 resolution → `ambiguous-ref`; unresolved
   `employeeNumber`/`sign_in_email` on an otherwise-matched row →
   `conflicting-keys`, unresolved `workEmail` → a value to write; import
   never creates periods for existing employees; strict employment-field
   rule (a stale number + employment cells errors even when another
   anchor agrees — a contradictory period pointer never retargets).

**Supporting mechanics (implementation, follow the decisions):**
`endDate ≥ startDate` CHECK; period non-overlap constraint (only the
active-period unique is DB-level today); `consistency.check` sweep
assertions for whichever numbering policy ships; §2.1/§7.3 spec
amendments + version bumps.

**Acceptance:** the five decisions recorded in the decision log + §7.3
amended; schema/migration work lands only for decisions that require it;
matching behaviour spec'd for both numbering modes.

**Evidence (on completion):** decision-log entries + spec diffs +
migration pointers.

**Non-goals:** renaming `users.normalized_email` (already correctly
named); a stored `sign_in_email` column (would duplicate the auth
identifier); `personal_email` as an anchor (restricted-group data never
drives matching).

---

---

### D-P2-2 — "Ask MiDee AI" placement + execution model (V2 surface — rulings recorded)

**Objective:** record the architecture rulings for the V2
natural-language business-data feature so the card that ships it
doesn't re-litigate placement or authorization.

**Context — the business ruling (owner, this session):** Ask MiDee AI
is a **core product feature AND proprietary** — closed-source, never
in the AGPL repo. Edition tag and code placement are orthogonal axes:
`12` §3's `free`/`premium` tags govern *who is entitled*; D17 governs
*where code lives*. A core-tier feature can still be a closed package —
"premium adds packages, it never forks" (`12` D17) — so `midee-ai`
lands as a **private package registered in-process via the
`packages/sdk` seam**. The OSS artifact ships zero `midee-ai` code;
`capabilities` (`13` §3) advertises `ask` only when a package registers
— AGPL builds feature-degrade, which is the mechanism working as
designed.

**Decisions recorded:**

- **Execution never bypasses** `AuthPrincipal → ScopeResolver →
  Domain Service → withTenant/RLS`. The package runs inside the api's
  DI graph and executes every intent with the *asker's* principal — no
  AI/service-bypass context exists. The AI receives the same result as
  the UI: an out-of-scope employee lookup returns a deny-shaped answer,
  and the deny mirrors the UI's disclose-order — it must not even
  confirm the existence of an employee the UI wouldn't disclose.
- **Intent catalog, never NL→SQL.** NL maps to an allowlisted intent →
  parameterized call into *published* domain surfaces (the `05` §4
  posture — contracts/interfaces, never direct table access; the
  boundary lint extends to premium packages). The answerable set is
  curated and bounded by shipped modules — e.g. expense questions
  can't answer before the expenses module exists.
- **Aggregates** ("how many onboarding next month") start as curated
  methods on the domain services; richer aggregation rides `06` §3's
  reporting engine when it lands — same seam, richer engine.
- **Placement split** — private package `@myofficehrm/premium-midee-ai`
  (name TBD, closed repo): the intent catalog, NL→intent translation,
  LLM orchestration — the product. This repo (AGPL): `LlmProvider` on
  the `packages/sdk` provider family (the kms/storage/av precedent —
  self-host stays provider-pluggable), the ask wire types
  (`AskRequest`/`AskResponse` + provenance markers) in
  `packages/contracts` versioned like `13`, and thin ask controllers —
  `POST /bff/v1/ask` for ESS/mobile (`13`) + a platform-REST ask route
  for admin — delegating to whatever registered. The `midee-ai` code
  lives in **neither** `bff/` (the thin-BFF rule) **nor** the domain
  buckets (closed source can't sit in the AGPL tree at all).
- **The package-registration seam is the real prerequisite.** The sdk
  today ships provider interfaces only (kms/storage/av); the
  module/capability-registration interface midee-ai needs lands with
  its card — it is the first consumer. A narrower interim (an
  `AskAiProvider` provider interface shaped like the existing three)
  is an acceptable scope-cut if the full module interface isn't ready —
  decide at card time.
- **BFF-layer rulings (recorded at P2-T11 — the multi-consumer
  question):** `/bff/v1/` is the FIRST-PARTY `13` contract namespace
  ONLY — third-party/public-API consumers get their own surface +
  machine-principal auth when that card lands; `/bff/v1/` is never
  widened for them. `AuthPrincipal`/`loadPrincipal` stay
  transport-agnostic — the cookie session is today's transport; OIDC
  token (`13` §4, mobile) and client-credential principals ride the
  same shape later, so nothing couples the principal to
  cookie-session internals.
- **Answers carry provenance** — which records/filters produced the
  number — and AI reads audit like sensitive reads (the
  `employee.*.read` precedent).

**Acceptance (when its card lands):** an ask by a seeded principal
answers strictly within that principal's resolved scope; out-of-scope
asks return the recorded deny shape (existence not disclosed); a build
with no package registered ships zero `midee-ai` code and advertises
no `ask` capability; answers carry read-provenance.

**Evidence (on ruling):** this entry — the spec/`05` module-list and
boundary-matrix edits it names land with the card itself.

**Non-goals:** the AI implementation; the full sdk module interface
(unless the narrower provider seam is rejected); NL→SQL under any
framing; an AI-bypass principal; the entitlement `TenantSetting` flag
(decided when the feature's SKU story is written).

---

## Phase-2 gate — exit criteria ("Phase 2 done")

Phase 2 exits when ALL of the following hold (`09` §4 scope + the
inherited gates):

- **Org structure live** — entities/depts/positions/grades/cost-centers/
  locations/schedules/calendars with the spec §4 invariants (P2-T5).
- **Employee core live** — CRUD, `userId` link, employeeNumber rules,
  lifecycle events append-only + same-tx mirrors (P2-T6).
- **Outbox real** — `employee.*` types emitted; first consumer is
  P3-T8 notifications (P2-T6; D14 decided — in-process dispatch IS the
  build; outbox retention/purge policy recorded as a deferral).
- **Documents through AV** — FileObject state machine, clean-only
  downloads, issuance audited (P2-T7).
- **Field groups enforced** — §8.3 default matrix asserted; bypass
  attempts fail (P2-T8).
- **CSV import shipped** — spec §7 semantics: preview, partial commit,
  per-row errors (P2-T9) + **cond 11's jobs contract landed** (jobs
  carry `tenant_id`, re-establish `withTenant()`).
- **DEK consumed** — bank/tax columns encrypted via per-tenant DEK
  (P2-T10; **cond 10 discharged** — ordering P2-T4 → P2-T10 held).
- **ESS subset real** — the spec §10 surface on linked users (P2-T11).
- **Spec ahead again** — `leave.md` normative (P2-T12 — **landed —
  PR #57 @ `5a80983` on `development`**; spec §17's F-LEAVE
  findings carry to the phase-3 backlog for disposition).
- **cond 12 discharged at the gate** — scoped export/delete +
  crypto-shred exercised before real tenant data / first DSR —
  **landed in P2-T14** (`feature/p2-cond12-erasure`): the erasure
  contract (`ERASURE_MANIFEST`), the owner-tier engine, the `erase`
  operator command, and DEK-lifecycle `PlatformAuditLog` rows exist;
  leave's `employeeId`-keyed tables register into the manifest by
  construction.
- **Review evidence live** — the 2026-11-28 full-codebase review's
  pre-P3-T1 findings landed: dead proofs restored (B2/B3), column-
  grant posture enumerated (S2), the cookie-flow credential path
  closed (S4), `13`/`14`/`00` §6 reconciled to shipped truth (P2-T13).
- **Decision-log state current** — D13 discharged (P2-T11); D14
  flips `provisional → decided` in P2-T13 (in-process dispatch is the
  build); merge-gating exception still accurate (re-verify on plan
  change; **B1 — hosted Actions billing — is an owner action**, not a
  card).

**Gate status (2026-11-28, post full-codebase review):** the review's
verdict stood at the time — **the gate did not close on the shipped
evidence** (two recorded proofs dead — B2/B3, cond 12 unowned — B4,
hosted CI silent since 2026-11-25 — B1). Since then: **P2-T13 merged**
(`f4aaad0` on `development` — dead proofs restored, posture
enumerated, docs reconciled) and **P2-T14 landed** on
`feature/p2-cond12-erasure` (cond 12 discharged — evidence below,
uncommitted pending owner review). B1 remains an **owner action**
(hosted Actions billing; the interim evidence-discipline rule stands
— each card's evidence names who ran which lane on what commit).
**Phase 2 formally exits when P2-T14 merges** — every gate bullet is
then landed, not open.

## Phase-3 lookahead (not Phase 2 — listed so sequencing is visible)

Leave build per `modules/leave.md` — types, policies + effective-dated
accrual rules, entitlements/balances, requests + adjustments, the
minimal `WorkflowInstance/Task` approval core (roadmap §2 note —
Phase 5 generalizes it), holidays + calendar consumption, ESS leave
surface (`09` §5); pipeline contracts stubbed for attendance/payroll
(`05` §4); `config-engine.md` authored in the Phase-3 tail
(`spec/modules/README` schedule).
