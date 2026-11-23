# myOfficeHRM — Commercial Model

<!--
status: normative
version: 0.3
owner: product owner
depends-on: 00 (F2, D1–D6, D10, D12)
last-updated: 2026-11-23
-->

How myOfficeHRM makes money while the core stays open. This document is
**strategy-class**: it sets direction and boundaries; normative mechanics live
in `02` (entitlement service), `14` (billing/metering ops), `10` (license &
CLA files).

---

## 1. Model Summary

- **Open-core**: the core platform is open source (license per `00` D1);
  premium extensions are closed source, shipped as private packages (D17).
- **Three deployment modes** (`00` F3): self-hosted · hosted multi-tenant
  SaaS · dedicated single-tenant hosted. One code path; the difference is
  operations and entitlements.
- **Revenue principle**: monetize operations, compliance, jurisdiction
  content, and convenience — never cripple the self-hosted core. Communities
  punish bait-and-switch; the funnel depends on the free tier being genuinely
  sufficient for a small organisation.
- **V1 ships fully free** (`00` D2a) — the first revenue surface lands at
  V1.5. Monetization differs by deployment and entitlement, never by fork:
  one core codebase, three topologies — the OSS artifact ships zero premium
  code; premium adds packages (D17), it never forks.

## 2. License & Contribution

**Decided (D1): AGPL-3.0 core + CLA + commercial terms on premium packages**
(private packages — D17). LICENSE + CLA text written at publication;
CLA-assistant enforced before any external PR.

- The license governs the **core only**; premium packages ship under
  commercial terms regardless.
- Dual-licensing requires a **CLA** (Contributor License Agreement), not just
  a DCO — a DCO certifies the right to contribute; a CLA grants the
  relicensing rights the commercial edition needs. Enforce via CLA-assistant
  bot on every PR from day one; retroactive CLA collection is painful.
- Rejected defaults: MIT/Apache-2.0 (no SaaS protection — anyone can host and
  resell the free core, undercutting our own SaaS); BSL (not OSI-approved —
  breaks the "open source" claim the model depends on).
- **Trademark** (F1 decided): "myOfficeHRM & Payroll" — vendor MiDee Group
  Pvt Ltd, domain held; documented collisions (Myoffice HRM, miOffice) accepted
  as known risk. The name and marks are not licensed with the code —
  self-hosters may not present a rebranded fork as myOfficeHRM; white-label
  rights are a premium feature.

## 3. Edition Boundary

Status: **D2a decided — V1 ships fully free.** **D2b narrowed** — the
post-V1.5 premium boundary (candidate split below) defers final ruling to
before statutory pack #2; the mobile app entitlement is committed now (D5).

Rule: *a ~30-person organisation can run real HR end-to-end on the free
edition alone.* If a proposed premium feature is required for that to be
true, it is free.

### Free / open-source core

| Area | Includes |
|------|----------|
| Platform | auth (incl. MFA), users/roles/permissions, audit log (existence), notifications (in-app + email), org settings |
| HR core | employees, employment history, org structure (entities/depts/positions/grades/locations/cost centers), documents, notes, contacts, dependants, skills, qualifications, addresses, compensation records, lifecycle events |
| Business | leave (full: types, policies, accruals, balances, approvals, calendars), basic attendance (clock, timesheet view, corrections), approvals workflow engine (internal model) |
| Config | custom fields, form builder, dashboards, menus, themes, layouts, report definitions (table + CSV export) |
| ESS | self-service profile, leave requests/balances, approvals, documents, payslip access (when payroll runs) |
| Payroll | **engine + ONE launch-jurisdiction statutory pack** — free users get a payroll that actually works; the content moat is packs #2+ |
| Extensibility | plugin SDK, provider interfaces, webhooks, REST + ESS/BFF API |

### Premium candidates (private packages) — boundary finalized before pack #2

| Module | Why premium |
|--------|-------------|
| SSO (SAML/OIDC) + SCIM provisioning | #1 enterprise purchase trigger; zero SMB need |
| Statutory packs #2+ | jurisdiction content is the recurring-value moat |
| Multi-company consolidation | entity groups already modelled (F12); cross-entity reporting/consolidation is the paid layer |
| Advanced attendance | shifts/roster, geofence, device/biometric integrations, overtime rules |
| Visual workflow designer | the engine stays free; the drag-drop editor is the paid surface |
| Advanced & scheduled reporting | analytics, scheduling, email delivery, PDF/Excel |
| Audit retention & export | longer retention, export, legal hold — audit *existence* stays free |
| White-label | branding removal is trademark-adjacent value |
| Field-level security (advanced scopes) | base sensitive-field protection is free (security is not a feature); custom field-group policies premium |
| Dedicated-tenant tooling | isolated infra management, per-tenant PITR |
| Support SLA | response guarantees, priority fixes |
| Push relay + mobile app license (self-hosted) | hosted tiers get both bundled |

**Committed now:** mobile app + push relay entitlement on self-hosted
(D5). **Deferred (D2b):** which remaining candidates land premium — decided
before statutory pack #2 ships.

