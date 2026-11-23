# Phase-0 Backlog — Gating + Foundation

<!--
status: normative
version: 0.6
owner: product owner
class: process — execution-ready task list (spec 09 §11 task template)
depends-on: 09 (phase definition), roadmap/development-roadmap,
            reviews/2026-11-architecture-readiness
last-updated: 2026-11-23
-->

Spec `09` §2: "monorepo (pnpm + Turborepo) · NestJS api · React+Vite web ·
TypeScript config · PostgreSQL · ORM per F10 (`adr/0003` — Drizzle;
decided via the P0-T6 spike vs Prisma) · Docker · env config · CI (incl. SBOM) ·
test framework · coding standards · TZ/locale/money foundation (`02` §8) ·
initial docs. **No HR business features in this phase.**"

> **Tenancy revision (`adr/0007`, 2026-11-23):** the target architecture is
> now shared business DB + PostgreSQL RLS — not DB-per-tenant. P0-T6's
> spike record stands as valid ORM evidence (Drizzle won); its
> pool-per-tenant/template-clone framing is dated context. Phase-1 cards
> inherit: shared business schema, `withTenant()` scoped executor +
> platform executor, RLS posture (policies/`FORCE`/role separation/CI
> coverage), single-DB expand-contract apply — never `CREATE DATABASE`,
> fan-out, or `Tenant.schemaVersion`.

## Gate before task 1 — provisional re-confirmation (spec 09 §2)

Owner re-confirms every `provisional` row in `00` §6. **Progress
2026-11-22:** D4, D7, D9, D11, D15 → decided. Remaining: F10 (settles via
P0-T6 spike, not this gate), D8, D13, D14, D16 (+ `17` §9 D-th-1..4 where
Phase-0-relevant — D-th-4 defers to Phase 4). Confirmations recorded as
dated `00` §6 updates; anything contested opens a discussion BEFORE code.

---

## Task cards

### P0-T1 — Repository bootstrap

**Objective:** `D:\git\myofficehrm` becomes the product repo (owner action:
`git init` or GitHub remote creation), containing the spec canon and this
docs tree.

**Context:** D16 (docs version with code); spec `10` §1 file set; the
docs/ tree (spec/, adr/, architecture/, roadmap/, reviews/) already
exists as of the architecture-readiness review.

**Requirements:**
- Initial commit: `AGENTS.md` + `docs/` canon.
- Repo governance files stubbed per `10` §1 (README, CONTRIBUTING,
  CODE_OF_CONDUCT, SECURITY, TRADEMARK, CHANGELOG, `.env.example`) —
  full text may iterate; LICENSE + CLA are publication-gated (`10` §5):
  draft before the repo goes public, never "temporary MIT".
- `.gitignore` (node, dist, env, os), `.editorconfig`, `.nvmrc`/engines.
- Branch model per AGENTS.md gitflow: `main` protected; work on
  `feature/*`, `bugfix/*`, `hotfix/*`; `development` created when the
  remote exists.

**Acceptance:** repo initialized; docs committed; governance stubs
present; LICENSE/CLA tracked as publication blocker.

**Non-goals:** LICENSE/CLA final text (publication gate), remote setup
(owner), CI wiring (P0-T8).

---

### P0-T2 — Monorepo scaffold

**Objective:** pnpm workspaces + Turborepo skeleton with the full
`apps/` + `packages/` layout from `roadmap/development-roadmap.md` §1.2.

**Requirements:** `pnpm-workspace.yaml`, `turbo.json` (build/test/lint/
typecheck pipelines), root `package.json` + shared `tsconfig` bases in
`tooling/`; every package/app skeleton builds (`package.json`, `src/`
placeholder, tsconfig). Package set: `sdk`, `contracts`, `types`,
`db/catalog`, `db/business`, `theme`, `ui`, `studio-schemas`, `packs/lk`
(empty placeholder + README noting Phase-7 purpose).

**Acceptance:** `pnpm install` clean; `pnpm turbo build typecheck` green
across empty skeletons; layout matches §1.2 exactly.

**Non-goals:** any implementation code; dependency choices beyond
workspace tooling (ORM is T-spike output — do not install either yet).

---

### P0-T3 — Theme extraction

