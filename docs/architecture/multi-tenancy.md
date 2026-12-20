# Multi-Tenancy — resolution → context → executor

<!--
status: explainer
version: 0.6
owner: product owner
class: explainer — how the tenancy mechanism works in code (spec 10 §2);
       normative rules live in spec 02 §4 / 03 §11 / adr/0007 + adr/0010,
       cited throughout
depends-on: adr/0007 (placement + conditions), adr/0004 (this design),
            adr/0010 (tenant-placement routing seam), adr/0006 (auth
            token/secret mechanics), adr/0005 (entitlement snapshot),
            02 §4 (tenancy mechanics), 03 §11 (executor paths),
            03 §8 (audit chains), 13 §5 (error envelope),
            14 §1–2 (setup/provisioning flow), 08 §6 (e2e evidence)
last-updated: 2026-12-20
landed: P1-T2 — apps/api/src/shared/{db,tenancy}/,
        apps/api/src/catalog/, packages/db/{catalog,business}/src/
        {executor,queries}.ts;
        P1-T4 — the global auth guard + AuthRepository consume the
        context (§9);
        P1-T5 — catalog/provisioning/ + shared/provisioning/ (§10);
        P1-T6 — the TenantSetting check path (§4 note);
        P1-T7 — both audit writers ride the split (§11);
        P1-T10 — e2e wire-level isolation evidence (§8);
        P1-T11 — `""` = unset env normalization (§2);
        P1-T14 — fixed path re-verifies `active` per request, no cache
        (§2); the two named e2e deny cases (§8);
        PR-E — adr/0010 tenant-placement routing seam: catalog placement
        metadata, the routing `TENANT_EXECUTOR`, env-only cluster URLs,
        fail-closed non-default posture (§3–6);
        PR-E audit-erasure follow-up — tombstone-aware operator audit
        placement without weakening live-only resolution (§5)
-->

P1-T2 turned the structural boundary rules into the request pipeline:
**request → server-side resolution → catalog `tenants` row →
request-scoped tenant context → placement-routing tenant executor →
transaction-scoped RLS**. This doc describes what exists; `adr/0004`
records the resolution/executor design and `adr/0010` the placement seam.

## 1. The data path, end to end

```
HTTP request
  └─ TenantResolutionMiddleware          apps/api/src/shared/tenancy/
       ├─ TenantResolver.resolve(host)   — env/host-map/subdomain sources
       │    └─ TENANT_DIRECTORY port     — implemented by catalog/
       │         └─ PLATFORM_EXECUTOR    — catalog/tenant-directory.ts
       │              └─ getRuntimePool(CATALOG_DATABASE_URL)
       │                   └─ selectTenantBySlug / selectTenantById
       │                        (db-catalog queries — driver layer)
       └─ TenantContext.run(value, next) — AsyncLocalStorage store;
            │                            value carries placement metadata
            │                            when resolution read the row
            └─ handler → repository
                 └─ TENANT_EXECUTOR.withTenant(tenantId, fn) — routing seam
                      ├─ TenantDbResolver: context placement first, else
                      │    TENANT_DIRECTORY + short positive cache
                      ├─ fail closed on missing/unreadable/unknown/
                      │    unconfigured placement — and on every non-default
                      │    key while per-cluster migration iteration is deferred
                      └─ default cluster's inner createTenantExecutor(pool)
                           ├─ BEGIN
                           ├─ SELECT set_config('app.current_tenant_id', $1, true)
                           ├─ fn(tx)          — RLS predicate sees exactly
                           │                    this tenant's rows
                           └─ COMMIT / ROLLBACK — context dies with the tx
```

Catalog/platform reads (the left branch) never set the tenant GUC;
business reads (the right branch) always set it transaction-locally.
Two executor surfaces, not one executor with a flag — the asymmetry is
type-level and lint-enforced (`adr/0004`).

## 2. Resolution sources (precedence — `adr/0007` isolation tiers)

