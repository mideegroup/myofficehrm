# myOfficeHRM — Phase 6 Backlog — Attendance Core

<!--
status: normative planning artifact — cards reference canon/spec; canon/spec wins on conflict
version: 0.3
owner: product owner
last-updated: 2027-01-01
-->

Phase 6 (`09` §8, verbatim): **"Attendance core — clock events ·
timesheets · shifts basic · overtime · corrections · approval —
consuming leave day-status per `05` §4. `payroll-engine.md` +
`statutory-pack-contract.md` specs authored during this phase."**

The authored build spec is `docs/spec/modules/attendance.md` (P5-T11) —
**the normative contract**. This backlog sequences its implementation;
where this file and the module spec diverge, the module spec wins and
the backlog is corrected. The Phase-5 precedent applies: spec-carrying
cards land after the spec, deferred cards return as their own evals, and
no tenant-facing configuration ships without its full admin lifecycle
(`00` §3).

Assumed-module order check (`09` §8): employee-core, leave, workflow,
reporting, and webhooks are the only modules attendance consumes.
Payroll implementation does **not** open here; payroll consumes the
attendance segment contract only when its own authored spec and phase
permit it. Biometric/device providers, geofencing, advanced rostering,
and project time tracking remain non-goals.

The owner-approved Lookup Data program (`00` §6 D27) is sequenced as a
pre-Phase-6 gate: RD-T0…RD-T5 land before the first attendance
implementation card opens. Phase-6 cards then consume only the published
Lookup Data contracts where relevant; they never read `lookup_data_*`
tables directly.

## Inherited gates — carried from earlier phases

Phase-6 cards must not silently decide these. Status per `00` §6 —
provisional items follow the recorded default or stop and raise per
`00` §9.

### `adr/0007` deferred conditions

| Cond | Gate | Where it bites in Phase 6 | Ordering constraint |
|------|------|---------------------------|---------------------|
| 11 | Jobs carry `tenant_id` + re-establish `withTenant()` context | `attendance.timesheet-close`, `attendance.day-status-recompute`, `attendance.segmentation-retry`, and consistency scans ride the P2-T9 runner contract | every new job type lands through the existing runner, not a bespoke loop |
| 12 | Scoped row export/delete + crypto-shred | every attendance table registers `ERASURE_MANIFEST` scope/mode in the migrating change | every schema card updates the manifest in the same change — coverage tests are structural |
| 5 | Weekly `pg_policies` drift audit | all new tenant-scoped tables enter `policy-coverage.json` enumeration as they migrate | every card adding a tenant-scoped table updates the baseline in the same change |

### Pending owner / carried decisions

| ID | Decision | Cards it touches | Blocking? |
|----|----------|------------------|-----------|
| D8 | Self-hosted push relay | attendance notifications remain in-app/provider-seam only; no push consumer | no — decide before first push consumer |
| D14 | Transactional outbox | all attendance state-change events append in the same transaction | no — decided posture |
| D-P4-8 | `checklists.md` authorship | none — attendance must not absorb checklist scope | no — separate card |
| D-P5-11 | CLA enforcement bot wiring | none — public-launch item | no — not a Phase-6 gate |
| D-RD-1 | Role administration must prevent removal of `lookup-data:read` | future RBAC administration hardening | no — recorded forward requirement; does not block RD-T1 seeding |

### Phase-5 closeout carry-forward

P5-T10 deliberately retained the legacy workflow reader/backfill shim
under a dated re-check (no later than 2027-01-06) because a real fleet
N−1→N retirement window does not yet exist. Phase-6 workflow consumers
use only the generalized pinned-runtime contract; they must not extend
or depend on the shim. The W4 retirement wave remains its own closeout
obligation, not attendance scope.

### Spec findings to dispose (`attendance.md` §19 — recorded, not edited)

P5-T11 authored eight findings against `03`/`05`/`07`/`13`/`09` canon.
They are mirror/amendment work, not permission to edit canon inside
implementation cards. D-P6-0 batches their disposition after
implementation evidence shows which authored resolutions proved correct.

| # | Finding | Disposition | Owning card |
|---|---------|-------------|-------------|
| F-ATT-1 | roster entities lack detailed semantics | mirror at next canon edit; implementation follows spec §3 | D-P6-0 |
| F-ATT-2 | correction placeholder lacks operational detail | mirror at next canon edit; implementation follows spec §6 | D-P6-0 |
| F-ATT-3 | `ClockEvent`/`OvertimeRule`/`Timesheet` detail absent | mirror at next canon edit; implementation follows spec §§4/7 | D-P6-0 |
| F-ATT-4 | segment contract storage/amendment seam absent | mirror at next canon edit; implementation follows spec §8 | D-P6-0 |
| F-ATT-5 | ESS rows need behavior detail | implement within existing `13` rows; amend only if evidence requires | P6-T9 + D-P6-0 |
| F-ATT-6 | attendance geo/IP sensitivity grouping unresolved | restrict per spec §11; canon classification later | D-P6-0 |
| F-ATT-7 | kiosk authentication strength undefined | implement supervised kiosk; stronger identity is D-P6-3 | P6-T3 + D-P6-0 |
| F-ATT-8 | overtime approval subject unstated | implement spec §7.3; canon mirror later | D-P6-0 |

### Deferred cards carried (referenced, not re-litigated)

- **D-P5-5** — additional report data sources. P6-T10 may register the
  initial attendance source(s) only through the report registry contract;
  broader analytics remain deferred.
- **D-P3/D-P4 leave/employee/config deferrals** — untouched unless a
  named Phase-6 integration edge requires them; implementation cards do
  not absorb them silently.
- **D-P5 workflow/reporting deferrals** — attendance consumes the shipped
  engine as-is; it must not weaken one-pending-process, trigger delivery,
  registry, or escalation invariants locally.