**Objective:** design-system artifacts port from the external POC into
`packages/theme`, `packages/ui`, `apps/storybook` per roadmap §1.3.

**Requirements:**
- `colourmap.json` **moves** — single source; the source copy is retired
  or re-consumed so the one-source rule holds (`17` §7).
- `packages/theme`: JSON + `colours.ts` + `scheme-css` Vite plugin +
  base `index.css`; exports consumable by `apps/web` and `apps/storybook`.
- `packages/ui`: the 20 primitives; **verify conformance with spec `17` §4
  (v0.2, amended 2026-11-22)** — alpha usages matching the enumerated
  exception table (scrim, status tints, ring, placeholder, disabled) are
  legitimate as-is; replace hover alphas (`bg-primary/85`,
  `bg-destructive/85`, `bg-muted/60`) with dedicated hover/active tokens
  or generated step variants.
- `apps/storybook`: Storybook (Vite builder) over `packages/ui` — a story
  per primitive covering its states; the scheme switcher becomes a
  toolbar global so every story renders across all schemes + dark mode.
- Generator: `colourmap.json → docs/architecture/theme-tokens.md`
  (script in `packages/theme`; doc becomes generated, not mirrored).

**Acceptance:** storybook builds standalone; all schemes + dark mode
selectable via the toolbar; every alpha usage in `packages/ui` matches a
`17` §4 exception row
and hover states resolve to steps or dedicated tokens; generated hex doc
matches JSON.

**Non-goals:** new components, marketing pages, mobile consumption
(packaging decision at mobile build).

---

### P0-T4 — `apps/api` NestJS skeleton

**Objective:** API app boots with the `02` §5 bucket layout and
cross-cutting seams stubbed.

**Requirements:** NestJS app at `apps/api`; `src/` buckets
`catalog/ shared/ platform/ studio/ hrm/ payroll/ bff/` each with a
module + README boundary note; health endpoint; config service (env-
validated); request-ID + error-envelope interceptors (`02` §10 canon);
boundary lint wired (`tooling/` — eslint boundaries or
dependency-cruiser enforcing AGENTS.md import rules); vitest/jest wired.

**Acceptance:** app boots; `/health` returns envelope shape; boundary
lint fails on a deliberate cross-bucket violation (proven, not assumed);
test runner executes a sample spec.

**Non-goals:** tenancy resolution, auth, DB access (Phase 1), any domain
endpoint.

---

### P0-T5 — `apps/web` React skeleton

**Objective:** web app boots on the extracted theme layer.

**Requirements:** Vite+React+TS at `apps/web`; consumes `packages/theme`
(+ generated scheme CSS) and `packages/ui`; React Router; shell layout
(sidebar/topbar placeholder); dark-mode + scheme persistence via
`applyScheme`/`initScheme` pre-paint (`17` §6 — no theme flash);
`02` §11 folder conventions (`app/ routes/ layouts/ components/
features/ services/ hooks/ theme/ config/ i18n/ types/`).

**Acceptance:** app boots; scheme switch + dark toggle persist and apply
pre-paint; primitives render from `packages/ui`; lint+typecheck green.

**Non-goals:** auth screens, API client wiring, ESS surfaces.

---

### P0-T6 — F10 ORM spike → `adr/0003`

> Dated record — executed 2026-11-23 under the DB-per-tenant model; the
> measurements remain valid ORM evidence under `adr/0007` (Drizzle +
> `drizzle(pool)` is the canonical substrate). The template-clone/N-DB
> harness was the spike fixture, not the target architecture.

**Objective:** settle F10 with measurements, per roadmap §4.

**Requirements:** scratch Postgres; template-clone N tenant DBs;
benchmark harness comparing Prisma-client-per-tenant vs
Drizzle-pool-per-tenant on the five metrics in roadmap §4 (RSS/connections
at 10/50/200, p95 latency, migrate+resume, pool exhaustion, linear
fan-out). Both candidates exercised through a thin repository wrapper —
the abstraction the app will use.

**Acceptance:** measurements recorded; `docs/adr/0003-orm-selection.md`
written; `00` §6 F10 → decided; `02`/`03`/AGENTS.md wording updated;
README changelog entry.

**Non-goals:** productionizing the winner (Phase 1), schema authoring.

