# myOfficeHRM — Development Plan & Task Template

<!--
status: normative
version: 0.4
owner: product owner
depends-on: 00 (decision log), 05 (module map — this doc is build ORDER, not scope)
last-updated: 2026-12-12
-->

## 1. Rule

Small, reviewable phases with explicit acceptance criteria. No "build the
HRM" tasks. `00` §9 applies: when a task is tempted to decide differently
than the decision log — stop, raise it, update the log first.

## 2. Phase 0 — Gating + Foundation

**Prerequisites (decision-log gates, before code):** D1 license direction ·
F-series confirmed · D9 monorepo · D11 design system. Open items may remain
open — but every provisional default in `00` is re-confirmed by the owner.

Build: monorepo (pnpm + Turborepo) · NestJS api · React+Vite web ·
TypeScript config · PostgreSQL · ORM per F10 (`adr/0003` — Drizzle;
decided via the P0-T6 multi-DB spike vs Prisma) · Docker · env config ·
CI (incl. SBOM) ·
test framework · coding standards · TZ/locale/money foundation (`02` §8) ·
initial docs.

No HR business features in this phase.

## 3. Phase 1 — Identity, Tenancy & Entitlement Foundation

> **Revised 2026-12-12 — core identity rework (`adr/0008`/`0009`/`0010`):**
> the list below is the Phase-1 build record. The identity foundation is
> being rebuilt as follows:
>
> | As built (Phase 1) | Target |
> |---|---|
> | `IdentityStub` | `TenantMembership` index |
> | `PlatformUser` = vendor operators | global **Account** + operator grants |
> | per-tenant credentials | Account-held credentials/MFA/recovery codes, platform sessions + the two-step `select-tenant` exchange |
> | `User` with credentials | tenant **security principal** (`user`/`api_user`/`system_job`/`support`) |
> | `Session` with refresh hash | tenant session (child of a platform session) |
> | `ApiKey` with `scopes` | key bound to an `api_user` principal |
>
> Added: the uniform ownership/audit tail with composite actor FKs on
> every tenant-scoped business table, and the placement routing seam.
>
> Delivery: core-identity PR-B (principals + audit tail + actor FKs +
> `scope_type`), PR-C (Accounts + exchange), PR-D (account recovery
> hardening), PR-E (placement). Phase-1 acceptance below then reads
> "auth works through the global Account + tenant entry".

Build: catalog schema (Tenant, IdentityStub, PlatformUser, Entitlement,
UsageRecord, ProvisioningJob, PlatformAuditLog) · business schema foundation
(User/Role/Permission/UserRole/Session/ApiKey — tenant-scoped rows) ·
authentication (per-tenant) · sessions (F8) · **tenant resolution →
`tenant_id` context + the scoped executor (`withTenant` + `SET LOCAL`) and
the platform executor** · **RLS posture: policies + `FORCE` + runtime role
`NOSUPERUSER NOBYPASSRLS`, role separation, CI schema-policy coverage test**
(`adr/0007` — all 13 conditions) · **tenant provisioning (INSERT +
tenant-scoped seed + ProvisioningJob)** · **single-DB migration apply for
catalog + business schemas** · entitlement service reading catalog/
license token → `TenantSetting` snapshot · audit foundation (hash-chained).

Acceptance: auth works per tenant · protected endpoints enforce permissions
· **cross-tenant access is denied by enforced RLS and the
resolution + executor path is attack-tested** (`07` §3, `08` §4 — policy
coverage, connection-reuse through the production role, deny matrix) ·
provisioning creates a working tenant · migrations apply expand-contract
on the shared schema.

*Phase 1 is deliberately heavy — it absorbed the entire RLS posture
(`adr/0007` conditions 1–9); that is the price and the point of shared
schema done defensibly.*

## 4. Phase 2 — Employee Core

Employee (+ userId link, lifecycle events, addresses, compensation records,
bank accounts, tax identifiers) · Employment · LegalEntity · Departments ·
Positions · Grades · CostCenters · Locations · WorkSchedule ·
HolidayCalendar · Documents + FileObject pipeline · Notes · Contacts ·
Dependants · Delegation · **CSV import** · field-group permissions live.

## 5. Phase 3 — Leave (before full config engine — `05` sequencing)

LeaveType · LeavePolicy · LeaveEntitlement · LeaveBalance · LeaveRequest ·
LeaveAdjustment · approvals via workflow engine · calendar · holidays ·
ESS self-service surface. The pipeline contracts (`05` §4) are stubbed:
attendance/payroll consume the same interfaces later.

## 6. Phase 4 — Configuration & UI Engine

Custom fields/values · form definitions/sections/fields · validation ·
conditional visibility · then layout/menu/dashboard/theme builders +
component registry + `schemaVersion` handling (`04` §9).

## 7. Phase 5 — Workflow + Reporting

Internal workflow engine (all approvals migrate onto it) · report
definitions → table + CSV with query governor (`06` §3) · webhooks on
outbox events.

## 8. Phase 6 — Attendance (V1.1)

Clock events · timesheets · shifts basic · overtime · corrections ·
approval — consuming leave day-status per `05` §4.

## 9. Phase 7 — Commercial Track (V1.5)

Entitlement enforcement end-to-end · private-package channel (D17) · SaaS provisioning/
metering/billing (`14`) · payroll framework + statutory pack #1 (`15`) ·
ESS contract v1 (`13`) + mobile v1 (`16`) · SSO pack if D12 says
mid-market.

## 10. Phase 8 — Extensibility

Provider interfaces · plugin contracts · integration architecture ·
developer docs.

## 11. Task Template

```text
TASK TITLE:

Objective:
Describe exactly what should be achieved.

Context:
Existing architecture, relevant modules, decision-log IDs this task
implements or must respect (e.g. "F6 tenancy", "D4 entitlement").

Requirements:
Functional requirements.

Database:
Catalog vs business DB, tenant-scoped rows (`tenant_id` + RLS policy on
new tables — `adr/0007`), migrations (expand-contract!), entities, indexes.

API:
Endpoints, validation, authorization incl. field groups.

UI:
Screens, components, states.

Security:
AuthN, authZ, tenant-resolution requirements, sensitive-field handling.

Tests:
Unit, integration, contract/compat, security tests.

Acceptance Criteria:
Objectively verifiable.

Non-Goals:
What must NOT be changed.

Before Finishing:
- typecheck / lint / tests
- review migration (expand-contract for the business schema)
- review authorization + field groups
- review tenant resolution usage — `withTenant()` for business data,
  platform executor for catalog, never session-level `SET`
- update documentation + decision log if a decision changed
```

## 12. Working Rules

- Inspect existing architecture before changing it · reuse abstractions ·
  no duplicated services/components · justify new dependencies · tests with
  features · run all checks before finishing · update docs · never weaken
  authorization · never expose secrets · document new patterns · avoid
  unrelated refactors · keep tasks reviewable.
