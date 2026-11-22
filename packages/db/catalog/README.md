# @myofficehrm/db-catalog

Catalog DB schema + client — platform-owned data only (`03` §2): `Tenant`,
`IdentityStub`, `PlatformUser`, `Entitlement`, `UsageRecord`,
`ProvisioningJob`, `PlatformAuditLog`. `catalog/` imports only this client,
never the tenant client (AGENTS.md boundary). ORM decided by F10 spike →
`adr/0003` — **do not install an ORM here yet** (P0-T2 non-goal).
