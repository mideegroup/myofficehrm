# myOfficeHRM — Development Roadmap

<!--
status: normative
version: 0.5
owner: product owner
class: process — build sequence + gates; scope lives in spec 05, order in spec 09
depends-on: 00 (decision log), 02, 03, 05, 08, 09, 14, 15, 17,
            reviews/2026-11-architecture-readiness
last-updated: 2027-01-01
-->

This roadmap operationalizes spec `09` into an executable plan: repo and
monorepo structure, phase gates, the spec-authoring schedule, the F10 ORM
recommendation + spike design, and the migration-runner outline.

Readiness basis: `docs/reviews/2026-11-architecture-readiness.md` — the
architecture phase is complete; execution begins here.

---

## 1. Repository & Monorepo Structure

### 1.1 Repo

One public repo (at publication) — **`myofficehrm`** — containing the spec
canon and all open-source code. `D:\git\myofficehrm` already holds
`AGENTS.md` + `docs/`; it becomes the repo root when the owner creates the
repository (D16 — docs version with code). The mobile app and premium
packages stay in separate private repos (`00` F4, D17).

### 1.2 Layout (spec `02` §2 + theme extraction)

```text
myofficehrm/
├── AGENTS.md · README.md · LICENSE · CLA.md · CONTRIBUTING.md
│   CODE_OF_CONDUCT.md · SECURITY.md · TRADEMARK.md · CHANGELOG.md
│   .env.example · docker-compose.yml        (spec 10 §1 file set)
├── assets/brand/               mo-logo.svg, mark*.svg, favicon.svg
├── docs/
│   ├── spec/                   normative canon 00–17 (+ modules/)
│   ├── adr/                    decision records (00 §6 = live index)
│   ├── architecture/           explainer docs — written as code lands
│   ├── roadmap/                this file, phase backlogs, release trackers
│   └── reviews/                dated gate reviews
├── apps/
│   ├── api/                    NestJS
│   │   └── src/
│   │       ├── catalog/        catalog-DB modules only
│   │       ├── shared/         infra + module registry/loader
│   │       ├── platform/       business-DB platform services (workflows)
│   │       ├── studio/         configuration layer
│   │       ├── hrm/            employees, org, leave, attendance, documents
│   │       ├── payroll/        engine + statutory pack loader
│   │       ├── bff/            ESS contract surface (13) — thin
│   │       └── <future>/       expenses, recruitment… (siblings of hrm/)
│   ├── web/                    React+Vite — admin + ESS surfaces, one app
│   └── storybook/              component workshop over packages/ui (Storybook)
├── packages/
│   ├── sdk/                    module interface + provider interfaces
│   │                           THE premium seam — versioned like spec 13
│   ├── contracts/              OpenAPI spec + generated client/types (13)
│   ├── types/                  domain primitives + TZ/locale/money (02 §8)
│   ├── db/catalog/             catalog schema + platform executor
│   ├── db/business/            business schema (tenant-scoped, RLS) +
│   │                           scoped executor + migration runner
│   ├── theme/                  colourmap.json + colours.ts + scheme-css
│   │                           plugin + base tokens CSS (extracted)
│   ├── ui/                     Radix+Tailwind primitives (components/ui)
│   ├── studio-schemas/         declarative config-layer schemas
│   └── packs/lk/               statutory pack skeleton (Phase 7)
└── tooling/                    eslint boundaries (encodes AGENTS.md
                                import rules), tsconfig bases
```

Boundary rules are normative (root `AGENTS.md`): `catalog/` uses only the
catalog DB via the platform executor; domain buckets reach business data
only through the `withTenant()` scoped executor from `shared/` and never
see the raw pool; domain modules never import each other's internals;
`bff/` is controllers + DTO mapping only; `studio/` stores declarative
JSON only; cross-domain reads via contracts/events — enforced by
`tooling/` boundary lint from day one, not by convention.

### 1.3 Theme extraction plan

The design-system foundation exists as a proof-of-concept outside this
repo; P0-T3 ports it into the monorepo. Source artifacts and destinations:

| Artifact | Destination | Notes |
|---|---|---|
| `src/lib/colourmap.json` | `packages/theme/` | moves — single source, MUST NOT fork |
| `src/lib/colours.ts` | `packages/theme/` | typed accessor + applyScheme/initScheme |
| `scheme-css` Vite plugin (`vite.config.ts`) | `packages/theme/` | emit virtual CSS; expose for consumers |
| token CSS (`index.css`) | `packages/theme/` | role aliases, `@theme inline` map, base layer |
| `components/ui/*` (20 primitives) | `packages/ui/` | verify conformance with amended `17` §4 exception table during extraction |
| `pages/Ui.tsx` + scheme switcher | `apps/storybook/` | seed for initial stories; switcher becomes a Storybook toolbar global covering all schemes + dark mode |
| `components/{Logo,ThemeToggle,Layout}` | `packages/ui/` or `apps/web` | brand/header pieces — decide per fit |
| marketing pages (Home, Demo, Nav, Footer) | out of scope | `17` §1 — separate register, not part of this repo |