---

## Task cards

### RD-T0 — Lookup Data canon, contracts, and roadmap amendment (D27)

**Objective:** record bounded tenant Lookup Data across canon/specs and
insert the RD-T0…RD-T5 implementation series before the attendance cards.
This is a documentation-only slice; no schema, seed, service, UI, test,
or migration implementation ships here.

**Context:** the owner approved Lookup Data as the narrow exception to
concrete per-domain catalogs and approved the bounded pre-first-release
migration/ESS cutover. Canon must therefore decide the boundary, data
lifecycle, module-consumption contract, security grouping, reporting/API
wire shapes, migration exception, and future RBAC guard before code opens.

**Requirements:**

1. Add D27 and amend `03` for the Lookup Data tables, lifecycle,
   RLS/erasure posture, seed/provenance rules, permission family, and
   narrowed concrete-catalog rule.
2. Amend `employee-core.md`, `config-engine.md`, `leave.md`, and
   `workflow-reporting.md` for employee attributes, relationships,
   security grouping, imports, reports, v2 lookup field types, runtime
   semantics, and UUID-based employment-type eligibility.
3. Amend `02` §§10/14 for the platform REST administration/runtime
   surfaces, exact consumption surfaces, no-direct-table rule, SDK
   boundary, and dependency direction.
4. Amend `13` for the one-time in-place pre-release ESS rowset cutover
   (`ESS_CONTRACT_VERSION` stays `1`; no parallel v1/v2 shapes).
5. Amend `08`/`14` and `architecture/migration-runner.md` for the
   bounded migration rewrite exception; record D-RD-1 for the future
   mandatory `lookup-data:read` role-administration guard.
6. Insert RD-T1…RD-T5 here before P6-T1 and update version/date plus
   both changelog surfaces.

**Acceptance:** no implementation artifact changes; the canon names,
wire fields, lifecycle states, permission keys, migration exception, and
seeded vocabulary match the approved plan; every touched spec carries a
version/date bump; `CHANGELOG.md` and `docs/README.md` rows exist;
`pnpm format:check` is clean.

**Evidence:** completed uncommitted on `feature/lookup-data-rd-t0`
(2027-01-01, working tree only — no commit/push). Docs-only diff across
17 documentation files; no code, schema, migration, seed, SDK, contract,
or test artifacts. All 11 RD-T0 items landed: D27 and the amended data,
module-consumption, field-grammar, employee/relationship, leave,
reporting, ESS, migration-exception, roadmap, and future-RBAC canon are
recorded; RD-T1…RD-T5 now precede P6-T1. The owner follow-up rulings are
explicit: `config.listCode` is creation-validated then frozen (no rebind
path, wrong-list drift case, or usage-check machinery), and Lookup Data
normalized uniqueness reuses the tenant-catalog rule mirrored by
`normalizeCatalogName` rather than a divergent rule. Touched specs carry
version/date bumps; `CHANGELOG.md` and `docs/README.md` rows exist.
Verification: targeted Prettier write exit 0, `pnpm format:check` PASS,
`git diff --check` PASS, LF line endings confirmed.

**Non-goals:** implementation, migration edits, seed constants, SDK or
REST code, admin UI, tests beyond documentation formatting, dependent
control UI, purge implementation, or D22 module-loader implementation.

---

### RD-T1 — Lookup Data schema, seed, service, APIs, and admin UI (D27; `02` §§10.2/14.1; `03` §§3/8)

**Objective:** deliver the central tenant Lookup Data platform:
`lookup_data_lists`/`lookup_data_values`, convergent seeding, permission
family, shared validation/resolution primitives, public contracts, SDK
reader, admin/runtime APIs, concurrency/audit registration, and the
`/admin/lookup-data` administration UI.

**Context:** RD-T0 fixes the data model and contract boundary. Lookup
Data is platform-owned configuration with immutable list codes, stable
value UUIDs, editable labels, Active/Inactive/Archived lifecycle, no
purge surface, and exactly two runtime option endpoints. Values remain
readable after rename/deactivation/archive; seeded and tenant-created
rows administer identically.

**Requirements:**

1. Add `0094_business_lookup_data.sql` with tables, indexes, forever
   uniques using the shared tenant-catalog normalization rule (no
   divergent Lookup Data normalization), RLS/FORCE, runtime grants (no
   DELETE), and minimal DB constraints; update Drizzle schema,
   `policy-coverage.json`, and `ERASURE_MANIFEST` in the same change.
2. Add fixed-UUID seed constants and convergent tenant provisioning/seed
   refresh for the seven `SYS_*` lists/labels; seed refresh is
   insert-if-absent only.
3. Seed exactly `lookup-data:read|write|archive|restore`; administrator
   roles receive all four and every existing seeded role receives
   `lookup-data:read`.
4. Add public wire types to `packages/contracts` and the
   framework-independent `LookupDataReader` contract to `packages/sdk`;
   implement the core reader in `apps/api/src/shared/lookup-data`
   without leaking NestJS/Drizzle/repository/db implementation types
   through the SDK.
5. Implement the administration controller/service/DTOs/errors/module
   wiring, list/value concurrency record types, idempotency,
   `expectedRowversion` behavior, audit transitions, and duplicate-label
   conflict details exactly as specified.
6. Implement exactly
   `GET /lookup-data/options/:listCode` and
   `GET /lookup-data/child-options/:parentListCode` as authenticated
   tenant-scoped runtime endpoints with the documented active/inactive/
   archived/parent/child semantics.
7. Build `/admin/lookup-data` and `/admin/lookup-data/:listId` with
   permission-gated navigation, search/state/module filters including
   All and unclassified visibility, list/value editing, lifecycle
   actions, duplicate-label Activate/Restore affordances, and record
   concurrency merge handling.
