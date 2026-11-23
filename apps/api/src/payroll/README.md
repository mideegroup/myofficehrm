# payroll/

Engine + statutory pack loader (spec 02 §5, spec 15).

Boundary contract (AGENTS.md — normative, violations are review blockers):

> `payroll/` never imports `hrm/` internals — inputs via published
> interfaces/outbox events (spec 05 §4)

> `platform/`, `hrm/`, `payroll/`, `studio/` use the tenant-scoped executor
> from the `shared/` registry only — business-DB access goes through
> `withTenant()`; the raw pool is never exported to application buckets

- May import `shared/` and `@myofficehrm/{contracts,types,sdk}` — never
  `catalog/` or sibling domain buckets, never `@myofficehrm/db-*` directly.
- Enforced by `eslint-plugin-boundaries` (`tooling/eslint/api-boundaries.mjs`).