During extraction also produce: a generator script `colourmap.json →
docs/architecture/theme-tokens.md` so the hex reference is emitted, never
hand-mirrored; and the `colourmap.json` export path the mobile repo will
consume (`16`/`17` §7).

---

## 2. Phase Plan — spec 09 order, reconciled

Spec `09` is the normative build order. The owner's 8-phase assumption
maps onto it; two spec phases (config engine, workflow/reporting) were
absent from that assumption and are restored here — both are V1 scope.

| # | Phase (spec 09) | Delivers | Version bucket | Owner assumption |
|---|---|---|---|---|
| 0 | Gating + foundation | repo + monorepo, skeletons, F10 spike → `adr/0003`, CI+SBOM, Docker, TZ/money, theme extraction, provisional-decision re-confirmation | — | part of "1 Platform foundation" |
| 1 | Identity, tenancy & entitlement | catalog schema, business identity schema (tenant-scoped rows), per-tenant auth + sessions, tenant resolution → `tenant_id` context + `withTenant()` scoped executor + platform executor, RLS posture (policies/`FORCE`/roles/CI coverage — `adr/0007`), provisioning job (INSERT + seed), single-DB migration apply productized, entitlement snapshot → TenantSetting, hash-chained audit | V1 | rest of "1" · + `modules/employee-core.md` authored in tail |
| 2 | Employee Core | employee + lifecycle + compensation/bank/tax records, org structure (entities/depts/positions/grades/locations/cost-centers/schedules/calendars), documents + AV pipeline, CSV import, field-group permissions live | V1 | "2 Employee Core" + most of "3 Workforce/Org" |
| 3 | Leave | leave types/policies/accruals/balances/requests/adjustments, holidays, ESS self-service, **minimal WorkflowInstance/Task approval core** | V1 | "4 Leave" |
| 4 | Config & UI engine | custom fields/values (resolves `CustomFieldValue` shape), form builder, layouts/theme presets (resolves D-th-4), component registry, schemaVersion handling | V1 | — (was missing) |
| 5 | Workflow + reporting | full engine (trigger→condition→action, SLA/escalation), approvals migrate onto it, report definitions → table+CSV w/ query governor, webhooks on outbox | V1 | partly "8 Reporting…" |
| 6 | Attendance (V1.1) | clock events, timesheets, corrections via workflow, overtime→TOIL, shift templates + assignment (roster seam), kiosk/IP geo-lite | V1.1 | "5 Attendance & Time" |
| 7 | Commercial track (V1.5) | entitlement E2E, private-package channel, SaaS provisioning/metering/billing, payroll engine + LK pack, ESS contract v1 impl + mobile v1 | V1.5 | "6 Payroll" (+ SaaS + mobile) |
| 8 | Extensibility | provider interfaces hardened, plugin contracts, developer docs | V1.5–V2 | — |
| 9+ | V2 modules | AU statutory pack (first premium — validates pack interface), recruitment, onboarding, offboarding→F&F, expenses, assets, help desk, performance, policy mgmt, advanced attendance/workflow-designer/reporting/analytics (premium candidates per `12` §3, D2b boundary ruling before AU pack) | V2 | "7 Performance & Talent" + "8 Reporting, Analytics & Integrations" |

Phase acceptance criteria: per spec `09` §§3–10 and `08` §7 DoD. Phase
exit = spec'd acceptance met + decision-log state current.

### Sequencing notes

- **Leave before the full config engine** (spec 05 sequencing note) —
  deliberate; the config engine is the differentiator, not the blocker.
- **Approval core split across Phases 3/5** — Phase 3 builds
  `WorkflowInstance/WorkflowTask` + linear manager-approval; Phase 5
  generalizes to the full engine and migrates all approvals onto it.
  One abstraction throughout (`06` §1); recorded as the reading to
  confirm in `modules/leave.md`.
- **Lookup Data is the pre-Phase-6 insertion** — the owner-approved
  RD-T0…RD-T5 program (`00` §6 D27, `phase-6-backlog`) lands before the
  first attendance implementation card. It is a bounded
  platform/data-contract program, not a renumbering of spec `09`'s phase
  order: attendance remains Phase 6, and Phase-6 cards consume only the
  published Lookup Data contracts.
- **Attendance V1.1 leverages seams already in `03`** — `ShiftTemplate/
  ShiftAssignment` (roster), `AttendanceCorrection`, `Delegation`,
  `WorkSchedule` placeholders exist now; the V1.1 spec fills them, it
  does not retrofit them.
