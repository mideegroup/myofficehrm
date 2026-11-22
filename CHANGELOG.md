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