---

### P0-T7 — Migration-runner design + prototype

**Objective:** design + working prototype of the single-DB migration
runner per roadmap §6, on the F10 winner — revised by `adr/0007`:
shared business schema, no fan-out, no per-tenant `schemaVersion`.

**Requirements:** design doc (in `docs/architecture/` — first real
explainer doc); prototype applying a versioned expand-contract migration
set to catalog + business schemas in one database with resumable
tracking and migration-role/runtime-role separation; `INSERT tenants` +
tenant-scoped seed provisioning proven; an N-vs-N−1 compatibility check
sketched for CI (`08` §3); schema-policy coverage check sketched (RLS
posture per `adr/0007`).

**Acceptance:** prototype converges the schema; kill-and-resume recovers
correctly; design doc lands `docs/architecture/multi-tenancy.md`
migration section (or its own doc).

**Evidence (2026-11-23):** design doc `docs/architecture/migration-runner.md`
(own doc — multi-tenancy.md stays Phase-1); prototype
`tooling/migration-spike/` — README records the live run: bootstrap →
staged apply → graceful-failure + failed-ledger-row → resume →
kill-mid-tx → converge → coverage pass + rogue-table fail → per-role RLS
isolation → one-tx idempotent provisioning → N/N−1 replay.

**Non-goals:** productionizing RLS executors (Phase 1), SaaS
canary/rolling-deploy orchestration (Phase 7 ops).

---

### P0-T8 — CI pipeline

**Objective:** per `08` §8 — install → typecheck → lint → unit →
integration → contract → build → security + SBOM → multi-arch images.

**Requirements:** GitHub Actions (or chosen CI) wired on the repo;
integration job provisions scratch Postgres (service container);
dependency review + SBOM generation (`10` §9); image build
`linux/amd64,linux/arm64` (`14` §7 — demo/ARM hosts). (A base pipeline —
`.github/workflows/ci.yml` + `dependabot.yml`: matrix os×node,
install/format/lint/typecheck/test/build, visibility-gated dependency
review — was seeded at T2 so the first PR is gated; this task expands it
to the full pipeline.)

**Acceptance:** pipeline green on skeleton; SBOM artifact produced;
failing checks block merge once branches exist.

**Evidence (2026-11-23):** `.github/workflows/ci.yml` restructured to the
`08` §8 stage order — `gate` (ubuntu × node 22: install → format:check →
typecheck → lint) is the single fast lane every expensive stage hangs off;
`checks` (ubuntu+windows × node 22/24: unit → build) keeps the old matrix
breadth; `integration` runs the P0-T7 migration-spike end-to-end against a
`postgres:18` service container (bootstrap → apply → provision → coverage →
rls → compat); `contract` is a self-activating `pnpm -r --if-present
test:contract` placeholder; `security-sbom` produces the `sbom` artifact
(CycloneDX via `anchore/sbom-action` + advisory-only `pnpm audit` JSON);
`images` buildx-builds `apps/api` + `apps/web` Dockerfiles for
`linux/amd64,linux/arm64` (setup-qemu + setup-buildx; build-only — no
push/login); `dependency-review` unchanged. Dockerfiles are minimal production-shape multi-stage builds
(`node:22-alpine` → `pnpm deploy --prod` api runtime; vite → `nginx:alpine`
web static); root `.dockerignore` added.

**Non-goals:** deploy/release automation (Phase 7), signed releases
(`10` §9 — at first tagged release).

---

### P0-T9 — docker-compose dev + self-host shape

**Objective:** one compose file + Postgres dev environment, shaped like
the canonical self-host install (`14` §1).

**Requirements:** `docker-compose.yml` with api + web + postgres (only —
no Redis; optional deps stay optional); env template (`.env.example`);
first-run path documented so Phase-1 provisioning can ride it.

**Acceptance:** `docker compose up` serves api+web skeletons against a
fresh Postgres; the compose file is the same shape an operator would run.

