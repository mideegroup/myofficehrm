# AGENTS.md — myOfficeHRM & Payroll

Open-core HRM/payroll platform. Vendor: MiDee Group Pvt Ltd. License: AGPL-3.0 +
CLA; premium modules ship as private packages under commercial terms.

**Read first:** `docs/spec/00-Vision-and-Constitution.md` — the constitution
(non-negotiables, permanent non-goals) and the decision log every other doc
defers to. Specs live in `docs/spec/` (numbered 00–17; `11` was
absorbed into `00`).

## Layout

```text
apps/
├── api/src/
│   ├── catalog/    catalog-DB modules only (platform executor) —
│   │               incl. accounts/ (global login, platform sessions,
│   │               Account MFA/email/recovery, membership index,
│   │               select-tenant orchestration — adr/0008)
│   ├── shared/     infra + DB executors (the job runner, crypto,
│   │               providers, auth/scope machinery live here too)
│   ├── platform/   business-DB platform services (incl. workflows)
│   ├── studio/     configuration layer (declarative org customization)
│   ├── hrm/        core HR (employees, org, leave, attendance, documents)
│   ├── payroll/    engine + statutory pack loader
│   ├── bff/        ESS contract surface (spec 13) — thin
│   └── <future>/   expenses, recruitment… (siblings of hrm/)
├── web/            React+Vite SPA — consumes `ui`/`theme`/`contracts`
└── storybook/      design-system preview over `packages/ui` (spec 17)

packages/
├── sdk/            THE premium seam — today: three provider interfaces
│                   (kms/storage/av); the module-registration interface
│                   lands with its first consumer (`00` §6 D21)
├── contracts/      REST/BFF API types (spec 13 canon shapes)
├── types/          domain primitives — money, business dates, i18n,
│                   branded ids (02 §8 / 03 §10; P0-T10)
├── theme/          design tokens — colourmap.json + scheme-css Vite
│                   plugin (spec 17)
├── ui/             Radix+Tailwind primitives on theme tokens (17 §4)
├── studio-schemas/ declarative config-layer schemas
├── db/{catalog,business}/  Drizzle schema sets + the productized
│                           migration runner (db/business: migrate CLI,
│                           migrations/, compat/ — P1-T1)
└── packs/lk/       statutory packs — Phase-7 placeholder

tooling/
├── eslint/         AGENTS.md boundary rules as lint (api-boundaries.mjs)
│                   + lint self-test (fixtures/ + node --test)
├── tsconfig/       shared tsconfig bases
└── orm-spike/ + migration-spike/   Phase-0 prototypes — never
                                     imported by product code

docker-compose.yml            canonical self-host install (spec 14 §1)
apps/*/Dockerfile             production multi-stage images (api + web)
.github/workflows/ci.yml      pipeline, spec 08 §8 stage order
```

## Boundary rules (normative — violations are review blockers)

- `catalog/` accesses the catalog DB only — via the platform executor
  (no tenant context), never through `withTenant()`, never the
  `db/business` package
  *(lint: element matrix + `@myofficehrm/db-business` ban + the
  `withTenant()` clause via `importNames` bans on tenant-executor names)*
- `platform/`, `hrm/`, `payroll/`, `studio/` use the tenant-scoped executor
  from the `shared/` registry only — business-DB access goes through
  `withTenant()`; the raw pool is never exported to application buckets
  *(lint: element matrix — per-bucket allow-lists + `importNames`/specifier
  bans deny the raw-pool + factory names through allowed edges)*
- DB executors are implemented in `packages/db/{catalog,business}` with a
  structural asymmetry: `withTenant()` is constructed and exported by
  `shared/` for business code; the platform executor is constructed in
  `catalog/` from `db-catalog` and is never re-exported through `shared/`
  — no import path exists from business code to the platform executor or
  the raw pool (enforced by module existence, not convention)
  *(lint: `db-*` package bans + driver denylist + `importNames` bans on
  the platform-executor names, including `export … from` re-exports)*
- business code never imports a DB driver directly — `pg`/`postgres`/
  `drizzle-orm` & friends are denied to every element except `shared/`
  and the `db-*` packages (closed source set in
  `tooling/eslint/api-boundaries.mjs`; adding a driver requires updating
  it)
  *(lint: driver denylist)*
