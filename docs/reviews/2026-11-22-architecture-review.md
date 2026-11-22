# MyOfficeHRM Architecture Review

<!--
status: normative
version: 0.2
owner: product owner
class: review record — point-in-time assessment, not living spec
depends-on: spec 00–17 (full set), reviews/2026-11-architecture-readiness
last-updated: 2026-11-22
-->

> Scoped to the spec/canon review 2026-11-22 — findings against the
> external design-system POC were elided; the unabridged report is
> archived outside this repo.

## Executive Summary

### Overall architecture score

**8.4 / 10**

The MyOfficeHRM architecture is coherent, well-governed, and sufficiently complete to begin **Phase 0 foundation implementation**. The DB-per-tenant model, catalog/tenant split, tenant-local identity, modular monolith, public ESS/BFF contract, metadata-driven configuration model, deployment strategy, open-core premium model, and design-system direction are aligned across the reviewed documents.

It is **not yet ready for broad feature implementation**. Several decisions are intentionally deferred to named gates and should be resolved before the affected implementation phases.

### Architecture readiness assessment

| Area | Assessment |
|---|---|
| Architecture phase | Mostly complete |
| Phase 0 repo/foundation | Ready |
| Phase 1 tenancy/auth | Ready after ORM and tenant-resolution gates |
| V1 feature implementation | Requires scheduled module specs one phase ahead |
| Premium/payroll/mobile | Directionally ready; later ADRs/spec decisions required |

### Key strengths

- Strong constitutional source of truth in `00-Vision-and-Constitution.md`.
- DB-per-tenant strategy is consistently applied across specs, ADRs, security, testing, deployment, and operations.
- Catalog DB is correctly limited to platform-owned or derived data; tenant DB owns identity, sessions, HR data, config, audit, and compliance data.
- Authentication and authorization are architecture-level concerns, with mandatory field-level controls for sensitive HR/payroll data.
- Module boundaries, provider interfaces, outbox events, and `packages/sdk` form a credible extensibility and premium-package seam.
- Configuration is disciplined: metadata selects validated, developer-controlled components and never executes arbitrary JS, SQL, HTML, CSS, or React.
- ESS/BFF contract is public, versioned, capability-driven, and suitable for the shared mobile app.
- Deployment preserves one code path across self-hosted, SaaS, and dedicated modes.
- The design-system approach (token, scheme, dark-mode, Radix/Tailwind) is proven in an external POC.

### Key risks

- ORM decision is unresolved; specs mainly name Prisma while roadmap recommends Drizzle pending spike.
- Tenant resolution is the main isolation attack surface and still needs concrete implementation design.
- Entitlement mechanism is provisional while entitlement foundations are scheduled early.
- Config/metadata details are intentionally deferred and must be resolved before config-engine implementation.
- The design POC violated spec 17 opacity rules (resolved — `17` §4 amended, v0.2).
- ADR coverage is intentionally thin; several upcoming implementation-shaping decisions should become ADRs.
- Premium package lifecycle, SDK compatibility, signing, and private-package supply-chain controls need more detail before commercial work.

---

## Architecture Completeness Review

### Documentation governance and decision model

**Completeness:** High  
**Consistency:** Mostly consistent  
**Readiness:** Ready for Phase 0 with cleanup

The docs have a clear hierarchy: `00` is the constitution and live decision log; specs are normative; ADRs record decisions; architecture docs explain implemented code; roadmap/review docs operationalize the specs.

Gaps: `00` document map omits spec `17`; root `AGENTS.md` says specs are `00-16`; spec `10` header still says D1 is open; ORM wording should be harmonized after ADR `0003`.

### Multi-tenant strategy

**Completeness:** High  
**Consistency:** High  
**Readiness:** Ready after ORM spike and resolver design

DB-per-tenant plus catalog is a strong fit. Isolation is infrastructural; tenant DBs contain the tenant's complete world; catalog is platform-owned or derived; `IdentityStub` is rebuildable; multi-company is inside one tenant via `LegalEntity`; `tenantId` is retained for uniformity/events/analytics, not isolation; cross-DB joins/FKs are prohibited; tenant migrations are fan-out and expand-contract.

Main gap: resolver/client-registry/cache behavior needs concrete design before Phase 1.

### Authentication, authorization, and catalog boundary

**Completeness:** Medium-high  
**Consistency:** High  
**Readiness:** Ready after D7 reconfirmation and detail design

The catalog/tenant boundary is clear. Catalog owns tenant registry, derived identity index, platform users, entitlements, metering, provisioning jobs, and platform audit. Tenant DB owns users, credentials, sessions, employees, roles, config, audit, files, workflows, and settings.

The auth model is consistent: tenant-local credentials/sessions, web cookie+CSRF, BFF/mobile OIDC-shaped auth-code+PKCE, rotating hashed refresh tokens, early MFA/TOTP, and SSO/SCIM as premium extension. Authorization is also strong: RBAC, scoped roles, manager scope, and field groups are correctly specified.

Missing details before implementation:

