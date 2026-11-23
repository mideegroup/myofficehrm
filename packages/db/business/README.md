# @myofficehrm/db-business

Shared business DB schema + scoped executor + migration runner (`03` §11,
`adr/0007`): one shared schema for all tenants — every tenant-scoped row
carries `tenant_id` and sits behind PostgreSQL RLS (`ENABLE` + `FORCE`).
Application code never sees the raw pool: domain buckets get a
tenant-scoped executor via `withTenant(tenantId, fn)` — `SET LOCAL
app.current_tenant_id` inside the transaction — while catalog data uses
the separate platform executor from `db/catalog`. Migrations apply once
per deployment to the single business schema, expand-contract only —
no fan-out, no `Tenant.schemaVersion`. Never imported by `catalog/`
(AGENTS.md boundary). ORM = Drizzle (F10 → `adr/0003`) — **do not install
an ORM here yet** (P0-T2 non-goal).
