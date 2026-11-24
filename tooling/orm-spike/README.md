# ORM Spike (P0-T6 → `docs/adr/0003-orm-selection.md`)

Measurement harness for F10: **Prisma-client-per-tenant vs
Drizzle-pool-per-tenant** for DB-per-tenant (roadmap §4). Scratch code —
it is never imported by product packages and its ORM deps live here only.

## What it measures

The five metrics with provisional pass bars from `development-roadmap.md`
§4, exercised through a shared tenant-registry + `EmployeeRepository`
abstraction (roadmap §5 shape):

| Suite | Command | What it does |
|---|---|---|
| footprint | `pnpm spike footprint` | RSS delta + `pg_stat_activity` count at 10/50/200 registered clients, plus release behaviour on `closeAll()` |
| latency | `pnpm spike latency` | cold-start (first call per client) and warm p50/p95 on `listWithFieldGroup` (grant check + employee↔department join) across 50 tenants |
| migrate | `pnpm spike migrate` | expand-contract fan-out (5 steps, roadmap §6 runner) at N=10 and N=50 for drizzle-runner, prisma-runner (`$executeRawUnsafe`), and `prisma migrate deploy` shell-out |
| resume | `pnpm spike resume` | kills the fan-out mid-transaction (child process `exit(3)` / killed `migrate deploy`), resumes, verifies `schemaVersion` converges with no partial apply |
| exhaustion | `pnpm spike exhaustion` | 40 concurrent repo calls through `pool max=2` + a 10-tenant × 8-call fan; asserts queueing, no crashes, no cross-tenant bleed (rows stamped per-DB) |

Methodology: 3 reps per suite, candidate order alternates per rep
(prisma→drizzle / drizzle→prisma / prisma→drizzle; runners rotate the
same way), warmups excluded (cold numbers reported separately), median +
spread reported; the raw per-rep JSON is written to `results/`
(gitignored) and summarised in the ADR appendix.

## Postgres setup

Any throwaway Postgres ≥16 with `max_connections` raised (200 tenant
DBs need head-room) works. Two supported paths:

**A. Docker Compose** — `docker compose -f docker-compose.yml up -d` in
this directory (postgres:18, port 55433, tmpfs storage, `max_connections=600`).

**B. Local server binaries, no Docker** (used for the recorded run):
```bash
initdb -D .scratch/pgdata -U postgres --auth=trust
pg_ctl -D .scratch/pgdata -l .scratch/pg.log \
  -o "-p 55433 -c listen_addresses=127.0.0.1 -c max_connections=600" start
# stop when done: pg_ctl -D .scratch/pgdata stop
```

## Env

```bash
cp .env.example .env
# SPIKE_ADMIN_URL       admin/catalog connection (provisioning DDL)
# SPIKE_TENANT_URL_BASE tenant DBs hang off this base URL
```

Connection strings only via env; the scratch instance uses local trust
auth — no credentials exist to commit.

## Run

```bash
pnpm install                    # workspace root
pnpm -F @myofficehrm/orm-spike spike:generate   # prisma codegen → src/generated (gitignored)
# Inside turbo, generate is a shared task orm-spike#spike:generate that
# build + typecheck depend on (P1-T11 — the inline `prisma generate`
# each script used to run could wipe src/generated mid-tsc under
# concurrency). `pnpm -F` scripts run OUTSIDE turbo and no longer
# generate — run spike:generate explicitly first, as above.
pnpm -F @myofficehrm/orm-spike spike provision  # templates + catalog + 200 tenant clones (CREATE DATABASE … WITH TEMPLATE)
pnpm -F @myofficehrm/orm-spike spike all        # or a single suite name
pnpm -F @myofficehrm/orm-spike spike teardown   # drop all spike_* DBs
```

Versions measured: `prisma`/`@prisma/client`/`@prisma/adapter-pg` 7.10.1
(engine-free client + `pg` driver adapter — the current stable major;
`latest` dist-tag was an 8.0 RC at spike time), `drizzle-orm` 0.45.4,
`pg` 8.23.1.

## Layout

- `src/tenant-ddl.ts` — throwaway tenant DDL + the 5 expand-contract
  migration steps (source of truth; `prisma/migrations/` mirrors it for
  the deploy path)
- `src/registry.ts` — `TenantClient` interface, LRU `TenantRegistry`,
  both candidate implementations
- `src/migrate.ts` — `Tenant.schemaVersion`-keyed fan-out runner +
  `migrate deploy` shell-out + convergence checks
- `src/metrics.ts` — the five suites
- `src/admin.ts` — template provisioning (`CREATE DATABASE … WITH
  TEMPLATE`), scratch catalog, `pg_stat_activity` counting
- `results/` — benchmark JSON (gitignored); `.scratch/` — local pgdata
