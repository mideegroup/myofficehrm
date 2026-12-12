# myOfficeHRM — Product Requirements (V1)

<!--
status: normative
version: 0.4
owner: product owner
depends-on: 00 (constitution — non-negotiables and permanent non-goals live there),
            05 (full module map)
last-updated: 2026-12-12
-->

## 1. Purpose

Build **myOfficeHRM**: an open-core, highly configurable Human Resource
Management platform — an open-source core plus commercial extensions (`00`
F2). It behaves like a configurable HR platform, not a fixed HR application
or a generic CMS.

## 2. Goals

- Open source and self-hostable (three deployment modes — `00` F3)
- Easy to install, configure, extend, and maintain — *one compose file and
  Postgres* is the self-hosted bar (`14` §1)
- Suitable for small and larger organisations
- Shared business DB + PostgreSQL RLS tenancy foundations (`00` F6)
- React + TypeScript UI; NestJS + PostgreSQL backend (`02`)
- API-first; modular monolith; strong extension architecture
- Internationalisation-ready (TZ/locale foundation, `02` §8)
- Maintainable by humans and AI development agents (`09`)
- Accessibility: WCAG AA product target (`08`)

## 3. Target Users

Small and medium businesses · HR teams · managers · employees ·
organisations with unusual HR processes · developers and implementation
teams. (Segment decision `00` D12 — open; default: land SMB, expand
mid-market.)

## 4. V1 Scope

### Platform
- Authentication (one global Account per person, MFA, platform + tenant
  sessions, tenant entry policy — `07` §1, `adr/0008`)
- Tenancy: catalog tenant row + business-DB tenant-scoped provisioning (`14`)
- Users, roles, permissions (RBAC + field groups — `03` §9)
- Notifications (in-app + email), audit logging (hash-chained), settings
- Entitlement service foundation (`00` D4)

### HR
- Employees (+ lifecycle events, compensation records, addresses,
  tax identifiers, bank accounts — `03` §5)
- Employment history (effective-dated)
- Organisation: legal entities, departments, positions, grades, locations,
  cost centers, work schedules, holiday calendars
- Documents (+ AV-scan pipeline, expiry tracking), notes, emergency
  contacts, dependants, qualifications, skills
- Custom fields
- Delegation (acting approvers)

### ESS (employee self-service)
- Self-service profile, leave balances + requests, approvals, documents
- ESS web portal now; the mobile app (`16`) implements the same `13`
  contract and is a V1.x deliverable — it is a product pillar (`00` F4),
  no longer a non-goal

### Configuration
- Custom fields, form builder — full
- Layouts + theme presets — reduced scope per `05` (menu/dashboard/theme
  builders may land V1.1)

### Business module
- Leave management — complete (types, policies, accruals, balances,
  requests, approvals, holidays, cancellation, audit)

### Operations
- CSV employee import (adoption-critical)
- Tenant provisioning + migration runner (`14`)

## 5. Configuration Boundaries

Developer-controlled (constitution-level, `00` §3–4): core database
relationships · authentication · tenant isolation · server-side
authorization · security policies · arbitrary JavaScript/React execution ·
arbitrary SQL · core API security. Permanent non-goals moved to `00` §5.

## 6. V1 Non-Goals (scope decisions — revisable per release)

- Payroll execution (framework + statutory pack #1 target **V1.5** — `05`,
  `15`; the schema groundwork already landed in `03`)
- Full global payroll / every country's legislation — ever (`00`)
- Full recruitment/ATS, full performance management
- Attendance beyond V1.1 scope (device vendors, rostering)
- Microservices · plugin marketplace · visual workflow designer
- Full drag-and-drop page builder · accounting/CRM suite (provider
  integrations instead — permanent, `00` §5)
- AI HR assistant · video conferencing · excessive themes/layouts
- *Removed from this list vs original:* "native mobile applications" —
  mobile is now a pillar (`00` F4), scoped to `16` + `13`

## 7. Beyond V1

The complete module map — offboarding, expenses, assets, help desk,
benefits, comp management, payroll-domain modules, mobile, premium packs —
lives in `05` §2 with version buckets and edition tags. This section
intentionally does not duplicate it.

## 8. V1 Success Criteria

An administrator should be able to:

1. Install the system (one compose file + Postgres).
2. Provision an organisation (catalog tenant row + business-DB seed).
3. Configure fields and forms.
4. Apply a theme preset and select a layout.
5. Create and manage employees — including compensation records, documents,
   and lifecycle events — and **import them via CSV**.
6. Manage leave end-to-end (policy → entitlement → request → approval →
   balance).
7. Configure basic approval workflows.
8. Use the REST API and the `13` ESS contract.
9. Make meaningful configuration changes without modifying source code —
   while none of those changes can touch the `00` §3 non-negotiables.