- **Payroll groundwork is already in schema** — `CompensationRecord`,
  `BankAccount`, `TaxIdentifier`, `LegalEntity`, `WorkSchedule` are the
  plugs (`03` §13); Phase 7 fills the payroll-domain seam.

---

## 3. Spec-Authoring Strategy

Module specs live in `docs/spec/modules/` (README reserves the slot).
Rule: **a module spec is normative before its build phase starts;
authored during the preceding phase** — spec one phase ahead, never
spec-then-wait or build-then-document.

| Module spec | Author during | Gates build of | Resolves |
|---|---|---|---|
| `modules/employee-core.md` | Phase 1 tail | Phase 2 | entity detail beyond `03` §§4–5; lifecycle event taxonomy; CSV import mapping rules; field-group defaults |
| `modules/leave.md` | Phase 2 | Phase 3 | Phase-3 approval-core scope (§2 note); accrual/proration math; hourly-leave unit; ESS leave surface detail |
| `modules/config-engine.md` | Phase 3 | Phase 4 | `CustomFieldValue` shape decision (`03` §7 eval); D-th-4 `ThemeToken` shape; component-registry contract |
| `modules/checklists.md` | Phase 3 tail | Phase 4 (pull-forward — D-P3-5, not Phase-3 gate) | checklist primitive ≠ approval core; lifecycle-event triggers (`hired`/`separated`); template→item seeding; notification + automated-deactivation hooks; onboarding/offboarding consumer scope per `05` §2 |
| `modules/workflow-reporting.md` | Phase 4 | Phase 5 | node semantics + SLA/escalation mechanics; migration of Phase-3 approvals; report-definition schema + governor limits |
| `modules/attendance.md` | Phase 5 | Phase 6 (V1.1) | clock-event model, timesheet aggregation, correction flow, roster/day-status tri-source resolution, TOIL accrual rules — consumes the `03` seams, leverages roster + correction placeholders per V1.1 scope |
| `modules/payroll-engine.md` | Phase 6 | Phase 7 | entity detail from `15` §1; **formula DSL choice** (`15` §5 open); rounding matrix; YTD snapshot design; run lifecycle + immutability |
| `modules/statutory-pack-contract.md` | Phase 6 | Phase 7 | pack format, extension points, signing, golden-vector harness, `seedContent` mechanics — must be settled before LK pack, validated for real by AU pack (`15` §2) |
| `modules/ess-bff-impl.md` (optional) | Phase 6 | Phase 7 | only if `13` needs an impl-side companion; `13` is itself the contract |
| — | — | — | ESS contract = spec `13`; mobile = spec `16`; no additional specs needed |

Module-spec format: same doc conventions as the canon (header block,
MUST/SHOULD, `depends-on` pointing at canon docs — module specs detail,
they never re-decide). Task cards continue to use spec `09` §11 template.

---

## 4. ORM Recommendation (F10)

> **Dated spike record** — this section is preserved as the record of the
> Phase-0 gate and its measurements. It remains **valid ORM evidence**
> under the revised tenancy model (`adr/0007`, 2026-11-23): `drizzle(pool)`
> + transaction-scoped `SET LOCAL` is the canonical pattern. Its
> DB-per-tenant framing (pool-per-tenant, `Tenant.schemaVersion` fan-out)
> is dated context — the current data-access and migration rules live in
> §5/§6 below and `03` §11.

**Recommendation: lead with Drizzle for both catalog and tenant schemas;
the Phase-0 spike validates or vetoes.** The spike is the gate — this is
the candidate that enters it, not the decision.

### Why Drizzle leads

1. **Client-per-tenant is the hot path.** The architecture's tenant
   registry holds one client per tenant DB (`02` §4, `03` §11). In
   Drizzle that is a thin `pg.Pool` per tenant — small, LRU-evictable,
   pool-tunable. PrismaClient carries engine-per-client overhead; it
   works, but at SaaS-scale tenant counts it needs aggressive
   `connection_limit` caps, client eviction, and PgBouncer transaction
   pooling to survive — all compensations, not defaults.
2. **The migration runner is bespoke either way.** Tenant fan-out keyed
   on `Tenant.schemaVersion` with resumable per-tenant tracking is a
   custom runner regardless (`03` §11, `14` §3). Drizzle emits plain-SQL
   migrations that drop straight into it. Prisma wants `migrate deploy`
   per DB — CLI shell-out, slower, awkward to resume mid-fan-out — or a
   `migrate diff` + custom-applier hybrid that rebuilds what the runner
   already is.
3. **Ops simplicity.** No engine binaries → no `binaryTargets`
   special-casing for the multi-arch (arm64) images `14` §7 mandates;
   template-clone provisioning is raw SQL, ORM-agnostic.
4. **Schema-as-TS** is agent- and review-friendly; fits a codebase built
   partly by agents (`01` §2).

