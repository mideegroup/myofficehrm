# Changelog

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning follows SemVer once tagged releases begin.

## [Unreleased]

### Added

- Repository bootstrap: spec canon under `docs/` (specs, ADRs, roadmap,
  reviews), agent rules (`AGENTS.md`), brand assets, and governance files.

### Changed

- **F10 decided — ORM = Drizzle** (`docs/adr/0003-orm-selection.md`,
  2026-11-23). P0-T6 spike measured Prisma-client-per-tenant vs
  Drizzle-pool-per-tenant on the five roadmap §4 metrics across 200
  template-cloned tenant DBs: footprint/connection parity (Prisma 7's
  engine-free client removed the historical overhead objection), warm-pool
  p95 ~1.7× in Drizzle's favour, and Prisma's native `migrate deploy`
  shown unsuited to the mandated `Tenant.schemaVersion`-keyed,
  resumable fan-out runner (~7× slower per DB; P3005 on non-empty DBs;
  `migrate resolve` ceremony on mid-apply kill). Normative references
  moved Prisma → Drizzle (`03` §11, `02` §2, `AGENTS.md`, `08`/`09`/`14`);
  spec 03 renamed to `03-Database-and-Data-Access-Design.md`. Spike
  harness committed at `tooling/orm-spike/` (ORM deps isolated there;
  scratch artifacts gitignored).
- **F6 revised — shared business DB + PostgreSQL RLS**
  (`docs/adr/0007-tenant-data-placement.md`, 2026-11-23). Canon revision
  superseding DB-per-tenant as the default tenant-data placement
  (managed-Postgres DB-per-instance caps incl. free-tier 1 DB;
  instance-scoped PITR; fleet machinery cost) — **not a revert** of the
  original shared-schema supersession: mandatory RLS + `FORCE`, runtime/
  migration role separation, single `withTenant()` scoped-executor data
  path + platform executor, per-tenant DEK crypto-isolation,
  deployment-level isolation tiers, and CI/nightly `pg_policies` audit are
  the new defensibility conditions. ADR 0001 → partially superseded;
  ADR 0002 → amended; `00` §6 F6/F7/F13/F14 revised; docs/specs/roadmap/
  `AGENTS.md` swept; `packages/db/tenant` → `packages/db/business`,
  `TENANT_DATABASE_URL` → `BUSINESS_DATABASE_URL`. Executor homes are
  structural: `withTenant()` in `shared/`, platform executor in
  `catalog/` (never re-exported) — DB-driver imports denied to every api
  element except `shared/` via a closed source set in
  `api-boundaries.mjs`. ADR 0003/T6 stands as valid ORM evidence — its
  DB-per-tenant framing is dated context. Recorded capability
  regression: per-tenant ops are scoped row export/delete/crypto-shred,
  not drop-database.