- `payroll/` never imports `hrm/` internals — inputs via published
  interfaces/outbox events (spec 05 §4)
  *(lint: element matrix — payroll's allow-list is `[payroll, shared]`)*
- `bff/` contains controllers + DTO mapping only; delegates to domain modules
  *(lint: element matrix for the import surface — bff may only reach
  `bff`/`shared`/domain; "controllers + DTO only" is content-level —
  review-only)*
- `studio/` stores declarative JSON only — no executable content (spec 00 §3)
  *(review-only — content-level, not expressible as an import boundary)*
- premium code never lives in this repo; registered via the `packages/sdk`
  seam — today the provider interfaces (kms/storage/av); the
  module-registration interface lands with its first consumer
  (versioned — breaking it is a major)
  *(lint: `myofficehrm-premium-*`/`@myofficehrm/premium-*` ban — the same
  policy also denies api→web)*
- `packages/types` never imports `packages/contracts` — the `Money` wire
  helpers live in `contracts` and convert to/from the domain type
  (`00` §6 D18); domain primitives do not know the wire
  *(lint: element matrix — `pkg-types` ↛ `@myofficehrm/contracts` +
  `pkg-contracts` relative escapes)*
- cross-domain reads go through contracts or events, never direct table access
  *(lint: element matrix — domain buckets cannot import each other; the
  "through contracts/events" semantics are review-only)*
- business-schema migrations are expand-contract only — a breaking
  business-schema migration is a defect (spec 14 §3 — instance-wide blast
  radius on the shared schema is real)
  *(review-only — a migration's breaking-ness is content, not imports)*
- no real personal data in seeds/fixtures — fictional demo data only
  (spec 10 §8 data policy)
  *(review-only — content policy, not an import boundary)*

Lint enforces the element/module matrix above plus **symbol-level
export bans** (`no-restricted-imports` `importNames` + seam-specifier
bans, wired in P1-T2 once the executor/pool export names stabilized):
the raw-pool registry, executor factories/providers, the
platform-executor family, tenant-executor internals (for `catalog/`),
and resolution internals (for domain buckets) are denied wherever a
matrix-allowed path could carry them — including `export … from`
re-exports and `import *` namespace escapes (the seam specifier itself
is banned outside its file scope). What stays importable is the
contract: `TENANT_EXECUTOR` + `TenantExecutor`/`BusinessTx` for DI and
tx typing, `TenantContext`/`TenantContextValue` for ambient context and
job re-establishment (adr/0004).

Lint coverage spans `apps/**/src/**` + `packages/**/src/**` — `tooling/`
stays uncovered: the spikes legitimately own DB drivers (that is what
they exist to measure). The self-test `tooling/eslint/boundaries.test.mjs`
proves every denied edge fires and every allowed edge stays silent
(`pnpm -F @myofficehrm/eslint-config test`; turbo `test` picks it up).

## Tenancy quick rules (shared business DB + RLS — `docs/adr/0007`)

- Server-side tenant resolution only — request → `Tenant` row →
  `tenant_id` context; never trust browser-supplied tenant IDs
  (spec 00 §3, 02 §4). Sources are host config (`TENANT_FIXED_ID`,
  `TENANT_HOST_MAP`) and the `tid` of a verified **tenant-audience**
  token minted by `POST /auth/select-tenant` after an authoritative
  membership check (`docs/adr/0008`); host and token must agree. Routes
  are tenant-scoped by default — only `@PlatformScope()` routes run
  without tenant context, and platform/tenant token audiences are never
  interchangeable
  *(runtime — enforced by executor construction + RLS, not lint)*
- Tenant context is transaction-scoped: `withTenant()` issues `SET LOCAL
  app.current_tenant_id` inside the transaction — never session-level
  `SET`, never `tenant_id` filtering as a substitute for RLS
  *(runtime — enforced by executor construction + RLS, not lint)*
- **Credentials belong to the global Account in catalog**
  (`platform_users` + `account_emails`/`account_tokens`/
  `mfa_recovery_codes`/`platform_sessions` — `docs/adr/0008`): password
  hashes, TOTP secrets, recovery codes, and refresh credentials are never
  written to business tables. **Tenant access is tenant-owned**:
  principals (`business.users`), RBAC, tenant sessions, the tenant
  `security_policies`, and audit live as rows in the shared business DB
  under RLS + `FORCE`. Catalog/platform tables are platform-global (no
  policy; `tenant_id` where present is a plain `Tenant` reference, never
  an isolation key) and never hold tenant authorization
  *(runtime — enforced by executor construction + RLS, not lint)*
- Every tenant-scoped business table carries the uniform audit tail
  `rowversion, created_by, created_at, updated_by, updated_at,
  deleted_by, deleted_at` (spec 03 §10 — new tables included). Every
  business actor column (the tail's `created_by`/`updated_by`/
  `deleted_by`, `actor_id`, `decided_by`, `published_by`, …) is a
  composite FK to a tenant principal — stamp the acting principal, or
  `SYSTEM_PRINCIPAL_ID` for system writes; never invent a uuid. Principals are never
  hard-deleted at runtime (`app_runtime` holds no DELETE on
  `business.users`); erasure anonymises them (`docs/adr/0009`)
  *(DB-enforced — FKs + grants; drift-audited)*
- Cross-store reads in the auth path go through ports implemented in
  `catalog/` (`TENANT_DIRECTORY`, `PLATFORM_SESSION_DIRECTORY`,
  `MEMBERSHIP_INDEX`) — `shared/` never imports the platform executor;
  `TENANT_EXECUTOR` routes by the tenant's `db_cluster_key`
  (`TenantDbResolver`, `docs/adr/0010`) behind the unchanged interface
  *(lint: element matrix + `importNames` bans)*
- Request-time entitlement checks read the tenant-scoped `TenantSetting`
  snapshot in the business DB, never catalog
  *(runtime — enforced by executor construction + RLS, not lint)*

## Contributor/agent quickstart

- **Bootstrap:** `pnpm install` → `pnpm turbo build typecheck lint` →
  `pnpm test` → `pnpm format:check` — the full gate every change must
  pass.
- **Design system:** changes to `packages/theme`, `packages/ui`,
  Storybook, or `apps/web` UI must follow `DESIGN.md` — its token,
  typography, layout, and component-anatomy rules are review guardrails.
- **Record concurrency (`02` §10.1):** an editable record registers a
  record type and saves through `RecordSaveService`; the web half is
  `useRecordEditor`. How-to with a full example:
  `docs/architecture/record-concurrency.md`. `shared/concurrency/` never
  names or imports a module, and its `contract/` folder imports only
  `contracts` and `types` *(test: `boundaries.spec.ts`)*.
- **DB-gated specs:** they skip without env vars, so root `pnpm test`
  never exercises them — when touching code-owned registry/nav data
  (`NAV_ROUTE_REGISTRY`, `BUILTIN_NAV`, widget/icon/scheme vocabularies),
  grep the `*.integration.spec.ts` files for affected keys and run the
  DB-gated suites explicitly (P4-T9's employee-route addition silently
  staled two P4-T8 expectations; caught only in P4-T10 review).
  Run them with the role-canonical URLs from `.env.example`
  (`app_runtime` for BUSINESS/CATALOG, `app_migration` for MIGRATION)
  — never as the superuser: postgres bypasses RLS, which breaks
  tenant-scoped fixture semantics (cross-tenant rows become visible,
  seeding guards misfire) and catalog-table ownership/erasure grants,
  producing deterministic FK/permission failures unrelated to the code
  under test. The database itself must also be bootstrapped + applied
  through those roles, or catalog tables end up owned by the superuser.
- **Runtime:** `cp .env.example .env` → `docker compose up --build` —
  api on `:3000` (`/health` returns the canon envelope), web on `:80`,
  postgres loopback-only on `127.0.0.1:5432`. The one-shot `migrate`
  service bootstraps + migrates the schema before the api starts.
- **Migration runner (`packages/db/business`):**
  `pnpm -F @myofficehrm/db-business migrate <bootstrap|apply|status|
  coverage|isolation|compat|drift>` — env-only connection strings
  (`MIGRATION_ADMIN_URL`, `MIGRATION_DATABASE_URL`,
  `BUSINESS_DATABASE_URL`; never exported to the api env — adr/0007
  cond 3). `drift` is the posture-audit seam the P1-T11 scheduler wraps.
- **Erasure manifest (`packages/db/business/src/erasure-manifest.ts`):**
  every new business/catalog table registers an `ERASURE_MANIFEST`
  entry (scope + deletion mode + FK position) or a documented
  exemption in the SAME change that migrates it — the manifest
  coverage test fails on an unregistered table. `dropTenantFixtures`,
  the owner-tier erasure engine (`erasure.ts`), and the `erase`
  operator path all consume it; `app_runtime` never runs erasure
  (`14` §5's credential rule). Subject erasure **anonymises** the
  `business.users` principal (never deletes it — actor FKs stay valid);
  Account erasure is a separate catalog path (`docs/adr/0008`/`0009`).
- **Spikes (`tooling/`):** `migration-spike` (single-DB runner proof) and
  `orm-spike` (ORM decision evidence — `adr/0003`) are Phase-0 prototypes;
  product code never imports them. Run them with
  `pnpm -F @myofficehrm/migration-spike spike <bootstrap|apply|provision|
  coverage|rls|compat>` / `pnpm -F @myofficehrm/orm-spike spike`.
- **Git:** `feature/*`, `bugfix/*`, `hotfix/*` branches off `development`
  only; `main` + `development` are PR-only — enforced server-side by
  GitHub branch rulesets. Never commit or push without explicit
  instruction.
- **Docs:** touched specs bump the header `version` + `last-updated`;
  every change gets a `CHANGELOG.md` row + a `docs/README.md` changelog
  row; backlog cards get an evidence block on completion.
