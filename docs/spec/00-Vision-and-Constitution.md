# myOfficeHRM — Vision & Constitution

<!--
status: normative
version: 0.5.9
owner: product owner
last-updated: 2026-12-10
-->

This is the read-first document — the product's constitution. Everything else in
this set is derived from it: the PRD (`01`) says what V1 does; this document says
what the product **is**, what it **never becomes**, and which decisions are frozen
without owner sign-off.

Normative language: **MUST** = required, **SHOULD** = expected unless justified,
**MAY** = permitted.

---

## 1. Identity & Vision

**Product name:** "myOfficeHRM & Payroll" (F1 decided) — vendor **MiDee
Group Pvt Ltd**, domain held. Documented name collisions accepted as known risk:
*Myoffice HRM* (myoffice.ind.in, India) and *miOffice* (mioffice.app, Sri
Lanka). The mark appears in docs only as the literal tokens `myOfficeHRM` /
`myofficehrm` so any future rename stays a find-replace, never a rewrite.
Previously drafted as generic "Open-Source HRM".

**Vision:**

> An open-source HR platform that can be configured to fit different organisations
> without changing the core source code.

**What the product is — four identity statements, all constitutional:**

1. **Open-core.** An open-source core plus commercial premium extensions. The core
   remaining open source is itself a non-negotiable — it is the community contract
   the entire model depends on.
2. **Three deployment modes.** Self-hosted · hosted multi-tenant SaaS · dedicated
   single-tenant hosted. No part of the core MAY assume a single topology; the
   tenancy model (§6, F6) makes all three the same code path.
3. **One shared, closed-source mobile app.** Connects to any customer environment
   via a configurable API base URL. The app being closed source is a commercial
   decision; the contract it speaks is not.
4. **An open, versioned ESS/BFF API contract.** Long-term direction: a generic
   employee-self-service API contract (`13`) that other HRM/payroll systems can
   implement — myOfficeHRM ships the reference implementation. The contract is the
   product wedge and MUST be treated as a public spec, not an internal endpoint.

## 2. The Three-Layer Model

Every "should X be configurable?" debate resolves against this model.

### Core — strongly controlled business and security capabilities
Users · Employees · Departments · Positions · Locations · Leave · Attendance ·
Payroll framework · Roles · Permissions · Audit · Tenancy · Authentication

### Configuration — organisation-level flexibility
Custom fields · Forms · Layouts · Dashboards · Menus · Themes · Workflows ·
Notifications · Reports

### Extensions — external, community, and commercial functionality
Plugins · Integrations · Country/statutory modules · Providers · External
services · **Premium modules (private packages — `myofficehrm-premium`, D17)** —
commercial extensions live in
this layer: they extend the product, they never modify Core's security guarantees.

## 3. Non-Negotiables (frozen)

These MUST NOT be weakened by configuration, plugins, or later decisions.
Changing any of these requires amending this document with owner sign-off.

**Security & tenancy**
- Tenant isolation is infrastructural (§6, F6) and is never configurable —
  it means engine-enforced **PostgreSQL RLS** on every tenant-scoped table
  under the required role/context/test/encryption conditions of `adr/0007`,
  never application-convention filtering (§5).
- Server-side authorization on every protected operation. Hiding UI is not
  authorization.
- Tenant identity resolution comes from authenticated server-side context —
  never from browser-supplied identifiers.
- No arbitrary JavaScript, SQL, HTML, or CSS execution — anywhere, including
  admin configuration.
- Field-level access control exists for sensitive data (compensation, bank
  details, identity documents) — entity-level permissions alone are
  insufficient. (Spec: `07`.)

**Data & identity**
- Relational-first data model; JSONB only for genuinely dynamic values.
- `User` (authentication) ≠ `Employee` (HR domain). Both live as
  tenant-scoped rows in the shared business DB.
- Credentials, MFA secrets, and sessions are tenant-scoped rows in the
  business DB — a tenant's rows contain their complete world.
- Seed/demo data is always fictional. Real personal data never enters the repo.

**Architecture & quality**
- Modular monolith; explicit module boundaries; no microservices until real
  scale or organisational requirements justify them.
- API-first; documented, versioned contracts.
- Configuration selects and parameterises registered, developer-controlled
  components — it never executes arbitrary code.
- Core stays small, reliable, tested, documented. Flexibility arrives through
  controlled configuration and extension points.

