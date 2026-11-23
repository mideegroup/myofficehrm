# Migration Spike (P0-T7 → `docs/architecture/migration-runner.md`)

Working prototype of the single shared-DB migration runner — roadmap §6,
spec `03` §11, `adr/0007`. Scratch harness: it is never imported by
product packages and its `pg` dependency lives here only. Drizzle stays
the *app-layer* ORM decision (`adr/0003`); migration steps are plain SQL
files because DDL/RLS/backfill steps are SQL-shaped anyway.

## What it proves

| Proof | Command | What it shows |
|---|---|---|
| bootstrap ≠ migration | `pnpm spike bootstrap` | roles + `catalog`/`business` schemas + `catalog.schema_migrations` ledger created as an infra/runbook step (the ledger can't record the step that creates it) |
| apply engine | `pnpm spike apply` | ordered dir scan → `pg_advisory_lock` → per-migration tx → ledger write; re-run skips applied versions |
| graceful failure | `pnpm spike apply --error-at N` | bad SQL mid-tx → rollback, `failed` ledger row, run aborts — no skipping |
| kill & resume | `pnpm spike apply --kill-at N` | process dies mid-tx (exit 3) → Postgres aborts → re-run re-applies that migration only and converges |
| RLS posture | `pnpm spike rls` | `app_runtime` + tx-scoped `set_config` sees only its tenant; unset GUC → 0 rows; `app_migration` owner isn't exempt under FORCE; superuser sees all = invalid evidence |
| coverage check | `pnpm spike coverage` / `coverage:rogue` | `pg_class.relrowsecurity`/`relforcerowsecurity`/`pg_policy` gate; rogue table fails it, then cleanup |
| provisioning | `pnpm spike provision <slug> <name>` | `INSERT tenants` + tenant-scoped seed in one tx as `app_runtime`; second run idempotent; never `CREATE DATABASE` |
| N/N−1 compat | `pnpm spike compat` | query set written against pre-expand schema replays successfully after the expand applies — the CI check shape (`08` §3) |

## Fixture migrations (`migrations/`)

Authored from spec `03` v0.5 — `NNNN_<catalog|business>_<name>.sql`,
ONE numbered sequence covering both schema sets (`target_schema` is a
tag on the step, not a separate counter):

| File | Step | Spec source |
|---|---|---|
| `0001_catalog_tenants.sql` | `catalog.tenants` — id/slug/name/status/region/planCode/timestamps/deletedAt; no `tenant_id`, no RLS | `03` §2 |
| `0002_business_users.sql` | `business.users` — tenant_id, email, normalizedEmail, passwordHash, displayName, status, mfaEnabled, totpSecret, lastLoginAt, timestamps; `unique (tenant_id, normalized_email)`; `PRIMARY KEY (tenant_id, id)` | `03` §3 |
| `0003_…_expand_users_email_verified_at.sql` | EXPAND: add `email_verified_at` (`03` §3 — "null until verified") | `03` §3 |
| `0004_…_users_rls.sql` | `ENABLE` + `FORCE ROW LEVEL SECURITY`, tenant-context policy (`FOR ALL` + `WITH CHECK`), DML grants to `app_runtime` | `adr/0007` cond 1–2 |
| `0005_…_backfill_users_email_verified_at.sql` | DATA MIGRATION: per-tenant `set_config` loop backfills the new column — the cross-tenant pattern (owner has no `BYPASSRLS`) | `03` §3 |
| `0006_…_sessions.sql` | `business.sessions` — composite `(tenant_id, user_id)` FK `ON DELETE CASCADE` + full RLS posture | `03` §3, §11 |

Field lists are a representative subset of spec `03` §3 (e.g. `users`
omits the v0.5 lockout/expiry columns) — fixture tables proving the
model, not full schema authoring (P0-T7 non-goal).

## Postgres setup

Any throwaway Postgres ≥16 with **UTF8 encoding** works (migration files
are UTF-8; a WIN1252/SQL_ASCII database can't store every codepoint).
Two supported paths:

**A. Docker Compose** — `docker compose -f docker-compose.yml up -d` in
this directory (postgres:18, port **55434** — kept distinct from
orm-spike's 55433, tmpfs storage).

**B. Local server binaries, no Docker** (used for the recorded run):
```bash
initdb -D .scratch/pgdata -U postgres --auth=trust -E UTF8
pg_ctl -D .scratch/pgdata -l .scratch/pg.log \
  -o "-p 55434 -c listen_addresses=127.0.0.1" start
# stop when done: pg_ctl -D .scratch/pgdata stop
```

## Env

```bash
cp .env.example .env
# SPIKE_ADMIN_URL     superuser — bootstrap + invalid-evidence comparison only
# SPIKE_MIGRATION_URL app_migration — the runner's role; owns schemas/tables
# SPIKE_RUNTIME_URL   app_runtime — NOSUPERUSER NOBYPASSRLS, DML only
```

Connection strings only via env; the scratch instance uses local trust
auth — no credentials exist to commit. `app_migration`/`app_runtime` are
created by `bootstrap`, not by hand.

## Recorded run

Commands as run on the scratch cluster (Postgres 18.6, local binaries,
port 55434). The `--upto`/`--error-at`/`--kill-at` flags are spike-only
staging/injection switches — a real apply always runs all pending.

### 1 · bootstrap → staged apply → provision

```text
$ pnpm spike bootstrap
bootstrap: role app_migration (owner class — runs migrations, never runtime)
bootstrap: role app_runtime (NOSUPERUSER NOBYPASSRLS — adr/0007 cond 2)
bootstrap: schema catalog (owner app_migration)
bootstrap: schema business (owner app_migration)
bootstrap: schema usage → app_runtime
bootstrap: default privileges safety net — every table app_migration later creates auto-grants DML to app_runtime
bootstrap: ledger catalog.schema_migrations (created as app_migration — owner-only, no runtime grants)
bootstrap complete — migrations may now run as app_migration

$ pnpm spike apply --upto 4
advisory lock -2409270675544623914 held (pg_advisory_lock('myofficehrm-migrations') — concurrent runners block)
applying 0001_catalog_tenants.sql (target=catalog)…
  applied in 9ms
applying 0002_business_users.sql (target=business)…
  applied in 5ms
applying 0003_business_expand_users_email_verified_at.sql (target=business)…
  applied in 1ms
applying 0004_business_users_rls.sql (target=business)…
  applied in 2ms
converged: all pending migrations applied

$ pnpm spike provision acme "Acme Co"
provisioned 'acme': tenant 5fe3872e-c7f4-4647-a3da-89202bbc3086 + 2 seeded users — one transaction
$ pnpm spike provision betaco "Beta Co"
provisioned 'betaco': tenant 105f444d-019d-4474-822f-4fda3fce18e3 + 2 seeded users — one transaction
```

### 2 · graceful failure → ledger records it → resume

```text
$ pnpm spike apply --error-at 5          # injects bad SQL mid-transaction
advisory lock -2409270675544623914 held (pg_advisory_lock('myofficehrm-migrations') — concurrent runners block)
applying 0005_business_backfill_users_email_verified_at.sql (target=business)…
  notice: tenant 5fe3872e-c7f4-4647-a3da-89202bbc3086: 2 user(s) backfilled
  notice: tenant 105f444d-019d-4474-822f-4fda3fce18e3: 2 user(s) backfilled
  FAILED: function spike__deliberate_error() does not exist
migration 0005_business_backfill_users_email_verified_at.sql failed — rolled back (failure recorded in ledger). Run aborts here: no version skipping, fix and re-run.
[ELIFECYCLE] Command failed with exit code 1.

$ pnpm spike status
ledger — catalog.schema_migrations:
  0001 attempt 1 applied catalog  tenants
  0002 attempt 1 applied business users
  0003 attempt 1 applied business expand_users_email_verified_at
  0004 attempt 1 applied business users_rls
  0005 attempt 1 failed  business backfill_users_email_verified_at — function spike__deliberate_error() does not exist
pending: 0005_business_backfill_users_email_verified_at.sql, 0006_business_sessions.sql
```

The backfill's NOTICEs show it *did* touch real rows — the error rolled
all of that back atomically (that's the point of transactional DDL), and
the `failed` row is the recorded failure state.

```text
$ pnpm spike apply --upto 5              # resume retries the failed version
advisory lock -2409270675544623914 held (pg_advisory_lock('myofficehrm-migrations') — concurrent runners block)
applying 0005_business_backfill_users_email_verified_at.sql (target=business)…
  notice: tenant 5fe3872e-c7f4-4647-a3da-89202bbc3086: 2 user(s) backfilled
  notice: tenant 105f444d-019d-4474-822f-4fda3fce18e3: 2 user(s) backfilled
  applied in 7ms
converged: all pending migrations applied
```

### 3 · kill mid-transaction → resume converges

```text
$ pnpm spike apply --kill-at 6           # process.exit(3) inside the tx
advisory lock -2409270675544623914 held (pg_advisory_lock('myofficehrm-migrations') — concurrent runners block)
applying 0006_business_sessions.sql (target=business)…
  !! runner killed mid-transaction at 0006_business_sessions.sql — process dies, Postgres aborts the tx
[ELIFECYCLE] Command failed with exit code 3.

$ pnpm spike apply                       # resume: whole migration replays
advisory lock -2409270675544623914 held (pg_advisory_lock('myofficehrm-migrations') — concurrent runners block)
applying 0006_business_sessions.sql (target=business)…
  applied in 12ms
converged: all pending migrations applied

$ pnpm spike status
ledger — catalog.schema_migrations:
  0001 attempt 1 applied catalog  tenants
  0002 attempt 1 applied business users
  0003 attempt 1 applied business expand_users_email_verified_at
  0004 attempt 1 applied business users_rls
  0005 attempt 1 failed  business backfill_users_email_verified_at — function spike__deliberate_error() does not exist
  0005 attempt 2 applied business backfill_users_email_verified_at
  0006 attempt 1 applied business sessions
pending: none — converged
```

A killed run leaves no `failed` row — the process died before it could
write one; the open transaction aborted on disconnect and the session
advisory lock released itself. Resume re-applies the migration whole:
per-migration atomicity, never mid-migration resume.

### 4 · schema-policy coverage — pass, then demo fail

```text
$ pnpm spike coverage
business schema — tenant-scoped posture:
  business.sessions: rls=true force=true policy=tenant-context → PASS
  business.users: rls=true force=true policy=tenant-context → PASS
catalog schema — explicit enumeration:
  catalog.schema_migrations: known platform table → PASS
  catalog.tenants: known platform table → PASS
coverage: PASS

$ pnpm spike coverage:rogue
creating business.no_policy_demo WITHOUT RLS — simulating a merge that forgot the posture…
business schema — tenant-scoped posture:
  business.no_policy_demo: rls=false force=false policy=MISSING → FAIL
  business.sessions: rls=true force=true policy=tenant-context → PASS
  business.users: rls=true force=true policy=tenant-context → PASS
catalog schema — explicit enumeration:
  catalog.schema_migrations: known platform table → PASS
  catalog.tenants: known platform table → PASS
coverage: FAIL — a new tenant-scoped table without RLS+FORCE+policy breaks the build (adr/0007 cond 4)
rogue table dropped
demo: check failed as designed — re-run `pnpm spike coverage` to confirm pass
```

### 5 · RLS isolation proof

```text
$ pnpm spike rls
app_runtime, context=acme: sees 2 user(s) → admin@acme.invalid, member@acme.invalid
app_runtime, context=betaco: sees 2 user(s) → admin@betaco.invalid, member@betaco.invalid
app_runtime, NO tenant context: sees 0 user(s) — fail-closed when the GUC is unset
app_migration (table owner, FORCE applies, no context): sees 0 — the owner isn't exempt; that's why backfills iterate tenant context
postgres SUPERUSER: sees 4 user(s) — bypasses RLS unconditionally, so superuser test connections are invalid evidence (adr/0007 cond 9)
```

### 6 · N/N−1 compat + idempotent provisioning

```text
$ pnpm spike compat
replaying the vN−1 query surface against the expanded schema (tenant=acme)…
  select: 3 row(s) → admin@acme.invalid, compat@example.invalid, member@acme.invalid
  update last_login_at: 1 row(s)
compat: vN−1 query set replayed on the expanded schema — PASS (expand-contract held: old code survives new schema)

$ pnpm spike provision acme "Acme Co"
tenant 'acme' already provisioned (5fe3872e-c7f4-4647-a3da-89202bbc3086) — idempotent no-op
```

## Layout

- `src/config.ts` — `.env` reader + the three role URLs
- `src/db.ts` — `connect` (UTF-8 client encoding, NOTICE passthrough) + `tx`
- `src/migrations.ts` — ordered directory scan + sha256 checksums
- `src/runner.ts` — advisory lock → per-migration tx → ledger → resume
- `src/bootstrap.ts` — roles/schemas/ledger (+ `reset`)
- `src/coverage.ts` — RLS-policy coverage check + rogue-table demo
- `src/provision.ts` — `INSERT tenants` + tenant-scoped seed, idempotent
- `src/rls-proof.ts` — per-role visibility demo
- `src/compat.ts` — N/N−1 query replay sketch
- `migrations/` — the fixture set (above); `.scratch/` — local pgdata (gitignored)
