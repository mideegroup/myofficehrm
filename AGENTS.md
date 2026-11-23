# AGENTS.md — myOfficeHRM & Payroll

Open-core HRM/payroll platform. Vendor: MiDee Group Pvt Ltd. License: AGPL-3.0 +
CLA; premium modules ship as private packages under commercial terms.

**Read first:** `docs/spec/00-Vision-and-Constitution.md` — the constitution
(non-negotiables, permanent non-goals) and the decision log every other doc
defers to. Specs live in `docs/spec/` (numbered 00–17; `11` was
absorbed into `00`).

## Layout

```text
apps/api/src/
├── catalog/      catalog-DB modules only (platform executor)
├── shared/       infra + module registry/loader + DB executors
├── platform/     business-DB platform services (incl. workflows)
├── studio/       configuration layer (declarative org customization)
├── hrm/          core HR (employees, org, leave, attendance, documents)
├── payroll/      engine + statutory pack loader
├── bff/          ESS contract surface (spec 13) — thin
└── <future>/     expenses, recruitment… (siblings of hrm/)

packages/
├── sdk/          module interface + provider interfaces — THE premium seam
│                 (versioned like spec 13; breaking changes are majors)
├── contracts/    REST/BFF API types (spec 13 canon shapes)
├── types/        shared domain primitives
├── db/{catalog,business}/ Drizzle schemas + migration-runner library
├── studio-schemas/        declarative config-layer schemas
└── packs/        statutory packs (e.g. packs/lk)
```

## Boundary rules (normative — violations are review blockers)

- `catalog/` accesses the catalog DB only — via the platform executor
  (no tenant context), never through `withTenant()`, never the
  `db/business` package
- `platform/`, `hrm/`, `payroll/`, `studio/` use the tenant-scoped executor
  from the `shared/` registry only — business-DB access goes through
  `withTenant()`; the raw pool is never exported to application buckets
- DB executors are implemented in `packages/db/{catalog,business}` with a
  structural asymmetry: `withTenant()` is constructed and exported by
  `shared/` for business code; the platform executor is constructed in
  `catalog/` from `db-catalog` and is never re-exported through `shared/`
  — no import path exists from business code to the platform executor or
  the raw pool (enforced by module existence, not convention)
- business code never imports a DB driver directly — `pg`/`postgres`/
  `drizzle-orm` & friends are denied to every bucket except `shared/`
  (closed source set in `tooling/eslint/api-boundaries.mjs`; adding a
  driver requires updating it)
- `payroll/` never imports `hrm/` internals — inputs via published
  interfaces/outbox events (spec 05 §4)
- `bff/` contains controllers + DTO mapping only; delegates to domain modules
- `studio/` stores declarative JSON only — no executable content (spec 00 §3)
- premium code never lives in this repo; registered via the `packages/sdk`
  module interface (versioned — breaking it is a major)
- cross-domain reads go through contracts or events, never direct table access
- business-schema migrations are expand-contract only — a breaking
  business-schema migration is a defect (spec 14 §3 — instance-wide blast
  radius on the shared schema is real)
- no real personal data in seeds/fixtures — fictional demo data only
  (spec 10 §8 data policy)

Lint enforces the element/module matrix above — it cannot see export
names. Symbol-level export granularity (shared/ exporting `withTenant`
but not `platformExecutor`) is not expressible by
`eslint-plugin-boundaries`. This is a known gap against "isolation is
infrastructural, never convention"; it is accepted only because the
structural rule above reduces the review surface to near-zero. When
executor/pool export names stabilize post-Phase-1, add
`no-restricted-imports` `importNames` bans.

## Tenancy quick rules (shared business DB + RLS — `docs/adr/0007`)

- Server-side tenant resolution only — request → `Tenant` row →
  `tenant_id` context; never trust browser-supplied tenant IDs
  (spec 00 §3, 02 §4)
- Tenant context is transaction-scoped: `withTenant()` issues `SET LOCAL
  app.current_tenant_id` inside the transaction — never session-level
  `SET`, never `tenant_id` filtering as a substitute for RLS
- Users, sessions, refresh tokens, audit — everything tenant-scoped lives
  as rows in the shared business DB under RLS + `FORCE`; catalog/platform
  tables are platform-global (no policy; `tenant_id` where present is a
  plain `Tenant` reference, never an isolation key)
- Request-time entitlement checks read the tenant-scoped `TenantSetting`
  snapshot in the business DB, never catalog
