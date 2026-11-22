# @myofficehrm/db-tenant

Tenant DB schema + client + migration runner (`03` §11): identical schema
across every tenant DB; migrations fan out keyed on `Tenant.schemaVersion`,
resumable, expand-contract only. Consumed via the `shared/` client registry —
never imported by `catalog/` (AGENTS.md boundary). ORM decided by F10 spike →
`adr/0003` — **do not install an ORM here yet** (P0-T2 non-goal).
