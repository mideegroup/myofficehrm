# myOfficeHRM — Technical Architecture

<!--
status: approved
version: 0.21
owner: product owner
depends-on: 00 (all F/D entries), 03 (catalog/business model), adr/0007,
            adr/0008, adr/0010
last-updated: 2027-01-02
-->

## 1. Architecture Principles

- Modular monolith first; explicit module boundaries
- API-first — including the public ESS contract (`13`)
- Strong relational data model (`03`)
- Configuration over hard-coded UI where appropriate (`04`)
- Server-side security (`07`)
- **Shared business DB + PostgreSQL RLS by design** (`00` F6, `adr/0007`) —
  isolation is infrastructural
- Domain events via transactional outbox (`00` D14)
- Automated tests; documentation as part of development

## 2. Technology Stack

**Backend** — **NestJS** (`00` F9): its module/guard/interceptor model maps
directly onto the architecture invariants — tenant context (middleware +
DI-scoped providers), permission guards, audit interceptors, module
boundaries as premium-gating seam (D3). Express was superseded — see `00`
superseded log.

- TypeScript throughout
- REST API + OpenAPI (`@nestjs/swagger` generation, contract-first for `13`)
- Application/service layer → repository/data-access layer → Drizzle →
  PostgreSQL
- Validation via DTO pipes (class-validator)
- AuthN/AuthZ as middleware + guards (`07`)

**ORM** — Drizzle (`00` F10, decided 2026-11-23 — `adr/0003`): one
`drizzle(pool)` over the shared pool; the business path is a
transaction-scoped executor that sets `SET LOCAL app.current_tenant_id`
inside `withTenant()`. Two schema sets: `catalog`, `business` (`03` §11).

**Frontend** — React + TypeScript + Vite + React Router (`00` F11);
Tailwind + Radix design tokens per D11 (`04`); generated OpenAPI client;
i18n.

**Database** — PostgreSQL. Catalog/platform tables + shared business DB —
one physical database is the default-compatible minimum (managed tiers
cap DBs per instance, free tier = 1); separate physical DBs are optional
topology, never required (`03`, `adr/0007`).

**Optional infrastructure** (self-hosted baseline = Postgres only, `14` §1):
Redis/Valkey (cache/queues when present) · S3-compatible storage via
`StorageProvider` (local disk default) · SMTP/provider email · WebSocket/SSE
later.

**Monorepo** — pnpm workspaces + Turborepo (`00` D9): `apps/api`,
`apps/web`, shared `packages/` — `sdk` (module interface + provider
interfaces; **versioned like `13`** — breaking changes are majors),
`contracts` (REST/BFF API types), `types` (domain primitives),
`db/{catalog,business}` (Drizzle schemas + migration-runner library),
`studio-schemas`, `packs/` (e.g. `packs/lk`). Types shared via generated
OpenAPI client — never hand-copied. Mobile app lives in a separate closed
repo (`00` F4).

`apps/api/src/` buckets: `catalog/` (catalog-DB modules only — constructs
the platform executor from `db-catalog`; hosts `accounts/` — global
login, platform sessions, Account MFA/email/recovery, the membership
index, and `select-tenant` orchestration with its business half via a
`shared/` seam) · `shared/` (infra + module
registry + `withTenant()` executor construction) · `platform/` (business-DB
platform services) ·
`studio/` (config layer) · `hrm/` (core HR) · `payroll/` · `bff/` (thin `13`
surface) · future domains as siblings of `hrm/` — boundary rules in
AGENTS.md.

## 3. Logical Architecture

```text
React web / Mobile app / Third-party clients
   |                    |
   v                    v
Platform REST API    ESS/BFF API  (/bff/v1, D13 — module in the same
   |                    |          deployable, separately scalable later)
   +--------+-----------+
            v
Global login (catalog Account → platform session + platform token)
            v  POST /auth/select-tenant (membership + tenant entry policy)
Tenant Resolution (host config | signed tenant token `tid`)
            → `tenant_id` context (+ placement key)
            v
Application / Service Layer   (Nest modules per domain)
            v
Scoped executor (`withTenant`) → TenantDbResolver → cluster pool
            |                      \
            v                       v
     business data           catalog/platform data
     (RLS, tenant_id)        (platform executor — no tenant context)
```

Cross-cutting services (DI-provided, module-consumed):