| Source | Env | Shape | Use |
|---|---|---|---|
| fixed | `TENANT_FIXED_ID` | catalog `tenants.id` — re-read + `active`-re-verified on every request (deliberately uncached — a memoized context would keep serving a suspended tenant, `14` §2 suspension-blocks-auth; one indexed read is trivial at self-host scale) | self-hosted single-tenant |
| host-map | `TENANT_HOST_MAP` | JSON `{"host":"slug"}` | deployment-level overrides |
| subdomain | `TENANT_BASE_DOMAIN` | `<slug>.<base>` → slug (minimal parse) | SaaS addressing (F13) |

Since P1-T11 an empty-string value is deleted at boot before any
consumer reads it: `validateEnv` (`shared/config/env.schema.ts`)
removes `""` schema keys from the merged config **and** `process.env`
(the `ConfigService.get` hop an injected `""` would otherwise win).
`TENANT_FIXED_ID=""` therefore reads as *absent* and precedence falls
through to the next configured source — previously `""` counted as set
and poisoned the fixed tier (`selectTenantForProvisioning(tx, "")` →
invalid-uuid crash, hit on the virgin install). The rule covers every
schema key (`14` §1 canonized `""` = unset — injectors omit unset
keys rather than setting them empty; the canonical compose file uses
pass-through list-form `environment:`).

Every candidate must hit an `active` catalog `tenants` row — anything
else is `TENANT_UNRESOLVED` in the canon envelope (`13 §5`). Since PR-E
that row also carries `isolation_tier` + `db_cluster_key`; fixed,
host-map, subdomain, and verified-token resolution propagate both fields
into the context they establish. Browser-supplied identity
(`X-Tenant-*` headers, query/body fields) is never a source (`00` §3) —
the middleware logs such headers as probe attempts and proceeds with
server-side sources only. Placement is likewise never browser- or
job-payload-supplied.

## 3. Request context — `TenantContext` (AsyncLocalStorage)

A singleton `AsyncLocalStorage<TenantContextValue>` — chosen over
`Scope.REQUEST` DI so **background jobs re-establish the identical
context** with no request in flight (`adr/0007` cond 11):

```ts
await context.run({ tenantId, source: "job" }, () => work());
```

The middleware `run()`s the resolved value around the rest of the
pipeline, so interleaved requests on one event loop cannot read each
other's `tenant_id`. Repositories call `require()` (throws
`TenantContextUnavailableError` if unset — fail closed).

`TenantContextValue` carries optional `isolationTier` + `dbClusterKey`
beside `tenantId`. They are optional for the same reason `slug`/`name`
are: the job example above is intentionally sparse — the payload's
`tenant_id` is the only tenant fact a job carries. Placement routing
therefore uses ambient placement when the same tenant's context carries
it and otherwise performs the directory fallback described in §5; it
never assumes `default` merely because the context is sparse.

## 4. The two executor surfaces — and the placement router

- **`TENANT_EXECUTOR`** (`shared/db/tenant-executor.ts`) is now the
  **routing executor** implementing the unchanged `TenantExecutor`
  interface. Before opening a business transaction it resolves the
  tenant's logical `dbClusterKey` through the internal `TenantDbResolver`
  and chooses the cluster executor from the internal
  `BusinessPoolRegistry`. For the `default` key it delegates to the same
  inner `createTenantExecutor(pool)` path as before: `withTenant(tenantId,
  fn)` opens `db.transaction()`, issues
  `SELECT set_config('app.current_tenant_id', $1, true)` (`SET LOCAL`
  semantics), runs `fn(tx)`, commits/rolls back. Repositories receive
  only the routing object via DI — never a pool, never a driver, never a
  cluster URL.
- **`PLATFORM_EXECUTOR`** (`catalog/platform-executor.ts` →
  `createPlatformExecutor` in `@myofficehrm/db-catalog`): `run(db)` /
  `transaction(tx)` over the catalog schema set, **no tenant context**.
  Never exported by `CatalogModule`, never re-exported through
  `shared/` — `TENANT_DIRECTORY` is the catalog-read seam tenant
  resolution and placement routing know.

A tenant-scoped executor must never touch catalog tables: catalog rows
are platform-global, and any future policy would silently zero them.
The inverse is banned by `importNames` (`catalog/` cannot name
`TENANT_EXECUTOR`/`BusinessTx`).

