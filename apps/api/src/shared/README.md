# shared/

Infra + module registry/loader (spec 02 §5). Foundation layer — every
bucket may import `shared/`; `shared/` imports nothing from other buckets.

Boundary contract (AGENTS.md — normative, violations are review blockers):

> `platform/`, `hrm/`, `payroll/`, `studio/` use the tenant client from the
> `shared/` registry only

- Owns the cross-cutting seams: env-validated config (`config/`), request-ID
  interceptor (`request-id/`), canon error-envelope filter (`errors/`),
  `/health` probe.
- The tenant-client registry lands here (Phase 1) — it is why `shared/` is
  the one bucket allowed `@myofficehrm/db-*` imports.
- Enforced by `eslint-plugin-boundaries` (`tooling/eslint/api-boundaries.mjs`).