- Authentication — global Account in catalog (credentials, MFA, platform
  sessions) + tenant entry via the two-step token exchange; tenant
  principals and tenant sessions in business (`00` F7/F8, `adr/0008`)
- Authorization guards (RBAC + field groups — `07`)
- Tenant resolution & context (below)
- Validation, audit logging, notifications
- Entitlement service (below)
- Domain events / outbox dispatcher (below)
- Configuration service (tenant-scoped, cached)
- Observability (request IDs, metrics, `14` §6)

## 4. Tenancy Mechanics

- **Resolution** (`adr/0004` as amended by `adr/0008`): request → tenant
  identity → `Tenant` row (`active`) → `tenant_id` context. Sources:
  `TENANT_FIXED_ID` (self-host), `TENANT_HOST_MAP` (vanity hosts), and —
  on the single-origin hosted tier — the `tid` claim of a verified
  tenant-audience access token minted by `POST /auth/select-tenant` after
  an authoritative membership check (`TenantContextValue.source =
  "token"`). When host and token both resolve they MUST agree, else 401.
  A host-resolved origin therefore also bounds platform-scoped membership
  discovery and `select-tenant` to its tenant — the server never mints a
  tenant token its own resolution check would reject; the neutral hosted
  origin lists every usable membership. Never from browser-supplied IDs
  (`00` §3) — a client may *request* a tenant; only the server resolves it.
- **Route scopes**: routes are tenant-scoped by default (fail closed via
  `context.require()`); `@PlatformScope()` marks the routes that accept
  the platform-audience token without tenant context — login, refresh,
  logout, `mfa/*`, `tenants`, `select-tenant`, `account/*`,
  `password-reset/*`, `invite/accept`. Token audiences `platform` /
  `tenant` are never interchangeable.
- **Placement** (`adr/0010`): `catalog.tenants.isolation_tier` +
  logical `db_cluster_key`; `TENANT_EXECUTOR` is a routing executor
  (`TenantDbResolver` → cluster pool) behind the unchanged
  `TenantExecutor` interface. Connection strings are env-only
  (`BUSINESS_DATABASE_URL` = `default`, optional `BUSINESS_DATABASE_URLS`
  map); an unknown key fails closed. Shared tier: every tenant routes to
  `default` — one shared pool serves every tenant.
- **Two executor paths** (`adr/0007`): repositories receive only a
  tenant-scoped executor — `withTenant(tenantId, fn)` opens a transaction
  and issues `SET LOCAL app.current_tenant_id` (or `set_config(..., true)`)
  inside it. Catalog/platform data uses a separate **platform executor**
  that sets no tenant context — a tenant-scoped executor must never touch
  catalog tables (a policy on any platform table would silently zero its
  rows). The raw pool is never exported to application buckets. Executor
  homes are structural (AGENTS.md): `withTenant()` is constructed/exported
  by `shared/`; the platform executor is constructed in `catalog/` from
  `db-catalog` and never re-exported through `shared/` — business code has
  no import path to it or to a DB driver (lint-enforced driver denylist).
- **RLS enforcement** (`03` §11): every tenant-scoped table carries
  `ENABLE` + `FORCE ROW LEVEL SECURITY`; the runtime app role is
  `NOSUPERUSER NOBYPASSRLS` and is never the migration/owner role.
- **Pool**: one shared pool per configured cluster — the shared tier has
  exactly one (`default`), sizing per `14`; never per-tenant pools on the
  shared tier.
- **Migrations**: catalog + business schemas migrate once per deployment
  on a single shared schema (`03` §11, `14` §3) — expand-contract only;
  instance-wide blast radius. Per-cluster iteration is deferred
  (`adr/0010`) — until it lands the runtime refuses non-`default` keys.
- **Provisioning**: `INSERT tenants` + tenant-scoped seed (system
  principal first, then RBAC, policy, and the invited admin principal) +
  retryable external side effects (`03` §11) — never creates databases.
- **Session liveness across stores**: the guard loads the tenant session
  inside `withTenant()` and checks the platform session (`psid`) through
  the `PLATFORM_SESSION_DIRECTORY` port implemented in `catalog/` — the
  `TENANT_DIRECTORY` pattern; `shared/` never imports the platform
  executor.
- Isolation failure mode narrows to *this* resolution + executor path —
  it is the most audited, most tested code in the system (`08`).

## 5. Backend Modules