**Evidence (2026-11-23):** root `docker-compose.yml` — `postgres:18`
(debian, matching the T8 CI service + recorded spike run; `-alpine`
rejected as untested surface), named volume `pgdata` at
`/var/lib/postgresql` (the 18+ `VOLUME` path — `PGDATA` moved to
`/var/lib/postgresql/18/docker`; the pre-18 `/var/lib/postgresql/data`
mount would silently not persist), `pg_isready` healthcheck, loopback-only
`127.0.0.1:5432`; `api` + `web` `build:` the T8 production Dockerfiles —
this file IS the `14` §1 operator install, not a dev shim. One DB
`myofficehrm`, both `CATALOG_`/`BUSINESS_DATABASE_URL` constructed at the
`postgres` service DNS (`adr/0007` + migration-runner D1/D3 — `catalog` +
`business` schemas in one physical DB); `.env.example` reconciled so the
canonical single-DB URL is the default shown. `web` gains `ARG
VITE_API_URL` + `ENV` before `vite build` (only Dockerfile change) —
build-time bake with `http://localhost:3000` default; runtime injection
deferred to Phase-1 config. Ports: api `3000`, web `80` (bare-URL
install). Verified: `docker-compose config` parses clean with zero
warnings (standalone compose v5.8.0), both bare-defaults and
`cp .env.example .env` paths — the `.env` localhost URLs correctly do NOT
leak into the api container; `pnpm install` clean; `turbo build
typecheck lint` 42/42; `format:check` green. **End-to-end run (Dockup
docker engine, WSL2):** `docker compose up --build` green — both images
built, postgres `healthy` (`pg_isready`), api `healthy` (image
HEALTHCHECK) serving `GET /health` canon envelope on `:3000`, web nginx
200 on `:80`; container env confirmed both DB URLs at
`postgresql://…@postgres:5432/myofficehrm`, `NODE_ENV=production` bare-up
default.
**T8 defect found + fixed here:** `.dockerignore`'s context whitelist
(`!apps/api` et al.) resurrected whole subtrees — the earlier
`**/node_modules` exclusion did not hold, so host `node_modules` (pnpm
junctions → dangling backslash symlinks on Linux) entered the context and
overwrote the image's own install links at the source COPYs → `tsc`
missing at image-build time. Invisible to T8 CI (fresh checkout has no
`node_modules`); breaks every local `docker build`/`compose build` on a
dev machine. Fix: all exclusions moved after the `!` re-inclusions;
context shrank 12.27MB → ~550kB. CI `images` job unaffected — it builds
the Dockerfiles directly and the defaulted `ARG` needs no `--build-arg`.
Bootstrap/migrations/provisioning deliberately unwired —
`tooling/migration-spike/` is prototype machinery; Phase 1 productizes it
and rides this file (seam documented in root README + compose header).

**Non-goals:** production hardening, Helm (`14` §8 deferred).

---

### P0-T10 — TZ/locale/money foundation (`packages/types`)

**Objective:** `02` §8 utilities exist before any business module needs
them.

**Requirements:** `packages/types` exports domain primitives — money
(`amount`+`currencyCode` pair, minor-unit rules), business date w/ owner
timezone, i18n service scaffold (translations, date/number/currency
format), branded IDs. Unit-tested.

**Acceptance:** utilities tested; conventions match `03` §10 (timestamptz,
owner-timezone dates, amount+currencyCode invariant).