8. Prove RLS isolation, lifecycle permissions/transitions, seed
   convergence, idempotency/replay, concurrency conflicts, uniqueness
   across active/inactive/archived holders including shared
   tenant-catalog punctuation/whitespace/case normalization collisions,
   child-list behavior, module classification neutrality, tenant
   isolation, erasure coverage, and WCAG-clean admin states.

**Acceptance:** fresh bootstrap/apply/status/coverage/isolation/drift
green on role-canonical scratch roles; DB-gated integration suites run
explicitly; permission/lifecycle/duplicate-label/child-list/module-filter
matrices green; no direct module table access exists; full build,
typecheck, lint, test, and format gates green.

**Evidence:** completed uncommitted on `feature/lookup-data-rd-t1`
(2027-01-01, working tree only — no commit/push). Migration
`0094_business_lookup_data.sql` authors the two tenant-scoped tables
with composite ownership/actor tails, generated catalog-normalized
forever uniques, the composite value→list RESTRICT foreign key, RLS +
FORCE, no runtime DELETE grant, and both platform concurrency record
types; the Drizzle
schema, coverage
baseline, erasure manifest, and tenant fixture deletion order moved in
the same change. The seven fixed `SYS_*` vocabularies seed
convergently as insert-if-absent rows, provenance never changes later
administration, and the exact `lookup-data:read|write|archive|restore`
family is seeded with administrator grants plus read on every existing
seeded role. `@myofficehrm/contracts` carries the public wire shapes
and `@myofficehrm/sdk` carries the tenant-bound, read-only
`LookupDataReader` boundary; the core implementation resolves retained
archived labels by stable UUID and returns ordered machine-readable
validation failures without exposing tenant selection, query builders,
transactions, or executors. The platform API implements exactly the
documented administration and two runtime picker surfaces with strict
DTOs, independent read/write/archive/restore keys, idempotency
fingerprint replay/conflict behavior, optimistic concurrency and
no-merge conflict projections, duplicate-holder recovery details,
audit rows, keyset pagination, lifecycle gates, and module-neutral
filtering. `/admin/lookup-data` and its detail route are
permission-gated in navigation and implement search/state/module
filters, list/value editing, lifecycle actions, duplicate-label
Activate/Restore recovery, dirty-close protection, skeleton/empty/
error/forbidden states, and conflict review/merge handling; lifecycle
states use the canonical AA-legible `StatusPill`, and the shared
`PageIntro` action lane wraps narrow action sets.

Verification: fresh scratch database `rdt1_verify_1798780245` (dropped
after the run) — bootstrap PASS, apply `0001`–`0094` PASS, status
converged at `0094` with none pending, coverage PASS, isolation PASS,
compat PASS (15/15 replay files), drift PASS. Explicit role-canonical
DB-gated lanes: `lookup-data.integration.spec.ts` 9/9 PASS,
`studio-surface.integration.spec.ts` 7/7 PASS, and the business
erasure-manifest plus migration checks lane 30/30 PASS. Affected
package gates: contracts 85/85, sdk 2/2, studio-schemas 176/176,
db-business 215 passed/29 environment-skipped, api 381 passed/690
environment-skipped, ui 122/122, and web 416/416. The rebuilt canonical
compose lane ran `lookup-data.spec.ts` 2/2 PASS: axe WCAG 2.2 AA,
scoped to the Lookup Data work surface and portalled dialogs (stable
shell chrome excluded), returned zero violations across the list,
detail, create-list, create-value, and archive-confirmation states in
both light and dark schemes; row Enter activation opened the detail route;
and document reflow had no horizontal page overflow at 390px or 320px.
Build, typecheck, and lint PASS for each affected package; e2e tooling
typecheck/lint PASS. `pnpm format:check` PASS and `git diff --check` PASS.

**Non-goals:** purge/unpurge or hard-delete implementation, dependent
control UI (`child_code` is API-managed here), module ownership or
entitlement coupling, D22 runtime module injection/loader/capability
registration, conversion of behavior-bearing catalogs, and automatic
creation of missing values.

---

### RD-T2 — Dynamic Form Configuration Engine lookup integration (`config-engine` §§3–5/8/12)

**Objective:** add `lookup-data-ref` and `lookup-data-multi-ref` to the
Dynamic Form Configuration Engine as additive field grammar v2, with
server-side validation, runtime rendering, condition/evaluation support,
portable import/export metadata, and report type mapping.

**Context:** field grammar v1 is frozen. Lookup definitions bind a
portable `config.listCode` that is validated at creation and frozen
immediately thereafter; changing the lookup source requires a new field
definition. They never embed list values. Stored values are stable UUIDs
(scalar or unique array), tenant-created UUIDs are tenant-local, and
non-selectable retained values remain readable through the shared
resolution contract. `/studio/fields` receives no new product capability
beyond compile/compatibility survival, while the underlying Custom
Fields APIs remain supported.

**Requirements:**

1. Freeze v1 field grammar and add the two lookup types in v2 across
   `packages/studio-schemas` schemas, decoders, versions, registry
   metadata, import/export handling, and validation.
2. Rewrite pre-release `0072_business_custom_field_definitions.sql` so
   its final CHECK includes both lookup types; no legacy CHECK shim or
   backfill exists.
3. Validate `listCode` existence, tenant ownership, and active/
   non-archived state at lookup field-definition creation; freeze the
   binding immediately thereafter with no rebind path, stored-value
   wrong-list drift case, or usage-check machinery. Keep list values out
   of field config.
4. Validate submitted scalar/array values through the shared resolver:
   UUID shape, duplicates, existence, tenant/list membership, and
   current selectability; stored inactive/archived values remain
   readable.
5. Extend condition validation/evaluation and host write paths for the
   scalar/array UUID semantics; render single/multi controls through
   `GET /lookup-data/options/:listCode` while preserving existing form
   visibility/read-only/access rules.