**Deliberately free that some would gate:** audit logging existence,
plugin SDK, webhooks, custom fields/forms — gating these strangles the
ecosystem or creates a security-tier divide that damages trust.

## 4. Premium Packaging & Entitlement (D3 + D4 decided)

- **Packaging**: premium modules are private packages
  (`myofficehrm-premium`, D3 pluggable / D17 distribution) under commercial
  license terms — **no `ee/` folder in the public repo**; self-hosted
  premium installs/activates via the private package channel, entitlement
  enforced at runtime below.
- Premium code is **not in the OSS artifact** — entitlement gates module
  registration at install/boot, not dormant presence.
- **Activation**: premium Nest modules conditionally register at boot when
  `EntitlementService` reports the feature enabled (`02`).
- **Entitlement mechanism**:
  - *SaaS*: entitlements are catalog-DB flags per tenant (plan → features).
  - *Self-hosted*: signed license token (feature list + expiry + instance
    binding), uploaded via admin UI; verified offline by signature —
    self-hosted/air-gapped deployments fully supported. Phone-home refresh
    is optional and **disabled by default**; **30-day grace** applies —
    a self-hosted instance that can't reach the license server never
    hard-fails mid-month.
  - Cached entitlement snapshot stored as a tenant-scoped row in the
    business DB (`TenantSetting`) — entitlement checks never cross to
    catalog at request time.
- **Metering**: `UsageRecord` in catalog (active employees per period etc.)
  feeds PEPM billing on SaaS and seat-count enforcement on self-hosted
  licenses (`03` §2, `14`).
- **Billing**: metering feeds a `BillingProvider` (`06` §5 —
  Stripe/Paddle-class); invoicing is never built in-app. Self-hosted
  purchase → license token issuance → upload (`14` §4).

## 5. Pricing Model (D6 — decided; numbers deferred to pre-launch)

**Per-employee pricing on all paid surfaces.** Same metric everywhere keeps
billing, metering (`14` §4), and licensing rules uniform.

| Tier | Metric | Notes |
|------|--------|-------|
| Self-hosted community | free | the funnel; unsupported |
| Self-hosted premium | annual per-employee, gated entitlements only (mobile app first) | never perpetual — recurring funds statutory updates |
| Hosted SaaS | PEPM (per-employee-per-month), tiered | SMB benchmark band $3–8 PEPM; final numbers need the segment decision (D12) |
| Dedicated instance | PEPM floor + infrastructure premium | includes per-tenant PITR + residency |
| Mobile app | bundled in hosted; per-employee entitlement on self-hosted (D5) | one binary all topologies; the push relay is the enforcement surface |
| Services | implementation, migration, customization | realistically the largest early revenue — plan an implementer/partner track |

## 6. Target Segment & GTM

**Decided (D12): SMB-land → expand mid-market** (GitLab playbook).
LK SMBs adopt via OSS self-serve; AU SMBs are the paid expansion tier —
matching the statutory pack #1 (LK, free) / pack #2 (AU, premium) split in
D10. Distribution and monetization align by design.

What the segment decision actually changes:

- *SMB-first*: free SaaS tier plausible, zero-touch onboarding investment,
  SSO can wait for V2, SOC2 deferred.
- *Mid-market-first*: SSO/SCIM + audit export + compliance artifacts become
  launch blockers for paid conversion; dedicated-tier demand earlier;
  security-questionnaire readiness needed.

Either way the edition boundary (§3) already prices the enterprise triggers —
segment only reorders their build priority.

## 7. Marketplace Policy

Deferred by design (`00` non-goals for V1, `05` roadmap). Path: plugin SDK
(free) → curated directory → revenue share only at scale. No marketplace
commitments before the plugin security model lands (`06`, `07`).

## 8. Enterprise Procurement Assets

What enterprise deals actually require, and where they live:

| Asset | When | Doc |
|-------|------|-----|
| SSO/SCIM | premium pack #1 | `12` |
| Audit export + retention | premium | `07` |
| SOC2 Type I → II | hosted tier, after first design partners | `14` ops |
| Pentest report + disclosure policy | first enterprise RFP | `10` SECURITY.md |
| SBOM + signed releases | CI from Phase 0 | `10` |
| Data residency option | dedicated tier | `14` |
| Commercial documents — MSA, order form, DPA, ToS, license purchase agreement | SaaS launch gate | `14` |

## 9. Open Decisions Carried by This Doc

| # | Decision | Deadline | Default |
|---|----------|----------|---------|
| D2b | Post-V1.5 premium boundary | before statutory pack #2 (AU) | §3 candidate table |
| — | Pricing numbers | before SaaS launch | bands in §5 |

## 10. What This Doc Does Not Decide

Product mechanics live in the specs: entitlement service design → `02`;
billing/metering/provisioning flows → `14`; mobile monetization surface →
`16`; statutory-pack interface → `15`. This doc sets *what is charged*;
those docs set *how it is enforced*.
