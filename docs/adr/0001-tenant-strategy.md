# 0001 — Tenant Strategy: DB-per-tenant + Catalog

<!--
status: partially superseded by 0007 (2026-11-23)
decides: 00 §6 F6 (tenancy model), F7 (identity placement),
         F12 (multi-company), F13 (SaaS addressing), F14 (tenantId columns)
spec-of-record: 02 §4 (mechanics), 03 (two-DB model), 14 (ops), 07 §3 (isolation)
date: 2026-11-22
-->

> **Revision note (ADR 0007, 2026-11-23)** — this is a multi-decision
> backfill, not a single decision, so 0007 supersedes it *per row*, not
> wholesale:
>
> - **F6 tenancy/data placement → superseded.** Shared business DB +
>   PostgreSQL RLS + deployment-level isolation replaces
>   DB-per-tenant + catalog as the default.
> - **F7 identity placement → amended.** Credentials/users are now
>   tenant-scoped rows in the shared business DB — tenant-scoped still,
>   never catalog-authoritative. `IdentityStub`/`PlatformUser` unchanged.
> - **F12 multi-company → reaffirmed.** Multiple `LegalEntity` rows inside
>   ONE tenant scope — never multiple tenants.
> - **F13 SaaS addressing → reaffirmed.** Subdomain-per-tenant stands;
>   resolution now yields a `tenant_id` context, not DB routing.
> - **F14 → strengthened.** `tenant_id` is the mandatory isolation key on
>   every tenant-scoped row — no longer "uniformity only".
>
> The body below is the dated record of the decision as made; read it with
> the annotations above.

## Context

An HRM/payroll product serving three deployment modes (self-hosted,
SaaS, dedicated — F3) needs one tenancy model that makes isolation
infrastructural, supports per-tenant compliance ops (backup, export,
delete), and never depends on application-convention filtering for
security. The original shared-schema + `tenantId` + RLS design was
superseded (`00` §6 superseded table).

## Decision

**Database-per-tenant with a platform catalog DB.**

- Each tenant DB contains the tenant's complete world — users,
  credentials, employees, config, audit, sessions (F7/F8).
- The catalog DB holds only platform-owned or derived data: `Tenant`,
  `IdentityStub` (rebuildable, non-authoritative), `PlatformUser`,
  `Entitlement`, `UsageRecord`, `ProvisioningJob`, `PlatformAuditLog`.
- No cross-DB foreign keys or JOINs (`03` §1); reference data replicates
  into tenant DBs.
- Multi-company = multiple `LegalEntity` rows inside ONE tenant DB (F12)
  — never multiple tenants.
- `tenantId` columns retained on tenant entities for uniformity, events,
  analytics — not the isolation mechanism (F14).
- SaaS addressing = subdomain-per-tenant (F13).

## Options considered

- Shared schema + `tenantId` filtering (+ optional RLS) — rejected:
  isolation by convention; compliance ops become row-surgery; a missed
  predicate is a breach. Superseded (`00` §6).
- Schema-per-tenant — rejected: same isolation question at schema
  granularity without the per-DB operational boundary.
- DB-per-tenant — chosen: isolation by construction; backup/export/
  delete are single-DB operations; all three topologies are one code path.

## Consequences

- Tenant resolution is the remaining attack surface — the most tested
  code in the system (`02` §4, `07` §3, `08` §4).
- Cross-DB writes are orchestrated with reconciliation, not 2PC
  (`03` §11).
- Requires: client-per-tenant registry, template-clone provisioning,
  a fan-out migration runner keyed on `Tenant.schemaVersion` with
  expand-contract-only tenant migrations (`14` §3) — a breaking tenant
  migration is a defect.
- Drives the F10 ORM evaluation (client-per-tenant overhead) — see
  `adr/0003`.