6. Resolve existing non-selectable labels through consumer-side shared
   resolution and update report type mapping only as needed for lookup
   custom fields.
7. Cover malformed/missing/wrong-list/non-selectable writes, duplicate
   arrays, inactive/archived readability, v1/v2 decoding, migration on
   publish/import, frozen-`listCode` rebind rejection, portable
   `listCode`, tenant-local UUID behavior, and permission/visibility
   interactions.

**Acceptance:** schema grammar/typecheck/unit/integration evidence green;
Studio writes reject invalid/non-selectable UUIDs with machine-readable
causes; stored retained values render current labels; no lookup table is
queried directly; `/studio/fields` gains no new feature surface; full
project gates green.

**Evidence:** _(on completion)_

**Non-goals:** parent/child enforcement or dependent-control UI in
Studio, migration of inline select/radio options to Lookup Data,
automatic creation of missing values, field-scoped lookup authorization,
expansion of the legacy `/studio/fields` surface, or unrelated reporting
work.

---

### RD-T3 — Employee title, gender, and marital-status adoption (`employee-core` §§2/7/8/10; `03` §§5/9)

**Objective:** adopt Lookup Data for nullable employee `titleId`,
`genderId`, and `maritalStatusId` attributes across schema, writes,
reads, security grouping, Studio bindings, imports, and reporting.

**Context:** title is base employee data; gender and marital status are
`identity`-group data. Lookup lists carry no sensitivity classification.
Canonical writes accept UUID fields only, while reads may pair UUIDs
with current semantic labels. `jobTitle` remains free text and is not
part of this adoption.

**Requirements:**

1. Rewrite pre-release `0040_business_employees.sql` to its final
   nullable lookup UUID column shape and add post-lookup composite FK
   constraints after `0094`; no backfill, dual-write, or legacy column.
2. Update employee DTOs/services/repositories, hire/patch/host-value
   write validation, audit metadata, security grouping, Studio bindings,
   read projections, seeds/demo fixtures, and API documentation.
3. Validate UUID shape, existence, tenant/list membership, and current
   selectability through the shared Lookup Data service; wrong-list and
   non-selectable writes reject.
4. Update CSV import so `title`, `gender`, and `maritalStatus` accept a
   UUID or the exact current label strictly against currently selectable
   values in the correct list; never auto-create values and always store
   UUIDs.
5. Update report projections/filtering so stable UUID filtering remains
   possible and labels resolve through the shared contract; inactive or
   archived retained values remain readable.
6. Prove identity-group enforcement for gender/marital status, base-data
   treatment for title, import dry-run/per-row errors, audit shapes,
   tenant isolation, and compatibility-probe updates.

**Acceptance:** rewritten fresh-database migrations apply cleanly after
reset; post-lookup FK ordering is correct; write/read/import/report
matrix evidence green; old free-text writes reject; inactive/archived
values display while rejecting new selection; full project gates green.

**Evidence:** _(on completion)_

**Non-goals:** job-title lookup adoption, changes to contacts/dependants
or employment type/basis, purge machinery, legacy free-text readers, or
widening contact/dependant field-group classification.

---

### RD-T4 — Emergency-contact and dependant relationship adoption (`employee-core` §§6/10; `13` §1)

**Objective:** replace free-text relationship on emergency contacts and
dependants with list-specific Lookup Data UUID references across admin
rowsets, ESS/BFF contracts, validation, reads, fixtures, and API docs.

**Context:** emergency contacts and dependants use separate lists:
`SYS_EMERGENCY_CONTACT_RELATIONSHIP` and
`SYS_DEPENDANT_RELATIONSHIP`. Canonical writes accept `relationshipId`
UUIDs only. Reads may pair that UUID with the current `relationship`
label; labels resolve through the shared contract and are never stored
mirrors. The pre-release ESS rowset shapes amend in place with
`ESS_CONTRACT_VERSION` still `1`.

**Requirements:**

1. Rewrite pre-release `0049_business_emergency_contacts.sql` and
   `0050_business_employee_dependants.sql` to final
   `relationship_value_id` UUID shapes; add post-lookup composite FK
   constraints after `0094`; no backfill, dual-write, or legacy column.
2. Update rowset DTOs/services/repositories, BFF mappings,
   `packages/contracts` rowset wire shapes, OpenAPI/API documentation,
   erasure behavior, seeds, and demo fixtures.
3. Validate UUID shape, existence, tenant membership, correct semantic
   list, and current selectability; reject cross-list ids and all legacy
   free-text writes.
4. Resolve current labels on reads through the shared Lookup Data
   contract; renamed, inactive, and archived retained values remain
   readable while rejecting new selection.
5. Update rowset/BFF/integration fixtures and any affected compat probes
   honestly; prove concurrent rowset behavior and audit/idempotency
   semantics remain unchanged.

**Acceptance:** admin and ESS create/patch paths accept UUIDs only;
cross-list, malformed, missing, inactive, and archived inputs reject;
reads expose stable id + current label; no parallel v1/v2 ESS rowset
format exists; migration reset/apply evidence and full project gates
green.

**Evidence:** _(on completion)_

**Non-goals:** merging the two relationship lists, relationship
value-mapping tables, automatic creation of missing relationships,
changes to skill/qualification catalogs, or contact/dependant field-group
reclassification.

---

### RD-T5 — Employment type/basis and leave eligibility adoption (`employee-core` §§2/3/7/10; `leave` §§3/10; reporting)

**Objective:** adopt Lookup Data for `employmentTypeId` and
`employmentBasisId` across employment schema, hire/rehire/history,
lifecycle payloads, Studio/imports/reports, and leave-policy eligibility.