P1-T6 is where the split pays off visibly: request-time entitlement
checks read the tenant-scoped `tenant_settings` snapshot —
`EntitlementCheckService` → `EntitlementRepository` → `getTenantSetting`
(the `entitlement.snapshot` key), always through `withTenant()` under
the ambient context (`shared/entitlement/`). The check path has no
`PLATFORM_EXECUTOR` edge to inject, so "checks never read catalog" is
structural — the spec proves it by booting the service in a module
graph where the platform executor does not exist. Source reads and
snapshot refresh live on the catalog side (`catalog/entitlement/`,
`docs/architecture/entitlement.md`, `adr/0005`); this doc's point is
that the split makes the zero-catalog-read hot path free, not
disciplined — the AGENTS.md tenancy rule ("request-time entitlement
checks read `TenantSetting`, never catalog") is enforced by
construction.

## 5. Pool topology + placement routing — one pool per configured cluster/URL

`getRuntimePool(url)` (`shared/db/runtime-pool.ts`) is a **URL-keyed
registry**: one pool per configured cluster/database URL, never per
tenant. The canonical one-database deployment points
`CATALOG_DATABASE_URL` and `BUSINESS_DATABASE_URL` at the same database
as `app_runtime` (`NOSUPERUSER NOBYPASSRLS`), so the catalog and default
business executors share ONE `pg.Pool` (`02` §4, `adr/0007`). A future
distinct cluster URL gets its own pool; a tenant never does.
`RuntimePoolLifecycle` ends every pool on application shutdown. The raw
pool is importable only inside `shared/` + `catalog/` construction — the
`no-restricted-imports` specifier ban (`**/db/runtime-pool*`) plus
`importNames` deny it everywhere else.

PR-E adds the placement map without putting connection material in the
database:

- `catalog.tenants.isolation_tier` and `catalog.tenants.db_cluster_key`
  are logical placement metadata, authored in spec order in the
  pre-release-consolidated base tenant table definition. New rows default
  to `shared`/`default`; `isolation_tier` is metadata carried with
  placement while `db_cluster_key` is the routing key.
- `BUSINESS_DATABASE_URL` remains authoritative for the reserved logical
  key `default`. Optional `BUSINESS_DATABASE_URLS` is a JSON object of
  additional logical keys to env-only connection URLs. Boot validation
  rejects malformed JSON, non-object values, empty keys/URLs, invalid
  URLs, and any attempt to redefine `default`; errors may name the logical
  key but never echo a URL or credential.
- `BusinessPoolRegistry` understands that env configuration, uses the
  existing URL-keyed runtime-pool registry rather than parallel raw
  pools, and creates cluster executors lazily — one per configured logical
  cluster key. Registry internals, `TenantDbResolver`, and the routing
  class are confined to `shared/db` by specifier/symbol lint with
  self-test coverage.

`TenantDbResolver` resolution order is exact and deliberately small:

1. use `TenantContextValue.dbClusterKey` when the ambient context is for
   the same tenant and carries it (the normal fixed/host/token request
   path); otherwise
2. read the tenant through `TENANT_DIRECTORY` (the sparse job/test path)
   and cache only the positive placement result for 30 seconds. Missing
   tenants, unreadable rows, and lookup failures are never negative-cached.

One operator-only audit-verification path deliberately supplies the first
branch itself: `PlatformAuditWriter` reads placement through catalog queries
that include erasure tombstones, then `AuditWriter` carries that trusted
placement in a non-request tenant context. This keeps `audit verify`
available after tenant erasure without changing the live-only
`TENANT_DIRECTORY` or weakening the routing executor's checks; product
traffic never uses the tombstone-aware reads.

The routing executor fails closed before any business transaction when
placement is missing/unreadable, when the key is unknown or unconfigured,
and — in the current posture — whenever the key is not `default`, **even
if that key is configured** in `BUSINESS_DATABASE_URLS`. Per-cluster
migration iteration is still deferred (`adr/0010`/`14` §2), so a
dedicated key must refuse rather than silently execute against an
unmigrated cluster. These are infrastructure/misconfiguration failures,
not tenant resolution: they do not become the public `TENANT_UNRESOLVED`
404 envelope, and no fallback assumes `default`. For an allowed `default`
key, the transaction-scoped RLS path is exactly the pre-PR-E inner
executor path.

## 6. Where the seams are enforced

| Rule | Mechanism |
|---|---|
| business buckets ↛ drivers / `db-*` packages | element matrix + denylist (`api-boundaries.mjs`) |
| raw pool + factories confined to seams | `importNames` + `**/db/runtime-pool*` specifier ban |
| platform executor unreachable from business code | matrix + `importNames` (incl. `export … from`) |
| `catalog/` never through `withTenant()` | `importNames` on `TENANT_EXECUTOR`/`BusinessTx`/… |
| resolution runs once (no domain re-resolution) | `importNames` on `TenantResolver`/`TENANT_DIRECTORY`/… |
| placement internals confined to `shared/db` | module specifier bans + `importNames` on `BusinessPoolRegistry`/`TenantDbResolver`/`RoutingTenantExecutor`/… |
| context is transaction-scoped | inner executor construction (`set_config(…, true)`) + RLS |
| unresolved tenant → canon 404 envelope | `TenantUnresolvedError` → `CanonExceptionFilter` |
| placement routing unavailable/unsafe → fail closed as infrastructure error | `TenantPlacementError` before any business transaction; never silent `default`, never `TENANT_UNRESOLVED` |

The lint self-test (`tooling/eslint/boundaries.test.mjs`) proves each
denied edge fires **through matrix-allowed paths** — the cases the
element matrix alone cannot see.

## 7. Query composition (Phase-2 seam, recorded)

The driver denylist admits `pg`/`drizzle-orm` only in `shared/` and the
`db-*` packages — so `catalog/` cannot import `eq()` either. Query
helpers therefore live in the packages (`selectTenantBySlug`,
`insertTenant`, `countTenantUsers`, …) and bucket code calls them with
the executor-supplied handle. How domain repositories compose richer
queries (package helpers vs shared/ re-exports) is Phase-2 design —
`adr/0004` §consequences records it.

## 8. Test posture

- **Unit** (always): resolver precedence/host parsing/fail-closed,
  middleware spoof-header + context `run()` behavior, stale-context
  non-leakage between `run()` scopes, placement env-map validation,
  context-first/directory-fallback placement resolution, positive-cache
  TTL behavior, routing refusal before executor construction, and the
  production global-port module composition. Integration compositions
  are explicit about which side of that seam they exercise: simulated
  resolved/job contexts carry shared/default placement, while sparse
  explicit-tenant-id paths bind the real catalog port or a placement-aware
  directory double rather than mocking the routing executor away.
- **DB-gated** (`BUSINESS_DATABASE_URL` + `CATALOG_DATABASE_URL` set —
  the CI `integration` service): wrong-context zero-rows via RLS,
  platform-executor catalog read, pooled-connection GUC leak smoke
  (checkout → `SET LOCAL` → commit → re-checkout sees a clean
  `current_setting`). Same env-gate pattern as the migration-runner
  checks — no parallel fixture path. P1-T3 added
  `shared/db/pool-isolation.integration.spec.ts`: the inner per-cluster
  construction (`createTenantExecutor(getRuntimePool(
  BUSINESS_DATABASE_URL))`) asserted in-suite as `app_runtime`
  `NOSUPERUSER NOBYPASSRLS` — alternating-tenant reuse, a rendezvous
  interleave of two open tenant transactions, a >`max` burst, the
  `08` §4 deny matrix through the executor path, and a post-traffic
  sweep of EVERY pooled connection for residual context (proven red
  against a session-scoped `SET` — the leak detector catches the
  failure mode it guards). `executor.integration.spec.ts` keeps the same
  inner executor under test and adds one full-routing leg proving
  default/shared placement reaches that unchanged RLS path through the
  sparse-context directory fallback.
- **Wire-level e2e** (`tooling/e2e` — Playwright, its own `08` §8 lane
  off `gate`; the canonical compose install is the fixture): two
  tenants seeded per `08` §2 — `e2e-alpha` reached as `127.0.0.1`,
  `e2e-beta` as the fictional `e2e-beta.test` Host header — both
  resolved through the web nginx `proxy_set_header Host $host`
  pass-through into `TENANT_HOST_MAP`. `tests/deny.spec.ts` asserts
  exactly two cross-tenant denial cases on the wire — two
  opposite-direction checks, not a mirrored symmetric matrix: alpha's
  Bearer under beta's host → 401 `UNAUTHENTICATED` (the `claims.tid`
  guard fires before RLS would see the query), and beta's admin
  credential under alpha's host → 401 `INVALID_CREDENTIALS` (the
  no-enumeration shape — RLS hides the foreign user row); a role-less member posting to
  `/auth/invite` gets 403 `PERMISSION_DENIED` (`details.required`
  names `user:invite`) while the admin gets 201 — permission-scoped
  denial,
  not a dead route. So "isolation is proven" rests on three evidence
  levels — unit (resolver/middleware), DB-gated (RLS + pool reuse),
  wire (e2e deny) — each at the layer the threat actually lives.

