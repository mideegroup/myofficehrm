# 0003 — ORM Selection: Drizzle

<!--
status: accepted
decides: 00 §6 F10
spec-of-record: 03 (data model), 02 §2 (stack), 14 §3 (fan-out)
date: 2026-11-23
-->

> **Supersession note (ADR 0007):** the forward-looking architecture
> prose below — a per-tenant pool registry keyed on tenant databases,
> migrations fanning out across a fleet keyed on `Tenant.schemaVersion`
> — predates `adr/0007` (one shared business DB + PostgreSQL RLS). Under
> 0007 there is a single business schema at one coordinated version and
> no fan-out; the runner model lives in
> `docs/architecture/migration-runner.md`. The measurements and the
> Drizzle choice stand unchanged.

## Context

F10 was the last provisional row blocking Phase 1: DB-per-tenant (F6)
means the hot path is one client per tenant DB, held in a registry keyed
on the resolved tenant (02 §4), and migrations fan out across the fleet
keyed on `Tenant.schemaVersion` — a bespoke, resumable, expand-contract
runner either way (roadmap §4/§6, 14 §3). The question was whether
Prisma-client-per-tenant or Drizzle-pool-per-tenant is the better
substrate. The roadmap seeded Drizzle as the leading candidate and
required a measured spike (`tooling/orm-spike`) on five metrics with
provisional pass bars. Raw per-rep numbers are in Appendix A.

Measured versions: `prisma`/`@prisma/client`/`@prisma/adapter-pg`
7.10.1 (current stable major — engine-free client over the `pg` driver;
the `latest` dist-tag pointed at an 8.0 RC), `drizzle-orm` 0.45.4,
`pg` 8.23.1, PostgreSQL 18.6.

### Environment / bounds

Windows 11 Pro, i7-8700 (12 cores), 16 GB RAM, Node 22.18, scratch
Postgres 18.6 instance (`initdb`, defaults except `max_connections=600`
— required to run 200 tenant DBs). 200 provisioned tenant DBs cloned
from a migrated+seeded template via `CREATE DATABASE … WITH TEMPLATE`
(03 §11); 200 employees / 5 departments / 5 grants per tenant.
Methodology: 3 reps per suite, alternating candidate order, warmup
excluded, cold vs warm reported separately, median + spread. Local
single-host Postgres — absolute latencies are dev-box numbers; the
*relative* candidate comparison is the evidence.

## Decision

**Drizzle for both catalog and tenant schemas.** `packages/db/` gets
`drizzle-orm` + `pg`; tenant clients are `pg.Pool`s held in the
`shared/` registry with the LRU/cap mechanics validated by the spike.
`Prisma` is not adopted anywhere in product code.

## Options considered

- **Drizzle-pool-per-tenant — chosen.** Passed every bar: ~1
  connection per tenant within pool caps, warm p95 ~1.7× faster than
  Prisma, plain-SQL steps drop straight into the bespoke fan-out runner
  (~0.31–0.42 s/DB, linear), clean kill-and-resume, queued exhaustion
  with zero cross-tenant bleed. Schema-as-TS with no codegen step.
- **Prisma-client-per-tenant — rejected.** The historical objection
  (engine-per-client overhead) is **dissolved, not confirmed**: Prisma
  7's engine-free client (`@prisma/adapter-pg`, pg.Pool underneath)
  shows ~1 conn/tenant and ~0.2 MB/client heap — parity with Drizzle.
  It loses on the two axes the architecture actually stresses:
  warm-call p95 ~1.7× slower (2.2–2.5 ms vs 1.3–1.5 ms — outside the
  ±10% parity bar, though both are small in absolute terms), and its
  native migration path does not fit the mandated runner at all (below).
- **Prisma with compensations — rejected (documented fallback per
  roadmap §4).** The compensation set was sized for engine-era Prisma:
  connection caps, client LRU, PgBouncer. Footprint compensation is no
  longer needed; the migration gap cannot be compensated away (below).
  If Phase 1 hits a real Drizzle blocker, fall back per roadmap §4.

## Consequences

- **The migration runner is bespoke — and Prisma buys nothing for it.**
  The architecture mandates sequential, resumable, expand-contract
  fan-out keyed on `Tenant.schemaVersion` (14 §3). Measured: the same
  bespoke runner costs ~0.3 s/DB over either driver's connection.
  Prisma's own `migrate deploy` is a CLI shell-out per tenant at
  ~2.07 s/DB (~7× slower — ~112 s vs ~16 s for N=50) and **cannot be
  the mechanism**: it refuses (P3005) on any non-empty database, so it
  cannot share a tenant DB with runner bookkeeping, and a mid-apply
  kill leaves a failed-migration row requiring `migrate resolve`
  before resume. A Prisma choice would still require the bespoke
  runner — via `migrate diff` + custom applier — rebuilding what
  Drizzle already gives for free.
