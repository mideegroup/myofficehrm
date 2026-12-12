# 0004 — Tenant Resolution & Scoped-Executor Design

<!--
status: accepted
decides: 00 §6 F6 (mechanics — resolution + executor construction),
         F7 (mechanics — tenant-scoped reads through the executor only),
         F13 (mechanics — addressing sources + precedence)
spec-of-record: 02 §4 (tenancy mechanics), 03 §11 (executor paths),
              13 §5 (error envelope), adr/0007 (placement + conditions)
date: 2026-11-24
-->

## Amendments

- **2026-12-12 — ADR 0008 (resolution sources):** a fourth source — the
  `tid` claim of a verified tenant-audience access token (minted only
  after an authoritative membership check) — becomes the hosted-tier
  source; `TenantContextValue.source` gains `"token"`. Host sources
  (`TENANT_FIXED_ID`, `TENANT_HOST_MAP`) remain; when host and token
  both resolve they MUST agree. Routes are tenant-scoped by default;
  `@PlatformScope()` routes (login, select-tenant, account) run without
  tenant context — the "later pre-tenant surfaces" note below.
- **2026-12-12 — ADR 0010 (placement):** `TENANT_EXECUTOR` becomes a
  routing executor behind the same `TenantExecutor` interface
  (`TenantDbResolver` → `db_cluster_key` → pool); "one `pg.Pool` per
  deployment" becomes one pool per configured cluster, still never per
  tenant on the shared tier.

## Context

ADR 0007 placed tenant data in a shared business DB under RLS and
demanded a "single data path" (conds 6–8): repositories receive only a
tenant-scoped executor, the raw pool never leaves construction seams,
tenant context is transaction-scoped. P1-T1 shipped the schema sets and
migrations but **zero executor code** — `withTenant()` existed only as
references to this card. This ADR records the mechanics that landed in
P1-T2: how a request becomes a `tenant_id` context, and how that context
becomes a row-level-security predicate.

Open questions it settles:

- Request context: `Scope.REQUEST` DI vs `AsyncLocalStorage`?
- One pool + two logical executors, or two pools?
- Where do the executors get constructed, given the driver denylist
  admits only `shared/` and the `db-*` packages — not `catalog/`?
- How does `shared/` read `catalog.tenants` (required for resolution)
  when `shared` ↛ `catalog` and `shared` ↛ `db-catalog` are both denied?

## Decision

### Resolution — server-side, three sources, fail closed

`TenantResolutionMiddleware` (`shared/tenancy/`) runs before every
tenant-scoped route (`/health` excluded — liveness must not depend on a
resolvable tenant). `TenantResolver.resolve(host)` consults sources in
`adr/0007` isolation-tier precedence:

1. `TENANT_FIXED_ID` — self-hosted single-tenant deployment constant.
   Resolved + verified once, then cached — re-resolution would read the
   same row forever.
2. `TENANT_HOST_MAP` — configured JSON host → slug map (deployment-level
   overrides).
3. `TENANT_BASE_DOMAIN` — `<slug>.<base>` subdomain parsing (F13 SaaS
   shape; deliberately minimal — no wildcard DNS exists yet).

Every candidate must read the catalog `tenants` row and find it `active`;
provisioning/suspended/deleting/missing all fail closed as
`TENANT_UNRESOLVED` → canon envelope (`13 §5`) via `CanonExceptionFilter`.

**Never browser-supplied tenant ids** (`00` §3): query params, body
fields, and `X-Tenant-*` headers are never consulted — their presence is
logged as a probe attempt and otherwise has no effect.

### Request context — AsyncLocalStorage, not Scope.REQUEST

`TenantContext` is a singleton `AsyncLocalStorage<TenantContextValue>`;
the middleware `run()`s the resolved value around the rest of the
pipeline. Chosen over `Scope.REQUEST` DI because background jobs must
re-establish the same context with no HTTP request in flight (adr/0007
cond 11): a job calls `TenantContext.run({ tenantId, source: "job" }, …)`
and every repository inside sees the identical shape — the job path is
the same code path, not a parallel mechanism. Request-scoped providers
cannot be constructed outside a request scope; ALS can.

### Two executors, one pool