## 9. Auth rides the context (P1-T4)

Authentication is the first real consumer of the pipeline: the global
`AuthGuard` (`shared/auth/auth.guard.ts`, `APP_GUARD` fail-closed —
`@Public()` opts out) runs **inside** `TenantContext.run()`, after
resolution and before the handler. Every protected request verifies
the access JWT, then asserts `claims.tid === context.tenantId` — a
token minted for tenant A is worthless against tenant B even before
RLS would see it — and loads the live user/session/permission set
through `withTenant()` (`AuthRepository`), so a revoked session kills
outstanding access tokens on the next request. `AuthenticationEvent`
rows record the outcome in the same tenant scope — telemetry can
never cross the boundary either.

The public auth endpoints (`/auth/login`, `/auth/refresh`, the
`UserToken` flows) are resolved-but-unauthenticated: the middleware
still resolves the tenant first — credentials, policies, sessions, and
events are tenant-scoped business rows — the guard just skips identity
verification for those routes.

## 10. Provisioning — the first flow spanning both executors (P1-T5)

`catalog/provisioning/` is the first module that must write to BOTH
schemas in one flow: `ProvisioningService` orchestrates the canon step
order `insertTenant → seed → registerStub → entitlement → welcome →
activate` over the `catalog.provisioning_jobs` ledger on
`PLATFORM_EXECUTOR`, and delegates the business half — the `seed` step —
to `shared/provisioning/TenantSeedRepository`, the only `withTenant()`
crossing the matrix permits (the T4 `AuthRepository` pattern; the seed
*content* is schema canon in `packages/db/business/src/seed.ts`). The
deep tour is `docs/architecture/provisioning.md`; this section is how
provisioning sits on the tenancy mechanism.

