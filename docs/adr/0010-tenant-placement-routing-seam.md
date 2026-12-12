# 0010 — Tenant Placement Routing Seam

<!--
status: accepted (owner sign-off 2026-12-12)
decides: 00 §6 D24 (tenant placement routing seam); F6/F3 detail
amends: 0007 (Decision "Isolation tier is deployment-level" —
        regulated-enterprise deferral; 03 §2 "No dbName/dbHostRef" note)
spec-of-record: 02 §4 (tenancy mechanics — placement), 03 §2 (Tenant),
              03 §11 (executors), 14 (operations)
date: 2026-12-12
-->

## Context

ADR 0007 chose one shared business DB + RLS and deferred physical
per-tenant isolation to a possible separate repo/edition ("MAY ship from
a separate repo/edition and MAY adopt DB-per-tenant later"). F3 is
frozen: self-hosted, hosted multi-tenant, and dedicated must be **one
code path**. The product now needs the dedicated DB-per-tenant tier to
be reachable later **without a major refactor** — not built now, but
not foreclosed by today's executor construction, which binds
`TENANT_EXECUTOR` to exactly one pool (`BUSINESS_DATABASE_URL`).

## Decision

### Placement metadata on `catalog.tenants`

- `isolation_tier text NOT NULL DEFAULT 'shared' CHECK (isolation_tier
  IN ('shared', 'dedicated'))`.
- `db_cluster_key text NOT NULL DEFAULT 'default'` — a **logical key
  only**. Connection strings stay in env (`BUSINESS_DATABASE_URL` is
  `default`; optional `BUSINESS_DATABASE_URLS` JSON map key → URL for
  others) and are **never stored in the database**.
- Catalog stays on the platform database for every tier — it is the
  global registry and the Account store (ADR 0008).

### `TenantDbResolver` behind the unchanged executor contract

- `shared/db` gains an internal `BusinessPoolRegistry` (never exported;
  lint-banned outside `shared/db`) and a `TenantDbResolver` mapping a
  tenant id → `db_cluster_key` — from `TenantContextValue.dbClusterKey`
  when present, otherwise from `TENANT_DIRECTORY` with a short-TTL
  cache.
- `TENANT_EXECUTOR` becomes a **routing executor implementing the same
  `TenantExecutor` interface**: `withTenant(tenantId, fn)` resolves the
  cluster, then runs the existing `createTenantExecutor(pool)` path
  (transaction-scoped `SET LOCAL`, RLS + FORCE unchanged). Business code
  and repositories do not change.
- Background jobs keep carrying only `tenant_id` (0007 cond 11);
  `withTenant()` routes them automatically.
- **Fail closed:** an unknown or unconfigured cluster key throws; the
  request or job fails. Until the migration runner iterates clusters,
  the runtime refuses every non-`default` key.

### What stays deferred

- Per-cluster migration iteration (`migrate apply|drift|coverage` over
  every configured cluster) and per-cluster schema-version reporting.
- Tenant move tooling (shared → dedicated: export, import, flip
  `db_cluster_key`, verify).
- Whether a dedicated cluster still enables RLS — the default is yes:
  the same migrations run everywhere, so isolation conditions hold on
  every cluster.

## Options considered

- **Keep 0007's deferral (separate edition/repo for dedicated).**
  Rejected: contradicts F3's one code path and makes the dedicated tier
  a fork.
- **Connection strings in `catalog.tenants`.** Rejected: secrets in the
  DB; 0007 cond 3 keeps credentials in env/secret stores.
- **Schema-per-tenant.** Rejected again (0007): search-path hygiene
  becomes the security boundary.
- **Logical cluster key + routing executor — chosen.** Zero business-
  code change; fail-closed default; one pool per cluster, never per
  tenant on the shared tier.

## Consequences

- `03` §2 Tenant gains the two columns and replaces the "No
  dbName/dbHostRef/schemaVersion" note with routing-key wording;
  `02` §4 gains a *Placement* bullet; `03` §11 executor wording names
  the routing seam.
- 0007 conditions 1–13 apply on every cluster; the "regulated
  enterprise" tier becomes `isolation_tier='dedicated'` in this repo.
- `TenantRecord` / `TenantContextValue` gain placement fields.
- Implementation: PR-E per the core-identity plan.