### Why Prisma remains the fallback

Mature DX, polished tooling, typed interactive transactions, team
familiarity. If the spike or Phase-1 prototyping hits a real blocker
(feature gap, correctness issue), fall back to Prisma-everywhere with
`connection_limit` caps + client LRU + PgBouncer — documented, not
improvised.

### Spike design (the F10 gate)

Harness: N scratch tenant DBs (provision via `CREATE DATABASE … WITH
TEMPLATE` — the real path). Compare Prisma-client-per-tenant vs
Drizzle-pool-per-tenant on:

| Metric | Method | Pass bar (provisional — owner sets final) |
|---|---|---|
| RSS + open connections per registered client | instantiate at 10 / 50 / 200 tenants, measure | no pathological growth; connections within pool cap |
| p95 query latency | representative repository call (employee join + field-group check) through registry-resolved client | parity ±10% |
| Migration apply time | full tenant schema apply per DB at N=50 | linear, resumable mid-fan-out |
| Resume correctness | kill mid-fan-out, resume | `schemaVersion` converges; no partial-apply |
| Pool exhaustion | concurrent requests across many tenants under cap | queueing, no crashes, no cross-tenant bleed |

Output → `docs/adr/0003-orm-selection.md` + `00` §6 row F10 flips to
decided + `02`/`03` ORM wording touch-ups. If adopted: spec text swaps
"Prisma" → "Drizzle" (03 title, 02 §2, AGENTS.md references) — a dated
changelog entry, not a rewrite.

---

## 5. Data-Access Architecture (standard — applies regardless of ORM)

- Repositories only in service layer — no ORM calls in controllers
  (`03` §11). Repositories receive only a **tenant-scoped executor** via DI
  (Nest request-scoped providers) — `withTenant(tenantId, fn)` sets
  `SET LOCAL app.current_tenant_id` inside the transaction; they never
  resolve tenancy themselves and never see the raw pool.
- Catalog/platform data uses the separate **platform executor** — no
  tenant context, never `withTenant()`, never the business package
  (`adr/0007`).
- Every tenant-scoped row carries `tenant_id` (F14) — the RLS predicate
  column and the isolation key, not a convention filter.
- Cross-module reads via module interfaces/events (`05` §4) — a
  repository MUST NOT select from another domain's tables.
- Transactions scoped to one executor; cross-domain flows (invite =
  tenant-scoped User + stub-in-catalog) orchestrated with reconciliation
  (`03` §11) — background jobs carry `tenant_id` and re-establish context.
- Envelope encryption at the repository boundary for field-group columns
  (`03` §9) via `KMSProvider` — per-tenant DEKs; never in DTOs, never in
  logs/audit.

## 6. Migration Runner — outline (Phase 0 design, Phase 1 productize)

- **Sources:** catalog and business schemas each migrate once per
  deployment on the shared schema (`adr/0007` — no fan-out, no per-tenant
  `schemaVersion`); migrations are a numbered directory of
  expand-contract SQL/TS steps (`03` §11, `14` §3).
- **Runner (in `packages/db/business`):** applies pending steps to the
  single business schema (and the catalog schema — same machinery),
  records success/failure, resumable by construction; sequential
  catch-up for dormant self-hosted instances (no version skipping).
  Runs under the migration/owner role — never the runtime app role.
- **Provisioning path:** `INSERT tenants` + tenant-scoped seed +
  retryable external side effects — never `CREATE DATABASE`, never a
  template clone. Seed fixtures double as the test fixture source
  (`08` §2).
- **Compatibility harness (CI):** version-N code against version-N−1
  business schema — the rolling-deploy window on the shared schema is
  tested, not assumed (`08` §3).
- **RLS gate (CI):** schema-policy coverage test (`pg_class.relrowsecurity`,
  `relforcerowsecurity`, `pg_policies`) — a new tenant-scoped table
  without a policy fails the build (`adr/0007`).
- **Rule:** business-schema migrations MUST be expand-contract; a breaking
  business-schema migration is a defect (`14` §3 — instance-wide blast
  radius). Destructive steps ship a release later, never in the same
  migration.

## 7. CI/CD (Phase 0, per `08` §8 + `10` §9 + `14` §7)

Pipeline: install → typecheck → lint → unit → integration (shared-schema
fixtures seeding ≥2 tenants; RLS isolation + schema-policy coverage per
`08` §4) → contract tests (BFF compat, migration N/N−1, config
schemaVersion, capability degradation) → build →
security/dependency review + **SBOM** → signed artifacts → multi-arch
images (`linux/amd64,linux/arm64`).

CD: self-hosted = versioned compose bundle + upgrade command; SaaS/dedicated
= image deploy + single-DB expand-contract migration apply (`14` §3).

## 8. Immediate Next

`docs/roadmap/phase-0-backlog.md` — the execution-ready task list.
