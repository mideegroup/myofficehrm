# myOfficeHRM — Testing & Definition of Done

<!--
status: normative
version: 0.7
owner: product owner
depends-on: 02 (NestJS mechanics), 03 (shared schema + RLS), 14 (single-schema migrations), 15 (golden vectors)
last-updated: 2026-12-06
-->

## 1. Unit Tests

Business rules · services · validation · permissions (incl. field-group
scopes) · workflow rules · configuration parsing · formula DSL (`15`) ·
utilities.

## 2. Integration Tests

REST APIs · Drizzle/PostgreSQL · authentication · authorization ·
tenant resolution (§4) · file access incl. quarantine flow · DB constraints ·
entitlement gating.

**Shared-schema specifics**: fixtures seed tenant-scoped rows for ≥2
tenants in one scratch business schema (`03` §11) — cheap enough to be
the default test path, and the shape the RLS isolation tests need.

## 3. Contract & Compatibility Tests (new — protects the seams)

- **BFF contract tests** (`13` §6): Pact-style between reference
  implementation and the mobile app — contract breakage fails CI.
- **Migration compatibility** (`14` §3): business-schema migrations must
  be expand-contract — a test runs version N−1 code against the expanded
  version N schema (the rolling-deploy window on the shared schema is
  real, not theoretical — expand first, old code keeps working).
- **Capability degradation** (`13` §3): client behavior against lower
  contract versions — features hide, never crash.
- **Config schemaVersion**: old definition versions load under new code
  (`04` §9).

## 4. Security Tests

Cross-tenant access attempts (**tenant-resolution/executor abuse** —
wrong-context, stale-cache, spoofed context — `07` §3) plus the RLS
isolation suite (`adr/0007`): **schema-policy coverage test** querying
`pg_class.relrowsecurity`/`relforcerowsecurity`/`pg_policies` (a new
tenant-scoped table without policy fails the build; catalog tables are
enumerated by an explicit domain list, not column absence — a catalog
table missing from the list fails the build too) ·
**production-role connection-reuse test** through the production pool and
the `NOSUPERUSER NOBYPASSRLS` runtime role — superuser/table-owner test
connections mask failures · **authorization deny matrix** across tenant
boundaries · **key-isolation check** (tenant A's DEK never decrypts
tenant B's fields) · **runtime-role verification** (app role ≠
migration/owner role; owner credentials never exported to runtime code).
The weekly `pg_policies` drift audit is an ops check (`14` §6) · privilege escalation ·
unauthorized APIs · **field-group bypass attempts** (`03` §9) · sensitive
field exposure in responses/logs/audit payloads · unauthorized file access ·
rate limiting · config abuse · session rotation/reuse · license-token
forgery · **manager-scope bypass attempts** (`/team/*` endpoints must not
leak outside the reporting line).

## 5. Payroll Tests (`15` §4 — previewed here)

- **Golden vectors** per statutory pack (official worked examples)
- **Property invariants**: net = gross − deductions; totals reconcile
- **Determinism**: same inputs + pack version → byte-identical output

## 6. E2E Tests

Login · create/import employee (CSV path is V1 scope — `01`) · edit
employee · custom field + form config · dashboard/theme preset · submit
leave → approve → balance updates · permission restrictions · entitlement
gating on premium routes.

## 7. Definition of Done

A feature is complete only when: migration exists where required (and is
expand-contract for the business schema) · API exists where required · input
validation · authorization + field-group enforcement · tenant context
enforced · UI complete · loading/error states · accessibility check (focus
order, ARIA labels, contrast — WCAG AA is the product target) · tests exist · docs updated ·
typecheck + lint + tests pass · no secrets committed · no unnecessary
dependencies.

## 8. CI Pipeline

The stage list below is a TAXONOMY, not a serial chain — the pipeline's
real shape is a cost-aware fan-out DAG (revised 2026-11-30 for private-repo
Actions minutes): **`gate`** is the fast lane every expensive lane hangs off
(install → format:check → typecheck → lint — ~2 minutes to red-light a
static failure) and owns the pipeline's change detection. Once it passes,
the applicable lanes run in parallel: **`checks`** (unit tests + build),
**`integration`**, **`contract`**, **`e2e`** (the §6 browser suite against
the canonical compose install — it needs running services, not just a DB,
so it is its own lane rather than a bolt-on to `integration`; P1-T10),
**`security-sbom`** (security/dependency checks + SBOM generation — `10`),
and **`images`** (multi-arch image builds).

Applicability is part of the control, not a silent pass:

- **Pull requests** run a heavy lane only when the diff touches that lane's
  recorded input surface. `checks` is the linux/node-26 fast lane and uses
  Turbo affected-package selection; docs-only diffs do not spawn the
  heavy lanes, while workflow/root-toolchain diffs fail open to broader
  validation. A job-level skipped check is an explicit
  applicability decision — it MUST NOT be treated as evidence that the
  lane's coverage executed.
- **The os compatibility matrix** (ubuntu+windows × node 26) is
  `.github/workflows/compat-matrix.yml`: weekly, manual, main pushes, and
  toolchain/dependency-shape PRs. It is the cross-platform compatibility
  backstop for the canonical runtime, not the per-PR fast lane.
- **`development` pushes** are merge validation, not a second full pipeline:
  `gate` plus the applicable `integration` lane. `development` is PR-only,
  so matrix/e2e/images evidence belongs to the PR; repeating every lane on
  each merge doubled Actions consumption. `main` pushes and manual
  `workflow_dispatch` runs are full validation independent of paths.
- **Dependency/SBOM and image lanes** are input-conditioned: dependency
  manifests/lockfiles gate `security-sbom`; closed per-image packaging
  surfaces gate the api/web/migration-runner buildx legs. Source-level
  compile correctness belongs to `checks`; the compose/e2e lane remains
  the canonical amd64 install proof when product runtime inputs change.

Branch protection requires every **applicable** lane green. Required
coverage, in taxonomy order, remains: install → typecheck → lint → unit →
integration → contract tests → e2e → build → security/dependency checks
(+ SBOM). The conditional mechanism may skip a lane only when the changed
inputs cannot affect what that lane uniquely verifies; ambiguity fails
open to the full lane.

## 9. Seed Data

Fictional demo data only — never real personal information (`00` §3).
The business schema ships neutral tenant seed; demo seed is optional and
clearly marked.
