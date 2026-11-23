# platform/

Business-DB platform services, incl. workflows (spec 02 §5).

Boundary contract (AGENTS.md — normative, violations are review blockers):

> `platform/`, `hrm/`, `payroll/`, `studio/` use the tenant-scoped executor
> from the `shared/` registry only — business-DB access goes through
> `withTenant()`; the raw pool is never exported to application buckets

> cross-domain reads go through contracts or events, never direct table
> access

- May import `shared/` and `@myofficehrm/{contracts,types,sdk}` — never
  `catalog/` or sibling domain buckets, never `@myofficehrm/db-*` directly.
- Enforced by `eslint-plugin-boundaries` (`tooling/eslint/api-boundaries.mjs`).
