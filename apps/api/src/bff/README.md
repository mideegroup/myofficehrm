# bff/

ESS contract surface (spec 13) — thin.

Boundary contract (AGENTS.md — normative, violations are review blockers):

> `bff/` contains controllers + DTO mapping only; delegates to domain
> modules

> premium code never lives in this repo; registered via the `packages/sdk`
> module interface

- May import `shared/`, `@myofficehrm/contracts` (canon wire shapes), and
  domain modules it delegates to (`platform/ studio/ hrm/ payroll/`).
- Never `catalog/` (platform-internal — request-time entitlement reads hit
  the `TenantSetting` snapshot, spec 02 §4/§6) and never `@myofficehrm/db-*`
  (no persistence in the thin layer).
- Enforced by `eslint-plugin-boundaries` (`tooling/eslint/api-boundaries.mjs`).
