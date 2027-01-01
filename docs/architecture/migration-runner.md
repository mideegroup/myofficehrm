# Migration Runner — single shared DB

<!--
status: explainer
version: 0.4
owner: product owner
class: explainer — how the migration mechanism works (spec 10 §2);
       normative rules live in spec 03 §11 / 14 §3, cited throughout
depends-on: 03 (schema sets + RLS rules), adr/0007 (placement + role
            conditions), 14 §3 (shared-schema migration ops), 08 §3
            (compat testing), roadmap §6
last-updated: 2027-01-01
prototype: tooling/migration-spike/ (P0-T7 — the dated Phase-0 proof,
           kept runnable)
productized: packages/db/business (P1-T1 — runner + migrations/ +
             compat/ + the schema-policy coverage + RLS isolation
             checks; `pnpm -F @myofficehrm/db-business migrate …`)
-->

The runner applies numbered expand-contract migration steps to the
`catalog` and `business` schema sets inside **one physical PostgreSQL
database**, once per deployment. There is no fan-out and no per-tenant
`Tenant.schemaVersion` — under `adr/0007` there is one shared business
schema at one coordinated version (`03` §11, `14` §3). The Phase-0
prototype (`tooling/migration-spike/`) proved the model; P1-T1
productized it into `packages/db/business` — the runner, the first real
migration set (catalog + business identity), and the asserted checks
now ship there.

## Decisions (summary)

| # | Decision | Basis |
|---|---|---|
| D1 | Two PostgreSQL **schemas** — `catalog`, `business` — inside one DB | makes the coverage rule mechanical (`03` §11) |
| D2 | Two roles: `app_migration` (owner) / `app_runtime` (`NOSUPERUSER NOBYPASSRLS`) | `adr/0007` cond 2–3 |
| D3 | Roles + schemas + ledger are **bootstrap** (infra/runbook), not a migration | the ledger can't record its own creation |
| D4 | ONE numbered sequence for both schema sets; `target_schema` tags each step | one coordinated deployment version (`14` §3) |
| D5 | Ledger = `catalog.schema_migrations`, platform-owned, `(version, attempt)` rows | records failure state as well as success |
| D6 | `pg_advisory_lock` serializes applies; session-scoped, kill-safe | concurrency (`14` §3 deploy overlap) |
| D7 | Each migration = one transaction; failure rolls back that migration only | PG transactional DDL; blast-radius control |
| D8 | `app_migration` gets **no `BYPASSRLS`** — cross-tenant data migrations iterate tenant context | keeps "only superuser bypasses RLS" true |
| D9 | Expand-contract is enforced by review + the N/N−1 CI check, not by the runner; the only rewrite exception is `14` §3's bounded pre-first-release Lookup Data cutover | stated plainly (`14` §3, `08` §3) |
| D10 | Provisioning = `INSERT tenants` + tenant-scoped seed, one tx — never `CREATE DATABASE` | `03` §11, `adr/0007` |

## 1. Schema-set scoping — decided: PostgreSQL schemas

The catalog/business split is implemented as **two named schemas** in
one database (`CREATE SCHEMA catalog`, `CREATE SCHEMA business`), not a
table-prefix or search-path convention. Decisive reason: the ADR-0007
coverage rule — *every tenant-scoped table carries RLS + FORCE* — must be
a mechanical check, and "every table in schema `business` is
tenant-scoped unless exempted" is a `pg_class`/`pg_namespace` query away
(`08` §4, `adr/0007` cond 4). A naming prefix would make "is this table
tenant-scoped?" a judgement call at exactly the point the rule needs to
be unconditional.

The **exemption mechanism** is an allowlist: business-schema tables that
are legitimately platform-global (the spec expects none at V1) are named
in a reviewed config kept alongside the check — an exemption is a
visible, reviewable change, never a silent absence. Catalog tables go
the other way: enumerated by an explicit known-table list, so adding a
catalog table without updating the list also fails the check (`03` §11 —
"enumerated by an explicit domain list, not by column absence").

## 2. Roles — decided

- **`app_migration`** — the migration/owner role. Owns both schemas and
  every table in them; can `ALTER`, `CREATE POLICY`, `GRANT`. The runner
  connects *only* as this role. Carries **no `BYPASSRLS`** — see §8.
- **`app_runtime`** — `NOSUPERUSER NOBYPASSRLS`; DML grants
  (`SELECT/INSERT/UPDATE/DELETE`) only. This is the role `apps/api`
  connects as (`adr/0007` cond 2).
- **Migration credentials are never exported to runtime code** (`adr/0007`
  cond 3): the app never sees `app_migration`'s connection string — it
  lives in deploy/runbook config, not app env. The spike models this as
  three separate URLs (`SPIKE_MIGRATION_URL` vs `SPIKE_RUNTIME_URL`);
  there is no code path by which business code could obtain the
  migration role.
