# myOfficeHRM — Technical Architecture

<!--
status: normative
version: 0.3
owner: product owner
depends-on: 00 (all F/D entries), 03 (two-DB model)
last-updated: 2026-11-23
-->

## 1. Architecture Principles

- Modular monolith first; explicit module boundaries
- API-first — including the public ESS contract (`13`)
- Strong relational data model (`03`)
- Configuration over hard-coded UI where appropriate (`04`)
- Server-side security (`07`)
- **DB-per-tenant by design** (`00` F6) — isolation is infrastructural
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

**ORM** — Drizzle (`00` F10, decided 2026-11-23 — `adr/0003`): tenant
path is one `pg.Pool` per tenant DB behind the registry; plain-SQL
migration steps feed the bespoke fan-out runner. Two schemas:
`catalog`, `tenant` (`03` §11).

**Frontend** — React + TypeScript + Vite + React Router (`00` F11);
Tailwind + Radix design tokens per D11 (`04`); generated OpenAPI client;
i18n.

**Database** — PostgreSQL. Catalog DB + N tenant DBs (`03`).

**Optional infrastructure** (self-hosted baseline = Postgres only, `14` §1):
Redis/Valkey (cache/queues when present) · S3-compatible storage via
`StorageProvider` (local disk default) · SMTP/provider email · WebSocket/SSE
later.

**Monorepo** — pnpm workspaces + Turborepo (`00` D9): `apps/api`,
`apps/web`, shared `packages/` — `sdk` (module interface + provider
interfaces; **versioned like `13`** — breaking changes are majors),
`contracts` (REST/BFF API types), `types` (domain primitives),
`db/{catalog,tenant}` (Drizzle schemas + migration-runner library),
`studio-schemas`, `packs/` (e.g. `packs/lk`). Types shared via generated
OpenAPI client — never hand-copied. Mobile app lives in a separate closed
repo (`00` F4).

`apps/api/src/` buckets: `catalog/` (catalog-DB modules only) · `shared/`
(infra + module registry) · `platform/` (tenant-DB platform services) ·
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
Tenant Resolution → tenant-client registry (Drizzle pool per tenant DB)
            v
┌───────────┴────────────┐
catalog DB          tenant DBs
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
  mapping / explicit tenant context) → `Tenant` row → tenant-DB connection.
  Never from browser-supplied IDs (`00` §3).
- **Client registry**: Drizzle `pg.Pool` per tenant DB, created at
  resolution, cached, pooled, LRU-evictable; pool ceilings + PgBouncer
  planning for SaaS (`14`).
- **Migrations**: catalog once; tenant schema fans out via the migration
  runner (`03` §11, `14` §3) — expand-contract only.
- **Provisioning**: template-DB clone + drift migrations (`03` §11).
- Isolation failure mode narrows to *this* resolution path — it is the most
  audited, most tested code in the system (`08`).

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
- Writes a cached feature snapshot into tenant `TenantSetting` — request-time
  checks never touch catalog.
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
- Money: `amount` + `currencyCode` always together; rounding/conversion
  rules per `15` §1.
- i18n service: translations, date/number/currency formatting, RTL-ready.

## 9. Caching

- Tenant-scoped config cache (definitions are hot reads) with
  invalidation-on-write.
- Capability/entitlement snapshots cached per `TenantSetting`.
- Cache keys always tenant-prefixed even though DBs are separate — defense
  in depth against shared-cache leaks.

## 10. API Conventions

Platform REST API (admin/config/reporting) and ESS/BFF contract (`13`) share
canon: consistent error envelope · cursor pagination · idempotency keys on
mutations · request IDs · rate-limit headers · server-side authorization on
every protected operation · OpenAPI documentation.

## 11. Frontend Structure

```text
src/
  app/  routes/  layouts/  components/  features/
  services/  hooks/  theme/  config/  i18n/  types/
```

Design tokens (D11) map to `ThemeToken` entities — theme builder changes
tokens, not components (`04` §7).

## 12. Deployment

Per `14`: docker-compose canonical self-host · SaaS cluster · dedicated
instance — one code path. BFF deploys embedded by default (D13), separable
for SaaS edge scaling.

## 13. Microservice Readiness

Module→table ownership is documented (`03` splits, this doc's module list);
events decouple modules async; the BFF is already a separately deployable
boundary. Services split only on proven need (`00` non-negotiable).