**Context:** employment type and basis become nullable UUID references to
`SYS_EMPLOYMENT_TYPE` and `SYS_EMPLOYMENT_BASIS`. `jobTitle` remains free
text. Leave-policy `employmentTypes` keeps its configuration key but its
values become exact UUID arrays; labels are display-only.

**Requirements:**

1. Rewrite pre-release `0042_business_employments.sql` to final lookup
   UUID type/basis column shapes and add post-lookup composite FK
   constraints after `0094`; no backfill, dual-write, or legacy text.
2. Update hire, rehire, historical employment reconstruction/import,
   lifecycle payloads, active-employment update logic, employee DTOs,
   Studio bindings, host values, CSV import, audit metadata, seeds, and
   demo fixtures.
3. Validate UUID shape, existence, tenant/list membership, and current
   selectability through the shared resolver; read projections pair
   stable UUIDs with current labels and retain inactive/archived
   readability.
4. Convert leave-policy eligibility `employmentTypes` to UUID arrays and
   exact UUID comparisons; validate policy writes and replace the
   comma-separated admin input with a lookup-backed multi-select.
5. Update report registry and physical projections so employment type/
   basis labels resolve through the shared contract while stable UUID
   filtering remains possible.
6. Update integration fixtures and compat probes affected by the removed
   free-text shapes, retiring stale N−1 legs honestly under the documented
   pre-release exception.

**Acceptance:** every write path rejects free text and wrong-list/
non-selectable UUIDs; read/import/report/leave fixtures prove stable UUID
semantics and current-label resolution; eligibility comparison tests use
exact UUID equality; migration reset/apply evidence and full project
gates green.

**Evidence:** _(on completion)_

**Non-goals:** job-title adoption, employment-type behavior beyond the
named leave eligibility use, leave-type conversion to Lookup Data,
dependent-control UI, legacy free-text compatibility, or attendance
implementation.

---

### P6-T1 — Attendance schema foundation (spec §§3, 4, 7, 15, 16)

**Objective:** migrate the attendance schema foundation —
`shift_templates`, `shift_assignments`, `clock_events`, `timesheets`,
`timesheet_entries`, `attendance_corrections`, `overtime_rules`,
`attendance_segments` — plus drizzle schema, composite FK/uniques,
RLS/grants, `policy-coverage.json`, `ERASURE_MANIFEST`, and permission
seeds. Expand-contract only (`14` §3).

**Context:** spec §15 fixes table list, FK postures, runtime grants,
uniques, visibility columns, and erasure scope. Segments/clock events
are append-only runtime facts; timesheet entries are controlled mutable
canonical intervals; workflow subject refs remain value refs by engine
invariant. `attendance:*` keys seed exactly as spec §11.

**Requirements:** migrations fresh + populated; additive/backfill shapes
compatible with rolling deploys; every table in coverage/manifest in the
same change; lifecycle purge/hard-delete machinery honors entity class;
no runtime module behavior beyond schema typing and repository support;
seed-refresh idempotent; no canon edits.

**Acceptance:** migration apply/status/coverage/drift green; RLS proofs
for representative tables; erasure manifest coverage and FK-order tests
green; permission seeds present; rollback/compat evidence recorded;
`pnpm turbo build typecheck lint test` + format gate green.

**Evidence:** _(on completion — commit pointer, test evidence, migration
results)_

**Non-goals:** REST surfaces, workflow bindings, segmentation behavior,
kiosk policy behavior, payroll integration.

---

### P6-T2 — Shift templates, assignments, overtime rules, and day-status resolver (spec §§2, 3, 7)

**Objective:** implement roster configuration repositories/services,
validation invariants, the §2 tri-source day-status resolver, and the
effective tenant overtime-rule resolver behind module-internal ports.

**Context:** dated `ShiftAssignment` overrides `WorkSchedule` pattern;
open shifts are inert; breaks have bounded geometry; holiday calendars
classify day type without creating expectation. Exactly one live default
overtime rule is Phase-6 scope; richer assignment is D-P6-2.

**Requirements:** instant-overlap validation for assignments including
overnight shifts; cancellation semantics distinct from visibility
lifecycle; timezone chain materialization rules honored; deterministic
unit coverage for midnight/DST/rest-day/holiday cases; no attendance
capture/approval logic.

**Acceptance:** resolver outputs match spec fixtures across shift >
pattern > none, holidays, overnight assignments, and missing schedules;
A7 drift cases are producible and detected by test fixtures; review
proves no direct cross-module table reads; full gate green.

**Evidence:** _(on completion)_

**Non-goals:** open-shift claim/swap/rotation, admin/ESS REST exposure,
payroll-facing segmentation.

---

### P6-T3 — Clock capture spine, geo-lite, kiosk posture, and policy (spec §§4, 12)

**Objective:** implement server-stamped clock-event capture, pairing
assembly into draft timesheet entries, idempotency, geo-lite metadata
capture, supervised kiosk writes, and `attendance.policy` validation/
enforcement.

**Context:** clients never supply occurrence time; corrections fix wrong
or missed time. Pairing is fixed 18-hour sequential in→out. Kiosk is
supervised shared-device operation under `attendance:kiosk` plus optional
CIDR allowlist — explicitly not employee non-repudiation.

**Requirements:** same-transaction event/audit/outbox discipline; first-
mint idempotency replay + foreign-key conflict; rate-limit posture; geo
shape validation without geofencing; IP denial uses the canon error
envelope; unresolved pairing exceptions surface but never silently
mutate evidence; kiosk writes audit principal + employee + IP/user-agent.

**Acceptance:** duplicate/out-of-order/missing punch fixtures pair or
block exactly as spec; clock evidence remains immutable; policy matrix
tests pass; webhook/outbox event emission proven same-transaction; full
gate green.

**Evidence:** _(on completion)_

