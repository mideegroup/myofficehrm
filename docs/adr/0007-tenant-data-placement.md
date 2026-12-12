# 0007 — Tenant Data Placement: Shared Business DB + PostgreSQL RLS

<!--
status: accepted
decides: 00 §6 F6 (supersedes DB-per-tenant placement),
         F7 (amends — tenant-scoped identity rows in shared business DB),
         F13 (amends — resolution yields tenant_id context, not DB routing),
         F14 (strengthens — tenant_id is the mandatory isolation key)
spec-of-record: 03 (shared model + RLS + executor paths), 02 §4 (tenancy
              mechanics), 14 (ops), 07 §3 (isolation)
date: 2026-11-23
-->

## Amendments

- **2026-12-12 — F7 portion (ADR 0008):** "`User`, credentials, sessions
  are tenant-scoped rows in the shared business DB — still never
  catalog" is superseded. Credentials, MFA secrets, and refresh sessions
  belong to the global catalog Account; tenant **access** (principals,
  RBAC, tenant sessions, audit) stays tenant-scoped business rows under
  RLS. `PlatformUser` widens from "vendor operators" to every person's
  Account; operator authority is a separate grant. `IdentityStub` is
  replaced by the derived `tenant_memberships` index.
- **2026-12-12 — placement (ADR 0010):** the "regulated enterprise =
  separate deployment, MAY ship from a separate repo/edition" deferral
  becomes `isolation_tier = 'dedicated'` in this repo, routed by a
  logical `db_cluster_key` through a routing `TENANT_EXECUTOR`; the
  `03` §2 "No dbName/dbHostRef" note is replaced by routing-key wording
  (connection strings stay env-only, cond 3). Conditions 1–13 apply on
  every cluster.
- **2026-11-30 — condition 5 cadence:** the scheduled CI fixture audit moves
  from nightly to weekly (Monday 02:37 UTC) to reduce private-repository
  Actions consumption. Manual `workflow_dispatch` and the audit's validation
  shape are unchanged; live deployments retain the daily api-side
  `consistency.check` posture sweep recorded in spec `14` §6.

## Context

ADR 0001 chose **DB-per-tenant + catalog** for F6. Revisiting it against the
actual hosting targets:

- **Managed Postgres tiers cap databases per instance — including free tier
  = 1 database.** A default architecture that requires *two* physical
  PostgreSQL databases (catalog + tenant, as 0001 demanded) cannot run on the
  free/cheap managed tiers the self-hosted and early-SaaS story depends on.
- **Self-administered PostgreSQL for payroll data is not a security posture
  this team is resourced to defend.** Managed hosting is the realistic
  posture — which changes what "database boundary" actually buys.
- **Managed PITR is instance-scoped**, not database-scoped: on managed
  hosting, the per-tenant-DB compliance-ops benefits (point-in-time restore
  of one tenant without touching others) partially evaporate — restore is
  per-instance either way.
- DB-per-tenant also carried real fleet machinery: a client-per-tenant pool
  registry, template-clone provisioning, and a `Tenant.schemaVersion`-keyed
  fan-out migration runner — cost and failure surface per tenant, not per
  deployment.

**Supersession of a supersession — stated plainly.** The original
shared-schema + `tenant_id` design was previously superseded by
DB-per-tenant (`00` §6, 2026-11). This revision is **not** a simple revert.
It differs from the original shared-schema design by the mandatory
conditions below: engine-enforced RLS + `FORCE ROW LEVEL SECURITY` on every
tenant-scoped table, runtime/migration role separation, a single
scoped-executor data path, per-tenant DEK crypto-isolation,
deployment-level isolation tiers, and a CI/scheduled policy-audit enforcement
layer. Those conditions are what make shared schema defensible for payroll
data — without them this would be the already-rejected design.

ADR 0003 / the T6 ORM spike remains valid evidence: `drizzle(pool)` plus
transaction-scoped `SET LOCAL` is the canonical access pattern it
strengthens, not invalidates. Its DB-per-tenant framing (pool-per-tenant,
fan-out numbers) is now dated context, not a requirement.

## Decision

**Default architecture: one shared business DB per deployment + PostgreSQL
row-level security + mandatory `tenant_id` on every tenant-scoped row.**

- **Physical topology — one database is enough.** Catalog/platform metadata
  and business tenant data are logically separated by schema/table
  ownership/package boundary (`db/{catalog,business}`), not by a required
  second database. `CATALOG_DATABASE_URL` and `BUSINESS_DATABASE_URL` may
  point at the same physical PostgreSQL database — that is the
  default-compatible minimum (free tier = 1 DB works). Two physical DBs is
  optional topology, never required.
- **Catalog/platform tables are NOT tenant-scoped** — they carry no RLS
  policy; a `tenant_id` column where present (`IdentityStub`,
  `Entitlement`, `UsageRecord`, `ProvisioningJob`) is a plain reference
  to `Tenant`, never an isolation key. They are platform-global by definition
  (`Tenant`, `IdentityStub`, `Entitlement`, metering/operator metadata —
  catalog never stores HR/payroll business data). This distinction is
  mandatory for the shared-physical-DB topology.
- **Two executor paths, not one.** `withTenant(tenantId, fn)` for business
  data — sets `SET LOCAL app.current_tenant_id` (or `set_config(..., true)`)
  inside the transaction. A separate platform/catalog executor sets NO
  tenant context. A tenant-scoped executor must never be used for catalog
  access — a policy on any platform table would silently zero its rows.