Placement routing matters inside the flow: `seed` and the first
entitlement-snapshot refresh call `withTenant()` without an ambient
request/job context, so they exercise the `TENANT_DIRECTORY` fallback
directly. The directory intentionally reads the non-deleted
`provisioning` row (placement metadata exists from tenant birth), while
the request resolver continues to expose only `active` tenants.

- **Entry points** — `GET /setup/status` + `POST /setup/provision`
  (`setup.controller.ts`), tenant-resolution-EXEMPT (`app.module`
  excludes them — a fresh deployment has no tenant to resolve),
  `@Public()` + the `SetupRateLimitService` fixed-window limiter. The
  headless twin `apps/api/src/provision.ts` (`pnpm -F @myofficehrm/api
  provision`, `node dist/provision.js`) boots the same service with no
  HTTP listener — identical gate, identical ledger.
- **The gate** — `decideSetupAccess`: `PROVISIONING_SETUP_TOKEN` unset
  = first-run-only mode — open until a tenant exists the request
  cannot converge on; the window shuts at the first tenant's *birth*
  (`provisioning` counts — `countNonDeletedTenants` is status-blind
  but excludes the request's own slug, so resume/converge stays
  legal). Token set = operator mode: a valid `x-setup-token` is
  required every call and N+1 tenants are allowed — except on a
  `TENANT_FIXED_ID` deployment, which stays closed to any
  non-converging slug (`PROVISIONING_SETUP_CLOSED` /
  `PROVISIONING_SETUP_FORBIDDEN` in the canon envelope).