**Evidence (2026-11-23):** `packages/types` primitives landed —
`src/money.ts` (`Money` = `bigint` minor units + branded `CurrencyCode`,
pair inseparable by construction; ISO-4217 exceptions table — 0-exp,
3-exp, 4-exp lists + MGA/MRU non-decimal specials modelled at exponent 2
with the 1/5-subunit deviation documented; ISK=0 verified against SIX
List One (Amendment 137, 2007 — pre-2007 editions list 2); `add`/`sub`/`negate`/`compare`/
`equals`/`isZero`/`zero` throwing `CurrencyMismatchError` cross-currency;
`fromMajor`/`toMajorString`; `rescaleMinorUnits` + `RoundingMode` exposed
as the `15` §1 per-component rounding input), `src/business-date.ts`
(branded `LocalDate`/`LocalTime`/`TimeZone`; `localDateTimeToInstant` via
`Intl` parts-extraction with multi-pass offset refinement — ambiguous
fall-back wallclocks → earliest instant, spring-forward gaps + skipped
dates (Pacific/Apia 2011-12-30) → first valid instant at-or-after;
`businessDateToInstantRange` half-open `[start, end)`;
`instantToLocalDate`/`todayIn`/`addLocalDays`; `Date.UTC` year-0–99 bias
corrected on the normalized year so day-overflow still rolls),
`src/ids.ts` (`Brand<Name>` + 18 branded id types/`new*Id()` UUID v4
factories — compile-time nominal only), `src/i18n.ts` (`formatDate` with
mandatory `timeZone`, `formatLocalDate` UTC-pinned, `formatNumber`,
`formatCurrency` via exact decimal-string operand, `createTranslator`
with `{{param}}` interpolation + `Intl.PluralRules` categories,
`directionOf` over CLDR RTL script/language sets). Vitest wired
(`catalog:` devDep + `vitest.config.ts`, `test: vitest run`) — first
test runner in `packages/*`; tsconfig split into typecheck-only vs
`tsconfig.build.json` so colocated `*.test.ts` don't emit to `dist`.
Verified: `pnpm install` clean; `turbo build typecheck lint test` 56/56
(68 new tests, colocated `src/*.test.ts`); `format:check` green.
`exports` still point at `src` — the dev-source pattern; dist-vs-src
packaging is the api-image contracts-exports precedent, a Phase-1
question.

**Non-goals:** domain entities/schema (types + pure functions only), real
translation catalogs (fixture dictionaries in tests only),
Temporal/Temporal-polyfill/luxon/date-fns (zero-dep `Intl` by decision —
Temporal is the documented migration target), zod/runtime-schema,
cross-currency conversion (`15` §1 domain concern — rounding modes and
the conversion point note only), api/web consumers (nothing imports this
yet).

---

### P0-T11 — Root AGENTS.md adaptation + tooling rules

**Objective:** root `AGENTS.md` updated from planning-folder text to the
real repo; boundary rules enforced by `tooling/` lint (not just prose).

**Requirements:** layout section reflects actual packages; tenancy +
boundary rules unchanged in substance; lint config encodes each rule as
a checkable import boundary; contributor/agent quickstart added.

**Acceptance:** AGENTS.md accurate against the tree; every boundary rule
has a lint counterpart or a documented "review-only" flag.

**Evidence (2026-11-23):** layout section rewritten to the real tree —
apps `api`/`web`/`storybook`, all packages incl. `theme`/`ui`/
`db/{catalog,business}`/`packs/lk` placeholders, `tooling/` (eslint +
tsconfig + the two spikes), root `docker-compose.yml`/`apps/*/Dockerfile`/
`ci.yml`. Rules↔lint audit: **11 boundary rules — 8 lint-covered, 3
review-only** (studio declarative-JSON-only, expand-contract migrations,
fictional-data-only — content-level, not import boundaries); bff's
"controllers + DTO only" content clause stays review-only while its
import surface is linted; the symbol-level executor-export gap kept and
tightened ("`importNames` ban when executor names stabilize, Phase-1");
the 4 tenancy rules tagged `*(runtime — enforced by executor construction
+ RLS, not lint)*`. `tooling/eslint/api-boundaries.mjs` coverage extended
`apps/api/src/**/*.ts` → `apps/**/src/**/*.{ts,tsx}` +
`packages/**/src/**/*.{ts,tsx}` — new elements `app-storybook`/
`pkg-theme`/`pkg-ui`/`pkg-packs`; DB-driver + `@myofficehrm/db-*` bans
now denied to `app-web`/`app-storybook`/all non-db packages; symmetric
`pkg-db-catalog`↛`db-business` / `pkg-db-business`↛`db-catalog` bans
(spec `03` §2/§11, module-specifier + relative-escape edges both);
`tooling/` stays out (spikes own drivers). Self-test
`tooling/eslint/boundaries.test.mjs` + `fixtures/` — 21 cases, `node
--test` + ESLint Node API (zero new deps; `boundaries/root-path`
runtime-overridden to fixtures), wired into turbo `test`. **Real-tree
finding fixed:** `apps/web`'s `@myofficehrm/theme/index.css` subpath
import was denied as local `pkg-theme` — `flag-as-external` pattern
`@myofficehrm/*` cannot cross `/`; widened to `@myofficehrm/**`.
`eslint-plugin-boundaries` pinned exact — enforcement layer must not
float. **Review-note falsification, pinned:** a claimed `*`-glob
subpath-evasion hole (`drizzle-orm/pg-core`, `pg/lib/utils`,
`@myofficehrm/db-business/<sub>`, `myofficehrm-premium-*/<sub>`) does
NOT exist — `module.source` is normalized to the base package name
(subpath → `internalPath`); 4 fixture cases pin the deny edges anyway
so a plugin change can't silently reopen them.
Verified: `turbo lint` 14/14 green with zero real-tree violations,
`turbo test` runs the self-test, `format:check` clean.