**Non-goals:** offline capture, biometric/device providers, geofence
enforcement, employee-authenticated PIN/QR kiosk (D-P6-3).

---

### P6-T4 — Timesheet lifecycle + approval subject binding (spec §§4–5)

**Objective:** implement timesheet generation, close sweep, submission
state machine, and the generalized workflow binding for
`attendanceTimesheet` / `attendance.timesheet`.

**Context:** the approved timesheet is canonical truth. Approval gates
segmentation absolutely. Rejection returns the timesheet to draft and
resubmission mints a new instance after the terminal one. The engine —
not attendance — owns assignment, delegation, SLA, inbox, and decide
authority.

**Requirements:** transactional trigger `attendance.timesheet.submitted`;
binding fields exactly as spec §5.2; project facts minimum-necessary;
update target `attendance.timesheet.apply-approval` with declared
`approved` terminal outcome; post-terminal rejection hook; one pending
process invariant; no parallel approval sidecar or bespoke decide route.

**Acceptance:** in-flight pinning, delegation, override, rejection/
resubmission, cancellation, and fail-closed missing-definition fixtures
pass; submitted entries freeze; no segments exist before approval;
outbox/audit/workflow rows commit or roll back together; full gate
green.

**Evidence:** _(on completion)_

**Non-goals:** correction application, segmentation implementation detail
beyond the approval orchestration seam, direct timesheet-entry editing.

---

### P6-T5 — Correction workflow subject + canonical application writer (spec §6)

**Objective:** implement correction submission/cancellation, the
`attendanceCorrection` / `attendance.correction` binding, and the
post-approval writer that updates canonical entries without touching raw
clock events.

**Context:** correction is the canonical workflow subject named by
`06` §1. There is no draft approval path and no direct edit path.
Corrections may apply before initial timesheet approval or trigger
amendment segmentation after it.

**Requirements:** validation geometry per spec; transactional trigger
`attendance.correction.requested`; binding fields exactly as spec §6.2;
minimum-necessary condition facts; update target
`attendance.correction.apply-approval`; conflict/overlap handling;
same-transaction audit/outbox; replay-safe idempotency.

**Acceptance:** missing-in/missing-out/wrong-time fixtures apply exactly;
raw clock events remain unchanged; approved/rejected/cancelled state and
workflow terminal state never drift; post-approval application invokes
the amendment seam without mutating published segments; full gate green.

**Evidence:** _(on completion)_

**Non-goals:** a second approval path, direct clock-event editing, bulk
correction import, overtime preauthorization workflow (D-P6-8).

---

### P6-T6 — Segmentation engine, immutable ledger, and payroll export seam (spec §§8, 10)

**Objective:** implement initial segmentation on approval, amendment
segmentation on approved corrections, the insert-only segment ledger,
and the lint-enforced public seam
`apps/api/src/shared/attendance/segment-contract.ts`.

**Context:** the three owner rulings are frozen verbatim in spec §8. The
contract object is the segment; payroll never sees clock events,
timesheets, tables, or repositories. Published segments never mutate —
even before payroll consumption.

**Requirements:** deterministic splitting/classification; signed
reversal/replacement batches; unique `reversalOfSegmentId`; stable
ordering; zero-work approved timesheets stamped; segment events
transactional; contract query returns rows without aggregation away
amendment signs; boundary-lint self-test fixture proves payroll's only
allowed attendance edge is the seam file and representative internal
imports fail.

**Acceptance:** segment golden fixtures cover midnight, unpaid breaks,
night bands, thresholds, rest/holiday days, zero work, repeated
corrections, and replay; net durations never go negative; unapproved
periods return nothing; no payroll-facing draft state exists; full gate
green.

**Evidence:** _(on completion)_

**Non-goals:** payroll engine implementation, consumption cursor policy
(D-P6-5), pay multipliers/award interpretation.

---

### P6-T7 — Leave integration + TOIL accrual/reversal (spec §§7, 9)

**Objective:** implement the leave day-status read port consumer,
`leave.approved`/`leave.cancelled` invalidation handling, overtime
classification integration, and idempotent TOIL accrual/reversal through
leave's posting seam.

**Context:** approved leave is a day-status source and never emits an
attendance segment. Attendance never writes leave ledger tables
directly. Phase-6 conversion is fixed 1:1 into a configured hour-unit
leave type.

**Requirements:** no direct leave table reads; event handlers idempotent;
partial/full-day coverage fixtures; TOIL entitlement/adjustment posts
exactly once per segment batch; reversal deltas mirror amendment signs;
dangling/ineligible leave type validation errors; audit/event vocabulary
per spec §13.

**Acceptance:** absence arithmetic matches spec examples; overlapping
work/leave remains separate; approval and correction replays never
double-post; negative amendments post negative adjustments; full gate
green.

**Evidence:** _(on completion)_

**Non-goals:** TOIL multipliers/expiry/cash-out (D-P6-9), payroll leave
inputs, balance rewrite logic inside attendance.

---

### P6-T8 — Platform REST + admin surfaces (spec §§11–12, 17)

**Objective:** expose the spec §12.1 platform REST routes and the admin
web surfaces for shift templates/assignments, overtime rules, clock/timesheet/
correction inspection, policy, segments, and kiosk operation.

**Context:** admin/configuration is platform REST, not BFF (`13` §7).
Routes use canon envelope, pagination, request IDs, permission keys,
scope-aware row access, lifecycle verbs, and idempotency conventions.
Approval decide authority is never duplicated in attendance admin.

**Requirements:** route/controller tests enforce §11 matrix; lifecycle
zero-reference gates honored; accessibility WCAG AA for roster and
timesheet administration; errors use spec §12.4 vocabulary; no raw IP/geo
exposure to unauthorized actors; workflow inspection links use the
generalized engine surface.

