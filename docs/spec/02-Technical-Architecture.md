# myOfficeHRM — Technical Architecture

<!--
status: normative
version: 0.6
owner: product owner
depends-on: 00 (all F/D entries), 03 (catalog/business model), adr/0007
last-updated: 2026-11-24
-->

## 1. Architecture Principles

- Modular monolith first; explicit module boundaries
- API-first — including the public ESS contract (`13`)
- Strong relational data model (`03`)
- Configuration over hard-coded UI where appropriate (`04`)
- Server-side security (`07`)
- **Shared business DB + PostgreSQL RLS by design** (`00` F6, `adr/0007`) —
  isolation is infrastructural
- Domain events via transactional outbox (`00` D14)
- Automated tests; documentation as part of development

## 2. Technology Stack

**Backend** — **NestJS** (`00` F9): its module/guard/interceptor model maps
directly onto the architecture invariants — tenant context (middleware +
DI-scoped providers), permission guards, audit interceptors, module
boundaries as premium-gating seam (D3). Express was superseded — see `00`
superseded log.

- TypeScript throughout
- REST API + OpenAPI (`@nestjs/swagger` generation, contract-first for `13`)
- Application/service layer → repository/data-access layer → Drizzle →
  PostgreSQL
- Validation via DTO pipes (class-validator)
- AuthN/AuthZ as middleware + guards (`07`)

**ORM** — Drizzle (`00` F10, decided 2026-11-23 — `adr/0003`): one
`drizzle(pool)` over the shared pool; the business path is a
transaction-scoped executor that sets `SET LOCAL app.current_tenant_id`
inside `withTenant()`. Two schema sets: `catalog`, `business` (`03` §11).

**Frontend** — React + TypeScript + Vite + React Router (`00` F11);
Tailwind + Radix design tokens per D11 (`04`); generated OpenAPI client;
i18n.

**Database** — PostgreSQL. Catalog/platform tables + shared business DB —
one physical database is the default-compatible minimum (managed tiers
cap DBs per instance, free tier = 1); separate physical DBs are optional
topology, never required (`03`, `adr/0007`).

**Optional infrastructure** (self-hosted baseline = Postgres only, `14` §1):
Redis/Valkey (cache/queues when present) · S3-compatible storage via
`StorageProvider` (local disk default) · SMTP/provider email · WebSocket/SSE
later.

**Monorepo** — pnpm workspaces + Turborepo (`00` D9): `apps/api`,
`apps/web`, shared `packages/` — `sdk` (module interface + provider
interfaces; **versioned like `13`** — breaking changes are majors),
`contracts` (REST/BFF API types), `types` (domain primitives),
`db/{catalog,business}` (Drizzle schemas + migration-runner library),
`studio-schemas`, `packs/` (e.g. `packs/lk`). Types shared via generated
OpenAPI client — never hand-copied. Mobile app lives in a separate closed
repo (`00` F4).

`apps/api/src/` buckets: `catalog/` (catalog-DB modules only — constructs
the platform executor from `db-catalog`) · `shared/` (infra + module
registry + `withTenant()` executor construction) · `platform/` (business-DB
platform services) ·
`studio/` (config layer) · `hrm/` (core HR) · `payroll/` · `bff/` (thin `13`
surface) · future domains as siblings of `hrm/` — boundary rules in
AGENTS.md.

## 3. Logical Architecture

```text
React web / Mobile app / Third-party clients
   |                    |
   v                    v
Platform REST API    ESS/BFF API  (/bff/v1, D13 — module in the same
   |                    |          deployable, separately scalable later)
   +--------+-----------+
            v
Application / Service Layer   (Nest modules per domain)
            v
Tenant Resolution → `tenant_id` context
            v
Scoped executor (`withTenant`) over shared `drizzle(pool)`
            |                      \
            v                       v
     business data           catalog/platform data
     (RLS, tenant_id)        (platform executor — no tenant context)
```

Cross-cutting services (DI-provided, module-consumed):

- Authentication (per-tenant credentials — `00` F7)
- Authorization guards (RBAC + field groups — `07`)
- Tenant resolution & context (below)
- Validation, audit logging, notifications
- Entitlement service (below)
- Domain events / outbox dispatcher (below)
- Configuration service (tenant-scoped, cached)
- Observability (request IDs, metrics, `14` §6)

## 4. Tenancy Mechanics

- **Resolution**: request → tenant identity (SaaS subdomain / configured
  mapping / explicit tenant context) → `Tenant` row → `tenant_id` context.
  Never from browser-supplied IDs (`00` §3); no DB routing by default —
  one shared pool serves every tenant.
