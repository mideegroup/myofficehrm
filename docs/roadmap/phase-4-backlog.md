# Phase-4 Backlog — Configuration & UI Engine

<!--
status: normative
version: 0.9
owner: product owner
class: process — execution-ready task list (spec 09 §11 task template)
depends-on: 00 (decision log — pending-owner items), 09 (§6 phase
            definition, §11 task template),
            spec/modules/config-engine (the build spec — P3-T10),
            spec/modules/workflow-reporting (the Phase-5 build spec —
            P4-T12),
            roadmap/phase-3-backlog (carried deferred cards + card
            format), adr/0007 (deferred conditions)
last-updated: 2026-12-03
-->

Spec `09` §6: "Custom fields/values · form definitions/sections/fields ·
validation · conditional visibility · then layout/menu/dashboard/theme
builders + component registry + `schemaVersion` handling (`04` §9)."

The normative build spec is `docs/spec/modules/config-engine.md`
(P3-T10 — authored per the roadmap §3 spec-one-phase-ahead rule). Cards
reference its section numbers (`spec §N` below) rather than re-deciding
scope here. `09` §6's ordering is sequencing, not preference — custom
fields/values first (the builders consume their machinery), builders
second, registry + lifecycle woven through.

> **Cards describe what is LEFT** — the convention carries over from
> `phase-3-backlog`: each card is drafted from `09` §6 + the module
> spec minus what earlier phases already consumed (job runner +
> `consistency.check` consumer + `consistency_findings` surface, outbox
> dispatcher, ScopeResolver + `resolveCoverage`, ESS surface +
> capabilities machinery, FileObject AV pipeline + upload engine,
> seed/refresh permission path, `lifecycleOps` visibility engine,
> tenant-scoped config cache groundwork `02` §9).
>
> **Card format** (per `09` §11 + the carried convention): Objective /
> Context / Requirements / Acceptance / Evidence-on-completion /
> Non-goals. Evidence blocks land on completion in the awaiting-review
> posture (`feature/*` branch + PR; `development` is PR-only).
>
> **UI convention:** studio builder surfaces are net-new design on the
> shipped design system (`packages/ui`/`packages/theme`, the P2-T1
> chrome + nav-as-data gating); nav entries gate on the `studio:*` keys
> spec §9.1 defines. The resolved-descriptor contract (spec §7.4) is
> the only shape renderers consume — no def-table reads in UI code.

## Inherited gate — carried from Phase 3

Phase-4 cards must not silently decide these. Status per `00` §6 —
provisional items follow the recorded default or stop and raise per
`00` §9.

### `adr/0007` deferred conditions

| Cond | Gate | Where it bites in Phase 4 | Ordering constraint |
|------|------|---------------------------|---------------------|
| 11 | Jobs carry `tenant_id` + re-establish `withTenant()` context | **DISCHARGED in P2-T9** — studio needs no new job types this phase (spec §14: assertions ride `consistency.check`) | none |
| 12 | Scoped row export/delete + crypto-shred | The nine new def tables register `ERASURE_MANIFEST` scope `tenant` in the same change that migrates them; `employees.custom_fields` values ride the host's entry; §4.3's file-refs obligation registers on the manifest's file-refs collection (spec §15) | every schema card updates the manifest in the same change — the coverage test makes it structural |
| 5 | Weekly `pg_policies` drift audit | regression-watch only: the nine new tenant-scoped tables enter `policy-coverage.json` enumeration as they migrate (spec §15) | every card adding a tenant-scoped table updates the baseline in the same change |

### Pending owner (`00` §6)

