# myOfficeHRM — Spec & Planning Documents

Canonical specification set for myOfficeHRM & Payroll (MiDee Group Pvt Ltd).
Read `00` first; it is the constitution and the decision log every other
doc defers to. Specs live in `spec/`; per-module detail specs go in
`spec/modules/` as they are written.

## Docs Tree

```text
docs/
├── spec/           normative canon 00–17 (+ modules/ — per-module specs,
│                   authored one phase ahead per roadmap §3)
├── adr/            decision records — 00 §6 remains the live index
├── architecture/   explainer docs — written as the code lands (10 §2):
│                   theming, migration-runner, theme-tokens (generated)
├── roadmap/        development-roadmap, phase backlogs, release
│                   trackers (`v1.md` = V1 feature tracker,
│                   `v1.1.md` = post-V1 polish tracker)
└── reviews/        dated gate reviews (e.g. architecture-readiness)
```

Spec docs are **normative** (build to it); `adr/` records decisions at
decision time; `architecture/` explains implemented code; `roadmap/` and
`reviews/` are process artifacts. Full rules in `adr/README.md` and
`architecture/README.md`.

## Reading Order & Status

| # | Document | Class | Status |
|---|----------|-------|--------|
| 00 | Vision & Constitution | normative | normative — absorbs original 11 |
| 01 | Product Requirements (V1) | normative | normative — rewritten |
| 02 | Technical Architecture | normative | normative — rewritten (NestJS, shared-schema RLS, BFF, entitlement) |
| 03 | Database & Data-Access Design | normative | normative — rewritten (catalog/business split + RLS) |
| 04 | Configuration & UI Engine | normative | normative — revised |
| 05 | Modules & Feature Roadmap | strategy | normative — rewritten (module map + pipeline contracts) |
| 06 | Workflow, Reporting & Integration | normative | normative — revised |
| 07 | Security, Privacy & Compliance | normative | normative — rewritten |
| 08 | Testing & Definition of Done | process | normative — revised |
| 09 | Development Plan & Task Template | process | normative — rewritten (phases re-sequenced) |
| 10 | Open-Source Project Docs | process | normative — revised (license seam) |
| 11 | — | — | deleted, absorbed by 00 |
| 12 | Commercial Model | strategy | normative — new |
| 13 | ESS API Contract | normative | normative — new (public spec) |
| 14 | Deployment & Operations | normative | normative — new |
| 15 | Payroll Strategy | strategy | normative — new |
| 16 | Mobile App | normative | normative — new |
| 17 | Design System & Theming | normative | normative — new (token taxonomy authority; supersedes 04 §7 token list) |

## Doc Conventions (`00` D15)

- Header block: `status` (draft|normative|frozen) · `version` · `owner` ·
  `depends-on` · `last-updated`
- Normative language: MUST / SHOULD / MAY
- Decisions live in `00` §6 — never inside prose of other docs
- Open decisions are named seams (`OPEN DECISION` callouts), not hidden
  assumptions

## Open Decisions Snapshot (live copy: `00` §6)

| ID | Decision | Deadline |
|----|----------|----------|
| D2b | Post-V1.5 premium boundary (narrowed) | before statutory pack #2 (AU) |

## Changelog

