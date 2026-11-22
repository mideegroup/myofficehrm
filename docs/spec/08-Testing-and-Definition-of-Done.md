# myOfficeHRM — Testing & Definition of Done

<!--
status: normative
version: 0.2
owner: product owner
depends-on: 02 (NestJS mechanics), 03 (multi-DB), 14 (migration fan-out), 15 (golden vectors)
last-updated: 2026-11-19
-->

## 1. Unit Tests

Business rules · services · validation · permissions (incl. field-group
scopes) · workflow rules · configuration parsing · formula DSL (`15`) ·
utilities.

## 2. Integration Tests

REST APIs · Drizzle/PostgreSQL · authentication · authorization ·
tenant resolution (§4) · file access incl. quarantine flow · DB constraints ·
entitlement gating.

**Multi-DB specifics**: tenant-DB fixtures provision via template-DB clone
(`03` §11) — cheap enough to be the default test path.

## 3. Contract & Compatibility Tests (new — protects the seams)

- **BFF contract tests** (`13` §6): Pact-style between reference
  implementation and the mobile app — contract breakage fails CI.
- **Migration compatibility** (`14` §3): tenant migrations must be
  expand-contract — a test runs version N code against version N−1 schema
  (the fan-out window is real, not theoretical).
- **Capability degradation** (`13` §3): client behavior against lower
  contract versions — features hide, never crash.
- **Config schemaVersion**: old definition versions load under new code
  (`04` §9).

## 4. Security Tests

Cross-tenant access attempts (now: **tenant-resolution abuse** —
wrong-DB, stale-cache, spoofed context — `07` §3) · privilege escalation ·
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
expand-contract for tenant schema) · API exists where required · input
validation · authorization + field-group enforcement · tenant context
enforced · UI complete · loading/error states · accessibility check (focus
order, ARIA labels, contrast — WCAG AA is the product target) · tests exist · docs updated ·
typecheck + lint + tests pass · no secrets committed · no unnecessary
dependencies.

## 8. CI Pipeline

Install → typecheck → lint → unit → integration → contract tests → build →
security/dependency checks (+ SBOM generation — `10`).

## 9. Seed Data

Fictional demo data only — never real personal information (`00` §3).
Tenant template DB ships neutral seed; demo seed is optional and clearly
marked.