- **Grant discipline**: migrations carry explicit `GRANT … TO app_runtime`
  statements (visible in review), and bootstrap additionally installs
  `ALTER DEFAULT PRIVILEGES FOR ROLE app_migration … TO app_runtime` as a
  safety net so a forgotten `GRANT` in a future migration cannot strand a
  table unreadable. `catalog.schema_migrations` is deliberately granted
  to nobody — the ledger is platform-internal.

## 3. Bootstrap ordering — decided: an infra step, not a migration

The ledger cannot record the migration that creates its own schema, so
the order of operations is:

1. **Bootstrap** (runbook/infra, runs as superuser — the only place
   superuser is legitimate): `CREATE ROLE app_migration`,
   `CREATE ROLE app_runtime`, `CREATE SCHEMA catalog AUTHORIZATION
   app_migration`, `CREATE SCHEMA business AUTHORIZATION app_migration`,
   schema `USAGE`/default-privilege grants, and
   `CREATE TABLE catalog.schema_migrations` — executed `SET ROLE
   app_migration` so the migration role owns it.
2. **Every subsequent schema change is a numbered migration**, applied
   by the runner as `app_migration` and recorded in the ledger.

This is why `catalog` and `business` are schemas, not databases:
creating them *is* a DDL operation the bootstrap can perform inside the
same physical DB, so nothing below the ledger needs external
orchestration (`adr/0007` — one database is the default-compatible
minimum). Fresh deployments run bootstrap once; dormant self-hosted
instances then catch up through every intermediate migration
sequentially — any distance behind, no version skipping (`14` §3).

## 4. Migration model

A migration set is a **numbered directory of expand-contract SQL/TS
steps** — convention `NNNN_<catalog|business>_<name>.sql` — forming ONE
coordinated sequence across both schema sets. `target_schema` is a tag
on the step, not a separate counter: there are no per-set sequences and
no compatibility matrix, because deployment version is a single
coordinated number (`14` §3). Plain SQL is the preferred authoring form
for DDL/RLS/backfill steps; Drizzle remains the app-layer ORM decision
(`adr/0003`) and is irrelevant to the runner.

The runner, per apply:

1. Scans the directory; **validates the sequence is contiguous from
   0001** (sequential catch-up — no skipping, `14` §3).
2. Computes a sha256 **checksum** per file.
3. Reads the ledger's `applied` set; verifies each applied file's
   checksum is unchanged — editing an applied migration is a hard
   error (immutability; fixes ship as new numbers). The bounded
   pre-first-release Lookup Data cutover (`14` §3) is the sole approved
   exception: the named pre-release migrations may be rewritten before
   the first tagged baseline, and existing disposable ledgers are reset
   rather than repaired because their checksums no longer match.
4. Applies pending versions in order, each in its own transaction.
5. Re-run = resume: versions with an `applied` row are skipped.

Each migration file executes as a **single transaction** — PostgreSQL
transactional DDL makes the apply atomic. A failed apply rolls back that
migration only, the failure state is recorded in the ledger, and the run
aborts (no skip-forward). The prototype's kill-and-resume demo shows the
hard case too: a process killed mid-transaction leaves nothing behind —
Postgres aborts the open tx on disconnect — and the resume re-applies
the migration whole. Resume granularity is **per-migration**, never
mid-migration.