| Date | Change |
|------|--------|
| 2026-11-19 | Initial draft set: 00–16 authored from review of original 01–11; tenancy model changed to DB-per-tenant (catalog); NestJS adopted; ESS contract + mobile + commercial docs added; original 11 deleted into 00 |
| 2026-11-19 | Decisions: D2 split — D2a V1 all-free decided, D2b post-V1.5 boundary narrowed (deferred to before pack #2, mobile premium committed); D3 pluggable packaging decided; D5 confirmed; D6 per-employee pricing decided, numbers deferred to pre-launch |
| 2026-11-19 | Decisions finalized: D1 = AGPL-3.0 + CLA + commercial premium terms (private packages, D17 added); D10 = Sri Lanka pack #1 (free) + Australia pack #2 (premium, interface-validating; STP flagged as live ATO dependency, award interpretation out of scope); D12 = SMB-land → expand mid-market; F1 marked contested (name collisions found — provisional working title) |
| 2026-11-19 | F1 decided: product mark "myOfficeHRM & Payroll", vendor MiDee Group Pvt Ltd, domain held, documented collision risk accepted |
| 2026-11-20 | Gap fixes: AttendanceCorrection, NotificationPreference, PasswordPolicy, manager scope (team:read), ESS self-upload, HealthIncident placeholder (03); HSE/analytics/kiosk/hourly-leave/receipt-capture (05); timeout+escalate SLA nodes (06); password policy + key rotation (07); team/documents/corrections endpoints + announcements-as-notifications (13); seedContent pack point (15); WCAG AA (01/04/08); manager-scope tests (08) |
| 2026-11-20 | Set approved & promoted to `docs/spec/`; status → normative; originals (00–11 set) archived outside the repo — superseded, not deleted |
| 2026-11-20 | Code layout decided (02 §2/§5): apps/api/src buckets catalog/shared/platform/studio/hrm/payroll/bff; `ee/` dropped — premium ships as private packages (`myofficehrm-premium`, D17) loaded via `packages/sdk` module interface; Prisma + migration runner → `packages/db/{catalog,tenant}`; AGENTS.md boundary rules recorded |
| 2026-11-20 | D17 sweep: all `ee/` residue removed across 00/05/07/09/10/12; D3 value + superseded row updated; 12 §1 "one binary" → "premium adds packages, never forks"; 12 §4 "compiled dormant" → "entitlement gates registration at install/boot"; LICENSE-EE dropped from 10 (license lives in the private repo); vendor corrected to MiDee Group Pvt Ltd |
| 2026-11-20 | 14 §7 demo ops added: shared demo org, dept-scoped visitor persona, admin-script provisioning (no DEMO_MODE), nightly reset preserving users/depts, in-app notifications only, multi-arch CI + arm64 binaryTargets, VPS plan B, mobile pairing bonus |
| 2026-11-21 | 17 added (draft): design system & theming — semantic token taxonomy, MiDee named colour schemes (5-step lt/dk scale, `default` MiDee-green default), state/step derivation + AA pairing rules, colourMap contract for mobile/charts, theme-builder boundaries wired to 03 §7 ThemeToken |
| 2026-11-21 | 17 reviewed and promoted: status → normative |
| 2026-11-22 | Docs tree established: `adr/` (records; 00 §6 stays the live index — 0001/0002 backfills, 0003 = F10 pending), `architecture/` (explainer docs as code lands; theme-tokens.md imported, to become generated), `roadmap/` (development-roadmap, phase-0-backlog, v1/v1.1 trackers), `reviews/2026-11-architecture-readiness` (architecture phase declared complete, Phase-0 gates named), `spec/modules/` index. Brand assets imported to `assets/brand/`. Repo bootstrap pending (owner action — D16) |
| 2026-11-22 | Architecture review filed to `reviews/2026-11-22-architecture-review.md` and its cleanup items executed: `17` §4 amended → v0.2 (alpha usages legitimized via enumerated exception table — scrim, status tints, ring, placeholder, disabled; hover alphas are replaced with dedicated tokens at extraction); `00` §7 doc map adds `17` + `03` title corrected (`00` → v0.2); AGENTS.md spec range → 00–17; `10` header D1 → decided (→ v0.3); `05` adds TBD-edition planning rule (→ v0.3); P0-T3 + roadmap §1.3 updated to verify §4 exception-table conformance; `adr/` index reserves 0004–0006 (tenant resolver, entitlement mechanism, auth token detail) |
| 2026-11-22 | Phase-0 gate (partial): owner confirmed D4, D7, D9, D11, D15 → decided in `00` §6 (`00` → v0.3). D4 value updated: offline signature validation; phone-home optional + disabled by default; self-hosted/air-gapped fully supported; 30d grace retained; SaaS = catalog-managed entitlement records (`12` §4 updated → v0.2). D7 confirmation reconciles `00` §6 with ADR 0002. Remaining provisional: F10 (P0-T6 spike), D8, D13, D14, D16. `adr/` 0005 → pending |
| 2026-11-23 | F10 decided — **Drizzle** (`adr/0003`, P0-T6 measured spike; `00` → v0.4): footprint/connection parity vs Prisma 7 (engine-free client), warm-pool p95 ~1.7× faster, `migrate deploy` unsuited to the bespoke `Tenant.schemaVersion` fan-out runner (~7× slower per DB, P3005 on non-empty DBs). Wording sweep: `03` §11 + `02` §2 + AGENTS.md + `08`/`09`/`14` Prisma references → Drizzle; spec 03 file renamed `03-Database-and-Data-Access-Design.md` |
| 2026-11-23 | **F6 revised — shared business DB + PostgreSQL RLS** (`adr/0007`; `00` → v0.5): supersedes DB-per-tenant as default placement — managed-Postgres DB caps (free tier = 1 DB), instance-scoped PITR, fleet-machinery cost; NOT a revert of the original shared-schema supersession (mandatory RLS+`FORCE`, role separation, scoped + platform executors, per-tenant DEK, deployment-level isolation tiers, CI/nightly policy audit). ADR 0001 → partially superseded, 0002 → amended; `00` §6 F6/F7/F13/F14 + superseded table updated; specs 01–16, roadmap, AGENTS.md swept; `packages/db/tenant` → `db/business`, `TENANT_DATABASE_URL` → `BUSINESS_DATABASE_URL`; per-tenant ops recorded as scoped row export/delete/crypto-shred (capability regression vs drop-database); executor homes structural — `withTenant()` in `shared/`, platform executor in `catalog/`; DB-driver imports denied outside `shared/` via lint |
| 2026-11-23 | Spec 03 → v0.5 entity amendments (gaps vs `07` §1): `User` +`normalizedEmail` uniqueness key/`emailVerifiedAt`/lockout+expiry state; merged `UserToken` (invite/reset/verify — `status=invited` backed; per-type audit cols rejected); new `PasswordHistory`, `MfaRecoveryCode`, `AuthenticationEvent` (distinct from org `AuditLog`); `Session.revokedReason`; `IdentityStub.userId` value-ref (no cross-domain FK); `LegalEntity` `code`/`taxNumber`/`logoFileObjectId` + `registrationNumber`→`businessRegistrationNumber`; `Employment` `employeeNumber`/`employmentBasis`/probation+confirmation dates; new `Termination`; new `NotificationTemplate` (locale-keyed; studio ownership flagged for Phase-4); `07` §1 names delivering tables → v0.4 |
| 2026-11-23 | P0-T7 — migration-runner design + prototype: `docs/architecture/migration-runner.md` (single-DB expand-contract model, `pg_advisory_lock`, `catalog.schema_migrations` ledger, bootstrap-vs-migration split, role separation, per-tenant-context data migrations); prototype `tooling/migration-spike/` proves apply → kill → resume, coverage pass/fail, per-role RLS isolation, one-tx provisioning, N/N−1 replay |
| 2026-11-23 | P0-T8 — full CI pipeline per `08` §8: `ci.yml` restructured into `gate` (static checks, single fast lane) → `checks` (os×node matrix: unit+build) / `integration` (migration-spike vs `postgres:18` service) / `contract` (self-activating placeholder) / `security-sbom` (CycloneDX + advisory audit, `sbom` artifact) / `images` (buildx multi-arch, build-only); `apps/api` + `apps/web` production-shape Dockerfiles and root `.dockerignore` added |
| 2026-11-23 | P0-T9 — docker-compose dev + self-host shape: root `docker-compose.yml` builds the T8 production Dockerfiles (`postgres:18` + api + web; `VITE_API_URL` web build-arg; both DB URLs on the one `myofficehrm` DB per adr/0007 + migration-runner D1/D3) as the canonical `14` §1 install; `.env.example` reconciled to the single-DB canon; bootstrap/migrations/provisioning remain the documented Phase-1 seam |
| 2026-11-23 | P0-T11 — AGENTS.md layout synced to the real tree + rules↔lint audit (11 boundary rules: 8 lint-covered, 3 review-only + documented symbol-export gap; 4 tenancy rules tagged runtime) + contributor/agent quickstart; boundary lint extended `apps/api/src` → `apps/**/src` + `packages/**/src` (driver + `db-*` bans reach web/storybook/packages; symmetric db-catalog↛db-business bans); lint self-test (`fixtures/` + `node --test` harness, 21 cases) wired into turbo `test`; `flag-as-external` widened for scoped subpath imports; plugin pinned exact |
| 2026-11-23 | P0-T10 — TZ/locale/money foundation (`packages/types`, spec `02` §8 / `03` §10 / `15` §1): `Money` (bigint minor units + ISO-4217 minor-unit exceptions table, same-currency arithmetic, `half-up`/`half-even`/`truncate` exposed as the per-component rounding primitive), owner-timezone business dates (zero-dep `Intl` parts-extraction — ambiguous wallclocks → earliest instant, gaps/skipped dates → first valid at-or-after; 23h/25h DST days + Apia skip tested), branded ids (`Brand<Name>` + `new*Id()`), i18n scaffold (mandatory-zone `formatDate`, `formatNumber`/`formatCurrency`, `createTranslator`, `directionOf`); vitest wired — first `packages/*` tests |
| 2026-11-23 | P0-T12 — docs + spec hygiene (closes Phase 0): `docs/architecture/theming.md` written (token pipeline colourmap.json → colours.ts → scheme-css plugin → `virtual:schemes.css` → index.css roles/`@theme` map; scheme model; runtime API; consumers incl. storybook toolbar globals + `colourmap.json` subpath export; validate/generate tooling); Phase-1 lookahead gains the web e2e harness card (`08` §6 scenarios, runner + CI wiring deferred to Phase-1 decisions); `architecture/README.md` table synced (theming/theme-tokens/migration-runner all landed — "planned"/"becomes generated" rows were stale); index drift check clean in `spec/modules/README.md` + `adr/README.md`; stale-identifier sweep found no doc-level residue outside decision-log/changelog/dated-record context |
| 2026-11-23 | P0-T2–T5 backfill (terse — cards predate the changelog convention): T2 monorepo scaffold (pnpm+turbo, `ci.yml`/`dependabot.yml` seeded), T3 theme extraction (`packages/theme`+`ui`, storybook, `17` §4 conformance), T4 `apps/api` NestJS skeleton (`02` §5 buckets, `/health`, boundary lint), T5 `apps/web` React skeleton (theme consumption, pre-paint scheme+mode) + `762306c` CI fix (orm-spike `prisma generate` before `tsc`) |
| 2026-11-23 | P1-T1 — migration runner productized + Phase-1 schema foundation: spike ported to `packages/db/business` (`migrate` CLI, env-only `MIGRATION_*`/`BUSINESS_DATABASE_URL`, advisory lock + ledger + immutability + non-transactional directive, bootstrap with ledger-ACL/role assertions + URL-derived role passwords); catalog set (`tenants`→`platform_settings`) + business identity set (`users`→`password_policies`) under `(tenant_id, id)` PKs, composite FKs, RLS+FORCE sargable-predicate policies; coverage/isolation/N−1 checks asserted via CLI + vitest; Drizzle schema sets in `db/{catalog,business}`; one-shot `migrate` compose service; CI `integration` runs the productized runner (spike stays as dated proof). No phase-1 backlog file yet — evidence recorded here for the owner |
| 2026-11-23 | P0-T13 — Phase-0 review remediation (`docs/reviews/2026-11-23-phase-0-review.md`, "block sign-off" → remediated): ledger created before the default-privileges net + `REVOKE` heal + post-bootstrap ACL/role-flag assertions (blocker); decision gate recorded — `17` §9 D-th-1/2 decided, D-th-3 deferred, D-th-4 → Phase 4, `08` §8 DAG + §3 N/N−1 direction decided, D8/D13/D14/D16 pending-owner (blocker); `rls`/`coverage` hard assertions; `packages/types` wallclock/timezone/direction/bigint/MGA fixes (74 tests); avatar `text-accent-90` + validator covers the primitive pairing; boundary lint + self-test (`.storybook`, shared↛db-catalog, spike bans, 28 cases); Compose `API_PORT` host-port contract + nginx SPA fallback + contract-job detection; dev advisories cleared via workspace overrides; T1–T5 evidence blocks + changelog backfill; carried to Phase 1: pin-to-SHA (owner-deferred), pool isolation, provisioning concurrency, `VITE_API_URL` consumer, merge gating, drift-audit/DEK/erasure ownership |
| 2026-11-23 | `docs/roadmap/phase-1-backlog.md` authored — the Phase-1 card set per `09` §11, written retroactively (P1-T1 merged via PR #23 ahead of it; recorded COMPLETE with the merge pointer as evidence — schema + runner folded into one card, so the doc's numbering is canonical over earlier 13-card sketches); P1-T2–T13 drafted from the lookahead remainder (executor + ADR 0004, RLS-posture completion, auth + ADR 0006, provisioning concurrency, entitlement snapshot + ADR 0005, hash-chained audit, `Money` serialization, web auth + `VITE_API_URL`, e2e harness, ops hardening, tail docs — `multi-tenancy.md` + `employee-core.md`); pending-owner D8/D13/D14/D16 + merge-gating verification mapped; Phase-1 exit gate stated. Docs-only |
| 2026-11-24 | P1-T2 — tenant resolution + executor layer (`adr/0004`, `00` → v0.5.1): `TenantResolutionMiddleware`/`TenantResolver` in `shared/tenancy/` resolve server-side (fixed-id → host-map → subdomain precedence; catalog `tenants` via the `TENANT_DIRECTORY` port; `active`-only → fail-closed `TENANT_UNRESOLVED`); `TenantContext` = AsyncLocalStorage (jobs re-establish via `run()`); `withTenant()` lands — `createTenantExecutor` issues transaction-scoped `set_config('app.current_tenant_id',…,true)`; `PLATFORM_EXECUTOR` constructed in `catalog/`, sets no context, never re-exported; URL-keyed single `pg.Pool` registry (`app_runtime`); query helpers in `db-*` packages (driver denylist bars `catalog/` too); symbol-export gap closed — `importNames` + specifier bans (pool/factory/platform/tenant-internal/resolution names), self-test 28 → 40; `docs/architecture/multi-tenancy.md` written; CI `integration` runs the DB-gated specs; `packages/types` `.js`-suffix enabling fix |
| 2026-11-24 | P1-T3 — RLS posture completion (`adr/0007` conds 4+5+9 end-to-end): `shared/db/pool-isolation.integration.spec.ts` runs through the production construction (`createTenantExecutor(getRuntimePool(BUSINESS_DATABASE_URL))` as `app_runtime` NOSUPERUSER NOBYPASSRLS — asserted in-suite) — sequential alternating-tenant reuse, a rendezvous interleave of two open tenant transactions, a burst > pool max onto reused connections; `08` §4/`07` §3 deny matrix through the executor path (WITH-CHECK insert/update-move rejections, foreign UPDATE/DELETE touch zero); unset-context read/write fail closed; post-traffic sweep checks EVERY pooled connection for residual `app.current_tenant_id` — the session-`SET` detector, proven red against a session-scoped executor build (evidence on the card). `migrate drift` = posture-audit skeleton (`14` §6): live `pg_policy`/`pg_class` RLS+FORCE/role attrs/table ACLs (owner-only `schema_migrations` ledger incl.) diffed vs `policy-coverage.json` both directions — dropped table = `table-missing` (catalog via enumeration, business via `src/schema.ts`); structured report + non-zero exit — never silent; scheduler/sink = P1-T11. Introspection factored to `src/migrate/posture.ts` (shared by coverage + drift, CLI-internal — cond 3); CI `integration` runs it |
| 2026-11-24 | P1-T4 — per-tenant auth + session rotation (`07` §1/§2, `adr/0002` as amended): fail-closed global `AuthGuard` inside `TenantContext` (`claims.tid` = resolved tenant; live session/user/permissions via `withTenant()` — revoked sessions kill access tokens); argon2id credentials + tenant `PasswordPolicy` (complexity/expiry/history/lockout) with constant-shape `INVALID_CREDENTIALS` + `AuthenticationEvent` telemetry; sessions = opaque rotating refresh (sha256 at rest, strict rotation, `reuse-detected` family revoke) + 15-min HS256 access JWTs (`AUTH_TOKEN_SECRET`, ephemeral dev fallback); web cookies `mohr_refresh`/`mohr_csrf` + HMAC CSRF guard; OIDC-shaped bearer pair for BFF/mobile; `UserToken` invite/reset/verify flows behind a `Mailer` port; TOTP (RFC 6238, AES-256-GCM at rest) + recovery codes; `resource:action` permission guard; fixed-window auth rate limit. Migration `0022` widens `sessions.revoked_reason` (`credential-change`) — `03` §3 → v0.6. **ADR 0006 accepted** (token formats/signing keys/argon2id/TOTP encryption); `adr/README` + `00` §6 (→v0.5.2) indexed; `multi-tenancy.md` §9 (→v0.2). 16-test DB-gated suite proves rotation/reuse-family-revoke/lockout/deny-matrix/cross-tenant/MFA/hash-at-rest |
