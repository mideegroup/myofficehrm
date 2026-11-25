# Phase-1 Backlog — Identity, Tenancy & Entitlement Foundation

<!--
status: normative
version: 0.1
owner: product owner
class: process — execution-ready task list (spec 09 §11 task template)
depends-on: 00 (decision log — pending-owner items), 09 (phase definition),
            roadmap/development-roadmap, adr/0007 (tenancy conditions),
            reviews/2026-11-23-phase-0-review
last-updated: 2026-11-23
-->

Spec `09` §3: "catalog schema (Tenant, IdentityStub, PlatformUser,
Entitlement, UsageRecord, ProvisioningJob, PlatformAuditLog) · business
schema foundation (User/Role/Permission/UserRole/Session/ApiKey —
tenant-scoped rows) · authentication (per-tenant) · sessions (F8) ·
tenant resolution → `tenant_id` context + the scoped executor
(`withTenant` + `SET LOCAL`) and the platform executor · RLS posture:
policies + `FORCE` + runtime role `NOSUPERUSER NOBYPASSRLS`, role
separation, CI schema-policy coverage test (`adr/0007` — all 13
conditions) · tenant provisioning (INSERT + tenant-scoped seed +
ProvisioningJob) · single-DB migration apply for catalog + business
schemas · entitlement service reading catalog/license token →
`TenantSetting` snapshot · audit foundation (hash-chained)."

Acceptance per `09` §3: auth works per tenant · protected endpoints
enforce permissions · cross-tenant access is denied by enforced RLS and
the resolution + executor path is attack-tested (`07` §3, `08` §4 —
policy coverage, connection-reuse through the production role, deny
matrix) · provisioning creates a working tenant · migrations apply
expand-contract on the shared schema.

> **This backlog was authored after P1-T1 merged** — the phase began
> without its planning doc, so the first card's record below is
> retroactive (evidence = the merge commit, not a fresh verification).
> Every remaining card is drafted from the Phase-0 lookahead
> (`phase-0-backlog.md` tail) + roadmap §2's Phase-1 row **minus what
> P1-T1 already consumed** — the cards describe what is LEFT, not the
> stale lookahead text.

