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
├── catalog/      catalog-DB modules only
├── shared/       infra + module registry/loader
├── platform/     tenant-DB platform services (incl. workflows)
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
├── db/{catalog,tenant}/   Prisma schemas + migration-runner library
├── studio-schemas/        declarative config-layer schemas
└── packs/        statutory packs (e.g. packs/lk)
```

## Boundary rules (normative — violations are review blockers)

- `catalog/` imports only the catalog PrismaClient; never the tenant client
- `platform/`, `hrm/`, `payroll/`, `studio/` use the tenant client from the
  `shared/` registry only
- `payroll/` never imports `hrm/` internals — inputs via published
  interfaces/outbox events (spec 05 §4)
- `bff/` contains controllers + DTO mapping only; delegates to domain modules
- `studio/` stores declarative JSON only — no executable content (spec 00 §3)
- premium code never lives in this repo; registered via the `packages/sdk`
  module interface (versioned — breaking it is a major)
- cross-domain reads go through contracts or events, never direct table access
- tenant schema migrations are expand-contract only — a breaking tenant
  migration is a defect (spec 14 §3 fan-out window is real)
- no real personal data in seeds/fixtures — fictional demo data only
  (spec 10 §8 data policy)

## Tenancy quick rules

- Server-side tenant resolution only — never trust browser-supplied tenant
  IDs (spec 00 §3, 02 §4)
- Tenant DBs are self-contained: users, sessions, refresh tokens, audit —
  everything lives tenant-side so backup/export/delete is per-DB
- Request-time entitlement checks read `TenantSetting` snapshot, never catalog