---

### P0-T12 — Initial docs + spec hygiene

**Requirements:** `docs/architecture/theming.md` written (mechanism
exists post-extraction); `docs/spec/modules/README.md` index live;
`docs/README.md` index + changelog current; `docs/adr/README.md`
index maintained.

**Evidence (2026-11-23):** `docs/architecture/theming.md` written — the
explainer `architecture/README.md` reserved at Phase 0: token pipeline
(`colourmap.json` → `colours.ts` typed accessor → `scheme-css` Vite
plugin → `virtual:schemes.css` → `index.css` role aliases + `@theme
inline` map + base layer), scheme model (15 named schemes; 5-step scale
+ shared-ladder neutral ramp; `dk` inversion; state = step, never
opacity), runtime API (`applyScheme`/`resetScheme`/`currentScheme`/
`initScheme`; app-side mode key seam), consumers (`apps/web` ordered
imports + pre-paint inline script, `apps/storybook` scheme+mode toolbar
globals, `packages/ui` primitives, `colourmap.json` subpath for
non-DOM surfaces), tooling (`validate-theme.mjs` structure + AA gate;
`generate-theme-tokens.mjs` → generated `theme-tokens.md`). Every
referenced path/package/script verified against the tree. **Web e2e
harness lookahead card added** — `08` §6 scenario list is the backlog;
runner choice + CI wiring deferred to Phase-1 decisions; lands once a
real surface exists. **Index drift:** `spec/modules/README.md` schedule
≡ roadmap §3 — no drift; `adr/README.md` index ≡ files on disk
(0001/0002/0003/0007 present, 0004–0006 reserved) — no drift;
`architecture/README.md` synced (two stale rows: `theming.md` planned →
written, `theme-tokens.md` "becomes generated" → generated);
`docs/README.md` tree now names the architecture docs + changelog row.
**Stale-identifier sweep:** `db/tenant`, `TENANT_DATABASE_URL`, `ee/`,
`DB-per-tenant`, `Prisma` — all remaining hits are decision-log /
changelog / dated-review / ADR-record context (plus `ee/er` and `free/`
false positives); nothing to repair. All docs reachable from an index.
**This card closes Phase 0.**

---

## Phase-1 lookahead (not Phase 0 — listed so sequencing is visible)

Catalog schema (Tenant, IdentityStub, PlatformUser, Entitlement,
UsageRecord, ProvisioningJob, PlatformAuditLog) · business identity schema
(User/Role/Permission/UserRole/Session/ApiKey/PasswordPolicy —
tenant-scoped rows) · per-tenant auth + session rotation · tenant
resolution → `tenant_id` context + `withTenant()` scoped executor +
platform executor · RLS posture (`adr/0007` conditions — policies, `FORCE`,
role separation, CI coverage test) · provisioning job (INSERT + seed) ·
single-DB migration runner productized · entitlement snapshot →
TenantSetting · hash-chained audit · `Money` wire/DB serialization —
`bigint` minor units don't `JSON.stringify`; the contract shape (minor-
unit string vs major decimal) and the `03` §10 column type get decided
ONCE here (`13` canon), not improvised per surface · web e2e harness —
spec `08` §6's scenario list is the backlog (login, employee CRUD + CSV
import, custom field/form config, theme preset, leave submit → approve →
balance, permission restrictions, entitlement gating on premium routes);
runner choice (Playwright is the working assumption — decide at
implementation) and CI wiring (`integration` stage, compose bring-up) are
Phase-1 decisions; lands once a real surface exists (login + one flow),
not before ·
**`docs/spec/modules/employee-core.md` authored in the Phase-1 tail** so
Phase 2 opens with a normative spec.
