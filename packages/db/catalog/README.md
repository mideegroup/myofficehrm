# @myofficehrm/db-catalog

Catalog schema + platform executor — platform-global data only (`03` §2):
`Tenant`, `IdentityStub`, `PlatformUser`, `Entitlement`, `UsageRecord`,
`ProvisioningJob`, `PlatformAuditLog`. No RLS policy — platform-global
by definition (`adr/0007`); `tenant_id` where present is a plain
`Tenant` reference, never an isolation key. `catalog/` accesses it via the
platform executor only — never `withTenant()`, never the `db/business`
package (AGENTS.md boundary). ORM = Drizzle (F10 → `adr/0003`) —
**do not install an ORM here yet** (P0-T2 non-goal).
