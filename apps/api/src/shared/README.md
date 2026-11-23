# shared/

Infra + module registry/loader (spec 02 §5). Foundation layer — every
bucket may import `shared/`; `shared/` imports nothing from other buckets.

Boundary contract (AGENTS.md — normative, violations are review blockers):

> `platform/`, `hrm/`, `payroll/`, `studio/` use the tenant-scoped executor
> from the `shared/` registry only — business-DB access goes through
> `withTenant()`; the raw pool is never exported to application buckets

- Owns the cross-cutting seams: env-validated config (`config/`), request-ID
  interceptor (`request-id/`), canon error-envelope filter (`errors/`),
  `/health` probe.
- `withTenant()` is constructed and exported here (P1-T2, `adr/0004`):
  `db/tenant-executor.ts` hands repositories the `TENANT_EXECUTOR` token —
  the only data path business code ever sees. `db/runtime-pool.ts` owns the
  deployment's URL-keyed `pg.Pool` registry; `catalog/` shares it for
  platform-executor construction and nothing else reaches it
  (`importNames` + specifier bans in `api-boundaries.mjs`).
- `tenancy/` owns resolution policy: `TenantResolutionMiddleware` +
  `TenantResolver` (env/host-map/subdomain sources — never browser-supplied
  ids) → `TenantContext` (AsyncLocalStorage; jobs re-establish via
  `run()`). The catalog read is the `TENANT_DIRECTORY` port — defined here,
  implemented in `catalog/` through the platform executor, which is never
  re-exported back through this bucket.
- `shared/` is the only bucket allowed DB drivers (closed denylist in
  `api-boundaries.mjs`); the raw pool never leaves this bucket.
- Enforced by `eslint-plugin-boundaries` + `no-restricted-imports`
  (`tooling/eslint/api-boundaries.mjs`); docs/architecture/multi-tenancy.md
  is the explainer.
