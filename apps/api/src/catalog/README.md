# catalog/

Catalog-DB modules only — tenant registry, identity index, entitlements,
metering, platform audit (spec 02 §5, spec 03 §2).

Boundary contract (AGENTS.md — normative, violations are review blockers):

> `catalog/` imports only the catalog PrismaClient; never the tenant client

- May import `shared/` and `@myofficehrm/db-catalog` — never
  `@myofficehrm/db-tenant`, never other buckets' internals.
- Enforced by `eslint-plugin-boundaries` (`tooling/eslint/api-boundaries.mjs`).
