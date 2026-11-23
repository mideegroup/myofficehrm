# catalog/

Catalog-DB modules only — tenant registry, identity index, entitlements,
metering, platform audit (spec 02 §5, spec 03 §2).

Boundary contract (AGENTS.md — normative, violations are review blockers):

> `catalog/` accesses the catalog DB only — via the platform executor
> (no tenant context), never through `withTenant()`, never the
> `db/business` package

- May import `shared/` and `@myofficehrm/db-catalog` — never
  `@myofficehrm/db-business`, never other buckets' internals.
- The platform executor is constructed here (P1-T2, `adr/0004`):
  `platform-executor.ts` builds `createPlatformExecutor` on the shared
  pool registry behind the `PLATFORM_EXECUTOR` token — consumed only
  inside this module, never exported, never re-exported through
  `shared/`. `tenant-directory.ts` implements `shared/`'s
  `TENANT_DIRECTORY` port over it so tenant resolution can read
  `catalog.tenants` without `shared/` importing this bucket.
- Never goes through `withTenant()` — tenant-executor names are
  `importNames`-banned for this bucket; query composition lives in
  `db-catalog` query helpers (the driver denylist bars Drizzle
  operators here too).
- Enforced by `eslint-plugin-boundaries` + `no-restricted-imports`
  (`tooling/eslint/api-boundaries.mjs`).