Core: Authentication (catalog Accounts + tenant entry) · Tenancy/catalog ·
Users (tenant security principals) · Roles · Permissions ·
Employees · Organisation (entities, departments, positions, grades,
locations, cost centers) · Documents · Leave · Attendance · Payroll
(`15`) · Notifications · Audit · Configuration · Reporting · Workflows ·
Files · Imports · Lookup Data · Integrations/providers

Premium: private packages (`myofficehrm-premium`, `00` D3/D17) — **no `ee/`
folder in the public repo**. The module registry in `shared/` loads
installed modules when entitled; the interface lives in `packages/sdk`
(`00` D3, `12` §4).

## 6. Entitlement Service

Platform primitive (`00` D4), Phase-1–adjacent, not a bolt-on:

- Reads: SaaS → catalog `Entitlement`; self-hosted → signed license token.
- Writes a cached feature snapshot into the tenant-scoped `TenantSetting`
  row in the business DB — request-time checks never touch catalog.
- Consumed by: premium module registration, feature guards, usage-limit
  checks, push-relay authorization, mobile app license (D5).

## 7. Domain Events & Outbox

Transactional outbox (`00` D14): every meaningful state change writes
`OutboxEvent` in the same transaction; an in-process dispatcher drains it now
(queue provider later); feeds notifications, audit enrichment, webhooks,
and the metering pipeline (`14` §4). Cross-module communication flows
through events + public module interfaces — cross-module table reads are a
review violation (`05` §4).

## 8. Time, Locale & Money Foundation

Phase-0 utilities, not per-module improvisation:

- All timestamps `timestamptz`; business dates carry owner timezone
  (Location/LegalEntity.timezone — `03` §10). Attendance/leave/payroll are
  timezone-sensitive by nature.
- Money: integer minor units + `currencyCode` always together —
  `amountMinor`/`currencyCode` (columns `03` §10, wire `13` §5, `00`
  §6 D18); rounding/conversion rules per `15` §1.
- i18n service: translations, date/number/currency formatting, RTL-ready.

## 9. Caching

- Tenant-scoped config cache (definitions are hot reads) with
  invalidation-on-write.
- Capability/entitlement snapshots cached per `TenantSetting`.
- Cache keys always tenant-prefixed — all tenants share one schema and one
  cache, so key-space isolation is mandatory, not hygiene.
- Platform-session liveness (`psid`) is **not cached** by default — a
  revoked platform session must kill every tenant session on the next
  request. A short-TTL cache, if ever added, must state its
  revocation-latency bound in `07` §1.
- Tenant placement (`db_cluster_key`) MAY be cached with a short TTL by
  `TenantDbResolver`; a stale entry can only route to a configured
  cluster, and an unknown key fails closed.

## 10. API Conventions

Platform REST API (admin/config/reporting) and ESS/BFF contract (`13`) share
canon: consistent error envelope · cursor pagination · idempotency keys on
mutations · request IDs · rate-limit headers · server-side authorization on
every protected operation · optimistic concurrency (`rowversion`) on
mutations · OpenAPI documentation. Shared primitive wire
shapes are decided once (`00` §6 D18): `Money` serializes as
`{ "amountMinor": "<int-string>", "currencyCode": "<ISO-4217>" }` —
`13` §5 is the canonical definition, `packages/contracts` enforces it.

### 10.1 Optimistic concurrency — `rowversion` [DECIDED — 2026-12-09]

Silent lost-update is the default failure of naive last-write-wins
PATCHes: two windows edit one record, the second save overwrites the
first, and the audit trail — accurate per write — narrates a history
nobody experienced. The platform contract is an optimistic
precondition, not a lock:

- **Column [DECIDED]:** every mutable domain row carries
  `rowversion bigint NOT NULL DEFAULT 1` — a pure concurrency token
  answering "did this row move since I read it". It is deliberately
  NOT named `version`: config-engine §7's publish counter is
  business traceability (bumps only on publish overwrite), while
  `rowversion` bumps on every write of any kind — including
  metadata-only writes the business counter ignores.
- **Repo-layer bump [DECIDED]:** repo update helpers write
  `rowversion = rowversion + 1` inside every UPDATE — engine-agnostic
  SQL, no triggers or native rowversion types (self-host portability).
  Every mutating write lane bumps it — form saves, imports, bulk ops,
  background/system writes — because the precondition is meaningless
  on a counter callers can skip. A repo update helper that does not
  bump is a review defect.
