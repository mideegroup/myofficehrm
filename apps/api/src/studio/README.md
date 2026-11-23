# studio/

Configuration layer — declarative org customization (spec 02 §5, spec 04).

Boundary contract (AGENTS.md — normative, violations are review blockers):

> `platform/`, `hrm/`, `payroll/`, `studio/` use the tenant-scoped executor
> from the `shared/` registry only — business-DB access goes through
> `withTenant()`; the raw pool is never exported to application buckets

> `studio/` stores declarative JSON only — no executable content
> (spec 00 §3)

- May import `shared/` and `@myofficehrm/{contracts,types,sdk,studio-schemas}`
  — never `catalog/` or sibling domain buckets, never `@myofficehrm/db-*`
  directly.
- Enforced by `eslint-plugin-boundaries` (`tooling/eslint/api-boundaries.mjs`).