- `withTenant(tenantId, fn)` — `createTenantExecutor` in
  `@myofficehrm/db-business`; `db.transaction()` + `SELECT
  set_config('app.current_tenant_id', $1, true)` (transaction-scoped —
  the context dies at commit/rollback; session-level `SET` is never
  issued). Constructed in `shared/` behind the `TENANT_EXECUTOR` DI
  token — the only object repositories ever receive.
- `createPlatformExecutor` in `@myofficehrm/db-catalog` — sets NO tenant
  context; `run(db)` / `transaction(tx)` over the catalog schema set.
  Constructed in `catalog/` behind `PLATFORM_EXECUTOR`, never exported
  by `CatalogModule`, never re-exported through `shared/`.

**One `pg.Pool` per deployment** (`02` §4): `getRuntimePool(url)` in
`shared/db/` is a URL-keyed registry — the canonical deployment points
`CATALOG_DATABASE_URL` and `BUSINESS_DATABASE_URL` at the same database
as `app_runtime`, so both executors share ONE pool; a split-database
topology gets one pool each, still never per-tenant.

### Why two executors, not one flag

A `withTenant`-style executor pointed at catalog tables would silently
zero them the day any policy appears (catalog rows are platform-global;
a `tenant_id` column there is a plain reference). Making "set context /
don't set context" a parameter invites the wrong value at the call site;
making it two structurally separate objects makes the wrong call
*unrepresentable*: business buckets cannot name the platform executor
(import path + `importNames` bans), catalog cannot name `TENANT_EXECUTOR`.
The cost — a `TENANT_DIRECTORY` port so `shared/`'s resolver can read
`catalog.tenants` through `catalog/`'s implementation — is small against
a wrong-context leak.

### Query composition lives in the `db-*` packages

The driver denylist admits `pg`/`drizzle-orm` only in `shared/` and the
`db-*` packages — `catalog/` itself cannot import `eq()`/`sql` either.
So packages export purpose-built query functions
(`selectTenantBySlug(db, slug)`, `countTenantUsers(tx)`, …) and bucket
code calls them with the executor-supplied handle. Consequence recorded
for Phase-2 design: domain repositories compose queries through package
helpers or shared/-re-exported helpers; raw Drizzle operators stay
inside the driver layer.

## Options considered

- **`Scope.REQUEST` provider for tenant context — rejected.** Works for
  HTTP, fails for jobs: request-scoped providers cannot be instantiated
  outside a request, so cond-11 job re-establishment would need a second
  mechanism. ALS gives one mechanism for both.
- **One executor with a `tenant?:` option — rejected.** A flag is a
  convention at every call site; two types make the platform/business
  asymmetry structural (AGENTS.md) rather than review-only.
- **Two `pg.Pool`s (one per URL) unconditionally — rejected.** Spec `02`
  §4 fixes one shared pool per deployment; the URL-keyed registry yields
  exactly one pool when the URLs coincide and still works if a deployment
  ever splits the physical databases.
- **Resolver reads catalog directly from `shared/` — rejected** (and
  denied by the matrix + `db-catalog` ban). The `TENANT_DIRECTORY` port
  keeps `shared/` free of catalog imports: `shared/` owns resolution
  policy, `catalog/` owns the read, `CatalogModule` wires them.
- **Middleware per module vs global `forRoutes("*")`** — global chosen;
  resolution is a deployment-wide precondition, not a per-module opt-in.
  `/health` is the only exclusion today; later pre-tenant surfaces
  (auth discovery, platform ops) get their own exclusion or scope.

## Consequences

- **P1-T4 note:** resolution produces *tenant identity only* — no user,
  session, or authn/z concepts (per backlog non-goals). `TenantRecord`
  reads `status` but entitlement checks are a later card (`TenantSetting`
  snapshot path per `02` §4).
- **Domain repositories cannot yet compose arbitrary queries** — the
  driver denylist bars Drizzle operators outside `db-*`/`shared/`; the
  package-helper + shared re-export pattern is the Phase-2 seam to design
  (P1-T6+). The P1-T2 proof read lives in `shared/` for exactly this
  reason.
- **Lint:** `no-restricted-imports` `importNames` + specifier bans close
  the documented AGENTS.md symbol-export gap; self-test fixtures prove
  every denied edge fires through matrix-allowed paths.
- **Env:** `CATALOG_DATABASE_URL` + `BUSINESS_DATABASE_URL` are required
  at boot (fail-fast `zod` validation); `TENANT_*` are optional sources —
  with none set, every request resolves to `TENANT_UNRESOLVED`.
