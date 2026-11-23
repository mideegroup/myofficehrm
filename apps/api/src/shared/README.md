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
- `withTenant()` is constructed and exported here (Phase 1); the platform
  executor lives in `catalog/` via `db-catalog` and is never re-exported —
  no import path exists from business code to it or to DB drivers.
  `shared/` is the only bucket allowed DB drivers (closed denylist in
  `api-boundaries.mjs`); the raw pool never leaves this bucket.
- Enforced by `eslint-plugin-boundaries` (`tooling/eslint/api-boundaries.mjs`).