- **Concurrent-retry safety** — the existence count is the UX
  pre-check; the invariant is `acquireProvisioningLock`
  (`pg_advisory_xact_lock`, the migration runner's `hashtextextended`
  convention — xact-scoped so it can never leak into the shared pool)
  wrapping gate recount + tenant INSERT in ONE transaction: a second
  racer blocks, re-counts after the winner commits, sees the first
  `provisioning` row as "other", and closes — exactly one tenant is
  ever born in first-run mode. Step claims are compare-and-set on the
  `UNIQUE (tenant_id, step)` ledger row (`claimProvisioningJob` —
  `attempts` counts claims, cap 10 → `failed`; stale `running` rows
  reclaim after 30 s); followers converge or report
  `PROVISIONING_IN_PROGRESS`. Concurrent same-slug births race the
  partial `tenants_slug_key` index: the loser's `23505` resolves the
  winner (`selectTenantBySlug` → `selectTenantForProvisioning` — which
  reads non-deleted rows of any status, so a `provisioning` tenant is
  visible to the flow that owns it even though `TenantResolver`'s
  `active`-only path fails it closed to `TENANT_UNRESOLVED`) and both
  converge on one ledger. `activate` re-checks all-prior-`done` inside
  the status transaction — a failed side effect can never leave a
  half-active tenant.
- **Fixed-id pinning** — `resolveOrCreateTenant` reads
  `TENANT_FIXED_ID` through config; when set, `insertTenant` writes
  that exact `tenants.id` (fixed-tier resolution must find the row it
  pins) and a pinned row whose slug disagrees is a
  `PROVISIONING_CONFLICT` backstop under the gate's closed verdict.
  On self-host the pin lands *after* first-tenant provisioning: the
  operator sets `TENANT_FIXED_ID` to the provisioned tenant's id
  (`.env.example`, the compose api `environment:` comment) — from then
  on every request resolves the fixed tier and the gate refuses
  further slugs. Since P1-T11 an injected `""` no longer impersonates
  a pin (§2).

## 11. Audit rides the split (P1-T7)

The audit service ships one writer per executor — the cleanest proof
in the tree that the asymmetry is load-bearing:

- **`PlatformAuditWriter`** (`catalog/audit/platform-audit-writer.ts`)
  appends to `catalog.platform_audit_logs` inside a
  `platform.transaction()` — one GLOBAL chain: a constant lock key and
  a single `prev_hash` linkage across the table (provisioning
  lifecycle, entitlement/license changes — the `14` §6 "no silent
  operator access" surface).
- **`AuditWriter`** (`shared/audit/audit-writer.ts`) appends to
  `business.audit_logs` inside the caller's `withTenant()` tx — the
  chain scope is per-tenant: `acquireAuditChainLock(tx, tenantId)` and
  `selectAuditChainHead(tx)` run RLS-scoped, so the "head" a writer
  reads can only ever be the ambient tenant's. `withAudit()` is the
  same-tx emit seam (`02` §3); `record`/`recordFor` are the own-tx
  convenience forms — jobs carry the tenant id (`adr/0007` cond 11).

Both serialize appends on `pg_advisory_xact_lock` keyed by chain scope
with the `UNIQUE` backstop — `(tenant_id, seq)` business, `(seq)`
platform — and both commit the audit row in the SAME transaction as
the state change it records, so the business chain's ordering
guarantee literally inherits `withTenant()`'s transaction scope:
rollback leaves no audit row, and a pooled connection never carries a
half-written chain. The normative rules — per-tenant chain scope,
advisory-lock serialization, `app_runtime` = `SELECT, INSERT` only —
live in `03` §8 (tamper-evidence requirement `07` §7); the mechanics,
redaction, and the `audit verify` CLI (`apps/api/src/audit.ts`) are
toured in `docs/architecture/audit.md`.

Neither writer could sit on the other executor: a platform audit row
has no tenant to scope `withTenant()` to, and a business audit row
under FORCE'd RLS is unreachable from the platform executor. Each
lands on the only executor it is allowed to hold — the same argument
§4 makes for the entitlement read path.
