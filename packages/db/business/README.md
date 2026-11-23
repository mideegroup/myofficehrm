# @myofficehrm/db-business

Shared business DB schema + productized migration runner (`03` §11,
`adr/0007`): one shared schema for all tenants — every tenant-scoped
row carries `tenant_id` and sits behind PostgreSQL RLS (`ENABLE` +
`FORCE`, `PRIMARY KEY (tenant_id, id)`, composite FKs
`ON DELETE CASCADE`, the sargable `nullif(current_setting(...))`
predicate in `USING` + `WITH CHECK`, DML grants to `app_runtime`).
Migrations apply once per deployment to the single business schema,
expand-contract only — no fan-out, no `Tenant.schemaVersion`. Never
imported by `catalog/` (AGENTS.md boundary). ORM = Drizzle (F10 →
`adr/0003`).

## Layout

- `src/schema.ts` — the Drizzle table set (the `.` export) mirroring
  the SQL canon for the business-identity domain (users/roles/
  permissions/sessions/tokens/policies — spec `03` §3).
- `src/migrate/` — the productized single-DB migration runner (the
  P0-T7 spike, productized at P1-T1). CLI:
  `pnpm -F @myofficehrm/db-business migrate
  <bootstrap|apply|status|coverage|isolation|compat|reset>` — flags
  and env-only connection strings are documented in `cli.ts`/
  `config.ts`; `--kill-at`/`--error-at` are verification flags only.
- `migrations/` — the one coordinated numbered sequence
  (`NNNN_<catalog|business>_<name>.sql`, contiguous from 0001 —
  catalog `0001`–`0009`, business-identity `0010`–`0021`) plus
  `policy-coverage.json`, the coverage check's table enumeration.
- `compat/` — the vN−1 query surface replayed by `migrate compat`
  (spec `08` §3 / `14` §3).
- `Dockerfile` — the one-shot `migrate` service `docker-compose.yml`
  runs before api start (build context: repo root).

## Not yet here

- `withTenant()` tenant-scoped executor + raw pool — lands with the
  shared/executor construction card; application code still sees no
  pool, and this package exports schema only.