- **Wire [DECIDED]:** read DTOs project `rowversion` (plus
  `updatedBy` — the canonical audit-tail column on every tenant-scoped
  business row, a composite FK to the writing principal, `03` §10 —
  resolved to the principal's display name for conflict messaging;
  until the tail lands, rows without it omit the field); mutating
  endpoints carry `expectedRowversion` in the request body. The
  write is a conditional UPDATE —
  `UPDATE … AND rowversion = expected` inside the existing
  row-locked transaction — so check-and-write is atomic; zero rows
  → `409 <DOMAIN>_CONCURRENT_MODIFICATION` (404 vs 409 stays
  distinguishable because the row resolves first). The 409 body
  carries `error` plus `current` — the row re-serialized through
  the endpoint's normal read projection, so the conflict payload is
  exactly the shape the client loaded and the merge needs no
  re-fetch round trip. `current` embeds EXACTLY when the caller
  passes the read authorization the endpoint's detail read demands:
  read and write are independent keys, a write-only caller can
  fabricate staleness at zero cost, and an unguarded `current`
  would oracle the content of any addressed row in any visibility
  state — so the write-only caller receives the bare conflict (the
  rejection itself is the write path's own semantics: their save IS
  stale). Interactive editors with valid read authorization receive
  `current`, allowing conflict resolution without an additional
  fetch.
- **Record-type registry [DECIDED — 2026-12-28]:** the platform owns
  the guarded write; a module owns its record. At startup a module
  registers a record type — `<module>.<record>` name, error prefix,
  row-locking read, edit and read authorization, and the endpoint's
  normal read projection — and saves through the platform, which runs
  one transaction in one order: lock and read → authorize → compare
  the version → validate → write. A duplicate name fails startup.
  Platform code never names a module, its tables or its rules, and
  adopting it changes no platform file (an automated check enforces
  both). How-to: `docs/architecture/record-concurrency.md`.
- **`current` is read before the commit and thrown after it
  [DECIDED — 2026-12-28]:** serializing `current` may write a
  sensitive-read audit (`07` §4). The conflict leaves the transaction
  as a value, so that audit commits although the save was refused.
- **`expectedRowversion` is required by default [DECIDED —
  2026-12-28, supersedes the optional rollout posture]:** a save of a
  registered record without the token is a `422` validation error. A
  record type may register it as optional while its clients catch up;
  new record types do not. The Studio menus surface predates the
  registry and keeps its optional token; the web client always sends it,
  including for publish and discard of the shared editing copy.
- **One version may cover child rows [DECIDED — 2026-12-28]:** where a
  record and its child rows are edited as one thing, only the parent's
  `rowversion` is on the wire, every child write bumps it, and both
  save in one transaction. An employee and its addresses are the first
  case (employee-core §10).
- **Hard rejection, no server merge [DECIDED]:** any version move
  rejects the whole save — no per-field server-side merging (the
  config-engine §7.2 posture: simplicity beats merge logic for a
  race that should be rare). Lanes that intentionally bypass the
  precondition — a system write ruled always-wins — declare it
  per-endpoint, never silently.
- **Stale-before-state ordering [DECIDED]:** on every guarded write
  the precondition is checked BEFORE lifecycle/state validation, so
  a record that moved underneath the caller always earns the 409
  envelope with `current` — even when the same move (a first
  publish, a visibility flip, an opened workspace) also made the
  write itself ineligible. A fresh or absent token still hits state
  validation unchanged: receiving `current` must never make an
  invalid retry writable. Authorization (ownership, privilege) still
  precedes the precondition — an unauthorized actor learns nothing
  of the row's state from how it settles.
- **Declared bypass lanes stay honest [DECIDED]:** lanes ruled
  always-wins name themselves per-endpoint in the surface's docs —
  never silently. Studio menu import-apply is the first declared
  lane: applying a bundle is a deliberate declarative overwrite (the
  operator asks for the artifact to become what the bundle says —
  name and content), so it takes no precondition. The bypass is
  one-directional — the lane's WRITES still bump `rowversion` and
  stamp the writer on every row they touch, so a concurrent editing
  session's next save meets the 409 instead of silently overwriting
  what the import landed.
