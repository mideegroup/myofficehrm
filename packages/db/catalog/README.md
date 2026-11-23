# @myofficehrm/db-catalog

Catalog schema + platform executor — platform-global data only
(`03` §2): `Tenant`, `IdentityStub`, `PlatformUser`,
`PlatformSession`, `Entitlement`, `UsageRecord`, `ProvisioningJob`,
`PlatformAuditLog`, `PlatformSetting`. No RLS policy — platform-global
by definition (`adr/0007`); `tenant_id` where present is a plain
`Tenant` reference, never an isolation key. `catalog/` accesses it
via the platform executor only — never `withTenant()`, never the
`db/business` package (AGENTS.md boundary). ORM = Drizzle (F10 →
`adr/0003`).

## As built (P1-T1)

`src/schema.ts` is the Drizzle table set (the `.` export) mirroring
the catalog migrations `0001`–`0009` that live in
`@myofficehrm/db-business/migrations/` — the single coordinated
sequence is owned by db-business, not here.

## Not yet here

- The platform executor + `pg` driver — they land with the executor
  construction card (both dropped as dead deps: nothing in this
  package imports `pg` yet; `drizzle-orm/pg-core` covers the schema
  definitions).
