# myOfficeHRM & Payroll

An open-source HR platform that can be configured to fit different
organisations without changing the core source code.

> **Status:** early development — Phase 0 (foundation). Not yet usable.
> Releases, screenshots, and demo credentials land at the first usable
> release.

Open-core: the core is open source under AGPL-3.0 (+ CLA); commercial
premium modules ship as private packages (`myofficehrm-premium`) under
commercial terms.

## Features (V1 scope)

Employees & lifecycle · org structure (entities/departments/positions/
locations) · leave management · documents · custom fields, forms, layouts,
dashboards & themes (declarative configuration, never code injection) ·
approval workflows · ESS portal · reporting · multi-tenant
(shared schema + PostgreSQL RLS, one code path, deployment-level
isolation tiers for self-hosted / SaaS / dedicated)

## Stack

NestJS · React + Vite · TypeScript · PostgreSQL (catalog/platform data +
shared business DB with RLS — one physical DB suffices) · pnpm +
Turborepo monorepo · Tailwind + Radix design system

## Quick start

_TODO — Phase 0 in progress._ Dev target: `docker compose up` (api + web +
postgres). Contributors: see `CONTRIBUTING.md` and `docs/spec/10` §7.

## Editions

- **Community** — free, AGPL-3.0. A ~30-person organisation can run real
  HR end-to-end on the free edition alone.
- **Premium** — private `myofficehrm-premium` packages (mobile app,
  statutory packs, SSO/SCIM, advanced reporting/analytics…), gated by
  entitlement. See `docs/spec/12-Commercial-Model.md`.

## Documentation

The spec canon lives in `docs/` and versions with code:

- `docs/spec/00-Vision-and-Constitution.md` — **read first**: constitution,
  non-negotiables, and the live decision log
- `docs/spec/` — normative specs 00–17 (+ `spec/modules/` detail specs)
- `docs/adr/` — architecture decision records
- `docs/roadmap/` — development roadmap & phase backlogs
- `docs/reviews/` — dated architecture review records

## Contributing

See `CONTRIBUTING.md`. Every external PR must sign the CLA (bot-enforced
from publication) — the commercial dual-license model depends on it.

## License

Core: **AGPL-3.0** (LICENSE file ships at public release — no temporary
licenses, per `docs/spec/10` §5). Premium modules: commercial terms via the
private `myofficehrm-premium` packages. The `myOfficeHRM` marks are covered
by `TRADEMARK.md`.