- Access-token format, claims, audience, and scope model.
- Signing key placement and rotation.
- Password reset/account recovery.
- Anti-enumeration for hosted tenant discovery.
- Field-group enforcement across DTOs, repositories, reports, exports, audit payloads, and BFF responses.
- Manager-scope edge cases.
- Idempotent cross-DB reconciliation for invite/user/stub sync, entitlement snapshots, metering, tenant deletion, and IdentityStub rebuild.

### Module boundaries and extensibility

**Completeness:** High  
**Consistency:** High  
**Readiness:** Ready once boundary lint exists

The modular monolith is well designed. API buckets, provider interfaces, transactional outbox, thin BFF, declarative studio, `packages/sdk`, and no cross-domain table reads are consistent.

Risk: enforce the rules with Phase-0 boundary lint rather than relying on documentation.

### Configurable-platform and metadata-driven design

**Completeness:** Medium  
**Consistency:** High  
**Readiness:** Sufficient for Phase 0; not build-ready for Phase 4

The platform supports configurability without becoming a CMS or low-code runtime. It covers custom fields, forms, layouts, menus, dashboards, themes, workflows, reports, component registry, `schemaVersion`, export/import, audit, and graceful degradation.

Required before Phase 4: `CustomFieldValue` storage shape, config schema/validation strategy, definition migration strategy, component registry contract, report schema/governor limits, and `ThemeToken` persistence shape.

### Workflow, reporting, and integration

**Completeness:** Medium-high  
**Consistency:** Mostly high  
**Readiness:** Ready with module specs

Workflow/outbox/provider/reporting architecture is sound. One approval abstraction across leave, attendance corrections, expenses, and future modules is the correct constraint. The report query governor is an important safety control.

Gap: module specs must lock down the Phase 3 minimal approval core and Phase 5 full workflow expansion.

### Theme and design-system architecture

**Completeness:** High  
**Consistency:** Medium-high  
**Readiness:** Ready for extraction after cleanup

The design system is strong: `colourmap.json` is the source of truth; Vite generates scheme CSS; CSS custom properties map to Tailwind utilities; `.dark` and `data-scheme` compose correctly; Inter is bundled; primitives provide a useful baseline.

POC mismatches: opacity modifiers on token colors (`hover:bg-primary/85`, `bg-success/10`, `ring-destructive/30`, `hover:bg-muted/60`, `bg-foreground/40`) contradicted spec 17; no automated token/contrast validation exists; inline swatch hex stays workshop-only.

> **Resolved 2026-11-22:** spec `17` §4 amended (v0.2) — alpha usages
> matching the enumerated exception table (scrim, status tints, ring,
> placeholder, disabled) are legitimate as-is; hover alphas are replaced
> with dedicated hover/active tokens during extraction (P0-T3).

### Deployment, packaging, and operations

**Completeness:** Medium-high  
**Consistency:** Mostly high  
**Readiness:** Ready for Phase 0/1 foundations

The three deployment modes share one code path. Self-hosted simplicity is preserved with a Postgres-only baseline. Provisioning, migration fan-out, backups, tenant export, deletion, support access, observability, and demo ops are addressed.

Gaps: migration rollback boundaries, backup encryption/restore verification, file-object export/restore format, custom-domain certificate lifecycle, metering idempotency, and tenant deletion retention/export policy.

### Premium-pack architecture

**Completeness:** Medium-high  
**Consistency:** High  
**Readiness:** Ready for foundation; not commercial-launch-ready

The open-core model is credible: V1 is free, premium code is outside the OSS artifact, private packages load through SDK, and entitlements snapshot into tenant DB settings.

Remaining decisions: D4 entitlement confirmation, signed license token schema, instance binding, offline validation, phone-home privacy, SDK semver/compatibility, and private-package supply-chain controls.

### Payroll and statutory packs

**Completeness:** Medium-high  
**Consistency:** High  
**Readiness:** Roadmap-ready, not build-ready

Payroll is correctly modeled as a jurisdiction-agnostic engine consuming pipeline inputs, with statutory packs carrying country knowledge. Determinism, golden vectors, YTD snapshots, locked run immutability, and pack version pinning are strong decisions.

Required before build: formula DSL, rounding matrix, approved function registry governance, pack signing/publishing infrastructure, and ATO/STP provider design.

### ESS API, BFF, and mobile

**Completeness:** Medium-high  
**Consistency:** High  
**Readiness:** Ready for contract-first implementation

The ESS contract is versioned, capability-driven, and generic enough for third-party implementations. It supports the shared mobile app and protects self-hosted version skew.

Open point: decide whether ESS web dogfoods `/bff/v1` or uses platform REST before ESS implementation.

### Testing and ADRs

**Completeness:** High for tests; Medium for ADRs  
**Consistency:** High  
**Readiness:** Ready for Phase 0

Testing targets the right risks: tenant-resolution abuse, field-group bypass, session rotation, file quarantine, migration compatibility, config schema loading, BFF degradation, and payroll golden vectors. Automate these early in CI.

