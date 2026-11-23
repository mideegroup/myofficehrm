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

## Quick start — self-host / dev

The repo's `docker-compose.yml` is the canonical self-host install shape
(spec `14` §1: one compose file + Postgres, nothing else) — and the dev
environment is the same file.

```bash
cp .env.example .env       # dev-safe defaults — set real values for real use
docker compose up --build  # builds api + web images, starts postgres
```

Then:

- **web** — http://localhost (nginx on `:80`; if it's taken, change the
  left side of `web.ports`, e.g. `"8080:80"`)
- **api** — http://localhost:3000 (`/health` returns the canon envelope)
- **postgres** — `127.0.0.1:5432`, loopback-only — host-run dev tooling
  (`pnpm dev` api, `psql`) reaches it there; in-compose, the api uses
  the `postgres` service DNS name. (The migration spike defaults to its
  own `:55434` scratch instance — its `SPIKE_*_URL`s don't point at this
  postgres, which is unbootstrapped anyway; Phase 1 wires it.)

**Phase-0 state, honestly:** `docker compose up` today serves the api +
web skeletons against a fresh, empty `myofficehrm` database — no
`catalog`/`business` schemas, no `app_migration`/`app_runtime` roles, no
tenants yet. Phase 1 runs bootstrap (roles/schemas/ledger —
`docs/architecture/migration-runner.md` D3), the productized migration
runner, and first-tenant provisioning against this exact compose file;
nothing here changes when that lands. `VITE_API_URL` is baked into the
web image at build time — a remote-api deployment rebuilds the image
with it set until Phase-1 runtime config lands.

Contributors: see `CONTRIBUTING.md` and `docs/spec/10` §7.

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
