# hrm/

Core HR — employees, org, leave, attendance, documents (spec 02 §5).

Boundary contract (AGENTS.md — normative, violations are review blockers):

> `platform/`, `hrm/`, `payroll/`, `studio/` use the tenant client from the
> `shared/` registry only

> cross-domain reads go through contracts or events, never direct table
> access

- May import `shared/` and `@myofficehrm/{contracts,types,sdk}` — never
  `catalog/` or sibling domain buckets (`platform/`, `studio/`, `payroll/`),
  never `@myofficehrm/db-*` directly.
- Enforced by `eslint-plugin-boundaries` (`tooling/eslint/api-boundaries.mjs`).