Reviewed ADRs `0001` and `0002` accurately reflect the specs. ADR `0003` for ORM selection is required before durable data-access work. Recommended later ADRs: entitlement mechanism, tenant resolver/client registry, ThemeToken shape, payroll DSL/function registry, statutory pack signing, and SDK compatibility policy.

---

## Recommendations

| # | Priority | Reason | Recommendation | Expected Impact |
|---|---|---|---|---|
| 1 | High | F10 is unresolved and docs mix Prisma/Drizzle language. | Run Phase-0 ORM spike, publish ADR `0003`, update `00`, and harmonize specs/roadmap. | Prevents data-access and migration-runner rework. |
| 2 | High | Tenant resolution is the main isolation attack surface. | Produce tenant-resolution/client-registry design covering cache, stale rows, suspension/deletion, custom domains, self-hosted mode, and failure behavior. | Reduces cross-tenant breach risk. |
| 3 | High | Entitlement is provisional but scheduled early. | ~~Reconfirm D4~~ and define token schema, signing, binding, offline validation, phone-home privacy, grace behavior, and key rotation. **Partially done:** D4 → decided 2026-11-22 (offline validation; phone-home optional + default-off; air-gapped supported; 30d grace; SaaS = catalog-managed records — `00` §6, `12` §4). Token schema design remains → ADR 0005. | Avoids hard-to-change licensing behavior. |
| 4 | High | Field-level security must apply outside CRUD. | Define field-group enforcement for DTOs, repositories, reports, exports, audit payloads, and BFF. | Prevents sensitive-data leaks. |
| 5 | High | Boundary rules can decay without automation. | Implement boundary lint in Phase 0 for catalog/tenant access, cross-domain imports, BFF thinness, studio rules, and premium seams. | Turns prose rules into checks. |
| 6 | High | Metadata configuration needs version discipline. | Resolve `CustomFieldValue`, config migrations, component registry, and `ThemeToken` shape before Phase 4. | Prevents config compatibility debt. |
| 7 | High | Migration fan-out is operationally complex. | Specify migration failure states, retry/resume, rollback boundary, compatibility tests, and backup guidance before Phase 1. | Lowers upgrade risk. |
| 8 | Medium | Theme primitives violate spec 17 opacity rules. | ~~Replace opacity states with solid step tokens or add explicit exceptions~~ **Done:** spec `17` §4 amended (v0.2) — exceptions enumerated for non-hover cases; hover alphas get dedicated tokens at extraction (P0-T3). | Aligns implementation with theming contract. |
| 9 | Medium | Design POC lacks validation. | Add typecheck, JSON schema validation, contrast checks, and storybook build checks during extraction. | Prevents token regressions. |
| 10 | Medium | ESS web contract choice is ambiguous. | Decide whether ESS web uses `/bff/v1` or platform REST before ESS build. | Avoids duplicate ESS semantics. |
| 11 | Medium | Workflow split could drift. | In `modules/leave.md`, define minimal approval scope and migration path to full workflow. | Prevents parallel approval engines. |
| 12 | Medium | Premium packages require stable SDK operations. | Define SDK semver, registration lifecycle, expired/missing package behavior, and supply-chain controls. | Reduces commercial launch risk. |
| 13 | Medium | Payroll correctness decisions are deferred. | Create ADRs/module decisions for DSL, function registry, rounding matrix, and pack signing before payroll build. | Improves auditability and correctness. |
| 14 | Medium | Cross-DB reconciliation is not detailed. | Define idempotent reconciliation for invite/user/stub, deletion, entitlement snapshots, and metering. | Makes non-2PC workflows reliable. |
| 15 | Medium | Some documentation metadata is stale. | ~~Clean `00` map missing `17`, AGENTS `00-16`, spec `10` D1 header, and Prisma-specific notes after F10.~~ **Done (first three):** `00` §7 map + `03` title, AGENTS.md range, `10` header fixed 2026-11-22; Prisma sweep remains post-F10. | Reduces developer/agent confusion. |
| 16 | Low | Later modules contain `TBD` edition tags. | ~~Require free/premium decisions before any TBD module enters planning.~~ **Done:** rule added to spec `05` (v0.3) — TBD rows cannot enter planning until the edition ruling lands in `00` §6. | Avoids hidden edition decisions. |
| 17 | Low | Design POC mixes marketing and product design-system artifacts. | **Done (scope):** extraction boundary recorded — design artifacts port to `packages/theme`/`packages/ui`/`apps/storybook`; marketing out of scope (roadmap §1.3, P0-T3). | Prevents token/brand forks. |
| 18 | Low | Prior readiness review is optimistic. | Treat it as a prior gate record while still executing Phase-0 gates. | Preserves governance discipline. |

---

## Final Verdict

**Minor Gaps Remaining**

The architecture is sufficiently complete to begin **Phase 0 foundation implementation**. The remaining issues are mostly named gates, documentation cleanup, or phase-local decisions rather than fundamental redesign requirements.

Before broad feature development begins, complete the Phase-0 gates: ORM ADR, provisional-decision reconfirmation, theme extraction cleanup, boundary linting, and migration-runner design. After those are complete, MyOfficeHRM will be well positioned for Phase 1 tenancy/auth implementation.