| ID | Decision | Cards it touches | Blocking? |
|----|----------|------------------|-----------|
| D8 | Self-hosted push relay | none — no push consumer | no — decide before the first push consumer |
| D14 | Eventing — **decided** | studio emits no outbox events this phase (spec §13's recorded ruling — no domain subscriber exists; the Phase-5 webhook card revisits) | no |
| D16 | Docs home | none — recorded decided | no |

### Verification carried (owner action)

- **Merge gating** (`08` §8 — six lanes must gate merges): the
  recorded free-plan exception stands — enforcement is the local
  `pre-push` hook + PR convention until the plan upgrades or the repo
  goes public.

### Spec findings to dispose (config-engine.md §19 — recorded, not edited)

P3-T10 authored six findings against `03`/`13` canon — each is an
**additive expand-contract amendment**; disposition lands with the card
that first needs it (the P2-T12 → P3-T1 precedent):

| # | Finding | Disposition | Owning card |
|---|---------|-------------|-------------|
| F-CONFIG-1 | `03` §7 names config entities without column detail — spec §2 owns it | `03` §7 mirrors at next edit — no amendment required | informational |
| F-CONFIG-2 | `03` §7's provisional `CustomFieldValue` paragraph retires — JSONB-on-host won the eval | `03` §7 amendment replacing the paragraph | P4-T1 |
| F-CONFIG-3 | `employees.custom_fields jsonb NOT NULL DEFAULT '{}'` — the host column | `03` §5 amendment + the migration itself | P4-T1 |
| F-CONFIG-4 | No `LayoutDefinition` — layout is a `TenantSetting` selection | `03` §7 mirrors the posture at next edit | informational |
| F-CONFIG-5 | `13` §1 needs the `GET /bff/v1/forms/{target}` row + `me/profile` `customFields` | additive `13` §1 amendment (the `13` v0.6/v0.7 precedent) | P4-T6/P4-T9 |
| F-CONFIG-6 | `03` §9 group coverage = typed columns; custom values take permission+audit only | `03` §9 mirror note at next edit | informational |

### Phase-3 deferred cards carried (referenced, not re-litigated)

- **D-P2-1** — employee numbering + email identity rules (`sign_in_email`
  open remainder, D20).
- **D-P2-2** — "Ask MiDee AI" placement + execution model (V2).
- **D-P3-3** — approval-gated ESS profile PATCH consumer — the grouped
  self-write mechanism spec §11 names as the gate for grouped custom
  fields.
- **D-P3-5** — the four Phase-4-bound items land as cards HERE per the
  recorded dispositions: addresses hardening (P4-T11), the
  `AddressLookupProvider` seam (ToS review first), localized labels via
  the i18n seam (P4-T11), onboarding/offboarding checklists build —
  gated on `checklists.md` authored (P4-T11's conditional scope).
- **D-P3-1/D-P3-2/D-P3-4** — leave-domain deferrals; untouched by Phase 4.

### Implementation debt carried forward

- **P4-T5 concurrency-test harness** — deterministic interleaving is
  needed for double-publish + revise replay coverage; P4-T8 hits the
  same barrier.
- **P4-T5 HTTP-level smoke pass** — one pass across the studio surfaces
  through the real Nest HTTP stack, complementing the direct controller/
  service integration posture.
- **P4-T5 `prepareTree` migrated-content persistence refactor** —
  mandatory when the first non-identity schema migration ships.
- **P4-T7 export lifecycle fidelity** (PR#84 round-4 review, three
  interacting findings — one fix shape, needs a spec-level posture
  decision first): (a) export sweeps purged field tombstones past the
  sysadmin-only enumeration gate under plain `studio:read`; (b) archived
  atoms export without lifecycle state and revive as ordinary inactive
  fields on import; (c) `validateFormDefinition` may reject bindings to
  inactive atoms even when the atom is in the bundle (unverified) — if
  true, deactivated-field forms are non-promotable by validator design
  and the honest posture (strip-bindings-with-disposition vs export
  warning vs validator import-mode) is a spec amendment, not an
  implementation detail. Fix must reconcile (a)+(b)'s exclusion instinct
  with the bundle self-consistency requirement that motivated round 3.
- **P4-T7 import/publish lock-order inversion** (PR#84 round-4 review):
  import locks version rows ascending (published first) while publish
  locks draft-then-superseded — a genuine deadlock cycle PostgreSQL
  aborts under concurrency. Fix: consistent ordering or a shared
  key-scoped advisory lock across both paths; regression coverage then
  lands under the P4-T5 concurrency harness above.
- **P4-T7 export/import HTTP-level smoke** — the round-trip spec
  exercises services directly; controller query parsing/envelope wiring
  accepted as a gap in round 3 (extends the P4-T5 smoke-pass debt to
  the definitions surface).

- **P4-T8 theme supersession ruling** — the card text's "named kinds
  never supersede" is read with §7.1's sibling language as: a theme publish
  supersedes prior published versions of the SAME logical key (there is one
  current version of that named theme) and never touches differently keyed
  sibling themes, whose coexistence is the tenant library. The schema still
  carries no one-published partial unique because multiple keys coexist.
- **P4-T8 display-override normalization ruling** — a key-matched builtin
  menu override may omit code-owned route/gate fields; omission means inherit
  the code value, while an explicit conflicting value still rejects loudly.
  Route-less builtin items store a null route on their display-only override;
  new tenant links still require a registered route. Theme logo uploader
  provenance is enforced when a reference is introduced or replaced, while an
  unchanged stored reference may be published by a different authorized admin.

---

## Task cards

### P4-T1 — Config schema foundation (spec §15)

**Objective:** the nine def tables (`custom_field_definitions`,
`form_definitions`/`form_sections`/`form_fields`,
`menu_definitions`/`menu_items`, `dashboard_definitions`/
`dashboard_widgets`, `theme_definitions`/`theme_tokens`) + the
`employees.custom_fields` host column + `studio:*` permission seeds land
— migrations + drizzle schema + `policy-coverage.json` +
`ERASURE_MANIFEST` + `seed refresh` path, expand-contract only (`14` §3).

**Context:** spec §15 carries the shaping — `(tenant_id, id)` PKs,
children `CASCADE` to version rows, `form_fields.custom_field_definition`
`RESTRICT`, §2.1's partial uniques (one draft + one published per
`(tenant_id, key)`), `theme_tokens`/`menu_items`/etc. per-parent key
uniques, `schema_version NOT NULL` everywhere, `active` only on
`custom_field_definitions`. F-CONFIG-2/3 dispositions land here (the
finding-owning card). §10 visibility layer on all nine; standard DML
grants (defs are admin content — no append-only). `studio:*` keys per
spec §9.1 via the seed-refresh path; `studio.layout` +
`studio.activeTheme` TenantSetting keys documented (no rows seeded —
built-in defaults, spec §16).

**Requirements:** migrations expand-contract only; seeds idempotent +
re-runnable through `seed refresh`; no service code beyond the schema
package; every new table enumerated in `policy-coverage.json` +
`ERASURE_MANIFEST` in the same change (the coverage tests make it
structural).

**Acceptance:** migrations apply clean on a fresh + populated tenant;
`employees.custom_fields` defaults `{}`; grants + uniques enumerated;
seeded `studio:*` keys present at provisioning + refresh;
`pnpm turbo build typecheck lint` + format gate green.

**Evidence (2026-11-30 — prepared on `feature/p4-config-schema`,
uncommitted pending owner review; the landed SHA fills at merge):**

- **The host column + nine tables** — migrations `0074`–`0084` (one
  table per file, FK order): `0074` `employees.custom_fields jsonb
  NOT NULL DEFAULT '{}'` (F-CONFIG-3 — additive expand-contract, no
  erasure-manifest row: values die with the host); `0075`
  `custom_field_definitions` (the §2.2 ATOM — `active`, NO
  version/status machine; `(tenant_id, target, key_normalized)`
  forever-reserved unique deliberately NOT partial; `key`
  `[a-z][a-z0-9_]{0,63}` lowercase-normalized generated column, the
  `0061` pattern; `type`/`field_group` closed CHECK vocabularies per
  §3.1/§2.2 — reference-gated freezing is service-side per §3.2);
  `0076`–`0078` the form trio; `0079`–`0080` the menu pair;
  `0081`–`0082` the dashboard pair; `0083`–`0084` the theme pair
  (`scheme` + `mode_default` per §2.6's resolved D-th-4). All
  `(tenant_id, id)` composite PKs, RLS + `FORCE` + the canonical
  tenant policy, §10 visibility layer everywhere, `schema_version
  NOT NULL` on every table — children included (§15's uniform
  rule).
- **FK/unique postures (§15 verbatim)** — children → parent version
  row composite CASCADE (`form_sections`/`form_fields`/`menu_items`/
  `dashboard_widgets`/`theme_tokens`); `menu_items.parent_item_id`
  self-FK CASCADE — composite `(tenant_id, menu_definition_id,
  parent_item_id)` so the parent must live in the SAME version row
  (PR #78 review: a cross-version parent would let one version's
  delete cascade silently into another version's items; depth ≤ 2
  is grammar/app-enforced — SQL cannot count depth); `form_fields.custom_field_definition_id` composite
  RESTRICT — the row-local mirror of a custom binding, coupled to
  `binding_kind='custom'` by CHECK (config is never disposable:
  archive works, delete gates); `binding_ref` stays the portable
  registry reference (builtin: `FIELD_BINDINGS[target]` id; custom:
  the def's `key`, resolved at read per §2.3). No FKs for ref-values
  inside `config`/`overrides`/`badge`/`data_config` JSONB blobs.
  Uniques: `(tenant_id, key, version)` per composite kind;
  `(tenant_id, key) WHERE status='draft'` on all four composite
  parents; singleton-publish `(tenant_id, key) WHERE
  status='published'` ONLY on the target-bound kinds
  (forms/menus/dashboards — themes hold a named published library
  per §7.1/§2.6, so `theme_definitions` deliberately lacks it);
  per-parent `key` uniques on all five child kinds
  (`theme_tokens` per-parent `token`).
- **Grants (§15 verbatim)** — standard DML `SELECT, INSERT, UPDATE,
  DELETE` on all nine: defs are admin content, no append-only;
  `superseded` immutability is app-enforced (the audit trail is
  `audit_logs`). **`policy-coverage.json` carries NO diff** — the
  coverage check auto-discovers business tables and asserts the
  RLS/FORCE/policy posture structurally; `grantExceptions` enumerates
  only non-standard postures and all nine are standard. §15's
  "enumeration" discharges through the auto-discovery coverage test,
  same as the P3-T1 standard-DML tables (`leave_types`).
- **`ERASURE_MANIFEST`** — all nine registered scope `tenant` (defs
  are tenant property, not subject data — no subject rules) in
  FK-safe order: `form_fields` first (its RESTRICT edge gates the
  atom's delete), children before parents within each tree. No new
  `via` kinds, no `subjectRelease`/`selfNull` additions (the
  CASCADE self-FK mass-deletes inside the cascade). The manifest
  test's FK-pair invariant list gained the six new edges.
  `employees.custom_fields` rides the host row — §17's file-refs
  note (`logoFileObjectId` token values, `file`/`image` field
  values) has NO collector extension here: the schema-only card has
  no write path for custom values, blobs stay `'{}'`, and the
  collector lands with the values card (P4-T4/T6) that can mint
  them.
- **Seeds** — `studio:{read,write,publish,archive,restore,purge,
  hard-delete}` land in `SEED_PERMISSIONS` verbatim per §9.1;
  tenant-admin + sysadmin hold all seven via the shared
  `SEED_ROLE_PERMISSIONS` map, `manager` unchanged. Zero definition
  rows seeded (§16 — the code-defined builtin default IS the
  no-def surface). `studio.layout`/`studio.activeTheme` are
  documented TenantSetting keys — no rows seeded (absent =
  built-in default).
- **`03` amendments (the recorded F-CONFIG dispositions — the ONLY
  canon edits)** — `03` → v1.12: F-CONFIG-3 (`customFields` in §5's
  Employee column block); F-CONFIG-2 (§7's provisional
  `CustomFieldValue` paragraph replaced with the §4.1 JSONB-on-host
  posture — uniqueness structural, coercion native, values ride the
  host row — and the retired entity name leaves the §7 intro list,
  the staleness the finding itself names).
- **Lanes run (fresh scratch PG18.6 cluster, disposable):**
  - `migrate bootstrap` + `migrate apply` — all 84 migrations apply
    clean on a fresh DB.
  - `migrate coverage` — PASS (all ten new shapes asserted:
    RLS+FORCE + canonical policy each).
  - `migrate drift` — PASS (live posture matches the baseline).
  - `migrate status` — converged, none pending.
  - `migrate isolation` — all assertions pass.
  - `migrate compat` — 14/14 replay PASS (the new tables add no
    contract-affecting shape to the N−1 query set).
  - Populated-tenant lane: scratch DB applied `--upto 73` (the
    `0073` era), seeded a tenant with employee rows, then applied
    `0074`–`0084` clean — pre-existing rows read
    `custom_fields='{}'` (2/2), a post-migration insert without the
    column defaults `'{}'` (3/3).
  - Behavioral proofs on the populated DB: the one-draft partial
    unique rejects a second draft (23505); the RESTRICT edge rejects
    deleting a referenced def; deleting a form version CASCADEs the
    section/field tree to zero; the binding-mirror CHECK rejects a
    builtin row carrying a def id.
  - `pnpm -F @myofficehrm/api seed refresh` on a scratch tenant —
    the 7 `studio:*` keys land on both admin roles, `manager` holds
    none; re-run converges idempotent (permissions/role-permissions
    counts 67/136 stable, same adminUserId — no duplicate admin).
  - `pnpm -F @myofficehrm/db-business test` — manifest coverage +
    FK-order invariants green.
  - `pnpm turbo build typecheck lint` · `pnpm test` · `pnpm
    format:check` — all green.

**Non-goals:** any service/route/UI; grammar implementation (P4-T2);
canon edits beyond the recorded F-CONFIG amendments.

### P4-T2 — `packages/studio-schemas`: grammars + registries + rule algebra (spec §§3, 5, 6.1, 8)

**Objective:** the placeholder package gains its named content — the zod
grammars for every def kind, the §5 predicate algebra (schemas + the
pure evaluator), the §6.1 registry vocabularies, and §8's
`SCHEMA_VERSIONS` + `DECODERS` + `migrateDef` chains at v1.

**Context:** spec §1 names the package's contents; `00` §3 is the
load-bearing rule — a schema that cannot express executable content IS
the boundary. The evaluator is pure TS (no DB, no React) — api write
paths AND web renderers run the same code (spec §5.3). Registry
inventories per spec §6.1: `WIDGET_REGISTRY` (`04` §6/§8's set with
`propSchema`s), `NAV_ROUTE_REGISTRY`, `FIELD_BINDINGS['employee']` (with
the canonical default form, spec §7.3), `FORM_TARGETS`,
`MENU_TARGETS`, `DASHBOARD_TARGETS`, `LAYOUTS`, `SCHEME_NAMES`
(sourced from `packages/theme`, never a second copy), `ICON_SET`,
`PERMITTED_THEME_TOKENS` (spec §2.6's allowlist — D-th-4's resolution).

**Requirements:** every `04` §2 initial field type's value/config/
constraint grammar (spec §3.1 table verbatim); the §5.1 condition
schema (depth ≤3, leaves ≤16, sibling-field refs, cycle detection as a
validator helper) + §5.2 constraint operators; def-kind grammars for
form/menu/dashboard/theme/field including the §2 skeletons;
`migrateDef` is a real chain interface (identity at v1, exercised by a
v0→v1 fixture so the machinery is proven not decorative); zero
executable-content shapes anywhere — the boundary is enforced by what
the schemas omit.

**Acceptance:** every spec §3.1 type + §5 grammar round-trips through
the schemas; the evaluator is deterministic + covered by unit tests
incl. the cycle/depth/leaf caps + every §5.4 exclusion rejecting;
registries export typed vocabularies; `pnpm test` green on the package.

**Evidence (2026-11-30 — prepared on `feature/p4-studio-schemas`,
uncommitted pending owner review; the landed SHA fills at merge):**

- **Public surface** — `packages/studio-schemas/src/index.ts` exports
  the pure modules `primitives`, `field-types`, `conditions`,
  `evaluator`, `registries`, `definitions`, `form-validator`,
  `menu-validator`, `dashboard-validator`, and `versions`. The package build/typecheck/lint
  wiring matches its peer packages; its test script is a real
  `vitest run` runner. Runtime dependencies are only `zod` and
  `@myofficehrm/theme` — no DB/drizzle/React import exists.
- **Type vocabulary** — all 18 §3.1 types are present verbatim with
  per-type value, config, and closed constraint schemas. Currency is
  the D18 structural shape `{amountMinor:<int-string>,currencyCode:<ISO-4217>}`;
  `parseMoney` is deliberately not a dependency — integration is a
  consumer-boundary concern. Boolean `required` is encoded/evaluated
  as “must be true”. Select-family options are closed at 1..200 unique
  normalized keys; file/image MIME and byte vocabularies narrow the
  coded allowlists only.
- **Def grammars** — the atom and composite skeletons, form sections
  and fields (including tighten-only override envelopes and access
  axes), menu items, dashboard widgets, theme tokens, and the four-value
  layout selection are strict zod schemas. `validateFormDefinition`
  packages the publish-gate context checks: sibling-only condition
  references, registry binding resolution, per-type constraint checks,
  and dependency-cycle rejection. `validateMenuDefinition` checks
  same-version parents, cycles, and depth ≤2; both menu and dashboard
  validators accept an injected permission catalog and reject unknown
  `requiredPermission` keys (`permission-unknown`).
- **Rule algebra** — conditions close over `all`/`any`/`not` and
  the ten recorded operators with depth ≤3/leaves ≤16 enforced in
  schema. The pure evaluator implements typed operator semantics,
  topological field-rule evaluation, effective visibility through
  ancestor sections, and constraint evaluation with `today` resolved
  only from an injected `businessDate` — no ambient clock.
- **Registries** — the nine §6.1 widget ids, curated linkable
  authenticated routes, employee field bindings plus the canonical
  default form, exact target/layout/icon/token vocabularies, and
  `SCHEME_NAMES` derived at import time from
  `@myofficehrm/theme/colourmap.json`. Direct person/mirror bindings
  name real `employees` columns; employment/address bindings use
  explicit qualified storage paths because the real schema stores them
  in `employments`/`addresses` rather than invented employee columns.
  System-mirror chains are `writable:false`; identity bindings carry
  the §9 group tag.
- **Version machinery** — `SCHEMA_VERSIONS` pins all five kinds at 1;
  `DECODERS` is keyed by kind/version; `decoderFloor` derives the
  floor; `migrateDef` is a real step-chain interface with a v0→v1
  fixture whose output decodes as v1; newer-than-current rejects through
  exported `SCHEMA_VERSION_UNSUPPORTED`, and below-floor stored rows
  reject through `SCHEMA_VERSION_BELOW_FLOOR`.
- **Tests** — 127/127 passing in five colocated vitest files:
  §3.1 round-trips and wrong-operator negatives, unsafe-regex rejection,
  depth/leaf caps, every typed operator semantic, deterministic
  `today`, cycle rejection, §5.4 exclusion negatives including
  conditional-required/display-only/`type:"custom"`, registry
  consistency, canonical-form binding resolution, menu depth, dashboard
  data-config closure, theme-token validation, migration, floor, and a
  production-source boundary scan for passthrough/catch-all/DB/React/
  ambient-clock violations.

**Non-goals:** DB access, React, api wiring — the package is pure
grammar; consumer impls (widget React components) are P4-T9.

### P4-T3 — `shared/studio/` engine: resolve + validate + descriptors (spec §§4.2, 5.3, 7, 12)

**Objective:** the callable engine every bucket's write/read tx reaches —
`resolveForm`, `resolveMenu`, `resolveDashboard`, `resolveTheme`,
`resolveLayout`, `validateValues`, `evaluateConditions` (DB-facing half:
def loads + host-row reads), the §7.4 resolved-descriptor compiler with
axis filtering, and the `02` §9 tenant-scoped config cache with
invalidation-on-write.

**Context:** the `shared/workflows/` precedent (P3-T4 — `hrm → studio`
is lint-denied; `shared/` is the only legal home for machinery domain
buckets consume). Resolution composes: published def OR the §7.3
builtin default (`source` marked) → atom in-lining → registry
resolution → §6.3 `unresolved` marking → axis filtering (spec §9.2 —
the caller's axes intersect group keys). `validateValues` implements
spec §4.2's five-step order (resolve → visibility → hidden-field 422 →
read-only 422 → §3.1/§5.2 constraint pass → merge) so `hrm`'s employee
PATCH and the ESS patch share one gate.

**Requirements:** descriptors carry `source`, per-field effective
constraints + conditions + registry metadata, `unresolved` marks; axis
filtering happens server-side at resolve (never post-hoc); cache keys
tenant-prefixed; the engine never bypasses `withTenant()`.

**Acceptance:** resolve + validate prove the spec §4.2 order end-to-end
on DB-gated specs (hidden-field and read-only rejects, group-denied
omission, builtin-default fallback, unresolved marking, axis filtering);
double-resolve hits the cache; invalidation lands on def writes.

**Evidence (2026-12-01 — prepared on `feature/p4-studio-engine`,
uncommitted pending owner review; the landed SHA fills at merge):**

- **Callable surface** — `apps/api/src/shared/studio/` mirrors the
  `shared/workflows/` trio: `studio-engine.service.ts`
  (`resolveForm`/`resolveMenu`/`resolveDashboard`/`resolveTheme`/
  `resolveLayout`, `validateValues`, the exported
  `mergeCustomFieldValues` + `evaluateConditions` seams, the
  invalidation hooks P4-T5 calls), `studio.repository.ts` (the
  tx-parameterized def/host seam — every read/write inside
  `withTenant()`, reference liveness in the caller's tx),
  `studio.errors.ts` (the §10.3 canon-envelope surface).
  `packages/db/business/src/studio-queries.ts` is the only drizzle
  composition point for the nine studio tables.
- **Descriptor posture** — published-def-or-builtin composition with
  `source` on every descriptor; atom in-lining; canonical fallback
  for unbound builtins (§2.3); born-filtered axis+group omission;
  §6.3 `unresolved` marks on dangling bindings/routes/components
  and below-floor/newer versions; never a crash, never a silent drop.
- **DB-gated proof** — `apps/api/src/studio.integration.spec.ts`
  31/31 on a real tenant: built-in fallback, atom in-lining + canonical
  fallback, axis/group omission both directions, dangling-binding/
  route/component unresolved marks, newer-version resolve-degrades /
  write-422 split, the §4.2 order end-to-end (hidden-field,
  read-only-field, unbound-field, no-coercion type shape, required,
  archived-department reference liveness, foreign-uploader file
  provenance, group-denied write, host 404), per-key merge semantics,
  defaults-never-materialize, cache double-resolve zero def queries,
  invalidation-on-write re-load, tenant-prefixed cache isolation.
- **Review hardening (PR #80)** — menu key-match merge runs over the
  UNFILTERED code nav with gating as a post-merge filter pass (an
  override for an invisible code item can never leak as a new link;
  tenant gates cannot suppress a relabel); canonical fallback never
  duplicates a configured key; malformed ref/file ids reject typed
  `bad-value-type` before any uuid comparison reaches Postgres;
  §4.3 reference pairs embellish per-request descriptor copies, never
  the cache; cache writes are commit-aware (engine-owned txs write
  after commit, caller-tx compositions read-only) — rollback cannot
  publish phantom descriptors; theme/layout invalidation evicts the
  kind family (both cache under `active`). The api image copies
  `studio-schemas`+`theme` + rewrites the studio-schemas prod export
  (compose build verified).
- **Gates** — `pnpm turbo build typecheck lint` green (45 tasks);
  full vitest lane incl. the new suite; prettier clean.

**Non-goals:** routes/controllers (P4-T7); the value write path on
employee (P4-T6); builder impls.

### P4-T5 — Form definitions: tree + lifecycle + resolved descriptors (spec §§2.1, 2.3, 7, 10)

**Evidence (prepared on `feature/p4-form-defs`, uncommitted pending owner review):** routes — `GET/POST /studio/forms`, `GET/PATCH/DELETE /studio/forms/:id`, `POST /studio/forms/validate`, `POST /studio/forms/:id/{revise,publish,unpublish,archive,restore,purge,unpurge}`; migration `0087` applied on scratch `p4t5_spec`. DB-gated `studio-forms.integration.spec.ts` 8/8: lifecycle round-trip + resolveForm definition/builtin fallback, idempotent replay, dry-run/save 422 unknown-binding atomicity, mid-draft custom-field liveness failure, tighten-only save/publish rejection, concurrent double-publish exactly one `STUDIO_PUBLISH_CONFLICT`, lifecycle/visibility round-trips, and all-verb permission metadata.

### P4-T4 — Custom field defs admin surface + values on employee (spec §§2.2, 3, 4, 10.1)

**Objective:** `studio/` field-def CRUD + lifecycle + the
`customFields` sub-object on `PATCH /employees/:id` — the value
materialization half of `09` §6's "custom fields/values" first.

**Context:** `custom_field_definitions` is the atom posture (spec
§2.1 — no versions; `active` + §10 profile); §3.2's frozen axes
(`key`/`target` immutable; `type`/`field_group` reference-gated);
`key` forever-unique `(tenant_id, target, key)` across visibility
states → `STUDIO_FIELD_KEY_IN_USE`. Value writes ride the employee
PATCH through `shared/studio/`'s `validateValues` — §4.2's per-key
merge, `customFields.<key>` audit granularity, §4.3's ref-liveness +
filer-provenance file gates, §4.4's group+axis composition. Reads:
`GET /employees/:id` gains the axis-filtered `customFields` object.

**Requirements:** the §10.1 field routes verbatim incl. lifecycle
verbs; DELETE gates on zero bindings + zero stored values
(`STUDIO_FIELD_REFERENCED`); the values write path shares
`writeEmployeeFields`' lock + merge posture (no whole-blob rewrite);
grouped values omit-don't-error on reads, audit
`employee.customfield.read` on non-owner grouped reads.

**Acceptance:** the §10.3 vocabulary verbatim on every failure mode
(`STUDIO_FIELD_FROZEN`, `hidden-field`, `read-only-field`,
`group-denied`…); concurrent per-key PATCHes merge; deny matrix on all
verbs; DB-gated specs prove §4.2's order + audit dotted paths.

**Evidence (prepared on `feature/p4-field-defs`, uncommitted pending
owner review):** routes — `GET/POST /studio/fields`,
`GET/PATCH/DELETE /studio/fields/:id`,
`POST /studio/fields/:id/{deactivate,activate,archive,restore,purge,unpurge}`;
employee `PATCH/GET /employees/:id` customFields path; migration 0085
(idempotency key, applied to the local tenant DB; `migrate coverage`
and `migrate drift` PASS). DB-gated counts on the real tenant DB:
`studio.integration.spec.ts` 34/34 (create replay/conflict, forever-key,
reference-gated freeze both directions, hard-delete reference gate,
archived-row edit + sysadmin purged-view semantics);
`studio-fields.integration.spec.ts` 4/4 (real `EmployeeController`
PATCH/GET §4.2 failures, per-key audit + grouped-read audit, concurrent
different-key merged-blob proof, all-verb `/studio/fields` guard deny
matrix); `erase.integration.spec.ts` 7/7 with a file ref held only inside
`employees.custom_fields`. Full gates: `pnpm turbo build typecheck lint`
45/45 tasks PASS; root `pnpm test` 31/31 tasks PASS (api 202 passed /
385 DB-gated skipped without env in the turbo lane).

**Non-goals:** form defs (P4-T5), ESS write surface (P4-T6), builder
entities, the studio web UI (P4-T9).

### P4-T5 — Form definitions: tree + lifecycle + resolved descriptors (spec §§2.3, 7, 10)

**Objective:** `form_definitions` + `form_sections` + `form_fields` —
the composite-def machinery: create → draft → revise → publish →
superseded → unpublish, the draft tree save (one-tx children), and the
`resolve/form` consumer path.

**Context:** spec §7's machine — singleton publish per
`(tenant_id, key)` (key = `FORM_TARGETS` member), the publish tx
(draft→published + incumbent→superseded + `studio.def.published`
audit), the `409 STUDIO_PUBLISH_CONFLICT` race, published-row
immutability, the built-in default when no published def exists.
Publish re-validates against current grammar + registries + field-def
liveness (spec §7.2 — a def can't publish dangling). Form fields bind
`builtin` (FIELD_BINDINGS) or `custom` (field keys) refs per §2.3 —
tighten-only overrides.

**Requirements:** the §10.1 form routes verbatim incl. `/revise`,
`/publish`, `/unpublish`, `/validate` (dry-run); content saves replace
the child tree in one tx; the resolved descriptor matches spec §7.4's
shape; lifecycle verbs honor §7.1's published-row rule (unpublish
before archive).

**Acceptance:** the full lifecycle round-trips DB-gated — draft →
publish → revise → publish (supersession atomic), unpublish → builtin
fallback resolved `source:'builtin'`, concurrent publish → one 409,
grammar-invalid draft → publish-time 422 not runtime drift.

**Evidence (on completion):** route list + spec counts.

**Non-goals:** menu/dashboard/theme kinds (P4-T8 — they ride the same
machinery once it's proven); ESS rows; the builder UI.

### P4-T6 — Validation + conditional-visibility consumers: employee PATCH + ESS profile (spec §§4.2, 5.3, 11)

**Objective:** the rule grammar goes live on real write paths — admin
employee PATCH + `PATCH /bff/v1/me/profile` `customFields` — plus the
ESS descriptor + payload rows (F-CONFIG-5's disposition card).

**Context:** spec §5.3's authority split — server re-evaluates
everything, the client runs the same `studio-schemas` evaluator for
live UX. ESS rows per spec §11 verbatim: `GET /bff/v1/forms/{target}`
(axis-filtered descriptor), `me/profile` `customFields` read + patch
(`self`-writable ungrouped only — grouped self-writes await the
D-P3-3 approval consumer). `13` §1 amendment lands here per the
leave.md precedent (additive under `13` §2).

**Requirements:** §4.2's order verbatim on both surfaces; per-field
`422` details on hidden/read-only/unbound/group-denied; own-axis
binding server-side (a foreign employee's `customFields` is
unreachable); `capabilities` honest — no new module flag (spec §11).

**Acceptance:** deny matrix e2e — self writes self-axis fields, rejects
admin/manager/permission axes + grouped fields + hidden/read-only;
`bff.integration.spec.ts` extended on the real stack; `13` §1 rows land
with the implementation per F-CONFIG-5.

**Evidence (prepared on `feature/p4-ess-custom-fields`, uncommitted
pending owner review):** routes/surfaces — `GET /bff/v1/forms/{target}`
born-filtered self-axis descriptor, `GET /bff/v1/me/profile`
axis/group-filtered `customFields`, `PATCH /bff/v1/me/profile`
`customFields` through the same §4.2 `validateValues` gate as admin
employee PATCH. `13` diff: v0.8 → v0.9, §1 gains config-engine §11's
three rows verbatim (`GET /bff/v1/forms/{target}`, `me/profile`
`customFields` read, `PATCH me/profile` `customFields`); config-engine
v0.2 → v0.3 records F-CONFIG-5 landed. Real-stack
`bff.integration.spec.ts` 13/13: descriptor absence (not hidden-marking)
for admin/manager/permission/grouped definitions; self-axis write
success + per-key merge/null clear/concurrent different-key merge;
per-field 422 matrix (`group-denied` for admin/manager/permission and
grouped fields, `hidden-field`, `read-only-field`, `unbound-field`,
`bad-value-type`); foreign `employeeId`/`subjectEmployeeId` inputs reject
without writes; stored grouped/admin-only keys omit from the profile;
own-record reads write no `employee.customfield.read`; write audit uses
`customFields.<key>` dotted paths.

**Non-goals:** grouped self-writes (the approval consumer is its own
card), the admin employee-form UI (P4-T9).

### P4-T7 — Studio admin REST + registry surface (spec §10)

**Objective:** the `/studio/*` route family complete + coherent —
whatever T4/T5/T8 didn't already mount: the shared verb set
(conventions, envelope, cursor, `Idempotency-Key`, error mapping),
`GET /studio/registry` (the builder palette), `GET /studio/resolve/*`
admin read surface, `GET/PUT /studio/layout`, and the
`studio.definitions` export/import routes (spec §8.3).

**Context:** spec §10.1–10.3 verbatim; the `02` §10 conventions; the
canon envelope + `X-Request-Id`; `Idempotency-Key` replay posture on
row-minting mutations (the `leave_requests`/`employee_documents`
precedent — partial uniques + `STUDIO_IDEMPOTENCY_CONFLICT`).
Export/import per spec §8.3: published-only export bundle
(`formatVersion`), dry-run vs apply import, drafts-only landing,
key-stable cross-env identity.

**Requirements:** every §10.1/§10.2 route mounted + authorized per
§9.1; export bundle shape verbatim; import validates + migrates +
lands drafts only (`STUDIO_IMPORT_INVALID`/`SCHEMA_VERSION_UNSUPPORTED`
verbatim); no route writes TenantSetting keys outside the two named
ones.

**Acceptance:** the full §10.3 vocabulary exercised; export → import
round-trip on a second tenant produces identical drafts (dry-run
reports actions; apply lands drafts, published untouched);
idempotency replay + foreign-reuse 409 proven.

**Evidence (prepared on `feature/p4-studio-surface`, uncommitted pending
owner review):** routes — `GET /studio/registry`; `GET
/studio/resolve/form?target=employee&surface=admin`; `GET
/studio/resolve/menu`; `GET /studio/resolve/dashboard?key=home`; `GET
/studio/resolve/theme`; `GET /studio/resolve/layout`; `GET/PUT
/studio/layout`; `GET /studio/definitions/export?kinds=`; `POST
/studio/definitions/import`. Migration `0088` adds the append-only
`studio_import_operations` receipt table (RLS/FORCE + tenant policy,
`SELECT,INSERT` grant exception, erasure-manifest registered) because one
import apply mints a variable-size draft set no single def row can key.
DB-gated `apps/api/src/studio-surface.integration.spec.ts` 6/6 on the real
tenant DB: permission metadata for every new verb; registry projection +
closed query validation + `layout-unknown`; builtin-vs-set layout source
round trip; two-tenant export→dry-run→apply→replay/foreign-reuse round
trip; malformed-envelope and newer-per-def-schema behavior; lifecycle-safe
in-place replacement (live/archived/purged across all four composite
kinds), nested-menu FK linkage, the every-module positive matrix, and the
grammar negative matrix; registry
vocabulary sweep (`icon-unknown`, `unknown-route`, `permission-unknown`,
`module-unknown`, `unknown-component`, `scheme-unknown`, `token-unknown`,
`token-not-permitted`). `migrate coverage` PASS and `migrate drift` PASS
after applying `0088` locally.

Recorded dry-run transcript (actual run, target tenant already carrying a
published `employee` v1 — the imported form therefore lands draft v2 while
published v1 stays untouched):

```json
{"mode":"dry-run","defs":[{"kind":"field","key":"fav_colour","action":"create","migrated":false,"errors":[],"applied":false},{"kind":"form","key":"employee","action":"create-draft","migrated":false,"errors":[],"applied":false,"version":2},{"kind":"menu","key":"main-nav","action":"create-draft","migrated":false,"errors":[],"applied":false,"version":1},{"kind":"dashboard","key":"home","action":"create-draft","migrated":false,"errors":[],"applied":false,"version":1},{"kind":"theme","key":"acme","action":"create-draft","migrated":false,"errors":[],"applied":false,"version":1}]}
```

Disposition decisions recorded: field atoms use the existing kind key
`field` and the atom key grammar (`[a-z][a-z0-9_]`); live atoms export as
unversioned library rows notwithstanding the composite-authored
`publishedAt` envelope field (`createdAt` is reported); an exact same
`(target,key,config)` atom merge is a no-op, while any material collision
is a per-def `STUDIO_FIELD_KEY_IN_USE` import error rather than overwrite.
`logoFileObjectId` is tenant-local file state: export strips it and import
rejects it as non-portable (`token-not-permitted`). Audit actions use §13's
normative vocabulary verbatim — `studio.layout.changed` on the setting
write, `studio.definitions.imported` per applied def, and
`studio.definitions.exported` once per export egress (kinds + def count in
payload); review round 1 renamed the card prompt's `layout.updated` /
`def.imported` spellings onto the spec contract before any consumer could
depend on them. Review round 2 (verify-and-apply) corrected three
confirmed defects: import replacement no longer physically deletes draft
rows — hard delete is the only physical-removal path (spec 03 §10) and is
gated, so replacement now edits in place (children swapped inside the
surviving parent row; version and visibility untouched), with purged
drafts rejected per-def as `lifecycle-frozen` since frozen rows accept
no writes at all; import validation is grammar-equivalent by construction
— portable content hydrates into the canonical studio-schemas row shapes
and validates through the same zod grammars plus canonical cross-item
validators rather than a hand-rolled copy that had diverged (closed
composite target keys, scalar bounds, the fieldGroup enum whose violation
previously escaped as a transaction-level database-constraint 500, and
the dashboard `requiredModule` check that tested array indices with
`in` and admitted a non-grammar `custom:*` escape — both directions
fixed by the closed `z.enum(ESS_MODULES)`). Nested menu items now
insert with validation-minted ids as their real row ids, so the
self-referencing parent FK always links (previously a dangling uuid
would have violated the FK on any non-root item — a latent defect the
flat fixture never exercised). Menu `icon: null` normalizes to absent
(the one nullable-column/optional-grammar mismatch). Installed-permission
membership is runtime tenant state, checked as an indexed overlay on raw
items so an invalid sibling field can never mask it; static registry
vocabulary rides the canonical zod grammars through the existing
path-segment code mapping. `purgeStudioData`'s exclusion of the
append-only receipt table is grant-forced (no DELETE for `app_runtime`,
mirroring the audit chain) and now documented in place. The web chrome
session-paint consumer
seam remains a consumer-card question; no non-admin resolve route was
invented here. `STUDIO_THEME_NOT_PUBLISHED` remains T8's apply-verb
vocabulary and is not fake-exercised on this surface.

**Non-goals:** builder UIs (P4-T9), consistency assertions (P4-T10).

### P4-T8 — Builders: layout + menu + dashboard + theme (spec §§2.4–2.7, 6)

**Objective:** the four builder entity sets on the T5 machinery —
`menu_*`, `dashboard_*`, `theme_*` tables already migrated (P4-T1);
this card lands their write/read/resolve surfaces + the `04` §4 layout
selection (`studio.layout` TenantSetting) + `studio.activeTheme` apply.

**Context:** menu items reference `NAV_ROUTE_REGISTRY` + the gate axes
(spec §2.4 — never free paths, `required_permission` narrows never
widens); dashboard widgets reference `WIDGET_REGISTRY` with
`propSchema`-validated `data_config` + bounded grid (spec §2.5); theme
defs carry `scheme` + `mode_default` + `PERMITTED_THEME_TOKENS`
overrides only (spec §2.6 — D-th-4 resolved: name + permitted
overrides, no freeform colour); themes are named defs — publish never
supersedes siblings, `studio.activeTheme` applies (spec §7.1).

**Requirements:** each kind rides the composite skeleton + lifecycle
verbs; resolve descriptors per §7.4 (`resolve/menu` merges over
`config/nav.ts`, `resolve/dashboard?key=home`, `resolve/theme` →
applied tokens, `resolve/layout` → selection or built-in); every
registry reference membership-checked at write; `STUDIO_THEME_NOT_PUBLISHED`
on apply of unpublished.

**Acceptance:** all four kinds round-trip the lifecycle; menu merge
produces the gated descriptor; dashboard `data_config` rejects
non-propSchema content; theme tokens reject non-allowlisted tokens +
unpaired colour keys; dangling `studio.activeTheme` falls back +
flags.

**Evidence (prepared on `feature/p4-builders`, uncommitted pending owner
review):** routes — full §10 verb sets under `/studio/menus`,
`/studio/dashboards`, and `/studio/themes` (create/list/get/patch-tree/
revise/publish/unpublish/validate/archive/restore/purge/unpurge/hard
DELETE) plus `POST /studio/themes/:id/apply`; migrations `0089`/`0090`
applied locally. DB-gated `studio-builders.integration.spec.ts` 11/11 — menu
create→patch→publish→revise→publish→unpublish with builtin fallback,
display-only merge proof + re-gate 422; dashboard lifecycle plus
registry/grid/propSchema accepts and rejects; theme validation taxonomy,
two published sibling keys coexisting, same-key supersession, unpublished
apply `STUDIO_THEME_NOT_PUBLISHED`, apply→`studio.activeTheme`→resolved
tokens, dangling-setting fallback mark, §4.3 logo provenance/MIME
accepts and rejects, omitted display-override gates inherited from code,
route-less builtin display overrides, publisher handoff of unchanged logos,
archive→purge/unpurge visibility lifecycle, purged-view sysadmin gating,
create/revise idempotent replay/conflict; all-verb permission metadata on
the three controllers. Cross-module legs prove published theme-logo references
block employee-document file hard deletion (including uppercase UUID spellings),
publication/deletion serialization on the logo FileObject row, and import
normalization of route-less builtin menu overrides through publish. Migration coverage
and drift PASS.

**Non-goals:** the builder UIs + runtime consumption (P4-T9), external
URLs / freeform colour / multi-dashboard (§18 deferrals).

### P4-T9 — Web surfaces: studio UIs + consumers (spec §§7.4, 10.2, 11, 12)

**Objective:** `apps/web` — the studio builder surfaces (fields, form
builder, menu, dashboard, theme, layout) + the consumer mounts
(employee form on the resolved descriptor, ESS profile custom fields,
nav merge, dashboard render, theme application, layout selection) on
`packages/ui`/tokens + the nav-as-data gating.

**Context:** descriptors are the only render input (spec §7.4);
`17` §6's mechanism — theme application is token writes only
(`applyTheme`-style), the pre-paint rule is the client-cached last-known
+ immediate correction (spec §10.2's recorded posture — no pre-auth
config surface); menu merge drops items whose permission/module gates
fail (`visibleNavGroups` precedent); the widget components are
code-side impls of `WIDGET_REGISTRY` entries (the registry's React
half); ESS profile renders `self`-axis custom fields from
`GET /bff/v1/forms/employee-profile`-equivalent (the §11 row) +
`me/profile` `customFields`.

**Requirements:** `RequireGate` on `studio:*` nav entries (`00` §3 —
routes refuse, not just hide); builders write through the §10.1 routes
only (the draft-tree PATCH shape verbatim); every descriptor
`unresolved` mark renders skip+warn (spec §6.3); `VALIDATION_FAILED`
details map to fields; i18n scaffold carries every string; e2e legs
for the admin field→form→publish→render arc + ESS custom-field
read/write + theme apply.

**Acceptance:** the e2e lane proves: field def → form bind → publish →
employee form renders it → value write/read; menu item publishes →
nav gains it (gated); theme def → apply → tokens move; dashboard
widgets render or skip+warn per resolution; ESS descriptor + values
round-trip.

**Evidence (completed 2026-12-02):** full Playwright lane 36/36; the six
`studio-surfaces.spec.ts` legs prove the field → bind → publish → render →
write/read arc, live visibility/read-only behavior + hidden-write 422, menu
publication + permission-gated absence, theme apply token movement +
dangling fallback, unresolved dashboard widget skip+warn, ESS self-axis
custom-field round-trip, and JSON-builder inline validation details.
Screenshot set in `docs/roadmap/evidence/p4-t9/`:
`dashboard-menu-theme.png`, `employee-descriptor.png`, `ess-profile.png`,
`studio-validation.png`, `theme-fallback.png`. Gates: turbo
build/typecheck/lint 45/45, root test tasks 31/31, `pnpm format:check`
PASS.

**Evidence amendment (review round, 2026-12-02):** the PR-review round
(21 comments) fixed the §9.1 posture break — `/studio/resolve/*` is
authenticated-only and per-caller born-filtering is the protection
(integration-test proven) — plus twenty consumer defects: nav children
reachability across sidebar/palette/top-nav, strict create-body
conformance, PATCH-shaped editor projection round-trips, read-only
employment mirrors (their write path is §3.2 lifecycle events — a form
lifecycle-event editor is recorded as a deferral), address upsert routing
with partial-failure reporting, visibility-aware submission + form-level
error summaries, builtin inputs to ESS evaluation, guarded navigation on
the top-nav/user-menu, revise on superseded, access-axis/ungrouped/
choice-option field creation, currency/datetime/number wire formats,
server-side employee search + cursor load-more, separate user-vs-theme
mode keys, and real shell consumers for the layout/typography theme
tokens (logo rendering through the file pipeline is an open question —
the meaningless CSS-variable write was dropped). Regression e2e legs:
menu/dashboard create buttons, detail round-trip save, hidden-field
submission behavior, strengthened member-resolution proof.

**Evidence amendment (review round 2, 2026-12-02):** the second round
(8 comments) hardened partial-save integrity and the cache posture.
Rejected employee edits survive partial saves — failed writes re-seed as
draft overrides over the reloaded baseline (the writeOwnership regression
tests pin the key mapping). Address upserts are sparse end-to-end: the
client sends only edited keys and the api requires line1 only on insert,
so a stale form can no longer undo a concurrent administrator's save of
untouched fields. Definition lists forward the pagination cursor; the
ESS evaluator receives builtin field types next to values; the pre-paint
script resolves the tenant modeDefault key; the studio descriptor cache
is LRU-bounded at 512 entries (caller-axis-keyed growth was a memory-
exhaustion surface); the member-resolution integration test activates
its fixture theme and asserts axis-correct form contents; the
menu/dashboard round-trip e2e leg moved to the empty beta tenant with
seeded items, mutating content before save so the PATCH round-trip is
proven positive; and the nav-pattern table/suite locators caught up
with the flattened-children chrome.

**Non-goals:** visual drag-drop workflow designer (`12` §3 premium),
marketplace components, per-user themes.

### P4-T10 — Lifecycle hardening: schemaVersion machinery + consistency lane + export/import polish (spec §§8, 14)

**Objective:** prove the `04` §9 contract under real drift — the
`consistency.check` studio lane (spec §14's eight assertion classes),
a v0→v1 grammar fixture exercising `migrateDef` + floor/floor-below
degradation (spec §8.1–8.2), and export/import edge coverage
(down-versioned bundles, newer-version rejects).

**Context:** spec §14's S1–S8 table verbatim — decode failure,
dangling registry refs, one-published invariant, orphaned values,
value-vs-def conformance, dangling settings, below-floor defs,
file-ref liveness; findings journal to `consistency_findings` +
`consistency:read` (the P3-T6 machinery — no new surface). The §8.4
degradation matrix is the consumer-side assertion set.

**Requirements:** each assertion class lands + resolves-by-absence;
the grammar fixture proves migrate-on-publish end-to-end (a def
stored @v0 publishes @v1, `schema-upgraded` audited);
`SCHEMA_VERSION_UNSUPPORTED` on newer bundles; no eager upgrade sweep
(spec §8.2's recorded deferral).

**Acceptance:** planted drift surfaces as findings (never silent);
double-run resolves; the degraded-render paths are e2e-visible where
the surface exists.

**Evidence (prepared on `feature/p4-studio-hardening`, uncommitted pending
owner review):** migration `0091` applied locally — the
`consistency_findings.severity` CHECK now admits `error` and nothing else
relaxes: the studio tables keep their strict `schema_version > 0` guards, and
the spec plants synthetic v0 fixtures through database-wide constraint
drop/restore (the S3 unique-index pattern — drop before planting, afterEach
deletes remaining v0 rows child-first and conditionally re-adds, verified
strict in the live DB after the run). Production invariants never relax for
test machinery. Migration coverage/status/drift PASS. `apps/api/src/studio-consistency.integration.spec.ts` is 6/6 on
the real loopback tenant DB: (1) planted S1–S8 drift produces 18 open rows
(S1×2, S2×6, S3×1, S4×3, S5×1, S6×2, S7×1, S8×2), exact kinds/severities/
fingerprints/details, then repair + rerun resolves the fixed rows by absence;
(2) a synthetic v0 form publishes at v1, parent+section+field rows normalize
to schemaVersion 1, `migrateDef` is invoked, and
`studio.def.schema-upgraded` audits `{fromSchemaVersion:0,toSchemaVersion:1}`;
(3) a synthetic v0 menu proves the same composite normalization for item rows;
(4) a newer-than-current definition marks tolerant at resolve and rejects
write/publish with `SCHEMA_VERSION_UNSUPPORTED`; (5) §8.4 proves below-floor
"upgrade-required", dangling builtin/custom bindings, unknown dashboard
components, dangling `studio.layout`/`studio.activeTheme` fallbacks, and
removed-option raw-key tolerance without crashes; (6) shrunken selects keep
the authoritative current option vocabulary. The real
`StudioDefinitionsController.import` route spec proves a schemaVersion-0
bundle member migrates/applies/persists at v1 while a schemaVersion-99 member
fails per-def with `SCHEMA_VERSION_UNSUPPORTED` without rejecting the bundle.
No eager-upgrade/backfill sweep was added.

Review-round dispositions: (1) the two `studio-builders` menu failures the
first verification sweep surfaced were proven pre-existing on the
`development` tip — rerun in isolation with zero card code, same failures —
not a T10 regression. Forensic root cause: the expectations were written in
P4-T8 review hardening when the builtin `employee` nav item was route-less;
P4-T9 (`d6405d7`) gave it route `employees`, so the merge ruling (routes
stay code-owned) now correctly resolves/stores the inherited route. The stale
spec was corrected to the current nav reality — resolved/stored
`employee.routeId = "employees"` — and the route-less null proof moved onto
payroll through both write and import paths; `studio-builders` is 12/12.
(2) the schema-version CHECK relaxation was reverted per review: test
convenience never ships as a production-invariant relaxation.

Findings-journal transcript (one captured row per assertion class; ids are
scratch-tenant fixture ids):

```text
S1 error   studio.def.decode
           fingerprint=studio.def.decode:theme:2a505b6f-daae-4ae8-bcf9-c9688a079d65
           detail={"key":"drift-theme","issue":{"path":"scheme","message":"scheme must be a theme colourmap member","issueCount":1},"defKind":"theme","assertion":"S1","schemaVersion":1}
S2 warning studio.def.registry-reference
           fingerprint=studio.def.registry-reference:menu:main-nav:route_id:no-such-route:drift-link
           detail={"key":"main-nav","reason":"unknown-registry-member","defKind":"menu","itemKey":"drift-link","assertion":"S2","reference":"no-such-route","referenceKind":"route_id"}
S3 error   studio.def.single-published
           fingerprint=studio.def.single-published:form:employee
           detail={"key":"employee","defKind":"form","assertion":"S3","publishedCount":2,"definitionIds":["781fc25f-ab98-419b-875f-4107c23e7b7d","4f35c174-c52a-44e3-888c-30fec0078201"]}
S4 warning studio.custom-field.orphaned-value
           fingerprint=studio.custom-field.orphaned-value:ebf0b670-2175-48b2-863e-36825fff7bab:purged_value
           detail={"key":"purged_value","assertion":"S4","orphanClass":"purged-definition","definitionState":"purged"}
S5 warning studio.custom-field.value-drift
           fingerprint=studio.custom-field.value-drift:ebf0b670-2175-48b2-863e-36825fff7bab:select_value
           detail={"key":"select_value","type":"select","assertion":"S5","violations":[{"code":"option-unknown","message":"value names an option outside the field config"}]}
S6 warning studio.setting.dangling
           fingerprint=studio.setting.dangling:studio.layout
           detail={"value":"no-such-layout","expected":"LAYOUTS member","assertion":"S6","settingKey":"studio.layout"}
S7 error   studio.def.below-floor
           fingerprint=studio.def.below-floor:field:95fa609e-0b02-4e61-b551-758dce825796
           detail={"key":"below_floor","floor":1,"defKind":"field","assertion":"S7","schemaVersion":0}
S8 warning studio.custom-field.file-reference
           fingerprint=studio.custom-field.file-reference:ebf0b670-2175-48b2-863e-36825fff7bab:deleted_file_value
           detail={"key":"deleted_file_value","assertion":"S8","fileState":"deleted","fileStatus":null}
```

S4's implementation distinguishes `archived-definition`,
`purged-definition`, and `hard-deleted-definition`; the purged class is a
strict refinement of the card's archived-vs-hard-deleted repair semantics, not
a new assertion class. S8 coverage includes both `quarantined` (non-clean)
and absent/deleted FileObject references. The v0 rows are explicitly synthetic
machinery fixtures, matching P4-T2's posture.

**Non-goals:** new sweep job types, canon edits, backfill machinery
beyond the migrate chain.

### P4-T11 — Carried D-P3-5 items: addresses hardening + localized labels + checklists (conditional)

**Objective:** land the Phase-4-bound D-P3-5 dispositions —
(a) `addresses` required-fields hardening + ISO-3166 country/state
catalog reference tables; (b) localized labels via `02` §8's i18n seam
+ `TenantSetting` overrides (rides this phase's settings machinery);
(c) the onboarding/offboarding checklist build **gated on
`checklists.md` authored** (the roadmap §3 companion — its own
scheduled card; if it isn't normative when this card starts, the card
splits and the checklist scope returns to the backlog).

**Context:** D-P3-5's recorded dispositions (phase-3-backlog): the
four nullable address fields → required (backfill-aware
expand-contract); countries + states/provinces as catalog-schema
reference tables value-ref'd per `03` §12; localities/postal stay
free-text; `AddressLookupProvider` needs the Places ToS review BEFORE
any impl (Nominatim = the self-hostable impl; `none` = manual entry —
always available); labels are locale-keyed resources + tenant
overrides, never bespoke schema.

**Requirements:** expand-contract migrations only; catalog reference
tables by-value (no cross-domain FK); the checklist primitive lands
ONLY under an authored `checklists.md` — template-seeded items,
lifecycle-event triggers, `WorkflowTask`-distinct (the `06` §1
parallel-systems rule).

**Acceptance:** addresses harden without breaking existing rows
(backfill + interim nullable window); the provider seam ships `none`
only pending ToS; checklists land per their spec when authored.

**Evidence (prepared on `feature/p4-carried-items`, uncommitted pending
owner review):** migrations `0092_business_iso3166_reference`,
`0093_business_addresses_required_expand`, and
`0094_business_addresses_required_shape`. Item (a) disposition —
**landed with the `03` §1 replication interpretation**: ISO-3166-1/-2
rows are platform-global reference catalogs replicated into the
business schema (`business.iso_countries`, `business.iso_subdivisions`),
not catalog-schema runtime dependencies; address columns remain text
value refs and no FK rows exist. `app_runtime` receives SELECT only and
the tables carry reviewed RLS exemptions + erasure exemptions because
they are immutable shared reference data. Migration `0093` first
normalizes only rows already carrying all four values (trim + ISO
upper-case; nothing is fabricated), then adds the first `NOT VALID`
required-fields predicate. Migration `0094` makes that predicate
rolling-deploy-safe instead of merely new-writer-correct: `shape_version`
defaults to `1` so an N−1 binary keeps its exact sparse INSERT surface,
while current writers stamp `2` and the `NOT VALID` predicate requires
non-empty `city`/`state`/`postal_code`/`country` on that hardened shape.
Legacy NULL rows therefore survive reads and the migration, old writers
do not break during rollout, new application writes cannot regress a
shape-2 row, and the columns deliberately remain nullable until a later
contraction can prove convergence. Service/hire/import write paths
validate the effective merged row and value-check `country` as
ISO-3166-1 alpha-2 plus `state` as an ISO-3166-2 code under that
country. Countries without real ISO-3166-2 subdivisions do not dead-end:
the subdivision check engages only when non-synthetic catalog rows exist
for the country, otherwise the required `state` remains non-empty
free-text. Sparse updates to an already-complete row may omit untouched
fields. The DB-gated migration check plants a legacy-shape NULL row,
proves it remains readable and `convalidated=false`, and proves a new
shape-2 incomplete insert rejects; the N/N−1 compat replay stays green.
Item (b) disposition —
**landed as seam + machinery**: server label resources resolve
tenant override (`studio.labels`) → exact locale resource → default
bundle; only the English resource ships. `/studio/labels` GET/PUT is
the TenantSetting-backed override surface, `studio.labels.changed` is
audited, form-skeleton cache entries invalidate on override writes, and
`/studio/resolve/form` accepts the additive `locale` query. The pure
chain spec asserts all three levels; the DB-gated studio spec proves a
tenant override reaches the canonical `addressCity` label. Provider
disposition — **landed as `none` only**: the sdk
`AddressLookupProvider` interface ships, the built-in `none`
implementation returns an honest manual-entry result rather than
throwing, and `hrm.addressLookupProvider` is the TenantSetting selector
key with absent/dangling values resolving to manual entry. Places ToS
review remains the owner prerequisite; Nominatim remains the deferred
self-hostable implementation. Verification evidence: migration `apply`
converged through `0094`; `status` reports no pending migrations;
`coverage` and `drift` PASS. The DB-gated migration suite passed 15/15
(including the legacy NULL/shape-2 proof and the N/N−1 compat replay);
employee integration passed 60/60, studio integration 35/35, import
integration 2/2, the pure label-chain spec 5/5, and the provider-seam
unit spec 2/2. Repository gates:
`pnpm turbo build typecheck lint` PASS (45/45 tasks), root `pnpm test`
PASS (31/31 tasks; DB-gated suites skip there without exported env as
designed), and `pnpm format:check` PASS. Checklist disposition —
**split back to backlog**: `docs/spec/modules/checklists.md` was
evaluated at card start and is absent, so item (c) is not in this
change and remains gated on D-P4-8 rather than being silently omitted.

**Non-goals:** the ToS review itself (owner action — prerequisite,
not deliverable); bespoke label config; F&F/payroll wiring.

### P4-T12 — `docs/spec/modules/workflow-reporting.md` authored (the Phase-5 gate)

**Objective:** the Phase-5 module spec authored in the Phase-4 tail —
the same authoring rule that produced this phase's spec (roadmap §3,
`spec/modules/README` schedule: author during Phase 4, gates Phase 5).

**Context:** `09` §7's phase scope (the internal workflow engine — all
approvals migrate onto it — + report definitions → table + CSV with
the query governor, `06` §3); the Phase-3 minimal approval core it
generalizes (`leave.md` §7, `shared/workflows/`); `03` §7's deferred
`WorkflowDefinition`/`Version`/`Node`/`Transition` + `ReportDefinition`
entities — their `schemaVersion` posture per this phase's machinery.

**Requirements:** normative spec with canon header + `depends-on`;
`spec/modules/README` row flips; `phase-5-backlog.md` seeded from its
sections; findings → deferred section, not canon edits.

**Acceptance:** `workflow-reporting.md` normative; Phase-5 backlog
covers its surface; this card closes Phase 4.

**Evidence (2026-12-03 — prepared on `feature/p4-workflow-reporting-spec`,
uncommitted pending owner review; the landed SHA fills at merge):**

- **Commit pointer:** none by design — the card was prepared under an
  explicit no-commit/no-push instruction. The branch was cut from the
  current `origin/development` tip `4bea201` (PR #88) and the working tree
  is left for owner review.
- **Spec authored:** `docs/spec/modules/workflow-reporting.md` (normative
  v0.1) — canon header + `depends-on`, 23 numbered sections covering the
  workflow definition graph/lifecycle/`schemaVersion` inheritance,
  bounded grammar/node semantics, version-pinned runtime, leave-approval
  migration and compatibility retirement, delegation/SLA/escalation, the
  checklist/parallel-systems boundary, report definitions/grammar,
  field-group enforcement, the query governor, CSV/artifact posture,
  webhook delivery/SSRF posture, audit/events/jobs/migration shaping,
  seeds, non-goals, and findings F-WR-1…F-WR-9.
- **Phase-5 backlog seeded:** `docs/roadmap/phase-5-backlog.md` — P5-T1…
  P5-T11 implementation/closing-spec cards, a section-by-section coverage
  matrix for spec §§1–23, D-P5-1…D-P5-10 deferred-decision cards, and the
  Phase-5 exit gate. `attendance.md` authorship appears only because the
  established spec-ahead rule makes it the Phase-5 tail card.
- **Index diff:** `docs/spec/modules/README.md` flips
  `workflow-reporting.md` from `scheduled` to `**authored** (P4-T12)`;
  `docs/README.md` gains the 2026-12-03 changelog row; `CHANGELOG.md`
  gains the P4-T12 unreleased entry.
- **Phase-4 closeout:** the gate section below gains the closeout table:
  carried D-P3-5 items disposed (addresses/labels/provider decision
  landed; checklist scope correctly re-carried behind D-P4-8), the
  Phase-4 spec machinery is marked proven through P4-T10, and D-P4-1…
  D-P4-10 are listed by their actual backlog titles.
- **Verification:** docs-only diff — no implementation/package/test files
  touched. `pnpm format:check` passes; `pnpm turbo lint` passes (15/15
  tasks). A code diff would have been a card defect; none exists.

**Non-goals:** Phase-5 implementation; canon edits; `checklists.md`
(its own card — P4-T11's gate).

---

## Deferred decision cards (surfaced in spec authoring — not Phase-4 gate scope)

### D-P4-1 — Form targets + custom-field hosts beyond `employee`

**Objective:** decide the second member of `FORM_TARGETS` (the spec's
bounded registry — `'employee'` is the only Phase-4 member).

**Context:** `employee-core` §1 recorded Employee as the host
candidate; Phase 4 ships the employee-only posture so the machinery
proves on one host first. Candidates: `department`/`position` (org
records), `leave-request` (a form with an approval lifecycle behind
it), `user` (no — auth surface). Each new host = its own
`custom_fields` column + `FIELD_BINDINGS` registry + target entry —
the spec's decision made hosts deliberately non-polymorphic.

**Acceptance (when its card lands):** the next target named + its
binding registry + host column landed; the `FORM_TARGETS` growth rule
(a target is a host entity with a `custom_fields` column + a canonical
default form) recorded in spec §6.1.

**Non-goals:** a polymorphic value store (rejected in spec §4.1 — do
not revive), arbitrary client-supplied targets.

### D-P4-2 — Freeform colour token overrides (`17` §8's MAY-door)

**Objective:** decide whether/when tenant themes gain colour tokens
beyond scheme selection.

**Context:** `17` §8 — "Freeform colour picking MAY be offered later
only with validated `-foreground` pairs (auto-derived or locked
presets); a scheme name can never produce a contrast failure." Phase
4's `PERMITTED_THEME_TOKENS` deliberately excludes colour (spec §2.6 —
D-th-4 resolved to name + permitted non-colour overrides).

**Acceptance (when its card lands):** the pairing-validation rule +
which tokens unlock; `PERMITTED_THEME_TOKENS` widens by registry
amendment; AA conformance proven per the `17` §4 machinery.

**Non-goals:** arbitrary CSS/hex injection — `00` §3 stands regardless.

### D-P4-3 — External-URL + deep-link menu items

**Objective:** decide whether `menu_items` may carry targets outside
`NAV_ROUTE_REGISTRY` (external links, deep links with params).

**Context:** Phase 4 items are registry-only (spec §2.4 — a route the
app doesn't ship can't be linked). External links are a real ask
(intranet hand-offs) but carry open-redirect/phishing surface;
parameterized deep links need a param grammar the registry doesn't
define.

**Acceptance (when its card lands):** the `type` extension + the
https-only + display-marker rules, or a recorded rejection.

**Non-goals:** `javascript:`/arbitrary schemes — permanently excluded
by `00` §3.

### D-P4-4 — Multiple dashboards / context surfaces

**Objective:** decide the second `DASHBOARD_TARGETS` member —
role-scoped or section-scoped dashboards (e.g. `manager-home`,
`payroll-home`).

**Context:** Phase 4 ships `'home'` only; `04` §6 doesn't bound the
count. Each target is a singleton-publish key — the machinery already
generalizes; the open question is product surface, not engine.

**Acceptance (when its card lands):** the target list + per-target
permission posture recorded; the registry amended.

**Non-goals:** per-user dashboards (a different entity class —
user-scoped defs are not the tenant-def shape).

### D-P4-5 — `NotificationTemplate` studio surface

**Objective:** decide whether `03` §8's `NotificationTemplate` (the
P1-era "studio ownership flagged" note) mounts an editing surface
under studio — the locale-keyed template table is a platform entity
today.

**Context:** the flag was recorded at `NotificationTemplate`'s
introduction (the `03` v0.5 changelog note); Phase-3's notifications
landed five seeded `inapp`/`en` templates. Editing them is genuinely
config-shaped (declarative text + variables — the variable vocabulary
is the bounded part).

**Acceptance (when its card lands):** the template-variable registry
(the bounded substitution vocabulary — the `00` §3 line applied to
templates), the edit surface + permission axis, and whether templates
stay `03` §8 rows or gain def status.

**Non-goals:** free-form HTML/templates with executable content;
per-channel redesign.

### D-P4-6 — Custom fields on CSV import + directory exposure

**Objective:** decide whether `employee-core` §7's fixed import
registry gains `customFields.*` columns and whether `manager`-axis
custom fields surface on `/bff/v1/directory`.

**Context:** Phase 4 records both as deferrals (spec §12): the import
registry is canon-field-only today; directory is allowlist-columned —
a `manager`-axis field's team surface is the team views, not the
directory.

**Acceptance (when its card lands):** the mapping rule
(`customFields.<key>` column namespace + validation path through
`shared/studio/`) and/or the directory axis ruling — recorded in
`employee-core` §7's amendment window.

**Non-goals:** importing values for ungrouped-but-non-self fields under
the import actor's axis (the import actor's `identity:write`-style
gate generalizes, spec §4.4's composition).

### D-P4-7 — Per-type leave years

**Objective:** decide whether a `LeaveType` may carry a leave-year
boundary different from the tenant-wide `leave.yearStart`, and if so
what migration/repartition semantics existing periods require.

**Context:** `leave.md` §4.1 records per-type leave years as a
recorded deferral and §16 lists them as a Phase-3 non-goal. D-P3-4 is
deliberately narrower: it owns only the operator-facing semantics of
changing the tenant-wide `leave.yearStart` mid-flight and explicitly
excludes per-type leave years. No other Phase-3/Phase-4 card owns the
product decision.

**Acceptance (when its card lands):** the decision is recorded in
`00` §6 and `leave.md` is amended either way. If approved, the card
must define inheritance from the tenant default, the type-level
configuration shape, how balances/entitlements/requests are assigned
to type-specific periods, rollover/carryover ordering across types,
the migration posture for live rows, and the operator audit surface.
If rejected, the tenant-wide year becomes the recorded product posture
rather than an accidental implementation fact.

**Non-goals:** weakening D-P3-4's scope; implementation before the
decision; silent per-type drift in the accrual/carryover sweeps.

### D-P4-8 — `checklists.md` authorship before P4-T11 checklist scope

**Objective:** author the normative `docs/spec/modules/checklists.md`
as a standalone Phase-4 spec card completed before P4-T11 attempts
the checklist implementation scope.

**Context:** `docs/spec/modules/README.md` says the spec is authored
in the Phase-3 tail and gates Phase-4 onboarding/offboarding
checklists; D-P3-5 repeats the expectation, while P4-T11 correctly
gates its checklist build on the spec being authored. At the Phase-3
review the file did not exist and no card owned its authorship. The
sequencing decision recorded here is: **inside Phase 4, as a
standalone prerequisite card before P4-T11's checklist scope** — not
inside P4-T12 (whose non-goals already exclude it) and not implicitly
inside the build card.

**Acceptance (when its card lands):** `checklists.md` is normative
with the canon header/depends-on; it defines template-seeded items,
assignee/due/completion state, lifecycle-event triggers, permission
and audit posture, notification interactions, erasure/visibility
shaping, and why checklist items are not approval `WorkflowTask`s
(`06` §1); `spec/modules/README` flips to authored; P4-T11's gate can
be evaluated honestly.

**Non-goals:** checklist implementation in the authorship card;
expense/F&F scope; weakening P4-T12's workflow-reporting mandate.

### D-P4-9 — Config-cache invalidation across horizontally scaled api instances

**Objective:** decide the cross-instance invalidation posture for the
`02` §9 tenant-scoped config cache before the api ever runs more than
one process — the P4-T3 cache is in-process memory, correct for the
modular monolith exactly as long as "one process" stays true.

**Context:** P4-T3 implements the config cache as a per-process `Map`
with tenant-prefixed prefix-sweep invalidation hooks
(`invalidateDefinition`/`invalidateCustomField`/`invalidateSetting`/
`invalidateTenant`). Inside one instance the posture is exact: a def
write evicts and the next resolve re-loads. If a deployment ever runs
two api processes (horizontal scaling, a rolling deploy with overlap,
a split worker/web topology), a def mutation on instance A leaves
instance B's entries stale until process restart — the cache has no
cross-instance signal, and the `02` §9 spec text is silent on topology.
The Phase-3 review ruling on P4-T3 recorded this as a ledger item so
it is never rediscovered as a production bug: at single-instance
topology nothing is wrong today, and the invalidation-hook surface is
already the right shape to hang a signal on (the hooks are the seam —
a broadcast implementation plugs in without touching consumers).

**Acceptance (when its card lands):** the decision is recorded in `00`
§6 — either (a) single-instance topology becomes the recorded Phase-4/5
deployment posture with the cache correct-by-topology, or (b) a
cross-invalidate mechanism ships before any multi-instance deploy:
options include postgres `LISTEN/NOTIFY` on the def-write tx (the
single-DB posture makes this cheap), a version-stamp row re-read per
resolve window, or a shared cache — with the invalidation hooks P4-T3
exported as the integration seam either way. Rolling-deploy overlap
must be addressed explicitly — it is a multi-instance window even on a
"single-instance" deployment.

**Non-goals:** changing the P4-T3 cache semantics; weakening the
invalidation-on-write guarantee inside one process; importing a cache
framework before the decision.

---

### D-P4-10 — Structured builder UX (row/grid/condition editors replacing the JSON surface)

**Objective:** replace the Phase-4 functional JSON builders with structured
row-, grid-, and condition-editing UX for form sections/fields, menu trees,
dashboard grids, dataConfig objects, and theme tokens.

**Context:** P4-T9 ships the accepted Phase-4 posture: builders edit the
complete definition tree as JSON, write only through the §10.1 routes,
submit the whole tree in one PATCH, and render server `VALIDATION_FAILED`
`details[].{path,code,message}` inline. Because the api validates the
candidate tree before anything lands, a malformed paste can never mutate a
definition. The structured layer is therefore a UX upgrade, not a contract
gap or a correctness fix. Drag-drop visual design remains the separately
recorded premium non-goal; this card is only the bounded editing surface.

**Acceptance (when its card lands):** pickers stay registry-driven;
condition editing enforces the §5.1 depth/leaf/operator bounds as UX while
the server remains truth; grid editing enforces widget bounds; every editor
continues to write the whole tree through §10.1 and keeps the per-path
validation display. JSON import/export remains available for power users.
The Phase-4 purge-reason `window.prompt` is temporary; this card replaces
it with an accessible confirmation dialog.

**Non-goals:** visual drag-drop workflow design; freeform JavaScript or
arbitrary component authoring; weakening server-side validation.

---

## Phase-3 review deferral sweep (2026-11-30)

One sweep of `leave.md` §16–§17 and the post-review recorded rulings
produced these dispositions; the deliberately deferred scale,
live-scheduler, PostgreSQL-14, and seed-drift probes from the Phase-3
review remain deferred and are not re-litigated here.

| Item | Disposition |
|------|-------------|
| Per-type leave years | **Gap closed here** — D-P4-7 owns the product decision. |
| `checklists.md` authorship | **Gap closed here** — D-P4-8 owns authorship as a standalone prerequisite before P4-T11 checklist scope. |
| Period-boundary-spanning leave requests | Already owned by **D-P3-1**. |
| Hour-unit `onLeave` threshold | Already owned by **D-P3-2**. |
| Approval-gated ESS profile PATCH consumer | Already owned by **D-P3-3** and carried into Phase 4. |
| `leave.yearStart` mid-flight semantics, including F-LEAVE-5's drift window | Already owned by **D-P3-4**; per-type years are explicitly outside it and now sit in D-P4-7. |
| Full workflow engine / report definitions | Phase-5 scope; **P4-T12** owns the spec-ahead artifact (`workflow-reporting.md`), not implementation. |
| Attendance-domain detail, payroll consumption, TOIL producer, expenses/F&F | Roadmap-owned later-phase scope (attendance/payroll/V2 as recorded); no orphan Phase-3 implementation debt. |
| Tenant-configurable quanta, recurring/pattern leave, delegation authoring beyond CRUD | Recorded Phase-3 non-goals, not implementation deferrals with promised owners; promotion requires a future product-owner decision card before any build. |
| CSV import of leave data | Recorded non-goal; employee-core CSV import remains employee-only. Promotion requires a future product-owner decision card rather than a silent Phase-4 dependency. |
| Premium rulings on leave features | No open implementation deferral; any deviation from the premium boundary requires a `00` decision-log entry when premium scope is proposed. |
| F-LEAVE-1/2/3 schema findings | Landed in the Phase-3 migrations; no remaining owner needed. |
| F-LEAVE-4 informational mirror | `03` mirrors workflow detail at its next canon edit; informational, not an implementation card. |
| F-LEAVE-6/F-LEAVE-7 mirror/checker notes | Canon-mirror notes for the next affected document edit; they create no Phase-4 implementation gate. |

---

## Phase-4 gate — exit criteria ("Phase 4 done")

Phase 4 exits when ALL of the following hold (`09` §6 scope + the
inherited gates):

- **Schema landed** — the nine def tables + `employees.custom_fields` +
  `studio:*` seeds + `policy-coverage`/`ERASURE_MANIFEST` enumeration,
  expand-contract clean (P4-T1; F-CONFIG-2/3 dispositions recorded).
- **Grammar package real** — `studio-schemas` carries the def grammars +
  the bounded rule algebra + the registry vocabularies + the
  schemaVersion machinery; the `00` §3 boundary is enforced by what the
  schemas omit (P4-T2).
- **Engine live** — `shared/studio/` resolve/validate/descriptor on the
  config cache; builtin-default fallback works with zero defs (P4-T3).
- **Custom fields + values live** — defs admin + the `customFields`
  write/read path on employee with §4.2's order + §4.4 gating proven
  (P4-T4).
- **Forms live** — the draft→published→superseded machine + resolved
  descriptors + the publish tx proven under concurrency (P4-T5).
- **Consumers authoritative** — employee PATCH + ESS profile under the
  server-evaluated grammar; the `13` rows landed additively (P4-T6;
  F-CONFIG-5 disposition recorded).
- **Studio REST complete** — the §10 route family + registry + resolve +
  export/import surfaces (P4-T7).
- **Builders live** — layout selection + menu + dashboard + theme defs +
  resolve paths on the shared machinery (P4-T8).
- **Web surfaces real** — studio UIs + every consumer mount +
  theme/menu/dashboard/layout application + the §6.3 tolerance visible
  (P4-T9).
- **Lifecycle hardened** — the §14 assertion lane + migrate-chain +
  export/import edge coverage (P4-T10).
- **Carried items disposed** — the D-P3-5 Phase-4 items landed or
  re-carried with reasons (P4-T11).
- **Spec ahead again** — `workflow-reporting.md` normative (P4-T12).
- **cond 12 stays discharged** — every new table registered into
  `ERASURE_MANIFEST` as it migrated (the coverage test enforces).
- **Decision-log state current** — no pending-owner item silently
  decided; merge-gating exception still accurate.

### Phase-4 closeout — P4-T12 exit-criteria check (2026-12-03)

Prepared on `feature/p4-workflow-reporting-spec`, **uncommitted pending
owner review**. This is the closeout record the final Phase-4 card is
required to write; formal closure happens when the owner accepts/merges
the card, not before.

| Exit criterion | Closeout disposition |
|---|---|
| Schema landed | **Satisfied by P4-T1** — the nine def tables + `employees.custom_fields` + seeds/coverage/manifest evidence are recorded on the card. |
| Grammar package real | **Satisfied by P4-T2** — grammars, bounded algebra, registries, decoders, and schemaVersion machinery landed in `packages/studio-schemas`. |
| Engine live | **Satisfied by P4-T3** — `shared/studio/` resolve/validate/descriptor + cache/builtin fallback evidence recorded. |
| Custom fields + values live | **Satisfied by P4-T4** — def admin + employee JSONB value write/read + typed/group-gated behavior evidence recorded. |
| Forms live | **Satisfied by P4-T5** — draft/publish/supersede machinery, resolved descriptors, publish concurrency evidence recorded. |
| Consumers authoritative | **Satisfied by P4-T6** — employee PATCH + ESS form/profile rows consume server-resolved grammars. |
| Studio REST complete | **Satisfied by P4-T7** — definitions/registries/resolve/export/import surfaces landed. |
| Builders live | **Satisfied by P4-T8** — layout/menu/dashboard/theme definitions ride the shared machinery. |
| Web surfaces real | **Satisfied by P4-T9** — studio admin and consumer mounts landed with the degradation posture visible. |
| Lifecycle hardened | **Satisfied by P4-T10** — consistency assertions, migrate-chain coverage, and export/import hardening evidence recorded. |
| Carried D-P3-5 items disposed | **Satisfied by P4-T11** — address hardening + localized labels landed; the lookup provider decision disposed as the honest `none` implementation pending owner ToS review; the checklist build was deliberately re-carried because `checklists.md` is absent. |
| Spec machinery proven / spec ahead again | **Satisfied by P4-T12** — `workflow-reporting.md` is authored in the same one-phase-ahead machinery and the Phase-5 backlog is seeded. |
| cond 12 stays discharged | **Satisfied in the schema cards** — new tables registered in `ERASURE_MANIFEST` as they migrated; no Phase-4 residue changes that posture. |
| Decision-log state current | **No silent decision detected in the closeout review** — pending-owner/provisional items remain referenced, not re-decided; merge-gating exception wording remains accurate. |
| D-P4 deferrals explicitly listed | **Recorded, not dropped** — D-P4-1 form targets/custom-field hosts beyond `employee`; D-P4-2 freeform colour-token overrides; D-P4-3 external-URL/deep-link menu items; D-P4-4 multiple dashboards/context surfaces; D-P4-5 `NotificationTemplate` surface; D-P4-6 custom-field import/directory exposure; D-P4-7 per-type leave years; D-P4-8 `checklists.md` authorship prerequisite; D-P4-9 horizontal cache invalidation; D-P4-10 structured builder UX. |

## Phase-5 lookahead (not Phase 4 — listed so sequencing is visible)

Workflow + reporting per `modules/workflow-reporting.md` (`09` §7):
the internal workflow engine (all approvals migrate onto it — the
Phase-3 core generalizes; `03` §7's `WorkflowDefinition`/graph
entities land their `schemaVersion` posture on this phase's machinery)
· report definitions → table + CSV with the query governor (`06` §3)
· webhooks on outbox events (`06` §6 — the studio-defs event question
spec §13 deferred lands here if a config-change feed is wanted) ·
`attendance.md` authored in the Phase-5 tail (`spec/modules/README`
schedule).