- **Two executor paths** (`adr/0007`): repositories receive only a
  tenant-scoped executor — `withTenant(tenantId, fn)` opens a transaction
  and issues `SET LOCAL app.current_tenant_id` (or `set_config(..., true)`)
  inside it. Catalog/platform data uses a separate **platform executor**
  that sets no tenant context — a tenant-scoped executor must never touch
  catalog tables (a policy on any platform table would silently zero its
  rows). The raw pool is never exported to application buckets. Executor
  homes are structural (AGENTS.md): `withTenant()` is constructed/exported
  by `shared/`; the platform executor is constructed in `catalog/` from
  `db-catalog` and never re-exported through `shared/` — business code has
  no import path to it or to a DB driver (lint-enforced driver denylist).
- **RLS enforcement** (`03` §11): every tenant-scoped table carries
  `ENABLE` + `FORCE ROW LEVEL SECURITY`; the runtime app role is
  `NOSUPERUSER NOBYPASSRLS` and is never the migration/owner role.
- **Pool**: one shared pool per deployment — sizing per `14`; no
  per-tenant pools to govern.
- **Migrations**: catalog + business schemas migrate once per deployment
  on a single shared schema (`03` §11, `14` §3) — expand-contract only;
  instance-wide blast radius.
- **Provisioning**: `INSERT tenants` + tenant-scoped seed + retryable
  external side effects (`03` §11) — never creates databases.
- Isolation failure mode narrows to *this* resolution + executor path —
  it is the most audited, most tested code in the system (`08`).

## 5. Backend Modules

Core: Authentication · Tenancy/catalog · Users · Roles · Permissions ·
Employees · Organisation (entities, departments, positions, grades,
locations, cost centers) · Documents · Leave · Attendance · Payroll
(`15`) · Notifications · Audit · Configuration · Reporting · Workflows ·
Files · Imports · Integrations/providers

Premium: private packages (`myofficehrm-premium`, `00` D3/D17) — **no `ee/`
folder in the public repo**. The module registry in `shared/` loads
installed modules when entitled; the interface lives in `packages/sdk`
(`00` D3, `12` §4).

## 6. Entitlement Service

Platform primitive (`00` D4), Phase-1–adjacent, not a bolt-on:

- Reads: SaaS → catalog `Entitlement`; self-hosted → signed license token.
- Writes a cached feature snapshot into the tenant-scoped `TenantSetting`
  row in the business DB — request-time checks never touch catalog.
- Consumed by: premium module registration, feature guards, usage-limit
  checks, push-relay authorization, mobile app license (D5).

## 7. Domain Events & Outbox

Transactional outbox (`00` D14): every meaningful state change writes
`OutboxEvent` in the same transaction; an in-process dispatcher drains it now
(queue provider later); feeds notifications, audit enrichment, webhooks,
and the metering pipeline (`14` §4). Cross-module communication flows
through events + public module interfaces — cross-module table reads are a
review violation (`05` §4).

## 8. Time, Locale & Money Foundation

Phase-0 utilities, not per-module improvisation:

- All timestamps `timestamptz`; business dates carry owner timezone
  (Location/LegalEntity.timezone — `03` §10). Attendance/leave/payroll are
  timezone-sensitive by nature.
- Money: integer minor units + `currencyCode` always together —
  `amountMinor`/`currencyCode` (columns `03` §10, wire `13` §5, `00`
  §6 D18); rounding/conversion rules per `15` §1.
- i18n service: translations, date/number/currency formatting, RTL-ready.

## 9. Caching

- Tenant-scoped config cache (definitions are hot reads) with
  invalidation-on-write.
- Capability/entitlement snapshots cached per `TenantSetting`.
- Cache keys always tenant-prefixed — all tenants share one schema and one
  cache, so key-space isolation is mandatory, not hygiene.

## 10. API Conventions

Platform REST API (admin/config/reporting) and ESS/BFF contract (`13`) share
canon: consistent error envelope · cursor pagination · idempotency keys on
mutations · request IDs · rate-limit headers · server-side authorization on
every protected operation · OpenAPI documentation. Shared primitive wire
shapes are decided once (`00` §6 D18): `Money` serializes as
`{ "amountMinor": "<int-string>", "currencyCode": "<ISO-4217>" }` —
`13` §5 is the canonical definition, `packages/contracts` enforces it.

## 11. Frontend Structure

```text
src/
  app/  routes/  layouts/  components/  features/
  services/  hooks/  theme/  config/  i18n/  types/
```

Design tokens (D11) map to `ThemeToken` entities — theme builder changes
tokens, not components (`04` §7).

`services/` owns the api client — canon envelope + `X-Request-Id` + error
mapping (§10/`13` §5), the D7 cookie+CSRF auth flow (`13` §4), and
single-flight session refresh. The transport calls the api same-origin at
`/api` — the serving tier proxies it (`14` §1, `00` §6 D19).

## 12. Deployment

Per `14`: docker-compose canonical self-host · SaaS cluster · dedicated
instance — one code path. BFF deploys embedded by default (D13), separable
for SaaS edge scaling.

## 13. Microservice Readiness

Module→table ownership is documented (`03` splits, this doc's module list);
events decouple modules async; the BFF is already a separately deployable
boundary. Services split only on proven need (`00` non-negotiable).