- **Isolation tier is deployment-level:**
  - *Self-hosted* = single-tenant deployment with a fixed tenant identifier.
  - *SaaS* = shared business DB; `tenant_id` resolved per request (F13
    addressing unchanged — resolution yields `tenant_id` context, not DB
    routing).
  - *Regulated enterprise* = separate dedicated deployment — a deferred
    product-line decision. It MAY ship from a separate repo/edition and MAY
    adopt DB-per-tenant later; that does not change the core repo
    architecture.
- **Drizzle stays** (F10 strengthened): `drizzle(pool)` + transaction-scoped
  `SET LOCAL` is the canonical pattern.
- **Expand-contract stays mandatory — rationale changed:** one migration
  touches all tenants and has instance-wide blast radius; rolling deploys
  may run old and new code against the same shared schema.

## Options considered

- **DB-per-tenant + catalog (status quo — superseded).** Isolation by
  construction and per-DB ops; but it *requires* ≥2 physical databases
  minimum and one per tenant at SaaS scale — dead on arrival for the 1-DB
  managed tiers; the instance-scoped-PITR reality weakens its compliance-ops
  argument on managed hosting; and the registry/fan-out/template-clone
  machinery is permanent fleet cost.
- **Shared schema + `tenant_id` application-convention filtering (no RLS)
  — rejected, again.** `00` §5's permanent non-goal stands: isolation must
  never rest on convention alone. What changed since that rejection is not
  the objection but the mechanism — mandatory RLS + `FORCE` + role
  separation + the audit layer below makes the engine enforce it.
- **Schema-per-tenant in one database — rejected.** Solves the DB-count cap
  but keeps per-tenant schema machinery, schema-fan-out migrations, and a
  weaker isolation story than enforced RLS (search-path hygiene becomes the
  security boundary).
- **Shared business DB + mandatory RLS — chosen** under the conditions
  below.

## Non-negotiable conditions (Phase-1 acceptance criteria — ALL required)

1. RLS **and** `FORCE ROW LEVEL SECURITY` on every tenant-scoped table —
   policy on `tenant_id = current_setting('app.current_tenant_id', true)`.
   Catalog/platform tables carry no policy; a `tenant_id` column where
   present is a plain reference to `Tenant`, never an isolation key.
2. Runtime app role is `NOSUPERUSER NOBYPASSRLS` and is never the
   migration/table-owner role.
3. Migration/owner credentials are never exported to runtime app code.
4. CI schema-policy coverage test queries `pg_class.relrowsecurity`,
   `pg_class.relforcerowsecurity`, and `pg_policies` — a new tenant-scoped
   table without a policy fails the build.
5. Scheduled `pg_policies` audit for drift, manual grants, and policy drops;
   cadence is owned by spec `14` §6 (weekly as of the 2026-11-30 amendment).
6. Single data path: repositories receive only a tenant-scoped executor.
   `withTenant(tenantId, fn)` issues `SET LOCAL app.current_tenant_id` or
   `set_config(..., true)` inside a transaction.
7. The raw pool is never exported to application buckets.
8. Never session-level `SET` for tenant context — transaction-scoped only
   (connection reuse must not leak context).
9. Connection-reuse tests run through the production pool and the
   production runtime role — superuser/table-owner test connections mask
   RLS failures.
10. Per-tenant DEK envelope encryption for sensitive field groups. SaaS KEK
    via KMS; self-hosted KEK = deployment master key, customer-managed,
    never stored in the DB.
11. Background jobs carry `tenant_id` in the payload and re-establish
    tenant context before any data access.
12. Per-tenant operations are scoped row export (filtered `COPY`/query
    export — **not** `pg_dump`, which is whole-database), row delete with
    `ON DELETE CASCADE` discipline, and crypto-shred for erasure. This is a
    recorded **capability regression** versus drop-database.
13. Paid-tier trigger is dual: first paying customer of any kind **or**
    N tenants / X GB scale — whichever fires first.

## Consequences

- **Tenant resolution changes shape**: request → `Tenant` row → `tenant_id`
  context — no DB routing, no client registry, no fleet pools. Resolution
  remains the most-tested path (`02` §4, `07` §3, `08`).
- **Per-tenant ops get harder** — export/delete/erasure move from
  single-database operations (`pg_dump`, `DROP DATABASE`) to scoped row
  export/delete/crypto-shred (condition 12). Accepted deliberately; the
  dedicated-deployment tier is where physical per-tenant isolation remains
  available.
- **Migration blast radius widens**: one migration touches all tenants on
  one schema — expand-contract with instance-wide impact; canary/rolling
  deploys mean version-N and N−1 code coexist on the same schema (`14` §3).
- **Fleet machinery deleted** before it was built: client-per-tenant
  registry, template-clone provisioning, `Tenant.schemaVersion` fan-out
  runner. Provisioning becomes `INSERT tenants` + tenant-scoped seed +
  retryable external side effects.
- **Identity/session placement amended (F7)**: `User`, credentials,
  sessions are tenant-scoped rows in the shared business DB — still never
  catalog. `IdentityStub`/`PlatformUser` stay catalog-global.
- **Enterprise deferral recorded**: regulated-enterprise physical isolation
  is a separate product-line/edition decision and may revisit
  DB-per-tenant *there* — it does not fork this repo's architecture.
- **Follow-on wording (this ADR lands it):** `00` §6 F6/F7/F13/F14 rows +
  superseded table; `02` §2–§4; `03` file-wide; `07` §3; `08`; `09`;
  `14`; `01`/`04`/`05`/`10`/`12`/`13`/`15`/`16` tenant-DB wording; roadmap
  docs; `AGENTS.md`; `db/tenant` → `db/business` rename;
  `TENANT_DATABASE_URL` → `BUSINESS_DATABASE_URL`; boundary-lint element
  names. ADR 0001 → partially superseded; ADR 0002 → amended annotation;
  ADR 0003 untouched (dated spike record).