**Acceptance:** permission matrix integration tests pass; unauthorized
cross-scope/tenant reads fail closed; admin flows are keyboard-operable
and AA-reviewed; no route mutates entries or segments directly; full
gate green.

**Evidence:** _(on completion)_

**Non-goals:** ESS implementation, premium roster UX, reporting analytics
beyond registry integration, payroll consumption UI.

---

### P6-T9 — ESS/BFF attendance endpoints (spec §12.3; `13` §1)

**Objective:** implement the four canon ESS rows:
`GET /bff/v1/attendance/today`, `POST /bff/v1/clock-events`,
`GET /bff/v1/schedule`, and `POST /bff/v1/attendance/corrections`, plus
capability flips when shipped.

**Context:** the BFF is thin controller + DTO delegation. Subject
employee is caller-linked server-side; it is never trusted from the
request body. These rows are already canon; implementation must not
widen them silently.

**Requirements:** self-only behavior; corrected error/envelope/idempotency
semantics; today/schedule projections match spec fixtures; no raw precise
IP/geo leakage; correction submission returns bound workflow task
summary; capability registry behavior follows `13` §3.

**Acceptance:** `13` contract tests pass for the rows; unlinked user and
foreign-employee cases fail closed; ESS regression proves no admin
surface crept into the BFF; full gate green.

**Evidence:** _(on completion)_

**Non-goals:** timesheet administration in the BFF, new ESS rows,
employee-authenticated kiosk UX, mobile push/offline capture.

---

### P6-T10 — Events, audit, consistency lane, reporting registry glue, and closeout (spec §§13–17)

**Objective:** close the phase: webhook registry additions, notification
consumers, sweeps, A1–A9 consistency assertions, initial attendance
reporting data-source integration where safe, migration/compat evidence,
and operational review.

**Context:** public events join the code-owned registry in the same
change that emits them. Consistency assertions are read-only drift
detectors; sweeps that converge domain state are separate idempotent
writers. Reporting sources enter through the D-P5-5 registry posture,
not ad hoc SQL.

**Requirements:** every state write has same-transaction audit/outbox;
public payload minimization proven; A1–A9 planted-drift fixtures journal
correct severity and resolve by absence; report data source obeys the
governor/caller-as-user posture; cache/telemetry/metering-neutral review
recorded; operational remedies documented in evidence.

**Acceptance:** full consistency suite clean; public event registry and
delivery proof green; report governor proofs green for the registered
attendance source(s) or the card records why no source ships; migration
coverage/drift/compat current; `pnpm turbo build typecheck lint test` +
`pnpm format:check` green; phase-gate evidence completed.

**Evidence:** _(on completion)_

**Non-goals:** repairing consistency findings inside the checker,
warehousing/analytics, metering schema, premium outputs.

---

### P6-T11 — `docs/spec/modules/payroll-engine.md` authored (Phase-7 gate)

**Objective:** author the payroll-engine module spec during Phase 6 per
`09` §8/roadmap §3, consuming the frozen attendance segment contract,
`15`, `05` §3/§4, and implementation evidence from P6-T6/P6-T7.

**Context:** payroll remains outside Phase-6 implementation. This card
authors the normative spec only: PayRun/PayrollInput/PayComponent detail,
input snapshot/consumption posture, calculations, corrections, GL/bank
interfaces, and the D-P6-5 consumption/completeness decisions that belong
to payroll.

**Requirements:** same authoring precedent as prior module specs; no
implementation diff; consume `attendance.md` verbatim rather than
reopening the segment rulings; seed/update the appropriate future-phase
backlog and findings.

**Acceptance:** `payroll-engine.md` normative and structurally parallel;
docs-only gates green; module README/bookkeeping rows complete; no canon
edits.

**Evidence:** _(on completion)_

**Non-goals:** payroll implementation, statutory pack implementation,
attendance changes, canon edits.

---

### P6-T12 — `docs/spec/modules/statutory-pack-contract.md` authored (Phase-7 gate)

**Objective:** author the statutory-pack contract spec during Phase 6 per
`09` §8/roadmap §3: pack content model, versioning, loader boundary,
jurisdiction effective dates, premium/open-core packaging seam, and
payroll-engine consumption contract.

**Context:** statutory packs are premium/provider territory with a
GPL-warning boundary in canon. The contract must exist before pack or
payroll implementation binds to it.

**Requirements:** same authoring precedent; no implementation diff; clear
boundary between engine, pack registry, and attendance inputs; findings
recorded rather than canon-edited.

**Acceptance:** `statutory-pack-contract.md` normative and structurally
parallel; docs-only gates green; module README/bookkeeping rows complete;
no canon edits.

**Evidence:** _(on completion)_

**Non-goals:** pack implementation, payroll implementation, jurisdiction
content authoring, attendance changes, canon edits.

---

## Spec-surface coverage matrix

| Spec section | Owning card(s) |
|---|---|
| §1 canon relationship/boundaries | all cards; enforced by review + P6-T10 |
| §2 time/service dates/day-status | P6-T2/P6-T7 |
| §3 shift templates/assignments | P6-T1/P6-T2/P6-T8 |
| §4 clock events/timesheets/entries | P6-T1/P6-T3/P6-T4 |
| §5 timesheet approval workflow | P6-T4/P6-T8 |
| §6 correction workflow subject | P6-T5/P6-T8/P6-T9 |
| §7 overtime rules/TOIL | P6-T2/P6-T6/P6-T7/P6-T8 |
| §8 segment contract | P6-T6/P6-T10 |
| §9 leave integration | P6-T7 |
| §10 payroll pipeline interface | P6-T6; payroll consumption spec in P6-T11 |
| §11 permissions/scopes | P6-T1/P6-T8/P6-T9/P6-T10 |
| §12 API/ESS surface | P6-T8/P6-T9 |
| §13 audit/events/notifications | P6-T3–P6-T7 implement; P6-T10 closes |
| §14 jobs/consistency assertions | P6-T4/P6-T6/P6-T7 implement; P6-T10 closes |
| §15 migration shaping | P6-T1 + every schema-touching card |
| §16 seeds | P6-T1/P6-T4/P6-T5/P6-T10 |
| §17 cross-cutting rules | P6-T10 + review on every card |
| §18 non-goals | backlog non-goals; violations are review blockers |
| §19 findings | owning cards above + D-P6-0 |
| §20 deferred decision seeds | D-P6 register below |