Non-transactional exceptions exist and are documented constraints:
`CREATE INDEX CONCURRENTLY` cannot run inside a transaction, so index
steps that need it are authored as their own migration carrying a
`-- migrate: non-transactional` header directive (implemented in the
productized runner's scanner — `packages/db/business/src/migrate/
migrations.ts`). A non-transactional step cannot roll back: on failure
the run records `failed` and aborts as usual, but effects may be
partial — such steps MUST be authored idempotent (`… IF NOT EXISTS`).

## 5. Concurrency — `pg_advisory_lock`

A second runner must never interleave with the first (rolling deploys
and operator re-runs can overlap, `14` §3). The runner takes a
**session-scoped advisory lock** on its migration connection for the
whole apply:

```sql
SELECT pg_advisory_lock(hashtextextended('myofficehrm-migrations', 0));
```

- **Lock key**: `hashtextextended('myofficehrm-migrations', 0)` — a
  deterministic 64-bit key derived from a documented tag (recorded in
  the spike's apply output). A tag-derived key is self-describing vs a
  bare magic number in ops queries on `pg_locks`.
- **Blocking semantics**: `pg_advisory_lock` blocks until acquired — a
  concurrent runner queues, then re-reads the ledger on entry and
  naturally converges (pending set re-evaluated under the lock).
- **Release**: `pg_advisory_unlock` at end of run; **session end always
  releases it** — a killed runner can never orphan the lock. That is
  precisely the property a lock for migration processes needs.

## 6. Ledger — decided: `catalog.schema_migrations`

One table, one row per migration **attempt**:

```text
version        int    -- the single coordinated sequence number
attempt        int    -- 1..n per version — retries are new rows
name           text
target_schema  text   -- catalog | business
checksum       text   -- sha256 of the applied file
status         text   -- applied | failed
error          text   -- failure message, null on success
duration_ms    numeric
applied_at     timestamptz
PRIMARY KEY (version, attempt)
```

- **Single sequence covering both sets**: there is no
  `catalog_schema_migrations`/`business_schema_migrations` split and no
  per-tenant anything — deployment version is the max applied `version`
  (`14` §3).
- **Platform-owned**: it lives in `catalog` (platform metadata by
  definition), carries **no `tenant_id` and no RLS** — catalog tables
  are platform-global (`03` §2, `adr/0007`) — and is written **only by
  `app_migration`** (owner; no grants to `app_runtime`).
- **Attempts, not upserts**: a `failed` row survives as failure history
  (`status=failed`, `error` populated); the retry appends a new attempt
  row. The spike's ledger after a kill-and-resume shows exactly this —
  `0005 attempt 1 failed … attempt 2 applied`.
- **What pending means**: a version is pending iff it has no `applied`
  row — failed attempts do not count as applied, so re-run retries them.

## 7. Expand-contract — convention, enforced by review + CI (stated plainly)

The runner only applies steps in order; it does **not** parse them for
expand-contract conformance. The rule — expand in release N, contract
in release N+1, never both in one apply window (`14` §3; a breaking
business-schema migration is a defect with instance-wide blast radius) —
is enforced by:

1. **Review** — the expand/contract tag is part of the migration's file
   name + header convention and is a review gate.
2. **The N/N−1 CI check** (`08` §3) — the version-N−1 repository query
   surface is replayed against the migrated schema; a contract step
   shipped in the same window as its expand fails that replay. The
   spike's `compat` command is the check's shape (a hand-written vN−1
   query set replayed post-expand), not the finished harness.

**Direction, stated unambiguously (decided 2026-11-23):** the check runs
*old application code against the expanded new schema*. During a rolling
deploy the expanded schema lands first and the still-running vN−1 code
keeps working; there is no window where vN code meets an older schema.
"N/N−1" names the version gap between the two sides — vN−1 code, vN
schema — never the reverse.

**Lookup Data cutover honesty:** the owner-approved pre-first-release
rewrite in `14` §3 does not preserve the old free-text N−1 query surface.
Compat legs that asserted those shapes must be updated to the final UUID
shapes or retired with the reason recorded; keeping them green would be
a false compatibility claim. Meaningful N/N−1 evidence resumes from the
first tagged baseline, after which this exception is closed.

## 8. Data migrations under RLS — decided: iterate tenant context

`app_migration` owns the business tables, but `FORCE ROW LEVEL SECURITY`
makes the owner subject to policy, and the role carries **no
`BYPASSRLS`**. So a bare cross-tenant `UPDATE` in a migration sees zero
rows — the spike proves this (`app_migration … sees 0` with no context).

The decided pattern for cross-tenant data migrations is to **iterate
tenant context inside the one transaction**:

```sql
FOR t IN SELECT id FROM catalog.tenants LOOP
  PERFORM set_config('app.current_tenant_id', t.id::text, true);
  UPDATE business.users … ;
END LOOP;
```

(`set_config(…, true)` is transaction-local; each iteration retargets
the policy scope.) This keeps a clean invariant — **only a superuser
ever bypasses RLS** — instead of minting a second bypass role, and it
gives per-tenant progress/failure granularity inside the step
(migration `0005` demonstrates it end-to-end). Alternative rejected:
`BYPASSRLS` on `app_migration` would be invisible privilege with no
fail-closed benefit and would silently mask a wrongly-scoped data
migration.

*Fixture note — policy predicate form:* the spike's
`tenant_id::text = current_setting('app.current_tenant_id', true)` is
NULL-safe but **non-sargable** — casting the column defeats
`(tenant_id, …)` index leading, so every policy evaluation pays a
per-row cast at table scale. Production predicate with identical
fail-closed semantics (unset GUC → `NULL` → no rows):
`tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid`.
The productized runner ships the sargable form (P1-T1 — every
`business.*` policy); the cast form is kept in the spike fixture for
readability only.

## 9. Provisioning — decided shape

Provisioning is `INSERT catalog.tenants` + the tenant's scoped seed in
**one transaction as `app_runtime`** (`03` §2, §11 — never `CREATE
DATABASE`, never a template clone, `adr/0007`):

1. `INSERT INTO catalog.tenants … RETURNING id` — catalog path, plain
   platform table, no tenant context needed.
2. `set_config('app.current_tenant_id', <id>, true)` inside the tx —
   the same transaction-scoped context the `withTenant()` executor will
   issue (`02` §4).
3. Tenant-scoped seed `INSERT`s — these *must* pass the RLS `WITH
   CHECK`, which is why context is set inside the tx rather than assumed.

External side effects — the `IdentityStub` write, entitlement fan-in,
welcome flow — are **not** in the transaction; they are
`ProvisioningJob` retry steps (`03` §2 — `step … registerStub |
entitlement | welcome | activate`), so a side-effect failure retries the
job, never half-creates a tenant. Second-run idempotency comes from the
existence check on `slug` (the spike shows `already provisioned —
idempotent no-op`).

## 10. Per-tenant ops consequences — what the schema must not preclude

`adr/0007` recorded the capability regression: per-tenant ops are scoped
row export, row delete, and crypto-shred — **not** `pg_dump`/`DROP
DATABASE`. These are Phase-1+ machinery, but the schema conventions are
decided now so the design doesn't foreclose them:

- **Composite `(tenant_id, …)` FKs + `ON DELETE CASCADE`** — every
  tenant-scoped table's primary key leads with `tenant_id` (`PRIMARY KEY
  (tenant_id, id)`), and every business-internal foreign key carries
  `tenant_id` on both sides (`FOREIGN KEY (tenant_id, user_id)
  REFERENCES users (tenant_id, id) ON DELETE CASCADE` — migration `0006`
  demonstrates it). That makes a tenant's row set a **closed subgraph**:
  scoped delete = remove the tenant's root rows and let the FK cascade
  drain the tree; scoped export = filtered `COPY`/queries on the same
  key (`03` §11 — "composite FKs preserve tenant integrity; indexes
  compound `(tenant_id, …)`").
- **Crypto-shred** — sensitive field-group columns are encrypted under a
  per-tenant DEK (`03` §9), so erasure = destroy the DEK regardless of
  row topology. The migration model doesn't touch keys — DEK/KMS is an
  app-layer concern (`adr/0007` cond 10).
- **No cross-domain FKs** (`03` §12): `business.*.tenant_id` references
  `catalog.tenants` **by value only** — deleting the catalog row does
  not cascade into business data (tenant-row deletion is lifecycle
  bookkeeping; business-row removal is the scoped-delete path above).

## 11. What the prototype proved vs what is now productized

Proven (`tooling/migration-spike/` — output recorded in its README):
apply-ordering + resume, advisory-lock serialization shape, per-migration
rollback on failure and on kill, ledger failure history, the RLS-posture
coverage check failing on a rogue table, per-role RLS visibility, one-tx
provisioning idempotency, and the N/N−1 replay shape.

Productized (P1-T1, `packages/db/business/`): the runner itself
(`src/migrate/` — same apply/ledger/lock model plus the
non-transactional step directive), bootstrap incl. the ledger-ACL fix
and role-attribute healing + URL-derived role passwords, the first real
migration set (`migrations/0001–0021`: catalog `tenants …
platform_settings`, business `users … password_policies` — the §3
identity foundation), the schema-policy coverage check as hard
assertions driven by `migrations/policy-coverage.json` (the reviewed
allowlist config), the RLS isolation check (self-seeding `chk-`
fixtures; adds a WITH-CHECK write-rejection assertion), the N/N−1
`compat/` replay (whose Lookup Data legs follow §7's cutover-honesty
rule), and the `migrate` CLI + one-shot compose service +
CI `integration` job — all under the SARGABLE policy predicate
(`tenant_id = nullif(current_setting('app.current_tenant_id', true),
'')::uuid`; §8's fixture note). The spike stays runnable as the dated
proof; it is no longer the CI path.

Since landed (P1-T2/T3): the `withTenant()` executor + tenant
resolution, the production-pool isolation tests
(`apps/api/src/shared/db/pool-isolation.integration.spec.ts` —
concurrent `withTenant()` interleave on the real-size pool as
`app_runtime`, plus the all-connections session-SET leak sweep), and
the posture drift-audit skeleton (`migrate drift` — diffs live
policies/RLS flags/role attrs/table grants incl. the owner-only
ledger ACL against `policy-coverage.json`; `posture.ts` is the shared
introspection the coverage gate and the audit both read).

Still deferred (later Phase-1+ cards): the provisioning service +
concurrency, canary/rolling-deploy orchestration (`14` §3 ops is a
Phase-7 concern), and the drift audit's scheduler + alerting sink +
ops ownership (`adr/0007` cond 5's *nightly* part — P1-T11, `14` §6).