- **Client contract — never lose edits [DECIDED]:** forms hold the
  load-time baseline + draft; a 409 WITHOUT `current` (the caller's
  read authorization is gone — the wire bullet's bare conflict)
  cannot merge: surface the server's rejection plainly, never
  fabricate the fresh side — adapters and retry helpers rethrow the
  original error untouched rather than reading the absent record.
  On a 409 with `current` the embedded record
  IS the fresh side of a three-way merge (baseline/draft/fresh —
  no re-fetch): fields the user dirtied where the server did not
  move auto-apply; fields BOTH sides changed go to a modal naming
  the last writer. The modal offers record-level take-theirs
  (discard the draft, adopt `current`) or keep-mine, which lands
  the auto-merged state and leaves the true conflicts as per-field
  keep-mine/take-theirs — then the save retries with the fresh
  `rowversion`. The merged state is applied BEFORE the modal
  opens; a conflict resolution is never whole-record either/or. The
  baseline REBASES to `current` on every conflict — reverting the
  draft (cancel) restores the current baseline, never the load-time
  record, so a dismissed-then-cancelled edit cannot resurrect stale
  content as a dirty draft already holding the newer token. A
  shared `useConcurrentRecord` primitive (§11) implements the
  loop once for every surface — a host-provided capability modules
  invoke (§14), never reimplement.
- **Linked fields [DECIDED — 2026-12-28]:** a record type may declare
  fields that only make sense together — an amount, its currency and
  its pay frequency. When both users changed anything in the group,
  even different fields, the user picks one whole side; when one user
  did, that user's whole group is kept. A merge never lands a mix.
- **No-merge actions [DECIDED — 2026-12-28]:** an action such as
  approve or lock is a decision about the record as the user saw it.
  On a conflict the client shows the latest record and the user
  repeats the action; it is never merged and never retried
  automatically.
- **Lock is optional, not load-bearing [DECIDED]:** a pessimistic
  edit-lock (config-engine §7.5) may layer on surfaces where wasted
  editing effort matters — it carries NO integrity; `rowversion`
  is the always-on layer and works entirely without it. A record type
  opts in at registration; no save is ever rejected for lacking a
  lock, and imports, jobs and system writes ignore it. Studio menus use
  it too [DECIDED — 2026-12-30]: the editing copy is a shared draft, not
  a lock (config-engine §7.5).
- **Landing order:** the Studio menus surface landed first (its
  direct writes; publish keeps its `STUDIO_EDIT_STALE` guard as well).
  Employees adopted it on 2026-12-28 through the
  record-type registry, token required; the other mutable aggregates
  follow. Endpoints that write a registered record without the check
  declare it in code (`@SkipsRowversionCheck`). Jobs, imports and
  writes that reach a record as a side effect of another domain — a
  leave decision moving an employee to `onLeave` — carry no token and
  still bump it.


### 10.2 Lookup Data APIs [DECIDED — 2027-01-01, D27]

Lookup Data is a tenant-scoped platform capability, not an HRM- or
Studio-owned feature. Public wire shapes live in `packages/contracts` and
are part of the platform OpenAPI surface; the tables and internal
repositories are never module-consumable contracts. Implementation
placement is fixed: `packages/db/business` owns schema, seed constants,
and query primitives; `apps/api/src/shared/lookup-data` owns the internal
validation/resolution implementation consumed by HRM, import, reporting,
and Studio internals; `apps/api/src/platform/lookup-data` owns central
administration and runtime controllers; `apps/web/src/features/admin/lookup-data`
owns the administration UI; and `packages/studio-schemas` carries only
the declarative field grammar for Studio consumption. The dependency
direction is consumer → Lookup Data, never Lookup Data → consumer.

**Runtime picker surface — exactly two endpoints:**

```text
GET /lookup-data/options/:listCode
GET /lookup-data/child-options/:parentListCode
```

Both endpoints require authentication and run through tenant-scoped RLS.
They intentionally do not require `lookup-data:read`, Studio permissions,
consuming-field permissions, form context, module classification, or
caller-specific business rules. The consuming application remains
responsible for deciding whether the caller may see or edit the business
field that uses the options.

Response semantics:

- unknown list in the tenant → `404`;
- inactive or archived list → successful response with empty `items`,
  the list state, and `selectable:false`;
- active list → active, non-archived values ordered by the dense `position`
  ranks `1..count(active)`, then label/id;
- the child endpoint returns `childListCode:null` with empty items when
  no child is configured;
- the dependent path is selectable only when both parent and child lists
  are active/non-archived. An inactive/archived parent never changes the
  child list lifecycle or its independent availability through
  `GET /lookup-data/options/:listCode` with the child code.

These are selection endpoints, not label-resolution APIs for historical,
inactive, or archived values. Stored references resolve through the
shared Lookup Data resolution contract against retained rows (§14.1).

**Central administration surface:**

```text
GET  /lookup-data/lists                         -- state/search/module filters
GET  /lookup-data/modules                       -- distinct tenant module
                                                -- classifications
POST /lookup-data/lists
GET  /lookup-data/lists/:id
PATCH /lookup-data/lists/:id                    -- name, description,
                                                -- module, child list binding
POST /lookup-data/lists/:id/activate
POST /lookup-data/lists/:id/deactivate
POST /lookup-data/lists/:id/archive
POST /lookup-data/lists/:id/restore
GET  /lookup-data/lists/:listId/values
POST /lookup-data/lists/:listId/values
GET  /lookup-data/values/:id
PATCH /lookup-data/values/:id                   -- label, position
POST /lookup-data/values/:id/activate
POST /lookup-data/values/:id/deactivate
POST /lookup-data/values/:id/archive
POST /lookup-data/values/:id/restore
```

Administration uses the normal envelope, pagination, audit, idempotency,
and optimistic-concurrency conventions. List and value record types
register with the §10.1 machinery; mutating endpoints carry
`expectedRowversion`. The permission family is exactly
`lookup-data:read|write|archive|restore` (`03` §3): Active ↔ Inactive =
`lookup-data:write`, → Archived = `lookup-data:archive`, Archived →
Active = `lookup-data:restore`. No purge or hard-delete endpoint or
permission exists.

Administration value reads order by `position ASC NULLS LAST`, then label and
id. The values page carries a `total` for the same list/state/search filters,
independent of cursor and limit; `state=active&limit=1` is therefore the
bounded whole-list active-count read used by administration when it derives
position bounds. Keyset cursors carry the nullable position plus label/id and
must continue correctly both from the last active row into the NULL-position
tail and inside that tail.

Value `position` is nullable. Active values own contiguous dense ranks
`1..count(active)`; inactive and archived values always carry
`position:null`. The dense active-only allocation is a service invariant
serialized on the parent list row, not a database CHECK or partial uniqueness
rule; rank positivity is the only simple database CHECK. Every position write
validates a positive non-null integer in the signed-int4 storage range.

Value creation accepts an optional `position`. For an active value, omission
appends at `count(active)+1`; an explicit rank must lie in the same
`1..count(active)+1` range and inserts at that rank, shifting active siblings
at or after it up by one. An empty list starts at `1`, and exhausting the
signed integer range is a validation failure. Lists and values are always
created Active — an explicit `active:false` on a create is a validation
failure, never a silent coercion, and position is therefore never supplied
onto an inactive row at create time. Deactivation happens only through the
lifecycle actions after creation.

Editing an active value may move it to a rank in `1..count(active)`; the API
closes the vacated rank and shifts the intervening active siblings by one.
Omitting `position` from an edit leaves ordering untouched. Position is not
writable on an inactive or archived value. Deactivating or archiving an
active value writes `position:null` and closes the gap; archiving an already
inactive value causes no rank rewrite. Activating or restoring a value
appends it at `count(active)+1`.

Sibling rewrites are real rowversioned mutations, not hidden side effects:
each shifted row increments rowversion and receives its own audit entry with
the old/new position and a `causedBy` reference to the initiating write. The
initiating create/edit/transition audit records the target row's stored
position change. Creation idempotency fingerprints the logical create request
(including whether a position was explicitly supplied), while replay returns
the existing row's current receipt without repeating shifts; later reordering
must not make that replay conflict.

The web administration values table defaults its state filter to Active and
renders a null position as `—`. It derives position bounds from the bounded
whole-list active-count read above, never from the visible filtered or
paginated slice. Create may prefill `count(active)+1` as a suggestion, but an
untouched or blank suggestion is omitted from the wire body and therefore
appends; only a typed position is an explicit insertion rank, locally bounded
to `1..count(active)+1`. Editing an active value uses the `1..count(active)`
bound. An inactive value editor has no writable position and explains that
activation appends one.

Value-label uniqueness uses the shared tenant-catalog normalization rule
recorded in `03` §8 — the rule mirrored in code by
`normalizeCatalogName`; Lookup Data defines no divergent normalization.
It is forever-unique per list across active, inactive, and archived rows
and is enforced identically on create and rename. A collision returns
stable conflict error `LOOKUP_DATA_VALUE_LABEL_IN_USE`; when the caller
is authorized to read the holder, the error includes the existing value
id, state, label, and rowversion. The UI may offer explicit Activate or
Restore actions — the API never automatically activates or restores the
existing row.

## 11. Frontend Structure

```text
src/
  app/  routes/  layouts/  components/  features/
  services/  hooks/  theme/  config/  i18n/  types/
```

Design tokens (D11) map to `ThemeToken` entities — theme builder changes
tokens, not components (`04` §7).

`services/` owns the api client — canon envelope + `X-Request-Id` + error
mapping (§10/`13` §5), the D7 cookie+CSRF auth flow (`13` §4), and
single-flight session refresh. The transport calls the api same-origin at
`/api` — the serving tier proxies it (`14` §1, `00` §6 D19). Shared
write-path primitives live in `hooks/`: `useConcurrentRecord` owns
§10.1's baseline/draft/fresh merge + conflict modal so every form gets
identical never-lose-edits behavior for a load/save pair;
`useRecordEditor` is the form-level hook over the same engine — merge
by form field, linked fields, no-merge actions — and what new surfaces
use. Module
surfaces invoke the same host-provided capability (§14) rather than
bundling a copy.

## 12. Deployment

Per `14`: docker-compose canonical self-host · SaaS cluster · dedicated
instance — one code path. BFF deploys embedded by default (D13), separable
for SaaS edge scaling.

## 13. Microservice Readiness

Module→table ownership is documented (`03` splits, this doc's module list);
events decouple modules async; the BFF is already a separately deployable
boundary. Services split only on proven need (`00` non-negotiable).

## 14. Module Extension Model [DECIDED — 2026-12-10]

The premium seam (`00` §6 D3/D17/D21) generalizes into ONE extension
contract for every module kind — core, premium, partner, and
customer-developed (self-hosted). Modules consume published packages
and invoke platform capabilities; they never reimplement platform
services.

- **Published artifacts [DECIDED]:** `sdk` (the contract — types,
  provider interfaces, module/capability registration), `ui`
  (primitives), `theme` (tokens), `contracts` (wire shapes). A
  module's shipped code pins these as versioned dependencies —
  never source references into this repo, which would couple it to
  internals far wider than the sdk seam and produce version skew
  against the deployed platform. Publishing these four artifacts is
  a consequence the model commits to — semver discipline lands with
  the first external consumer.
- **Host-provided capabilities [DECIDED]:** the conflict modal and
  `useConcurrentRecord` merge loop, record-lock UI, the App
  Launcher, slide-over sheets, platform workflows — and future
  platform capabilities — are rendered BY the host and invoked or
  slotted through the sdk's client contract. A capability embeds
  platform behavior (merge machine, permission gates, lock state);
  a vendored copy could fork or go stale, so a module never bundles
  one. Invocation is imperative for dialogs/pickers
  (`platform.ui.*`), a declarative component ref for inline
  widgets (e.g. the lock indicator). Compose the published
  primitives for module-local UI; invoke the host for anything
  platform-standard — "publish what modules compose, host what
  modules invoke."
- **One React runtime [DECIDED]:** module UI bundles declare React
  and the sdk client as externals — the shell owns the single
  React runtime; a vendored copy is a build-time defect, not a
  runtime discovery (two-Reacts failure modes look like platform
  bugs). Module-local styling consumes the theme's runtime CSS
  custom properties — no package import needed.
- **Module manifest [DECIDED]:** a module registers id, version,
  `minPlatformVersion`, owned tables, permission keys,
  `recordType`s, nav entries, and the platform capabilities it
  requires — the sdk's module/capability-registration interface
  (D21's named prerequisite). The platform enforces the version
  contract at install/enable; a module built against a newer
  contract than the host runs is refused, never silently degraded.
- **Record-concurrency contract [DECIDED — 2026-12-28]:** what a
  module registers for §10.1 is a framework-independent interface,
  separate from its implementation
  (`apps/api/src/shared/concurrency/contract/`). It imports only
  `contracts` and `types`; the transaction is an opaque handle and the
  caller is a minimal actor (user id + permission check). It moves to
  the `sdk` with its first external consumer (D21), as a file move.
  Until then an external module has no public way to run queries in the
  platform's transaction; any future one keeps RLS and the platform's
  permission checks in force.
- **Module tables [DECIDED]:** module-owned business tables carry a
  module-scoped name prefix and obey every business-table
  invariant — `tenant_id` + RLS + FORCE, `rowversion`, the
  erasure manifest, the grant posture — verified by the same
  coverage/drift/posture checks, so module schema quality is
  structural, not review-dependent.
- **Failure isolation [DECIDED]:** a module that fails to load or
  migrate disables that module — its routes and nav entries vanish
  behind an error boundary — never the platform. A failed module
  migration leaves the platform's own migration set intact.
- **Trust boundary [DECIDED]:** in-process backend modules execute
  with full tenant-DB access — the plugin model, acceptable on
  self-host where the installer chose it; any hosted catalog gates
  module publication behind review/signing.
- **Dogfooding [DECIDED]:** core modules consume the same contract
  surfaces the sdk publishes — the contract cannot rot where the
  platform itself does not use it.

### 14.1 Lookup Data consumption contract [DECIDED — 2027-01-01, D27]

Lookup Data is a shared platform capability core, premium, partner, and
customer-developed modules may consume without importing core-repository
implementation details or reading Lookup Data tables directly. There are
exactly two supported consumption surfaces:

1. **The stable platform REST runtime APIs** — §10.2's
   `GET /lookup-data/options/:listCode` and
   `GET /lookup-data/child-options/:parentListCode`, with wire shapes
   exported from `@myofficehrm/contracts`. These serve module UI,
   out-of-process integrations, and other HTTP consumers.
2. **The framework-independent `LookupDataReader` contract exported from
   `@myofficehrm/sdk`** — the supported in-process backend-module
   service contract. When supplied by the host it is tenant-bound: it
   accepts no tenant id and offers no way to switch tenants.

The SDK shape is small and explicit, conceptually:

```ts
type LookupDataLifecycleState = "active" | "inactive" | "archived";

interface LookupDataValueView {
  id: string;
  listCode: string;
  label: string;
  position: number | null;
  listState: LookupDataLifecycleState;
  valueState: LookupDataLifecycleState;
  selectable: boolean;
}

interface LookupDataValidationFailure {
  id: string;
  reason: "malformed" | "missing" | "wrong-list" | "not-selectable";
}

interface LookupDataReader {
  getOptions(listCode: string): Promise<LookupDataOptionsResult>;
  getChildOptions(
    parentListCode: string,
  ): Promise<LookupDataChildOptionsResult>;
  validateSelectableValues(
    listCode: string,
    ids: readonly string[],
  ): Promise<{
    valid: boolean;
    failures: readonly LookupDataValidationFailure[];
  }>;
  resolveValues(
    ids: readonly string[],
  ): Promise<readonly (LookupDataValueView | null)[]>;
}
```

`resolveValues` preserves input order and returns `null` for a missing
id. Exact exported names are documented in `packages/sdk` and versioned
with that package. List codes are the portable cross-environment binding;
tenant-created value UUIDs are tenant-local and are never rewritten to
match another tenant. The contract imports only published contract/domain
types — never NestJS, Drizzle, `apps/api`, `packages/db/business`,
repository implementations, table names, query builders, transaction
objects, or executor internals. Its surface is read-only: central
list/value administration remains platform-owned through §10.2's
authenticated APIs and UI.

All consuming modules use the shared Lookup Data resolution contract to
interpret stored UUID references and retrieve current labels and
lifecycle/selectability metadata, including inactive and archived values.
Module-specific lookup-label resolution implementations are prohibited.
Core modules consume the same contract through the core implementation;
independently packaged modules will receive an implementation through
the future D22 host. Runtime injection into independently packaged
modules and the broader module loader/capability-registration/publishing
pipeline remain D22 platform work outside Lookup Data.

Access boundaries stay explicit:

- neither the REST APIs nor `LookupDataReader` decide whether a caller
  may access a consuming business field;
- each consuming module owns authentication, permission checks,
  field-level security, and write authorization before exposing or
  accepting lookup-backed values;
- the runtime lookup reader is a data primitive, not an authorization
  bypass;
- Lookup Data never imports or depends on any consuming module, module
  registry, module permission key, or module-specific behavior;
- the optional `module` classification is administration-filter text
  only. Even when it matches a registered module id it creates no
  ownership, entitlement, access, validation, availability, lifecycle,
  or cross-module-use relationship.
