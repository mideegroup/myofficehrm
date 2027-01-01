# myOfficeHRM — Module Spec: Config & UI Engine (Phase 4)

<!--
status: normative
version: 0.14
owner: product owner
depends-on: 00 (§3 non-negotiables — the declarative-JSON line, §4
            boundaries, §5 permanent non-goals, §6 decision log — F6,
            F14, D11, D14, D18, D27, §9 change control), 01 (§4 V1 config
            scope, §5 boundaries, §8 success criteria), 02 (§2 buckets
            — studio/, §7 outbox, §8 primitives + i18n, §9 config
            cache, §10 conventions + §14 module consumption), 03 (§3
            RBAC + scope bounds, §5 people — the employee host, §7 config entities +
            schemaVersion + the CustomFieldValue eval, §8 platform
            entities — TenantSetting, AuditLog, FileObject,
            NotificationTemplate, §9 field groups, §10 conventions +
            record lifecycle, §11 access rules + erasure manifest, §12
            integrity), 04 (§1 goal, §2 field types, §3 form builder,
            §4 layout engine, §5 menu builder, §6 dashboard builder,
            §7 theme builder, §8 component registry, §9 config
            lifecycle, §10 never configurable, §11 design principle),
            05 (§2 module map — version buckets, §4 pipeline
            contracts), 06 (§3 reporting-on-JSONB, §4 notifications, §6
            webhooks), 07 (§2 authorization, §5 file security, §7
            audit, §11 prohibited flexibility), 08 (§7 DoD, §9 seeds),
            09 (§6 phase scope, §11 task template), 12 (§3 edition
            boundary), 13 (§1 surface, §2 versioning, §3 capabilities,
            §5 conventions), 14 (§3 expand-contract, §5 export/erasure,
            §6 drift audit), 17 (§2 token taxonomy, §4 contrast, §5
            shape/typography, §6 mechanism + precedence, §8 boundaries,
            §9 D-th-3/D-th-4), modules/employee-core (§1 host
            candidacy, §8 permission model + scope bounds),
            modules/leave (§6.4 assertion lane, §13 sweep posture),
            roadmap/development-roadmap (§3 authoring rule — the named
            resolutions), adr/0007
last-updated: 2027-01-01
-->