## 4. Boundaries

**What makes it different:** CMS-like configurability *without* becoming a CMS.

Organisations can change: what information is collected · how forms look · menu
arrangement · dashboard widgets · theme/branding · approval workflows · reports.

Organisations cannot casually change: security · tenant isolation ·
authentication · core database integrity · server-side authorization.

**Good configuration is:** declarative · validated · permission-aware ·
versionable where necessary · auditable · reversible where practical · safe.

**Bad configuration is:** arbitrary code execution · arbitrary SQL ·
unrestricted CSS/HTML injection · security rules controlled only by UI settings ·
configuration that creates impossible data relationships · a generic
page-builder architecture.

## 5. Permanent Non-Goals

Distinct from `01`'s *V1* non-goals (which are scope decisions, revisable per
release). These are identity boundaries — amending them changes what the product
is.

- A generic CMS or website/page builder
- An unrestricted low-code execution engine
- A general ERP, accounting suite, or CRM — those integrate via providers,
  they are not built
- Closed-source core (the core's openness is the model)
- Multiple divergent mobile apps / per-customer mobile codebases
- Multi-tenancy implemented as application-convention filtering (§6, F6)

## 6. Decision Log

Status meanings: **frozen** = constitutional, amend only via this doc + owner
sign-off · **decided** = settled, reopen with documented rationale ·
**narrowed** = partially decided; remainder deferred to a stated deadline ·
**provisional** = recommended default, needs owner confirmation · **open** =
must resolve by deadline.

| ID | Decision | Status | Value | Spec of record |
|----|----------|--------|-------|----------------|
| F1 | Product name | decided | "myOfficeHRM & Payroll" (mark); vendor MiDee Group Pvt Ltd; domain held; collisions documented + risk accepted | `00` |
| F2 | Business model | frozen | Open-core: OSS core + commercial extensions | `12` |
| F3 | Deployment modes | frozen | self-host / SaaS / dedicated — one code path | `14` |
| F4 | Mobile app | frozen | one shared closed-source app, configurable base URL | `16` |
| F5 | ESS/BFF contract | frozen | open, versioned, generic-capable public spec | `13` |
| F6 | Tenancy model | decided | Shared business DB + PostgreSQL RLS + mandatory `tenant_id` on every tenant-scoped row; catalog/platform tables platform-global; deployment-level isolation tiers; supersedes DB-per-tenant — a revision, not a revert (`adr/0007`) | `02`,`03`,`14`,`adr/0007`,`adr/0004` |
| F7 | Identity placement | decided | User credentials/MFA as tenant-scoped rows in the shared business DB; catalog holds IdentityStub (email→tenant, rebuildable, non-authoritative) + PlatformUser (operators) | `02`,`03`,`07` |
| F8 | Sessions | decided | Session/RefreshToken as tenant-scoped rows in the business DB; hashed at rest, expiry+rotation, device/IP metadata; deferrable catalog-side reference index | `03`,`07`,`adr/0006` |
| F9 | Backend framework | decided | NestJS (modules/guards/interceptors map to architecture invariants) | `02` |
| F10 | ORM | decided | Drizzle — `drizzle(pool)` + transaction-scoped `SET LOCAL` executor; measured Phase-0 spike (`adr/0003`, 2026-11-23) — valid ORM evidence under the revised tenancy model (`adr/0007`) | `03`,`adr/0003` |
| F11 | Frontend stack | decided | React + TypeScript + Vite | `02` |
| F12 | Multi-company | decided | multiple LegalEntities inside ONE tenant scope — never multiple tenants | `03` |
| F13 | SaaS addressing | decided | subdomain-per-tenant on hosted tier; resolution yields `tenant_id` context, not DB routing | `13`,`14`,`adr/0004` |
| F14 | `tenant_id` columns | decided | mandatory on every tenant-scoped row — THE isolation key (RLS predicate column); also uniformity, events, analytics (`adr/0007`) | `03` |
| D1 | License | decided | AGPL-3.0 core + CLA + commercial terms on premium (private packages, D17); LICENSE+CLA text written at publication; CLA-assistant enforced before any external PR | `10`,`12` |
| D2a | V1 edition boundary | decided | V1 ships fully free — no gated features in V1 | `12` |
| D2b | Post-V1.5 boundary | narrowed | mobile premium committed; remaining premium boundary (per `12` §3 candidates) deferred to before statutory pack #2 | `12` |
| D3 | Premium packaging | decided | pluggable module packaging — private packages (`myofficehrm-premium`, D17), license-gated, conditionally-registered via `packages/sdk` module interface | `02`,`12` |
| D4 | Entitlement mechanism | decided | signed license tokens + offline signature validation; phone-home optional + disabled by default — self-hosted/air-gapped fully supported; 30d grace; SaaS = catalog-managed entitlement records | `02`,`12`,`adr/0005` |
| D5 | Mobile monetization | decided | bundled in hosted tiers; paid entitlement for self-hosted — same binary all topologies | `12`,`16` |
| D6 | Pricing model | decided | per-employee everywhere — hosted PEPM; self-hosted annual per-employee on gated entitlements (mobile app first); dedicated = PEPM floor + infra. Numbers deferred to pre-launch | `12` |
| D7 | Web auth model | decided | httpOnly cookie + CSRF (web); OIDC-shaped token flow (mobile/BFF) | `07`,`13`,`adr/0006` |
| D8 | Self-hosted push | provisional | vendor-operated push relay (instances register → relay → FCM/APNs); trigger-deferral recorded (R3, P1-T14): decide before the first push consumer / Phase-7 mobile | `16` |
| D9 | Repo structure | decided | pnpm + Turborepo monorepo; shared types via `packages/contracts` — hand-versioned contract package (`13` canon shapes), pinned by the contract test lane (`contracts` `money.test.ts` asserts wire shapes; `pnpm test`'s contract lane is a merge gate) | `02`,`13` |
| D10 | Launch jurisdictions | decided | Sri Lanka = statutory pack #1 (free, V1.5): APIT, EPF 8%/12%, ETF 3%, gratuity as F&F input. Australia = pack #2 (first premium, V2): PAYG, Super Guarantee, STP, NES floors — validates the pack interface | `15` |
| D11 | Design system | decided | Tailwind + Radix (token-native, maps to ThemeToken) | `04` |
| D12 | Target segment | decided | SMB-land → expand mid-market (GitLab playbook): LK SMBs adopt via OSS self-serve; AU SMBs = paid expansion tier — matches pack #1/#2 split | `12` |
| D13 | BFF deployment | decided | embedded in core API — confirmed at P2-T11: the `13` §1 subset mounts in `apps/api/src/bff/` under `/bff/v1/`, no separate deployable; the boundary stays separable only if a later card needs it | `02`,`13` |
| D14 | Eventing | decided | transactional outbox + in-process dispatch IS the build — the P2-T6 trigger fired and passed (lifecycle events emit + drain via `outbox.drain`); a queue/broker is a future scaling option, not a pending decision; powers webhooks | `02`,`06` |
| D15 | Doc governance | decided | status/version/owner headers; MUST/SHOULD language; README index + changelog | `README` |
| D16 | Docs home | decided | this repo is the docs home — planning folder migrated to `docs/` at creation (done) | `10` |
| D17 | Premium distribution | decided | premium modules ship as private packages (pluggable per D3) under commercial license terms | `12` |
| D18 | `Money` serialization | decided | wire: `{ "amountMinor": "<int-string>", "currencyCode": "<ISO-4217>" }` — decimal-string integer minor units, scale-blind + lossless past 2^53 (`13` §5); DB: `amountMinor bigint` + `currencyCode` (`03` §10); one integer-minor-unit model end-to-end — domain `bigint`, column `bigint`, wire string; float/major-decimal wire forms rejected; `packages/contracts` owns `MoneyDto` + helpers, `types` never imports `contracts` | `02`,`03`,`13` |
| D19 | Web↔api reachability | decided | same-origin `/api/` reverse proxy in every web serving tier — the bundle carries no api URL and calls `/api/*`; `vite dev` proxies to `API_UPSTREAM` (default `http://localhost:3000`), the web image's nginx envsubsts `API_UPSTREAM` (default `http://api:3000`) with `proxy_cookie_path / /api/` re-scoping the auth cookies; `VITE_API_URL` = optional bundle-baked **browser-facing** api base — browser-direct needs api-side CORS + cross-site cookies, deliberately absent (deferred, no consumer). Rejected: build-time bake (URL married to the image; still honored as the escape hatch), runtime `config.js` injection (machinery for a value the proxy already knows), `enableCors` allowlist (widens surface — the absent CORS policy is itself a csrf-guard defence) | `02`,`13`,`14` |
| D20 | Employee identity matching | narrowed | shipped semantics decided (D-P2-1 mirror): `employeeNumber` lives on the EMPLOYMENT PERIOD (`employments.employee_number`, tenant-unique — the schema expresses `reuse_employee_number_on_rehire = false` only); sign-in identity is `users.normalized_email` bound 1:1 via `employees.user_id` partial-unique (no stored `sign_in_email`); import anchors agree-or-error (`conflicting-keys`), never precedence-pick — >1 resolution → `ambiguous-ref`; import never creates periods for existing employees; a contradictory period pointer never retargets (strict employment-field rule). Open remainder: `work_email` uniqueness policy, `reuse_employee_number_on_rehire = true` (needs an `employee_numbers` entity), `sign_in_email` derived anchor column — D-P2-1, Phase-3 | `employee-core` §§2–3,7.3 |
| D21 | "Ask MiDee AI" | decided | rulings recorded (D-P2-2 mirror, V2): core product feature AND closed-source — private package `@myofficehrm/premium-midee-ai` (name TBD) registered via `packages/sdk`; AGPL artifact ships zero midee-ai code, `capabilities` (`13` §3) advertises `ask` only when registered; execution never bypasses `AuthPrincipal → ScopeResolver → domain service → withTenant/RLS` (no AI-bypass context; deny mirrors UI disclose-order); intent catalog, never NL→SQL — parameterized calls into published domain surfaces; AGPL side owns `LlmProvider` (sdk provider family) + ask wire types in `contracts` + thin ask controllers (`/bff/v1/ask` + platform-REST); `/bff/v1/` is first-party `13` namespace ONLY — third-party consumers get their own surface + machine principals later; the sdk module/capability-registration interface is the real prerequisite (today: provider interfaces only) | `12`,`13`,`02` |
| D22 | Module extension model | decided | ONE extension contract for every module kind (core/premium/partner/customer-developed): modules pin published `sdk`/`ui`/`theme`/`contracts` as versioned deps — never source refs into this repo; platform capabilities (concurrency UI, record-lock UI, App Launcher, slide-over sheets, workflows + future) are host-rendered and invoked/slotted via the sdk client contract, never vendored; module manifest declares id/version/`minPlatformVersion`/owned tables/permission keys/`recordType`s/nav/required capabilities; module tables carry a module-scoped prefix + every business-table invariant (tenant_id+RLS+FORCE, `rowversion`, erasure manifest, grant posture — checked structurally); one React runtime via externals enforced at module build; module load/migration failure isolates to the module; hosted catalog gates on review/signing; core modules dogfood the same contract | `02` §14 |

### Superseded (kept so alternatives are never re-litigated blindly)

| Was | Now | When | Why |
|-----|-----|------|-----|
| Shared schema + tenantId + RLS | DB-per-tenant + catalog (F6) | 2026-11 | isolation-by-construction; per-tenant compliance ops; unifies 3 topologies |
| DB-per-tenant + catalog | Shared business DB + PostgreSQL RLS (F6, `adr/0007`) | 2026-11 | managed-Postgres DB-per-instance caps (free tier = 1 DB — core default must not require two physical DBs); managed PITR is instance-scoped so per-DB ops benefits partially evaporate; fleet machinery (client registry, fan-out, template clone) is permanent cost. **Not a revert** of the row above — mandatory RLS + `FORCE`, runtime/migration role separation, single scoped-executor path, per-tenant DEK, deployment-level isolation tiers, and CI/scheduled policy audit are what make shared schema defensible for payroll data |
| User/credentials in catalog | User in tenant DB → tenant-scoped business-DB rows (F7, amended `adr/0007`) | 2026-11 | tenant data must contain the customer's complete world; catalog shrinks to derived index |
| Express | NestJS (F9) | 2026-11 | structural discipline for module/guard/interceptor invariants |
| "Open-Source HRM" generic name | myOfficeHRM (F1) | 2026-11 | product identity |
| In-repo `ee/` namespace | Private packages `myofficehrm-premium` (D17) | 2026-11 | premium artifact ≠ OSS artifact — the OSS image ships zero premium code |
| Shared types via generated OpenAPI client | `packages/contracts` hand-versioned contract package (D9) | 2026-11 | OpenAPI generation never built; the contract package + contract test lane is the shipped mechanism — D9's value corrected to shipped truth (P2-T13 review S1) |
| D14 provisional (in-process dispatch "now", queue later) | D14 decided — in-process dispatch IS the build | 2026-11 | the P2-T6 trigger fired and passed; queue/broker is a future scaling option, not a pending decision (P2-T13 review S1) |

## 7. Doc Map

Read in order. Docs are **normative spec** (build to it), **strategy**
(direction + open decisions), or **process** (how we work).

| # | Doc | Class | One line |
|---|-----|-------|----------|
| 00 | Vision & Constitution | normative | this file |
| 01 | Product Requirements | normative | V1 scope + non-goals |
| 02 | Technical Architecture | normative | stack, modules, tenancy, BFF |
| 03 | Database & Data-Access Design | normative | catalog vs business entities; RLS + executor model |
| 04 | Configuration & UI Engine | normative | fields/forms/layouts/themes |
| 05 | Modules & Feature Roadmap | strategy | sequencing incl. commercial milestones |
| 06 | Workflow, Reporting & Integration | normative | workflow engine, reports, providers, events |
| 07 | Security, Privacy & Compliance | normative | authz, field-level security, audit |
| 08 | Testing & Definition of Done | process | test layers, DoD, CI |
| 09 | Development Plan & Task Template | process | phases, task template, rules |
| 10 | Open-Source Project Docs | process | repo files, license, CLA |
| 12 | Commercial Model | strategy | license, editions, entitlement, pricing |
| 13 | ESS API Contract | normative | public versioned BFF spec — the wedge |
| 14 | Deployment & Operations | normative | self-host UX + SaaS tenancy ops |
| 15 | Payroll Strategy | strategy | jurisdiction decision + statutory interface |
| 16 | Mobile App | normative | app implementation on `13` |
| 17 | Design System & Theming | normative | token taxonomy, colour schemes, theming mechanism |

(`11` deleted — absorbed by this document.)

## 8. Glossary

| Term | Definition |
|------|------------|
| Tenant | One customer organisation = one `Tenant` catalog row + its tenant-scoped rows in the shared business DB |
| Catalog DB | Platform metadata — tenant registry, IdentityStub, PlatformUser, entitlements, metering. Platform-global by definition: no RLS policy; `tenant_id` where present is a plain `Tenant` reference, never an isolation key |
| Business DB | The shared database holding every tenant's business data as tenant-scoped rows — PostgreSQL RLS enforces the boundary (`adr/0007`). May share one physical database with catalog tables; separate physical DBs are optional topology |
| Tenant-scoped row | A business-DB row carrying mandatory `tenant_id`, covered by RLS policy — isolation enforced by the engine, not by query convention |
| Platform/catalog table | A catalog-domain table — platform-global by definition: no RLS policy; `tenant_id` where present is a plain `Tenant` reference, never an isolation key; read via the platform executor only |
| IdentityStub | Catalog index mapping email → tenants; rebuildable, non-authoritative, powers org discovery |
| PlatformUser | Operator/admin account owned by the vendor — never a tenant user |
| User | Authenticated account inside a tenant scope (tenant-scoped rows in the business DB) |
| Employee | HR-domain person record; may link to a User, may exist without one |
| Custom field | Organisation-defined field attached to a core entity |
| Workflow | Organisation-defined trigger→condition→action/approval chain |
| Entitlement | What a deployment is licensed/allowed to use (plan + license token) |
| Private packages | `myofficehrm-premium` — premium modules shipped outside the public repo, entitlement-gated, registered via `packages/sdk` (D3/D17) |
| ESS API / BFF | The versioned employee-self-service API contract (`13`) |
| Tenant resolution | Server-side mapping of request → `Tenant` row → `tenant_id` context (never browser-supplied, never DB routing by default) |
| LegalEntity | A company/legal entity inside a tenant; multi-company = several of these in ONE tenant scope |
| Statutory pack | Country-specific payroll/leave rules module (community or premium) |

## 9. Change Control

- Decisions move `open → provisional → decided → frozen`, never backwards
  silently — a regression is a new dated entry, not an edit.
- **Frozen** entries amend only by editing this document with owner sign-off.
- **Decided/provisional** entries reopen with documented rationale; the old
  value moves to the Superseded table.
- Anything an implementer or agent session is tempted to "just decide"
  differently than this log states → stop, raise it, update the log first.
- Document-level changes: bump `version`, update `last-updated`, note in
  `README` changelog.
