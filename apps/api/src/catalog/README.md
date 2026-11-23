# catalog/

Catalog-DB modules only — tenant registry, identity index, entitlements,
metering, platform audit (spec 02 §5, spec 03 §2).

Boundary contract (AGENTS.md — normative, violations are review blockers):

> `catalog/` accesses the catalog DB only — via the platform executor
> (no tenant context), never through `withTenant()`, never the
> `db/business` package

- May import `shared/` and `@myofficehrm/db-catalog` — never
  `@myofficehrm/db-business`, never other buckets' internals.
- Enforced by `eslint-plugin-boundaries` (`tooling/eslint/api-boundaries.mjs`).
