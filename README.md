# myOfficeHRM & payroll <small><small><small><small><small><small>by MiDee</small></small></small></small></small></small>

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
  (`pnpm dev` api, `psql`, the `pnpm -F @myofficehrm/db-business migrate`
  CLI) reaches it there; in-compose, services use the `postgres` service
  DNS name. (The Phase-0 migration spike defaults to its own `:55434`
  scratch instance — it stays runnable as the dated proof, not the
  install path.)

**State, honestly:** `docker compose up` brings up postgres, runs the
one-shot `migrate` service (bootstrap — roles/`catalog`+`business`
schemas/ledger, `docs/architecture/migration-runner.md` D3 — then the
full migration apply), then serves the api + web over the migrated
schema. The api is a working product surface, not a skeleton —
auth/MFA, tenant provisioning (`POST /api/setup/provision`), employee + org
management, documents, sensitive records, the tenant-scoped job
runner, and the `/bff/v1/` ESS subset all ship. Web talks to the api
same-origin through the `/api/` reverse proxy (`00` §6 D19 — the
bundle carries no api URL; `VITE_API_URL` remains an optional
bundle-baked escape hatch for a deliberately cross-origin browser
client, which no shipped deployment uses).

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

See `CONTRIBUTING.md`. Every external PR must sign the CLA (`CLA.md`,
bot-enforced) — the commercial dual-license model depends on it.

## License

Core: **AGPL-3.0** — see `LICENSE` (per `docs/spec/10` §5) — plus the
attribution-preservation term in `NOTICE` (AGPL §7(b)). Premium
modules: commercial terms via the private `myofficehrm-premium` packages.
The `myOfficeHRM` marks are covered by `TRADEMARK.md`.