> **Numbering note (canonical):** earlier planning sketches used a
> 13-card split where the schema and the migration-runner were separate
> cards. Both shipped inside P1-T1 (PR #23), so the numbering in THIS
> document is canonical from here — whichever number the next card's
> conversation used, the doc wins.

## Inherited gate — pending-owner items + carried verification

Phase-1 cards must not silently decide these. Status per `00` §6 is
**provisional** — no values are invented anywhere in this backlog; a card
either follows the recorded provisional default or stops and raises per
`00` §9.

### Pending owner (`00` §6)

| ID | Decision | Cards it touches | Blocking? |
|----|----------|------------------|-----------|
| D8 | Self-hosted push relay (vendor-operated relay → FCM/APNs) | nearest: P1-T5's `welcome` side effect — a notification send, in-app/email channels only (`14` §7 demo constraint is in-app anyway); push is a mobile-era concern (`16`, Phase 6/7) | no — trigger-deferral canonized in `00` §6 (P1-T14/R3): decide before the first push consumer / Phase-7 mobile |
| D13 | BFF deployment (embedded in core api / separately deployable) | P1-T4 (the `13` §4 token-flow endpoints land inside `bff/`), P1-T9 (where auth surfaces mount) | no hard block — trigger-deferral canonized in `00` §6 (P1-T14/R3): confirm the embedded default before the first `bff/` endpoint ships (= P2-T11) |
| D14 | Eventing (transactional outbox; in-process dispatch now, queue later) | P1-T5 (side-effect dispatch — `OutboxEvent` is not yet migrated; the first consumer adds the expand migration), P1-T7 (audit enrichment per `02` §7) | no hard block — trigger-deferral canonized in `00` §6 (P1-T14/R3): first real consumer = P2-T6 lifecycle events; choosing otherwise is a `00` §9 stop-and-raise |
| D16 | Docs home (planning folder → product repo `docs/`) | none — P0-T1 already executed the stated migration; the repo IS the docs home | no — recorded decided in `00` §6 (P1-T14/R3) |

### Verification carried (owner action)

- **Merge gating** (`08` §8 — "branch protection requires every lane
  green"): verified ABSENT in P1-T11 — the free private plan cannot
  enforce server-side branch protection (`protected:false`, protection
  endpoint 404, rulesets → plan-upgrade 403). Recorded exception:
  enforcement = the local `pre-push` hook + PR convention; when the
  plan upgrades or the repo goes public, `development` protection must
  require all six lanes green.

---

## Task cards

### P1-T1 — Migration runner productized + Phase-1 schema foundation — COMPLETE (retroactive)

**Objective (as executed):** productize the P0-T7 migration-spike runner
into `packages/db/business` and land the first real migration set. This
card folded THREE lookahead items into one: "catalog schema (Tenant,
IdentityStub, PlatformUser, Entitlement, UsageRecord, ProvisioningJob,
PlatformAuditLog)", "business identity schema (tenant-scoped rows)", and
"single-DB migration runner productized" — earlier sketches kept the
schema and the runner as separate cards.

**Delivered scope (from the merge record — `09` §3, `03` §2/§3/§11,
`adr/0007` conds 1–4, `08` §3):**

- 21 migrations `0001`–`0021`, one contiguous `NNNN_<catalog|business>_
  <name>.sql` sequence — 9 catalog (`tenants`, `identity_stubs`,
  `platform_users`, `platform_sessions`, `entitlements`,
  `usage_records`, `provisioning_jobs`, `platform_audit_logs`
  (hash-chained shape per `03` §8), `platform_settings`) + 12 business
  identity (`users`, `password_history`, `user_tokens`, `roles`,
  `permissions`, `role_permissions`, `user_roles`, `sessions`,
  `mfa_recovery_codes`, `api_keys`, `authentication_events`,
  `password_policies`). Every business table: `PRIMARY KEY
  (tenant_id, id)`, composite `(tenant_id, …)` FKs `ON DELETE CASCADE`,
  tenant-scoped uniques, `ENABLE`+`FORCE` RLS with the SARGABLE
  `nullif(current_setting('app.current_tenant_id', true), '')::uuid`
  predicate in `USING` + `WITH CHECK`, explicit `app_runtime` DML
  grants.
- Productized runner `packages/db/business/src/migrate/` — asserted
  `bootstrap|apply|status|coverage|isolation|compat|reset` CLI driven by
  env-only URLs (`MIGRATION_ADMIN_URL` / `MIGRATION_DATABASE_URL` /
  `BUSINESS_DATABASE_URL`); sha256 immutability gate, session-scoped
  `pg_advisory_lock`, per-migration transactions with failed-attempt
  ledger rows + resume, `-- migrate: non-transactional` directive.
  Bootstrap asserts role flags (`NOSUPERUSER NOBYPASSRLS`) + the
  owner-only ledger ACL and derives role passwords from the URL
  credentials (`adr/0007` conds 2–3).
- Asserted checks: `coverage` (policy command/roles/expression
  structure + catalog enumeration via `policy-coverage.json` — RLS-/
  FORCE-/policy-free asserted), `isolation` (self-seeding `chk-`
  fixtures through `app_runtime`: per-tenant sets, WITH-CHECK write
  rejection, unset-GUC zero, owner-under-FORCE zero, admin-sees-all),
  `compat/` N/N−1 replay per the decided direction (`08` §3).
- One-shot `migrate` compose service — `MIGRATION_*` envs live ONLY
  there (never the api env, `adr/0007` cond 3); api waits on
  `service_completed_successfully`; `docker compose up` reaches a
  migrated schema.
- CI `integration` runs the productized runner
  (bootstrap → apply → coverage → isolation → compat + the package test
  suite); `tooling/migration-spike` stays runnable as the dated Phase-0
  proof, no longer the CI path.
- Drizzle `pg-core` schema sets in `packages/db/{catalog,business}` —
  DB drivers stay inside the db packages (lint denylist).

**Acceptance (met):** the `09` §3 schema + single-DB-migration items
land as shipped code — the runner is productized, asserted, wired into
compose + CI, and the identity schema exists under enforced RLS.

**Evidence (retroactive, 2026-11-23):** merged via PR #23 — merge
commit `6d192dc` on `development` (branch commit `a25f96d`,
`feature/p1-migration-runner-identity-schema`). The merge pointer + its
commit message + the `CHANGELOG.md` entry are the record — this doc
predates the backlog, so no fresh verification run is claimed here.

**Non-goals (deliberately left → owning cards):** `withTenant()` +
platform executor + pool (P1-T2); production-pool isolation suite +
drift audit (P1-T3); identity-table consumers — auth, sessions,
password policy (P1-T4); `ProvisioningJob` runner + slug concurrency
(P1-T5); `tenant_settings`/`outbox_events`/`audit_logs` tables (P1-T6,
D14 consumer, P1-T7); business `AuditLog` chain writer (P1-T7).

---

### P1-T2 — Tenant resolution + executor layer

**Objective:** the request → `Tenant` row → `tenant_id` context path
and the two-executor construction land in `apps/api` — the structural
asymmetry (AGENTS.md boundary rules, `adr/0007`) becomes code, not
prose.

**Context:** `02` §4 tenancy mechanics; `03` §11 executors (two paths,
not one); `adr/0007` conds 6–8 (single data path, raw pool never
exported, transaction-scoped `SET LOCAL` only); `00` §3 (never
browser-supplied tenant IDs). Structural homes per AGENTS.md:
`withTenant()` constructed + exported by `shared/`; the platform
executor constructed in `catalog/` from `db-catalog` and never
re-exported — the `shared/`/`catalog/` READMEs already reserve the seam.
P1-T1 shipped the Drizzle schema sets these wrap. `adr/README` reserves
`0004` for exactly this design (tenant resolution & scoped-executor
design — F6/F7/F13 mechanics).

**Requirements:**

- Tenant resolution: request → tenant identity (SaaS subdomain per F13 /
  configured mapping / self-hosted fixed tenant id per `adr/0007`
  isolation tiers) → catalog `tenants` read via the platform executor →
  request-scoped `tenant_id` context (Nest middleware + request-scoped
  DI). Server-side only — never browser-supplied IDs, no DB routing.
- `withTenant(tenantId, fn)` in `shared/`: opens a transaction, issues
  `SET LOCAL app.current_tenant_id` (or `set_config(..., true)`), runs
  `fn` inside; transaction-scoped only — never session-level `SET`.
  Repositories receive only this executor via DI; background jobs
  re-establish context through it (cond 11 contract).
- Platform executor constructed in `catalog/` — sets NO tenant context,
  never re-exported through `shared/`; a tenant-scoped executor must
  never touch catalog tables (a policy would silently zero them).
- One shared `pg.Pool` per deployment connecting as `app_runtime`
  (`02` §4); the raw pool never leaves the construction seams —
  business code has no import path to it or to any DB driver (lint
  denylist already enforced; keep it true).
- **ADR 0004 written at decision time** — the reserved slot is consumed;
  records the resolution strategy + executor construction; `adr/README`
  + `00` §6 index updated.
- Symbol-export gap closed: `no-restricted-imports` `importNames` ban
  wired once executor export names stabilize (AGENTS.md records this as
  the Phase-1 follow-up).
- Boundary lint + self-test extended for the new modules/exports
  (`tooling/eslint`).

**Acceptance:** business reads work only through `withTenant()` and
catalog reads only through the platform executor — cross-use is
structurally impossible (no import path, not convention); repositories
cannot reach the raw pool; `07` §3/`08` §4 abuse cases covered at
unit/integration level (wrong-context, stale-cache, spoofed context);
basic context-leak smoke on reused connections green (the full
production-pool isolation suite is P1-T3); ADR 0004 accepted.

**Evidence (2026-11-24 — awaiting review on `feature/p1-executor-layer`;
commit pointer lands at merge):**
[`adr/0004`](../adr/0004-tenant-resolution-executor-layer.md) accepted;
explainer `docs/architecture/multi-tenancy.md` written. Abuse/leak test
names — unit: `shared/tenancy/tenant-context.spec.ts` (stale-context
non-leakage between `run()` scopes), `tenant-resolver.spec.ts`
(precedence, host normalization, fail-closed),
`tenant-resolution.middleware.spec.ts` (spoofed `X-Tenant-*` headers
ignored — server-side only, context `run()` wrapping);
DB-gated (`BUSINESS_DATABASE_URL` + `CATALOG_DATABASE_URL`, CI
`integration` shape): `shared/db/executor.integration.spec.ts`
(wrong-context zero-rows via RLS; pooled-connection `SET LOCAL` →
commit → re-checkout clean-GUC leak smoke), `catalog/tenant-directory.spec.ts`
(platform-executor catalog read — thin proof path; business proof =
`TenantProbeRepository` → `countTenantUsers`). Boundary self-test delta:
28 → 40 cases — 9 new denied edges (raw-pool name + namespace-specifier,
api-root pool, platform-executor name, `TENANT_DIRECTORY`,
`TenantResolver`, `TENANT_EXECUTOR`-in-catalog, shared `export … from`
re-export, package relative escape) + 3 new allowed controls (catalog
pool seam, `TENANT_EXECUTOR`/`TenantContext` contract, root middleware).

**Non-goals:** authN/authZ (P1-T4); the full pool-isolation suite +
drift audit (P1-T3); provisioning (P1-T5); domain endpoints beyond what
the path's proof needs.

---

### P1-T3 — RLS posture completion (production-pool isolation + drift-audit skeleton)

**Objective:** close the `adr/0007` acceptance conditions T1's schema
cannot prove — connection-reuse isolation through the production pool
+ the production runtime role (cond 9) and the nightly drift-audit
skeleton (cond 5).

**Context:** T1 productized asserted `coverage`/`isolation` checks as
migrate-CLI steps — real assertions, but through the CLI's own
connections, not the app's pool. The Phase-0 review (S1) + the
lookahead: the spike's single-`Client` proof is necessary but
insufficient — superuser/table-owner test connections mask RLS
failures. `08` §4 defines the security suite; `07` §3 names the attack
surface; `14` §6 owns the nightly audit. **Depends on P1-T2** — the
production pool + executors exist there.

**Requirements:**

- Pool-isolation suite through the production `pg.Pool` as
  `app_runtime` (`NOSUPERUSER NOBYPASSRLS`): sequential + concurrent
  `withTenant()` calls on reused connections never leak `tenant_id`
  context; unset-context queries see zero tenant rows; cross-tenant
  writes rejected by `WITH CHECK`.
- Deny-matrix cases per `08` §4 / `07` §3 executed through the real
  executor path — not raw SQL shortcuts.
- Deliberate-failure proof: a session-level `SET`/context leak makes
  the suite red (the test detects the failure mode it guards — proven,
  not assumed).
- Nightly drift-audit skeleton (`adr/0007` cond 5, `14` §6): a
  scheduled job shape that diffs live `pg_policies` /
  `pg_class.relrowsecurity` / `relforcerowsecurity` + role attributes +
  grants against the `policy-coverage.json` baseline; drift surfaces as
  a report/alert, never silently.
- CI wiring: the pool-isolation suite runs in the `integration` stage
  alongside the runner checks (`08` §8 DAG).

**Acceptance:** isolation suite runs under `app_runtime` through the
production pool in CI; the deliberate-leak case fails; the drift audit
flags a manually-added policy/grant in a scratch run; `adr/0007`
conds 4 + 9 are asserted end-to-end in CI.

**Evidence (2026-11-24 — awaiting review on `feature/p1-rls-posture`;
commit pointer + CI run link land at merge):**

Pool-isolation suite —
`apps/api/src/shared/db/pool-isolation.integration.spec.ts` (11 tests,
DB-gated on `BUSINESS_DATABASE_URL` + `MIGRATION_ADMIN_URL`, `chk-pool-`
fixtures, always teardown). It constructs the executor through the
PRODUCTION path verbatim — `createTenantExecutor(getRuntimePool(
BUSINESS_DATABASE_URL))`, the same two calls `tenantExecutorProvider`
makes — and asserts in-suite that pooled connections are `app_runtime`
with `rolsuper=false rolbypassrls=false` (cond 9 verbatim: the
production pool *and* the production role). Covered: sequential
alternating-tenant reuse; a rendezvous interleave holding two tenants'
transactions open mid-flight (each sees only its own rows + own GUC
before and after the other interleaves); a `max + 6` burst queuing
onto reused connections (the concurrency T2's `max: 1` smoke could not
cover); the `08` §4/`07` §3 deny matrix through the executor path —
cross-tenant INSERT and UPDATE-move rejected by `WITH CHECK`, foreign
UPDATE/DELETE touch zero rows; unset-context read/write fails closed.
Green run (local, migrated scratch DB — same shape as CI
`integration`):

```
Tests  11 passed (11)  — pool-isolation.integration.spec.ts
```

Deliberate-failure proof (recorded — the suite catches the thing it
guards): the executor was patched locally to `set_config(
'app.current_tenant_id', <id>, false)` — session-level `SET`, the
cond-8 failure mode — and the suite run. RED output:

```
× a checked-out connection reports a clean GUC after every commit
  → expected 'f84b2cd9-…' to be ''
× a bare pooled query with no tenant context sees ZERO rows
  → expected 1 to be +0   (the leaked context granted row visibility)
× EVERY pooled connection reports a clean app.current_tenant_id
  → expected 'f84b2cd9-…' to be ''
Tests  3 failed | 8 passed (11)
```

Note the signature: in-transaction visibility stays green under a
session `SET` (each `withTenant` re-sets the GUC inside its tx) — only
the leak detectors fail, which is exactly what cond 8 demands. The
all-connections sweep (`pool.connect()` × `pool.options.max`) is the
kept test guarding the failure mode; the mutation was reverted after
the run (uncommitted scratch — `git diff` clean on `executor.ts`).

Drift-audit skeleton — `packages/db/business/src/migrate/drift.ts`
exposed as `pnpm -F @myofficehrm/db-business migrate drift`: diffs
live `pg_policy` (name/table/command/roles/expressions),
`pg_class.relrowsecurity` + `relforcerowsecurity`, `pg_roles`
attributes (`app_migration`/`app_runtime` NOSUPERUSER NOBYPASSRLS),
and non-owner table grants (the `catalog.schema_migrations` ledger
ACL — Phase-0 B2 — checked first-class) against the
`policy-coverage.json` baseline — in BOTH directions, so a dropped
table is `table-missing` drift (catalog via the baseline enumeration;
business via the `src/schema.ts` table set — the baseline has no
business enumeration by design); emits a structured `DriftReport` +
non-zero exit. `coverage.ts` gained the same missing-catalog reverse
check. Introspection is factored into
`src/migrate/posture.ts` — ONE copy of the catalog/RLS/ACL queries
shared by `coverage.ts` (unchanged external behavior — the rogue-table
test still passes) and the audit. Kept CLI-internal, not exported
through the package barrel: the audit runs on migrate-only
credentials the api env never carries (cond 3) — the migrate CLI is
the seam the P1-T11 scheduler wraps. Scratch run (postgres:18
container, migrated 0001–0021): clean `drift: PASS`; after
`CREATE POLICY drift_demo ON catalog.platform_settings … +
GRANT SELECT ON catalog.schema_migrations TO app_runtime +
ALTER ROLE app_runtime BYPASSRLS`:

```
drift: FAIL — 3 drift item(s) vs baseline:
  [policy-unexpected] catalog.platform_settings: policy 'drift_demo' on
    a platform-global table — catalog/exempt tables carry none
  [grant-unexpected] catalog.schema_migrations: app_runtime holds
    SELECT — the migration ledger is owner-only (Phase-0 review B2)
  [role-attrs] role:app_runtime: rolsuper=false rolbypassrls=true —
    both app roles must be NOSUPERUSER NOBYPASSRLS (adr/0007 cond 2)
exit 1; reverted → drift: PASS
```

The same detection runs as repeatable DB-gated tests in
`checks.test.ts` (inject policy + ledger grant → both flagged;
`ALTER TABLE … RENAME` → `table-missing` + `table-unknown` flagged —
cleanup → clean) — drift detection is CI-asserted, not just a manual
record. CI: `integration` runs `migrate drift` after `compat` and the
api suite (carrying the new spec) under the same env set — conds 4
(existing `coverage` step) + 9 (new suite) assert end-to-end in CI.
Spec-visible behavior: none beyond the already-normative `08` §4
suite + `14` §6 audit — no normative doc changed, so no spec header
bumps.

**Non-goals:** executor implementation (P1-T2); full observability /
alerting stack + ops ownership of the audit (`14` §6 — P1-T11); DEK
crypto-isolation (P1-T11 ownership, Phase-2+ implementation).

---

### P1-T4 — Per-tenant auth + session rotation

**Objective:** tenant-user authentication on the T1 identity schema —
login, `PasswordPolicy` enforcement, session rotation — per `07` §1 and
`adr/0002` (as amended by `adr/0007`).

**Context:** `00` F7/F8 (credentials + sessions as tenant-scoped rows);
D7 (web = httpOnly cookie + CSRF; mobile/BFF = OIDC-shaped token flow,
`13` §4); `03` §3 names the consuming tables (all landed in T1);
`adr/README` reserves `0006` (auth token format & signing keys — the
Phase-1 auth detail design). Session/token state lives behind
`withTenant()` — depends on P1-T2 (resolution must resolve before auth
evaluates tenant policy).

**Requirements:**

- Credential verification — password hash = argon2id default,
  cost-tuned; the algorithm choice is owned by ADR 0006 (it already
  covers token format + signing keys — hash-at-rest is the same
  family), not left to implementer mood. Plus the `PasswordPolicy`
  consumer: complexity, expiry (`lastPasswordChangeAt` vs
  `expiryDays`), history (`PasswordHistory` reuse check vs
  `historyCount`), lockout (`failedLoginAttempts`/`lockedUntil` vs
  `lockoutAttempts`/`lockoutDurationMinutes`).
- `Session` lifecycle: hashed refresh tokens at rest, expiry +
  rotation-on-use, reuse-detection revokes the session family
  (`13` §4, `03` §3 `revokedReason`); device/IP/user-agent metadata for
  admin views + security auditing.
- `UserToken` flows: invite, password-reset, email-verify — hashed
  tokens at rest, expiry, single-use status transitions
  (`pending|used|revoked|expired`).
- `AuthenticationEvent` writes for auth attempts post-resolution —
  `userId` nullable (failures may not resolve to a user); pre-resolution
  failures stay platform-side telemetry (`03` §3).
- Web auth = httpOnly cookie + CSRF (D7); the token flow is OIDC-shaped
  so BFF/mobile build on it, not around it (`13` §4) — **ADR 0006
  written at decision time** (token format + signing keys + the
  credential hash-at-rest choice); `adr/README` + `00` §6 updated.
- RBAC primitives: `Role`/`Permission`/`UserRole` resolution →
  permission guard (`resource:action` keys; scoped-role columns honored
  as far as Phase-1 surfaces need); server-side enforcement on every
  protected operation (`07` §2, `00` §3).
- MFA architecture seam: TOTP + `MfaRecoveryCode` consumption
  (`07` §1 — required for privileged roles on SaaS); `totpSecret`
  encrypted at rest.
- Security tests (`08` §4): session rotation/reuse, rate limiting on
  auth endpoints, lockout, deny matrix.

**Acceptance:** a seeded tenant user logs in end-to-end; rotation-on-use
+ family revocation on reuse proven; lockout/expiry/history enforced
per `PasswordPolicy`; `AuthenticationEvent` rows recorded; ADR 0006
accepted + indexed.

**Evidence (2026-11-24 — awaiting review on `feature/p1-auth`;
commit pointer + CI run link land at merge):**

ADR — `docs/adr/0006-auth-token-and-secret-mechanics.md` **accepted**
(HS256 access/MFA-challenge JWTs, opaque rotating refresh, sha256 /
argon2id / AES-256-GCM at rest, `AUTH_TOKEN_SECRET` +
`AUTH_TOTP_ENCRYPTION_KEY` semantics); `adr/README` + `00` §6 (F8, D7)
indexed.

Auth-flow suite —
`apps/api/src/platform/auth/auth-flows.integration.spec.ts` (16
tests, DB-gated on `BUSINESS_DATABASE_URL`, boots the full
`AppModule` + real global `AuthGuard`, `auth-` fixtures with always
teardown). Test names:

- `a seeded tenant user logs in; the refresh secret is sha256-at-rest, never the raw token`
- `unknown user and wrong password produce the SAME INVALID_CREDENTIALS envelope; events still land`
- `refresh rotates the stored hash; the previous credential is dead`
- `replaying a rotated-out refresh token revokes the WHOLE session family`
- `logout revokes the session its refresh credential names — but a forged '<sid>.<anything>' does NOT`
- `lockoutAttempts locks the account; even the correct password 401s inside the window`
- `password expiry — lastPasswordChangeAt older than expiryDays flags passwordChangeRequired`
- `password history — reusing a recent password is PASSWORD_POLICY_VIOLATION`
- `no bearer → 401; forged token → 401; valid token → principal + permission set`
- `@RequiresPermissions — missing key → 403 PERMISSION_DENIED; granted key → pass; @Public → pass without a token`
- `a revoked session's access token dies immediately`
- `tenant B's context cannot see tenant A's user; A-issued access tokens die under B`
- `invite-accept creates an active user; the token is single-use`
- `password reset: request stores a hashed token; confirm sets the new password and kills sessions`
- `email verify marks emailVerifiedAt; token hashes stay at rest only`
- `enroll → confirm enables MFA; login then requires the second factor; a recovery code is single-use`

Green run (local, migrated postgres:18 — same shape as CI
`integration`; `pnpm -F @myofficehrm/api test` with
`BUSINESS_DATABASE_URL` set — unit + DB-gated in one run):

```
Test Files  15 passed (15)
     Tests  120 passed (120)   — auth-flows.integration.spec.ts: 16/16
```

Session rotation + reuse evidence is the second describe block:
rotation proves the stored hash advances and the prior credential is
dead; the replay test presents the rotated-out token and asserts the
session row's `revoked_reason = 'reuse-detected'` — then presents the
*current* credential and gets `UNAUTHENTICATED` (the family is dead,
not just the replayed token). `AuthenticationEvent` writes are
asserted per flow (`login` success/failure rows, `login.failed`,
`mfa.verified`, `password.changed`, token-flow events — all
tenant-scoped, `userId` nullable on unresolvable failures).

Spec reconciliation (the card's "two truths" clause, exercised):
`auth.service.ts` revokes sessions `'credential-change'` on password
change/reset — `03` §3's CHECK knew only user-signout/admin-revoke/
reuse-detected/expired. Reconciled at the schema: migration `0022`
widens the constraint (expand-only), `schema.ts` + `03` §3 comment +
header (→v0.6) updated.

Unit specs (always-on): `password-policy.spec.ts` (complexity/expiry/
history/lockout matrix + defaults), `totp.spec.ts` (RFC 6238 vectors,
AES-256-GCM round-trip + tamper), `auth.tokens.spec.ts` (JWT sign/
verify/claims, refresh parse/hash, CSRF HMAC), `csrf.guard.spec.ts`,
`rate-limit.spec.ts`.

**Non-goals:** SSO/SAML/SCIM (premium pack, `12`); platform-operator
auth (`PlatformUser`/`PlatformSession` — a later ops surface); the web
UI (P1-T9); `bff/` endpoints (post-D13 seam); `ApiKey` consumers
(later surface); `MfaRecoveryCode` UX beyond the mechanism.

---

### P1-T5 — Tenant provisioning job (concurrent-retry safe)

**Objective:** `ProvisioningJob`-driven provisioning — `INSERT tenants`
+ tenant-scoped seed + retryable external side effects — safe under
concurrent retry, per `14` §2.

**Context:** `catalog.tenants` (partial unique `slug WHERE deleted_at
IS NULL`) + `catalog.provisioning_jobs` shipped in T1; the spike proved
sequential retry + one-tx idempotent provisioning only — the review
requires owning concurrent retry + activation-after-side-effects
explicitly (the spike marks tenants active immediately). Step order per
`14` §2 / `03` §2: `insertTenant → seed → registerStub → entitlement →
welcome → activate`. Depends on P1-T2 (executors) + P1-T4 (the seeded
admin's credential shape comes from the auth model).

**Requirements:**

- Job runner over `provisioning_jobs`: resumable steps, `attempts`/
  `failed` state machine, error capture — the job table is the
  transaction for the steps that live outside the one-tx insert+seed.
- Slug uniqueness under concurrent retry: simultaneous provisions for
  one slug resolve to exactly one tenant — the partial unique index is
  the backstop; claim/retry is honest (no double-active, no hung
  `provisioning` rows).
- Idempotent + retry-safe: any step re-run is a no-op or a resume;
  external side effects (welcome notification, IdentityStub sync,
  entitlement snapshot) are at-least-once with idempotent receivers.
- Activation discipline: `status` `provisioning → active` only after
  the side effects land; terminal failure → `failed`, never half-active.
  Abandoned-signup cleanup policy per `14` §2 noted.
- `IdentityStub` write for the initial admin + the reconcile path
  documented (derived, rebuildable index — `00` F7).
- If side effects dispatch via outbox: `OutboxEvent` expand migration +
  in-process dispatch — the D14 provisional default (`00` §9 applies to
  alternatives; see the inherited gate).
- Tests: concurrent same-slug provisions, kill-and-resume at each step
  boundary; fictional seed only (`08` §9, `00` §3).

**Acceptance:** concurrent same-slug → one tenant; kill at every step
boundary → resume converges to `active`; no tenant reaches `active`
with a failed side effect; provisioning works via the documented
self-hosted first-run path (setup wizard seam, `14` §1–2) AND a
scriptable path.

**Evidence (2026-11-24 — awaiting review on `feature/p1-provisioning`;
commit pointer + CI run link land at merge):**

Provisioning suite —
`apps/api/src/catalog/provisioning/provisioning.integration.spec.ts`
(11 tests) + `provisioning.first-run.spec.ts` (2 tests — token-free
gate mode; own file because `ConfigModule.forRoot` freezes env at
first `SharedModule` import), DB-gated on `BUSINESS_DATABASE_URL` +
`CATALOG_DATABASE_URL`, real `SharedModule` + real executors, only the
`WELCOME_MAILER` port faked; per-test fixture teardown + virgin-catalog
sweeps so a crashed run cannot wedge the first-run gate. Spec files
run serially (`vitest.config` `fileParallelism: false`) — the
DB-gated files share one physical DB and the gate asserts global
catalog state. Green run (local postgres:18, same shape as CI
`integration`):

```
Test Files  3 passed (3)
     Tests  28 passed (28)   — unit spec 15 + integration 11 + first-run 2
```

Concurrency evidence — `two simultaneous provisions produce exactly
one tenant and both converge honest`: `Promise.all([provision(inp),
provision(inp)])` → both return `outcome: "active"` with the SAME
`tenantId`; the catalog holds exactly one `tenants` row. The loser
serialized on `pg_advisory_xact_lock` (gate recount + INSERT are one
tx), re-read the winner by slug, and converged on its ledger — then
`assertConvergedOnce` walks every step `done`, one invited admin, one
pending invite, one stub, one entitlement, exactly one welcome notice.
(The `23505`-resolve-winner path remains the backstop for writers
outside the lock.)

First-run race — `two concurrent DIFFERENT-slug provisions` via
`Promise.all` in `provisioning.first-run.spec.ts`: exactly one
`outcome: "active"`, the loser gets `PROVISIONING_SETUP_CLOSED` and no
tenant row — verified failing against the pre-lock gate (both
provisions landed) before passing under the advisory lock.

Kill/resume evidence — parametrized over all six step boundaries via
the `killAt` spec seam (throws `ProvisioningKillSignal` post-claim,
the honest `running` row a real kill leaves). Job-state trace of a
resumed run (kill at `registerStub`, captured from the ledger):

```
=== killed at registerStub (tenant 99211fd1-…-74065a44311e) ===
--- after kill — ledger as abandoned (tenant.status=provisioning)
    insertTenant   done     attempts=0
    seed           done     attempts=1
    registerStub   running  attempts=1
    entitlement    pending  attempts=0
    welcome        pending  attempts=0
    activate       pending  attempts=0
=== resumed → outcome=active ===
--- after resume — converged (tenant.status=active)
    insertTenant   done     attempts=0
    seed           done     attempts=1
    registerStub   done     attempts=2   ← reclaimed stale claim
    entitlement    done     attempts=1
    welcome        done     attempts=1
    activate       done     attempts=1
```

Terminal failure — `welcome` throwing lands the step `failed` with the
error text, `activate` stays `pending`, tenant stays `provisioning`
(never half-active); the operator retry re-claims the `failed` row and
converges — `activate`'s in-tx `countUnfinishedProvisioningSteps`
guard is what makes "no tenant reaches `active` with a failed side
effect" structural rather than asserted.

Reclaim rule on record (service header + `claimProvisioningJob` doc):
`pending`/`failed` always claimable (a `failed` row under the cap is
the operator-retry path); `running` claimable only when `updated_at`
is >30 s stale (kill-reclaim); `attempts` counts claims, cap 10 →
`failed` + tenant stays non-`active`.

Structural decisions on record:
- **Home**: `catalog/provisioning/` (ledger + catalog steps on the
  platform executor) + `shared/provisioning/TenantSeedRepository`
  (the `seed` step through `withTenant()` — the only executor
  crossing the AGENTS.md matrix permits); seed *content* in
  `packages/db/business/src/seed.ts` as schema-domain canon —
  `shared/auth`'s `DEFAULT_PASSWORD_POLICY` derives from
  `SEED_PASSWORD_POLICY`.
- **Spec-visible**: `UNIQUE (tenant_id, step)` landed as expand
  migration `0023` (`03` §2 ProvisioningJob block gains the
  constraint note → v0.7; §11's "never CREATE DATABASE" already held).
  `InsertTenantInput` gained optional `id` for `TENANT_FIXED_ID`
  pinning — an API input, no normative text change.
- **Setup guard recorded** (tightened on review): the existence test
  counts non-deleted tenants of ANY status excluding the request's own
  slug — "first-run-only" means the window shuts when the first
  provisioning job is born, not when it activates; a concurrent
  different-slug call inside the window gets `PROVISIONING_SETUP_CLOSED`,
  while same-slug calls converge/resume legally. That recount is the UX
  pre-check — the invariant itself is `pg_advisory_xact_lock` on a fixed
  key wrapping gate decision + tenant INSERT in ONE transaction
  (`acquireProvisioningLock`, runner's `hashtextextended` convention;
  xact-scoped so it can never leak into the pool): a second racer
  blocks, re-counts after the winner commits, sees the `provisioning`
  row as "other", and closes — exactly one tenant is ever born in
  first-run mode. `PROVISIONING_SETUP_TOKEN` unset = first-run-only;
  set = `x-setup-token` required every call (operator N+1 on non-fixed).
  `TENANT_FIXED_ID` deployments pin `tenants.id` AND close to
  non-converging slugs even for valid tokens. Non-`active` tenants were
  already invisible to `TenantResolver` — a `provisioning` row fails
  closed to `TENANT_UNRESOLVED` on real routes; only the
  resolution-exempt `/setup/*` seam can resume it. Recorded in
  `docs/architecture/provisioning.md` §5.
- **D14 (`00` §9 stop-and-raise — made explicit)**: the provisional
  default is a transactional outbox; this card records the **job
  ledger as the side-effect mechanism** instead. `welcome` is a port
  call (`WELCOME_MAILER`, Noop default — delivery never inlined);
  `registerStub`/`entitlement` are tx-internal DB writes with
  idempotent receivers. Claim-scoped at-most-once for `welcome` is the
  honest bound until `outbox_events` migrates or a real mailer brings
  delivery idempotency — the port is the same injection point. Full
  rationale: `docs/architecture/provisioning.md` §6.
- **Headless path**: `pnpm -F @myofficehrm/api provision --slug …`
  (host) / `docker compose exec api node dist/provision.js …`
  (compose) — boots the real module graph, same gate, same ledger.

Unit spec (`provisioning.spec.ts`, 15 tests): `decideSetupAccess`
matrix (forbidden/closed/allow incl. the fixed-tenant close), DTO
validation, step-order + kill seam, `SetupRateLimitService`
window/reset behaviour.

Follow-ups recorded (non-goals kept): reconcile job for the derived
stub index (`00` F7), abandoned-signup cleanup policy (`14` §2 —
lands with the lifecycle card), real mailer or `outbox_events`
migration (P1-T6+ era), admin UI (P1-T9).

**Non-goals:** admin UI for provisioning; SaaS signup endpoint +
wildcard edge (`14` §2 — ops/web work); tenant deletion/suspension
flows (`14` §2 lifecycle — later); real email delivery (welcome = the
notification seam; `14` §7 demo constraint is in-app only anyway).

---

### P1-T6 — Entitlement snapshot → `TenantSetting`

**Objective:** the entitlement service (`02` §6) — resolves the
entitlement source by topology and caches the feature snapshot in
tenant-scoped `TenantSetting`; request-time checks never touch catalog
(`03` §8, `14` §4).

**Context:** D4 decided 2026-11-22 (signed license tokens + offline
signature validation; phone-home optional + disabled by default; 30-day
grace, never hard-fail; SaaS = catalog-managed `Entitlement` records).
`adr/README` 0005 is pending — the ADR records the token schema at
design. `TenantSetting` is not yet migrated — this card adds the expand
migration. Consumers per `02` §6: premium module registration, feature
guards, usage-limit checks, push-relay authorization, mobile license
(D5).

**Requirements:**

- `tenant_settings` business migration (expand-contract) + Drizzle set
  — tenant-scoped, RLS+FORCE, enumerated in `policy-coverage.json`.
- Resolver: SaaS → catalog `Entitlement` read via the platform executor;
  self-hosted → signed license token upload + offline signature verify;
  30-day grace path; phone-home absent/disabled (D4).
- Snapshot written into `TenantSetting` + invalidation on entitlement
  change; request-time feature checks read `TenantSetting` only.
- **ADR 0005 written at design time** — token schema; `adr/README`
  pending slot consumed; `00` §6 consistent.
- Feature-guard primitive consuming the snapshot — the check path is
  proven here; enforcement consumers land later.

**Acceptance:** request-time entitlement checks hit `TenantSetting`
only (zero catalog reads on the hot path); self-hosted token upload
verifies offline; snapshot refresh on entitlement change proven; ADR
0005 accepted + indexed.

**Evidence (2026-11-24 — awaiting review on `feature/p1-entitlement`;
commit pointer + CI run link land at merge):**

ADR link: `docs/adr/0005-entitlement-mechanism.md` (accepted — token
format/claims/key management/grace/invalidation/upload gate);
`adr/README` slot consumed, `00` §6 D4 indexed. Explainer:
`docs/architecture/entitlement.md`.

Snapshot-path test names —
`apps/api/src/catalog/entitlement/entitlement.integration.spec.ts`
(SaaS topology, DB-gated): `refreshSnapshot writes the snapshot the
check path answers`; `a catalog Entitlement change propagates through
updateCatalogEntitlement — mutation + refresh are one wired call`;
`a raw catalog change followed by refreshSnapshot propagates — the
explicit seam works below the wired surface`; `a tenant with no
Entitlement row resolves the free baseline`;
`EntitlementCheckService answers from a module graph with NO platform
executor at all` (the zero-catalog-read proof — `spec 14 §4`).
`apps/api/src/catalog/entitlement/entitlement.self-hosted.spec.ts`
(fixed topology — own file: `TENANT_FIXED_ID` must precede the frozen
`SharedModule` env, the first-run.spec pattern; spec-minted Ed25519
pair via `LICENSE_VERIFICATION_KEY` override): `refresh with no stored
token writes the community baseline`; `a correctly-signed license
stores + snapshots + turns features on`; `a license bound to another
tenant is refused — nothing is written`; `a forged token is rejected —
signature gate, nothing written`; `a refresh re-verifies the stored
token offline and renews the snapshot`. Provision-side assertion lives
in `provisioning.integration.spec.ts` — `assertConvergedOnce` now
verifies the `entitlement` step's first snapshot write.

Unit suites — `shared/entitlement/snapshot.spec.ts` (17 tests: catalog/
license mappings, missing-row baseline, grace-window status, the
never-hard-fail check table, stored-jsonb round-trip) +
`shared/entitlement/license-token.spec.ts` (11 tests: offline verify —
correct sig + expired-but-verifiable + perpetual pass; different key,
tampered payload, wrong issuer, tenant-mismatch, malformed, non-boolean
features, not-yet-valid rejected). Green run:

```
Test Files  14 passed | 8 skipped (22)
     Tests  125 passed | 63 skipped (188)   — skips are DB-gated specs w/o env
```

Structural decisions on record (adr/0005):
- **Home**: `catalog/entitlement/` (resolver + SaaS source + admin
  routes) + `shared/entitlement/` (`TenantSetting` seam through
  `withTenant()`, `EntitlementCheckService`, the verifier) — the T5
  executor-split precedent.
- **`tenant_settings` shape**: PK `(tenant_id, key)` — per-key rows
  match `03` §8 key/value semantics (→ v0.8); RLS+FORCE + SARGABLE
  predicate + `app_runtime` grants per the `0021` canon.
- **Upload gate**: `settings:write` (new seeded permission) — the
  vendor signature is the authenticity barrier;
  `PROVISIONING_SETUP_TOKEN` scopes provisioning's birth gate, not
  admin ops. Scriptable path: `pnpm api entitlement upload --file …`.
- **Invalidation**: explicit refresh (provision step, upload,
  `POST /entitlement/refresh`, CLI) — no event bus, no lazy TTL on the
  check path.
- **Grace**: `graceDeadline = validUntil + 30d` stamped at resolve;
  features on through it, soft-deny after, checks always boolean.
- **Phone-home absent, not stubbed** — no client code exists.
- **`features` vocabulary**: `module:<name>` / `cap:<name>`, resolved
  upstream — plan→feature derivation is ops data resolved before the
  token is minted; the app consumes resolved flags and has no plan
  catalog (an in-app catalog would couple license semantics to release
  lines and smuggle commercial data into the AGPL codebase).
- **Seam list is the contract**: provision step, upload,
  `POST /entitlement/refresh` + CLI, `updateCatalogEntitlement`
  (mutation + refresh in one call — the SaaS surface future ops/
  billing paths must use). At merge the only mutation call sites are
  the provisioner's `entitlement` step and `uploadLicense` — both
  refresh in the same call path; the raw `updateEntitlement`/
  `insertEntitlement` queries are the service's tx-joining path,
  specs, and tooling only (a direct product caller = review blocker).
  A caller holding a `platform.transaction` that owns the change
  (billing) MUST pass it — never wrap the call in a second tx
  (rollback after the snapshot write is the irreducible cross-DB
  straddle). Any new entitlement-mutating path must land on a wired
  seam; "no lazy TTL" is a decision — determinism over staleness
  latency (adr/0005).

**Follow-ups recorded (tracked, with triggers):**

- **Rotate the embedded vendor public key** —
  `VENDOR_LICENSE_PUBLIC_KEY` in `shared/entitlement/license-token.ts`
  is a P1-T6 placeholder (private half discarded). **Trigger: before
  the first production license-token issuance / first paid customer** —
  mint the real vendor keypair (vendor-side ops), rotate the constant
  to its public half, and drop the placeholder from the distribution.
  Until then the placeholder verifies only spec/vendor-test tokens by
  construction.
- **Plan bill-of-material** — the ops-side data that resolves
  plan→features for both sources. Trigger: first plan needing
  non-trivial feature differentiation (post-V1.5 boundary, `00` D2b).
- **Batch check / snapshot memo** — `EntitlementCheckService.hasFeature`
  pays one `withTenant` transaction per call; a consumer checking N
  features pays N. Trigger: first real enforcement consumer — add
  `hasFeatures(keys)` or a per-request snapshot memo then (the snapshot
  read is the unit of work, not the key lookup).
- **Seed-canon re-apply** — `pnpm api seed refresh --tenant <id>`
  (`src/seed.ts`, compose `node dist/seed.js`) re-runs the idempotent
  `ensure*` seed pass on an existing tenant — the upgrade path when a
  later card adds `SEED_PERMISSIONS`/`SEED_ROLES`/policy rows (landed
  here for `settings:write` on pre-T6 tenants: without it their
  tenant-admin has no grant and the `/entitlement/*` surface is dead).
  Re-run on an `active` admin is a no-op — no invite re-issues; pass
  `--email`/`--display-name` only when the tenant has no seeded admin.
  Reuse for every future seed-canon addition (the missing snapshot on
  the same tenants converges via `pnpm api entitlement refresh`).
- Enforcement consumers per `02` §6 (module registration, guards,
  usage ceilings, push relay, mobile license) — land against
  `EntitlementCheckService` as their cards arrive.

**Non-goals:** metering/`UsageRecord` aggregation + billing (`14` §4 —
Phase 7); premium package loading mechanics (D3/D17 — Phase 7); the
license-issuance service (vendor-side ops).

---

### P1-T7 — Hash-chained audit service

**Objective:** the audit writer — org-domain `AuditLog` (tenant-scoped,
hash-chained) + the `PlatformAuditLog` writer — per `03` §8 + `07` §7.

**Context:** T1 shipped `catalog.platform_audit_logs` with `prev_hash`/
`hash` chain columns — the schema shape only. **Verify first what the
shipped column design supports** (text hashes, `timestamp` default, no
per-tenant sequence column) — amend via an expand-contract migration if
the writer needs ordering support. Business `audit_logs` needs its own
migration (not in `0001`–`0021`). `07` §4 — encrypted/sensitive values
redacted in payloads, never logged; `02` §3 — the audit-interceptor
seam; `14` §6 — no silent operator access.

**Requirements:**

- `audit_logs` business migration (tenant-scoped PK `(tenant_id, id)`,
  RLS+FORCE, `policy-coverage.json` enumeration) + Drizzle set.
- Hash-chain writer: canonical-content hashing; `prev_hash` linkage per
  chain scope (per-tenant for the business log, global for platform);
  append serialization so concurrent writers cannot fork the chain
  (advisory lock / sequence — decide and record).
- Chain verification path — recomputation detects tamper (the tamper-
  evidence `07` §7 requires).
- Redaction: encrypted/sensitive field values never in
  `previous_values`/`new_values`; `actor_id` nullable for system events.
- Writer integration: the audit interceptor/decorator emits rows for
  business writes (action/entity/changed_fields/request_id); the
  `PlatformAuditLog` writer reuses the same mechanics for operator
  actions — provisioning, entitlement changes, suspensions, support/
  break-glass access (`14` §6).
- Retention/export/legal-hold seams noted as premium (`12`) — the log
  itself is always-on and free.

**Acceptance:** audit rows chain correctly under concurrent writes (no
forks); a tampered row is detected by chain verification; encrypted
fields provably absent from payloads; a platform action lands in
`platform_audit_logs`.

**Evidence (2026-11-24 — awaiting review on `feature/p1-audit`;
commit pointer + CI run link land at merge):**

Decisions on record (`03` §8 → v0.9, `docs/architecture/audit.md`):
- **Ordering**: `seq bigint` on both tables — `UNIQUE (tenant_id, seq)`
  business / `UNIQUE (seq)` platform; `0026` backfills the T1-era
  platform table. Appends serialize on
  `pg_advisory_xact_lock(hashtextextended(…, scope))` — xact-scoped
  (T5 pool-leak precedent); the unique index is the fork backstop.
- **Grant posture**: `app_runtime` = `SELECT, INSERT` only on both
  tables — UPDATE/DELETE is the tamper vector. The T3-foreseen
  per-table exception landed as `grantExceptions` in
  `policy-coverage.json` (coverage loads, drift asserts; verified in
  psql: only `SELECT, INSERT` held).
- **Chain scope**: per-tenant `business.audit_logs`; global
  `catalog.platform_audit_logs`. Same-tx append always — audited units
  live in repositories, never post-commit emitters.
- **Canonical contract** (`canonical.ts`, reproduced by independent
  verifiers): SHA-256 hex of sorted-key `canonicalJson(envelope)` —
  `v:1` + `chain` discriminator, lowercase uuids, ms ISO-8601,
  `host(ip::inet)`, sorted `changedFields`, redacted payloads.
- **Verification**: `pnpm -F @myofficehrm/api run audit verify
  [--tenant <id>|--platform]` → JSON `ChainVerifyResult`, exit 1 on
  first divergence (`run` required — `audit` is a pnpm builtin).
  Tamper-EVIDENCE bound recorded in `docs/architecture/audit.md`.

Concurrency run (the serialization proof — `vitest -t concurrent`
across both chain suites):

```
✓ src/shared/audit/audit.integration.spec.ts — concurrent same-tenant
  appends serialize into one contiguous per-tenant chain (8 rows)
✓ src/catalog/audit/platform-audit.integration.spec.ts — concurrent
  appends serialize into one contiguous global chain (6 rows)
Test Files  2 passed (2)   Tests  2 passed | 11 skipped (13)
```

Chain verification — `pnpm -F @myofficehrm/api run audit verify`
against the migrated schema (real CLI output, exit 0):

```
{"chain":"catalog.platform_audit_logs","ok":true,"rows":6,"head":"35820d69b63b0fb292cee3bc70f9b990fe3d4796b2a55d561530230940357f41"}
{"chain":"business.audit_logs","ok":true,"rows":8,"head":"6e641fb1647b0ef42f442a94f173234228acf7af9596213f624107c2e1d7b2b0"}   -- --tenant <id>
```

Tamper detection — a forged seq-7 row (`hash = 'f'×64`) inserted
out-of-band; `audit verify --platform` exits 1 at exactly that row:

```
{"chain":"catalog.platform_audit_logs","ok":false,"rows":6,
 "divergence":{"seq":7,"id":"23030707-40ae-48d8-bccf-b5945827c333",
 "reason":"hash — stored hash ≠ recomputed canonical hash (edited row)"}}
```

A sample verified chain (`business.audit_logs`, psql — prev = prior
row's hash, contiguous seq):

```
 tenant_id | seq | action | hash | prev
 1956a776… |  1  | spec.concurrent | be37a6fa… | —
 1956a776… |  2  | spec.concurrent | df0d6d96… | be37a6fa…
   …       | …   |       …         |     …     |    …
 1956a776… |  8  | spec.concurrent | 6e641fb1… | 77c1c3ab…
```

Suite totals (DB-gated run, `BUSINESS_`/`CATALOG_DATABASE_URL` set):
`Test Files 23 passed | 2 skipped (25) — Tests 201 passed | 19 skipped`
— the audit specs contribute 32: `canonical.spec.ts` 19 unit tests
(envelope contract: sorted keys, chain binding, uuid/inet/ISO
normalization, hash determinism, redaction incl. the unknown-
`fooSecret` suffix proof); `audit.integration.spec.ts` 9
(concurrency, rollback atomicity, grant-posture 42501 ×2, fork
backstop 23505, tamper flagged at position ×3 divergence classes,
tenant scoping, request-meta normalization, a real wired write —
`changePassword` chains a redacted row); `platform-audit.integration.
spec.ts` 4 (global concurrency, `updateCatalogEntitlement` lands a
chained row, grant posture, forged row flagged at position). Full
gate: `turbo build typecheck lint` 42/42, `format:check` clean,
`migrate status|coverage|isolation|compat|drift` PASS on `0025`+`0026`.

One latent fix the card surfaced, recorded here: `AuthGuard`'s
`reflector` param gained explicit `@Inject(Reflector)` — design-
metadata params resolve to `undefined` under esbuild-driven
entrypoints (tsx CLIs), and `audit verify` is the first such
entrypoint to boot `AppModule`. Every other provider was already
explicit-`@Inject` — the comment on the param records why.

**Non-goals:** retention tiers/export/legal hold (premium, `12`);
`AuthenticationEvent` consumers (login telemetry — P1-T4; deliberately
separate per `03` §3); audit query UI.

---

### P1-T8 — `Money` wire/DB serialization (decided once)

**Objective:** the `Money` representation decided ONCE — the wire shape
+ the `03` §10 column convention — recorded in canon and enforced by
`packages/contracts` shapes; never improvised per surface.

**Context:** `packages/types` `Money` = `bigint` minor units + branded
`CurrencyCode` (P0-T10) — `bigint` does not `JSON.stringify`, so the
wire shape is a real decision (the lookahead + review rec 3 both flag
it). `13` is the contract canon; `02` §10 owns API conventions; `15` §1
owns domain rounding/conversion (out of scope here);
`packages/contracts` is a skeleton — this card is its first real
content.

**Requirements:**

- Decide + record: the `Money` JSON wire shape (minor-unit string +
  `currencyCode` vs major decimal — pick once, in `13`/canon), and the
  DB column convention (`numeric` precision/scale vs `bigint` minor
  units) reconciled with `03` §10's `amount` + `currencyCode` pair
  rule.
- `packages/contracts` ships the canonical `Money` shape + the
  (de)serialization helpers — `JSON.stringify`-safe,
  precision-preserving; helper home (`contracts` vs `types`) decided +
  recorded.
- Spec amendments: `13` conventions (or a new section) + `02` §10 +
  `03` §10 version bumps; a `00` §6 decision-log entry (next ID — D18)
  records the once-decided shape — exactly the class of choice the log
  exists for; changelog rows in both changelog files.
- The `test:contract` seam noted — `contracts` is where `08` §3/`13` §6
  contract tests will live; the CI `contract` job self-activates on the
  script.

**Acceptance:** one canonical `Money` JSON shape documented in canon +
enforced by the contracts types; round-trip through JSON preserves
minor units exactly; spec bumps + the `00` §6 entry + changelog rows
recorded; no divergent shape exists elsewhere.

**Evidence (2026-11-24 — awaiting review on `feature/p1-money-wire`;
commit pointer lands at merge):** **D18 recorded** (`00` §6 → v0.5.3):
wire `{ "amountMinor": "<int-string>", "currencyCode": "<ISO-4217>" }`
in `13` §5 (→ v0.3 — the single canon home, incl. the rejection rules);
DB `amountMinor bigint` + `currencyCode char(3)` in `03` §10 (→ v1.0 —
`amount (numeric)` reconciled to the integer-minor-unit model,
CompensationRecord field renamed); `02` §8/§10 pointer (→ v0.5).
Contracts export: `MoneyDto` + `serializeMoney`/`parseMoney`/
`isMoneyDto` + `MoneyParseError` (`src/money.ts`, re-exported from
index). Helper home recorded in the file docstring + AGENTS.md —
`contracts` imports the domain `Money` from `@myofficehrm/types`;
`types` never imports `contracts`, lint-enforced (new `pkg-types`
policy + fixture pair; boundary self-test 40 → 42). Round-trip +
reject suite green — `Tests 55 passed (55)`: >2^53 exact, negatives,
zero, every minor-unit class (0/2/3/4 + MGA/MRU), the full
malformed-input reject set; real `test` + `test:contract` scripts satisfy the CI
`contract` job's grep-the-key self-activation. Sweep: the only
`amount`/`currencyCode` serialization in the tree is this path (grep
clean — no divergent shape).

**Non-goals:** payroll money rules (`15` §1 — domain, not wire);
currency conversion; per-endpoint retrofit (nothing consumes yet);
OpenAPI codegen pipeline (lands when endpoints do).

---

### P1-T9 — Web auth surface + `VITE_API_URL` consumer

**Objective:** `apps/web` gains login + the authenticated shell — the
first real surface — and `VITE_API_URL` gets its consumer with the
runtime-config decision recorded.

**Context:** P0-T5 shipped the skeleton; the Phase-0 review (S7)
recorded `VITE_API_URL` has no consumer — an accepted carry into Phase
1; the compose `ARG` bakes it at image build (`docker-compose.yml`,
`apps/web/Dockerfile`). `13` §4 / D7 — web auth = httpOnly cookie +
CSRF. `02` §11 folder conventions; `17` §6 pre-paint theme already
landed; nginx SPA fallback shipped at P0-T13. Depends on P1-T4 (auth
endpoints) + P1-T2 (tenant context).

**Requirements:**

- Login screen + session-aware routing (unauthenticated → login;
  authenticated → shell) on `packages/ui` primitives.
- API client service: reads `VITE_API_URL`; canon envelope +
  `X-Request-Id` + error-envelope handling (`02` §10); CSRF flow per
  D7.
- Authenticated shell: layout + an identity read (`/bff/v1/me`-shaped
  or the platform equivalent) proving the cookie-session path
  end-to-end — the ESS shell skeleton, not ESS features.
- `VITE_API_URL` decision recorded: build-time bake vs runtime
  injection (injected config / a `/config` endpoint) — pick and
  document; compose + Dockerfile reconciled to the decision.
- Loading/error states + accessibility per `08` §7 DoD.

**Acceptance:** `docker compose up` → web login against a seeded
tenant user → authenticated shell; `VITE_API_URL` honored by the API
client; direct client-route navigation works; the runtime-config
decision is recorded; the gate stays green.

**Evidence (2026-11-24 — awaiting review on `feature/p1-web-auth`;
commit pointer lands at merge):** **D19 recorded** (`00` §6 → v0.5.4):
same-origin `/api/` reverse proxy at every web serving tier — vite
`server.proxy` in dev, the image's nginx in compose — so the bundle
carries no api URL and no CORS surface exists; `VITE_API_URL` remains
the honored build-time override (absolute browser-facing base — needs
CORS + cross-site cookies, absent today); `API_UPSTREAM` introduced as
the per-tier upstream knob (`14` §1 →, `02` §11 →, `13` §4 → bumps).
Cookie re-scoping is load-bearing + implemented at both tiers
(`proxy_cookie_path / /api/` + the vite `proxyRes` equivalent):
`mohr_refresh` `/auth` → `/api/auth`, `mohr_csrf` `/` → `/api/`.
Client (`apps/web/src/services/api.ts`): envelope unwrap, `ApiError`
with `CLIENT_ERROR_CODES`, `credentials:"include"`, `X-CSRF-Token` on
mutations, memory-only access token, single-flight refresh (shared
in-flight promise + one retry), boot-time `/auth/refresh` hydrate.
Surface: login + MFA-step page, `AuthProvider`/`RequireAuth` guards
(deep-link `location.state.from` preserved), boot screen (no
unauthenticated shell flash), `AppShell` identity via `GET /auth/me`
+ logout. **Manual run
(2026-11-24, compose v5.8.0):** `docker compose up --build` →
`provision` (tenant `acme` → `active`, id pinned to `TENANT_FIXED_ID`)
→ `POST /api/auth/invite/accept` (201) → `login` (201, `mfaRequired:false`,
both cookies correctly re-scoped) → `refresh` (403 `CSRF_FAILED` sans
token; 201 + rotated cookie/csrf/access with `X-CSRF-Token`) →
`GET /api/auth/me` Bearer (user + session + permissions) → `logout`
(201); wrong-password and nonexistent-user both answer the identical
generic `INVALID_CREDENTIALS` 401; `/employees` deep link serves
`index.html`. Exercised path: nginx `/api/` proxy, `VITE_API_URL`
unset. **Run caveat found + worked around (pre-existing, not this
card's diff):** compose `${VAR:-}` injects empty strings — `""` counts
as *set* for `PROVISIONING_SETUP_TOKEN` (first-run provisioning closed
without a token), `TENANT_FIXED_ID` (invalid-uuid query crash), and
`ENTITLEMENT_LICENSE_PUBLIC_KEY` (malformed-key boot error → community
degradation); run used explicit values; an empty→unset normalization
fix belongs to a follow-up. Gate: `turbo build typecheck lint` 42/42,
`pnpm test` 29/29 (new web vitest suite 15/15 — envelope, error map,
CSRF, refresh dedup/rotation), `format:check` clean. Shipped
limitation (review nit, accepted): `state.from` carries
pathname+search only — `location.hash` drops (`/employees#top` lands
on `/employees`).

**Non-goals:** the full `13` ESS surface (Phase 7/mobile); admin/config
surfaces; the e2e harness itself (P1-T10 lands it once this surface
exists); signup/registration (provisioning-side — P1-T5/later).

---

### P1-T10 — Web e2e harness

**Objective:** the e2e harness per `08` §6 — runner decision + CI
wiring + compose bring-up — landing once P1-T9's surface exists.

**Context:** `08` §6's scenario list is the backlog (login · employee
CRUD + CSV import · custom field/form config · dashboard/theme preset ·
leave submit → approve → balance · permission restrictions ·
entitlement gating on premium routes); P0-T12 added it to the
lookahead; Playwright is the working assumption — decide at
implementation. The `08` §8 DAG decides where the lane hangs.

**Requirements:**

- Runner decision recorded (Playwright working assumption); harness
  home decided (own package vs app-colocation).
- CI wiring: compose bring-up (postgres + migrate + api + web) → run →
  teardown — inside `integration` or as its own lane per the `08` §8
  DAG; artifacts on failure (traces/screenshots).
- Fixture seeding: `08` §2 ≥2 tenants; fictional data only (`00` §3,
  `08` §9).
- Phase-1 scenario scope: login + a permission-restriction/deny case
  runnable now; the remaining `08` §6 scenarios annotated to their
  feature phases (employee CRUD/CSV → Phase 2; custom field/form →
  Phase 4; leave flow → Phase 3; entitlement gating → P1-T6/later).
- Flake hygiene: deterministic seeds, explicit retry policy.
- Carried from P1-T9 review: an expired/stale MFA challenge answers
  `UNAUTHENTICATED`, and `verifyMfa` correctly opts out of refresh —
  but the login page then maps it to the generic "something went
  wrong" while the user sits on the MFA step. Map `UNAUTHENTICATED`
  on the verify step to "session expired — sign in again" (reset
  `challenge` to null); the `mfaRequired:true` branch itself was
  code-verified but never exercised end-to-end (the seed user has
  MFA off + `AUTH_TOTP_ENCRYPTION_KEY` unset on the dev install).

**Acceptance:** the lane runs green against compose in CI; login + the
deny scenario pass; a failure produces debuggable artifacts; the runner
decision is recorded; `08` §6's backlog is annotated per-phase.

**Evidence (2026-11-24 — awaiting review on `feature/p1-e2e`; commit
pointer + CI run link land at merge):** **Decisions recorded** — runner
= Playwright (`@playwright/test` 1.65.x exact pin ≥7 days per dep
policy; the D7 session model needs real browser contexts — httpOnly
refresh cookie + memory-only access token cannot be simulated below
the browser, multi-context covers cross-tab, trace/screenshot/video
make a red run debuggable); home = `tooling/e2e` (the `tooling/*`
workspace glob; scenarios span api+web+seed orchestration, not a
web-app unit concern; deliberately NO playwright `test` script —
turbo's `test` lane must never pick it up without services). **Lane**
= its own DAG lane off `gate` (`08` §8 → v0.5 names six lanes): the
canonical compose install IS the fixture — `-p e2e` project, isolated
`POSTGRES_DB=e2e` + volume, non-default host ports (`POSTGRES_PORT`
added to the compose file — the lane's postgres never contends for
5432), `compose.env` real env values + `compose.override.yml`
null-unsets for `TENANT_FIXED_ID`/`TENANT_BASE_DOMAIN`/
`AUTH_COOKIE_DOMAIN`/`ENTITLEMENT_LICENSE_PUBLIC_KEY`. **Empty-string
trap hit + sidestepped** (the P1-T11 carry stays separate):
`TENANT_FIXED_ID=""` reproduced exactly as the P1-T9 run described —
`selectTenantForProvisioning(tx, "")` → invalid-uuid query crash; the
override is the lane's workaround, the api-side fix stays deferred.
**Two tenants per `08` §2**: `TENANT_HOST_MAP` —
`127.0.0.1`→`e2e-alpha`, `e2e-beta.test`→`e2e-beta` through the nginx
`proxy_set_header Host $host` pass-through; a second loopback IP is
Linux-only under Docker Desktop's Windows forwarder so beta rides an
explicit `Host` header on request contexts (uniform across CI +
Windows local). **Seed**: `globalSetup` provisions both tenants via
`dist/provision.js` in-container + accepts invites through the real
endpoint; role-less member/MFA fixture users land via a `user_tokens`
row + the same invite-accept (canon seeds only `tenant-admin` — all
seeded permissions — so a role-less user is the only non-admin shape
today; the Noop mailer makes a real `POST /auth/invite` token
unrecoverable — the fixture only fakes ISSUANCE, not consumption).
**Specs (6, chromium, serial)**: UI login → shell + `GET /auth/me`
identity + sign-out → `/login`; wrong-password AND unknown-user render
the byte-identical generic `INVALID_CREDENTIALS` message
(no-enumeration); role-less member → `POST /auth/invite` → 403
`PERMISSION_DENIED` (`details.required` = `user:invite`) + admin 201
contrast + alpha Bearer under beta Host → 401 + beta credential under
alpha → `INVALID_CREDENTIALS`; MFA enroll/confirm via api → expired
validly-signed challenge (`exp` past, lane-pinned `AUTH_TOKEN_SECRET`)
→ "Session expired — sign in again." + password-step reset (the
P1-T9-carry `UNAUTHENTICATED` `applyError` branch in `login-page.tsx`)
→ live TOTP verify lands the shell; cross-tab CSRF heal asserted on
the wire — second tab's boot mint rotates the pair, first tab's logout
reads `[403 CSRF_FAILED, 201]` + the revoked refresh credential lands
the other tab on `/login`. **Scenario→phase mapping** (recorded in the
harness README + here): employee CRUD/CSV → Phase 2; custom
field/form → Phase 4; leave flow → Phase 3; entitlement gating →
P1-T6+ / later (check primitive shipped, no entitled surface yet);
rate-limit 429 UX → P1 follow-up (needs a low-limit second lane);
password-reset/invite UX → P1 follow-up (api routes exist, UI
surfaces don't). **Flake hygiene**: deterministic pinned fictional
credentials + slugs; no `waitForTimeout` anywhere; programmatic
`storageState` bootstrap (exactly one UI-login spec); `CI ? 1 : 0`
retries; trace on first retry + screenshot/video on failure →
`upload-artifact` `if: failure()`; `down -v` under `if: always()`.
**Local run (2026-11-24, Docker 29.10.0 / Compose v5.8.0):**
`docker compose -p e2e -f docker-compose.yml -f
tooling/e2e/compose.override.yml --env-file tooling/e2e/compose.env
up --build -d` → `pnpm exec playwright test` → **6/6 green** (17.9s).
Gate: `turbo build typecheck lint` green, `pnpm test` green,
`format:check` clean.

**Non-goals:** full `08` §6 coverage (lands per-phase with the
features); mobile e2e; visual-regression tooling; load testing.

---

### P1-T11 — Ops hardening (pins, drift-audit ops, deferred-condition owners)

**Objective:** land the owner-deferred Phase-0 review carries — the
pin-to-SHA/digest policy, `adr/0007` cond-5 drift audit made
operational, and named owners + acceptance phases for the deferred
`adr/0007` conditions.

**Context:** the review's S8 deferred GitHub-Actions SHA pinning + base-
image digest pinning to Phase-1 ops governance (advisory triage already
landed via `pnpm-workspace.yaml` overrides); recommendation 2 requires
the nightly drift audit, DEK/key isolation, tenant-scoped jobs and
scoped erasure get an owner and an acceptance phase (`adr/0007` conds
5, 10, 11, 12). P1-T3 ships the drift-audit mechanism; this card makes
it operational. The inherited merge-gating verification lands here.

**Requirements:**

- Pin policy (`10` §9): GitHub Actions pinned to reviewed commit SHAs +
  base images pinned to manifest digests — implemented, or a recorded
  + dated owner deferral (never silent).
- Drift audit operationalized (`14` §6): schedule, surfaced report/
  alert path, and a runbook entry for the P1-T3 skeleton.
- DEK/key isolation (cond 10): named owner + acceptance phase — the
  `KMSProvider` per-tenant envelope-encryption layer (`03` §9, `07` §4)
  must land before its first sensitive-field consumer (Phase-2
  employee-core at latest).
- Scoped erasure (cond 12): named owner + acceptance phase — scoped row
  export/delete + crypto-shred before first real tenant data / first
  DSR.
- Tenant-scoped jobs (cond 11): the background-jobs `tenant_id`
  contract named + owned — jobs re-establish context via `withTenant()`
  (the P1-T2 executor contract).
- Merge gating: owner verifies `development` branch protection requires
  all `08` §8 lanes green (the review's 403) — recorded verified, or
  the exception noted.
- orm-spike pipeline race (carried from P1-T8 review — pre-existing,
  unrelated to the card): `build`/`typecheck` each embed
  `prisma generate` into the shared `src/generated/` output with no
  turbo ordering edge (`typecheck`'s `^build` dependsOn is a no-op —
  the spike has no workspace deps), so a concurrent generate wipes the
  tree mid-`tsc` read (ENOENT on `prismaNamespace.ts`, observed once).
  Serialize via a shared `"@myofficehrm/orm-spike#spike:generate"` turbo
  task (`outputs: ["src/generated/**"]`) that both task overrides
  `dependsOn` — generate runs once, cached; caveat: `pnpm -F` outside
  turbo then skips codegen (`spike:generate` is already the documented
  explicit step, `src/generated` persists). Prove the race first:
  repeated `--force` runs at default concurrency vs `--concurrency=1` —
  if the flake survives serialization it is a different root cause
  (cache, lock file), recorded instead. Runner is turbo everywhere —
  no `ci.yml` change.
- Carried from P1-T9's manual run (pre-existing, install foot-gun):
  compose `${VAR:-}` injects empty strings — `""` reads as *set* for
  `PROVISIONING_SETUP_TOKEN` (first-run provisioning closed without a
  token), `TENANT_FIXED_ID` (`selectTenantForProvisioning(tx, "")` →
  invalid-uuid query crash), `ENTITLEMENT_LICENSE_PUBLIC_KEY`
  (malformed-key boot error → community degradation), and
  `AUTH_COOKIE_DOMAIN` (`cookies.ts` treats any non-undefined value as
  set → `Domain=` empty attribute emitted on every auth `Set-Cookie`;
  browser handling of an empty Domain is undefined — impact unverified,
  P1-T10's e2e lane null-unsets it defensively). The canonical
  `cp .env.example .env → compose up → provision` path hits all four.
  Normalize empty→unset in the api env schema, or switch compose env
  entries to list-form (`- VAR`) so unset stays unset — decide and
  record; the compose quickstart must provision with a virgin `.env`.
  Before this item closes: verify `Domain=` (empty) on `Set-Cookie` in
  the supported browsers (set the header, observe devtools — rejected
  vs scoped to request host) and document benign-or-bug — benign →
  normalize for consistency only; bug → a real auth defect that earns
  its own test. "Impact unverified" must not survive the card.
- Carried from P1-T9 review: the web nginx serves no security headers
  (`X-Frame-Options`/frame-ancestors, `X-Content-Type-Options`, a
  starter CSP) — add them to `default.conf.template` once the e2e
  lane (P1-T10) can verify no regression on the real surface.

**Acceptance:** pins implemented or the deferral recorded + dated; the
drift audit runs on schedule with a surfaced report; each deferred
`adr/0007` condition has an owner + acceptance phase on record; branch
protection verified (or the gap documented); the orm-spike generate
race serialized under the shared turbo task (or a different root cause
recorded).

**Evidence (2026-11-24 — awaiting review on `feature/p1-ops-hardening`;
commit pointer + CI run links land at merge):** **Pins (`10` §9 →
v0.5)** — all 29 `uses:` in `ci.yml` pinned to the resolved commit SHA
of their referenced tag (`# vX` comment kept so diffs stay readable);
every base/service image pinned to its manifest digest —
`node:22-alpine` ×5 (`apps/api` ×2, `apps/web`, `db/business` ×2),
`nginx:alpine`, `postgres:18` in `docker-compose.yml` + the
`integration`/`drift-audit` CI services + both spike fixtures.
Watchers: dependabot gains `docker` (per-Dockerfile-dir) +
`docker-compose` ecosystems — pin bumps ride the existing weekly
cadence, never manual tag edits. **Recorded findings:**
`actions/dependency-review-action`'s `@v4` is a moving *branch*, not a
tag — pinned to its head (`2031cfc`, = v4.9.0) so the latent 404 can
never fire (the job is also public-repo-gated — it never runs while
private; both facts recorded). **Compose postgres decision:** pinned
like the built images — the service IS a shipped install fixture
(community installs pull it), the dev-fixture exemption rejected.
**Drift audit (`14` §6 → v0.4, adr/0007 cond 5 operationalized)** —
`.github/workflows/drift-audit.yml`: nightly cron `37 2 * * *` +
`workflow_dispatch`, per-ref concurrency, `postgres:18` digest-pinned
service, `migrate bootstrap → apply → drift` mirroring the
`integration` lane's fixture posture, `timeout-minutes: 10`. The red
scheduled run IS the alert — the step log's `[kind] schema.object:
detail` lines name the drifted object without opening artifacts.
Runbook: `docs/architecture/drift-audit.md` (what a red run means,
who fixes, local reproduction); `architecture/README` indexed.
**Empty-string env trap — root cause refined + fixed** — the card's
assumed mechanism is NOT the leak: `ConfigService.get` resolves
`internalConfig` → `validatedEnv` → `process.env`, but the raw env
merge passed to `validate` is discarded — `internalConfig` only ever
holds `_PROCESS_ENV_VALIDATED` (verified against @nestjs/config 4.0.4
dist). The real leak is the `process.env` hop: `process.env.KEY=""`
survives `assignVariablesToProcess` (writes absent keys only), so an
injected `""` wins `config.get` AND direct `process.env` reads while
the `z.preprocess` healed only the validated view. **Two-layer fix:**
(1) `validateEnv` deletes `""` values for all schema keys from the
merged config object AND `process.env` before parse — every injector
(`docker run -e`, k8s) and every consumer is covered;
`seed.ts`'s `process.env.TENANT_FIXED_ID` read moved post-context-boot
so normalization has run. (2) `docker-compose.yml` api `environment:`
→ list form (`- VAR` pass-through-or-omit) — the canonical injector
now omits unset keys entirely; `tooling/e2e/compose.override.yml`
keeps its null-unsets as defense over the new base. (`skipProcessEnv`
rejected — it narrows only `config.get` reads to the validated view;
direct `process.env` readers — `seed.ts`, the pg driver's own env
surface — still see the injected `""`, and it rewrites every `get`
consumer's semantics module-wide.) Spec: `env.schema.spec.ts` (7
tests) proves `config.get("TENANT_FIXED_ID")` → `undefined` with `""`
injected. `AUTH_COOKIE_DOMAIN` schema gained a cookie-domain regex
(malformed non-empty domains previously threw at request time → 500).
**`Domain=` verdict: BENIGN** — `cookie@0.7.2`
(Express 5.2.1's serializer) skips falsy `opt.domain`: no `Domain=`
attribute is ever emitted — nothing reaches the wire to reject or
scope (browser-observation moot); normalization + schema-gating still
landed for consistency. Wire-verified: `Set-Cookie: mohr_csrf=…;
HttpOnly; SameSite=Lax` on the live stack — no Domain attribute.
**Virgin-install acceptance:** virgin `.env.example`-equivalent env
file (all optionals commented — port/db-name overrides only for local
collisions) → `docker compose -p p1t11v up --build` → postgres healthy
→ migrate converged (26 migrations) → api healthy → `node
dist/provision.js --slug acme …` → tenant `active`; `printenv` shows
every trap key ABSENT (not `""`); boot WARNs confirm genuine unset
("AUTH_TOKEN_SECRET unset — ephemeral"); second provision correctly
refused (`Tenant provisioning is closed`, rc=1 — first-run gate
intact). **nginx security headers** — `default.conf.template`
rewritten: `X-Frame-Options DENY` + `frame-ancestors 'none'`,
`X-Content-Type-Options nosniff`, `Referrer-Policy
strict-origin-when-cross-origin`, `Permissions-Policy` (camera/mic/
geo/payment/usb `()`), starter CSP `default-src 'self'` +
`script-src`/`style-src 'unsafe-inline'` (the index.html pre-paint
theme script — the recorded trade-off), `img-src`/`font-src 'self'
data:`, `connect-src 'self'` (the `/api` proxy is same-origin),
`object-src 'none'`, `base-uri`/`form-action 'self'` — wire-verified
live on 200 + 404 responses. **e2e re-run: 6/6 green** (18.4s) —
login/MFA/csrf-tabs/deny all pass under the headers; no SPA-fallback,
`/api/` proxy, font, or inline-script regression. **orm-spike race** —
5× `turbo --force` runs at default concurrency clean (no repro — the
wipe window is narrow; observed once upstream, recorded as such);
structural fix landed anyway per the card: `turbo.json` adds
`@myofficehrm/orm-spike#spike:generate` (`outputs:
["src/generated/**"]`); spike `build`/`typecheck` `dependsOn:
["^build","spike:generate"]`; `prisma generate` stripped from scripts
— generate runs once cached, build+typecheck fan out after (DAG
dry-run verified); the `pnpm -F`-skips-codegen caveat documented in
the spike README. **Deferred `adr/0007` conditions — owners +
acceptance phases (record, not implement):** cond 10 DEK/key isolation
(`KMSProvider`, `03` §9/`07` §4) — owner: product owner; acceptance:
Phase-2 employee-core, before the first sensitive-field consumer. cond
12 scoped erasure (filtered export/delete + crypto-shred) — owner:
product owner; acceptance: before first real tenant data / first DSR.
cond 11 tenant-scoped jobs (`tenant_id` payload + `withTenant()`
re-establishment — the P1-T2 contract) — owner: product owner;
acceptance: before the first background job ships (the
re-establishment contract already exists — first job surface inherits
it). **Merge gating — verified ABSENT (exception recorded)** —
GitHub API 2026-11-24 (stored credential `cmirihane`, repo
`mideegroup/myofficehrm`): `GET /branches/development` →
`protected:false`, `required_status_checks.enforcement_level:"off"`;
`GET /branches/development/protection` → 404; the rulesets endpoint →
plan-upgrade 403 — the free private plan cannot enforce server-side
protection at all, so no required-check list exists to extend to the
six `08` §8 lanes; enforcement remains the local `pre-push` hook + PR
convention. Recorded exception: when the plan upgrades or the repo
goes public, `development` protection must require all six lanes green
(gate → unit+build checks, integration, contract, e2e, security-sbom,
images). **Verification** — `turbo build typecheck lint` 45/45;
`pnpm test` 31/31 tasks (api 151 pass / 77 DB-gated skip);
`format:check` clean; `docker compose config` renders unset optionals
`null` under list-form (canonical + e2e merge both verified); all YAML
parse-validated; image builds green against the digest pins.

**Non-goals:** the DEK/erasure implementations themselves (ownership +
phase only); Helm/K8s (`14` §8); SaaS billing ops; the `UsageRecord`
pipeline.

---

### P1-T12 — `docs/architecture/multi-tenancy.md` explainer

**Objective:** the tenancy explainer doc — written as the code it
explains lands (`architecture/README` rule): resolution → `tenant_id`
context, the two executors, RLS posture, provisioning.

**Context:** `architecture/README` reserves `multi-tenancy.md` as
"planned — Phase 1" (resolution → context, scoped + platform executors,
RLS posture, single-DB migration apply — from the P0-T7 design doc +
`adr/0007`); `10` §2 authoring rule — explainers describe built code,
never run ahead of it, so this lands after P1-T2…P1-T5;
`migration-runner.md` is the sibling explainer.
**P1-T2 note:** the doc was written there while the executor design was
fresh — `landed: P1-T2`, covering resolution/context/executors/RLS only.
This card's scope becomes *extending* it: provisioning, auth/session
context, and audit sections as P1-T4…P1-T5 land, then the index flip.

**Requirements:** a mechanism-level tour of the shipped code — the
resolution path, `withTenant()`/platform-executor construction + the
structural asymmetry, the RLS policy shape + coverage/isolation checks,
the provisioning flow; every referenced path verified against the tree;
the index row flipped to written.

**Acceptance:** doc accurate against the shipped code;
`architecture/README` synced; links resolve.

**Evidence (2026-11-25 — awaiting review on
`feature/p1-tenancy-explainer`; commit pointer lands at merge):**
`docs/architecture/multi-tenancy.md` → v0.3 — an extension, not a
rewrite. New **§10** tours provisioning on the executor split:
`catalog/provisioning/` orchestrates on `PLATFORM_EXECUTOR`,
`shared/provisioning/TenantSeedRepository` is the only `withTenant()`
crossing; `/setup/*` is resolution-exempt (`app.module` exclusion
verified); the `decideSetupAccess` gate (first-run vs
`PROVISIONING_SETUP_TOKEN` operator mode — the window shuts at tenant
*birth*); the `pg_advisory_xact_lock` birth invariant
(`acquireProvisioningLock`); `UNIQUE (tenant_id, step)` claims,
30 s stale reclaim, same-slug `23505` → `selectTenantForProvisioning`
winner resolution; `TENANT_FIXED_ID` pins `tenants.id` at insert, and
the self-host pin lands post-provisioning (`.env.example` + compose
comment). New **§11** records both audit writers —
`PlatformAuditWriter` (global chain inside `platform.transaction()`)
vs `AuditWriter` (per-tenant chain inside the caller's `withTenant()`
tx — ordering inherits the tx scope); normative rules cited to `03`
§8/`07` §7, mechanics deferred to `docs/architecture/audit.md`. A **§4
note** lands the P1-T6 `TenantSetting` read path —
`EntitlementCheckService` → `getTenantSetting` under `withTenant()`,
zero catalog read structural (no `PLATFORM_EXECUTOR` edge exists).
**§2** documents the P1-T11 `""` = unset normalization:
`TENANT_FIXED_ID=""` reads absent at boot (`validateEnv`), precedence
falls through. **§8** refreshed — the P1-T3 production-pool isolation
suite + the P1-T10 e2e wire evidence: `e2e-alpha` on `127.0.0.1`,
`e2e-beta` on the `e2e-beta.test` host map through the nginx `Host`
pass-through; `deny.spec.ts` asserts alpha-Bearer-under-beta → 401
`UNAUTHENTICATED`, beta-credential-under-alpha → 401
`INVALID_CREDENTIALS`, role-less member → 403 `PERMISSION_DENIED`.
Header `landed:` records P1-T4…T7 + T10 + T11. Every referenced path,
function, and env var grep-verified against the tree;
`docs/architecture/README.md` row flipped to the completed scope;
`CHANGELOG.md` + `docs/README.md` rows landed. Docs-only diff —
`format:check` green.

**Non-goals:** normative content (the specs own it); ahead-of-code
speculation; `permissions.md`/`data-model.md` (the Phase-2 rows).

---

### P1-T13 — `docs/spec/modules/employee-core.md` authored — the Phase-2 gate

**Objective:** the Phase-2 module spec authored in the Phase-1 tail per
the authoring rule (roadmap §3 — a module spec is normative before its
build phase; authored one phase ahead).

**Context:** `spec/modules/README` schedule (`employee-core.md`: author
during Phase-1 tail, gates Phase 2); the roadmap §3 row names what it
resolves — entity detail beyond `03` §§4–5, lifecycle event taxonomy,
CSV import mapping rules, field-group defaults; `09` §4 is the Phase-2
scope; format = canon conventions (header block, MUST/SHOULD,
`depends-on` → canon docs — module specs detail, they never re-decide).

**Requirements:** a normative spec covering the `09` §4 scope —
Employee (+ `userId` link, lifecycle events, addresses, compensation
records, bank accounts, tax identifiers), Employment, org structure
(LegalEntity/Departments/Positions/Grades/CostCenters/Locations/
WorkSchedule/HolidayCalendar), Documents + FileObject pipeline, Notes/
Contacts/Dependants/Delegation, CSV import, field-group permissions
live; the modules index row flips `scheduled → authored`.

**Acceptance:** `employee-core.md` is normative with the canon header +
`depends-on`; `spec/modules/README` updated; Phase 2 opens on a spec,
not chat memory. **This card closes Phase 1.**

**Evidence (2026-11-25 — awaiting review on
`feature/p1-employee-core-spec`; commit pointer lands at merge):**
`docs/spec/modules/employee-core.md` authored → v0.1 — normative header
(status/version/owner/`depends-on` → 00–03/05–09/13/14/adr-0007),
`09` §4 scope fully sectioned; the four roadmap-§3 resolutions land:
entity detail (§§2, 4–6 — userId link semantics + employeeNumber
assignment marked `[DECIDED]`), lifecycle taxonomy (§3 — nine event
types with a per-type write map, append-only posture, backdated/
future-dated rules, `employee.*` outbox types as D14's first
consumer), CSV import mapping rules (§7 — normalization, fixed column
registry, anchor matching + conflicting-keys + in-file dupes,
update-vs-insert with empty-cells-never-clear, per-row-atomic partial
commit, dry-run preview, caps, `sendInvite` → `UserToken` seam),
field-group defaults (§8 — permission key list + §8.3 group ×
admin/manager/self grant matrix). `docs/spec/modules/README` row
flipped `scheduled → authored`. Second deliverable:
`docs/roadmap/phase-2-backlog.md` — inherited gates carried
(adr/0007 conds 10/11/12 with the cond-10 → P2-T4-before-P2-T10 hard
order explicit, D8/D13/D14/D16 pending-owner table, the six-lane
merge-gating exception), ordered card set P2-T1…P2-T12 (three
`myofficehrm-theme` `feature/portal-ui` port cards → DEK → org →
employee+lifecycle → documents → field groups → job runner + CSV
import → sensitive records → ESS subset → `leave.md` tail),
Phase-2 exit gate + Phase-3 lookahead. Canon citations spot-verified
against `03` §§4–5/§8–§11, `07` §§2/4/5/8, `09` §4, `13` §1/§5,
`adr/0007`, `00` §6/§9; docs-only diff, `format:check` clean.

**Non-goals:** Phase-2 implementation; `leave.md` (Phase 2's tail job);
DEK implementation (P1-T11 owns the owner + phase; the spec names the
encrypted field groups it requires).

---

### P1-T14 — Phase-1 review disposition (report + owner rulings + confirmed defects)

**Objective:** land the Phase-1 cloud review
(`docs/reviews/2026-11-25-phase-1-review.md` — `development` @
`9aa7391`, same pattern as `reviews/2026-11-23-phase-0-review.md`),
apply the owner's rulings verbatim, fix the two confirmed code defects,
and reconcile every doc drift it named.

**Context:** the report blocked Phase-1 sign-off on four items — B1
(hosted CI never ran), B2 (the inherited owner gate), B3 (the
employee-core encryption contract), B4 (the drift audit's scope) —
plus should-fixes S1 (fixed-tenant suspension cache), S2 (policy-
predicate verification), S3 (TOTP interim ciphertext), S4 (provisioning
commit-boundary wording) and nits N1/N2. Owner dispositions R1–R3 are
recorded rulings — this card applies them, it does not re-litigate. B1
is context, not a blocker: the private-repo free-tier CI minutes were
exhausted — a usage-limit pause, not a gate failure; the local gate was
green and hosted runs resume on quota reset.

**Requirements:**

- Report copied verbatim to `docs/reviews/2026-11-25-phase-1-review.md`.
- R3 (`00` §6): D16 → decided (this repo is the docs home); D8/D13/D14
  stay provisional with trigger-deferrals canonized inline (push:
  before first consumer / Phase-7 mobile; BFF: confirm embedded before
  the first `bff/` endpoint = P2-T11; outbox: first real consumer =
  P2-T6 lifecycle events).
- R1 (`03` §5/§9): `identity` row — scoped permission,
  `TaxIdentifier.value` the group's only encrypted column;
  `CompensationRecord` heading drops "+ encrypted"; `07` §4's
  designated-encrypted list verified unchanged (it already matched);
  `employee-core` §2.3/§7.2 cites retargeted to the corrected canon.
- R2 (`14` §6): shipped scope recorded — scheduled CI fixture audit;
  live-deployment drift telemetry named a recorded pre-production gate
  (Phase 7 / first install, `adr/0007` cond 5).
- S4 (`14` §2): commit boundaries corrected — tenant birth on
  `PLATFORM_EXECUTOR`, `seed` a separate `withTenant()` step via
  `TenantSeedRepository`; shipped CLI/API distinguished from the
  wizard/invite-stub spec targets.
- S1 (`tenant-resolver.ts`): fixed path re-reads + re-verifies `active`
  per request — no cache (the simplest correct form, recorded in code);
  spec proves suspension stops resolution on the next request.
- S2 (`posture.ts` + `coverage.ts` + `drift.ts`): canonical-predicate
  equality (`matchesTenantPredicate` vs the deparsed PG18 form)
  replaces identifier-grep; `relkind 'p'` partitioned parents enter the
  relation + grant inventories; tests prove a wrong-predicate policy
  fails and a partitioned parent is seen.
- S3 (`phase-2-backlog` P2-T4): TOTP ciphertext disposition added to
  acceptance — migrate under `KMSProvider` or record the accepted
  permanent-deployment-key exception, decided in-card.
- N1: `AGENTS.md` + the inherited-gate paragraph reconciled to the
  recorded free-plan exception. N2: `multi-tenancy.md` §8 names the
  exact two e2e cases. `phase-2-backlog` gains the "Phase-1 review
  carried" findings→dispositions map.
- Spec header bumps on every normative edit (`00`, `03`, `14`,
  `employee-core`, `multi-tenancy`).

**Acceptance:** every finding maps to landed / ruled / context-noted;
`03` carries no "restricted + encrypted" tag inconsistent with the §9
canon; resolver + migrate suites assert the new behavior and pass;
spec cites verified; diff confined to the listed files.

**Evidence (2026-11-25 — reviewed on
`feature/p1-review-disposition`, passed with no blockers; commit
pointer lands at merge):**
report landed verbatim; `00` → v0.5.5 (D16 decided, D8/D13/D14
trigger-deferrals inline); `03` → v1.1 (§9 identity row + §5 heading);
`14` → v0.5 (§2 commit boundaries, §6 fixture-audit scope +
pre-production gate); `employee-core` → v0.2 (§2.3/§7.2 retargeted);
`TenantResolver` fixed path re-verified per request + spec asserting
`suspended → TENANT_UNRESOLVED` next call; `posture.ts` gains
`CANONICAL_TENANT_PREDICATE` + `matchesTenantPredicate` (whitespace-
insensitive equality on the PG18 deparsed form) consumed by coverage +
drift, `relkind 'p'` added to relation/grant inventories;
`posture.test.ts` unit suite + three DB-gated checks (bad predicate
fails coverage AND flags `policy-shape` drift; partitioned parent in
inventory + named drift); `multi-tenancy.md` → v0.4 (§2 per-request
verify, §8 two named cases); `phase-2-backlog` gains the findings map +
the P2-T4 TOTP disposition point; inherited-gate + `AGENTS.md`
protection wording reconciled to the recorded exception.

**Non-goals:** new module specs or cards beyond this bookkeeping;
`adr/0007` amendments; live drift telemetry (recorded-deferred); DEK
implementation (P2-T4); commits/pushes.

---

## Phase-1 gate — exit criteria ("Phase 1 done")

Phase 1 exits when ALL of the following hold (spec `09` §3 acceptance +
`adr/0007` conditions + the review's carries):

- **Tenant resolution live** — request → `Tenant` row → `tenant_id`
  context enforced server-side (`02` §4); never browser-supplied.
- **Executors enforced** — `withTenant()` + platform executor
  structural (no import path to the wrong executor or the raw pool);
  driver denylist + `importNames` ban landed (P1-T2).
- **Auth works per tenant** — login, `PasswordPolicy`, session
  rotation + reuse revocation; protected endpoints enforce permissions
  server-side (P1-T4).
- **Isolation attack-tested** — cross-tenant access denied by enforced
  RLS; the resolution + executor path tested per `07` §3/`08` §4;
  pool-isolation through the production pool + production role asserted
  in CI (P1-T3); `adr/0007` conds 1–9 asserted.
- **Provisioning safe** — creates a working tenant; concurrent-retry
  safe; activates only after side effects (P1-T5).
- **Migrations expand-contract** on the shared schema — sustained as
  new migrations land (the T1 runner + `08` §3 compat direction).
- **Entitlement checks** read the `TenantSetting` snapshot — never
  catalog at request time (P1-T6).
- **Hash-chained audit live** — business `AuditLog` + platform writer,
  chain verified (P1-T7).
- **Contracts foundation** — `Money` wire/DB shape decided once in
  canon + `packages/contracts` (P1-T8).
- **Web surface real** — login + authenticated shell on `VITE_API_URL`
  (P1-T9); e2e harness in CI (P1-T10).
- **Ops posture** — pin policy settled; drift audit scheduled; DEK/
  erasure/jobs owners named with acceptance phases (P1-T11).
- **Explainers + spec ahead** — `multi-tenancy.md` written (P1-T12);
  `employee-core.md` normative (P1-T13).
- **Decision-log state current** — DONE (P1-T14/R3): D16 recorded
  decided; D8/D13/D14 stay provisional with trigger-deferrals canonized
  in `00` §6; merge-gating verified ABSENT — recorded exception
  (P1-T11).

## Phase-2 lookahead (not Phase 1 — listed so sequencing is visible)

Employee-core build per the freshly-authored `employee-core.md` — org
structure, Documents + FileObject pipeline, CSV import, field-group
permissions live (`09` §4); the DEK/envelope-encryption consumer lands
with the first sensitive field group (P1-T11's named phase); `leave.md`
authored in the Phase-2 tail (`spec/modules/README` schedule).