- **Connection budgeting is a fleet problem, not an ORM problem.** Both
  candidates hold ~1 conn/tenant warm; at SaaS scale that is still
  N conns for N tenants — pool caps + registry LRU + PgBouncer remain
  Phase-1/SaaS sizing work regardless of ORM (14 §1/§3). The spike's
  `TenantRegistry` LRU + `pool.max` pattern is the Phase-1 seed.
- **DX trade accepted.** Team familiarity and Prisma's polished
  migrate/dev tooling are foregone; plain-SQL steps + the bespoke
  runner replace them. Schema-as-TS (agents/reviewers read diffs
  directly) partially offsets (01 §2).
- **arm64/binaryTargets concern (14 §7) dissolved** — neither candidate
  ships runtime engine binaries on this path.
- **Follow-on wording updates (this ADR lands them):** 00 §6 F10 →
  decided/Drizzle; 03 title/§11 + 02 §2 + AGENTS.md + 08 §2 + 09 §2/§3 +
  14 §7 Prisma references → Drizzle; spec 03 file renamed to match its
  title. Roadmap §4 and the P0-T6 card remain as the spike's record.

## Appendix A — measurements (medians of 3 reps; spread in brackets)

### A1. Footprint — RSS/heap + open connections (pg_stat_activity)

Connections per registered client (1 warm query each):

| N | Drizzle conns | Prisma conns |
|---|---|---|
| 10 | 10 (1.00/tenant) | 10 (1.00/tenant) |
| 50 | 50 (1.00/tenant) | 50 (1.00/tenant) |
| 200 | 155–192 (0.78–0.96/tenant) | 169–185 (0.85–0.93/tenant) |

RSS/heap delta is GC-noise-dominated on this host (several negative
samples); heap delta at N=200 is the stable signal: **Prisma ~39 MB
(~0.19 MB/client) vs Drizzle ~4–8 MB (~0.02–0.04 MB/client)** — modest
either way; `closeAll()` releases within ~13 ms both sides.
**Bar: no pathological growth, within pool cap — pass both.**

### A2. p95 latency — `listWithFieldGroup` (grant check + employee↔dept join)

Through the registry, 50 tenants, 400 warm calls/rep:

| | Drizzle p95 | Prisma p95 |
|---|---|---|
| warm | **1.31–1.49 ms** | **2.16–2.57 ms** |
| cold (first call/client) | 131–140 ms | 140–167 ms |

**Bar: parity ±10% — not met; Prisma warm p95 is ~1.7× Drizzle's**
(medians 1.2–1.4 ms vs 0.8–0.9 ms). Cold-start is parity — pool
connection setup dominates both.

### A3. Migration apply time — full 5-step tenant schema per DB

| runner | per-DB median N=10 | per-DB median N=50 | N=50 total |
|---|---|---|---|
| drizzle-runner | 277–421 ms | 306–373 ms | 15.6–21.1 s |
| prisma-runner (`$executeRawUnsafe`) | 210–469 ms | 309–403 ms | 15.5–20.2 s |
| `prisma migrate deploy` | **2061–2134 ms** | **2068–2112 ms** | **111–112 s** |

**Bar: linear — met by all three** (per-DB cost flat N=10→N=50); deploy
is linear at a ~7× constant. Also measured: `migrate deploy` fails
P3005 ("schema not empty") on any DB already containing tables — it
cannot coexist with the runner's `_spike_schema_migrations` ledger, so
it was benchmarked on pristine DBs.

### A4. Resume correctness — kill mid-fan-out, resume

| runner | observed | converged |
|---|---|---|
| drizzle-runner | kill at tenant 15/30 landed mid-transaction of step 1 → ledger `[]`, rolled back cleanly; resume = same runner invocation | yes |
| prisma-runner | same, killed at 18/30 | yes |
| `migrate deploy` | killed mid-run (800 ms in); no failed migration recorded — kill landed pre-commit; resume re-ran pending steps | yes |

**Bar: schemaVersion converges, no partial-apply — pass all three.**
Caveat recorded: a deploy killed *inside* a migration leaves a failed
row in `_prisma_migrations` and requires `migrate resolve --rolled-back`
before deploy proceeds (documented Prisma behaviour; not hit in the
sampled kill window, still a real operational ceremony the bespoke
runner does not have).

### A5. Pool exhaustion — 40 concurrent calls through `max=2`

Both candidates: all 40 resolved, `pg_stat_activity` never exceeded 2
open conns, queueing observed (Drizzle `waitingCount` peaked 38;
Prisma's internal queue is not observable through the adapter —
repo-level in-flight reached 40), loaded p95: Drizzle 55–82 ms, Prisma
66–75 ms (one 414 ms outlier on its first rep — pool warm-up).
10-tenant × 8-call fan: zero cross-tenant-bleed errors either side
(rows stamped per-DB, every returned row verified).
**Bar: queueing, no crashes, no cross-tenant bleed — pass both.**