Phase-4 build spec per `09` §6. `04` is the canon source — §1–§11 stand;
`03` §7 names the config entity set. This document details semantics,
invariants, and the decisions the roadmap §3 row named for it — the
`CustomFieldValue` shape evaluation (`03` §7's explicit deferral), the
`D-th-4` `ThemeToken` shape (`17` §9), and the component-registry
contract (`04` §8). Module specs **detail, they never re-decide**:
nothing here amends `04`'s canon, `03`'s named entities, or `00` §6's
decisions, and anything that needs a new ruling is a `00` §9
stop-and-raise, not a spec edit. Where this spec deliberately resolves an
ambiguity canon leaves open, the resolution is marked **[DECIDED]** so a
later reader can tell authored canon from card-level rulings. Where the
canon shape genuinely cannot express a needed rule the gap is recorded as
a **finding** (§19) — never forked here, never canon-edited by this card.

Scope (`09` §6, verbatim): "Custom fields/values · form
definitions/sections/fields · validation · conditional visibility · then
layout/menu/dashboard/theme builders + component registry +
`schemaVersion` handling (`04` §9)." The ordering is sequencing, not
preference — the builders consume the field/value machinery and the
registry contract, so the backlog's card order mirrors it.

Normative language: **MUST** = required, **SHOULD** = expected unless
justified, **MAY** = permitted.

---

## 1. Canon Relationship & Module Boundaries

- Every entity in this module is a **tenant-scoped row** in the shared
  business DB — `tenant_id NOT NULL`, RLS + `FORCE`, composite
  `(tenant_id, …)` keys per `03` §§10–11. Repositories receive only the
  `withTenant()` executor (`03` §11, `adr/0007` conds 6–8); this module
  never touches the platform executor or the raw pool. Definitions are
  **tenant-scoped business rows** — `00` §3's isolation line applies to
  config exactly as to employees. There are no system/shipped definition
  rows: defaults are **code** (§6, §7.3), never seed rows a tenant edits.
- Module home: `apps/api/src/studio/` (`02` §2 bucket — "configuration
  layer (declarative org customization)"). The callable engine domain
  buckets must reach — form resolution, value validation, the rule
  evaluator's DB-facing half — lives in `shared/studio/` (the
  `shared/workflows/` precedent, P3-T4: `hrm → studio` is a lint-denied
  edge; `shared/` is the only legal crossing for machinery `hrm`'s write
  paths consume). `studio/` is then the thin module home: controllers +
  DTO mapping over `shared/studio/` + `@myofficehrm/studio-schemas`.
- **`packages/studio-schemas` owns the grammars** (the placeholder's
  named content): zod schemas for every definition grammar, the §5 rule
  algebra (schemas + the pure evaluator — no DB, no React, importable
  api-side AND web-side), the §6 registry vocabularies (component ids,
  nav-route ids, builtin field bindings, form targets, icon/scheme/layout
  enumerations + per-component prop schemas), and §8's `schemaVersion`
  constants + decoder registry + migrate chains. It is the lint-reviewable
  home of `00` §3's rule: a schema that cannot express executable content
  is the boundary, enforced at every write.
- **The load-bearing invariant (`00` §3, frozen):** studio stores
  **declarative JSON only — no executable content.** No expression
  strings, no script hooks, no evaluatable payloads, no arbitrary
  JS/SQL/HTML/CSS — anywhere, including admin configuration. The §5 rule
  grammar is a bounded predicate algebra (fields + operators + literal
  values), never expressions-as-code. The §6 registry is the matching
  half: **definitions REFERENCE registered components — they can never
  register behavior.** A def is data; a component is code; the boundary
  is this spec's central invariant.
- Consumers compile/render; `studio/` writes + validates. The resolved
  descriptor (§7.4) is the only shape consumers receive — `hrm`'s
  employee form, the ESS profile, and the web chrome never open a def
  table.
- Deferred shapes already in `03` §7 that this phase does NOT build:
  `WorkflowDefinition`/`WorkflowVersion`/`WorkflowNode`/
  `WorkflowTransition` (the Phase-5 definitions graph — `06` §1),
  `ReportDefinition` (`06` §3 — Phase 5). Their `schemaVersion` posture
  lands with their own module spec (`workflow-reporting.md`, authored in
  this phase's tail).
- `05` §2's version buckets tag menu/dashboard builders "V1.1" while
  `09` §6 puts them in Phase 4 — **the phase builds the engine; the
  version bucket is release packaging** (`09` §1: the plan is build
  ORDER, not scope). Recorded reading, not a conflict: `05` §2's
  "Depends on: component registry" is satisfied by Phase 4 regardless of
  which release labels ship them.
- Open `00` §6 items this module touches: **D14** (transactional outbox —
  decided; studio writes emit no domain events this phase, §13 records
  why), **D11** (design system — theme defs ride the `17` mechanism, not
  a parallel one), **D18** (a `currency` custom field's value IS the
  canon wire/DB shape). Any deviation is a `00` §9 stop-and-raise.

## 2. Definition Entities — the `03` §7 Set Detailed

`03` §7 names the config entities without column detail (the F-LEAVE-4
posture — the module spec owns the detail per the authoring rule;
**F-CONFIG-1**, §19). Every definition table carries `schema_version`
(`03` §7 — §8 owns its semantics) and the `03` §10 visibility layer
(`deletedAt`, `purgedAt`, `createdBy`, `createdAt`, `updatedAt`).

### 2.1 The two def postures — atoms vs composites [DECIDED]

Definitions split into two classes — canon names the entities; the
lifecycle split is this spec's ruling:

- **Atoms (reference entities):** `custom_field_definitions` — one row
  per tenant-authored field; §10's reference-entity profile (`active` +
  visibility layer), mutable within §3.2's frozen axes. **No
  draft/publish versioning** — a field def is a single config atom, not a
  composite document; its "publication" is binding onto a published form
  (§7), and resolving reads see the live row (a label fix takes effect
  without a republish — audit carries the trail).
- **Composites (canonical + workspace — §7):** `form_definitions` (+
  `form_sections`, `form_fields`), `menu_definitions` (+ `menu_items`),
  `dashboard_definitions` (+ `dashboard_widgets`), `theme_definitions`
  (+ `theme_tokens`) — each logical def is **one canonical record**
  plus at most **one editing copy**; children are content rows of
  exactly one record (`ON DELETE CASCADE` — dependent children with no
  standalone business value, `03` §10). Kinds still on the legacy
  versioned-chain model during the migration window keep a version row
  per publish — §7.7.

Composite skeleton (every kind on the new lifecycle shares it):

```text
<kind>_definitions:
  id, tenant_id, key,               -- the logical def identity
  version          int,             -- traceability counter — §7.1
  status           draft|published|suspended,
  is_workspace     bool,            -- true = the ephemeral editing copy
  base_version     int?,            -- workspace only: checked-out version
  schema_version   int,             -- §8
  published_at?, published_by?,     -- audit trail on the canonical row
  deleted_at, purged_at, created_by, created_at, updated_at
UNIQUE (tenant_id, key) WHERE NOT is_workspace   -- one canonical record
UNIQUE (tenant_id, key) WHERE is_workspace       -- ≤1 editing copy
UNIQUE (tenant_id, <singleton-scope>) WHERE status='published'
```

`key` is a **normalized business key** — the `code` convention (`03`
§10): `[a-z][a-z0-9-]{0,63}` lowercased at write, reserved forever across
the visibility lifecycle (§10's uniques-reserve rule — archived/purged
defs still hold their keys, restore never collides).

### 2.2 `CustomFieldDefinition` — the config atom

`03` §7's `CustomFieldDefinition`, detailed:

```text
id, tenant_id,
key            -- normalized [a-z][a-z0-9_]{0,63}; THE value's JSONB key
target         -- host-entity id from FORM_TARGETS ('employee' Phase 4)
type           -- §3.1's bounded enum
label, help_text?,
field_group    -- NULL | compensation|financial|identity|documents|notes
config         -- JSONB type-specific config (§3.1), schema-validated
active, deleted_at, purged_at, created_by, created_at, updated_at,
schema_version
UNIQUE (tenant_id, target, key)   -- forever (§10 — never partial)
```

- `key` is immutable after create — it is the value-store's join (§4.1);
  a rename is delete+recreate, never a PATCH (the `code` precedent).
- `target` binds the host entity — `'employee'` is the only Phase-4
  member of `FORM_TARGETS`; new targets join the registry, never a free
  string (`employee-core` §1 records Employee as the host candidate;
  widening the registry is a D-P4 decision, not a write-time choice).
- `field_group` assigns the def into a `03` §9 permission scope —
  `04` §2's "sensitive field types SHOULD support field-group
  assignment"; §4.4 owns the gating semantics.

### 2.3 `FormDefinition` / `FormSection` / `FormField`

A form def arranges an entity's presentation for one **target**
(`FORM_TARGETS` registry — `'employee'` in Phase 4). `key` IS the target
id — one logical form per target per tenant (context variants are a
D-P4 deferral); the singleton-publish unique collapses to
`(tenant_id, key) WHERE status='published'`.

```text
form_sections:   id, tenant_id, form_definition_id (CASCADE),
                 key, title, position int, collapsible bool,
                 visibility   -- §5 condition algebra, NULL = always
form_fields:     id, tenant_id, form_section_id (CASCADE),
                 key, position int,
                 binding_kind  -- 'builtin' | 'custom'
                 binding_ref   -- builtin: FIELD_BINDINGS id ·
                               -- custom: custom_field_definitions.key
                 overrides     -- JSONB {label?, required?, readOnly?,
                               --   default?, placeholder?, helpText?,
                               --   validation?, visibility?, access?}
```

- **Both binding kinds are registry references** — builtins bind
  `FIELD_BINDINGS[target]` entries (the bindable host properties — §6.1);
  customs bind a live `custom_field_definitions` row by `key` (resolved
  at read — §2.1's atom posture). A binding `ref` not in the registry is
  a grammar violation at write (`422` — §6.3's write-strict half).
- `overrides` may only **tighten**, never loosen: `required` may flip
  on, `readOnly` may flip on, `access` may narrow — a builtin binding's
  intrinsic `group`/`writable:false` can never be overridden off (the
  `compensation` group is not un-gated by a form def — `03` §9's floor).
- A form need not bind every bindable field: unbound builtins fall back
  to the registry's canonical placement (§7.3's builtin-default
  composition — the def is an arrangement layer, not a replacement form).
- Static/display-only elements (text blocks, dividers) are **not a
  binding kind in Phase 4** — recorded exclusion (§5.4's grammar
  boundary; D-P4 candidate).

### 2.4 `MenuDefinition` / `MenuItem`

```text
menu_definitions: the composite skeleton + name (the tenant's label,
                  owned by the canonical record — workspace rows carry
                  no name; unique per tenant across non-hard-deleted
                  canonical records — §7.1); key = a tenant-scoped slug
                  minted from name at create — internal plumbing only
                  (artifact identity, lock scope, audit keys), never
                  displayed. One published menu per tenant resolves as
                  the 'main-nav' surface — §7.1's named-target-bound
                  ruling
menu_items:       id, tenant_id, menu_definition_id (CASCADE),
                  key, label, icon?, position int,
                  type              -- 'module' | 'page' (write-time
                                    -- structural constraint — see the
                                    -- node model below)
                  parent_item_id?   -- self-FK, depth ≤ 2 (V1 cap)
                  route_id          -- NAV_ROUTE_REGISTRY member
                  badge?            -- {kind:'count', source: registry}
                  required_permission?, required_module?
```

- `route_id` references the code-side route registry — **never a free
  path** (a route the app doesn't ship cannot be linked; external URLs
  are a recorded deferral — §18, D-P4). Menu configuration never
  bypasses server authorization (`04` §5, `00` §3): `required_permission`
  narrows visibility to key holders — it can never widen access (the
  server-side permission guard on the route itself is the enforcement;
  the menu item is a display gate — hiding UI is not authorization, and
  conversely an ungated menu item to a gated route renders an authorized
  403, not access).
- `required_module` gates on the `13` §3 capability vocabulary
  (`capabilities.modules.*`) — a menu item for an unshipped module drops.
  Visibility for menu items is these two gate axes — **not** the §5
  field-predicate grammar (menu items have no entity record to evaluate
  against; the grammar's subject is a form's record — §5.1).
- **The node model [DECIDED — 2026-12-08 owner ruling]:** depth-inference
  is replaced by explicit node types. `type` is a **write-time
  structural constraint** — it drives validation, the builder's
  parent-picker, and drag/drop — and is **never a render-time switch**:
  every resolved node renders identically across launcher, sidebar,
  mini-sidebar, top-nav, breadcrumbs, search, and command palette (all
  chrome draws the same `group → items → children` tree; a change that
  branches chrome on `type` is scope creep — stop and report).
  - `category` — the code-owned group frames (HR, Time & Leave,
    Payroll, Reports, Administration): chrome labels, **never stored
    items**. Code-owned outright: no tenant creation, deletion, or
    reparenting — but a tenant item whose `key` matches a category
    frame key **may relabel it** (display props only, same override
    mechanism as item relabels).
  - `module` — a container node (depth 1): may accept children;
    `route_id` **optional** — a routed module is a container AND a
    destination (Notifications, Reports-style landing sections).
  - `page` — a leaf destination: `route_id` required, may never hold
    children, valid at depth 1 (standalone links like Dashboard) or
    depth 2.
  - Validity matrix: `parent → category` admits a depth-1 `module` or
    `page`; `parent → module` admits a depth-2 `page` only;
    `parent → page` is always invalid.
  - The enum and its validation are designed so additional node types
    are **additive and non-breaking** for stored definitions (tabs and
    composition concepts are explicitly deferred — they live in a
    future composition framework, uncoupled from menu items).
  - **Package-driven contract**: node capabilities are declared at
    registration (builtin `BUILTIN_NAV` entries, premium packages via
    the SDK registration seam) — the Menu Designer enforces declared
    `type` generically and must never hard-code the behavior of a
    named node (Dashboard, Notifications, Reports, future packs).
  - **Depth ≤ 2 is a V1 UI constraint, not an architectural limit** —
    deeper navigation may land later as an additional level or via the
    deferred composition/tab framework.
  - **Routed-module destination UX [DECIDED — 2026-12-08 owner
    ruling]:** the V1 render keeps the shipped explicit `"Open
    {label}"` self-row as an **interim** mechanism — the long-term
    model treats a routed module as a **mini-subtree**: the module is
    the subtree root and its destination is a natural landing page for
    the section, with no synthetic child row. The self-row ships
    marked interim so it does not ossify into a design pattern.
- The published menu def — whichever artifact holds it — resolves as
  `main-nav` and **merges over the code nav** (`config/
  nav.ts` — P2-T1's nav-as-data): tenant items add/reorder within the
  gated groups; they cannot remove or re-gate code items (a code item's
  `permission`/`feature` gates are code-owned).
- **Container gates apply to the whole subtree** [DECIDED —
  2026-12-08 owner ruling]: `required_permission`/`required_module` on
  a `module` node filters the node and every descendant — a module
  whose children all gate out drops as empty chrome (the unresolved-
  route diagnostic is exempt, §7.3's unresolved shape).
- **The merge algorithm [DECIDED — P4-T3 review ruling]:** tenant items
  carry no group-assignment mechanism (the self-FK trees a tenant
  group→item pair inside the def, never a reference into code groups),
  so "within the gated groups" resolves by **key identity**: a tenant
  item whose `key` matches a code item overrides that item's display
  props (`label`/`icon`/`position`/`badge` + appended children) **in
  place** — `route_id`, `required_permission`, and `required_module`
  stay code-owned and are never overridden (the tenant can relabel and
  reorder, never re-gate). Tenant keys the code nav never shipped
  append in position order under the tenant layer's own trailing
  group. Category frame keys are code-owned — a tenant item cannot
  create, delete, or reparent a category, but a key-matched category
  frame **may be relabeled** (display props only — see the node model).
- **Resolution admits a third, dynamic item source** [DECIDED —
  2026-12-08 owner ruling]: published+enabled `ReportDefinition` rows
  inject as leaf children under the `reports` group's code-owned
  category parents at resolve time (`workflow-reporting` §15.4). They
  are NOT `menu_items` rows — a custom report is tenant data with no
  `route_id` — and the menu def cannot list, key-match, relabel, or
  re-gate them (the definition namespace owns them, keeping report
  visibility out of menu config per §2.4's ownership split).

### 2.5 `DashboardDefinition` / `DashboardWidget`

```text
dashboard_definitions: the composite skeleton, key = DASHBOARD_TARGETS
                       member ('home' Phase 4 — the landing dashboard)
dashboard_widgets:     id, tenant_id, dashboard_definition_id (CASCADE),
                       key, component_id,   -- WIDGET_REGISTRY member
                       position {x,y,w,h},  -- bounded grid (12 cols;
                                            -- w ∈ 1..12, h ∈ 1..8)
                       title?,             -- display override
                       data_config?,       -- JSONB — validated against
                                           -- the component's propSchema
                       required_permission?, required_module?
```

- `component_id` references the `04` §8 component registry — `04` §6's
  initial set (employee statistics · leave calendar · attendance
  summary · birthdays · announcements · pending approvals · quick
  actions · employee tables · charts). Widget config per `04` §6: type
  (component_id) · position · size · title · data configuration ·
  visibility · required permission — `data_config` is validated at write
  against the component's registered `propSchema` (§6.1); visibility is
  the same gate axes as menu items (permission + module — no entity
  record exists to predicate on).
- The widget's **data source is part of the component's code contract** —
  a `dataConfig` selects among the component's declared parameters
  (e.g. an EmployeeTable's `preset`); it can never name a table, column,
  or query (`00` §3 — no arbitrary SQL; the component fetches through
  the domain's own read interfaces, `05` §4).

### 2.6 `ThemeDefinition` / `ThemeToken` — D-th-4 resolved [DECIDED]

`17` §9's D-th-4 ("`ThemeToken` shape: scheme-name-only vs name +
permitted overrides", deferred to Phase 4, roadmap §3's named resolution)
— resolved **name + permitted overrides**, per `17` §6's own persistence
line ("a `ThemeDefinition`/`ThemeToken` record storing the scheme name
plus any permitted overrides"):

```text
theme_definitions: the composite skeleton — key = tenant-chosen name
                   (named defs, NOT target-bound: a tenant may hold a
                   library of published themes; ONE is applied — §7.3)
  + scheme           -- SCHEME_NAMES member ('17' §3 — default/teal/
                       ember/graphite…)
  + mode_default     -- 'light' | 'dark' | 'system'
theme_tokens:      id, tenant_id, theme_definition_id (CASCADE),
                   token, value
UNIQUE (theme_definition_id, token)
```

- `theme_tokens` rows are **token overrides** on `17` §2's taxonomy —
  the permitted-override allowlist is registry-vocabulary [DECIDED]:
  `radius` · `fontFamily` · `baseSize` · `headingScale` ·
  `sidebarWidth` · `contentWidth` · `logoFileObjectId`. That is `04` §7's
  shape (layout tokens, radius, typography) filtered through `17` §8's
  boundary: **no freeform colour overrides in Phase 4** — colour arrives
  only through `scheme` (a scheme name can never produce a contrast
  failure, `17` §8); the validated `-foreground`-pair freeform door is
  §18's deferral.
- Token values validate at write against `17`'s taxonomy + units
  (radius/width px bounds, font family against the bundled-font
  vocabulary — Inter Variable is the bundled face, `17` §5;
  `logoFileObjectId` is a FileObject ref under §4.3's file rules,
  image-mime-gated).
- The **applied** theme is a selection, not a status — `TenantSetting`
  `studio.activeTheme` names a published theme def key (absent =
  built-in `default` scheme). `17` §6's precedence
  (`:root` < `.dark` < tenant overrides) and its mechanism (token
  writes only — `applyTheme`-style, never stylesheets/markup) stand;
  D-th-3's per-user layer stays deferred (`17` §9).

### 2.7 Layout — a selection, not a definition [DECIDED + F-CONFIG-4]

`04` §4's engine is a **controlled set** — `left-sidebar |
compact-sidebar | top-nav | hybrid`: "Organisation selects — never
injects." A selection among four code-shipped shells is a setting, not a
definition document: `03` §7 names no `LayoutDefinition` entity, and
none is needed [DECIDED] — `TenantSetting` `studio.layout` carries the
tenant's choice (`studio:*`-gated write, §9); absent = `left-sidebar`
(the shipped chrome's posture). The app launcher is additive chrome
rendered independently of that selection, not a fifth shell. A
layout-def entity would mint machinery for a four-value enum — recorded
as **F-CONFIG-4** for `03` §7's next edit to mirror the posture.

## 3. Custom Field Types — `04` §2's Vocabulary Detailed

### 3.1 The type table [DECIDED]

`04` §2's initial list is the **frozen v1 field grammar**. D27 adds
two lookup types in the additive v2 field grammar — configuration-grammar
versioning, not legacy-data compatibility machinery. The table gives each
type's value shape (the JSONB-stored form), `config` grammar, and allowed
§5.2 constraints — this is the bounded contract `studio-schemas` encodes:

| `type` | Stored value (JSON) | `config` grammar | Constraints allowed |
|---|---|---|---|
| `text` | string | `{maxLength?}` | required, minLength, maxLength, pattern |
| `textarea` | string | `{maxLength?}` | required, minLength, maxLength |
| `number` | JSON number, ‖v‖ < 2^53 | `{integer?}` | required, min, max |
| `currency` | `{"amountMinor":"<int-string>","currencyCode":"<ISO-4217>"}` — the D18 shape verbatim, parsed by `contracts`' `parseMoney` | `{currencyCode?}` (pins one currency) | required, min, max (on amountMinor) |
| `date` | `"YYYY-MM-DD"` | — | required, minDate, maxDate |
| `date-time` | ISO-8601 timestamptz string | — | required, minDate, maxDate |
| `boolean` | `true`/`false` | — | required (means "must be true" — record the semantic) |
| `email` | string — RFC-5322-shaped | — | required, maxLength |
| `phone` | string — E.164-ish bounded | — | required, pattern |
| `url` | string — `https?://` only | — | required, pattern |
| `select` | option `key` string | `{options: [{key,label}]}` 1..200, keys normalized | required |
| `multi-select` | option `key` array, unique | `{options: [{key,label}]}` 1..200 | required, minItems, maxItems |
| `radio` | option `key` string | same options grammar — radio is presentation, stored like select | required |
| `file` | `fileObjectId` string | `{maxBytes?, mimeAllowlist?}` within the code default set | required, fileMaxBytes, fileMime |
| `image` | `fileObjectId` string | `{maxBytes?}` — mime fixed to the image set (jpeg/png/webp) | required, fileMaxBytes |
| `employee-ref` | `employee.id` string | — | required |
| `department-ref` | `department.id` string | — | required |
| `location-ref` | `location.id` string | — | required |
| `lookup-data-ref` | Lookup Data value UUID string | `{listCode}` — the portable list binding; never embedded copies of list values | required |
| `lookup-data-multi-ref` | unique Lookup Data value UUID array | `{listCode}` — the portable list binding; never embedded copies of list values | required |

The two `lookup-data-*` rows exist only in field grammar v2. `listCode`
must identify an existing active, non-archived Lookup Data list when a
field definition is created. It is frozen immediately at creation: there
is no post-creation rebind path, and changing the lookup source requires
creating a new custom-field definition. The definition stores no label
copies and no value snapshot.

`04` §2's later list stays later: **formula/calculated** (a bounded DSL —
`00` §3's line applies exactly, `15` §1 owns that machinery's grammar
when it lands), **rich text**, **repeatable groups** — all §18 non-goals.

### 3.2 Frozen axes on a field def [DECIDED — the leave §2.2 precedent]

`key`, `target`, `type`, `field_group` are the def's frozen axes:

- `key`/`target` — immutable after create, always (the value join + the
  forever-unique make them permanent keys).
- `type`/`field_group` — PATCH-able ONLY while the def is unreferenced:
  the moment a `form_fields` binding or a stored value names the def,
  both freeze (`422 STUDIO_FIELD_FROZEN` — a `text` def holding values
  must never flip to `number` under them; a group change under live
  values would silently re-scope stored data). The check is
  reference-gated, not state-gated — an unreferenced `select → text`
  stays legal until first use.
- `options` on select/multi-select/radio: **shrink-safe only** — removing
  an option that stored values reference is allowed (values retain the
  key; renderers show the raw key + a removed-option hint — §8.4's
  graceful degradation) and §14's assertions flag the drift; option KEYS
  are never re-typed (a key rename is remove+add — stored values keep
  the old key as removed).
- `label`/`help_text`/`config` display keys — freely mutable (the atom
  posture: live reads resolve them).
- `config.listCode` is a frozen semantic binding, not mutable display
  config: list existence, tenant ownership, and active/non-archived state
  validate when the definition is created; after creation the binding is
  immutable. There is no rebind path, no stored-value wrong-list drift
  case, and no usage-check machinery — changing the lookup source means
  creating a new field definition. Lookup field writes never copy labels
  or values into `config`.

### 3.3 Field groups on custom fields [DECIDED]

`field_group` binds the def into one of `03` §9's five scopes. For
custom values the group grants **its permission + audit half only**
[DECIDED]: read/write rides the `<group>:read`/`<group>:write` keys and
non-owner reads audit (`03` §9's rule); the group's **column-encryption
half does not extend to JSONB values** — `dek1.`-sealing is a
typed-column mechanism (`EncryptedField`'s closed union, `07` §4), and
per-key sealing inside a shared JSONB blob is a machinery gap, not a
posture to improvise (**F-CONFIG-6** records the `03` §9 mirror note).
A tenant that needs encryption-at-rest for a custom attribute needs a
canon typed column — that is the boundary `04` §2's "permission scopes"
phrasing already draws.

## 4. CustomFieldValue — Storage & Write Discipline

### 4.1 JSONB-on-host [DECIDED — the `03` §7 eval resolved]

`03` §7 kept `CustomFieldValue` `(entityType + entityId)` **provisionally**
— "evaluate per-entity value tables or a JSONB column on the entity
during Phase-3 design; whichever wins, uniqueness is
`(tenant_id, fieldDefinitionId, entityId)` and the value column supports
typed coercion." The evaluation resolves to **a JSONB column on the host
entity** — `employees.custom_fields jsonb NOT NULL DEFAULT '{}'` in
Phase 4 (**F-CONFIG-3**: the `03` §5 amendment; **F-CONFIG-2**: the
provisional polymorphic table retires — `custom_field_values` never
exists):

- **Uniqueness is structural**: the blob's keys are field `key`s — one
  value per field per host row by construction, satisfying the canon
  rule semantically (`key`↔`fieldDefinitionId` is 1:1 per §2.2's unique).
- **Typed coercion is native**: JSONB stores typed values (string,
  number, boolean, array, the D18 object) — §3.1's table is the coercion
  contract; the write path validates strictly and never coerces silently
  (a `"5"` for `number` is `422`, not a cast).
- **Canon anticipated this shape**: `06` §3's reporting line names
  "live OLTP + JSONB custom fields" as the governor's input; `00` §3's
  "JSONB only for genuinely dynamic values" names exactly this case.
- **Lifecycle is free**: values are attributes of the host row — tenant
  erasure, subject erasure, and tenant export take them with the row
  (`03` §11's manifest needs no values-table entry; `14` §5's bundle
  carries them inside the employee row). Orphan *keys* (values whose def
  is gone) are a §14 assertion class, not FK work.
- **Per-entity value tables rejected**: they would buy real FKs (at the
  cost of a table per host + the same app-side group gating — a value's
  type is data-dependent, so no column-level FK can enforce it anyway);
  the canon uniqueness is free in the blob; and `06` §3's named shape is
  JSONB. The provisional polymorphic table (`entityType`/`entityId`, no
  FK) is rejected outright — canon itself flagged its weak indexing and
  missing enforcement; the blob keeps its convenience without the
  integrity hole.
- **Cost recorded, not hidden:** `employees.custom_fields` is one hot
  column — the employee row carries it on every read (bounded by §3.1's
  sizes + the §14 scan; a tenant minting a hundred file-heavy fields
  gets fat rows — recorded trade-off, per-host payload size is an ops
  metric if it ever bites).

### 4.2 Write-path semantics [DECIDED]

- Custom values write **only through the host's own write surface**
  (admin `PATCH /employees/:id` + ESS `PATCH /bff/v1/me/profile`) as a
  `customFields` sub-object — there is no `custom_field_values` route.
  The write contract is the **published form for the surface's axis**
  (§7.4's resolved descriptor): a field not bound on that form rejects
  `422 VALIDATION_FAILED` (`unbound-field`) — the form is where
  editability lives; unbound defs are dormant config.
- Evaluation order per write (server-authoritative — §5.3):
  1. resolve the published form for `(target, surface-axis)`;
  2. evaluate §5.1 visibility/read-only conditions over the candidate
     record (host row + the merged proposed values);
  3. a submitted value for a **hidden** field → `422` (`hidden-field` —
     the server's evaluation wins; a client under a stale descriptor
     learns its data wasn't silently dropped);
  4. a submitted value for a `readOnly` field → `422` (`read-only-field`);
  5. the surviving set validates per §3.1 + §5.2 (type shape, required,
     constraints, option/list membership, reference liveness per `03`
     §10's reference-validation rule, Lookup Data current selectability,
     file provenance per §4.3);
  6. the merged blob writes in the host row's tx — field-group +
     access-axis checks run inside it (§9).
- **Writes are per-key merged** — a `customFields` patch touches only
  the keys it names (`null` clears a key); a PATCH never rewrites the
  whole blob (concurrent edits to different keys don't clobber — the
  blob merges under the host row's `FOR UPDATE` lock, the
  `writeEmployeeFields` precedent).
- **Audit granularity is per-key** [DECIDED]: `changedFields` carries
  `customFields.<key>` dotted paths and `previousValues`/`newValues`
  carry the keyed subtrees — never the whole blob (one audit row per
  write, the causal-row posture; §13).
- `default` values are **presentation hints** on the descriptor — they
  pre-fill the client; the server never materializes an unsubmitted
  default (a default is not data; `required` governs submitted values).
- Values persist when a field is unbound from a later form version or
  the def deactivates — storage isn't gated on renderability; §14's
  assertions surface the drift classes for repair, never silent purge.

### 4.3 References & file values [DECIDED]

- `employee-ref`/`department-ref`/`location-ref` values are entity ids
  validated live at write (`03` §10's reference-validation rule —
  archived/purged/separated rows can never be newly referenced; stored
  refs stay valid as history). Resolved descriptors carry `{id,
  displayName}` pairs so renderers never re-fetch.
- `lookup-data-ref` stores one UUID string; `lookup-data-multi-ref`
  stores a unique UUID array. Writes validate UUID shape, existence,
  tenant/list membership, and currently selectable state through the
  shared Lookup Data service. Arrays reject non-array/non-string entries
  and duplicates. Malformed, missing, wrong-list, inactive, or archived
  ids reject for new writes; already-stored inactive or archived values
  remain readable through the shared resolution contract with current
  labels and lifecycle/selectability metadata. Studio performs no
  parent/child enforcement for lookup fields — dependent control UI is a
  future dedicated consuming control.
- `file`/`image` values are `file_objects` refs — existence-validated at
  write + **filer-provenance** (the leave §11 precedent: the ref must
  name a file the WRITER uploaded — `file_objects.uploadedBy` = caller).
  Upload rides the shared engine (`documentUploadModule()` — the `07`
  §5 pipeline: MIME/size gates, `uploaded → scanning → clean |
  quarantined`); `image` constrains to the image-MIME set in code.
  Serving is the signed-descriptor posture verbatim — issue-time
  `status='clean'` checked, issuance audited; a `quarantined` file
  renders "unavailable — quarantined".
- Erasure: the host row's manifest entry covers the blob; the manifest's
  file-refs collection MUST count refs inside `custom_fields` blobs
  (file bytes die with deleted refs — the P2-T14 machinery; §14 names
  the check so a stray ref isn't silently orphaned).

### 4.4 Group + axis gating [DECIDED]

- Effective read/write on a value = the def's `access` axes (§9.2) AND,
  when `field_group` is set, the caller's `<group>:read`/`<group>:write`
  grant (`03` §9 — the group is the hard gate; axes narrow further,
  never widen).
- Non-owner reads of grouped values write the §9-mandated audit row
  (`employee.customfield.read` — §13's vocabulary); own-record reads are
  exempt per `03` §9's recorded own-read exemption.
- Omit-don't-error on reads (the employee-core §8.2 posture): a
  principal without the group sees the employee minus those keys — never
  a 403 on the row.

## 5. The Rule Grammar — a Bounded Predicate Algebra [DECIDED]

`00` §3's line is the shape: **fields + operators + literal values, in
declarative JSON — never an expression string.** `studio-schemas` owns
the schemas + the single evaluator both sides run (web for live UX, api
for the authoritative gate — one implementation, two consumers).

### 5.1 Conditions (visibility / read-only)

```json
{ "all": [ { "field": "employmentType", "op": "in",
             "value": ["<employment-type-uuid>"] },
           { "any": [ { "field": "isRemote", "op": "eq", "value": true },
                      { "field": "locationId", "op": "notEmpty" } ] } ] }
```

- Combinators `all`/`any`/`not` + leaf `{field, op, value?}`. **Bounds**
  (recorded deliberately — a bounded grammar is bounded literally):
  nesting depth ≤ 3 · leaves ≤ 16 per condition · `field` MUST be a
  sibling field key on the same form (no cross-section, no cross-entity,
  no principal references — the subject is the form's record only).
- Op set (closed): `eq` · `neq` · `in` · `notIn` · `lt` · `lte` · `gt` ·
  `gte` · `empty` · `notEmpty`. Typed semantics: `lt`/`lte`/`gt`/`gte`
  accept number/date/date-time only; `in`/`notIn` take literal arrays —
  scalar fields (including `lookup-data-ref`) test membership, array
  fields (including `multi-select` and `lookup-data-multi-ref`) test
  non-empty intersection; `empty` covers absent/null/`""`/`[]`; `eq` on
  `boolean` is the only legal boolean comparison.
- **Cycles reject at publish** — the validator walks the field→field
  dependency graph; `A visible-if B ∧ B visible-if A` is `422
  VALIDATION_FAILED` (`condition-cycle`). Evaluation is topological —
  the DAG is guaranteed by the publish gate, so the runtime evaluator
  never sees a cycle.
- `visibility` and `readOnly` accept a condition object or a literal
  bool (`required` stays a bool — a conditional `required` is the
  §18 deferral).

### 5.2 Constraints (validation)

Per-field `overrides.validation` = an object of operators from §3.1's
allowed set: `required` (bool) · `minLength`/`maxLength` · `min`/`max` ·
`minDate`/`maxDate` (literal ISO date or the keyword `"today"`) ·
`minItems`/`maxItems` · `pattern` (regex — compile-checked at write,
≤ 256 chars, no backreferences/lookbehind — the ReDoS surface is capped
by construction; a named-pattern registry is a D-P4 candidate if real
tenants need more) · `fileMime`/`fileMaxBytes` (within the code
allowlist — a def narrows it, never widens, `07` §5's gate is code).

### 5.3 Evaluation order & authority [DECIDED]

- **Server authoritative, client renders** (`00` §3 — hiding UI is not
  authorization): every value write re-evaluates conditions + constraints
  server-side (§4.2's order); the resolved descriptor ships the same
  grammar so the client runs the identical evaluator for live show/hide —
  a client lie can never reach storage.
- **Menu/dashboard item "visibility" is the gate axes**
  (`required_permission`/`required_module`), evaluated on the principal —
  the record-predicate grammar does not apply where there is no record.
- Section visibility evaluates over the same record; a hidden section
  hides its fields (the write path evaluates the field's effective
  visibility = its own condition AND every ancestor section's).

### 5.4 Deliberately excluded (recorded — every operator is a surface)

- `matches` (regex) inside conditions — value comparisons only.
- Cross-field arithmetic, string functions, date math, `now()`/`today`
  as a condition operand (the `minDate`/`maxDate` `"today"` keyword is
  the single sanctioned dynamic value).
- Cross-entity / cross-record references (a condition on "the
  manager's department"), principal-context predicates on form fields
  (the `access` axes cover that axis instead), computed/calculated
  fields (`04` §2's own "later"), repeatable groups, conditional
  `required`, display-only elements. All are D-P4/later candidates —
  the grammar grows by amendment, never by permissive decode.

## 6. The Component Registry — `04` §8's Contract

### 6.1 Registry inventories (code — `studio-schemas` exports)

- `WIDGET_REGISTRY` — `04` §6/§8's set: `employee-stats`,
  `leave-calendar`, `attendance-summary`, `birthday-list`,
  `announcement-list`, `employee-table`, `quick-actions`,
  `pending-approvals`, `chart`. Each entry: `{componentId, title,
  propSchema, defaultSize, requiredModule?}` — `propSchema` is the zod
  grammar `data_config` validates against.
- `NAV_ROUTE_REGISTRY` — the linkable app routes: `{routeId, path,
  permission?, module?}` (a code mirror of `apps/web`'s route table —
  the registry is the curated subset a tenant may link).
- `FIELD_BINDINGS[target]` — the bindable builtin properties per form
  target. `employee`'s registry maps binding id → `{column, valueType,
  group?, writable}`: the person fields (`firstName`/`preferredName`/
  `workEmail`/`phone`/`personalEmail`/`dateOfBirth`…), primary-employment
  fields, address block; grouped fields carry their intrinsic `group`
  (a form never un-gates it — §2.3); `writable:false` bindings (system
  mirrors like `managerId`'s computed chain) render read-only always.
  Lookup-backed builtin employee/employment bindings expose the stored
  UUID value on writes and resolve display labels through the shared
  Lookup Data contract; they never treat labels as write input.
  The registry also defines each target's **canonical default form** —
  the no-def fallback (§7.3).
- `FORM_TARGETS` (`['employee']`) · `MENU_TARGETS` (`['main-nav']` —
  the RESOLVE SURFACE vocabulary only; menu def keys are tenant-minted
  slugs per §7.1, never constrained to it) ·
  `DASHBOARD_TARGETS` (`['home']`) · `LAYOUTS` (§2.7's four) ·
  `SCHEME_NAMES` (`17` §3's names — sourced from `packages/theme`'s
  colourmap, never a second copy) · `ICON_SET` (the bounded lucide-name
  vocabulary the web chrome can render) · `PERMITTED_THEME_TOKENS`
  (§2.6's allowlist).
- Registry growth is a **code change** — new components/routes/bindings
  land in `studio-schemas` + their web/api impls in the same change; a
  def can never propose one (§6.2).

### 6.2 Reference-vs-registration — the boundary [DECIDED]

**Registered components are CODE; definitions are DATA** (`04` §8):
configuration selects + parameterizes registered components — it never
executes arbitrary React, never registers a component, a route, a field
binding, or a data source. A def's every reference (`component_id`,
`route_id`, `binding_ref`, `icon`, `scheme`, `badge.source`,
`required_permission`, `required_module`) is membership-checked against
the registries at write — the grammar literally cannot carry an
unregistered behavior. There is no `type:"custom"` escape hatch in any
grammar; the `00` §5 permanent non-goals (generic page builder,
unrestricted low-code) are enforced by what the schemas omit.

### 6.3 Write-strict / render-tolerant [DECIDED — `04` §9 detailed]

The two halves of `04` §9's graceful-degradation rule are asymmetric:

- **Write/publish is strict**: unknown registry members, grammar
  violations, cycles, unpermitted tokens → `422 VALIDATION_FAILED` with
  `details[].code` naming the grammar code — invalid config never
  lands.
- **Read/render is tolerant**: a stored def may dangle across deploys
  (a registry shrink, a module flag flip) — `04` §9's rule: unknown
  component → **skip + warn, never crash the page**. The resolved
  descriptor marks unresolvable items `{unresolved: true, reason}` and
  the renderer skips them with a console/admin-visible warning; §14's
  assertions journal the drift for repair. Data-side, §3.2's
  removed-option and §8.1's below-floor cases degrade the same way —
  raw-key render, "upgrade required" state, never a hard fail.

## 7. Definition Lifecycle — canonical record + editing copy [DECIDED]

`04` is silent on draft-vs-live; the answer shapes every write path —
decided **[2026-12-09 owner ruling, superseding the versioned-chain
model]**: each composite artifact is **one canonical record**;
lifecycle transitions update it in place; content edits to a published
artifact happen in an ephemeral **editing copy**; the audit trail is
the sole historical record (the employee-record model — a record
carries its current values; audit carries who changed what, when,
from→to). Version retention — a row per publish with `superseded`
history — is abolished platform-wide as the direction.

> **Migration posture (§7.7):** menus implement this model now;
> forms/dashboards/themes remain on the legacy versioned-chain model
> until their consumers satisfy the consumer-snapshot rule — the two
> machines coexist deliberately through the migration window.

### 7.1 The machine

```text
            create        ┌───────┐   first publish    ┌───────────┐
 ───────────────────────▶ │ draft │ ─────────────────▶ │ published │
                          └───────┘                    └─────┬─────┘
                                                             │   ▲
                                       unpublish             │   │ republish
                                                             ▼   │
                                                        ┌───────────┐
                                                        │ suspended │
                                                        └───────────┘

   published ── start editing ─▶ workspace ── publish ──▶ published
                (checkout)       (copy row)   (overwrites the
                                └─ cancel ─▶ destroyed   canonical)
```

The **workspace** is not a lifecycle state — it is a second row under
the same `key` (`is_workspace`, §2.1) created by "start editing" on a
published artifact: a copy of the canonical content plus
`base_version` = the canonical's `version` at checkout. It carries no
metadata — identity lives only on the canonical record — and it
persists until publish merges it, cancel destroys it, or the parent's
lifecycle removal destroys it (no expiry; same discipline as drafts).

- `draft` — a never-published canonical record, edited **in place**
  (nothing live to protect — the editing-copy concept does not apply).
- `published` — the live configuration, frozen between publishes: the
  only content write path is workspace → publish overwrite (§7.2);
  metadata may update in place (§7.5).
- `suspended` — offline-but-intact: content preserved verbatim,
  nothing serves. `unpublish` targets `suspended`; for menus a
  cross-chain publish suspends the incumbent the same way — the
  incumbent's content is untouched, so republishing it is the
  lightweight operational rollback.
- `version` — a monotonic **traceability counter** on the canonical
  row: increments ONLY when a publish overwrites live configuration
  (workspace → canonical, §7.2). Metadata writes — rename,
  import-applied names — are immediate, audited, and NEVER increment
  it; workspace edits and lifecycle transitions never increment it
  either. It is metadata, not a row identity — no historical rows
  exist behind it; §7.6 carries the history.
- §10 visibility is orthogonal: records archive/purge/hard-delete
  under the `studio:*` lifecycle keys; a `published` record must be
  unpublished first (archive ≠ unpublish — the one-published invariant
  stays meaningful). Hard delete follows §10 — privilege + zero
  references, no visibility-state precondition; the non-published
  status gate still applies.
- **Menus are named-target-bound [DECIDED — 2026-12-08 owner ruling,
  refined 2026-12-09]:** a tenant may hold multiple named menu
  artifacts — `name` is the tenant's label, `key` a slug minted from
  it at create and thereafter internal-only (artifact identity, audit
  keys — renames never rewrite it).
  - `name` lives on the canonical record only — a single current
    value, like an employee's name; the `studio.menu.renamed {key,
    from, to}` audit event is the history. Workspace rows carry no
    name; **no frozen name snapshots exist anywhere**.
  - **Uniqueness domain**: `name` is unique per tenant across **all
    non-hard-deleted canonical records** — active, archived, AND
    purged-restorable artifacts hold their names; only hard delete
    frees one. Enforced service-side at create/rename (the friendly
    `409 STUDIO_MENU_NAME_IN_USE`) and backstopped structurally by
    `UNIQUE (tenant_id, lower(btrim(name))) WHERE NOT is_workspace`.
  - **Restore collision**: restoring an archived (or, for permitted
    actors, unpurging a purged) artifact whose name has since been
    taken is **rejected until renamed** — the restore/unpurge path
    accepts a new `name` (rename-then-restore); there is no silent
    dedupe.
  - **Rename writes the canonical record only** + one audit event —
    the rename is live immediately and NEVER increments `version`
    (name is identity metadata; §7.6's event carries the
    traceability). Correct in every visibility state by
    construction; there are no version-row write sets and no
    historical rows to protect.
  - **Singleton publish per tenant**: at most one published menu.
    Publishing menu B **suspends** the incumbent A in the same tx —
    a status flip only; A's content is never touched. The publish
    dialog warns explicitly that publishing takes the named live menu
    offline (already `studio:publish`-gated; no confirm flag).
  - `resolve/menu` answers "the published menu" regardless of
    artifact; `'main-nav'` survives solely as the resolve-target
    constant — the API surface and cache key — never user-visible.
    The one-workspace-per-artifact invariant stays per-`key`; the only
    cross-artifact invariants are singleton publish and name
    uniqueness.
- **Target-bound kinds** (forms, dashboards — post-migration) carry
  the singleton-publish unique per `(tenant_id, key)`.
- **Named kinds** (themes) allow multiple published artifacts — the
  label is the tenant's name, `studio.activeTheme` selects among them
  (§2.6); publishing a theme never suspends a sibling.

### 7.2 Publish — the transaction

Publish validates the COMPLETE def against the current grammar +
registries (a workspace checked out under grammar v1 publishes at
whatever is current — the migrate chain runs first, §8.2), then in
ONE tx:

- **Workspace → canonical overwrite:** the canonical record's content
  is replaced in place with the workspace's content; the workspace row
  is destroyed; `version` increments; the audit event carries a JSON
  snapshot of the REPLACED content (§7.6's snapshot rule).
- **Draft → published** (first publish): the status flips; nothing was
  replaced — the event is lightweight, no snapshot.
- **Menus:** the tenant's incumbent published menu flips to
  `suspended` in the same tx — its row otherwise untouched.
- **Optimistic concurrency — fail loud [DECIDED]:** a workspace
  publish rejects `409 STUDIO_EDIT_STALE` when the canonical's
  `version` no longer equals the workspace's `base_version`.
  There is no merge: cancel, re-checkout, redo. Under the
  publish-counter rule nothing can increment `version` while a
  workspace exists (the only bumping write — publish — destroys the
  workspace in the same tx), so staleness is unreachable by
  construction; the check stays as the backstop for any future
  direct-canonical write, not as a reachable guard.
- The publish race resolves on the partial uniques (loser →
  `409 STUDIO_PUBLISH_CONFLICT`).
- A publish that would dangle a reference — e.g. a bound
  `custom_field_definitions` row archived mid-edit — is a `422` at
  publish, not a runtime surprise (liveness re-checked at publish —
  `03` §10's reference-validation rule applied to config).

### 7.3 Built-in default — the no-def surface [DECIDED]

Every target has a **code-defined default** — `FIELD_BINDINGS[target]`'s
canonical form (labels, order, groups), the code nav (`config/nav.ts`),
the `default` scheme, `left-sidebar`. A def's ABSENCE means built-in —
**no def seeds ship** (§16): a fresh tenant runs on code defaults until
it publishes an override. Resolved descriptors carry
`source: 'builtin' | 'definition'` so consumers can distinguish.

### 7.4 The resolved descriptor — the consumer contract [DECIDED]

Consumers never open def tables. `shared/studio/` resolves
`(kind, key/target, surface-axis)` → a compiled descriptor: published
content with field defs in-lined (atom resolution), grammar attached,
axis-filtered (fields/items the caller's axes + permissions can't see
are omitted server-side — descriptors are born filtered, never
full-then-hidden), registry metadata resolved (component titles, option
labels, ref display names), `unresolved` marks per §6.3. Tenant-scoped
config cache with invalidation-on-write (`02` §9) — defs are hot reads
by definition.

### 7.5 The editing copy + record lock [DECIDED]

- **The editing copy is a persistent draft, not a lock [DECIDED —
  2026-12-30 owner ruling, supersedes the 2026-12-09 ownership-scoped
  workspace lock]:** it belongs to the artifact, not to whoever opened
  it. Any user with `studio:write` may continue or discard it, and any
  user with `studio:publish` may publish it. It ends only by publish,
  discard (`cancel-edit`) or removal of the artifact — never because an
  edit session ended.
- **Who is editing is the record lock's business.** Menus register the
  lockable record type `studio.menu` and follow the record-lock rules
  below like every other module. The lock is always on the canonical
  record's id, so it outlives the copies underneath it. Force-unlocking
  never touches the editing copy.
- **`rowversion` is the safety check (`02` §10.1).** Saves, publish and
  discard of an editing copy take the copy's own `expectedRowversion`; a
  stale one is refused with `current`. The canonical record's token is
  refused for publish and discard while a copy exists: it cannot vouch
  for content it does not hold.
  A save answers with the row exactly as it wrote it, read before its
  row lock is released, so "Save & publish" can never carry along a write
  that landed in between.
- **In the browser, publish, discard and the labels-tab quick write hold
  the lock while they run**, so they do not take the content away from
  someone who is editing it. They take it even inside the user's own edit
  session, which an administrator may have unlocked since. A user who may
  publish but not edit cannot take the lock and publishes without it. As
  with saves, the API itself never requires the lock.
- **Publish and discard are decided on the content they affect.** The
  versions grid shows identity and status only, so its actions bring the
  content into view and the decision is made there.
- **An archived menu cannot be locked or edited.** An import may still
  leave it an editing copy, which can be discarded without a lock. That
  discard says so (`expectedVisibility: "archived"`), and is refused with
  `STUDIO_DEF_STATE_INVALID` once the menu has been restored: a restore
  leaves the copy's `rowversion` alone, so the version cannot tell.
- **Canonical content writes are workspace-scoped:** while a
  workspace exists, direct canonical content writes are blocked for
  everyone, because the workspace is then the artifact's only content
  write path (a canonical write the later publish overwrites would be
  silently lost). The labels-tab in-place label edits on a published
  menu fall under this rule: publish or discard the copy first.
- **Metadata vs content [DECIDED]:** metadata (`name`, description,
  labels) applies DIRECTLY to the canonical record — even while
  published — landing an audit event but NEVER incrementing
  `version` (name is identity metadata; the event is the
  traceability). Metadata is live config, not the copy's content, so a
  rename takes effect immediately and survives a later discard; because
  it cannot move `version`, it can never stale an open copy.
  Content changes always route through the workspace.
- **Never-published artifacts have no workspace concept** — the
  canonical record is simply `draft`, edited directly under the same
  record lock.
- **Record locks are a platform capability [DECIDED —
  2026-12-28].** The platform concurrency model is two-tier [`02`
  §10.1]: the optimistic `rowversion` precondition is the ALWAYS-ON
  integrity layer on every mutable row; the pessimistic edit-lock is
  an OPTIONAL layer that prevents wasted editing effort and carries no
  integrity (`03` §8 RecordLock).
- **Record-lock rules [DECIDED — 2026-12-28, supersedes the TTL
  ruling]:**
  - A record type opts in at registration; its own edit rule decides
    who may take a lock.
  - Edit takes the lock and reloads the record; save, cancel or
    leaving the page releases it. The holder resumes their own lock
    from another tab or after a crash.
  - **Locks do not expire.** A timeout would hand a record to someone
    else while its editor is still working. An administrator with
    `record-locks:unlock` force-unlocks instead, audited as
    `record.edit-force-unlocked`.
  - Saves are never rejected for lacking a lock. After a force-unlock
    the first user's save is still checked by `rowversion`.
  - The module removes the lock when its record is archived, purged,
    deleted or erased.
  - API: `POST /record-locks` (`409 RECORD_LOCKED` with holder and
    time) · `DELETE /record-locks/{recordType}/{recordId}` ·
    `GET /record-locks` (`record-locks:read`) ·
    `POST /record-locks/{id}/force-unlock` (`record-locks:unlock`).
    Both administrator roles hold both keys; existing tenants receive
    them through `seed refresh`.
- **The Locked Records page [DECIDED — 2026-12-28]** shows record type,
  record id, holder, time and Unlock — never record contents —
  including Studio menus and locks whose module is no longer installed.

### 7.6 Audit — the event catalog [DECIDED — 2026-12-09]

Audit is the sole historical source of truth — lifecycle/business
events only, one row per event, same-tx as the state write:

`created` · `edit-started` · `edit-cancelled` · `metadata-updated` ·
`renamed` (name-bearing kinds — `{key, from, to}`) · `published` ·
`unpublished` · `suspended` · `archived` · `restored` · `purged` ·
`unpurged` · `hard-deleted`. A force-unlock audits as
`record.edit-force-unlocked` on `studio.menu` (§7.5).

- `published` carries `{key, fromVersion, toVersion, actor, at}` —
  plus a **JSON snapshot of the replaced content** when the publish
  overwrote live content. First publish replaces nothing →
  lightweight event. Snapshots answer destruction: suspend/unpublish
  retain the artifact intact and stay lightweight.
- `edit-started` and `edit-cancelled` mark the editing copy being opened
  and discarded, not edit sessions. `edit-cancelled` is lightweight — no
  content snapshot, by the same logic.
- **NO audit rows for individual workspace edits** — intermediate
  states never affected the business; per-edit audit would recreate
  version history through the audit system, which this model
  deliberately abandons.

### 7.7 Per-kind cardinality & migration posture [DECIDED]

| Kind | Publish cardinality | Lifecycle model |
|---|---|---|
| menus | ≤1 published per tenant — publish suspends the incumbent | **canonical + workspace — now** |
| themes | many published (named library; `studio.activeTheme` selects) | legacy versioned — until migrated |
| forms | 1 published per `(tenant_id, key)` target | legacy — migrates ONLY under the consumer-snapshot rule below |
| dashboards | 1 published per `(tenant_id, key)` target | legacy — until migrated |

- **Consumer-snapshot rule [DECIDED]:** a composite kind migrates to
  this lifecycle only after its consumers snapshot consumed content
  at consumption time — historical-fidelity consumers must never rely
  on a def row being frozen. Forms therefore wait for submission-time
  form snapshots before migrating; menus/themes/dashboards have no
  retained-history consumer.
- **The legacy model** (pre-migration kinds): a row per version —
  `draft → published → superseded`; `revise` mints `version+1` with
  the published content copied; `superseded` rows are immutable
  retained history and the rollback source; `unpublish` demotes to
  `superseded`. `superseded` is a state of the legacy machine only —
  the new model has no counterpart and mints no version rows.
- Menus leave the shared versioned-composite machinery — the new
  lifecycle lands on a generic canonical+workspace service built to
  absorb the other kinds as they migrate (shared concerns — advisory
  locks, audit writes, idempotency, visibility transitions — are
  extracted as reusable helpers, not duplicated).

## 8. `schemaVersion` & Config Lifecycle (`04` §9)

### 8.1 Version semantics [DECIDED]

`schema_version` is the **grammar version** of the def's payload shape —
`03` §7's required column: product upgrades may need to migrate
*definitions*, not just tables. `studio-schemas` pins
`SCHEMA_VERSIONS = {field:2, form:1, menu:1, dashboard:1, theme:1}`.
Field grammar v1 is frozen exactly as §3.1's original non-lookup list;
field grammar v2 is additive and adds only `lookup-data-ref` and
`lookup-data-multi-ref`. The other grammars remain at `1`.

- **Writes always store the current version.** Drafts mint/patch at
  current; publish normalizes to current (§7.2).
- **Reads tolerate `[floor, current]`**: each kind keeps a decoder per
  released version in the package's `DECODERS` registry; a stored
  version older than current decodes under its own grammar — the
  resolve path never rejects a readable version.
- **Floor policy**: `floor = min(DECODERS[kind])`. A stored def below
  the floor is unreadable-by-contract → §14 finding + the resolved
  descriptor renders the "definition needs upgrade" state (§6.3's
  tolerance — never a crash). For fields the floor is v1 and current is
  v2; because v2 is additive, v1 definitions decode without a rewriting
  migration and writes/publishes normalize to v2.
- **Newer-than-current** (an import from a newer instance, a
  self-hosted downgrade) → `422 SCHEMA_VERSION_UNSUPPORTED` — the
  engine never guesses at a grammar it doesn't ship.

### 8.2 Migration posture — expand-contract for payloads [DECIDED]

Migrate-on-publish/import, NOT migrate-on-read: `studio-schemas` carries
`migrateDef(kind, content, fromVersion) → content@current` as pure
versioned step functions (expand-contract inside the payload — the `14`
§3 posture applied to config rows: additive steps, no silent drops).

- **Publish upgrades**: `draft@1 → publish under grammar 2` migrates the
  content through the chain, stores `schema_version=2`, audits the
  upgrade (`studio.def.schema-upgraded` in the publish row's payload).
- **Reads never rewrite** — tolerant decode means the stored row stays
  old until its next publish; that's the point (a read must not mutate
  what it reads; an eager `studio.schema-upgrade` sweep is a recorded
  deferral — the publish seam covers it).
- Tenant clone/promotion (`04` §9's row-scoped copy) exports at CURRENT
  grammar; import re-runs validation + migration against the target
  engine.

### 8.3 Export / import (`04` §9)

- `GET /studio/definitions/export?kinds=` → `{formatVersion:1,
  exportedAt, tenantId, defs:[{kind,key,version,schemaVersion,content,
  publishedAt}]} — **published defs only** (workspaces/drafts are
  working state; the promotable artifact is the live surface). Menu
  defs additionally carry `name` read from the canonical record; on
  import the name lands as stored — live uniqueness is enforced at
  create/rename, never as a bundle invariant. Row-scoped by RLS — a
  tenant's own rows, never cross-tenant.
- `POST /studio/definitions/import` `{bundle, mode:'dry-run'|'apply'}`:
  dry-run validates the whole bundle against current grammars +
  registries and reports per-def `{key, action:'create'|'replace',
  migrated, errors[]}`; apply routes each def through the artifact's
  lifecycle — on the canonical model an existing workspace takes the
  imported content, no workspace → one is checked out from the
  canonical record, and a never-published artifact's draft canonical
  is updated directly. The imported name applies to the canonical
  record IMMEDIATELY under §7.1's uniqueness rules — audited via
  `renamed`, permanent (it survives a later cancel: it was never
  session content), and never increments `version` — so the name
  write must land BEFORE a fresh workspace is minted and can never
  stale an existing one. Imports ignore the §7.5 record lock, like every
  import; the bumped `rowversion` makes an editor's next save conflict.
  Import never live-flips a tenant's config
  (publish stays a tenant act); legacy-model kinds keep their
  draft-landing semantics until migrated.
- The bundle carries `formatVersion` (the envelope's own version — the
  `14` §5 export precedent), never tenant ids inside `content` —
  defs promote env-to-env key-stable (field `key`s, not uuids, are the
  cross-env identity — §4.1's keyed-by-`key` choice is what makes value
  rows promotable).
- Lookup field definitions promote `config.listCode` as the portable
  binding. Import validates that the target tenant has an active,
  non-archived list with that code before a new definition can apply.
  When the imported key already exists, the imported `listCode` must
  match the existing frozen binding exactly; a different code is a
  prohibited rebind, not a replacement. Tenant-created Lookup Data value
  UUIDs are tenant-local and are never rewritten to match another tenant;
  stored host values do not port as a side effect of definition import.

### 8.4 Graceful degradation — `04` §9 verbatim posture

Unknown component → skip + warn · dangling registry ref → skip + warn +
finding · removed option → raw-key render + hint · below-floor def →
"upgrade required" state · dangling `studio.activeTheme`/`studio.layout`
setting → built-in fallback + finding. Every degradation is visible (the
descriptor's `unresolved` marks + §14 findings) and reversible — never a
crash, never silent data loss (`04` §9, `00` §4's "safe").

## 9. Permissions & Access Axes

### 9.1 `studio:*` keys [DECIDED — module specs name their keys]

`studio:read` · `studio:write` · `studio:publish` · `studio:archive` ·
`studio:restore` · `studio:purge` · `studio:hard-delete` — the §10
convention's verb set applied to the studio surface:

- `studio:read` — the studio surfaces (builders, definitions, layout
  selection) + `GET /studio/registry`. Resolved descriptors are NOT
  behind this key: §10.2 has every employee's chrome and host forms
  consuming `resolve/*` at session paint, so those reads are
  authenticated-only and the §7.4 per-caller born-filtering is their
  content protection (a route gate here only decided whether ordinary
  staff received tenant configuration at all).
- `studio:write` — def + field create/patch, `studio.layout` +
  `studio.activeTheme` settings, import.
- `studio:publish` — publish/unpublish/apply — the live-flip act gets
  its own key (the `leave:approve` precedent: draft-editing and
  shipping are different authorities).
- `studio:archive|restore|purge|hard-delete` — §10's lifecycle verbs on
  def/field rows.
- One namespace for the whole surface [DECIDED]: config admin is one
  persona in V1 (tenant-admin); per-surface key splits
  (`studio-fields:*` …) are a recorded deferral — the keys exist to be
  split if a deployment asks, the vocabulary doesn't pre-fragment.
- `tenant-admin` + `system-administrator` hold all seven at seed
  (§16); `manager` holds none (studio is admin surface — no
  manager-config axis in Phase 4).
- Def-level `required_permission` fields (menu items, widgets) reference
  the EXISTING permission vocabulary — validated as known keys at write
  (`permission-unknown`); they narrow rendering, never grant (§2.4).

### 9.2 Field access axes [DECIDED]

A custom field's audience is its def's `access` — config on the
`custom_field_definitions` row (not per-form-field: axes are the field's
intrinsic audience):

```json
"access": { "read": "admin|self|manager|permission:<key>",
            "write": "admin|self|manager|permission:<key>" }
```

- `admin` (default) — tenant-admin surface only. `self` — the subject
  employee's linked user (the `13` §1 self axis). `manager` — the
  `team:read` subtree holder over the subject (`03` §9's manager scope).
  `permission:<key>` — holders of the named key (scope-bound grants
  resolve normally).
- Axis narrowing is monotone — `write ⊆ read` always (a write-axis the
  reader can't read is a grammar violation at write); `self`/`manager`
  write axes on grouped fields still intersect the group keys (§4.4);
  a `self`-writable grouped field stays admin-side until the
  approval-gated PATCH consumer lands (D-P3-3's carry — §11).
- Axes evaluate on the principal over the subject's record — the
  descriptor is filtered per-caller (§7.4); ESS never receives a field
  its caller's axis excludes.

### 9.3 The §8.3-style matrix row [DECIDED]

| Surface | tenant-admin / sysadmin | manager | self (linked user) |
|---|---|---|---|
| Studio defs + builders (`studio:*`) | all keys | — | — |
| `studio.layout`/`studio.activeTheme` settings | `studio:write` | — | — |
| Custom values — ungrouped, `access.read=admin` | read+write | per `manager` axis only | per `self` axis only |
| Custom values — grouped | read+write under `<group>:*` | axis ∩ group | axis ∩ group |

## 10. API Surface

### 10.1 Studio admin (platform REST — `02` §10 conventions)

```text
GET/POST /studio/fields · GET/PATCH /studio/fields/:id
  + POST /:id/{deactivate,activate,archive,restore,purge,unpurge}
  + DELETE (§10 gate — zero form-bindings AND zero stored values)
GET/POST /studio/forms · GET /studio/forms/:id
  + POST /studio/forms/:id/revise        -- published → new draft version
                                           (legacy-kind verb — menus use /edit, §7.7)
  + PATCH /studio/forms/:id              -- draft content save (one tx tree)
  + POST /studio/forms/:id/publish · /:id/unpublish
  + POST /studio/forms/validate          -- dry-run grammar check
  + lifecycle verbs + DELETE per §10 (non-published records)
GET/POST /studio/menus · GET /studio/menus/:id — create is
  name-bearing (`{name}` → slug + draft canonical); the new-lifecycle
  verb set: POST /:id/edit · /:id/cancel-edit · /:id/publish ·
  /:id/unpublish — multiple named artifacts per tenant, one published
  across them (§7.1); the §7.5 lock applies
GET/POST /studio/dashboards · …same verb set (key 'home')
GET/POST /studio/themes · …same verb set + POST /:id/apply
GET/PUT /studio/layout                   -- the §2.7 selection
GET /studio/registry                     -- §6.1 inventories (builder palette)
GET/POST /studio/definitions/export · /import   -- §8.3
```

Conventions: canon envelope + cursor + request IDs + `Idempotency-Key`
on row-minting mutations (`02` §10, `13` §5's replay posture — def
creates carry the key the same way `leave_requests` does); keys per §9.1
enforced server-side on every route (`07` §2).

### 10.2 Resolve (consumer reads)

```text
GET /studio/resolve/form?target=employee&surface=admin
GET /studio/resolve/menu          -- merged nav descriptor
GET /studio/resolve/dashboard?key=home
GET /studio/resolve/theme         -- applied theme tokens + scheme
GET /studio/resolve/layout        -- the selection
```

Resolved descriptors (§7.4), axis-filtered per caller. The admin
employee-form surface consumes `resolve/form?target=employee`; the web
chrome consumes `resolve/menu|dashboard|theme|layout` at session paint
(post-auth — the `17` §6 pre-paint rule is served by the client-cached
last-known theme + immediate correction, recorded so no one invents a
pre-auth config surface: tenant theme can't be known before tenant
resolution).

### 10.3 Error vocabulary [DECIDED]

`VALIDATION_FAILED` (422 — grammar violations carry
`details[].{path, code}`; the code vocabulary: `unknown-component` ·
`unknown-route` · `unknown-binding` · `unknown-field` · `option-unknown`
· `condition-cycle` · `depth-limit` · `leaf-limit` · `bad-operator` ·
`bad-value-type` · `icon-unknown` · `scheme-unknown` · `layout-unknown`
· `token-unknown` · `token-not-permitted` · `axis-unknown` ·
`permission-unknown` · `module-unknown` · `hidden-field` ·
`read-only-field` · `unbound-field` · `group-denied`) ·
`STUDIO_DEF_NOT_FOUND` · `STUDIO_DEF_STATE_INVALID` (409 — edit a
non-draft, publish a non-draft, start-editing under a live
workspace) ·
`STUDIO_PUBLISH_CONFLICT` (409 — the partial-unique race) ·
`STUDIO_EDIT_STALE` (409 — canonical `version` moved past the
workspace's `base_version`, §7.2; unreachable under the
publish-counter rule, retained as the backstop) ·
`STUDIO_MENU_CONCURRENT_MODIFICATION` (409 — `02` §10.1) ·
`STUDIO_MENU_NAME_IN_USE` (409 — §7.1's name domain) ·
`STUDIO_FIELD_KEY_IN_USE` (409 — across all visibility states, §10) ·
`STUDIO_FIELD_FROZEN` (422 — §3.2 frozen axes) · `STUDIO_FIELD_REFERENCED`
(409 — the hard-delete gate) · `SCHEMA_VERSION_UNSUPPORTED` (422 — §8.1)
· `STUDIO_IMPORT_INVALID` (422 — bundle-level) ·
`STUDIO_THEME_NOT_PUBLISHED` (422 — applying an unpublished theme) ·
`STUDIO_IDEMPOTENCY_CONFLICT` (409 — foreign key reuse, the `13` §5
posture) · `PERMISSION_DENIED`.

## 11. ESS Surface [DECIDED + F-CONFIG-5]

`13` §1 carries no studio rows — the Phase-4 ESS seam is the employee
profile's custom fields, delivered **additively inside `13` §2's rules**
(new optional fields/endpoints inside v1 — the `13` §1 amendment lands
with the consumer card per the leave.md `13`-v0.6/v0.7 precedent;
**F-CONFIG-5** records the rows so canon mirrors them):

| Proposed `13` §1 row | Semantics |
|---|---|
| `GET /bff/v1/forms/{target}` | The axis-filtered resolved descriptor — §7.4's shape verbatim; `{target}` = `FORM_TARGETS` member. The ESS profile renders its `self`-readable fields from this — never a full descriptor to filter client-side. |
| `me/profile` payload gains `customFields` | The subject's values the caller's axes + groups permit — keyed by field `key`, §3.1 shapes; grouped keys need the group read grant (omitted silently otherwise — §4.4's omit posture). |
| `PATCH me/profile` gains `customFields` | Per-key merge under §4.2's write discipline — `self`-writable ungrouped fields only; a grouped or non-self field rejects per-field `422`. |

- **Grouped self-writes ride the approval seam** — `13` §1's
  approval-gated PATCH class + D-P3-3's consumer own the
  `financial`/`identity`-grouped self-edit; Phase 4's ESS write surface
  is ungrouped `self`-axis fields (the axis vocabulary already names the
  gate — the consumer lands the mechanism).
- **Capabilities**: no new `modules.*` flag — `modules.profile` covers
  the profile surface (the `13` §3 honesty rule: nothing unshipped
  advertises); a `studio` flag is admin-surface, not ESS vocabulary —
  recorded.
- Errors: the §10.3 field codes verbatim — `hidden-field`,
  `read-only-field`, `unbound-field`, `group-denied` inside
  `VALIDATION_FAILED.details`; foreign targets 404.

## 12. Consumer Integration Seams

- **Employee admin form** (`apps/web` + `hrm`): `resolve/form?target=
  employee&surface=admin` drives the employee detail/edit surface —
  builtin bindings render the canonical fields, custom bindings render
  per their def; `PATCH /employees/:id` accepts the `customFields`
  sub-object under §4.2's discipline (the `hrm` write path reaches the
  validator through `shared/studio/` — §1's engine placement; no
  `hrm → studio` edge exists to violate).
- **Lookup Data runtime consumption**: custom lookup renderers obtain
  currently selectable options through
  `GET /lookup-data/options/:listCode` (and a future dedicated dependent
  control may use the documented child-options endpoint). Renderers and
  read projections resolve stored UUIDs through the shared resolution
  contract; they never query `lookup_data_*` tables and never implement
  module-specific label resolvers. Studio's visibility/read-only/write
  rules still govern the consuming field — lookup option access is a data
  primitive, never field authorization.
- **ESS profile** — §11's rows.
- **Directory** (`/bff/v1/directory`) — custom fields are NOT on the
  §8.3 allowlist's directory surface in Phase 4 (a `manager`-axis
  field's team-surface is the team views; directory exposure is a D-P4
  deferral).
- **Chrome**: `resolve/menu` merges over `config/nav.ts` (§2.4);
  `resolve/dashboard?key=home` feeds the dashboard mount; `resolve/theme`
  + `resolve/layout` drive `17` §6's mechanism + the shell selection.
- **Imports** (`employee-core` §7): custom-field columns are NOT in the
  Phase-4 importable registry — recorded deferral (the fixed column
  registry stays canon fields; a `customFields.*` mapping rule is
  future spec work — D-P4).
- **NotificationTemplate** — `03` §8 flagged studio ownership for
  Phase 4 at its introduction; it stays a `03` §8 platform entity —
  template editing mounts under studio in a later card, not this spec
  (§18).
- **Metering/webhooks**: no studio event feed this phase (§13);
  `14` §4 counts `activeEmployees` — defs are not metering inputs.

## 13. Audit & Events [DECIDED]

- Every state write lands a same-tx `AuditLog` row (`03` §8; `07` §7
  names "config changes" audit content; `04` §9 mandates it):
  `studio.field.{created,updated,activated,deactivated,archived,
  restored,purged,hard-deleted,unpurged}` · `studio.def.{created,
  updated,metadata-updated,renamed,edit-started,edit-cancelled,published,
  unpublished,suspended,archived,restored,purged,unpurged,hard-deleted,
  schema-upgraded}` (per-kind `entityType` — §7.6's catalog governs the
  canonical model; `updated`/revise-era semantics remain for legacy
  kinds until §7.7 migration) ·
  `studio.layout.changed` · `studio.theme.applied` ·
  `studio.definitions.{exported,imported}` · `employee.customfield.read`
  (non-owner grouped reads — §4.4) · value writes ride the host's own
  audit rows with `customFields.<key>` dotted paths (§4.2).
- §10 lifecycle transitions audit per §10's rule — purge carries the
  reason in payload, hard delete carries the pre-delete snapshot.
- **No outbox events in Phase 4** [DECIDED]: def changes have no domain
  subscriber — invalidation is in-process (`02` §9's config cache), and
  `06` §6's webhook surface is Phase 5 anyway. Adding `studio.*` outbox
  types now would mint events nobody consumes; recorded for the Phase-5
  webhook card to revisit if it wants a config-change feed (D14's
  mechanism is ready — the decision is deliberately scoped).

## 14. Jobs & Consistency Assertions

No new sweeps — the studio lane rides the existing `consistency.check`
consumer (the P3-T6 domain lane; findings journal to
`consistency_findings`, `consistency:read` gated):

| # | Assertion class | Severity |
|---|---|---|
| S1 | Stored def payload fails decode under its recorded `schema_version` — grammar drift/integrity | error |
| S2 | Published def references unresolvable registry members (`component_id`/`route_id`/`binding`/`icon`/`scheme` — the registry shrank under it) — §6.3's tolerance renders, the finding names it for repair | warning |
| S3 | One-published invariant — >1 `published` per the kind's cardinality scope (`(tenant_id, key)` target-bound, tenant-wide for menus — §7.7; the partial unique is the guarantee, this is the belt) | error |
| S4 | Orphaned values — `custom_fields` keys with no live `custom_field_definitions` row (def archived → warning; hard-deleted → the values are permanently orphaned) | warning |
| S5 | Value-vs-def conformance — stored values failing the live def's type shape, option membership, or reference existence (§3.2's shrink-safe drift; `type` can't drift — it's frozen). A retained Lookup Data value that is merely inactive/archived is valid history, not drift; wrong-list drift has no design path because `config.listCode` is frozen at creation | warning |
| S6 | Dangling settings — `studio.layout`/`studio.activeTheme` naming no enum member/published def (the §8.4 fallback engaged) | warning |
| S7 | Def `schema_version` below the decode floor — "upgrade required" rendered (§8.1) | error |
| S8 | File refs inside `custom_fields` blobs pointing at non-clean/deleted `file_objects` — §4.3's serving gate | warning |
| S9 | Canonical/workspace shape — >1 canonical or >1 workspace per `(tenant_id, kind, key)`; a workspace without its canonical record; `name` on a workspace row (§7.5) | error |

Findings → `last_error` + the findings surface — never silent (the
leave §6.4/P3-T6 posture).

## 15. Migration-Shaping Notes

- New tenant-scoped tables: `custom_field_definitions` ·
  `form_definitions`, `form_sections`, `form_fields` ·
  `menu_definitions`, `menu_items` · `dashboard_definitions`,
  `dashboard_widgets` · `theme_definitions`, `theme_tokens` — nine
  tables, all `(tenant_id, id)` PKs, RLS + `FORCE`, §10 visibility,
  `policy-coverage.json` enumeration + `ERASURE_MANIFEST` entries in the
  same change (scope `tenant` — defs are tenant property, not subject
  data). `employees.custom_fields jsonb NOT NULL DEFAULT '{}'` is the
  `03` §5 host amendment (F-CONFIG-3) — no manifest row needed: values
  die with the host.
- **FK postures [DECIDED]:** children (`*_sections`/`*_fields`/
  `*_items`/`*_widgets`/`*_tokens`) → parent version row `CASCADE`
  (content rows of one version — §10's dependent-children rule).
  `form_fields.custom_field_definition` → composite `RESTRICT` (config
  is never disposable — archive works, delete gates). Ref-value columns
  inside `config`/`overrides`/blobs are value refs, no FK (the same
  posture as any JSONB content).
- **Uniques [DECIDED]:** `custom_field_definitions (tenant_id, target,
  key_normalized)` forever-reserved; canonical-model kinds: `(tenant_id,
  key) WHERE NOT is_workspace` (one canonical record), `(tenant_id, key)
  WHERE is_workspace` (≤1 editing copy), `menu_definitions` folded
  `(tenant_id, lower(btrim(name))) WHERE NOT is_workspace` (§7.1's name
  domain), singleton-publish `(tenant_id) WHERE status='published'` for
  menus / `(tenant_id, key)` for target-bound kinds (themes hold named
  published defs — §7.1); legacy-model kinds keep `(tenant_id, key,
  version)` + the one-draft partial unique until migrated (§7.7); `theme_tokens
  (theme_definition_id, token)`; `menu_items`/`form_sections`/
  `form_fields`/`dashboard_widgets` per-parent `key` unique.
- **Grant postures [DECIDED]:** standard DML on all nine (defs are
  admin content — no append-only ledgers; canonical frozen-between-publishes +
  workspace ephemerality are app-enforced, the `04` §9 audit trail is
  in `audit_logs`).
- Under the bounded pre-first-release Lookup Data cutover, migration
  `0072_business_custom_field_definitions.sql` rewrites its type CHECK in
  place so the final fresh-database shape includes `lookup-data-ref` and
  `lookup-data-multi-ref`. There is no CHECK-compatibility shim, backfill,
  or legacy reader; disposable development/test databases reset rather
  than preserve checksum history (`14` §3).
- `schema_version NOT NULL` on every def table — `03` §7's rule,
  children included (they decode under their version row's grammar; the
  column is uniform).

## 16. Seeds [DECIDED]

- `studio:*` keys on `tenant-admin` + `system-administrator` (both admin
  roles hold every seeded key — the seed-canon convention; existing
  tenants converge via `seed refresh`); `manager` unchanged.
- **No definition seeds** — §7.3's built-in default IS the fresh-tenant
  surface: zero defs mean code defaults everywhere; a tenant's first
  publish is its first override. Demo fixtures (a sample field def +
  bound form + a themed dashboard) are the optional demo-seed lane
  (`08` §9 — fictional only, `00` §3).

## 17. Cross-Cutting Rules

- **Audit**: §13's vocabulary — every state write same-tx; lifecycle
  transitions per §10's audit rule.
- **Consistency job**: §14's classes ride `consistency.check` — findings
  never silent.
- **Erasure**: def tables register `ERASURE_MANIFEST` scope `tenant` in
  the migrating change; `custom_fields` values ride the host's entry;
  §4.3's file-refs obligation lands on the manifest's file-refs
  collection.
- **Cache**: tenant-scoped config cache + invalidation-on-write (`02`
  §9); cache keys tenant-prefixed.
- **Record locking**: §7.5 — menus use the platform record lock
  (`studio.menu`); the editing copy carries no lock of its own.
- **Consumer snapshots**: §7.7's rule — a composite kind migrates only
  after its consumers snapshot consumed content at consumption time.
- **Metering**: none — `14` §4's metric set unchanged.
- **WCAG**: builder output meets the AA target (`04` §3, `08` §7) —
  rendered forms carry labels/help-text/ARIA from the descriptor.

## 18. Non-Goals (Phase 4)

- The workflow definitions graph (`WorkflowDefinition`/`Version`/`Node`/
  `Transition` — `03` §7, `06` §1) and `ReportDefinition` (`06` §3) —
  Phase 5; `workflow-reporting.md` is this phase's authored-spec card.
- `04` §2's later list — formula/calculated fields, rich text,
  repeatable groups; the §5.4 exclusions (conditional `required`,
  `matches` in conditions, cross-entity predicates, display-only
  elements, external-URL menu items, multi-dashboard targets,
  per-target multi-form variants, directory custom-field exposure,
  custom-field CSV-import columns).
- Per-user theme overrides (`17` §9 D-th-3) · freeform colour tokens
  (`17` §8's MAY-door) · white-label mark removal (`04` §7 + `12` §§2–3
  — premium + trademark, not a theme setting) · visual workflow designer
  (`12` §3 premium) · `NotificationTemplate` studio editing (§12's
  recorded flag — a later card) · `studio.*` outbox event feed (§13) ·
  an eager schema-upgrade sweep (§8.2) · per-surface `studio-*:*` key
  splits (§9.1).
- Lookup parent/child enforcement or dependent-control UI inside Studio,
  migration of inline select/radio options into Lookup Data, automatic
  creation of missing lookup values, field-scoped lookup authorization,
  and any new capability on the legacy `/studio/fields` surface beyond
  compile/compatibility survival. Lookup types belong to this Dynamic
  Form Configuration Engine grammar; the underlying Custom Fields APIs
  remain supported while the legacy surface's removal is handled
  separately.
- Generic page-builder architecture, unrestricted low-code, arbitrary
  CSS/JS/SQL/HTML — permanent (`00` §5), restated as the spec's floor.
- Per-kind lifecycle migrations (§7.7 — forms await submission-time
  snapshots).
- `03`/`04`/`00`/`09`/`13` canon EDITS — findings live in §19 and the
  phase-4 backlog's deferred section, never edits here.

## 19. Findings for Canon (recorded — not edited)

| # | Finding | Disposition needed |
|---|---|---|
| F-CONFIG-1 | `03` §7 names config entities without column detail — this spec owns the detail (the F-LEAVE-4 posture: the module spec details per the authoring rule). | `03` §7 SHOULD mirror the §2 shapes at its next edit — no content ruling needed. |
| F-CONFIG-2 | `03` §7's provisional `CustomFieldValue` polymorphic shape retires — §4.1 resolves the eval to JSONB-on-host (`employees.custom_fields`); the provisional paragraph + entity name are stale. | `03` §7 amendment: replace the provisional `CustomFieldValue` paragraph with the §4.1 posture; the uniqueness rule stands satisfied semantically (key↔id 1:1, keys unique per object). |
| F-CONFIG-3 | `employees` carries no `custom_fields` column — the host needs it for values to exist. | `03` §5 amendment: `employees.custom_fields jsonb NOT NULL DEFAULT '{}'` — additive expand-contract; lands with the first Phase-4 migration. |
| F-CONFIG-4 | `03` §7 names no layout entity — §2.7 rules layout is a `TenantSetting` selection (`studio.layout`), which `04` §4's "selects — never injects" supports; canon lists entities, not this posture. | `03` §7 SHOULD mirror the selection posture at next edit (or a `LayoutDefinition` entity is a `00` §9 raise — recorded, not preferred). |
| F-CONFIG-5 | `13` §1 carries no studio rows — §11's descriptor + `customFields` payload/patch rows need canon rows to be contract-true (additive under `13` §2). | Landed with P4-T6 — `13` v0.9 §1 carries the §11 rows verbatim, additive under `13` §2. |
| F-CONFIG-6 | `03` §9's group table describes typed-column coverage — §3.3 rules custom values take the group's permission+audit half only (no `dek1.` sealing inside JSONB). | `03` §9 mirror note at next edit: dynamic values carry scoped-permission + audit gating, never the sealed-column shape. |

Any of these being rejected at review downgrades to its recorded
fallback inside the card that lands the schema — the spec's normative
text stands under the amendment assumption.