## Deferred decisions — D-P6 cards

Implementation cards must not silently absorb these. Each returns with
its own eval before build. D-RD-1 is recorded here as a cross-program
carried deferral, not an attendance implementation card.

### D-RD-1 — Future mandatory `lookup-data:read` role guard

RD-T1 seeds `lookup-data:read` onto every existing seeded role as the
compatibility floor for the central read contract and future consumers.
Runtime picker APIs remain authenticated tenant endpoints and do not
require that key. The seeding is deliberately not a baseline-permission
or default-role architecture change.

Future role administration must prevent removal of `lookup-data:read`
from roles. The mandatory-permission guard is a separate RBAC enhancement
requiring its own design for system/mandatory permission semantics,
tenant-custom roles, upgrade behavior, and UX. Implementation cards must
not improvise it inside Lookup Data; until that card lands, the seed is
the compatibility floor and administrators remain able to edit role
grants under the existing RBAC rules.

### D-P6-0 — Canon mirror batch for F-ATT-1…F-ATT-8

`attendance.md` §19 records mirrors `03`/`05`/`07`/`09`/`13` should
receive at their next edits. Canon edits are outside implementation
cards; batch them after Phase-6 implementation evidence shows which
authored resolutions proved correct.

### D-P6-1 — Tenant-configurable timesheet periods

Phase 6 fixes ISO Monday–Sunday weeks. Tenant/jurisdiction period lengths,
week starts, semi-monthly periods, and payroll-aligned cycles require a
product/payroll eval because they affect segmentation, overtime weekly
thresholds, ESS, and payroll input windows.

### D-P6-2 — Overtime rule assignment + richer time bands

Phase 6 uses one tenant-effective default rule and `standard`/`night`.
Per-employee/entity/assignment rules, multiple bands, weekend-specific
bands, and award-adjacent categorization need a rules-model eval; cards
must not smuggle multipliers into attendance.

### D-P6-3 — Employee-authenticated kiosk, offline/device capture

Phase 6 implements supervised kiosk plus server-stamped ESS capture.
PIN/QR/device trust, offline queues, anti-spoofing, provider ingestion,
and hardware/biometric capture need a security/product eval before any
implementation.

### D-P6-4 — Advanced rostering and open-shift marketplace

Phase 6 assignments are dated and open shifts are inert placeholders.
Claiming, swap approval, rotations, recurrence editors, demand planning,
and premium roster UX remain outside attendance core.

### D-P6-5 — Payroll completeness and segment consumption cursor

Attendance exposes nothing for unapproved periods and never mutates
published segments. Whether missing/unapproved attendance blocks a pay
run, how payroll selects amendment deltas, and how consumption cursors
snapshot are payroll-engine decisions owned by P6-T11's spec work, not
attendance implementation.

### D-P6-6 — Configurable pairing windows and shift-aware pairing

Phase 6 uses fixed 18-hour sequential pairing. Configurable maximums,
shift-aware inference, automatic closeout, and exception auto-resolution
need operational evidence and a dedicated eval.

### D-P6-7 — Rounding and grace policies

Phase 6 uses exact integer seconds. Minute rounding, grace periods,
rounding increments, and jurisdiction-specific rounding constraints need
payroll/legal evaluation because they affect pay outcomes.

### D-P6-8 — Separate overtime pre-authorization or claims

Phase 6 treats timesheet/correction approval as overtime approval. A
separate preauthorization/claim workflow, delegation scope, or policy
interaction requires a product/workflow eval and must not be added as
another attendance approval path ad hoc.

### D-P6-9 — TOIL conversion multipliers, expiry, and cash-out

Phase 6 accrues/reverses 1:1 hours into one hour-unit leave type.
Multipliers, expiry/carryover, cash-out, caps, and jurisdiction rules are
leave/payroll policy decisions requiring their own eval.

### D-P6-10 — Attendance reporting expansion

Phase 6 may register only the initial governed attendance report
source(s) needed by implementation evidence. Workflow-runtime, payroll,
cross-module analytics, absence trends, and warehouse exports remain
D-P5-5-style registry cards.

## Phase-6 gate

Before Phase 7 opens:

1. Attendance capture, roster expectation, timesheets, corrections, and
   approvals operate through the spec's canonical entities and the
   generalized workflow engine — no parallel approval or direct-edit
   machinery remains.
2. Approved timesheets segment deterministically; unapproved periods
   expose nothing; published segments are immutable; corrections produce
   signed reversal/replacement amendments only.
3. Payroll's only attendance import edge is
   `apps/api/src/shared/attendance/segment-contract.ts`, proven by
   boundary-lint fixtures.
4. Leave day-status consumption and TOIL accrual/reversal use module
   interfaces/events only — no direct cross-module table writes.
5. ESS attendance rows match `13` without scope creep; admin surfaces are
   permission/scope/WCAG-AA clean.
6. `pnpm turbo build typecheck lint test` + `pnpm format:check` green;
   bootstrap/migration/consistency/compat evidence current.
7. `payroll-engine.md` and `statutory-pack-contract.md` are authored
   before their implementation phase opens.
8. D-P6 deferrals are listed here rather than silently implemented or
   dropped.
