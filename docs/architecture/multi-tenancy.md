# Multi-Tenancy — resolution → context → executor

<!--
status: explainer
version: 0.2
owner: product owner
class: explainer — how the tenancy mechanism works in code (spec 10 §2);
       normative rules live in spec 02 §4 / 03 §11 / adr/0007, cited
       throughout
depends-on: adr/0007 (placement + conditions), adr/0004 (this design),
            adr/0006 (auth token/secret mechanics), 02 §4 (tenancy
            mechanics), 03 §11 (executor paths), 13 §5 (error envelope)
last-updated: 2026-11-24
landed: P1-T2 — apps/api/src/shared/{db,tenancy}/,
        apps/api/src/catalog/, packages/db/{catalog,business}/src/
        {executor,queries}.ts;
        P1-T4 — the global auth guard + AuthRepository consume the
        context (§9)
-->

P1-T2 turned the structural boundary rules into the request pipeline:
**request → server-side resolution → catalog `tenants` row →
request-scoped `tenant_id` context → tenant-scoped executor → RLS**.
This doc describes what exists; `adr/0004` records why.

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
       └─ TenantContext.run(value, next) — AsyncLocalStorage store
            └─ handler → repository
                 └─ executor.withTenant(tenantId, fn)
                      ├─ BEGIN
                      ├─ SELECT set_config('app.current_tenant_id', $1, true)
                      ├─ fn(tx)          — RLS predicate sees exactly
                      │                    this tenant's rows
                      └─ COMMIT / ROLLBACK — context dies with the tx
```

Catalog/platform reads (the left branch) never set the tenant GUC;
business reads (the right branch) always set it transaction-locally.
Two executor objects, not one executor with a flag — the asymmetry is
type-level and lint-enforced (`adr/0004`).

## 2. Resolution sources (precedence — `adr/0007` isolation tiers)

| Source | Env | Shape | Use |
|---|---|---|---|
| fixed | `TENANT_FIXED_ID` | catalog `tenants.id` — resolved + verified once, then cached | self-hosted single-tenant |
| host-map | `TENANT_HOST_MAP` | JSON `{"host":"slug"}` | deployment-level overrides |
| subdomain | `TENANT_BASE_DOMAIN` | `<slug>.<base>` → slug (minimal parse) | SaaS addressing (F13) |

Every candidate must hit an `active` catalog `tenants` row — anything
else is `TENANT_UNRESOLVED` in the canon envelope (`13 §5`).
Browser-supplied identity (`X-Tenant-*` headers, query/body fields) is
never a source (`00` §3) — the middleware logs such headers as probe
attempts and proceeds with server-side sources only.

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

## 4. The two executors

- **`TENANT_EXECUTOR`** (`shared/db/tenant-executor.ts` →
  `createTenantExecutor` in `@myofficehrm/db-business`):
  `withTenant(tenantId, fn)` opens `db.transaction()`, issues
  `SELECT set_config('app.current_tenant_id', $1, true)` (`SET LOCAL`
  semantics), runs `fn(tx)`, commits/rolls back. Repositories receive
  only this object via DI — never a pool, never a driver.
- **`PLATFORM_EXECUTOR`** (`catalog/platform-executor.ts` →
  `createPlatformExecutor` in `@myofficehrm/db-catalog`): `run(db)` /
  `transaction(tx)` over the catalog schema set, **no tenant context**.
  Never exported by `CatalogModule`, never re-exported through
  `shared/` — the `TENANT_DIRECTORY` port is the only catalog-read seam
  `shared/` knows.

A tenant-scoped executor must never touch catalog tables: catalog rows
are platform-global, and any future policy would silently zero them.
The inverse is banned by `importNames` (`catalog/` cannot name
`TENANT_EXECUTOR`/`BusinessTx`).

## 5. Pool topology — one `pg.Pool` per deployment

`getRuntimePool(url)` (`shared/db/runtime-pool.ts`) is a **URL-keyed
registry**: the canonical one-database deployment points
`CATALOG_DATABASE_URL` and `BUSINESS_DATABASE_URL` at the same database
as `app_runtime` (`NOSUPERUSER NOBYPASSRLS`), so both executors share
ONE `pg.Pool` (`02` §4, `adr/0007`). `RuntimePoolLifecycle` ends every
pool on application shutdown. The raw pool is importable only inside
`shared/` + `catalog/` construction — the `no-restricted-imports`
specifier ban (`**/db/runtime-pool*`) plus `importNames` deny it
everywhere else.

## 6. Where the seams are enforced

| Rule | Mechanism |
|---|---|
| business buckets ↛ drivers / `db-*` packages | element matrix + denylist (`api-boundaries.mjs`) |
| raw pool + factories confined to seams | `importNames` + `**/db/runtime-pool*` specifier ban |
| platform executor unreachable from business code | matrix + `importNames` (incl. `export … from`) |
| `catalog/` never through `withTenant()` | `importNames` on `TENANT_EXECUTOR`/`BusinessTx`/… |
| resolution runs once (no domain re-resolution) | `importNames` on `TenantResolver`/`TENANT_DIRECTORY`/… |
| context is transaction-scoped | executor construction (`set_config(…, true)`) + RLS |
| unresolved → canon 404 envelope | `TenantUnresolvedError` → `CanonExceptionFilter` |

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
  non-leakage between `run()` scopes.
- **DB-gated** (`BUSINESS_DATABASE_URL` + `CATALOG_DATABASE_URL` set —
  the CI `integration` service): wrong-context zero-rows via RLS,
  platform-executor catalog read, pooled-connection GUC leak smoke
  (checkout → `SET LOCAL` → commit → re-checkout sees a clean
  `current_setting`). Same env-gate pattern as the migration-runner
  checks — no parallel fixture path.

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
