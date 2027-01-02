# Changelog

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning follows SemVer once tagged releases begin.

## [Unreleased]

### Changed
- **Lookup Data create always Active** (2027-01-02,
  `feature/lookup-data-rd-t1-active-on-create` — uncommitted pending owner
  review; api, web, contracts, docs): list and value creates are always
  Active — an explicit `active:false` in either create body is rejected
  with `VALIDATION_FAILED` at path `active` rather than coerced, so a
  position can never be supplied onto an inactive row at create time (the
  earlier silent-position-drop hole is removed with the path itself).
  Deactivation remains lifecycle-only through the existing transitions,
  and both administration create sheets render the Active switch on and
  disabled. `02` v0.21 and `03` v1.29 record the contract. Verification:
  role-canonical lookup-data integration 14/14, controller 10/10, web
  lookup-data 34/34; api/web/contracts typecheck + lint and prettier
  check PASS

### Features
- **Lookup Data dense active ordering** (2027-01-02,
  `feature/lookup-data-rd-t1` — uncommitted pending owner review; api,
  web, contracts, sdk, db-business, docs): migration `0094` is rewritten
  in place before release so `lookup_data_values.position` is nullable and
  positive; only active values own contiguous dense ranks
  `1..count(active)`, while inactive and archived values store NULL. The
  administration service serializes rank writes on the parent-list row:
  omitted active creates append at `count(active)+1`, explicit creates
  insert inside `1..count(active)+1`, active edits move inside
  `1..count(active)`, deactivating or archiving an active value closes the
  gap, and activating or restoring appends. A value created inactive stores
  NULL even when a syntactically valid position was supplied. Every shifted
  sibling is a real rowversioned mutation with its own
  `lookup-data.value.position-shifted` audit row and `causedBy` reference;
  create idempotency fingerprints the exact logical request but replay
  returns the row's current receipt without repeating shifts. Reads order
  by position NULLS LAST then label/id, nullable-position keyset cursors
  cross into and continue inside the NULL tail, and the values page carries
  filtered `total` so `state=active&limit=1` is the bounded whole-list
  active-count read. Contracts and the SDK expose nullable administration
  and resolution positions while runtime picker options keep non-null ranks
  and treat a null rank on a selectable row as owner-tier data corruption. The
  administration UI defaults values to Active, renders NULL as `—`, reads
  the whole-list active count independently of the visible filter, bounds
  create/edit positions to `count(active)+1`/`count(active)`, explains the
  inactive no-position state, and treats an untouched create suggestion as
  omission (append) rather than an explicit insertion rank. `02` v0.20 and
  `03` v1.28 record the model; the employee rowset grant-matrix spec now
  expects D27's documented universal `lookup-data:read` grant on the seeded
  manager role. Verification: the reworked red suite failed as expected
  before implementation (5 failed, 9 skipped in the filtered pre-fix run);
  fresh scratch bootstrap/apply/status/coverage/isolation/compat/drift PASS
  through `0094`; role-canonical lookup-schema 3/3, lookup integration
  14/14, employee rowset integration 16/16, and lookup controller 10/10
  PASS; package tests contracts 85/85, sdk 3/3, db-business 245/245, web
  432/432; affected-package build/typecheck/lint, `pnpm format:check`, and
  `git diff --check` PASS.
- **Lookup Data review hardening — normalization parity, draft-safe
  recovery, server append positions, module vocabulary, long search**
  (2027-01-01, `feature/lookup-data-rd-t1` — uncommitted pending owner
  review; api, web, contracts, db-business, docs): migration `0094` and
  the Drizzle mirror now enumerate the exact ASCII punctuation and
  JavaScript whitespace classes used by `normalizeCatalogName`, so en/em
  dashes, curly quotes, CJK punctuation, and non-ASCII whitespace no
  longer diverge between the generated columns and the duplicate-label
  precheck. Duplicate-holder Activate/Restore recovery now refreshes the
  values table without closing the create/edit sheet or discarding the
  in-flight draft, and the notice projects the returned active holder so its
  stale lifecycle action cannot be retried. Value-create `position` is
  optional: when omitted the API serializes on the parent list row and
  stores/audits
  `max(position)+1` across the whole tenant list, including inactive and
  archived rows, while an untouched filtered UI suggestion is not sent as
  an explicit mid-list position. `GET /lookup-data/modules` returns the
  tenant's distinct non-null module classifications for the administration
  dropdown independent of the filtered list page. List search accepts the
  description-length 1000-character wire bound, and the web input imposes
  no tighter limit. `02` v0.19 records the new administration endpoint and
  server append rule. Verification: fresh scratch bootstrap/apply/status/
  coverage/isolation/compat/drift PASS through `0094`; role-canonical
  scratch lookup-schema tests 3/3 and lookup integration 11/11 PASS;
  pre-fix and regression-mutation probes for normalization, draft-close,
  stale-recovery-action, filtered-position, module-vocabulary, and
  search-cap behavior each failed as expected; affected package tests
  contracts 85/85, db-business
  215 passed/30 environment-skipped, api 384 passed/692
  environment-skipped, web 423/423; affected-package build/typecheck/lint,
  `pnpm format:check`, and `git diff --check` PASS.
- **Lookup Data platform foundation — RD-T1** (2027-01-01,
  `feature/lookup-data-rd-t1` — uncommitted pending owner review; api,
  web, ui, contracts, sdk, db-business, studio-schemas, e2e tooling,
  docs): migration
  `0094_business_lookup_data.sql` adds tenant-scoped
  `lookup_data_lists`/`lookup_data_values` with composite ownership and
  actor tails, shared tenant-catalog-normalized forever uniques,
  the composite value→list RESTRICT foreign key, RLS + FORCE, no runtime
  DELETE grant,
  coverage/erasure registration, and both platform concurrency record
  types. The seven fixed `SYS_*` vocabularies and the exact
  `lookup-data:read|write|archive|restore` permission family seed
  convergently (insert-if-absent; administrator roles receive all four
  and every existing seeded role receives read). `@myofficehrm/contracts`
  publishes the administration/runtime wire shapes and
  `@myofficehrm/sdk` the tenant-bound read-only `LookupDataReader`; the
  core shared implementation validates UUID/list/selectability state and
  resolves retained inactive or archived labels without exposing tenant
  selection, query builders, transactions, or executors. The platform
  API implements exactly the documented central-administration routes
  and two authenticated picker routes with strict DTOs, lifecycle and
  permission separation, idempotency replay/conflict fingerprints,
  rowversion preconditions and no-merge conflict projections,
  duplicate-holder recovery details, audit rows, keyset pagination, and
  module-neutral filtering. `/admin/lookup-data` plus
  `/admin/lookup-data/:listId` provide permission-gated list and value
  administration — All/state/module filters, editing, lifecycle actions,
  duplicate-label Activate/Restore recovery, dirty-close protection,
  accessible loading/empty/error/forbidden states, and conflict
  review/merge handling. Lifecycle chips use the canonical AA-legible
  `StatusPill`, the shared `PageIntro` action lane wraps narrow action
  sets, and the compose-backed browser spec proves feature-scoped axe
  WCAG 2.2 AA, keyboard row activation, and mobile reflow.
  `phase-6-backlog` v0.3 carries the completion evidence. Verification:
  fresh scratch bootstrap/apply/status/coverage/
  isolation/compat/drift PASS through `0094`; explicit role-canonical
  lookup integration 9/9, studio-surface integration 7/7, and business
  erasure/migration checks 30/30 PASS; affected package tests contracts
  85/85, sdk 2/2, studio-schemas 176/176, db-business 215 passed/29
  environment-skipped, api 381 passed/690 environment-skipped, ui
  122/122, web 416/416; rebuilt canonical compose `lookup-data.spec.ts`
  2/2 PASS; affected-package build/typecheck/lint plus e2e-tooling
  typecheck/lint, `pnpm format:check`, and `git diff --check` PASS.
- **Spec: bounded tenant Lookup Data — D27 canon + pre-Phase-6 RD program**
  (2027-01-01, on `feature/lookup-data-rd-t0` — uncommitted pending owner
  review; docs only, no code, seed, test, schema, or migration change):
  constitution `00` v0.8.0 adds **D27**, making tenant-scoped
  `lookup_data_lists`/`lookup_data_values` the narrow permitted exception to
  concrete per-domain catalogs for simple non-sensitive label/active
  selection values — stable value UUIDs, editable labels, no user-facing
  value code, no purge or physical-delete surface, and explicit exclusions
  for behavior-bearing or invariant-bearing domain data. `03` v1.27 records
  the table shapes, immutable uppercase-snake list codes, shared
  tenant-catalog-normalized forever uniques, parent/child `child_code`
  boundary, Active/Inactive/Archived lifecycle, seed/provenance rules,
  exact `lookup-data:*` permission family, RLS/grants/erasure posture,
  module-classification neutrality, seven seeded
  `SYS_*` vocabularies, narrowed concrete-catalog rule, and lookup-backed
  employee/employment/relationship references. `02` v0.18 specifies the
  central administration API, exactly two authenticated runtime picker
  endpoints, duplicate-label conflict behavior, and the two supported module
  consumption surfaces — platform REST wire contracts plus the
  framework-independent SDK `LookupDataReader` — with direct table access,
  module-specific label resolvers, authorization bypasses, and reverse
  module dependencies prohibited. `04` v0.6 and `config-engine` v0.14 freeze
  field grammar v1 and add `lookup-data-ref`/`lookup-data-multi-ref` only in
  additive v2, bound by portable creation-frozen `config.listCode` with
  server-side UUID, list-membership, and selectability validation.
  `employee-core` v0.9.8 adopts UUID writes/current-label reads for title,
  gender, marital status, employment type/basis, and separate
  contact/dependant relationship lists;
  title stays base data while gender/marital status join the identity group,
  and CSV accepts only UUIDs or exact current labels without auto-creation.
  `leave` v0.9.5 converts employment-type eligibility to exact UUID arrays;
  `workflow-reporting` v0.4 plus `06` v0.3 make report filtering/grouping
  stable-UUID based with shared read-time labels and no direct lookup-table
  access. `13` v0.16 records the bounded pre-first-release ESS rowset
  cutover in place with `ESS_CONTRACT_VERSION` still `1` and no parallel
  wire formats. `08` v0.9, `14` v0.14, and `migration-runner` v0.4 record
  the owner-approved bounded rewrite of exactly the five named pre-release
  migrations — no renumbering, backfill, dual-write, legacy columns,
  readers, or write acceptance; disposable dev/test databases reset and
  meaningful N/N−1 evidence resumes from the first tagged baseline.
  `development-roadmap` v0.5 sequences the program before attendance, while
  `phase-6-backlog` v0.2 inserts RD-T0…RD-T5 before P6-T1 and records
  D-RD-1 for the future mandatory `lookup-data:read` role-administration
  guard. Verification: `pnpm format:check` PASS; `git diff --check` PASS.
- **Studio menus use the platform record lock** (2026-12-30,
  `feature/navigation-guard-and-studio-record-locks`; api, web, docs): a
  menu's editing copy no longer locks out everyone but its creator. It is a
  persistent draft that any Studio editor can continue, publish or discard,
  so a copy left behind by someone who has gone no longer blocks the menu.
  Who is editing is now `business.record_locks` (record type
  `studio.menu`, on the menu itself): menus open read-only, Edit takes the
  lock and loads the latest version, and Save, Cancel, leaving the page or
  signing out releases it. Administrators with `record-locks:unlock` can
  unlock a menu from the lock dialog or the Locked records page; the copy is
  not touched. Publish and discard now accept `expectedRowversion` and the
  web client always sends it, so nobody publishes or discards changes they
  have not seen. **API changes:** `STUDIO_ARTIFACT_LOCKED` and the
  `lockedBy`/`lockedAt` fields on menus are gone; `POST
  /studio/menus/:id/publish` and `/cancel-edit` take an optional
  `expectedRowversion`, and `/cancel-edit` an optional
  `expectedVisibility: "archived"`. No migration. In the Menu Builder,
  "Cancel editing"
  is now two actions: **Cancel** (keeps the copy) and **Discard editing
  copy**. The versions grid's publish and discard actions now open the
  content for review first. Renaming items on the Custom Menu Name tab
  takes the lock as well. Specs: `config-engine` v0.13 §7.5, `02` v0.17
  §10.1, `18` v0.3 §10.2.
- **One platform navigation guard** (2026-12-30,
  `feature/navigation-guard-and-studio-record-locks`; web, docs): a single
  `NavigationGuardHost` at the root of the route table owns the
  unsaved-changes dialog for navigation, the router blocker, the pending exit
  and the tab-close warning, on every screen including `/account/security`.
  Screens call `useUnsavedChangesGuard(dirty)` and render nothing; the
  per-screen dialogs, the blocker-ownership election and the registry stack
  are gone. Every guarded editor now warns before the tab closes, where only
  the leave sheet did. Three exits that dropped edits silently now ask:
  signing out, the back link on `/account/security`, and opening another
  menu, or another list view, in the Menu Builder. Sheet close confirmations
  and unguarded redirects are unchanged. Spec: `18` v0.3 §8.
- **Leave form/detail polish — truthful approval lane, invalid picker
  treatment, label association** (2026-12-30, `feature/leave-ui-refactor`;
  web, shared UI, and docs only, no spec/API change): the detail surfaces no
  longer contradict themselves on decided requests — the routing lane in the
  shared `RequestDetailExtras` now renders only while the bound approval
  task is genuinely `pending`, since a decided or cancelled task kept
  showing "Awaiting decision" copy next to the outcome rows; live pending
  decisions keep the lane unchanged on both the standalone page and the
  sheet. The shared `DatePicker` trigger now carries the same
  `aria-invalid` destructive border/ring treatment as `Input`,
  `Textarea`, and `Select` — previously invalid marking never rendered on
  any picker even where consumers passed the attribute. The full-page leave
  form wires its three date fields end-to-end (`Field htmlFor` + trigger
  `id` + `aria-invalid`), so the labels are programmatically associated
  with their picker buttons and failed validation visibly marks exactly the
  offending pickers, and its form-level server error now uses the shared
  danger `Alert` banner anatomy in place of a bare destructive line,
  matching the detail page and sheet. No routes, validation logic, mutation
  behavior, or API contracts changed. Verification: focused regression tests
  (label association, per-field invalid marking, danger-banner surfacing,
  pending/decided lane), rendered Chromium probes at 1280×900 and 390×844 in
  light and dark confirming the lane absence/presence and the destructive
  picker treatment, plus the standard gates.
- **Sheet expansion continues unsaved leave draft edits full-page** (2026-12-30,
  `feature/leave-ui-refactor`; web + docs only, no spec/API change): expanding
  the `/leave` row sheet while editing a draft no longer interrupts the session
  with the discard confirmation. The expand click now carries the whole edit
  session — unsaved fields, the clean baseline dirty detection compares
  against, and the visible validation errors — in React Router location state
  to `/leave/requests/:id/edit`, bypassing the unsaved-changes guard only when
  that payload exists; read-mode and not-ready expansions keep the previous
  guarded path to `/leave/requests/:id`. The full-page form still runs its
  canonical detail GET first: a valid handoff addressed to the loaded draft
  initializes the form (re-arming the dirty guard exactly as it stood in the
  sheet) and is then cleared from the history entry so a later reload or
  Back re-entry cannot re-apply it, while missing, malformed, mismatched, or
  non-draft handoffs fall back to the existing canonical initialization and
  non-draft bounce. Scope is same-tab SPA expansion only — no rowversion,
  locking, multi-tab, beforeunload, API, or shared-package changes; the
  shared Sheet primitive already owned the generic expand contract and is
  untouched. Verification: `pnpm turbo build typecheck lint` 45/45, root
  `pnpm test` 31/31 (web 306/306 incl. focused sheet-transfer and
  form-handoff regression tests, shared UI 118/118), format check PASS,
  `git diff --check` PASS.
- **ESS leave page UI refactor + responsive polish** (2026-12-29,
  `feature/leave-ui-refactor`; web + docs only, no spec change): `/leave` now shows balance tiles in a two-column
  mobile/tablet and four-column desktop grid, prioritizing entitled balances
  when more than eight types exist and tucking the remainder behind a
  responsive "+N more balances" toggle. Each tile keeps Available prominent,
  wraps long type names instead of forcing overflow, summarizes
  Entitled/Used/Pending, and exposes the full breakdown — Code, Entitled,
  Adjusted, Used, Pending, Available — through an accessible details popover
  with a non-zero-adjustment indicator. My Requests gains left-aligned period
  and leave-type filters over already loaded records — the current calendar
  year, the previous two years, or all periods — while the existing status
  pills remain right-aligned on wide layouts and wrap cleanly on small
  screens. The table keeps its full column set on wide desktop, stacks
  multi-day ranges and carries the amount with the type on mobile, and hides
  the low-priority Reason column below the `xl` breakpoint in favor of
  row-detail navigation, keeping the table fully visible even when the shell
  sidebars narrow the content column; the shared keyboard-scrollable table
  overflow remains the fallback for unusual data. A filtered record counter
  sits in the pagination footer. Balances and requests have shape-preserving
  skeletons, contextual empty states, and retryable error states. Existing
  BFF calls, server-side status filtering, validation, and 25-row cursor
  pagination are unchanged; no API or contract changes. Verification:
  `pnpm turbo build typecheck lint` 45/45, root `pnpm test` 31/31 (web
  286/286), format check PASS, plus live Chromium probes at 1440×900
  light/dark, 1280×800, 1196×860, 768×1024, and 390×844 — zero document
  horizontal overflow, no console/page/request errors or small touch targets,
  and passing overflow, details-popover, filter, load-more, keyboard, and
  row-navigation interactions.
- **ESS leave request detail sheet + shared Sheet expansion** (2026-12-29,
  `feature/leave-ui-refactor`; web, shared UI, and docs only, no spec/API
  change): `SheetContent`/`SheetHeader` accept opt-in
  `expandHref`/`onExpand`/`expandLabel`; `SheetCloseButton` then renders an
  accessible `Maximize2` control immediately left of Close with tooltip support,
  leaving existing sheets unchanged. `/leave` rows now open a right slide-over
  `RequestDetailSheet` that follows the `/studio/menus` record-sheet pattern —
  read by default, Edit in the centered summary, fields flipping to controls in
  place, sticky Cancel/Save only while editing, and the shared unsaved-changes
  dialog guarding close, expansion, app-level navigation, and browser unload.
  Mutations always land back on the canonical detail GET so mutation
  responses cannot detach attachments or hide workflow tasks, and stale
  completions update the list without replacing a different open request.
  Day/hour type changes synchronize the inactive date representation,
  attachment uploads ignore stale completions, and editable rows expose real
  label/control/error associations.
  Detail-experience polish keeps the sheet at record width, separates
  day-range and hour/date facts, hides read-only requirement noise and
  irrelevant half-day rows, explains draft amounts as computed on submit,
  gives long reasons a full-width readable measure in read and edit modes,
  aligns edit controls, form-error placement, scroll focus, and save
  emphasis with the record-sheet pattern, and normalizes shared date-picker
  labels plus single-file upload copy/state.
  Request submit/cancel and attachment handling reuse the existing
  detail/update/upload/download calls; changes update the loaded row and
  balances without clearing active Period, Type, or Status filters. The expand icon is the only sheet path to
  `/leave/requests/:id`; direct detail-page navigation keeps the existing
  standalone read page and full-page edit route. Verification: `pnpm turbo
  build typecheck lint` 45/45, root `pnpm test` 31/31 (web 299/299, shared UI
  118/118), format check PASS, Impeccable detector clean, focused sheet/list
  interaction tests PASS, and live Chromium probes at desktop, laptop,
  tablet, and mobile widths covering row → sheet → expand navigation,
  inline edit, dirty-close/dirty-expand, filter preservation, zero
  horizontal overflow, and clean consoles.
- **Record lock fixes** (2026-12-28, `feature/platform-record-concurrency`).
  Signing out or switching organization with an edit open now releases the
  lock before the credentials are dropped; until now the release was refused
  and coworkers stayed blocked. An exit waits at most three seconds for it.
  Archiving, purging or deleting an employee while an administrator
  force-unlocks it no longer deadlocks: every path now deletes the lock row
  before it writes the audit row. The shared record-lock checks cover both
  orders of that overlap for every record type.
  Verification: each problem reproduced by a failing test first;
  `pnpm turbo build typecheck lint` 45/45, root `pnpm test` 31/31 (web
  269/269), format check and the DB-gated api suites as `app_runtime`
  (1036/1036) PASS. Not run in a real browser.
- **Employee editing uses the record lock — platform record concurrency, C1
  Stage 2** (2026-12-28, `feature/platform-record-concurrency`, uncommitted
  pending owner review; spec `employee-core` v0.9.7). `/employees/:id` now
  opens read-only. Edit (with `employee:write`) takes the lock and loads the
  latest version; Save, Cancel or leaving the page releases it. If someone
  else is editing, a dialog says who and since when. Archiving, purging or
  deleting an employee removes the lock. `useRecordEditor`'s revert and
  Cancel now also reset a form that keeps its own draft, and clear the errors
  of a failed save. Two Studio browser tests that edit an employee now press
  Edit first.
  Verification: `pnpm turbo build typecheck lint` 45/45, root `pnpm test`
  31/31 (web 262/262), format check, the DB-gated suites as `app_runtime`
  (api 1028/1028, db-business 236/236), the `leave`, `nav-chrome` and
  `studio-surfaces` browser suites, and a two-user lock run in Chromium all
  PASS.
- **Record locks — platform record concurrency, Part B** (2026-12-28,
  `feature/platform-record-concurrency`, uncommitted pending owner review;
  specs `config-engine` v0.12, `18` v0.2, `03` v1.26). A record type can
  opt in to an edit lock: Edit takes it, and save, cancel or leaving releases
  it. If someone else holds it, a dialog names them and the start time. Locks
  never expire and never block a save. New: `business.record_locks`
  (migration `0093`), `/record-locks` endpoints, the `lock` option of
  `useRecordEditor`, and an Administration → Maintenance → Locked records
  page with an audited unlock. New permissions `record-locks:read` and
  `record-locks:unlock` for both administrator roles — existing tenants need
  `seed refresh`. No module uses locks yet; employee editing follows.
  Verification: `pnpm turbo build typecheck lint` 45/45, root `pnpm test`
  31/31 (web 257/257), format check, migration coverage/isolation/compat/
  drift, the DB-gated suites as `app_runtime` (api 1019/1019, db-business
  236/236), the `nav-chrome` and `studio-surfaces` browser suites, and the
  new page against the live stack all PASS.
- **Platform record concurrency, Part A + employee editing** (2026-12-28,
  `feature/platform-record-concurrency`, uncommitted pending owner review;
  specs `02` v0.16, `employee-core` v0.9.6). Any module can now register a
  record type and get the stale-save check, the 409 with `current`, and the
  browser merge without changing platform code
  (`docs/architecture/record-concurrency.md`). New: record-type registry and
  guarded save in `apps/api/src/shared/concurrency`, with a
  framework-independent `contract/` folder; the generic `updateGuarded` in
  `packages/db/business`; `useRecordEditor` with linked fields and no-merge
  actions; money and dates formatted in the conflict dialog.
  **Changed API:** `PATCH /employees/:id` requires `expectedRowversion` and
  saves `addresses { home?, mailing? }` in the same transaction;
  `PUT`/`DELETE /employees/:id/addresses/:type` require it too and move the
  employee's version; `GET /employees/:id` returns `rowversion`,
  `updatedBy` and, with `identity:read`, both addresses; a caller who can
  write but not read an employee gets only `id` and `rowversion` back.
  The employee page saves everything in one request, so a save can no longer
  half-succeed, and its PATCH response is typed as the API sends it. Studio
  is unchanged; its tests that PATCH an employee now send the version.
  Verification: `pnpm turbo build typecheck lint` 45/45, root `pnpm test`
  31/31 (web 240/240), format check, the DB-gated suites as `app_runtime`
  (api 1006/1006, db-business 233/233), the `leave` and `studio-surfaces`
  browser suites, and a two-tab merge in Chromium all PASS.
- **Studio Layout Builder polish** (2026-12-26,
  `feature/polish-studio-layout`, uncommitted pending owner review; web +
  docs only): `/studio/layout` now follows the Quiet Operations Ledger
  surface canon without changing the route, gate, navigation, layout keys,
  or `GET`/`PUT /studio/layout` contracts. The ad hoc shell and native
  select are replaced by canonical `PageIntro`, `Card`, `Field`, and
  `Select` primitives; human-readable labels render for the exact registry
  values; loading uses a card-shaped skeleton; empty registries use the
  canonical empty state; load/save failures use the canonical danger
  `Alert` while preserving path/code/message validation rows; and the
  footer stages clean/dirty/saving state with a duplicate-submit guard,
  mobile full-width action, polite status updates, and success toast. The
  shared Studio error-details renderer now composes `Alert` instead of
  custom error chrome. Focused tests cover successful rendering, empty
  registry, load failure, invalid-save detail preservation, and dirty-state
  behavior. Verification: `pnpm -F @myofficehrm/web test` PASS (16/16
  files, 203/203 tests), `pnpm -F @myofficehrm/web typecheck` PASS,
  `pnpm -F @myofficehrm/web lint` PASS, `pnpm format:check` PASS,
  impeccable detector `[]` plus audit 20/20 with zero findings, and
  headless Chromium against the Vite dev server + Docker api PASS at
  1440×900 light/dark and 390×844 light/dark with no horizontal overflow.
  The browser run covered pointer and arrow-key selection, Tab/Shift+Tab
  entry/exit with visible focus, dirty→clean transitions, exact PUT bodies
  `{"layout":"top-nav"}` and failure `{"layout":"hybrid"}`, reload
  persistence with no load/reload PUT, preserved selection + canonical
  validation details on a route-intercepted 400, and restoration of the
  tenant's original `left-sidebar` layout.
- **Per-tab tenant restoration + reselect ordering** (2026-12-26,
  `feature/default-tenant-persistence`, uncommitted pending owner review;
  web + docs only — ADR 0008 amendment 2026-12-26, spec `07` v0.12). The
  shared `mohr.lastTenantId` hint let any tab's entry decide what every
  other tab restored on F5. Each tab now remembers its own tenant in
  `sessionStorage` (`mohr.tabTenantId`), and bootstrap restores valid tab
  hint → valid `mohr.lastTenantId` → server auto-select → picker,
  superseding the bootstrap order in the 2026-12-25 entry below. Both hints
  are written on every successful entry and cleared by neither sign-out nor
  the picker; invalid hints are ignored in place. Fresh credential sign-in
  still follows the server's auto-select alone, which makes it the only
  moment the default-tenant pin governs in a browser that has entered a
  tenant before. Separately, a mid-session refresh's automatic re-entry can
  no longer override a newer decision: if the user enters another tenant,
  opens the picker, or signs out while it is in flight, its success or
  refusal is discarded, and the request that triggered it fails instead of
  replaying under the new tenant. The same rule now covers every automatic
  retry: a tenant request whose `UNAUTHENTICATED` or `CSRF_FAILED` answer
  arrives after a tenant switch surfaces that error rather than resending
  its payload with the new tenant's token. Tests cover the precedence
  matrix, storage write rules, tab independence, the reselect race,
  cross-tenant retry refusal, and the picker's mount-time MFA gates. Verification: `pnpm turbo build typecheck lint` PASS
  (45/45 tasks), root `pnpm test` PASS (31/31 tasks; web 193/193; DB-gated
  lanes skip without env), `pnpm format:check` PASS, and a two-tab Chromium
  run against the Docker api PASS.
- **Per-Account default-tenant persistence** (2026-12-25,
  `feature/default-tenant-persistence`, uncommitted pending owner review):
  the pre-release-consolidated `0002_catalog_platform_users.sql` authors a
  nullable `default_tenant_id` preference (`ON DELETE SET NULL`, partial
  index) while the migration sequence remains 0001–0092. Login, MFA-verify,
  refresh, and `GET /auth/account` expose the pin; server auto-select is
  fixed deployment → valid pinned default → sole active membership, with
  validity judged only after tenant-liveness and host-binding filters.
  `PUT /auth/default-tenant` is platform-audience account self-service:
  idempotent, last-write-wins, UUID-case canonicalizing, validated only
  against the Account-global membership index (active membership in an
  active tenant — never host-dependent), constant-shape on
  unknown/non-member/disabled/suspended targets, and deliberately
  independent of tenant-entry policy or MFA. Host binding still constrains
  picker visibility, auto-selection, and entry use of the pin. Both
  preference writers are lifecycle-aware row writes: a pin or first
  initializer queued behind Account erasure cannot resurrect the scrubbed
  tombstone, and the explicit endpoint fails rather than reporting a
  phantom write. First invitation acceptance initializes the preference
  race-safely only when no active membership existed beforehand; explicit
  repins win, invalid pins are retained but ignored, and Account erasure
  scrubs the preference with the credential material. Web fresh sign-in
  follows server auto-select, while bootstrap/F5 restores a validated
  `mohr.lastTenantId` hint first; mid-session refresh still re-selects the
  in-memory tenant. Adoption is serialized so the picker cannot appear
  while automatic entry is in flight, preventing a picker-initiated manual
  entry from racing it. Primary-row picker entry is unchanged; the star
  action pins and independently enters, failure is toast-only, and the
  stored default is marked. Verification:
  `pnpm turbo build typecheck lint` PASS (45/45 tasks), scratch
  role-canonical bootstrap/apply/drift PASS over 0001–0092, role-canonical
  `auth-flows` + erasure integration 73/73 PASS (`auth-flows` 64/64),
  web unit tests 134/134 PASS, root `pnpm test` PASS (31/31 tasks).
- **Design-system documentation — root `DESIGN.md` + machine sidecar**
  (2026-12-22, uncommitted pending owner review; docs only): captures the
  incumbent spec-`17`/spec-`18` visual system without inventing tokens —
  the fifteen-scheme catalog and step semantics, light/dark neutral and
  status behavior, typography, shell layout, elevation, radius language,
  primitive component anatomy, `ListSurface`/`RecordSheet`, shell chrome,
  and auth composition. `.impeccable/design.json` carries the exact scheme
  catalog, tonal ramps, shadow/motion/breakpoint extensions, self-contained
  shadow-DOM component snippets, and verbatim narrative for live panel
  rendering. Only the vendor-neutral `DESIGN.md` is committed —
  `.impeccable/` and `.turbo-review/` are gitignored as local tool
  artifacts, and `AGENTS.md` directs contributors and agents to follow
  `DESIGN.md` for `packages/theme`, `packages/ui`, Storybook, and
  `apps/web` changes. Verification: structural schema/token cross-checks PASS,
  representative component anatomy cross-check PASS, snippet render smoke
  PASS, `pnpm turbo build typecheck lint` PASS (45/45 tasks), root `pnpm test`
  PASS (31/31 tasks; DB-gated lanes skip without env), and `pnpm format:check`
  PASS. No runtime code, spec, API, database, or Storybook files changed.
- **UX surface scaffolds — spec `18` first platform implementation**
  (2026-12-22, `feature/spec-18-ux-scaffolds`, uncommitted pending owner
  review): `packages/ui` gains the shared `Alert`, `RecordSheet`,
  `ListSurface`, and `LoadMorePagination` components with component-level
  Storybook coverage. `RecordSheet` implements controlled baseline/draft
  editing, editable/fixed detail rows, first-class tabs, tri-state
  `saved | conflict | error` settlement, caller-localized success/error copy,
  save-pending lane freezing, an attempt-correlated `beginSave`/`completeSave`
  external conflict-retry lifecycle with stale/foreign completion rejection,
  malformed-completion fallback hardening, StrictMode-safe controller-mediated
  unsaved-change guarding, and `beforeunload` protection; its framework-free
  interaction machine and rendered guard/controller behavior are unit-tested.
  The package-owned `wrapRecordSheetSave` seam correlates concurrent-record
  keep-mine retries at the persistence boundary, while the explicit
  `persistenceOwnerRebasesBaseline` prop lets that controller own baseline
  adoption without a parallel writeback; a proof-only jsdom
  composition harness in `apps/web` drives the real `useConcurrentRecord`
  hook and conflict modal against the real `RecordSheet` through saved,
  conflict, error, retry-freeze/settlement, advanced-baseline cancel and
  dirty-guard lanes. `ListSurface` implements
  the canonical PageIntro/search/filter/table composition, controlled
  first-click-ascending sorting, count-pill semantics, complete
  loading/empty/error/permission-denied inventory, keyboard and pointer row
  activation isolated from row-action menus, nested cell controls/labels,
  editable content and portalled select/menu/popover composite surfaces, and
  built-in
  `ConfirmDialog`/`ReasonDialog` row-action flow; its pure helpers and rendered
  interaction branches are unit-tested. `LoadMorePagination` standardizes
  cursor continuation while the existing numbered `Pagination` remains
  unchanged. `SheetCloseButton` now accepts ordinary Radix close props,
  `SortableHead` accepts the unsorted state, `StatusPill` info labels use the
  same neutral-on-tint contrast rule as the other status tones, and
  horizontally scrollable `Table` regions are keyboard-focusable. The UI
  package now runs Vitest state-machine and jsdom component lanes. No live
  surfaces, API, contracts, database, router, wizard, or reference-prototype
  files changed.
- **Spec: UX surface conventions — `18` approved** (2026-12-21,
  `feature/ui-prototype-scaffolds`; docs only): new spec
  `18-UX-Surface-Conventions` v0.1, status normative on owner approval — the
  platform-ownership ruling for UX: the platform owns common patterns,
  reusable components and interactions (including rowversion-conflict
  integration and the future RecordLock seam); core and premium modules
  consume, never reimplement. Canonizes the prototype conventions: dialog
  for decisions / sheet for detail; the record sheet (read-by-default,
  edit-in-place, unsaved-changes guard); the list surface (PageIntro,
  filter toolbar, table card, full state inventory, platform-standardized pagination options chosen per
  business requirement over preserved cursor APIs); picked-not-typed controlled
  vocabularies + platform Select everywhere; toasts transient / banners
  persistent; the platform-owned navigation guard; structured editing
  never serialized text (JSON demoted to inspection/advanced lanes); the
  anti-pattern catalog; rollout sequencing that builds the shared
  list/view/edit/search/pagination scaffolding first as platform
  components, then migrates surfaces highest-divergence-first with
  employees the first consumer — the `myofficehrm-theme`
  `feature/portal-ui` prototype is the reference implementation (no
  page-level replicas in Storybook, which stays the component preview).
  `17` v0.5 records the authority split — tokens/appearance here,
  surface behavior in `18` — plus the scheme-resolution contract:
  tenant branding applies to every user from sign-in; pre-auth surfaces
  render the default MiDee scheme in SaaS but are tenant-branded in
  self-hosted installs; client-side persistence is a flash-prevention
  cache, never the source of truth.
- **PR-E tenant-placement routing seam** (2026-12-18,
  `feature/tenant-placement-routing`, uncommitted pending owner review):
  ADR 0010 lands behind the unchanged `TenantExecutor` interface. The
  pre-release-consolidated `0001_catalog_tenants.sql` authors
  `catalog.tenants` with `isolation_tier` (`shared`/`dedicated`, default
  `shared`) and logical `db_cluster_key` (default `default`) in spec 03 §2
  field order; no follow-on placement ALTER migration is added. Tenant
  lookup, directory records, resolved request contexts, and fixtures now
  carry placement metadata. `BUSINESS_DATABASE_URL` remains the canonical
  `default` cluster; optional JSON `BUSINESS_DATABASE_URLS` is boot-validated
  as additional logical-key/URL config, never stored in the catalog or echoed
  in errors. The internal `BusinessPoolRegistry` constructs executors lazily
  once per logical cluster over the existing URL-keyed pools — never per
  tenant — while `TenantDbResolver` resolves context-first and otherwise
  reads `TENANT_DIRECTORY` with a 30-second positive-only cache. The routing
  executor fails closed for missing/unreadable placement, unknown or
  unconfigured keys, and every non-`default` key even when configured because
  per-cluster migration iteration remains deferred; allowed `default` tenants
  use the unchanged transaction-scoped RLS executor. Job payloads still carry
  only `tenant_id` and route through the same fallback. Composition uses the
  catalog-side global tenant-directory ports module without crossing the
  shared/catalog boundary, and the placement internals are confined by
  boundary lint with negative/positive fixture proofs. DB-gated integration
  suites now either carry resolved shared/default placement or bind honest
  directory fixtures for explicit tenant-id paths rather than weakening
  routing. Verification: `pnpm turbo build typecheck lint` 45/45; root
  `pnpm test` 31/31 turbo tasks (api 360 passed, 585 DB-gated skipped there
  as designed); boundary-lint self-test 47/47; fresh scratch-DB migration
  bootstrap/apply/coverage/drift all pass on a fresh scratch database over
  the consolidated `0001`–`0092` sequence; full DB-backed api suite 75/75
  files and 945/945 tests, including tenant directory,
  executor/pool isolation, provisioning, job-runner, and auth-flow lanes.
  `pnpm format:check` PASS.
- **Spec: employment-scoping framework + retirement/pension ownership split**
  (2026-12-18, `feature/employment-scoping-spec`, uncommitted pending owner
  review; docs only — no code or migrations): ADR **0011** and `00` **D26**
  record the four-axis record-ownership framework (employment-scoped,
  person-scoped, configuration/reference, exempt process machinery) with the
  complete 14-category employment-scoped inventory; `employments` gains the
  `UNIQUE (tenant_id, id, employee_id)` composite-FK target and every
  employment-scoped row binds `(tenant_id, employment_id, employee_id)` so a
  record cannot point at another employee's stint. The global write rule is
  covering-stint resolution by default with explicit `employment_id` in overlap,
  retro, and future-dated writes. `03` v1.24 carries the inventory and target
  shapes; `employee-core` v0.9.5 records the rehire compensation rule (new
  stint requires `CompensationRecord(reason=hire)`; no implicit carry-forward;
  correction chains never cross stints); `attendance` v0.2 corrects the
  pre-build shapes (`timesheets` unique per employment, stint-bound clock/
  correction/TOIL/segment contracts, nullable-employment open shifts); `leave`
  v0.9.4 keeps D25 decided/deferred as one application of the generalized
  framework; `05` v0.6 adds the Retirement & pension administration module row
  and pipeline contract; `15` v0.3 aligns employment-level payroll artefact
  descriptions with stint ownership and fixes the country-neutral pension
  boundary — fund membership person-scoped, enrolments/contributions
  employment-scoped, scheme/plan definitions configuration —
  `socialContributions(ee/er)` and jurisdiction rules remain pack-owned; the
  system supports Australian superannuation, US 401(k), UK Workplace
  Pension, Sri Lankan EPF/ETF, etc.; PR-E and the leave stint-binding
  implementation card remain follow-up work.
- **Account self-service hardening — email change + recovery** (2026-12-15,
  `feature/account-recovery`, pending review): ADR 0008 "Email change and
  account recovery" lands end to end. Re-authenticated (password + fresh
  factor when MFA-enrolled) primary-email change with global-namespace
  rejection across primary AND recovery rows of every Account; the two-token
  design mails verification to the NEW address and a 7-day "not me" revoke
  link to the OLD one. Confirm mutates the primary row in one locked
  platform transaction; revoke reverts it, kills every platform session
  (tenant sessions die via psid) with constant-shape answers for
  consumed/expired/unknown tokens, and retires any pending verification
  token so a public confirm cannot re-apply the change. Recovery-email
  add/replace/remove re-authenticate, start unverified (never a reset
  target until verified through the ordinary email-verify flow), and
  notify the primary address. The token/event vocabularies — the dormant
  `emailChangeRevoke` on `account_tokens` and the kebab-case
  email-change/recovery events on `account_auth_events` — are authored
  directly into the base CREATE TABLE migrations (pre-release: no
  production databases exist, so the schema reads as-designed rather than
  as a chain of forward ALTERs). Web gains the /account/security surface — MenuBuilder-style
  slide-over sheets for sign-in email, recovery email (resend verification
  included), password and MFA — plus the public /email-change/confirm and
  /email-change/revoke landing pages (click-to-consume, never prefetch side
  effects) and the user-menu entry (specs `03` v1.21, `13` v0.13).
  Review hardening: re-authentication runs INSIDE the write transaction
  against the locked Account row, so the credential/MFA state being checked
  cannot change underneath the commit, and a write rejected after the
  factor proof rolls the recovery-code consumption back — a rejected edit
  never burns a one-use code. Re-auth and change-password password failures
  consult and feed the account-wide soft lock, closing the password-check
  oracle a hijacked session could otherwise grind at rate-limit pace.
  Re-issue revokes older pending verification links but never `emailChangeRevoke`
  remediation tokens — an attacker who confirmed one change can no longer
  burn the victim's live reversal link by requesting another; a "not me"
  whose revert is blocked because the old address was re-taken still kills
  every platform session and leaves the link live for retry; password reset
  retires outstanding email-change verifications authorized under the old
  credential; every consumer that locks both Account and token rows takes
  the Account lock first, so overlapping confirm/revoke/re-issue serialize
  instead of deadlocking; `accountView` stops surfacing pending changes
  whose confirmation window has lapsed; new-address input is syntax-validated
  in the DTOs and the web forms against one shared predicate; and
  /account/security moves outside the tenant shell behind a platform-session
  guard (with a picker entry point), so a user whose last membership was
  revoked can still reach their credentials — the post-password-change
  tenant re-entry routes through the MFA step-up gate instead of dropping it.
  Second review round: a COMPLETED reversal now retires every other pending
  `emailChangeRevoke` link, so an intermediate mailbox of an attacker's
  chain cannot re-walk the restoration backwards into reset authority;
  password CHANGE retires outstanding email-change verifications exactly
  like reset (the revocation moved inside `applyCredential`, the shared
  credential-change unit); re-authentication never acquires a second pool
  connection inside its write transaction — the credential-policy and
  platform-DEK key reads thread the caller's tx, closing the
  pool-starvation deadlock a burst of authenticator-protected edits could
  otherwise hang the whole runtime pool with (instrumented regression
  test: zero nested pool reads); recovery replacement is now STAGED — a
  verified recovery row is never deleted before its replacement verifies,
  the pending replacement lives in the verification token and the
  emailVerify consumer performs the atomic swap (re-requesting retires
  older staged links, removal kills them, resend re-issues them, the
  account view surfaces `pendingRecoveryEmail`), and replacing a verified
  row is refused outright where verification delivery is unavailable
  (`AuthMailer.canDeliver()` — the shipped Noop seam is honest about its
  incapability); verification re-issue is target-scoped so independent
  pending verifications coexist; and the shared email syntax predicate
  enforces the 63-character DNS label limit.
  Third review round: the reversal-chain sweep is depth-aware — a
  completed reversal retires only NEWER revoke links, so an attacker who
  clicks an intermediate mailbox's link first can no longer burn the
  owner's deeper remediation, while the owner's restoration still kills
  every intermediate link of the chain; replacing an unverified recovery
  address retires the former mailbox's outstanding verification link —
  unswept, its rowless target would read as a staged replacement and the
  click would install the abandoned address as the VERIFIED recovery;
  completing (or changing) a password retires every other outstanding
  reset link, so a reset link sitting in a compromised mailbox cannot be
  used to retake the account after the victim's own remediation;
  staged-replacement clicks that fail on a claimed or removed target now
  commit the link's revocation before answering (return-sentinel instead
  of in-transaction throw), so the dead link cannot complete later when
  the blocking state clears; token issuance takes the Account row lock
  before touching token rows — the same ordering as every consumer — so
  overlapping reset reissue and confirmation serialize instead of
  deadlocking (plus the resetPassword peek no longer takes a pointless
  row lock outside the commit unit).
  Design simplification (2026-12-16, owner-directed): automatic email
  reversal is REMOVED. Bearer reversal links create an adversarial
  ordering game with no correct sweep semantics — a kill-all sweep lets
  a faster (or pre-clicking) attacker burn the victim's only remediation,
  a depth-aware sweep leaves stale former-mailbox authority alive after
  recovery — so the victim's remediation moves to the verified recovery
  method and administrator-assisted paths, both mandatory V1 release
  gates (docs/roadmap/account-security-deferred.md). The sign-in email
  change is now single-token: verification of the NEW address completes
  the change in one locked transaction and revokes every platform session
  (credential-grade — the user signs in fresh); the previous address
  receives informational security notifications at request time and at
  completion, neither carrying any reversal or recovery link and both
  advising administrator contact for unauthorized changes. Password
  reset resolves the verified PRIMARY only — never a recovery address:
  recovery-address-based recovery is a separate workflow with its own
  verification, rate-limiting, and audit discipline. The
  `emailChangeRevoke` token/event vocabulary stays dormant in the
  schema (no migration, no contraction); the revoke consumer, endpoint,
  landing page, and sweep machinery are deleted. The api now warns
  loudly at production bootstrap when the bound mailer cannot deliver —
  the notifications are the victim's only detection channel, and the
  real delivery integration is itself a V1 gate. Specs `07` v0.10,
  `03` v1.22.
  Security review fixes (2026-12-17): the stateless MFA login challenge
  is now bound to a credential-state epoch —
  `platform_users.credentials_changed_at` (authored into the base 0002
  migration), bumped by every credential
  write (password set/change/reset through `setAccountPassword`,
  sign-in email change at confirm) — so authentication-in-progress
  authorized under retired credentials can no longer complete into a
  fresh session after the victim remediates (CWE-613); and the
  confirm-time verification sweep is scoped to the retired address
  exactly, fixing collateral damage where the rowless-orphan sweep
  killed legitimate staged recovery replacements in flight (a staged
  replacement is rowless BY DESIGN until its verification completes).
  Regression proofs: password-change and email-change both kill
  outstanding challenges while fresh logins challenge and complete;
  a staged recovery replacement survives a sign-in change and swaps
  atomically. Spec `03` v1.23.
- **Global Accounts and platform → tenant token exchange** (2026-12-14,
  `feature/platform-accounts`, pending review): ADR 0008 catalog credential
  ownership, verified Account emails, platform sessions and global MFA sealed
  under `pdek1.`; audience-separated access tokens and authoritative
  `select-tenant` policy checks with convergent tenant sessions. Tenant
  principals retain RBAC and RLS without credential columns. Adds Account
  tombstone erasure, idempotent invite linking and membership reconciliation,
  plus the web tenant picker, switching and MFA enrollment gate. Spec 03
  v1.18 reconciles RESTRICT Account FKs, tombstone erasure, normalized
  attempted-email telemetry (D1–D3) and review-hardened identity lifecycle
  semantics; catalog audit conventions, security-policy naming and
  unconditional Account-email uniqueness follow D4–D6.
  Pre-PR review: automatic stale-binding and expiry revocations stamp the
  system principal; the optional `tenantSessionId` hint is explicitly
  documented as currently ignored, with actor/convergence regression tests.
  Security review hardening: admin tenant-session revocation is not undone
  by refresh-driven re-entry; refresh reuse detection distinguishes a
  rotated-out valid credential from a never-valid secret via
  `previous_refresh_token_hashes`; `DEPLOYMENT_TOPOLOGY=saas` implies MFA for
  seeded privileged roles; principal status transitions are validated in a
  row-locked tenant transaction with actor-correct events, terminal
  revocation and invitation-token invalidation; invite preflight rejects
  ineligible principals before Account creation, and new invite Accounts
  activate only after the tenant link commits so a cross-store race cannot
  leave an unlinked active Account; host-resolved origins bind
  membership discovery and selection to their usable tenant (specs `02`
  v0.10, `03` v1.18, `07` v0.7, `13` v0.11, `14` v0.12).
  Follow-up hardening: `previous_refresh_token_hashes` retains only the
  newest 20 rotated-out credential hashes so long-lived platform sessions do
  not grow without bound; replay detection remains exact inside that window,
  while older evidence is explicitly indistinguishable from a forged secret
  (specs `03` v1.19, `07` v0.8, `13` v0.12; ADR 0006/0008 semantics
  updated). Role-based SaaS MFA policy evaluation is factored into a pure
  helper with unit coverage for privileged and non-privileged topology
  outcomes.
  Compose e2e repair: pre-provisioning `/health` and first-run `/setup/*`
  are explicit public platform-scope routes, restoring the nginx-probed
  health gate. The Playwright harness now performs login + `select-tenant`,
  chooses platform/tenant access tokens by route audience, uses operator
  `dist/invite.js` seams for invite/reset credentials instead of obsolete
  credential-table fixtures, clears catalog Account MFA state, and aligns
  the host-bound cross-tenant denial assertion with global credentials.
  Review-follow-up hardening: SaaS security-policy writes cannot remove the
  last supported MFA method, while pre-existing empty rows are treated as
  `{totp}` for mandated privileged roles rather than locking administrators
  out of the repair surface; verified-email password reset can recover an
  interrupted invited Account without making it sign-in capable before a
  replacement invitation activates it; uppercase `TENANT_FIXED_ID` spelling
  is canonicalized so fixed-deployment auto-entry and host binding agree
  (specs `03` v1.20, `07` v0.9, `14` v0.13; ADR 0008 semantics updated).
  Entitlement operator fix: the CLI reads its fixed-tenant default from the
  validated `ConfigService` and canonicalizes `--tenant` UUID spelling, while
  `EntitlementService` canonicalizes defensively at the fixed-tenant
  comparison; uppercase `TENANT_FIXED_ID` can no longer make license upload
  or refresh reject the configured tenant.
  **Pre-release schema reset:** CREATE migrations are reshaped and renumbered
  contiguously to 0001–0092; development databases must be rebuilt with
  `docker compose down -v` (destroys local database volumes; export anything
  needed first). Do not apply this rewritten history to an existing database.
- **Tenant security principals, uniform audit tails, actor
  integrity, and explicit role scopes** (2026-12-12, on
  `feature/tenant-principals` — uncommitted pending owner review):
  implements ADR 0009 across the business schema while keeping the
  pre-PR-C credential model operational. `business.users` becomes the
  tenant security principal (`user_type`, nullable contact identity,
  `platform_user_id` value reference, visibility/status CHECKs, partial
  uniques, and the constant per-tenant system principal);
  `user_roles.scope_type` becomes explicit (`all`/`self`/`scoped`) with
  NULL-safe dedupe and deferred composite scope FKs; `api_keys` binds a
  generated `api_user` principal type and drops its parallel scopes
  blob; every tenant-scoped business table carries the canonical
  `rowversion, created_by, created_at, updated_by, updated_at,
  deleted_by, deleted_at` tail with composite actor FKs. Runtime writers
  stamp acting principals (system work stamps `SYSTEM_PRINCIPAL_ID`),
  interactive auth excludes non-human principals, `self` scope resolves
  only the principal's own linked employee (including separated alumni),
  `app_runtime` loses DELETE on principals, subject erasure anonymises
  rather than deletes them (scrubbing the transitional credential
  columns to the never-matching placeholder hash, no TOTP secret, MFA
  off), owner-tier fixture teardown moves behind
  migration-owner credentials (the manifest delete order now clears
  user_roles ahead of the employee cluster — the deferred
  scope_manager FK otherwise made manager-scoped tenants unerasable), and migration/behavior checks cover the
  principal matrix, actor-FK rejection, grants, scope shape, API-key
  type FK, erasure, and teardown.

- **Spec: core identity architecture — global Accounts, tenant security
  principals, actor integrity, placement seam** (2026-12-12, on
  `feature/core-identity-spec` — uncommitted pending owner review; docs
  only, no code or schema change): constitution amendment `00` v0.6.0
  (owner sign-off) rewrites the frozen §3 identity bullet — credentials,
  MFA secrets, recovery codes, and platform sessions move to one global
  catalog **Account** per person (`platform_users`, meaning widened from
  vendor operators); tenant access stays tenant-owned as
  `business.users` **security principals** (`user | api_user |
  system_job | support`) + slim tenant sessions + RBAC under RLS. New
  ADRs: **0008** (global accounts + two-step platform → tenant token
  exchange via `POST /auth/select-tenant`; single-origin hosted tier with
  token-`tid` resolution, host sources must agree; tenant
  `SecurityPolicy` in business with typed columns — no double 2FA,
  enrollment gate, step-up; `account_emails` primary + verified recovery
  email in one uniqueness namespace; `tenant_memberships` replaces
  IdentityStub; TOTP under a platform DEK; progressive (account, ip)
  lockout counted from `account_auth_events`; web access tokens — platform
  and tenant — in memory + `Authorization: Bearer` only; tenant-session
  create-or-reuse anchored by a partial unique), **0009** (principal
  CHECKs + deliberate partial uniques, constant `SYSTEM_PRINCIPAL_ID`,
  support principal per operator, API keys bound to an `api_user`
  principal with no `scopes` jsonb, **uniform ownership/audit tail
  `rowversion, created_by, created_at, updated_by, updated_at,
  deleted_by, deleted_at` on every tenant-scoped business table**
  (append-only tables included; today only `rowversion` is universal),
  composite RESTRICT FKs on every tail and domain actor column — NO
  ACTION on
  users' self-refs, ISO tables exempt — no runtime DELETE on users via
  grant, subject erasure = anonymisation, `user_roles.scope_type ∈ {all,
  self, scoped}`, employment-stint-bound leave decided/build deferred),
  **0010** (`isolation_tier` + logical `db_cluster_key`, routing
  `TENANT_EXECUTOR` / `TenantDbResolver`, env-only connection strings,
  fail closed). ADR 0002 → superseded; 0004/0006/0007 amended. Decision
  log: F3/F6/F7/F8/F13/D20 revised, D23–D25 added, four superseded rows.
  Specs: `01` v0.4, `02` v0.9, `03` v1.15, `05` v0.5, `07` v0.6, `08`
  v0.8, `09` v0.4, `13` v0.10, `14` v0.11, `16` v0.3, `employee-core`
  v0.9.4, `leave` v0.9.3 (F-LEAVE-8);
  `AGENTS.md` tenancy rules. Implementation follows as PR-B (principals +
  audit tail + actor FKs + `scope_type`, columns and constraints in one
  pass), PR-C (Accounts + exchange), PR-D (account
  recovery hardening), PR-E (placement seam); the leave stint binding is
  its own card.
- **Web — bare conflicts surface as the server's rejection, never a
  TypeError** (2026-12-21, on `feature/menu-rowversion-wiring-reapply`
  — uncommitted pending owner review): regression fix for the v0.14
  disclosure boundary's client blast radius. When a stale write meets
  the bare conflict (no `current` — read authorization revoked
  mid-session, write retained), two consumers ahead of the controller's
  fallback read the missing record: the `viewWrite` DTO adapter
  projected `view(undefined)` and the labels-tab `patchApplying` retry
  helper read `current.id` — both produced a JavaScript TypeError the
  error panel displayed instead of the stale-write message. Both now
  rethrow the ORIGINAL typed error untouched: no fabrication, and no
  second PATCH ever issues from the labels helper (it would carry
  undefined id/token). The controller's existing fallback then surfaces
  the server's conflict message. `02` v0.15 §10.1's client contract
  rules the posture: a 409 without `current` cannot merge — surface the
  rejection plainly, never fabricate the fresh side. Regressions:
  `menu-concurrency.test.ts` pins the adapter preserving the original
  error instance; `menu-write-path` pins no second PATCH on a bare
  conflict (web studio+hooks suites 64/64).
- **Studio menus — conflict payload bounded by read authorization
  (CWE-862)** (2026-12-21, on `feature/menu-rowversion-wiring-reapply`
  — uncommitted pending owner review): `02` v0.14 §10.1 rules the
  disclosure boundary. The 409 `current` — the row re-serialized through
  the endpoint's normal read projection — embeds EXACTLY when the caller
  passes the read authorization the endpoint's detail read demands.
  Read and write are independent keys: a write-only principal
  (`studio:write` without `studio:read` — an automation/api-key shape)
  can fabricate staleness at zero cost (any wrong token value IS a
  stale token), so an unguarded `current` was a non-mutating read
  oracle over any addressed row in any visibility state — archived,
  deliberately-withdrawn content included, the amplification the
  stale-before-state ordering added. The write-only caller still
  receives the bare conflict — the rejection itself is the write
  path's own semantics: their save IS stale — while interactive
  editors with valid read authorization receive `current`, allowing
  conflict resolution without an additional fetch (the owner-approved
  spec wording). Implementation: `ConcurrencyContext`
  gains a REQUIRED `embedCurrent` decision per surface; the
  serializer is skipped entirely when false; the canon filter never
  grows a `current` key for a bare conflict; the contracts guard keys
  on the reserved conflict code alone; the web merge loop falls back
  to plain-error surfacing when no projection arrives (the
  permission-revoked-mid-session edge). Tests: DB-gated concurrency
  spec gains the write-only oracle proof (fabricated staleness,
  nothing disclosed — archived rows included — the write still
  rejected) plus the read-holder contrast (7/7); machinery, filter,
  contracts, and web unit coverage. The pre-existing success path —
  successful mutations returning full details to write-only callers —
  remains as previously accepted, a separate consideration.
- **Studio menus §10.1 hardening — review findings closed, import lane
  simplified to a declared unguarded write** (2026-12-21, on
  `feature/menu-rowversion-wiring-reapply` — uncommitted pending owner
  review): `02` v0.13 §10.1 records the stale-before-state ordering rule,
  the declared-bypass-lane honesty rule, the baseline-rebase revert rule,
  and the optional-wire-posture rollout rule — `expectedRowversion` is
  optional on mutating endpoints while the per-surface rollout proceeds,
  tightening to mandatory ruled per-surface once its consumers implement
  the merge loop (closing the mandatory-vs-optional gap found in the
  contract review); the spec header moves to `status: approved` on owner
  sign-off. Three review findings closed in the rowversion/UI-conflict scope.
  (1) Menu-bearing import bundles now demand `studio:read` in addition to
  the controller's `studio:write` — menu keys are tenant-guessable slugs
  and the import report/conflict surface discloses artifact state (dry-run
  included), so the write key alone no longer oracles menu content; the
  gate is menu-scoped, other kinds unchanged. (2) The hierarchy panel's
  Cancel reverts to the controller's CURRENT baseline (the rebased server
  record after a dismissed conflict) via the controller's new
  `revertDraft` instead of the load-time detail prop — the
  dismiss-then-cancel flow can no longer resurrect stale content as a
  dirty draft already holding the newer token. (3) Stale-before-state
  ordering on every guarded direct write (content PATCH, rename,
  unpublish, visibility transitions, restore/unpurge): a first publish /
  unpublish / visibility flip in another window now earns the editor the
  409 envelope with `current` instead of a bare `STUDIO_DEF_STATE_INVALID`,
  while a fresh-token retry of an ineligible write still rejects on state
  — receiving `current` never makes an invalid write writable;
  authorization (workspace ownership, transition privilege, the
  restore-retitle write key) still precedes the precondition so an
  unauthorized actor learns nothing. The two import-lane findings (the
  replacement-copy token collision and the guarded-import rename reversion)
  close by REMOVAL rather than mechanism: import-apply had no consumer of
  its precondition — portable bundles are cross-environment and the web
  client never sends one — so the guarded-import capability is withdrawn
  as speculative generality. Import-apply is now `02` §10.1's first
  DECLARED unguarded lane: applying a bundle is a deliberate declarative
  overwrite (name and content), taking no precondition; the write-side
  invariant still holds — every definition row the import writes bumps
  its rowversion + writer stamp, so a concurrent editing session's next
  save meets the 409 instead of silently overwriting imported content.
  RecordLock remains a separate future responsibility — nothing here
  pre-builds it. Tests: DB-gated `studio-menu-concurrency` spec keeps the
  lifecycle-precondition coverage and gains the publish-race,
  unpublish-race, and import-overwrite-bumps-workspace-token cases (6/6);
  `studio-builders` gains the read-gate case; web gains the `revertDraft`
  + dismiss-then-cancel controller tests (13/13).
- **Studio menus — first `02` §10.1 consumer (`rowversion` wired end to
  end)** (2026-12-10, on `feature/menu-rowversion-wiring-reapply` —
  uncommitted pending owner review): `02` v0.11 records the landing order;
  the menus surface adopts the optimistic-concurrency contract for every
  DIRECT write; the config-engine lifecycle guards are
  unchanged (the workspace row stays the pessimistic lock →
  `STUDIO_ARTIFACT_LOCKED`; publish's `base_version` check stays
  `STUDIO_EDIT_STALE`; publish/edit/cancel-edit take no token). The uniform
  audit tail already provides `business.menu_definitions.updated_by` through
  migration `0076` (a composite actor FK in the current schema); every write
  path stamps it from the actor (inserts, content saves, rename, publish +
  incumbent suspension, unpublish, visibility flips, import). Read DTOs
  (detail + list summaries) extend `RowversionedView`: `rowversion` +
  `updatedBy {id, name}` of the ADDRESSED row (workspace or canonical),
  resolved through the same user lookup as the lock-owner payload. Direct
  write bodies extend `ExpectedRowversion` (optional — per-surface rollout):
  PATCH content (workspace / draft canonical — now also bumps the target
  row's token + writer), rename, unpublish, archive/restore/purge/unpurge,
  and import-apply (a menu bundle entry's `expectedRowversion` names the
  landing row). Services resolve FOR UPDATE → `assertExpectedRowversion`
  early (before any dependent write, e.g. archive's workspace destroy) →
  the guard-form `updateMenuDefinition` → `resolvePreconditionedUpdate`
  (missing → `STUDIO_DEF_NOT_FOUND`, stale → `409
  STUDIO_MENU_CONCURRENT_MODIFICATION` with `current` re-read through the
  endpoint's normal detail projection in the same transaction). A
  canonical-record write carrying a workspace token is refused
  (`STUDIO_DEF_STATE_INVALID` — the token names the addressed row). Web:
  the grid's rename/unpublish/visibility verbs and the hierarchy panel's
  content save (incl. the pre-publish save) drive the bare
  `createConcurrentRecord` controller over menu-shaped records and render
  the shared `ConflictModal` (menu field labels, item-summary formatting);
  the labels-tab write router sends the token of the row it just read and,
  its draft being an item operation, replays the operation once on the
  409's `current`. `ConflictModal` attribution: the signed-in user's own
  write → "You saved changes in another window."; another user → named;
  no stamp → generic. Tests: DB-gated `studio-menu-concurrency` spec
  (stale/fresh/absent rename with `current` = the read DTO, two-tabs
  same-owner workspace save, draft/unpublish/archive/restore/import),
  db-business fake-client `updated_by` SET shape, web router replay +
  attribution; existing studio integration specs green.

- **Platform optimistic-concurrency primitive — `rowversion` wire +
  client contract** (2026-12-10, on `feature/platform-rowversion-contract`
  — uncommitted pending owner review): the `02` §10.1 contract end to end,
  without surface wiring. `packages/contracts` adds the read-DTO mixin
  `RowversionedView` (`rowversion` + optional `updatedBy {id,name}`), the
  request-body mixin `ExpectedRowversion`, and the 409 body
  `ConcurrentModificationError<T>` — `{ error: { code:
  "<DOMAIN>_CONCURRENT_MODIFICATION", … }, current: T }` with `current` the
  endpoint's normal read DTO. db-business gains the precondition primitive
  (`rowversionPredicate` + `settlePreconditionedUpdate` →
  `updated | notFound | conflict`, never a silent zero-rows); the reference
  implementation is `updateMenuDefinition`'s new guard-object form
  (`{ expectedRowversion?, expectedStatus? }`) — the legacy positional form
  is unchanged — with a non-DB unit test asserting the emitted WHERE/params
  and all three outcomes. The api adds `ConcurrentModificationException`
  plus the shared `resolvePreconditionedUpdate` / `assertExpectedRowversion`
  helpers (row resolves first: missing → domain 404, stale → 409 with
  `current` through the read serializer), and `CanonExceptionFilter` lifts
  `current` beside the canon `error`. The web adds `mergeDraft` (per-field
  three-way merge), the `useConcurrentRecord` hook over a framework-free
  controller (409 → merge applied before the modal → keep-mine retries with
  the fresh rowversion / take-theirs adopts `current`), the host-rendered
  `ConflictModal` (names the last writer, per-field keep-mine/take-theirs),
  and a typed `ConcurrentModificationApiError` so the transport propagates
  `current` instead of flattening it into a toast. Wiring
  `expectedRowversion` into the menu endpoints/UI (and DB-gated coverage)
  is the follow-up task.

- **Spec: universal module extension model + 409 current-record payload** (2026-12-10, on `spec/platform-extension-model` — uncommitted pending owner review): `00` D22 + `02` v0.8 §14 — one extension contract for all module kinds (core/premium/partner/customer): modules pin published `sdk`/`ui`/`theme`/`contracts` as versioned deps; platform capabilities (conflict modal, record-lock UI, App Launcher, slide-over sheets, workflows) are host-rendered and invoked/slotted via the sdk client contract, never vendored; module manifest + module-scoped table prefix + full business-table invariants + one-React externals + failure isolation + hosted-catalog review gate + core dogfooding. `02` §10.1: the 409 body embeds `current` (the row re-serialized through the endpoint's normal read projection — no re-fetch), and the conflict modal offers record-level take-theirs or keep-mine-merge with per-field resolution.


- **Migration consolidation + business-table `rowversion`** (2026-12-10,
  on `feature/migrations-consolidate-rowversion` — uncommitted pending owner
  review): the pre-release migration set is consolidated so each table's
  final shape lands in its create migration, the coordinated catalog/business
  sequence is renumbered contiguously, and historical migration-number
  citations are re-pointed at tables/files (older CHANGELOG/docs history
  still cites pre-consolidation numbers). Every business-schema table now
  carries `rowversion bigint NOT NULL DEFAULT 1` (append-only ledgers and
  ISO reference tables included; catalog tables excluded), mirrored in the
  Drizzle schema; every db-business update helper bumps
  `rowversion = rowversion + 1` inside its UPDATE per `02` §10.1.
  Applied-migration immutability becomes absolute at the first tagged
  release — this consolidation is the last sanctioned renumber.

- **Spec: platform optimistic concurrency — `rowversion`** (2026-12-09,
  on `spec/platform-optimistic-concurrency` — uncommitted pending owner
  review): `02` v0.7 §10.1 rules the write-path contract — every mutable
  domain row carries `rowversion bigint` (a pure concurrency token,
  distinct from the Studio publish `version`); repo update helpers bump
  `rowversion = rowversion + 1` inside the conditional UPDATE
  (engine-agnostic — no triggers/native types, self-host portability);
  mutating endpoints carry `expectedRowversion` and reject
  `409 *_CONCURRENT_MODIFICATION` atomically; the client never loses
  edits — a shared `useConcurrentRecord` primitive does the
  baseline/draft/fresh three-way merge with a per-field conflict modal
  naming the last writer. `03` v1.13 adds the column to the Employee
  sketch; `config-engine` v0.11 re-ranks §7.5's record lock as an
  optional UX layer over the always-on `rowversion` integrity layer
  (domain-record locks land per-surface with TTL; Locked Records screen
  still deferred, reads both shapes). Employees land first.

- **Spec: `version` becomes a publish-only counter** (2026-12-09,
  on `feature/studio-nav-model` — uncommitted pending owner review):
  `config-engine` v0.10 — metadata writes (rename, import-applied names)
  apply immediately to the canonical record, land an audit event, and
  NEVER increment `version`; the counter moves only when a publish
  overwrites live configuration. This removes the self-stale class
  entirely (nothing can move `version` while a workspace exists), keeps
  owner metadata writes safe mid-edit, and makes `STUDIO_EDIT_STALE`
  a documented backstop rather than a reachable state.

- **Canonical+workspace lifecycle implemented for menus** (2026-12-09, on
  `feature/studio-nav-model` — uncommitted pending owner review): menus move
  onto the `config-engine` v0.9 machine — one canonical record plus at most
  one `is_workspace` editing copy per artifact. `StudioCanonicalDefinitionService`
  is the new kind-independent lifecycle machine (artifact resolution,
  ownership-scoped lock assertion with owner display lookup, checkout/cancel/
  publish/unpublish transactions, publish serialization, workspace destruction
  on lifecycle removal) built to absorb the other composite kinds as they
  migrate; `StudioMenusService` leaves the versioned-chain machinery
  (forms/dashboards/themes stay on it unchanged). Publish overwrites the
  canonical content in place, destroys the workspace, bumps the traceability
  `version`, and lands the audit event carrying a JSON snapshot of the
  REPLACED content; first publish is lightweight and republishing a suspended
  artifact is a pure status flip (the rollback path). Cross-artifact publish
  suspends the incumbent published menu by status flip only. Fail-loud
  concurrency: overwrite publish rejects `409 STUDIO_EDIT_STALE` when the
  canonical moved since checkout; every non-owner modification rejects
  `409 STUDIO_ARTIFACT_LOCKED` with the lock owner in the payload while the
  workspace exists — direct canonical content writes are blocked for everyone
  including the owner. Endpoints: `POST /:id/edit` + `/:id/cancel-edit`
  replace `revise` on the menus controller; import follows the lock
  (owner → workspace, never-published → draft canonical in place). The Menu
  Builder UI is rewritten artifact-centric: the grid groups canonical +
  workspace rows, the hierarchy panel drives the start-editing → edit →
  publish/cancel lifecycle with the locked-by banner, and the labels tab is
  disabled with lock-owner messaging while a workspace exists. Lifecycle
  specs rewritten for the new machine (publish-overwrite snapshot shape,
  suspend/republish transitions, editing-copy concurrency, stale publish,
  cancel-discards); the e2e menu leg exercises the checkout flow.

- **Spec: composite lifecycle redesigned — canonical record + editing copy**
  (2026-12-09, on `feature/studio-nav-model` — uncommitted pending owner
  review): `config-engine` v0.9 abolishes retained version rows
  (`superseded`) as the platform direction — each composite artifact is one
  canonical record updated in place, content edits to published artifacts run
  through an ephemeral `is_workspace` editing copy (existence IS the
  ownership-scoped edit lock; `STUDIO_ARTIFACT_LOCKED`), publish overwrites
  in place carrying a replaced-content audit snapshot, `version` becomes a
  traceability counter, metadata (menu `name`) lives only on the canonical
  record with audit-only history, and `suspended` replaces superseded as the
  offline-but-intact state (unpublish + cross-chain publish). Per-kind
  migration posture: menus migrate now under a folded
  `(tenant_id, lower(name)) WHERE NOT is_workspace` unique; forms await the
  consumer-snapshot rule (submission-time snapshots); the Locked Records
  admin screen is a deferred platform capability.

- **Named multi-menu chains** (2026-12-09, on `feature/studio-nav-model` —
  uncommitted pending owner review): menu definitions gain tenant-visible
  `name` while `key` becomes a server-minted chain slug; creation,
  rename, restore/unpurge replacement names, import/export round-trips, and
  service-level name uniqueness cover active, archived, and purged-restorable
  chains. Publication is now tenant-wide — publishing any chain supersedes the
  incumbent across chains, backed by the per-tenant singleton partial unique —
  and menu resolution keeps `main-nav` only as the internal resolve/cache
  target. The Menu Builder gains name dialogs, chain filtering, a rename row
  action, incumbent-name publish warnings, and restore-conflict renaming.

- **Menu Builder business UI + published-menu in-place PATCH** (2026-12-08, on
  `feature/studio-menu-builder` — uncommitted pending owner review):
  `/studio/menus` is rebuilt from the generic `DefinitionManager` JSON
  textarea into a two-tab business UI on the design system — a version grid
  (client-bucketed Active/Superseded/Archived/All views over one `view=all`
  fetch, `StatusPill` lifecycle badges, permission-gated row actions routed
  through `ConfirmDialog`/`ReasonDialog`) plus a hierarchy panel with tree
  editing (sibling reorder, subtree delete, two-level add, unsaved-changes
  guard), and a "Custom Menu Name" tab that renames builtin/tenant labels on
  a launcher-style tile grid with inline rename/reset backed by the
  `menu-write-path` routers. The item sheet follows the `/employees`
  record-sheet convention — opens read-only, Edit flips the fields,
  `MENU DETAILS` bordered field rows, Cancel | Save Changes footer, Remove
  routed through the panel's confirm. On the API the composite draft-only
  write gate is extracted to `editableStatuses()` — `StudioMenusService`
  overrides it to `["draft","published"]`, so `PATCH` on a published
  `main-nav` rewrites `items[]` in place (same `validateContent` + merge
  validation, `studio.def.updated` audit, `invalidate(key)`; status/version
  unchanged) while forms/dashboards/themes stay draft-only. Menu summaries
  now expose `deletedAt`/`purgedAt` for client bucketing; the ui package
  gains the `ReasonDialog` primitive plus `statusTints` lifecycle tones;
  `session.refreshMenu()` refetches only the resolved menu (failures log a
  console warning); `menu-depth.ts` is absorbed by `menu-write-path.ts`;
  `POST /studio/menus/validate` gains a client wired into the panel's
  editable JSON view (validate + apply-to-tree); `DefinitionManager`
  actions are retrofitted to dialog confirmations and its Save/JSON editor
  is gated on editable status. Review-hardening details: `treeToItems`
  keeps builtin-keyed rows on their stored group position (flat-index
  emission silently reordered them in the resolved nav) and hides `↑`/`↓`
  on those rows; `+ Child`/parent options only offer merge-valid parents —
  builtin roots absent from `items[]` are offered and materialized as
  default override rows on apply; badge options come from the
  `BADGE_SOURCES` vocabulary; Revise is hidden while a live draft exists;
  builtin subtree-deletes confirm with revert-to-default copy; the panel's
  save cluster renders only while the tree is dirty.

- **Studio draft uniqueness is visibility-aware + grid lifecycle fixes**
  (2026-12-08, on `feature/studio-menu-builder` — uncommitted pending
  owner review): `findDraft{Form,Menu,Dashboard,Theme}Definition` now
  filter `deleted_at`/`purged_at`, and the four `*_one_draft_per_key`
  partial unique indexes gain live-only predicates in the original
  migration files (pre-release — no production data to migrate) —
  archive/purge stamp the row without clearing
  `status='draft'`, so a dead draft occupied the one-open-draft slot
  forever and wedged `revise` on `STUDIO_DEF_STATE_INVALID` "a live draft
  exists"; a DB-gated spec pins archived/purged drafts not blocking
  revise. The menu version grid mirrors the server's lifecycle guards:
  Hard delete is offered on live draft/superseded rows (was purged-only,
  which the server always rejects); the inspector panel mirrors the
  grid's view bucket — same-id status transitions clear it while
  cross-version actions (revise, restore) auto-follow into the bucket
  the new record lands in.

- **Studio builder review round-2** (2026-12-08, on
  `feature/studio-menu-builder` — uncommitted pending owner review):
  published-menu PATCH escalates to `studio:publish` per row (a live
  menu edit is publish-equivalent — `assertPatchActor` hook +
  `Actor.permissions`); `persistToPublished` takes an item OPERATION
  applied to the write target's own items so a label rename can no
  longer wipe a draft's saved content; import selects only a LIVE
  draft for replace-draft (dead drafts mint new versions;
  `frozenDraftReport` retired); restoring a draft while a live
  successor holds the draft slot returns a lifecycle conflict instead
  of an untranslated 500 (composite + forms restore paths); `noChain`
  matches the server's permanent-key rule (archived-only chains stop
  advertising Add menu, and a failed chain fetch stays `null` rather
  than faking empty); the hierarchy panel stays mounted across tab
  switches (`forceMount`) so the working tree survives; Apply-to-tree
  runs the canonical `validateMenu` gate first — cyclic/dangling/
  duplicate JSON keeps its error state instead of silently dropping
  items; the post-mutation record refetch only applies while the
  selection still points at the same record (revise no longer reopens
  the source version over the new draft).

- **Studio builder review round-3** (2026-12-08, on
  `feature/studio-menu-builder` — uncommitted pending owner review):
  three interactions introduced by the mounted-panel change are closed
  — the record reseed now skips only a same-version refetch that
  disagrees with a DIRTY working tree (a label save landing on a
  different version can no longer erase unsaved hierarchy edits, while
  post-save and identical refetches still re-baseline; the panel also
  stamps the baseline on its own successful write); JSON validate/apply
  callbacks carry a monotonic sequence + record/text guards so a
  validation that returns after a version switch or further typing is
  dropped instead of installing the previous version's items; and the
  force-mounted builder tab gains an explicit `hidden` so the inactive
  panel leaves the a11y tree and hit-testing instead of staying
  visible and interactive.

- **Spec: V1 navigation node model + named-menus rulings finalized**
  (2026-12-08, on `feature/studio-nav-model` — uncommitted pending
  owner review): `config-engine` v0.8 — §2.4 gains the node model:
  `type: 'module'|'page'` on menu items as a **write-time structural
  constraint only** (validation, parent-picker, drag/drop — never a
  render switch); categories are code-owned chrome frames (relabelable
  via key-match, never tenant-created/deleted/reparented); validity
  matrix `parent→category` = depth-1 module|page, `parent→module` =
  depth-2 page, `parent→page` invalid; routed module = container +
  destination (the "Open {label}" self-row ships marked interim —
  long-term model is mini-subtree landing pages); container gates
  apply subtree-wide; package-declared node capabilities keep the
  Menu Designer generic; depth ≤ 2 is a V1 UI constraint, not an
  architectural limit. §7.1 named-menus refined: `name` unique across
  ALL non-hard-deleted chains (active + archived + purged), restore
  requires rename on collision, rename rewrites live rows only
  (superseded keep historical names; audit appends one immutable
  event), publish auto-supersedes cross-chain with a dialog warning.
  `workflow-reporting` v0.3 — §15.4 vocabulary sync: report parents
  are `module` nodes under the `reports` category frame, leaves are
  `page` type.

- **E2E: studio-surfaces menu leg updated for the Menu Builder UI**
  (2026-12-08, on `feature/studio-menu-builder` — uncommitted pending
  owner review): the lane's menu leg still drove the retired generic
  DefinitionManager flow (`Create draft` → row `Edit` → `textarea` →
  `Save`); the missing "create draft" button burned the 540s test
  timeout × retry on every push, cancelling the 15-minute e2e job. Now:
  `Add menu` (only when the chain is empty — re-runs still converge) →
  row click loads the hierarchy panel → `View JSON` → edit →
  `Apply to tree` → `Save draft`. The drafts-list assertions on both
  menu + dashboard legs poll the API — the `tr` substring check can
  pass before the create POST commits.

- **Studio builder review — DB-gated regression fixes** (2026-12-08, on
  `feature/studio-menu-builder` — uncommitted pending owner review): two
  CI-only spec failures traced to earlier rounds — (1) import's
  draft-target selection restored to preference ordering
  (`selectImportDraft`: live draft → archived draft → purged draft) with
  the `frozenDraftReport`/`lifecycle-frozen` gate reinstated across all
  four apply paths — an ARCHIVED draft takes the replacement in place
  without being restored (§10: visibility is orthogonal), a chain whose
  only draft is PURGED freezes with no minted replacement, and a live
  draft still beats a dead one (the original defect); (2)
  `filterMenuGroups` exempts `unresolved` rows from the routeless-leaf
  drop — an unknown route compiles to no `routeId`, so the diagnostic
  row (`unresolved: true, reason: "unknown-route"`) was being eaten as
  empty chrome before the caller could see it.

- **Studio builder review round-6 — merged-JSON validation gate**
  (2026-12-08, on `feature/studio-menu-builder` — uncommitted pending
  owner review): `applyJsonToTree` now validates the MERGED item set
  through `validateMenu` before `itemsToTree` — a JSON edit and a saved
  edit could combine individually valid `parentKey` writes into a cycle
  (different rows → no field conflict), and `itemsToTree` silently
  drops unreachable nodes so publish would have deleted both links. On
  merged-validation failure the buffer and working tree stay put with
  the canonical issue list shown; the response guard additionally
  requires the working snapshot to be unchanged since the merge (a
  second rebase landing mid-flight invalidates the apply). Regression
  test pins the cycle-in-merge → zero-rooted-nodes behavior.

- **Studio builder review round-5 — rebase edge cases + parent-route
  reachability** (2026-12-08, on `feature/studio-menu-builder` —
  uncommitted pending owner review): three review findings on the
  rebase/dedup work — (1) `mergeMenuItems` restores a builtin-default
  anchor row when a server-dropped override (e.g. a name reset) still
  parents merged children — an unsaved child under a reset built-in no
  longer promotes to the root/`configured` group on publish, and its
  stored `parentItemId` still resolves; (2) the JSON editor tracks the
  snapshot its buffer seeded from — typed-but-unapplied JSON survives a
  same-record rebase (reseed now fires only on a clean buffer or a
  record switch), and Apply reconciles the buffer through
  `mergeMenuItems` instead of installing a stale snapshot over merged
  server edits; (3) routed parents keep their destination — `itemAsChild`
  + the launcher drill-down lead with an explicit `nav.openItem`
  ("Open {label}") row/tile, so configured children under a routed item
  (builtin `notifications`, or a tenant root) can't strand its page;
  routeless parents stay child-only containers.

- **Spec: Reports nav surface + built-in definitions** (2026-12-08, on
  `feature/studio-menu-builder` — uncommitted pending owner review):
  `workflow-reporting` v0.1 → **0.2** — new §11.4 specs built-in report
  definitions as DATA (code-owned `BUILTIN_REPORT_DEFINITIONS` seeded
  per tenant as published v1 rows with a `builtin` flag — the §3.2
  workflow posture verbatim, idempotent on key_normalized + backfill
  migration) and an `enabled` fail-closed flag (absent from nav AND
  non-executable, status-independent); new §15.4 specs the end-user
  **Reports** nav surface — `REPORT_NAV_CATEGORIES` routeless parents
  with published+enabled definitions INJECTED as children at
  `resolve/menu` (decision note: injection over menu_items rows because
  a custom report is tenant data with no routeId and menu config must
  never re-gate reports), the parameterized `report-viewer` →
  `/reports/:key` destination, permission projection from the
  dataSource rootRowAccess.permission + `report:execute`, empty-
  category drop, menu-cache invalidation on report writes, and the
  `admin-reports` → Studio "Report Builder" relocation; seeds §20 +
  finding F-WR-10 added. `config-engine` v0.6 → **0.7** — §2.4 records
  resolution's third dynamic item source.

- **Studio builder review round-4 — saved-vs-working rebase**
  (2026-12-08, on `feature/studio-menu-builder` — uncommitted pending
  owner review): a same-version refetch that lands over a dirty
  working tree no longer leaves the tree's baseline stale — it runs a
  field-level three-way rebase (`mergeMenuItems`: prior snapshot vs
  fresh server items vs working copy), so a Custom Menu Name rename on
  an unedited item survives inside the tree and publishing can't undo
  it. Divergent same-field edits keep the local value provisionally and
  open a resolution dialog listing each conflicting key/field — "Keep
  my edits" / "Use saved values" (`applyMergeServerValues`); the saved
  snapshot advances to the fresh fetch either way so dirty tracks only
  remaining local intent.

- **Menu group headers — routeless roots + no self-row duplication**
  (2026-12-08, on `feature/studio-menu-builder` — uncommitted pending
  owner review): a tenant ROOT menu item no longer requires a
  Destination Page — `normalizeMenuMergeItems` enforces `routeId` only
  for tenant children (a child is a leaf with nowhere else to go), so a
  "Quick Links"-style top-level item can save as a pure grouping
  header; the item sheet's required asterisk and `canApply` follow the
  same rule. `filterMenuGroups` now drops a route-less TENANT item with
  no surviving children — empty chrome — while builtin route-less
  leaves keep the disabled unshipped-module affordance. A parent with
  children no longer repeats itself as a dropdown/launcher row:
  `itemAsChild` returns no self-row for any parent (only tenant roots
  could carry a route + children — builtin parents are all routeless),
  and the app launcher's drilled view drops its self-tile; the
  duplicated "Quick links" row under its own header is gone from
  top-nav submenus, mini-sidebar rows, and the launcher.

- **Navigation launcher chrome** (2026-12-06, on
  `feature/nav-launcher-chrome` — uncommitted pending owner review): the
  additive 9-dot app launcher sits immediately left of the logo on desktop,
  remains available across the existing layout shells, and is the only mobile
  module-navigation control. The launcher drills from module tiles into parent
  and child tile grids — every launcher level uses the same icon+text tile
  vocabulary — keeps panel-internal Home plus Dashboard actions pinned on
  every screen, and reads only the session-gated nav. The nav model
  now groups HR modules under parent items — including Recruitment (Job Orders,
  Post Jobs, Settings) and sibling Onboarding (Shortlists, Interviews, Employee
  Checks, Onboard) — while structural parents land on their first shipped child
  and children render in the existing ModuleLayout mini-sidebar rather than
  inline in the left menu. The desktop key-module strip renders jump menus
  resolved from the session-gated nav tree — module items open dropdowns of
  their module rows and structural rows cascade into submenus (Radix menu
  primitive: roving focus, arrow/typeahead keys, Esc focus-return), with
  unshipped rows dimmed inside the menu rather than linked; nothing about the
  dropdown contents is hardcoded, so tenant menu definitions restructure the
  strip menus automatically.
  The launcher panel itself is fixed-size — five rows of two tiles on
  mobile, four rows of three on desktop, reserved regardless of tile count
  — carries a global typeahead search that matches every tile in the gated
  tree (ancestors included, so a parent query surfaces its children), and
  navigates levels through a single-line breadcrumb rooted at App launcher
  (App launcher › Module › Parent) with a Back button that returns to the
  immediate parent level; the trigger is a compact filled 9-dot glyph in
  the neutral header chrome tokens.
  `left-sidebar`, `compact-sidebar`, `top-nav`, and `hybrid` remain the
  only layout shells and no route paths move. Child-level permission/module
  gates are part of nav-as-data; unshipped modules remain dimmed disabled
  affordances. Server and web builtin nav mirrors moved in parity, tenant menu
  overrides match nested code-owned keys recursively, and appended tenant links
  keep the configured group as their defined landing layer. Specs `04` and
  config-engine record that the launcher is additive chrome, not a layout mode.

### Deps / Tooling

- **Node 26 runtime alignment** (2026-12-06, on
  `feature/node-26-alignment` — uncommitted pending owner review): the canonical
  runtime moves consistently from Node 24 to Active-LTS Node 26 across `.nvmrc`,
  the api/web/migration-runner Dockerfiles, CI lanes, compatibility workflow,
  drift-audit workflow, and spec `08` (v0.7). All five Node image stages pin the
  same `node:26-alpine` manifest-list digest
  `sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb`
  (currently Node 26.14.0). `@types/node` moves to `^26.0.0` (lockfile 26.6.11);
  no unrelated dependency changed. `engines.node` tightens to `>=26` so the
  declared support floor matches the only runtime line now exercised in CI —
  Node 22/24 may still run parts of the repo incidentally, but they are no
  longer advertised as supported development/runtime targets.

  Node 26 evidence: 26.13.0 entered Active LTS (`Lithium`) on 2026-10-28;
  26.14.0 is the verified local/image runtime, with maintenance scheduled from
  2027-10-20 and EOL 2029-04-30. The Node 25/26 breaking-change scan found no
  product call sites for the removed short-GCM-tag behaviour, legacy stream
  modules, `writeHeader`, removed `fs` constants/`SlowBuffer`, or removed
  falsy-host `dns.lookup` pattern; AES-GCM uses full authentication tags.
  Node 26 official images no longer ship Corepack, so the Dockerfiles install
  the exact root-pinned `pnpm@12.21.0` with npm instead of `corepack enable` —
  an alignment-required packaging change, not dependency creep.

  Verification under Node 26.14.0: `pnpm turbo build typecheck lint` 45/45;
  root `pnpm test` 31/31 turbo tasks; `pnpm format:check` PASS; argon2 load +
  hash smoke PASS; migration bootstrap/apply/coverage/isolation/compat/drift
  PASS against the pinned PostgreSQL 18 fixture; db-business DB-gated tests
  42/42. The host DB-gated api run passed 802/803 tests, with the lone failure
  being Windows Defender/host-AV interference opening the intentionally
  written EICAR artifact, not a Node or assertion failure. API boot through
  tsx under Node 26.14.0 succeeded and `/health` returned HTTP 200 with the
  canon envelope. The Storybook build emitted a nonfatal toolchain
  `[DEP0205] module.register()` deprecation warning. Local Docker evidence
  (owner-run `docker compose up --build` on Docker Desktop/Windows, then
  independently re-verified against the live stack): all three images built
  on the pinned Node 26 base — `myofficehrm-api`, `myofficehrm-web`, and
  `myofficehrm-migrate` (~19 minutes each on this host, the cost of the
  Windows file-copy path through the pre-existing `pnpm deploy` stage, not
  a Node 26 regression) — and the full compose stack converged: postgres
  healthy, clamd healthy, the one-shot migrate container exited 0 with
  "converged: all pending migrations applied", api healthy, web up. The api
  container runs node `v26.14.0` in-image and `/health` returns HTTP 200
  with the canon envelope.

- **React Router 8 data-mode line** (2026-12-06, on
  `feature/react-router-8-upgrade` — uncommitted pending owner review): the
  pnpm catalog moves `react-router` `7.18.5` → `8.5.3` for `apps/web`.
  The root Node floor tightens `>=22.12` → `>=22.22` because React Router
  8 requires Node 22.22.0; its React 19.2.7 floor was already satisfied by
  React/ReactDOM 19.3.1. `RouterProvider` now imports from
  `react-router/dom` — the only import-shape migration this data-mode SPA
  needed after the removal of `react-router-dom` — while every other import
  remains on `react-router`. The lockfile subgraph moves to
  `@remix-run/route-pattern` + `cookie-es`.

  Evidence against the official v8 major-change list:
  - The app is data mode only (`createBrowserRouter` + `RouterProvider`),
    already ESM/ES2022-compatible, and has no `react-router-dom`,
    `@react-router/*`, framework-mode plugin, typegen, loaders, actions,
    client loaders/actions, middleware, fetchers, `useSubmit`,
    `ScrollRestoration`, route patching, future flags, or meta APIs. The
    middleware/context, pass-through request, trailing-slash data-request,
    meta `data`, pre-rendering, Cloudflare/adapter, and typegen breaking
    changes therefore have no call sites here.
  - The route table uses only element/errorElement routes and the supported
    navigation primitives (`Link`, `NavLink`, `Navigate`, `Outlet`,
    `useNavigate`, `useLocation`, `useParams`, `useSearchParams`,
    `useRouteError`). No route paths, `NAV_ROUTE_REGISTRY` entries, nav
    mirrors, or UX/visual surfaces changed.
  - The removed internal `hasErrorBoundary` route field was never used;
    error boundaries remain declarative `errorElement` routes.

  Verification: `pnpm turbo build typecheck lint` 45/45; root `pnpm test`
  31/31 turbo tasks (web 46/46) under Node 24; the Vite dev-server
  navigation sweep under Node 24 deep-linked every NAV_ROUTE_REGISTRY entry
  plus an employee parameter route, drove the sidebar NavLinks with
  `aria-current="page"` assertions, exercised command-palette navigation,
  verified unauthenticated deep-link restore and the 403/404 routes, and
  found no unexpected console, page, or request errors. `pnpm format:check`
  PASS.

- **NestJS 12 framework line** (2026-12-06, on
  `feature/nestjs-12-upgrade` — uncommitted pending owner review): the pnpm
  catalog moves `@nestjs/common`/`core`/`platform-express` `^11.2.0` →
  `^12.0.0` (lockfile 11.2.11 → 12.6.3) and `@nestjs/config` `^4.0.2` →
  `^12.0.0` (lockfile 4.0.4 → 12.1.1). The platform adapter carries Express
  5.2.1 → 5.3.0; `rxjs`/`reflect-metadata` peers were already satisfied.
  The root Node floor tightens `>=22` → `>=22.12` because Nest 12's ESM-only
  packages require Node 20.19+ or 22.12+ (the canonical runtime pin is
  already Node 24).

  Evidence against the official v11→v12 migration guide plus v12.1–v12.6
  release notes:
  - ESM-only packages needed no module rewrite: the api was already
    `type: module`/NodeNext with `.js` specifiers, and tsx/vitest/tsc all
    load the packages cleanly.
  - Lifecycle ordering was reviewed as a high-risk surface because job,
    outbox, workflow, notification, and file-reference handlers register in
    `OnModuleInit` while the runner starts in `OnApplicationBootstrap`.
    Composition smoke under Nest 12 resolves the real graph with all 16 job
    handlers, 30 notification/workflow outbox types, and the studio file
    reference probe registered; boot smoke starts the scheduler cleanly.
  - The tsx/no-emitDecoratorMetadata posture remains explicit-DI safe. An
    AST scan found one latent omission — `PostureAuditService`'s
    `ConfigService` — now given explicit `@Inject`. Nest 12's new missing
    metadata warning had exposed it by breaking the operator scripts'
    documented parse-from-first-JSON stdout contract (the warning text
    itself contained `{}`). `@Optional()` inheritance changes do not apply:
    the sole optional injection is direct and no subclass constructor drops
    the marker.
  - `@nestjs/config` 12's Standard-Schema/Joi validation-schema migration
    does not apply because the app uses a custom Zod `validate` callback;
    the env-schema suite still passes, including empty-string deletion,
    coercion, and `process.env` normalization. No `validationSchema` or
    `validationOptions` exists.
  - Middleware exclusion changes were assessed against the exact
    `health`/`setup` exclusions (no global prefix/versioning); route
    binding and `/health` remain correct in runtime smoke. Global enhancer
    instantiation changes are satisfied by the singleton `APP_FILTER`,
    `APP_INTERCEPTOR`, and ordered `CsrfGuard`→`AuthGuard` registrations.
  - Canon body/error posture checked: the app does not customize body-parser
    or CORS. Multipart canon already sets stricter explicit limits
    (`fields:8`, `files:1`, `parts:12`, `fieldSize:8192`), so v12.2's new
    multipart field nesting/index/parts ceilings do not weaken it. Runtime
    smoke returns the canon envelope for `/health` (200), an unauthenticated
    domain route (401 `UNAUTHENTICATED`), and malformed JSON
    (400 `BAD_REQUEST`), with no CORS headers, no DI errors, and correct
    `15000ms` scheduler configuration.
  - Nest surfaces reviewed but absent/unused: GraphQL, NATS/microservices,
    WebSockets, Terminus, Nest CLI/webpack, class-validator/class-transformer
    `ValidationPipe`, custom pipes, keyed `@Body`, SSE, `FileTypeValidator`,
    serializer decorators, and overriding `@Res()` controllers.
    `StreamableFile` is used only for normal document serving, which the
    document integration surface covers.
  - Test hardening forced by runtime timing: `notifications.integration`
    manually drives `tickTenant` but had left the interval runner enabled;
    a background claim could race the due-marked document sweep. The spec
    now disables `JOBS_RUNNER_ENABLED` before boot, matching the sweeps
    spec's deterministic posture. This is test isolation only — no product
    behavior change.

  Verification: `pnpm turbo build typecheck lint` 45/45; root `pnpm test`
  31/31 (turbo does not forward the ad-hoc DB env, so DB-gated files skip
  there as designed); direct DB-backed api suite on a fresh isolated
  scratch database 803/803 (68/68 files), including the operator-script
  and notification arcs. Runtime boot smoke passes as above.
  `pnpm format:check` PASS.

- **TypeScript 6.0 compiler line** (2026-12-06, on
  `feature/ts-6-upgrade` — uncommitted pending owner review): the pnpm
  catalog moves `typescript` `^5.9.0` → `^6.0.3` (lockfile 5.9.3 →
  6.0.3), superseding dependabot PR #5. Evidence against the official
  TS 6.0 breaking-change list:
  - `types` now defaults to `[]` — the SDK's public provider interfaces
    import `node:stream` but the package neither declared nor explicitly
    loaded `@types/node`; both are now explicit through the catalog and
    `types: ["node"]`. `studio-schemas` (`node:fs`/`node:path` in tests)
    and `apps/web` (`process.env` in `vite.config.ts`) also declare the
    Node ambient types they rely on instead of depending on transitive
    Vitest/Vite references. Platform-neutral `packages/types` does the
    opposite: its Web Crypto use stays browser+Node portable through a
    module-local structural `randomUUID` declaration rather than Node
    ambient types.
  - TS 6's tightened nullishness analysis newly reports TS2871 on the
    import-failure summary chain (the same repro compiles under 5.9.3 and
    fails under 6.0.3); removing the redundant inner `?? null` and typing
    the jsonb read as `ImportSummary | null | undefined` preserves the
    exact fallback semantics without `@ts-ignore` or `any`.
  - Reviewed with no repo impact: `strict`, `target`, `module`, and
    `moduleResolution` were already explicit (`ESNext`/`Bundler` or
    `NodeNext`); emit `rootDir`s were already explicit except theme,
    whose package-root input set matches TS 6's new default and whose
    `dist/src/scheme-css.js` export shape was verified;
    `noUncheckedSideEffectImports` accepts the declared CSS/virtual
    modules; the DOM-iterable lib fold-in, decorator behavior, and ESM
    `.js` specifier posture are unchanged; `esModuleInterop` stays true
    with no `allowSyntheticDefaultImports: false`, `alwaysStrict: false`,
    or `libReplacement` reliance; no `baseUrl`, `node10`/`classic`
    resolution, ES5/downleveling, AMD/UMD/SystemJS/`none`, `outFile`,
    legacy namespace `module`, import `asserts`, or no-default-lib
    directive exists. CLI invocations all use `-p`, so the
    tsconfig/file-argument error does not apply, and no
    `ignoreDeprecations` escape is introduced.
  - TS-adjacent tooling needed no forced bump: `typescript-eslint`
    8.73.0's peer range already includes TS 6 (`>=4.8.4 <6.1.0`),
    Storybook 10.6.8 accepts TS 6, and Vite 8.3.8/Vitest 5.1.1/tsx
    4.23.15 have no TS-6 peer incompatibility; build/lint/test prove
    the installed line. No dependency lacked a TS-6-compatible release.

  Verification: `pnpm turbo build typecheck lint` 45/45, `pnpm test`
  31/31 root tasks (api 278 passed; 525 DB-gated specs compile and skip
  without DB env), `pnpm format:check` PASS.

- **Low-risk dependabot batch — actions + runtime images** (2026-12-06,
  on `feature/deps-minor-batch` — uncommitted pending owner review):
  `actions/setup-node` v4 → v7.1.0 (`949feb2`) and `pnpm/action-setup`
  v4 → v6.1.1 (`73e4699`) across the three workflows, plus
  `actions/dependency-review-action` v4.9.0 → v5.0.1 (`bbc44d1`) in
  `ci.yml`, keeping the reviewed-SHA pin convention. Release-note migration
  review found no workflow input/permission migration to apply: these
  workflows do not use removed `always-auth`, `registry-url`/`NODE_AUTH_TOKEN`,
  or any dependency-review config/license inputs; `cache: pnpm` was already
  explicit before setup-node's package-manager-cache behavior change;
  the node24 runtime runner floor (Actions Runner v2.327.1) is satisfied
  by the GitHub-hosted lanes. Upstream's refreshed checkout examples are
  documentation, not a hard setup-node/checkout coupling, so checkout
  stays outside this batch. `apps/web` keeps `nginx:alpine` digest-pinned,
  moving to dependabot's proposed manifest `7fc0fb4…`; root compose moves
  `clamav/clamav` 1.4 → 1.5 at digest `cc5dfc0…` (the 1.5 feature/config
  additions do not change the api's clamd INSTREAM use) and corrects the
  image comment's base distro to Alpine. Spike Postgres 19
  is deliberately NOT applied: both spike records identify PostgreSQL 18.6
  as the evidence environment (`migration-spike` recorded run; `adr/0003`
  measured benchmark), so the compose harnesses now document postgres:18
  as a reproducibility pin pending a fresh evidence run. Canonical root/CI
  postgres:18 is untouched — this card scoped pg19 only to the historical
  spikes, and a production datastore major is not a tooling-only bump. No
  npm/package catalog dependency changed; `pnpm-lock.yaml` is unchanged.

### Fixed

- **e2e leave spine de-flaked — synchronization barriers the green runs
  were accidentally winning** (2026-12-30, `bugfix/e2e-leave-spec-flakes`;
  e2e specs only, no product change). Two leave-spine legs flaked on a
  cold local lane (36/38 with both green on warm re-runs); both were
  test-harness races latent since P3-T9, not product defects, and CI's
  `retries: 1` had been absorbing their first-attempt failures — local
  runs use `retries: 0`, which is why they surfaced there. *(notification
  read leg)* the click-to-read "wait" was vacuous: playwright's string
  matching is case-insensitive substring, so `getByText("Read")` already
  matched the attached "Un**read**" badge before the click, letting
  `close()` race the in-flight `POST /{id}/read` and the server unread
  count measure mid-write. The feed is newest-first, so the row locator
  is now state-independent (the badge-filtered one died the instant the
  flip landed), the badge assertions use exact matching, and the leg
  synchronizes on the read POST's response — the mutation is committed
  once it answers, making the count measurement race-free. *(spine
  request id)* leg 1 scraped the id off the address bar while the
  post-submit navigation was still settling — a malformed capture
  (empty/suffixed segment) silently poisoned leg 4's deep link onto the
  route catch-all, the 404 flake. The id now comes from the server's own
  create response body (the listener registered before the submit click,
  as the sibling legs already do), the URL wait pins that exact id, and
  leg 4 asserts the deep-link URL itself so any recurrence distinguishes
  capture corruption from a genuine routing defect instead of rendering
  an ambiguous catch-all. Verification: `leave.spec.ts` repeated
  consecutive runs against the live compose lane all green (incl. the
  two previously flaking legs), typecheck + lint PASS.

- **e2e lane catches up with the leave UI refactor — three stale
  expectations** (2026-12-30, `feature/leave-ui-refactor`; e2e specs only,
  no product change). Three CI failures on the branch, each a test
  expectation left behind by a deliberate product behavior, no product
  defect found: *(year filter)* the `/leave` list default-filters to the
  current calendar year, and the spec seeds its requests ten weekdays
  ahead — a run in the last days of December lands most fixtures in
  January of the next year, where the default filter can never show them
  (the period dropdown carries only the current and two past years), so
  the manager-reject leg's requester-side row lookup starved; the shared
  `rowVisible` helper now widens the period filter to "All periods"
  before paging, correct for every lookup in the spec since each targets
  a just-created request. *(draft amount copy)* the detail surfaces render
  a draft's amount as "Computed on submit" — the truthful state, since
  the server freezes the figure at the submit transition — where the spec
  still asserted the previous "—". *(picker locale)* the shared
  `DatePicker` now renders in the platform locale `en` ("Jan 15, 2026")
  consistently with every other date in the app, aligned from the stray
  `en-AU` ("15 Jan 2026") in the in-place-details commit; the screen-
  patterns spec's trigger-name regex still expected the day-first shape.
  Verification: full `leave.spec.ts` + `screen-patterns.spec.ts` run
  against the locally brought-up compose lane under the exact year-
  boundary conditions (run date 2026-12-30, seeds in 2027-01) — 14/14
  PASS, including all three previously failing tests.

- **Closed sheets no longer keep blocking navigation + same-name/same-size
  attachment replacement uploads the new file** (2026-12-30,
  `feature/leave-ui-refactor`, uncommitted pending owner review; web +
  docs only, no spec/API change). Two review findings on the surfaces
  touched by the guard migration and the leave replace-mode round:
  *(closed sheets)* the account-security shells and the studio menu-item
  sheet stay mounted after closing — the parent flips only `open` — and
  their field state resets on the next OPEN, so the dirty flag that fed
  `useUnsavedChangesGuard` survived a confirmed discard close; the very
  next sidebar or browser navigation then re-prompted for an editor
  nobody could see. Both shells now register `open && dirty` — a closed
  instance counts as clean — while rendering the shared guard
  unconditionally as before, so a closed instance can still own the
  single router blocker on behalf of other editors. *(attachment
  replacement)* a successful upload in either leave editor left the
  previous `File` object in the controlled picker list, and
  `FileUpload`'s name+size dedup skips an incoming selection that
  matches a listed file — re-picking a corrected file with the same
  name and byte length therefore re-uploaded the PREVIOUS object's
  bytes and the draft saved the stale version. Both editors now clear
  the controlled selection when the upload succeeds (the staged
  attachment descriptor is untouched — it is still replaced only by a
  successful replacement or the explicit Remove). Verification: focused
  regression tests — navigate-after-discard passes clean in both the
  security-shell harness and the menu-builder composition, and both
  leave editors receive a distinct same-name/same-size second `File`
  object at the upload service, each proven failing against the
  pre-fix code by mutation toggle.

- **Platform navigation guard extended to studio menu items and account
  security sheets** (2026-12-30, `feature/leave-ui-refactor`, uncommitted
  pending owner review; web + docs only, no spec/API change). The studio
  menu-builder item sheet and the four account-security attribute sheets
  each ran a private copy of the `pendingLeave` close-confirmation pattern
  that only wrapped the sheet's own close button — sidebar links, the
  command palette, the module rail, and browser Back/Forward all bypassed
  them, silently discarding in-sheet edits against spec `18` §5. Both
  surfaces now consume the shared `useUnsavedChangesGuard` while keeping
  their existing close interception byte-for-byte local: close ≠ leave —
  a clean sheet must close freely even while another editor underneath
  holds unsaved changes. The migration required two correctness enablers
  inside the guard infrastructure itself, because these are the first
  compositions with several simultaneously-mounted guard consumers (the
  item sheet is always mounted inside the hierarchy panel; the
  account-security page mounts all four attribute sheets at once):
  *(registry)* the consultative `navigationGuard` registry is now a
  dirty-aware stack instead of a single slot — `guardedLeave` consults
  the topmost DIRTY entry, so a clean nested editor never shadows the
  dirty surface beneath it, and unregistration splices only the closing
  entry instead of blanket-clearing the coverage of surfaces underneath;
  *(blocker ownership)* the data router supports exactly one `useBlocker`
  at a time (further registrations warn and are ignored), so the single
  POP blocker is now owned by the bottom-most live registration through a
  `useSyncExternalStore` subscription — ownership transfers automatically
  when the owner unmounts — and its dirty consult reads the global
  registry union rather than the owning instance's own flag, making
  coverage independent of which mounted instance happens to hold the
  blocker. Verification: 18 new regression tests — registry stack
  semantics (dirty-aware walk, splice-out restoration, ownership order),
  hook-level nested-editor compositions in a real data router (exactly
  one dialog when both editors are dirty, no shadowing in either
  direction, blocker-ownership transfer on unmount), menu-builder
  composition tests (sheet-dirty navigation deferral, tree-dirty
  anti-shadowing, close-interception preservation, the clean-sheet-over-
  dirty-tree close, browser-Back interception on `/studio/menus`), and
  the security-shell matrix (close interception, consultative deferral,
  POP interception, clean pass-through). Behavior change is deliberate
  per spec `18` §5: app navigation on these surfaces now interrupts with
  the canonical dialog where it previously discarded silently.

- **Leave editor defect round — attachment replace, browser-Back guard,
  type round trip, picker accessibility** (2026-12-30,
  `feature/leave-ui-refactor`, uncommitted pending owner review; web +
  shared UI + docs only, no spec/API change). Four review findings on the
  ESS leave editors, each fixed in both the `/leave` sheet and the
  full-page form: *(attachments)* clicking "Replace file" nulled the
  draft's attachment before a replacement existed, so abandoning the
  picker and saving detached the stored file — replace is now a mode that
  keeps the saved file in form state until an upload succeeds, with a
  "Keep current file" escape and a separate explicit "Remove" action as
  the only way to detach; an empty picker selection never clears the
  value. *(navigation)* browser Back/Forward performed same-document POP
  transitions no consultative `guardedLeave` click-path could see,
  silently unmounting dirty editors against spec `18` §5 — the shared
  `useUnsavedChangesGuard` now also mounts a data-router `useBlocker`
  scoped to `historyAction === "POP"` (so the `RequireAuth` redirect, the
  sheet→page edit handoff, and post-save redirects — all PUSH/REPLACE —
  stay free, and non-data-router test trees degrade to the previous
  behavior); the dialog's confirm-closes-then-cancels double fire is
  absorbed by single-shot exit semantics so a blocked POP is never both
  proceeded and reset. *(type switch)* switching a multi-day draft to an
  hourly type and back collapsed the range to the seeded single date —
  both editors now park the day range and half-day selections while the
  hourly fields are active and restore them when the hourly date was
  never edited, collapsing only when it was, and the parked range travels
  inside the sheet→page expansion handoff so a round trip spanning the
  expansion restores exactly as well. *(accessibility)* a labelled
  `DatePicker` trigger exposed the field label as its accessible name but
  the selected date nowhere — the trigger now references its rendered
  value text in `aria-describedby` alongside any consumer error
  description, so screen readers announce the date after the label.
  Verification: 19 new regression tests (pure round-trip helper, both
  editors' round trips, the cross-expansion round trip, attach/replace/
  remove flows, hook-level memory router POP/PUSH matrix, real-router
  sheet Back integration); turbo build/typecheck/lint 45/45, root test
  31/31 (web 330/330), format PASS; Chromium run against the live vite
  server: dirty-sheet Back intercepted with keep-editing/discard both
  correct, replace/keep/remove anatomy — 6/6 checks pass.

- **Menu Builder key collisions + reorder persistence** (2026-12-27,
  `bugfix/studio-menu-keys-and-reorder`, uncommitted pending owner review;
  web + docs only — no api, schema, or stored-data change). *Keys:* a new
  item labelled "HR" generated the key `hr`, a code-owned nav group key the
  api rejects. Generated keys now carry the reserved prefix `custom-menu-`
  (`custom-menu-hr`, then `-1`, `-2`, …; `custom-menu-item` when the label
  has no ASCII slug), and a hand-typed key for a new item must use it too.
  Existing tenant keys and builtin override rows keep their keys verbatim.
  *Reorder:* moving a tenant item past a builtin override row saved the
  same positions that were already stored, so the move reverted on reload.
  Override rows keep their own in-group position and render in their code
  group, so an order between the two kinds cannot be stored. The tree now
  lists tenant items first and builtin overrides after them, numbers tenant
  items among tenant siblings only, places new items accordingly, and
  disables a move that would cross the boundary. Siblings stored with the
  same position keep the server's order, so an unrelated save cannot swap
  them. Verification: `pnpm turbo build typecheck lint` PASS (45/45 tasks),
  root `pnpm test` PASS (31/31 tasks; web 221/221; DB-gated lanes skip
  without env), `pnpm format:check` PASS, and a Chromium run of the reported
  scenarios against the api on a scratch copy of the demo database PASS.
- **MFA enrollment gate no longer traps sign-in** (2026-12-26,
  `feature/default-tenant-persistence`; web only): when the auto-selected
  default organization answered `MFA_ENROLLMENT_REQUIRED`, `/mfa-enroll`
  offered only completing enrollment, and signing in again selected the
  same default — a user without an authenticator to hand could not reach
  any other organization. The gate now offers **Back to organizations**,
  which clears that organization's gate and returns to the picker with the
  original destination kept. It works even when enrollment cannot start and
  is disabled while a code is being confirmed. Entering the gated
  organization still requires enrollment; voluntary enrollment from Account
  security is unchanged. The new route-flow tests drive the real login,
  guard, gate, and picker.
- **Forced-colors keyboard focus visibility — `packages/ui` focus
  treatments** (2026-12-22, `feature/design-audit-remediation`,
  uncommitted pending owner review): forced-colors mode (Windows
  contrast themes) suppresses box shadows, so the accent focus ring is
  invisible there — and every control that also removed the browser
  outline fallback with `focus-visible:outline-none` left keyboard
  focus with no visible indicator at all. All ring-based focus
  treatments across the fourteen affected components now use
  `focus-visible:outline-hidden` — visually identical in standard mode
  (the transparent outline never renders) while forced-colors mode
  forces the fallback outline to a visible system color. The same
  fallback lands on the ListSurface search field's `focus-within` ring
  wrapper. Coverage spans Button, Checkbox, RadioGroup, Switch, Input,
  Textarea, Select trigger, Tabs, Dialog/Sheet close buttons, calendar
  month navigation + day cells + trigger, file-upload dropzone + row
  removal, pagination arrows + numbered buttons, and ListSurface rows,
  row actions, and filter chips. A source-scan regression guard bans
  `focus-visible:outline-none` in component sources and requires the
  `outline-hidden` fallback wherever the ring treatment appears — proven
  red against an offender fixture before passing. Verification:
  `packages/ui` typecheck/lint PASS, 111/111 tests PASS, package build
  PASS; `@myofficehrm/storybook` production build PASS with the
  generated `outline-hidden` utility confirmed present in the compiled
  CSS. No visual change in standard rendering; no props/API changes.
- **Design-system contract remediation — `DESIGN.md` audit findings in
  `packages/ui`** (2026-12-22, `feature/design-audit-remediation`,
  uncommitted pending owner review):
  a read-only compliance audit of `packages/ui/src` against root
  `DESIGN.md` (token/step-state, radius/elevation, anatomy/interactive-state,
  and Storybook coverage rules) found zero token violations and two P2
  contract breaks, all remediated here with public props/APIs unchanged.
  `SettingsCard` select rows no longer bypass the shared form anatomy with
  a hand-classed native `<select>` — they compose the canonical
  `Select`/`SelectTrigger`/`SelectContent`/`SelectItem` primitive, gaining
  the correct 12px padding, disabled treatment, `aria-invalid` lane, and
  the popover content anatomy. Component polish per the audit: switch thumb
  shadow enters the `shadow-sm` vocabulary (bare `shadow` resolved outside
  the token system and never rethemed); eyebrow uppercase is enforced in
  CSS on `PageIntro` and `SheetTitle` rather than by consumer convention;
  `tabular-nums` lands on the numeric lanes the typography rule names
  (calendar day grid + date trigger, pagination summary and page buttons,
  `ListSurface` count pill + filter-count badge, reason character count,
  stepper numerals); `ConfirmDialog`/`ReasonDialog` footers reuse the shared
  `DialogFooter` responsive stacking anatomy; ad-hoc icon buttons in
  pagination, the calendar, and file rows carry the canonical 2px accent
  focus ring. `Pagination` gains clean ellipsis windowing — first/last and
  current±1 always visible, single-page gaps filled rather than ellipsed,
  at most two ellipses so the lane stays one compact row at any page count
  — plus numbered buttons disabled while `loading`, and a `ManyPages` story
  rendering first/middle/last positions. Storybook coverage: pinned
  dark-mode story variants (`globals: { mode: "dark" }`) for every anatomy
  carrier — Button, Input, Textarea, Select, Card, Table, StatusPill,
  Alert, Dialog, Sheet, ListSurface — so light/dark parity stops being
  manual-toolbar-only and dark regressions become reviewable artifacts.
  Verification: `packages/ui` typecheck/lint PASS, 109/109 tests PASS,
  package build PASS; `@myofficehrm/storybook` typecheck/lint/build PASS;
  `@myofficehrm/web` consumer typecheck PASS; rendered-browser verification
  of the dark-mode pinned stories (button variants, full status-pill map,
  loaded ListSurface), the pagination window positions, and the reworked
  SettingsCard select rows PASS at desktop and mobile viewports.
- **Row-action focus return — mouse-open capture completion** (2026-12-22,
  `feature/spec-18-ux-scaffolds`, uncommitted pending owner review):
  completes the keyboard-lane focus restoration below. Radix opens the row
  menu on the primary `pointerdown` and suppresses trigger focus, then the
  modal menu blocks the release/click outside it — so a mouse-opened menu
  produced neither a focus nor a click signal on the trigger, the capture
  stayed stale, and cancel returned focus to a previously focused row (or
  the page body) instead of the initiating row. The trigger is now captured
  in `onPointerDown` under the exact condition Radix uses to open the menu
  (primary button, no ctrl). Regression coverage primes a stale first-row
  capture, opens the second row's menu through `pointerdown` alone (no
  click), and verifies cancel restores the second row's button — it fails
  without the capture. Real-browser mouse-driven verification covers both
  the confirm and reason dialog lanes. Verification: `packages/ui` tests
  109/109; package build/typecheck/lint PASS.

- **Spec 18 review UX fixes — tab-sensitive edit + row-action focus return**
  (2026-12-22, `feature/spec-18-ux-scaffolds`, uncommitted pending owner
  review): tabbed `RecordSheet` now renders Edit only while the selected tab
  exposes editable detail rows, so read-only tabs no longer open empty edit
  sessions; regression coverage moves from a read-only tab to an editable tab
  and verifies the affordance appears only where editors exist. `ListSurface`
  captures the initiating row overflow trigger for keyboard and pointer
  activation and threads optional close-autofocus handlers through
  `ConfirmDialog`/`ReasonDialog`; cancel and Escape restore focus to the
  correct row's button even though the originating menu item has unmounted.
  The third review finding — the save-error banner reserving space outside
  the scrollable editor so short viewports can collapse the editor and push
  the edit footer out of reach — is explicitly deferred as structural
  follow-up and recorded as a known limitation in `packages/ui/README.md`
  (banner moves inside the editor scroll region; identity block scrolls on
  constrained heights; footer stays reachable). Verification: `packages/ui`
  tests 108/108; package build/typecheck/lint PASS;
  web typecheck and Storybook typecheck/lint PASS; `pnpm format:check` PASS;
  real-browser keyboard smoke for cancel and Escape PASS.

- **Compose pass-through for additional cluster URLs** (2026-12-20,
  `feature/tenant-placement-routing` — uncommitted pending owner review):
  the canonical api service now list-passes `BUSINESS_DATABASE_URLS`.
  Previously an operator could set the optional map in the copied env file
  without it reaching the container at all, so the api skipped boot
  validation and treated every additional cluster key as unconfigured.
  The migration service intentionally remains without the runtime-only map.
  Bare list pass-through preserves unset semantics — Compose renders the
  canonical unset state as `null` in `docker compose config`, rather
  than materializing an empty string — while a set malformed or valid value
  reaches the api unchanged. The runtime refusal of all non-default
  placements is unchanged. Verification: `docker compose config --quiet`
  PASS; shell/env-file valid-map exact pass-through PASS; malformed-JSON
  exact pass-through PASS; absent canonical-unset rendering PASS;
  migration service absence PASS; focused env/routing/composition specs
  38/38 PASS.

- **Audit verification after tenant erasure** (2026-12-20,
  `feature/tenant-placement-routing`): `audit verify` no longer aborts
  when `catalog.tenants` contains an erasure tombstone. Whole-deployment
  verification and the explicit `--tenant` form resolve placement through
  audit-only catalog reads that intentionally include tombstoned rows, then
  pass that catalog-originated placement into the tenant-scoped audit read.
  The unchanged routing executor still validates readability, cluster
  configuration, and the current non-`default` refusal before opening the
  RLS-scoped transaction; unknown tenant ids continue to fail closed, and
  the normal `TENANT_DIRECTORY` remains live-only (by id as well as slug).
  Under the current erasure manifest a fully erased tenant reports an empty
  valid business chain instead of suppressing the platform and live-tenant
  results. Regression coverage drives the production tombstone+erase
  sequence and proves single-tenant verification, whole-deployment
  verification with a live tenant still reported, fail-closed unknown ids,
  and live-only directory behavior. `docs/architecture/audit.md` and
  `multi-tenancy.md` v0.6 document the operator-only seam. Verification:
  focused erasure regression PASS; tenant-directory DB spec 7/7; manual CLI
  whole-deployment and `--tenant` verification both exit 0 on a tombstoned
  fixture (the pre-fix reproduction exited 1 with placement-missing before
  printing results); full DB-backed api suite 75/75 files and 946/946 tests;
  `pnpm turbo build typecheck lint` 45/45; root `pnpm test` 31/31 turbo
  tasks (api 360 passed, 586 DB-gated skipped without env as designed);
  boundary-lint self-test 47/47; `pnpm format:check` PASS.

- **Menu leaf validation** (2026-12-07, on
  `bugfix/menu-leaf-validation` — uncommitted pending owner review): menu
  writes, imports, and publish-time revalidation now evaluate parentage
  against the merged builtin navigation tree rather than only the stored
  tenant tree. A tenant row placed below a key-matched depth-2
  page/destination (for example Employees) or below another tenant child is
  rejected as `menu-depth` with the row key/label and the leaf rule; children
  of depth-1 items remain valid. Menu Builder's structure helper disables
  child creation on depth-2 rows with the same explanation and blocks saving
  when hand-edited JSON violates the rule. Regression coverage includes the
  merge unit matrix and DB-gated save/publish/resolved-menu cases in
  `studio-builders.integration.spec.ts`.

- **P5-T10 PR review round (five confirmed findings)** (2026-12-06, same
  branch):
  - W2 pin resolution no longer treats lifecycle timestamps as
    unresolvability: an archived-but-pinned definition/version still
    resolves exactly as the pinned runtime's loader resolves it, so
    archiving a used workflow leaves the scan clean while a genuinely
    dangling node/version/definition pin still journals error-grade
    (regression-proven end-to-end through the real unpublish/archive
    lifecycle).
  - `docker-compose.yml` now passes `WORKFLOW_LEGACY_CONTRACT_CUTOFF_AT`
    through to the api service beside the other workflow tuning vars —
    previously the canonical Compose install silently dropped the
    operator's cutoff and W4 never escalated warning→error.
  - `workflow.instance.started` audit + outbox attribution now credits
    the initiating actor (`createdBy`, falling back to `requestedBy`
    for actor-equivalent legacy callers) instead of the beneficiary's
    linked login — an on-behalf filing by a scoped leave administrator
    no longer misattributes the durable audit chain; `requestedBy`
    remains in the payload as subject metadata.
  - `workflow.task.decided` outbox payloads now carry the resolved
    node's id when `decide` backfills a legacy task's pin — the event
    previously snapshotted the pre-backfill NULL.
  - `workflow.instance.cancelled` outbox payloads now resolve the
    subject employee through the registered subject binding when the
    instance context lacks `subjectEmployeeId` (legacy/empty-context
    rows) — closing the erasure-coverage gap (CWE-459) where those
    cancellation events survived subject erasure because the rule keys
    on `payload->>'employeeId'`.
  Regression proofs live in `workflow-sla.integration.spec.ts`'s new
  review-round describe (3 tests): archive-stays-clean +
  dangling-pin-still-fails, on-behalf audit/outbox attribution, and
  legacy decide/cancel payload completeness. Verified:
  `workflow-sla.integration.spec.ts` 15/15,
  `notifications.integration.spec.ts` + `erase.integration.spec.ts`
  13/13.

- **P5-T10 review round (owner review — approve + three nits)**
  (2026-12-06, same branch): the legacy NULL-pin scans keyset-page to
  completion instead of silently truncating at 1000 stragglers, and the
  registry-shrink scan is SQL-filtered (pending + pinned version) +
  keyset-paged — the unfiltered oldest-first 1000-row slice was the
  documented P5-T4 defect class one level worse (dead terminal rows
  crowd pending instances out permanently; open findings would falsely
  resolve-by-absence). The review's pre-lock-read nit is rejected as
  load-bearing: race-loss and never-had-draft are indistinguishable
  post-lock, so the pre-lock snapshot is what keeps draftless-family
  `state-invalid` honest while true race losses surface
  `*_PUBLISH_CONFLICT`. `workflow-sla.integration.spec.ts` 12/12
  re-run green.

- **P5-T3 review round-3 (PR #93)** (2026-12-03, same branch) — Devin
  Review's third-round finding addressed: the round-2 pairing keyed rows
  correctly but left the CONCURRENT-drain race open — a request-time
  drain (post-commit in `decideApproval`) and the periodic
  crash-recovery drain overlap even in one process, each claiming one
  of the decision's two events, both passing dedupe before either
  inserts. `findDecisionDomainEventId` now takes the paired domain
  event's row `FOR UPDATE`: the domain dispatcher already holds that
  lock for its whole handler tx in EVERY runtime version (the outbox's
  re-check-under-lock predates the conversion), so the echo derivation
  serializes with the domain handler on the one row both must pass
  through — whoever commits first is visible to the other's dedupe
  read. Deadlock-free by asymmetry (only the echo side ever takes a
  second lock, always echo-then-domain). This is the exact-strength
  substitute for the deferred unique index DURING the window: not a
  schema constraint the frozen binary could violate, just a lock it
  already takes. Regression proof: a deterministic two-transaction
  overlap test — the echo derivation blocks on the held domain row
  lock, the lock-holder's committed rows then hit its dedupe — plus an
  unchoreographed raced-drains leg, both committing exactly one
  notification. `notifications.integration.spec.ts` 6/6.

- **P5-T3 review round-2 (PR #93)** (2026-12-03, same branch) — Devin
  Review's second-round finding addressed: the round-1 partial unique
  `(tenant_id, user_id, type, payload->>'taskId')` on `notifications`
  was itself a breaking schema change — a frozen N−1 binary draining
  the decision's domain event after the workflow echo delivered would
  violate it with its plain insert and wedge-loop the event forever
  (no poison-pill cap; the oldest-first claim batch reclaims zombies
  every cycle), violating the expand-contract migration contract
  (`14` §3/`08` §3). The index is REMOVED and deferred to the
  post-window retirement wave (named P5-T10 exit-gate item) — where it
  becomes the permanent race backstop once every binary is
  conflict-tolerant. Exactly-once across the rolling window now rides
  **domain-event-keyed pairing**: rows derived from the graph's
  workflow echo are keyed with the PAIRED domain event's id (both
  events commit in the same transaction, so the pair is always
  visible), making the prior runtime's UNMODIFIED per-event dedupe hit
  in every mixed-version drain ordering — no schema constraint
  involved. `insertNotifications` keeps `ON CONFLICT DO NOTHING` as
  the forward-staged tolerance the deferred index requires.
  DB-gated proof reworked per the reviewer's critique — the ordering
  legs now exercise the prior runtime's ACTUAL dedupe+insert path
  (per-event-only lookup, plain keyed insert) rather than two calls to
  the new handler: workflow-first→prior-drain mints nothing and never
  wedges; prior-first→workflow-echo mints nothing; real decide
  end-to-end exactly-once keyed under the real domain event.
  `notifications.integration.spec.ts` 5/5.

- **P5-T3 review round (PR #93)** (2026-12-03, same branch) — Devin
  Review's 3 findings addressed: **exactly-once across the rolling window** —
  leave decision notifications now dedupe per DECISION, not per event: the
  converted workflow emits two events per decision (canonical
  `leave.approved`/`leave.rejected` domain event + the graph's
  `workflow.notification.requested`), and a mixed-version overlap could
  double-notify while a pre-cutover queued event could strand un-derived.
  The legacy handlers stay registered, `payload.taskId` is the shared
  delivery identity on both derivation paths, migration `0101` adds the
  partial unique `(tenant_id, user_id, type, payload->>'taskId')` scoped
  to the two decision types, and `insertNotifications` rides
  `ON CONFLICT DO NOTHING` so the race loser no-ops inside the statement
  instead of aborting the dispatch tx. **Erasure visibility** — the
  workflow notification event now carries the subject employee id at the
  payload's top level where the erasure lane's `payload->>'employeeId'`
  rule matches. **Tombstoned tenants** — migration `0100`'s tenant loop
  excludes `status='deleting'` rows so conversion never recreates
  business rows the erasure walk deleted. DB-gated proof:
  `notifications.integration.spec.ts` 5/5 incl. the rolling-window legs
  (stranded legacy event derives; both drain orderings mint exactly one
  row; real decide end-to-end exactly-once + erasure key present).

- **P5-T3 review disposition — carried proofs + W4 retirement named in P5-T10**
  (2026-12-03, on `feature/p5-workflow-runtime`): owner review approved the
  workflow-runtime conversion; the two caveat proofs (pinned-v1 completion
  after a v2 publish; planted registry-shrink → trigger rejection +
  in-flight consistency finding) and the W4-clean deletion of the
  `decide-legacy-reader` + `workflow.legacy-backfill` job are now named
  P5-T10 acceptance items instead of review memory. Backlog docs-only —
  `phase-5-backlog` → v0.2.

- **Notifications integration fixture — business-timezone-safe cancel date**
  (2026-12-03, on `feature/p5-workflow-schema`): the approved self-cancel
  fixture now prefers a weekday two days in the future inside the seeded
  leave year instead of UTC today. `cancelRequestLeg` evaluates `endDate`
  in the employee's business zone, so evening-UTC CI runs under
  `Asia/Colombo` had already crossed into the next business day and
  rejected the cancel as `approved past endDate`. Test-only; no production
  behavior changes.

### Added

- **P5-T11 — attendance module spec authored; Phase-6 backlog seeded**
  (2026-12-06, on `feature/p5-attendance-spec` — uncommitted pending owner
  review): `docs/spec/modules/attendance.md` lands as the normative
  Phase-6 contract — canonical clock-event/timesheet layering, roster
  tri-source day-status resolution, generalized workflow bindings for
  timesheet approval and corrections, overtime classification, 1:1 TOIL
  accrual/reversal posture, ESS/admin boundaries, audit/event vocabulary,
  consistency assertions, migration/erasure seeds, and the frozen segment
  rulings verbatim. The payroll contract is the signed immutable segment
  ledger exposed only through
  `apps/api/src/shared/attendance/segment-contract.ts`; unapproved periods
  expose nothing and corrections produce reversal/replacement amendments.
  `docs/roadmap/phase-6-backlog.md` seeds the implementation card set,
  payroll/statutory spec-authoring gates, and D-P6 deferrals. Docs-only —
  no implementation diff or canon edits.

- **P5-T10 — workflow/reporting hardening + Phase-5 closeout**
  (2026-12-06, on `feature/p5-closeout` — uncommitted pending owner
  review): the §18 consistency lane gains W1–W4/R1–R2 planted-drift
  assertions with correct split severities, fingerprint identity, and
  resolve-by-absence; §17.2 lifecycle/task events now emit in the same
  transaction as their state changes, including atomic rollback proof and
  real `workflow.task.decided` webhook fan-out. Pinned-v1 completion,
  registry-shrink fail-closed behavior, legacy-backfill exactly-once, and
  concurrent workflow/report publish conflict classification are now
  repeatable DB-gated proofs. The W4 shim is retained under a dated
  re-check because no real conversion-window evidence exists locally; the
  coupled notification dedupe index remains deferred to that retirement
  wave. N−1 compat replay (including workflow runtime shapes), coverage,
  and drift are green; env-posture specs now control/restore ambient
  `TENANT_FIXED_ID` explicitly. Full evidence and the exit-gate
  evaluation are recorded in `docs/roadmap/phase-5-backlog.md` v0.5.

- **P5-T9 — webhook subscriptions + delivery worker**
  (2026-12-09, on `feature/p5-webhooks` — uncommitted pending owner
  review): migrations `0106`/`0107` land tenant-scoped webhook
  subscriptions and deliveries with RLS+FORCE, standard DML grants,
  erasure ordering, `webhook:*` seeds, and the hard fan-out idempotency
  unique `(tenant_id, webhook_subscription_id, outbox_event_id)`.
  Exact code-owned event subscriptions fan out inside the outbox dispatch
  transaction with `ON CONFLICT DO NOTHING`; the one-minute
  `webhook.deliver` sweep claims due rows under a lease, transmits only
  after the database transaction commits, serializes the canonical envelope
  once, and signs those exact bytes as `sha256=<HMAC(timestamp.raw-body)>`.
  Delivery follows §16.2 verbatim: never-followed redirects, a hard 10s
  total timeout, 2xx-only success, honest response/error state, 30s
  doubling backoff capped at 30 minutes, and terminal exhaustion after 10
  attempts. §16.3 is enforced at both layers: public `https:` only,
  validation-time resolution refuses private/loopback/link-local/multicast/
  reserved/mixed answers, and the transport re-resolves inside connect with
  every candidate validated again (the DNS-rebind TOCTOU guard). Secrets are
  tenant-DEK ciphertext at rest, plaintext exists only in create/rotate
  responses, rotation is immediate for pending retries, and audit never
  carries plaintext or ciphertext. The exact §16.4 subscription/delivery
  REST lifecycle lands with zero-reference hard-delete and WH1 warning-only
  consistency assertions. Proof: webhook unit/controller suites 40/40 with
  SSRF/rebind/signature/tamper/backoff/rotation fixtures; on a fresh
  bootstrapped+migrated Postgres fixture the DB-gated schema spec is 1/1,
  the Nest/RLS/outbox/DEK composition spec is 5/5, and migration
  coverage/isolation/compat/drift all pass.

- **P5-T8 — report administration + table/CSV surface**
  (2026-12-07, on `feature/p5-report-surface` — uncommitted pending owner
  review): the platform REST consumer layer over T7's engine lands the
  §15.1 route list verbatim — definition CRUD/lifecycle/validate/
  import/export, published table execution, async CSV request (202 +
  the execution row, never bytes), execution status/cancel, and signed
  download issuance — under the §13.1 key map (`report:read/write/
  publish/execute/export`, lifecycle verbs their own keys,
  `report:hard-delete` under the zero-reference gate). Migration `0105`
  adds row-minting idempotency columns to `report_definitions` (the
  0101 workflow-version precedent) because the parentless model makes
  every create/revise a version-row mint. `ReportAdminService` owns the
  lifecycle: drafts mutable, published immutable, publish revalidates
  the complete payload and supersedes the incumbent atomically with
  status-guarded writes, revise copies forward, unpublish demotes,
  hard-delete counts execution references across the whole key family
  before physically removing it. Portable envelopes assemble
  `{dataSource, definition}` from the row's indexed column + JSONB
  payload with name/description riding as entry-level metadata —
  published-only export, draft-only ingress (a published report is
  never overwritten), zero tenant identity, dry-run through rollback,
  apply receipts in `studio_import_operations`. `outputFormats` is now
  enforced at execution: a definition that never declared `table`/`csv`
  refuses that surface with `REPORT_OUTPUT_FORMAT_DISABLED`. Download
  issuance mints the short-TTL file token after the requester-or-
  `report:export` object-level check (never a guessable path), and the
  public `/files/:id/content` back-resolution gained its third legal
  holder: a completed, unexpired report execution still linked to the
  artifact, with expiry re-evaluated at serve time. The `report` kind
  joins `STUDIO_DEFINITION_KINDS` — explicit-selection only like
  workflow, since report authority is disjoint from `studio:read` —
  with the shared studio bundle delegating export/import to the report
  admin service under `report:read`/`report:write`. Nav registration
  lands in all four mirrors in the same change (`NAV_ROUTE_REGISTRY`,
  the api `BUILTIN_NAV` mirror, web nav config, and the router behind
  `RequireGate permission="report:read"`) plus `FileSpreadsheet` in the
  bounded icon vocabulary. The admin UI renders the returned effective
  columns verbatim — never re-derives permissions client-side — with
  draft JSON editing, path-mapped inline validation, lifecycle verbs,
  cursor-paginated table viewing, the request → status → download
  export flow, and actionable governor-error messaging; controls are
  labelled, the data table is keyboard-operable with `scope="col"`
  headers and an `sr-only` caption, and state never rides color alone.
  A reflection-based contract spec pins `13` §7's exclusion — no BFF
  controller mounts a reporting route or report-named handler. The
  query body is a strict pagination-only object — filter/value
  overrides are canon `VALIDATION_FAILED`, never the deferred
  runtime-parameter feature. DB-gated integration proof 20/20:
  end-to-end create → validate → publish → query → export(202) →
  status → download with artifact bytes read through the signed file
  leg; redaction parity proven byte-identical (a caller missing
  `identity:read` — a DB-seeded limited user, because export
  re-authorizes against live grants — sees `personalEmail` omitted in
  BOTH the table response's effective list AND the CSV header);
  unpublished-execution 404, output-format refusal, field-group/zero-
  column codes verbatim, stranger download 403 with auditor pass,
  publish/revise/unpublish/supersede arcs, zero-reference hard-delete
  gate, create idempotency replay + foreign-payload 409, key collision,
  import round-trip as draft with replace-draft idempotence, dry-run
  rollback, malformed-bundle 422, and the studio widening under report
  keys. No regressions: T7 engine suite 41/41, studio 35/35, workflows
  13/13.

- **P5-T6 — report definition schema + grammar machinery**
  (2026-12-04, on `feature/p5-report-schema` — uncommitted pending owner
  review): migration `0103` lands the parentless versioned
  `business.report_definitions` row with indexed `data_source`, generated
  key normalization, one-draft/one-published partial uniques, RLS+FORCE,
  standard DML grants, and erasure coverage. `studio-schemas` registers
  `report` at grammar v1 in the shared decoder/migration/envelope machinery
  (outside default studio exports), adds the three code-owned data-source
  registry entries, and implements path-mapped publish/import plus runtime
  registry-shrink validation: bounded shared predicate algebra, typed
  lossless money literals, mixed-currency aggregate rejection, narrowing-only
  permission-key existence checks, V1 output formats, custom-field/column
  limits, omittable unresolved-column markers, and non-executable unknown
  sources. `report:*` permission seeds cover both administrator roles and
  exclude manager. No executor, SQL compiler, CSV artifact, report UI, or
  report admin REST lands.

- **P5-T7 — report execution engine + query governor + permission
  enforcement** (2026-12-06, on `feature/p5-report-engine` — uncommitted
  pending owner review): migration `0104` lands `report_executions` with
  first-mint idempotency and one-running partial uniques, composite FKs,
  RLS+FORCE, and DELETE-less runtime grants (execution metadata is
  retained). `report-queries.ts` is the only report SQL compile seam —
  code-owned identifiers, bound values, closed joins, scope filters in
  WHERE before projection/aggregation, keyset pagination with root-id
  tiebreaker, transaction-local statement timeouts, typed bound
  `customFields.<key>` extraction, and compile-time re-assertion of the
  §14.2 structural ceilings (24 columns / 8 custom / depth-3 12-leaf /
  3 sorts / 2 groups / 5 aggregates) as defense in depth on the compiled
  shape. `ReportService` executes as the calling principal with the
  four-way permission intersection computed per-key-then-intersected
  (never unioned), field-group omission for grouped columns, use-based
  `REPORT_FIELD_GROUP_DENIED` for restricted keys in
  filter/sort/group/aggregate positions — including keys absent from the
  output column list, closing the side channel — zero-readable-column
  422, and grouped-read audit rows naming groups+keys never values. The
  async CSV lifecycle mints execution+job atomically, authorizes at mint
  AND re-authorizes at execution against live grants, claims
  queued→running through a status-guarded UPDATE with atomic
  one-running/FIFO guards in the WHERE, re-pends the next queued job in
  the terminal transition's own transaction (a blocked export's job
  completes cleanly without burning retries), generates 500-row batches
  with `LIMIT cap+1` overflow detection under per-batch timeouts,
  observes cancellation between batches, buffers bytes so partial
  artifacts never reach storage, fails honestly with
  `REPORT_GOVERNOR_LIMIT`/`REPORT_GOVERNOR_TIMEOUT`, writes private
  clean-by-construction FileObject artifacts with 7-day expiry and
  authorized download, sweeps expired artifacts daily, and purges ALL
  unexpired tenant artifacts on subject erasure while retaining
  execution metadata (§14.1 verbatim). CSV serialization is canonical
  and type-aware with the §15.3 formula-injection guard decided on
  trimmed text for operators and original first character for tab/CR;
  CSV consumes exactly the table's enforced effective column list. D18
  money serializes losslessly — never float. Two defects the
  adversarial/governor suites caught and fixed in-flight: PostgreSQL
  has no `min(uuid)` aggregate (grouped-mode tiebreaker now casts
  `::text`), and the keyset cursor parameter in a bare `IS NOT NULL`
  context carried no inferable type (42P18 — rewritten so every cursor
  parameter sits inside a typed comparison). `ReportService` constructor
  injection uses explicit `@Inject` per the codebase convention (the
  metadata-reliant form fails DI under the tsx CLI transform).
  `purgeEmployeeData` releases report artifact linkage by UPDATE rather
  than deleting grant-protected execution rows.

- **P5-T5 — workflow administration, inspection & ESS generalization**
  (2026-12-04, on `feature/p5-workflow-admin` — uncommitted pending owner
  review): the platform workflow REST surface lands definition list/detail,
  draft create/patch/revise, publish/unpublish, archive/restore/purge/unpurge,
  zero-reference hard-delete, editor-only validation, workflow bundle
  export/import, instance inspection, assignment-authorized task listing, and
  operational-task completion. Definition-admin keys and runtime task
  authority stay disjoint; instance reads keep the subject 404 disclosure
  posture. Workflow rows join the shared v1 definition envelope while the
  built-in leave graph is import-protected through draft-only ingress.
  Migration `0101` adds workflow-version idempotency receipts and `0102`
  widens definition pair storage from the leave-only bootstrap CHECK to the
  registry-gated shape contract. ESS approvals now list only approval tasks,
  render subject summaries through registry projections (unit-pinned across
  two subject types), and non-leave approval decisions use the generic core
  while leave keeps its shipped response shape. The gated `/admin/workflows`
  power-user UI ships JSON editing with path-mapped diagnostics, lifecycle
  verbs, bundle import/export, and instance inspection.

- **Publication prep — LICENSE, NOTICE, CLA, GH templates** (2026-12-03,
  on `feature/public-release-prep`): verbatim AGPL-3.0 `LICENSE` lands
  (`00` §6 D1 / `10` §5 — publication-gated, no temporary license);
  `NOTICE` adds the AGPL §7(b) attribution-preservation term for
  "Powered by myOfficeHRM — © MiDee Group Pvt Ltd" (worded
  surface-agnostic so the footer UI can land later); `CLA.md`
  Harmony-style draft (legal review flagged before cla-assistant
  wiring — `phase-5-backlog` D-P5-11); `.github/` gains the PR template,
  bug/feature issue templates, and `config.yml` routing security
  reports to `security@mideegroup.com`; `SECURITY.md` mailbox confirmed
  (TODO dropped); `AGENTS.md`/`CONTRIBUTING.md` enforcement wording now
  names server-side GitHub rulesets (the machine-local hook note is
  removed); `CONTRIBUTING.md` Phase-0 dev-setup TODO replaced
  with the real quickstart; README title gains the "by MiDee" byline
  and the License section points at `LICENSE`/`NOTICE`.

- **P5-T4 — workflow SLA, reminders & escalation jobs** (2026-12-03, on
  `feature/p5-workflow-sla` — uncommitted pending owner review): the
  `workflow.sla` consumer joins the tenant-scoped job-runner sweep
  vocabulary at the spec's 15-minute cadence. Due approval tasks are
  claimed through the reminder/timeout partial-index shape in bounded
  batches, then every state predicate is rechecked under the workflow
  instance lock. Reminder and timeout execution are once-only by state
  stamps (`remindedAt`/`timedOutAt`/`escalatedAt`), never timestamp
  arithmetic; reminder recipients resolve the assignee plus delegates
  covering at execution time; timeout never auto-decides — the main
  approval remains pending while the pinned `timeout` edge executes its
  bounded side branch once, and a node without that edge still records
  the terminal once-only visit. Escalation is additive rather than
  reassignment: `next-approver` resolves and records
  `escalatedToEmployeeId` as secondary decide authority, delegates of
  either authority evaluate normally, the first decision wins under the
  instance lock, and `delegation` notifies currently covering delegates
  without rewriting accountability. Unresolved escalation parks with a
  journal-only consistency finding; one escalation per task is enforced
  by the stamp. Every reminder/timeout/escalation writes its audit row
  and §17.2 outbox event in the same transaction as the state change,
  and notifications derive only from those outbox events. The §18 lane
  gains W5 SLA-config drift plus the carried registry-shrink finding
  proof, both journal-only and resolving by absence.
  `workflow-sla.integration.spec.ts` proves reminder-before/at-T timing,
  once-only retry, decision/cancel race no-ops, the full post-escalation
  authority matrix, delegation/unresolved escalation, no-timeout-edge
  posture, runner retry/exhaustion `last_error`, W5 drift resolution, and
  registry-shrink resolution — 7/7 on a migrated local database.

- **P5-T3 — generalized workflow runtime + leave conversion** (2026-12-03,
  on `feature/p5-workflow-runtime` — uncommitted pending owner review):
  the approval core now executes pinned published graphs rather than a
  hard-coded leave task shape. The subject registry carries trigger
  bindings, delivery modes, condition-fact projection, registered update
  targets, approval-required fail-closed posture, and terminal hooks;
  transactional triggers mint inside the producer transaction with the
  pending-subject unique plus trigger-event witness as dedupe. Graph
  execution implements approval/create-task waits, strict conditions,
  registered update-field execution records, notification outbox nodes,
  reject/complete terminals, bounded contexts, SLA timestamp snapshots,
  and manual create-task completion. Leave submission invokes the
  published `leave.request` graph in the same write transaction and
  preserves `leave.requested.taskId`; approval/rejection subject writes,
  balance recomputation, domain events, and audit ride registered graph
  hooks. Migration `0100_business_workflow_leave_builtin.sql` mints the
  built-in graph per tenant and backfills existing runtime rows without
  re-minting tasks, replaying decisions, or re-emitting notifications;
  tenant seed refresh provisions the same graph. A bounded legacy NULL-pin
  reader plus five-minute `workflow.legacy-backfill` job converges the
  rolling-deploy window, while consistency assertions journal legacy pins
  and registry shrinkage without repair. Notification derivation consumes
  workflow notification nodes exactly once; direct `leave.approved` /
  `leave.rejected` notification handlers are retired to avoid double
  sends while the domain events remain canonical integration facts.

- **P5-T2 — workflow grammar + schemaVersion machinery** (2026-12-03, on
  `feature/p5-workflow-grammar` — uncommitted pending owner review):
  `packages/studio-schemas` registers the `workflow` kind at grammar v1 in
  the shared `SCHEMA_VERSIONS`/`DECODERS`/`migrateDef` machinery, with the
  v1 floor, an honestly empty initial migration chain, and row decoders
  that keep `WorkflowVersion.version` distinct from grammar
  `schemaVersion` while rejecting runtime-shaped rows. The package gains
  the closed node/transition vocabulary, strict per-node config grammars,
  a portable key-based publish/import graph payload, the bounded workflow
  predicate algebra (depth 3 / 12 leaves / registry-projected facts only),
  the initial code-owned `leave.request` validation registry projection,
  and a pure fail-closed publish validator. Graph diagnostics are
  path-mapped named codes and cover trigger/terminal cardinality,
  reachability, terminal paths, main-graph cycles, rejoin-vs-fan-out
  single-active-path structure, bounded SLA branches, approval-required
  subjects, terminal outcome semantics, update-target literal types, and
  unresolved event/subject/permission/template/update/employee/source
  references. `STUDIO_DEFINITION_KINDS` keeps the existing Phase-4 studio
  export/import surface explicit so the not-yet-implemented workflow admin
  lifecycle is not accidentally exposed merely because the shared kind
  registry grew. Package coverage is 161/161 green, including adversarial
  malformed-graph fixtures, migration/floor/newer-version proofs, runtime
  row rejection, and the purity boundary scan. No DB, runtime, or workflow
  lifecycle services are added.
- **P5-T1 — workflow definition schema foundation** (2026-12-03, on
  `feature/p5-workflow-schema` — uncommitted pending owner review):
  migrations `0095`–`0099` land the four workflow definition tables,
  additive pinned-version/node/context/manual-task/SLA expansion of the
  Phase-3 runtime tables, widened `completed` statuses, RLS/grants,
  policy/erasure bookkeeping (including release of the escalation
  authority pointer on subject erasure), N−1 workflow compatibility
  coverage, and the seven `workflow:*` permission seeds on both
  administrator roles.
  Definition/type, forever-key, one-draft/one-published, node-key,
  transition `(from,outcome)`, same-version endpoint, context-bound, and
  terminal-state invariants are schema-enforced and DB-tested. Schema
  only — no engine, lifecycle services, backfill, or runtime consumers.
- **P4-T12 — workflow/reporting module spec authored; Phase-4 closeout
  prepared** (2026-12-03, on `feature/p4-workflow-reporting-spec` —
  uncommitted pending owner review): `docs/spec/modules/workflow-reporting.md`
  lands as the normative Phase-5 contract. It details the deferred
  `03` §7 workflow definition entities, immutable version lifecycle,
  inherited `schemaVersion`/`migrateDef`/floor/degradation posture,
  bounded workflow grammar and node semantics, version-pinned runtime
  migration for all Phase-3 leave approvals, delegation/SLA/escalation
  mechanics, and the explicit checklist/parallel-systems boundary. The
  reporting half fixes `ReportDefinition`, table+CSV as the entire free
  V1 output surface, live-OLTP/JSONB execution as the caller, field-group
  column omission, and the load-bearing query governor; webhooks on
  outbox events are specified with encrypted secrets, HMAC delivery,
  retry, and SSRF posture. `docs/roadmap/phase-5-backlog.md` seeds the
  implementation cards plus D-P5 deferrals, and the Phase-4 backlog
  records the closeout/exit-criteria check. Docs-only — no implementation.
- **P4-T11 — carried D-P3-5 items: address hardening + label seam**
  (2026-12-02, on `feature/p4-carried-items` — uncommitted pending owner
  review): migrations `0092`–`0094` land business-schema ISO-3166-1/-2
  reference catalogs (platform-global, SELECT-only, value-ref'd — no
  cross-domain FKs) and the rolling-safe address expand shape. `city`,
  `state`, `postal_code`, and `country` are now required on effective
  address writes and validate against the catalogs by value, while
  legacy NULL rows survive through the deliberate `NOT VALID` +
  `shape_version` interim window; reads keep the nullable shape, old
  writers keep their rolling-deploy surface, and no data is fabricated.
  Direct upsert,
  hire, and CSV import paths share the validation, with sparse updates
  merging onto stored complete rows. The sdk gains the honest
  `AddressLookupProvider` seam plus a manual-entry `none`
  implementation and the `hrm.addressLookupProvider` settings key;
  Nominatim/Places remain deferred behind owner prerequisites. Studio
  labels now resolve tenant `studio.labels` overrides → locale
  resources → the default bundle, with `/studio/labels` as the audited
  TenantSetting override surface and `/studio/resolve/form?locale=` as
  the resolver entry point. The checklist scope is explicitly split
  back to the backlog because `docs/spec/modules/checklists.md` is not
  authored (D-P4-8 gate recorded in the card evidence).

- **P4-T10 — lifecycle hardening: schemaVersion machinery + consistency
  lane + export/import polish** (2026-12-02, on
  `feature/p4-studio-hardening` — uncommitted pending owner review): the
  existing P3-T6 `consistency.check` lane now evaluates config-engine §14
  S1–S8 in the same transaction as the leave/employee assertions. Findings
  keep fingerprint-upsert + resolve-by-absence semantics and never repair
  stored drift; S1/S3/S7 journal as `error` and fail the job through
  `last_error`, while S2/S4/S5/S6/S8 journal as `warning`. Migration
  `0091` expands the severity CHECK only — the studio tables keep their
  strict `schema_version > 0` guards and the spec plants synthetic v0
  fixtures through database-wide constraint drop/restore hygiene (the S3
  unique-index pattern), so production invariants never relax for test
  machinery. Publish/write paths now validate and persist the
  migrated definition/content shape, normalize composite parent+child rows
  to the current schema version, and emit the §13
  `studio.def.schema-upgraded` audit row; export/import proves
  migrate-on-import and per-member `SCHEMA_VERSION_UNSUPPORTED` through
  the real route. The DB-gated P4-T10 suite proves every planted assertion
  class, exact severities/fingerprints/detail payloads, double-run
  resolution, synthetic v0 form/menu publication at v1, newer-version
  resolve/write/publish behavior, and the §8.4 degradation matrix (6/6).
  Review round: the two `studio-builders` menu failures were proven
  pre-existing on the `development` tip (run in isolation with zero card
  code) — stale expectations from when the builtin `employee` nav item
  was route-less (P4-T9 gave it route `employees`); the spec now asserts
  the inherited code-owned route and keeps the route-less null proof on
  payroll through both write and import paths (12/12).

- **P4-T9 — web surfaces: studio UIs + consumers** (2026-12-02, on
  `feature/p4-web-surfaces` — uncommitted pending owner review): `apps/web`
  now renders tenant configuration from resolved descriptors only. Session
  chrome resolves menu/theme/layout in parallel; published menu definitions
  replace builtin navigation without re-owning gates, themes apply through
  scheme selection plus CSS custom-property token writes with tenant-scoped
  pre-paint cache restore, layout selection switches the shell, and
  unresolved descriptor entries skip with console warnings. The employee
  admin surface and ESS profile render resolved forms through the shared
  `@myofficehrm/studio-schemas` evaluator, submit per-key `customFields`,
  and map server validation details back to fields. Home dashboards mount
  registry-keyed widget components and tolerate unresolved widgets. Studio
  gains `studio:*`-gated field/form/menu/dashboard/theme/layout/definition
  surfaces: functional whole-tree JSON builders write only through §10.1,
  lifecycle verbs are exposed, theme logo upload rides the file-object
  pipeline, theme apply is available, export/import is surfaced, and
  `VALIDATION_FAILED details[].{path,code,message}` renders inline.
  `/studio/registry` gained additive field type/group palette data. The
  studio e2e spec proves the custom-field arc, live visibility/read-only
  behavior and hidden-write 422, menu publication and permission absence,
  theme token movement and dangling fallback, unresolved dashboard skip,
  ESS self-axis round-trip, and inline builder validation. Evidence:
  Playwright 36/36 (studio legs 6/6), turbo build/typecheck/lint 45/45,
  root test tasks 31/31, Prettier PASS; screenshots in
  `docs/roadmap/evidence/p4-t9/`.

- **P4-T9 review round — descriptor visibility + consumer correctness**
  (2026-12-02, same branch): the PR-review round fixes the posture break
  and twenty consumer defects. `/studio/resolve/*` is now
  authenticated-only rather than `studio:read`-gated — the §7.4
  per-caller born-filtering is the content protection (spec §9.1 amended,
  config-engine v0.4), proven by a per-caller filtering integration test
  and a strengthened member-resolution e2e leg. Studio nav children
  render in the sidebar/palette/top-nav; menu/dashboard create bodies
  match the strict `{key}` schemas; builder editors load PATCH-shaped
  projections so details round-trip; employment mirrors render read-only
  (no silent drop — §3.2 lifecycle events are their write path) while
  address edits route through the address upsert with partial-failure
  reporting; hidden/read-only fields no longer submit (a form-level error
  summary carries unmappable rejections); ESS evaluation keeps builtin
  inputs; unsaved-changes guarding covers the top-nav strip + user menu;
  revise offers on superseded definitions; field creation expresses
  access axes + ungrouped fields + choice options; currency/datetime/number
  wire formats validate; employee search filters server-side and lists
  paginate; theme mode defaults ride their own storage key; and theme
  layout/typography tokens (baseSize, headingScale, sidebarWidth,
  contentWidth) gained real shell consumers.

- **P4-T9 review round 2 — partial-save integrity + hardening**
  (2026-12-02, same branch): the second PR-review round fixes the partial-
  save defect the first round's address routing exposed plus seven
  hardening items. A failed employee PATCH no longer discards the rejected
  edits when a sibling address upsert lands — failed writes re-seed as
  draft overrides over the reloaded baseline while successful writes
  reconcile (regression-tested through the write-ownership map). Address
  upserts are now sparse end-to-end: the client sends only edited keys,
  the api's `line1` requirement moved to the insert path, and untouched
  fields no longer overwrite a concurrent administrator's save. The four
  definition-manager list callbacks forward their pagination cursor (load
  more no longer re-appends page one); ESS rule evaluation receives
  builtin field TYPES next to the values so preferredName-style conditions
  actually evaluate; the pre-paint boot script resolves the tenant
  modeDefault key so a tenant default stops flashing the wrong mode on
  reload; the studio descriptor cache is LRU-bounded (512 entries — keys
  embed caller-axis hashes, so unbounded growth was a memory-exhaustion
  surface); the member-resolution integration test now activates its
  fixture theme and asserts axis-correct form contents instead of
  contradicting canonical placement; and the menu/dashboard round-trip
  e2e leg runs on the empty beta tenant with seeded items, mutating a
  label/title before save so the PATCH round-trip is proven positive.

- **P4-T9 review round 3 — ESS rule-input parity + retry-invariant
  coverage** (2026-12-02, same branch): the ESS profile composite now
  carries `employments`, and the profile page projects builtin rule
  inputs from the same rows the server reads (home address + active
  employment) — a visibility rule referencing addressCity or jobTitle
  no longer mis-evaluates client-side. The partial-save retry
  reconciliation is extracted into pure `seedFormDraft` /
  `partialSaveOverrides` helpers with the full retry cycle pinned
  under test; the e2e lint break that failed the round-2 gate is fixed.

- **P4-T9 review round 4 — assignment-binding projection**
  (2026-12-02, same branch): `hostValuesFor` now projects
  `legalEntityId`, `positionId`, and `holidayCalendarId` from the
  employee row, closing the last gap between the browser host
  projection and the server host record for rule evaluation.



- **P4-T8 — studio builders for menus, dashboards, and themes** (2026-12-01,
  on `feature/p4-builders` — uncommitted pending owner review): the three
  remaining composite write surfaces land on the shared P4-T5 lifecycle
  machine. Routes: full §10 verb sets under `/studio/menus`,
  `/studio/dashboards`, `/studio/themes`, plus `POST
  /studio/themes/:id/apply`. Menus validate the recorded display-only merge
  (key-matched builtin items may change display props only; route/gate
  overrides reject loudly), dashboards validate registry membership, grid
  bounds, and closed widget propSchemas, and themes validate scheme/mode,
  the permitted-token taxonomy, and §4.3 logo file refs. Publish is
  kind-conditional: target-bound singletons supersede incumbents, themes
  supersede only the same logical key while sibling published themes
  coexist. Theme apply writes only `studio.activeTheme`, audits
  `studio.theme.applied`, and invalidates the setting/theme cache;
  unpublished or dangling defs reject `422 STUDIO_THEME_NOT_PUBLISHED`.
  Migration `0089` adds tenant-scoped idempotency columns/partials to the
  three definition tables; migration `0090` permits null routes only so
  display-only overrides of route-less builtin items can be represented.
  Review hardening inherits omitted code-owned menu gates/routes for
  key-matched display overrides, orders publish chain locks consistently,
  freezes purged rows, hides purged rows from non-sysadmin
  `view=all`, reserves theme apply for `studio:publish`, permits unchanged
  stored logo references across publisher handoff, and counts published
  theme logos as document hard-delete references. DB-gated
  `studio-builders.integration.spec.ts` 10/10 proves lifecycle round trips,
  merge behavior, validation vocabulary, coexistence/supersession
  directions, apply + resolve, dangling fallback, idempotent create/revise
  replay/conflict, §4.3 logo file validation, lifecycle visibility, and
  permission metadata; the same builder spec proves a referenced
  published theme logo blocks employee-document file retirement. Migration
  coverage/drift PASS.

- **P4-T7 — studio admin REST + registry surface** (2026-12-01, on
  `feature/p4-studio-surface` — uncommitted pending owner review): the
  remaining §10 studio reads/writes land. `GET /studio/registry` projects
  the code registries (widgets with JSON-Schema prop summaries, routes,
  bindings, targets, layouts, schemes, icons, tokens); the five admin
  `/studio/resolve/*` reads delegate to the engine with closed-registry
  query validation; `GET/PUT /studio/layout` writes only the
  `studio.layout` TenantSetting in one tenant transaction, audits
  `studio.layout.changed` (§13 verbatim), and invalidates the setting
  cache. §8.3
  export/import lands published-only portable bundles, envelope
  `formatVersion` validation, per-def schema-version migration/validation,
  rollback-simulated dry runs, drafts-only apply, atom conflict/merge
  disposition, per-def audit rows, and migration `0088`'s append-only
  import idempotency receipts (replay + foreign-reuse 409). Draft
  replacement is a lifecycle-safe content edit — children are replaced in
  place inside the surviving parent row (never a physical delete, which is
  hard-delete-class per spec 03 §10), archived drafts take the edit,
  purged drafts reject per-def as `lifecycle-frozen`. Import validation
  is grammar-equivalent by construction: portable content is hydrated
  into the canonical studio-schemas row shapes and validated by the same
  zod grammars + cross-item validators the write paths run (closed
  form/menu/dashboard target keys, label/helpText/title bounds, the
  fieldGroup enum, grid positions, prop schemas, the closed
  `z.enum(ESS_MODULES)` module registry), so invalid content reports
  per-def instead of escaping as a database-constraint 500. DB-gated
  `studio-surface.integration.spec.ts` 6/6 proves the two-tenant
  export→dry-run→apply round trip, the registry/error vocabulary sweep,
  live/archived/purged replacement semantics across all four composite
  kinds, nested-menu parent linkage, and the grammar negative matrix;
  migration coverage/drift PASS. PR review round 3 (Devin Review, PR#84)
  hardened four further seams: migration `0088` now carries the
  load-bearing `REVOKE UPDATE, DELETE` so the append-only receipt posture
  survives bootstrap's default-privileges net (the drift failure CI
  caught); export includes inactive atoms so bundles stay self-consistent
  when a published form still binds a deactivated field; reference-typed
  defaults (`file`/`image`/`*-ref` — tenant-local row ids) are stripped
  from exported atom config and binding overrides, matching the
  `logoFileObjectId` non-portable posture; import locks definition rows
  `FOR UPDATE` before replacement so a concurrent publish can never
  receive in-place edits (the published row is never mutated — import
  mints a fresh draft instead); and import's zod mapping now preserves
  documented grammar codes (`condition-depth`, `axis-unknown`…) exactly
  as the direct write path does. Round-3 CI repair: the T5
  forms spec now self-provisions the KMS fixture key like every sibling
  (it previously survived only on vitest worker-order env leakage — CI
  exposed it once the drift fix unblocked the api test step), and the
  e2e lane raises AUTH_RATE_LIMIT_MAX to 500 — 50 was sized before the
  suite grew past 26 login call-sites inside one fixed window; no spec
  asserts throttle behavior. Verified locally: forms spec 15/15 with
  KMS_MASTER_KEY unset; full playwright lane 30/30 including both
  previously-429ing screen-pattern tests.

- **P4-T6 — ESS custom-field descriptor + validated self-service values**
  (2026-12-01, on `feature/p4-ess-custom-fields` — uncommitted pending
  owner review): `GET /bff/v1/forms/{target}` serves the engine's
  born-filtered `surfaceAxis:'self'` descriptor (closed `FORM_TARGETS`
  registry; no full descriptor is ever client-filtered). `GET
  /bff/v1/me/profile` now carries axis/group-filtered `customFields`;
  `PATCH /bff/v1/me/profile` admits the `customFields` sub-object and
  delegates to the same §4.2 `validateValues` gate as the admin employee
  path, with the subject employee bound only from the auth-linked record.
  ESS denials surface per-field as `group-denied`, `hidden-field`,
  `read-only-field`, `unbound-field`, and `bad-value-type`; writes remain
  per-key merges (`null` clears, concurrent different-key patches merge)
  with `customFields.<key>` audit paths. Custom grouped values now apply
  §4.4's strict `<group>:read` grant even on the owner's self read — the
  own-read exemption suppresses audit noise, never access. F-CONFIG-5 is
  disposed: `13` v0.9 §1 carries config-engine §11's three rows verbatim.
  Real-stack evidence: `bff.integration.spec.ts` 13/13, including the
  full ESS deny matrix, born-filtered descriptor absence assertions,
  foreign-subject rejection, grouped-read omission, no-owner-read audit,
  and concurrent per-key merge.

- **P4-T5 — form definitions tree + lifecycle + resolved descriptors**
  (2026-12-01, on `feature/p4-form-defs` — uncommitted pending owner
  review): the first composite-definition write surface. `/studio/forms`
  implements the §10.1 routes with §9.1/§9.3 keys, Idempotency-Key mints
  (migration `0087` adds key + original-payload fingerprint), strict
  one-transaction draft-tree replacement, publish-time migrate/revalidate/
  liveness checks, singleton-publish supersession with 23505 →
  `STUDIO_PUBLISH_CONFLICT`, revise copying published/superseded trees,
  unpublish-to-superseded, §10 archive/restore/purge/unpurge/hard-delete,
  same-tx `studio.def.*` audit rows, and descriptor-cache invalidation.
  The P4-T2 validator's internal issue names are normalized at this HTTP
  boundary into the documented §10.3 vocabulary. DB-gated evidence:
  `studio-forms.integration.spec.ts` 8/8 on scratch `p4t5_spec`.

- **P4-T4 — custom field definitions admin surface + employee values**
  (2026-12-01, on `feature/p4-field-defs` — uncommitted pending owner
  review): the first consumer-facing studio card. `/studio/fields`
  implements config-engine §10.1's atom CRUD + lifecycle routes with
  §9.1 keys on every verb, §3.2's reference-gated frozen axes
  (`STUDIO_FIELD_FROZEN` counts form bindings OR stored values inside
  the write tx), forever-key collisions as `STUDIO_FIELD_KEY_IN_USE`,
  zero-reference hard delete as `STUDIO_FIELD_REFERENCED`, and
  Idempotency-Key replay/foreign-reuse posture backed by migration
  `0085`. Every state write lands its same-tx §13 audit row and calls
  the P4-T3 invalidation hook. `PATCH/GET /employees/:id` now carry
  `customFields`: writes ride the §4.2 engine gate under the employee
  row lock, merge per key with dotted `customFields.<key>` audit
  paths, and reads are born axis+group-filtered with
  `employee.customfield.read` on non-owner grouped exposure. The §17
  subject file-refs collector now walks file/image refs inside
  `employees.custom_fields` JSONB.
- **P4-T3 review disposition — cache + menu-merge ledger items**
  (2026-12-01, on `feature/p4-studio-engine` — uncommitted pending
  owner review): owner review approved the engine with two bookkeeping
  rulings — **D-P4-9** records the in-process config cache's
  cross-instance invalidation decision (correct-by-topology at one
  process; a `LISTEN/NOTIFY`/version-stamp/shared-cache decision is
  required before any multi-instance deploy, rolling-deploy overlap
  named explicitly) and config-engine §2.4 gains the **[DECIDED]
  menu-merge algorithm** (key-identity in-place override of display
  props — routes/gates code-owned, never re-gated; unshipped keys
  append in position order under the tenant layer's trailing group;
  group keys code-owned outright) so P4-T7 never re-derives it.
  Docs-only: `config-engine.md` → v0.2, `phase-4-backlog` → v0.6.
- **P4-T3 — `shared/studio/` engine: resolve + validate +
  descriptors** (2026-12-01, prepared on `feature/p4-studio-engine` —
  uncommitted pending owner review; merge SHA fills at merge) — the
  callable engine every bucket's write/read tx reaches, mirroring the
  `shared/workflows/` trio: `studio-engine.service.ts` (the callables),
  `studio.repository.ts` (tx-parameterized def/host persistence seam),
  `studio.errors.ts` (the §10.3 typed-error surface). The resolve
  family (`resolveForm`/`resolveMenu`/`resolveDashboard`/
  `resolveTheme`/`resolveLayout`) composes per §7.4: published def OR
  §7.3 built-in default (absence is never an error — descriptors carry
  `source: 'builtin' | 'definition'`), custom-atom in-lining, registry
  resolution, §6.3 `{unresolved: true, reason}` marking (dangling
  bindings/routes/component ids, below-floor and newer-than-current
  defs degrade, never crash), and born-filtered axis+group filtering
  server-side at resolve — filtered fields/items are absent from the
  descriptor entirely. Unbound builtins fall back to their canonical
  registry placement (§2.3 — the def is an arrangement layer).
  `validateValues` implements §4.2's write order verbatim inside the
  caller's tx: resolve → visibility/read-only evaluation over the
  merged candidate record (the package evaluator — never reimplemented;
  `businessDate` rides the tenant-calendar seam) → `hidden-field`/
  `read-only-field`/`unbound-field` 422s → §3.1+§5.2 type shape with no
  coercion, required, constraints, reference liveness per `03` §10
  (archived/purged/separated never newly referenced), file provenance
  per §4.3 (`uploadedBy` = writer) → group+axis write gates (§4.4) →
  the exported `mergeCustomFieldValues` per-key merge helper (`null`
  clears, untouched keys survive, defaults never materialize).
  Newer-than-current form defs mark `unresolved` on reads yet reject
  writes with the standalone `422 SCHEMA_VERSION_UNSUPPORTED` (§8.1).
  The `02` §9 tenant-scoped config cache keys resolved descriptors per
  `(kind, key/target, surface-axis, axes-hash)` with tenant-prefixed
  invalidation hooks P4-T5's def-write service calls
  (`invalidateDefinition`/`invalidateCustomField`/`invalidateSetting`/
  `invalidateTenant`) — second resolve performs zero def queries, a def
  mutation + hook re-loads the next resolve. Supporting machinery:
  `packages/db/business` gains `studio-queries.ts` (the only drizzle
  composition point for the nine studio tables + the fixture teardown
  seam), and `@myofficehrm/studio-schemas` registries fix their JSON
  import attribute so NodeNext consumers (the api) compile.
  Review hardening (PR #80): the menu key-match merge runs over the
  UNFILTERED code nav with gating as a post-merge filter pass — an
  override for a code item the caller cannot see can never leak as a
  new link, and tenant-specified gates cannot suppress a relabel;
  canonical fallback never duplicates a key a configured field claims;
  malformed reference/file ids reject as typed `bad-value-type` before
  any uuid comparison reaches Postgres; reference `{id,displayName}`
  pairs embellish per-request copies of the cached skeleton (§4.3 —
  per-record state never enters the cache); cache writes are
  commit-aware — engine-owned txs write through only after commit,
  compositions riding a caller tx read the cache but never write it
  (a rolled-back tx cannot publish phantom descriptors); theme/layout
  invalidation evicts the kind family since both cache under the
  `active` indirection. The api image build copies
  `studio-schemas`+`theme` and rewrites the studio-schemas production
  export — the compose build was broken without them. DB-gated
  suite `apps/api/src/studio.integration.spec.ts`: 31/31 on a real
  tenant — every acceptance line (built-in fallback, atom in-lining,
  axis/group omission, unresolved marks, the §4.2 order end-to-end,
  reference liveness, file provenance, group-denied writes, cache
  hit/invalidation/tenant isolation) plus the review-hardening cases
  (merge-before-gate both directions, key-collision fallback,
  malformed-id 422s, per-request reference freshness, theme eviction,
  rollback/foreign-tx cache safety).
- **P4-T2 — `packages/studio-schemas`: grammars + registries + rule
  algebra** (2026-11-30, prepared on `feature/p4-studio-schemas` —
  uncommitted pending owner review; merge SHA fills at merge) — the
  placeholder package becomes the config engine's pure grammar layer.
  It ships the §3.1 18-type vocabulary verbatim (value/config/allowed
  constraint schemas; D18 currency encoded structurally with
  `parseMoney` deliberately left consumer-side; boolean `required`
  = must-be-true), strict def-kind grammars for the custom-field atom
  and form/menu/dashboard/theme composites plus layout selection,
  reusable form/menu validators (sibling-only conditions, registry
  bindings, dependency cycles, menu depth ≤2), and the §5 closed
  predicate/constraint algebra with the single deterministic evaluator
  both future consumers run — typed ops, topological rule evaluation,
  ancestor-section visibility, and `today` only through injected
  `businessDate`. §6.1 registries land as code: nine widgets with
  closed prop schemas, curated linkable routes, employee bindings plus
  the canonical default form, exact targets/layouts/icons/theme-token
  vocabularies, and `SCHEME_NAMES` derived from
  `@myofficehrm/theme/colourmap.json` rather than copied. §8 machinery
  pins every kind at v1 with keyed decoders, floor derivation, a real
  migration-step chain proven by a decodable v0→v1 fixture, and the
  exported `SCHEMA_VERSION_UNSUPPORTED` contract. No DB/drizzle/React
  import, no `.passthrough()`/catch-all def object, no ambient clock;
  negative tests name the §5.4 exclusions and `type:"custom"`.
  `phase-4-backlog` → v0.4. Package suite: 127/127 vitest tests
  across five files.
- **P4-T1 — Studio config schema foundation** (2026-11-30, prepared
  on `feature/p4-config-schema` — uncommitted pending owner review;
  merge SHA fills at merge) — **Phase 4 opens**: migrations
  `0074`–`0084` land the config-engine §15 shape verbatim —
  `employees.custom_fields jsonb NOT NULL DEFAULT '{}'` (0074, the
  F-CONFIG-3 host column; no erasure-manifest row — values die with
  the host) plus the nine def tables: `custom_field_definitions`
  (0075 — the §2.2 config ATOM: `active`, no version/status machine,
  `(tenant_id, target, key_normalized)` forever-reserved NON-partial
  unique, frozen-axis columns per §3.2), the form trio
  (`form_definitions`/`form_sections`/`form_fields` 0076–0078), the
  menu pair (0079–0080), the dashboard pair (0081–0082), the theme
  pair (0083–0084 — `scheme` + `mode_default` per §2.6's resolved
  D-th-4; `theme_tokens` token/value override rows). Composite
  posture per §15 verbatim: `(tenant_id, key, version)` uniques per
  kind, `(tenant_id, key) WHERE status='draft'` on all four parents,
  singleton-publish `(tenant_id, key) WHERE status='published'` on
  the target-bound kinds only (forms/menus/dashboards — themes hold
  a named published library per §7.1/§2.6, no index), per-parent
  `key` uniques on all five child kinds, `schema_version NOT NULL`
  on every table children included. FK postures verbatim: children
  → parent version row CASCADE; `form_fields.
  custom_field_definition_id` composite RESTRICT (config is never
  disposable — the row-local mirror of the custom binding, coupled
  to `binding_kind='custom'` by CHECK; `binding_ref` stays the
  portable registry reference); no FKs for ref-values inside
  `config`/`overrides`/JSONB blobs. Grants: standard DML on all nine
  (admin content — `superseded` immutability is app-enforced), so
  `policy-coverage.json` needs no `grantExceptions` diff — the
  coverage check auto-discovers and asserts the RLS posture
  structurally. **`ERASURE_MANIFEST` registers all nine** scope
  `tenant` (defs are tenant property, not subject data) in FK-safe
  order — `form_fields` precedes `custom_field_definitions`
  (RESTRICT), children precede parents; the FK-pair invariant list
  gains the six new edges. **Seeds:** `studio:{read,write,publish,
  archive,restore,purge,hard-delete}` per §9.1 verbatim —
  tenant-admin + sysadmin hold all seven, manager unchanged;
  existing tenants converge via `seed refresh` (proven idempotent:
  permission/grant counts stable across re-runs). Zero definition
  rows seeded (§16 — built-in defaults are the no-def surface);
  `studio.layout`/`studio.activeTheme` TenantSetting keys documented
  in the spec, no rows. **Recorded canon amendments only:** `03` →
  v1.12 — F-CONFIG-3 (`customFields` in §5's Employee block) +
  F-CONFIG-2 (§7's provisional `CustomFieldValue` paragraph replaced
  with the §4.1 JSONB-on-host posture; the retired entity name
  leaves the §7 intro list). Nothing else in canon moves.
  `phase-4-backlog` → v0.3 (P4-T1 evidence block). Verified: fresh
  PG18 bootstrap/apply/coverage/drift/status/isolation/compat green;
  populated `0073`-era scratch converges with pre-existing employees
  reading `custom_fields='{}'`; RESTRICT/CASCADE/partial-unique
  behavior proven live.
- **P3-T10 — `docs/spec/modules/config-engine.md` authored (the
  Phase-4 gate) + `docs/roadmap/phase-4-backlog.md` seeded**
  (2026-11-30, prepared on `feature/p3-config-engine-spec` —
  uncommitted pending owner review; merge SHA fills at merge) —
  Phase 3's closing card per the roadmap §3 spec-one-phase-ahead
  rule. The spec details `09` §6's verbatim scope (custom
  fields/values → form definitions → validation/conditional
  visibility → the four builders + component registry +
  `schemaVersion`) from `04` §1–§11 into build shape: §2 def
  entities (atoms vs composites [DECIDED]), §3 the `04` §2 type
  table detailed (value shapes + config grammars + frozen axes),
  §4 `CustomFieldValue` resolved to **JSONB-on-host**
  (`employees.custom_fields` — `03` §7's named eval; the provisional
  polymorphic table retires → F-CONFIG-2/3), §5 the bounded
  predicate algebra (fields + ops + literals — `00` §3's
  no-executable-content line as a grammar, §5.4's recorded
  exclusions), §6 the registry contract (**components are CODE,
  defs are DATA** — reference-vs-registration as the central
  invariant + write-strict/render-tolerant asymmetry), §7
  draft→published→superseded on partial uniques + the code-defined
  builtin default (no def seeds), §8 `schemaVersion` semantics
  (tolerant-decode floor + migrate-on-publish — never
  migrate-on-read) + export/import (published-out, drafts-in),
  §2.6 **D-th-4 resolved** (name + permitted non-colour overrides —
  `17` §8's floor), §2.7 layout = `TenantSetting` selection not a
  def entity, §9 `studio:*` keys + field access axes, §10–11 routes
  + the error vocabulary + the ESS seam (additive `13` §2 rows →
  F-CONFIG-5), §14's eight assertion classes on `consistency.check`,
  §15 migration shaping, §19's six findings table (recorded, never
  canon-edited). `phase-4-backlog.md` mirrors phase-3's shape:
  inherited gate (adr/0007 conds + pending-owner + the F-CONFIG
  dispositions + carried D-P3-*), twelve task cards (P4-T1..T12 —
  schema → studio-schemas → shared engine → fields+values → forms →
  consumers → REST → builders → web → hardening → D-P3-5 carries →
  the `workflow-reporting.md` authoring card that opens Phase 5),
  six D-P4 deferred cards, the phase gate exit criteria. The
  `spec/modules/README` row flips to authored. Docs-only — no
  canon edits anywhere in the diff.
- **P3-T9 — Leave web UI (admin + ESS + manager + notifications
  inbox)** (2026-11-29, prepared on `feature/p3-leave-ui` —
  uncommitted pending owner review; merge SHA fills at merge) —
  the `apps/web` surfaces on `packages/ui`/theme tokens + the P2-T1
  chrome/nav gating, net-new (no prototype port). **ESS** (`/leave`
  — `/bff/v1` only): balances cards with the entitled/adjusted/
  taken/pending grid (zero-materialized identical), status-
  filterable requests list, the descriptor-driven request form
  (`type.unit`/`allowHalfDay`/`requiresAttachment` from the
  balances enumeration drive every field choice), draft/submit
  + edit + self-cancel incl. the approved case, the
  `attachmentFileObjectId` upload with scan-status badges.
  **Manager:** `/approvals` inbox (subject block verbatim, parked
  NULL-assignee rows as "Pool — unassigned", inline approve/
  reject — reject-comment enforced) + `/team` calendar + per-
  subtree balances. **Inbox:** `/notifications` newest-first with
  unread weight, `?unread` filter, click→read round-trip, unread
  badge on nav + header bell. **Admin:** `/admin/leave` types
  (create/edit/archive with the request-blocking confirm copy,
  token color picker) + the §3.1 policies chain (closed windows
  read-only, `effectiveTo`-only PATCH, criteria edits via POST
  supersession). **New BFF rows** keep ESS thin-client: `POST
  /bff/v1/leave/requests/attachments` + `…/:id/attachment/
  download` delegate to the leave service. Nav entries +
  `RequireGate` on `capabilities.modules`/`leave:*`/`team:read`
  (hiding is never enforcement alone — `00` §3); mutations carry
  per-attempt `Idempotency-Key`s (the api client's new
  caller-pinned `idempotencyKey` transport); `VALIDATION_FAILED`
  details map to fields, named codes render friendly+coded; the
  i18n scaffold (`i18n/en.ts` via `@myofficehrm/types`
  `createTranslator` + business-date formatters) carries every
  string. Journey + rulings + seed recipe: P3-T9 evidence block,
  `docs/roadmap/evidence/p3-t9/` screenshots.
- **P3-T9 e2e** (2026-11-29, same branch) — the §8.1 drive captured
  as `tooling/e2e/tests/leave.spec.ts`: 10 legs (submit → approve →
  notify → approved self-cancel → reject 422s → descriptor matrix →
  parked pool → the `00` §3 deny matrix → draft lifecycle) on the
  REAL seeded alpha tenant — idempotent `beforeAll` seed (REST +
  the global-setup invite seam), residue swept per run. The
  shipped-ruling assertions: approved self-cancel notifies the
  task's assignee (decided work undone), the module-false case rides
  a stubbed `capabilities` read (ship-list is build-constant today).
  `screen-patterns.spec.ts` nav-count assertions went dynamic —
  P3-T9's nav growth had legitimately moved the total. Lane:
  10/10 twice + **29/29** full-suite green.

- **P3-T8 — Notifications core: the in-app channel + derivation**
  (2026-11-29, prepared on `feature/p3-notifications` — uncommitted
  pending owner review; merge SHA fills at merge) — `03` §8's
  notification tables gain their surface. **Derivation** (leave.md
  §12.2 verbatim — `hrm/notifications/notifications.service.ts`,
  five `OutboxService.registerHandler` consumers running inside the
  dispatch tx): `leave.requested` → the assignee's user + each
  covering delegate's user (`resolveDelegationCoverage` under
  `leaveApprovals` evaluated at consume time — the forward read; a
  later-minted delegate is never retro-notified), a parked
  NULL-assignee mint delivers none (recorded: no per-user rows for a
  scope); `leave.approved`/`leave.rejected` → the requester's user
  (the subject employee's linked user — an admin-filed request still
  notifies the subject, not the filer); `leave.cancelled` → the
  `cancelledBy` split — self-cancel notifies the instance task's
  assignee whatever its state (`workflowInstanceId` →
  `listWorkflowTasksByInstance`): pending→cancelled withdrew live
  queue work, approved reversed a recorded decision — §12.2's
  "decided work undone" names the decided case outright (review
  ruling — the approved-cancel is the more important notification),
  admin/system cancels notify the requester; `document.expiring` →
  the owning employee's user (the [DECIDED] `documents` category
  joins §8's open list). Every row: `type` = the outbox type,
  `channel 'inapp'`, the RENDERED title/body stored in `payload`
  at consume time (template edits never rewrite delivered rows) +
  the `outboxEventId` dedupe key. **Suppression at derivation** — a
  disabled `(user,category,'inapp')` preference means the row is
  never written; `security` is app-enforced unsuppressible (the
  read guarded, not trusted absent). **Dedupe** — a checked insert
  per (event, recipient): at-least-once redelivery never double-
  notifies. An employee with no linked user is a SKIP, never a
  failure. **Surface** — `GET /bff/v1/notifications` (`?unread` +
  DESC keyset over the `(tenant,user,readAt IS NULL)` partial
  index, `${epoch}~${id}` cursor) + `POST …/{id}/read` (own+unread
  → `readAt = now()`; foreign → 404; re-read idempotent) in
  `bff/ess-notifications.controller.ts` with `userId` bound
  server-side; `capabilities.modules.notifications` → `true`.
  db-business `notification-queries.ts` (batch insert, keyset page,
  markRead, template lookup with `en` fallback, preference batch
  read, per-event dedupe read, template ensure/delete);
  `shared/notifications/notification.repository.ts` the tx seam;
  `SEED_NOTIFICATION_TEMPLATES` (five outbox-keyed `inapp`/`en`
  templates, `{{var}}` bodies) converge through the tenant-seed
  ensure pass. Spec `notifications.integration.spec.ts` 4/4 on real
  `LeaveService` submits/decides/cancels + the document-expiry
  sweep — recipient sets verbatim, delegate coverage at consume
  time, the self/admin cancel split, suppression-never-writes, the
  unsuppressible guard, redelivery dedupe; `bff.integration.spec.ts`
  extended (own rows only, `?unread`, keyset page, foreign-id 404,
  idempotent re-read, the capability assertion).

- **P3-T7 — The ESS leave + approvals surface (`/bff/v1/leave/*`,
  `/bff/v1/approvals`, `/bff/v1/team/{calendar,balances}`)**
  (2026-11-29, prepared on `feature/p3-ess-leave` — uncommitted
  pending owner review; merge SHA fills at merge) — spec `13` §1's
  leave/approvals rows made real on D13's mount: thin transport-only
  routes in `apps/api/src/bff/ess-leave.controller.ts` delegating to
  the T5 domain service + T4 workflow core, zero business logic in
  the BFF. **Routes verbatim leave.md §10.2:** `GET /leave/balances`
  (one entry per live ELIGIBLE type incl. zero-materialized;
  `available` = the submit gate's own `deriveAvailableQuanta`);
  `GET|POST /leave/requests` + `GET|PATCH|DELETE …/{id}` +
  `POST …/{id}/submit` (own rows only — `employeeId` binds
  server-side; `status` `draft|submitted` → create/direct-submit;
  the §8.1 owner-editable draft PATCH + the saved-draft promote the
  canon table didn't name; self-cancel; every foreign id → 404);
  `GET /approvals` (§7.3's decideable set — assignee ∪
  delegate-covered ∪ `leave:approve`-covered ∪ the parked
  NULL-assignee pool under the same bound — composed on the CORE as
  `listDecideableTasks(actor)`, subjects rendered by the new
  `resolveSubjectSummary` registry member: the inbox NEVER joins
  leave tables); `POST /approvals/{id}/decision` (task-bound decide
  → `decideLeg` — §7.3's authority check IS the answer: unauthorized
  → `403 APPROVAL_NOT_ASSIGNED`, decided → `409 APPROVAL_TASK_STATE`,
  keyed replay → recorded outcome); `GET /team/calendar` + `/team/
  balances` (`team:read` subtree — `scopeHoldsKey` +
  `scopeVisibleIds` like `/bff/v1/team`, never a re-derived subtree).
  **`capabilities.modules.leave` + `.approvals` → `true`** where
  `GET /capabilities` reads its map (`notifications` stays `false`,
  T8). db-business gains `listPendingWorkflowTasks` (override-axis
  enumeration), `listDelegatorsCoveredBy` (the reverse coverage read
  — delegate → covered delegators), `listApprovedLeaveRequestsInRange`
  (calendar), `listLeaveBalancesByEmployees` (team balances), and the
  draft-patch column set on the request update helper.
  `WorkflowSubjectBinding` gains `resolveSubjectSummary` (the inbox's
  subject payload — `leave.md` §7.1 → v0.8 ruling). `LeaveService`
  gains the own-bound ESS block: `listOwnBalances`/
  `listOwnRequests`/`getOwnRequest`/`updateDraftRequest`/
  `cancelOwnRequest`/`decideApproval`/`listTeamCalendar`/
  `listTeamBalances` + `leaveRequestSubject` (the binding's summary
  contribution); `listRequests`/`getRequest`/`cancelRequest`/
  `decideRequest` refactored into shareable legs. Spec
  `bff.integration.spec.ts` extended 4 tests on the real seam stack —
  the deny matrix proven e2e (foreign request id → 404; non-manager
  `/team/*` → `403 PERMISSION_DENIED`; unauthorized/outside-window
  decide → `403 APPROVAL_NOT_ASSIGNED`; decided task → `409
  APPROVAL_TASK_STATE`; `Idempotency-Key` replay on POST + decision;
  parked-pool visibility). Docs: `leave.md` → v0.8 (registry member
  + task-bound disclosure posture + inbox composition rulings);
  `13` → v0.6 (PATCH row); `phase-3-backlog` evidence.

- **P3-T6 — Leave sweeps + `consistency.check` assertions**
  (2026-11-29, prepared on `feature/p3-leave-sweeps` — uncommitted
  pending owner review; merge SHA fills at merge) — the four `leave.*`
  daily consumers ride the P2-T9 `{type → handler}` contract verbatim
  (SWEEP_DEFS rows, per-item tx granularity, `actorType 'system'` +
  NULL `actorId` audit posture): **`leave.accrual`** (§4.2
  delta-posting — policy-live-at-point × eligibility-at-point ×
  proration as exact rational quanta, ONE round half-up at posting,
  `sourcePolicyId` = the last point's window — mid-year succession
  never recomputes posted points), **`leave.carryover`** (§4.4 —
  settles every stored period `<` today's current lazily: `min(
  availableAtClose, carryoverCap)` posted `carriedOver`-marked with
  pending EXCLUDED, `carryoverCap NULL ⇒ 0`, stale `submitted`
  requests auto-cancel `reason 'period-rollover'` inside the
  per-pair tx), **`leave.carryover-expiry`** (§4.5 — FIFO residue
  `ΣcarriedOver − min(taken, ΣcarriedOver)` posts `LeaveAdjustment
  {−expired, 'carryover-expiry'}`; re-runs converge on the
  posted-marker magnitude — the spec caught and fixed a signed-Σ
  bug here), **`leave.presence`** (§8.4 — per-employee-tz coverage
  converge `active ↔ onLeave` exclusively through
  `updateEmployeeOnLeaveEdge`; `suspended`/`separated`/hour-unit
  untouched). **`consistency.check`** gains the domain lane beside
  the posture audit — leave.md §6.4's seven classes (materialization
  drift per column, overdraw, dangling refs, §8.4 mirror both
  directions, non-terminal request defects, §5.3 per-date cap,
  approval-binding drift) + employee-core §11's S3 set (mirror
  drift, dangling org refs, primary-flag violations, `hoursPerWeek
  ≈ ΣweeklyPattern` as WARNING-grade). **The S3 findings surface:**
  `business.consistency_findings` (migration 0073 — tenant-scoped,
  RLS + FORCE, erasure manifest + grant-coverage registered,
  `consistency:read` seeded permission) journaled by
  fingerprint-upsert + resolve-by-absence inside the scan's ONE tx,
  read via `GET /consistency/findings` (`ConsistencyService` +
  `ConsistencyRepository` + `hrm/consistency/`); findings land AND
  the digest still throws → `last_error`. **Boolean eligibility**
  — `isLeaveEligibleAt` extracted to `leave-queries.ts` (§3.3
  grammar normalized `lower(trim)`; `employment === undefined ⇒
  false`; absent grammar ⇒ eligible) — `assertEligible` now
  delegates, never forked. Spec
  `leave-sweeps.integration.spec.ts` 6/6 — real-runner
  `tickTenant` drives seeded accrual (monthly elapsed-points,
  perPeriod daily-proration, employmentType gate), carryover
  (cap binds + pending excluded + stale cancel + NULL cap),
  expiry FIFO, presence three-state, consistency drift→finding→
  `last_error`→resolve; every sweep double-run proven empty.

- **P3-T5 — LeaveRequest write paths + the §8.3 separation consumer**
  (2026-11-29, prepared on `feature/p3-leave-requests` — uncommitted
  pending owner review; merge SHA fills at merge) — the composition
  card: the P3-T3 ledger gates and the P3-T4 approval core meet
  inside `leave.md` §8.1's write spine. **`hrm/leave/LeaveService`
  write paths** — every transition is ONE tx: create-draft /
  `submit: true` direct-submit / `POST /:id/submit` / cancel
  (self vs `leave:write` admin-reason) / decide (the core's three
  §7.3 paths ARE the authorization — assignee, covering delegate,
  scope-covering `leave:approve`). Submit-leg gates verbatim:
  §5.2 `amount > 0` → §3.3 eligibility under the live policy window
  → §5.3 per-date day-equivalent overlap → §11 attachment presence →
  §5.4 leave-year span → balance lock + `assertSpendable`; then the
  frozen `amount` + `period` write, `recomputeLeaveBalance` Σ
  re-assert (never `+=`), `core.mint` SAME tx (a pending-instance
  race rolls the submit back), `leave.requested` (§12.1 verbatim —
  `taskId`/`assigneeEmployeeId` included), `leave.request.submitted`
  audit. The decide-tx `assertSpendable` re-check rolls the task
  decision back atomically on `LEAVE_INSUFFICIENT_BALANCE`. **The
  LEAVE binding** registers on `WorkflowCoreService.registerSubject`
  at `OnModuleInit` — `leaveRequest`/`leave.request`/`leave:approve`/
  `leaveApprovals`/`leave:read`, resolvers reading the request row +
  active employment's `managerId` — admin-filed requests mint on the
  employee's manager (filing is clerical). **§8.4's `onLeave` edge** —
  guarded `updateEmployeeOnLeaveEdge` (`from` in `WHERE`; suspended/
  separated take zero rows): approve covering today flips
  `active→onLeave` (`leave.onleave.started`), cancel re-evals
  (`leave.onleave.ended`), hour-unit never flips. **§8.3's consumer** —
  `registerHandler` on `employee.resigned`/`employee.terminated`:
  every open request takes the cancel spine in the dispatch tx
  (`reason 'separation'`, `actorType 'system'` audits); `deletedAt`
  does not cascade. **§11 attachments** — `documentUploadModule()`
  on `POST /leave/requests/attachments`; ref-not-serve at write;
  presence-gated at submit; clean-checked signed descriptor audited
  `leave.request.attachment-issued` (`DocumentService.driveFileScan`
  public + `fetchContent` back-resolves request-owned FileObjects).
  **F-LEAVE-3** shape-scoped replay: same key+shape → first mint,
  foreign → `409 LEAVE_IDEMPOTENCY_CONFLICT`. **New query file**
  `packages/db/business/src/leave-requests-queries.ts` (request
  reads/writes + §5.2/§5.3 day math) + `LEAVE_*` error vocabulary
  (`LEAVE_NOT_ELIGIBLE`/`LEAVE_OVERLAP`/`LEAVE_PERIOD_SPAN`/
  `LEAVE_SCHEDULE_MISSING`/`LEAVE_HALF_DAY_NOT_ALLOWED`/
  `LEAVE_ATTACHMENT_REQUIRED`/`LEAVE_REQUEST_STATE_INVALID`/
  `LEAVE_UNIT_MISMATCH`/`LEAVE_REQUEST_NOT_FOUND`). Spec
  `leave.integration.spec.ts` 54/54 — full §8.1 spine, F-LEAVE-2
  freeze under a mid-flight schedule edit, atomic decide rollback,
  every named deny code, halves edge-math, idempotent replay, §9.2
  axes, §8.4 edge both ways, §8.3's one-tx consumer. Rulings
  recorded in `leave.md` (→v0.4): no-live-policy ⇒ eligible;
  `scheduledHours` cap at submit; `409 LEAVE_REQUEST_STATE_INVALID`;
  direct-submit's double audit; draft-PATCH + capability flags ride
  T7.

- **P3-T4 — The approval core: `WorkflowInstance`/`WorkflowTask`**
  (2026-11-29, prepared on `feature/p3-workflow-core` — uncommitted
  pending owner review; merge SHA fills at merge) — the minimal
  domain-agnostic approval abstraction Phase 5 generalizes (`leave.md`
  §7, `06` §1's one-abstraction rule — no leave-bespoke approval
  machinery). **The subject registry — §7.1's "generic binding" made
  concrete** (recorded in `leave.md` §7.1, spec → v0.3): one
  code-level `WorkflowSubjectBinding` per `subjectType` carrying
  `{type, overridePermission, delegationScope, readPermission,
  resolveSubjectEmployeeId, resolveAssigneeEmployeeId}` — the
  registry holds the vocabulary, the core holds none (`registerSubject`
  — the `OutboxService.registerHandler` precedent; `clearSubjects` for
  specs). **`packages/db/business/src/workflow-queries.ts`** —
  vocabulary-free helpers: strict instance+task inserts (the
  `(tenant_id, subjectType, subjectId) WHERE pending` race → 23505 →
  `WORKFLOW_INSTANCE_PENDING` 409), `FOR UPDATE` on the instance (the
  decide/cancel serialization point), task reads incl. the
  task+instance join + the NULL-assignee parked pool, the grant-shaped
  decide update (decision columns only), the §7.1 derivation write,
  the cancel cascade, `findTaskByDecisionKey`. **`shared/workflows/` —
  the callable engine** (`WorkflowRepository` mirror +
  `WorkflowCoreService`; the element matrix denies `hrm → platform`,
  `shared/` is where every bucket's write tx reaches): `mint` =
  registry-resolved accountable approver → live-employee check →
  assignee or NULL-park + exactly ONE task `sequence=1,
  kind='approval'` (§7.2 — delegation resolves at decide-time, never
  mints retargeting); `decide` = the §7.3 three paths under the
  instance lock — assignee / covering delegate (`decidedBy` = the REAL
  user, audit `decidedAsDelegateOf`) / scope-covering override on the
  SUBJECT employee (audit `override: true`) — none →
  `APPROVAL_NOT_ASSIGNED` 403; reject-without-comment → 422;
  non-pending → `APPROVAL_TASK_STATE` 409; F-LEAVE-3 —
  `decision_idempotency_key` replay returns the recorded outcome
  `replayed: true` before state+authority (a lapsed delegation never
  turns a replay into a 403), foreign reuse → 409; same-tx §7.1
  derivation (rejected terminal / all-approved → approved /
  `completedAt`) + `workflow.task.decided` audit on the task row
  (the subject-row audit is the caller's composition, §12.3).
  `cancel` = both §8.1 rows — `pending → cancelled` AND
  `approved → cancelled` (withdrawal; decided tasks keep record,
  `previousStatus` audited) — `rejected`/`cancelled` immutable
  (`WORKFLOW_INSTANCE_STATE` 409). `listParked` = the scope-BOUNDED
  pool — NULL-assignee pending tasks whose resolved subject employee
  is covered by the actor's override bound (existence-disclosure — a
  bounded holder never learns of parked work outside its bound).
  **`platform/workflows/` — the thin module home** (`platform/access`
  pattern): `GET /workflow/instances/:id` (+tasks) — §10.1's
  inspection; the read gate is `requestedBy` own-record axis OR
  `readPermission` scope on the subject employee, else 404 (no flat
  decorator — the OR lives in the core). **Error vocabulary:**
  `WORKFLOW_INSTANCE_PENDING`/`WORKFLOW_INSTANCE_STATE`/
  `APPROVAL_NOT_ASSIGNED`/`APPROVAL_TASK_STATE`
  (`already-decided`/`not-pending`/`idempotency-key-foreign`)/
  `NOT_FOUND`. Coverage: `workflows.integration.spec.ts` 11/11 on a
  fresh migrated scratch DB — a NON-LEAVE `specRequest` stub subject
  proves the generic shape end-to-end; `06` §1 grep-verified zero
  leave imports/vocabulary in the workflow files.
- **P3-T3 — Ledger engine: entitlements, balances, adjustments**
  (2026-11-29, prepared on `feature/p3-leave-ledger` — uncommitted
  pending owner review; merge SHA fills at merge) — the leave
  module's materialized-balance machinery per `leave.md`
  §4.1/§4.6/§6.1–§6.3/§9.2/§10.1/§12. **Spine:** new
  `packages/db/business/src/leave-ledger.ts` —
  `ensureLeaveBalance` (insert-or-read on the
  `(tenant_id, employee_id, leave_type_id, period)` unique, then
  `SELECT … FOR UPDATE` — the row lock is the §6.3 serialization
  point) + `recomputeLeaveBalance` (each of `entitled`/`adjusted`/
  `taken`/`pending` SET from its Σ-source inside the write tx — the
  row is a projection, never a `+=`) + the §4.1 quanta/period helpers
  (integer quantum counts — day→0.5, hour→0.25; `leave.yearStart`
  TenantSetting → the period-start business-date) + §4.6
  `expiryUnpostedQuanta` verbatim (live-policy `carryoverExpiryMonths`
  past the boundary ⇒ the unposted residue stops counting toward
  spendable; self-converges once the sweep's `carryover-expiry`
  adjustment lands). **Routes (§10.1 verbatim):**
  `GET/POST /leave/entitlements`, `GET /leave/balances`,
  `GET/POST /leave/adjustments` — GETs scope-intersect
  `leave:read`/`team:read` coverage with own-record self reads (§9.2
  axes — no decorator); POSTs are `leave:write` + live-employee +
  live-type + aligned-period + on-quantum validation; `employeeId`
  required on all three GETs. **Same-tx or nothing:** domain row +
  balance recompute + outbox (`leave.entitlement.posted`/
  `leave.adjusted`, §12.1 payloads verbatim) + audit
  (`leave.entitlement.posted`/`leave.adjustment.created` with
  `newValues.balanceDelta` — the §12.1↔§12.3 namespace split is
  verbatim; the balance row is never separately audited) commit
  together. **`available` derived, never stored** — computed on read
  AND on write-gate evaluation, `expiryUnposted` in both; a negative
  adjustment driving it below zero needs `allowNegativeBalance` →
  else `422 LEAVE_INSUFFICIENT_BALANCE` (no admin bypass). Admin
  reason vocabulary `manual | correction`; `carryover-expiry` stays
  the sweep's word. Coverage: `leave.integration.spec.ts` 36/36 —
  exact-Σ columns, row-lock serialization, insert-or-read race,
  same-tx atomicity, the expiryUnposted boundary + self-convergence,
  the 422 gate both ways, admin/scoped/self deny matrix.
- **P3-T2 — LeaveType + LeavePolicy admin surfaces**
  (2026-11-29, prepared on `feature/p3-leave-admin` — uncommitted
  pending owner review; merge SHA fills at merge) — the leave module's
  first runtime surface on the P3-T1 schema: `GET/POST /leave/types`,
  `GET/PATCH /leave/types/:id`,
  `/leave/types/:id/{archive,restore,purge,unpurge}`,
  `DELETE /leave/types/:id` (leave.md §10.1 verbatim) +
  `GET/POST /leave/policies`, `GET/PATCH /leave/policies/:id`.
  **`hrm/leave/`** (controller/service/dto/errors, the `hrm/org`
  pattern — thin controllers on the §9.1 `leave:*` keys, canon
  envelope + cursor pagination + request IDs) + the shared-side
  **`shared/leave/leave.repository.ts`** mirror (the element matrix
  bars `hrm → db-business`); all admin query helpers landed in
  `leave-queries.ts` — no second vocabulary file.
  **Type lifecycle** rides the shared `visibility-ops` engine
  (reference profile — archive writes `deleted_at + active=false`,
  purge carries the reason, unpurge is sysadmin-role, hard-delete is
  the privilege OR-gate + the zero-reference check →
  `LEAVE_REFERENCED`, never the RESTRICT FK). **Code posture:**
  normalized server-side (`upper(btrim())`), reserved FOREVER —
  duplicate `code_normalized` → `LEAVE_TYPE_CODE_IN_USE` naming the
  holder's lifecycle state, incl. archived/purged; a raced create
  surfaces 23505 via the strict-insert leg, never a silent converge.
  **Frozen axes (the §2.2 ruling, recorded in `leave.md` v0.2):**
  `code` immutable after create (shape-boundary reject naming §10);
  `unit` PATCH-able only while unreferenced — the denomination point
  can't drift under live references. **§3.1 succession:** `POST
  /leave/policies` inside one tx under
  `pg_advisory_xact_lock(hashtext(tenant|type))` — the open-ended
  predecessor strictly before the new start closes at the new
  `effectiveFrom` (the `UPDATE(effective_to)` column grant's whole
  purpose); every other overlap → `LEAVE_POLICY_OVERLAP`; both sides
  audited (`closedByPolicyId`/`supersedesPolicyId`). **PATCH is the
  window-close only** — criteria/rate keys → `VALIDATION_FAILED`
  naming §3.1; live windows early-close, future-window ends reshape
  under non-overlap, closed windows are immutable history.
  **Eligibility (§3.3):** closed grammar — `legalEntityIds` resolve
  to live LegalEntity rows, `minTenureDays`/`employmentTypes` typed —
  malformed → per-field `VALIDATION_FAILED`. **§2.1's active-reference
  rule** blocks new references on inactive/archived types
  (`LEAVE_INACTIVE_REFERENCE`); `findActiveLeaveTypeById` is the
  recorded seam T3/T5 reuse. Spec: `leave.md` → v0.2 (two P3-T2
  rulings); `phase-3-backlog` → v0.4 (P3-T2 evidence). Coverage:
  `leave.integration.spec.ts` 23/23 DB-gated — full §10 transition
  matrix, held-lock serialization + cross-type non-queue proofs,
  concurrent-POST coherence, admin/manager/self deny matrix on every
  verb.
- **P3-T1 — Leave + workflow + notification schema foundation**
  (2026-11-28, prepared on `feature/p3-leave-schema` — uncommitted
  pending owner review; merge SHA fills at merge) — **Phase 3 opens**:
  migrations `0061`–`0071` land the eleven tenant-scoped tables
  (`leave_types`/`leave_policies`/`workflow_instances`/
  `workflow_tasks`/`leave_entitlements`/`leave_balances`/
  `leave_requests`/`leave_adjustments`/`notifications`/
  `notification_preferences`/`notification_templates`) — all
  `(tenant_id, id)` composite PKs, RLS + `FORCE`, §10 visibility
  layer, `active` only on `leave_types`. F-LEAVE-1…4 ride the
  migrations (`leave_types.unit`, `leave_requests.amount`, the
  idempotency partial uniques, spec §7.1 workflow column detail).
  FK postures per spec §14 verbatim (employee refs CASCADE;
  type/policy/attachment refs RESTRICT; `workflow_instance_id`
  RESTRICT; polymorphic `subject_id` value-ref — no FK); grants per
  §14 (append-only ledgers `SELECT,INSERT`; `UPDATE(effective_to)`
  column grant on `leave_policies`; status-only `UPDATE` sets) — all
  enumerated in `policy-coverage.json` `grantExceptions` incl. the
  attacl column baseline. **`ERASURE_MANIFEST` registers all eleven**
  (cond-12 stays discharged): new `via` kind `leave_request_subject`
  resolves the workflow instance's subject binding (the polymorphic
  `subjectId` can't carry the employee ref — bound ids are collected
  through the subject's `leave_requests` before their delete, the
  RESTRICT child-FK's unblock order); `subjectRelease` parks a
  manager's `workflow_tasks.assignee_employee_id`; the file-refs
  collector + shared-ref delete guard cover `leave_requests.
  attachment_file_object_id`. `purgeEmployeeData` releases the
  attachment ref (the whole leave set is runtime-grant-exempt — no
  DELETE privilege). **Seeds:** `leave:{read,write,approve,archive,
  restore,purge,hard-delete}` permission keys (tenant-admin +
  sysadmin all; manager unchanged); §2.1 starter types
  `ANNUAL`/`SICK`/`UNPAID` via `ensureLeaveType` on the forever-code
  unique (all-states — an archived starter stays archived);
  `leave.yearStart='01-01'` via new `ensureTenantSetting`
  (insert-if-absent — never clobbers a tenant-set value). Spec
  amendments: `03` → v1.11 (`LeaveType.unit`,
  `LeaveRequest.amount`/`idempotencyKey` in §6; the §7.1
  `WorkflowInstance`/`WorkflowTask` shape mirror in §7);
  `phase-3-backlog` → v0.3 (P3-T1 evidence + F-LEAVE rows → landed).
- **Pre-Phase-3 requirements review → D-P3-5 dispositions**
  (2026-11-28, `feature/p3-prereq-cards`) — three proposals reviewed
  before Phase-3 entry; rulings recorded in `phase-3-backlog` → v0.2
  (D-P3-5 + the D-P2-1 carry note + Phase-4 lookahead rows):
  `sign_in_email` stays with D-P2-1 (its recorded open remainder —
  discharge targeted early Phase 3, no standalone rename); the
  `addresses` model hardens (required locality/state/postal/country)
  with ISO-3166 countries + states as catalog-schema reference tables
  — localities/postal stay free-text (dataset-scale/licensed; format
  validation is `15` pack territory); `AddressLookupProvider` rides
  the sdk provider seam (Google Places ToS review prerequisite,
  Nominatim self-hostable, manual entry always); localized labels use
  the `02` i18n seam + `TenantSetting` overrides, not bespoke
  config; onboarding/offboarding is a **checklist primitive**
  distinct from the approval core — `checklists.md` authored in the
  Phase-3 tail (roadmap §3 + `spec/modules/README` rows added),
  build Phase 4; **expenses stays V2** (multi-level approval is the
  Phase-5 generalization — `06` §1 forbids a parallel sidecar).
- **P2-T14 — cond 12: scoped erasure (export + cascade delete + DEK
  shred)** (2026-11-28, prepared on `feature/p2-cond12-erasure` —
  `adr/0007` cond 12 discharged; merge SHA fills at merge) —
  **`ERASURE_MANIFEST`** (`packages/db/business/src/
  erasure-manifest.ts`): the one enumerated registry — all 45
  business + 11 catalog tables in FK-safe delete order with scope/
  mode/`selfNull`/`subject`/`subjectRelease` rules, or a recorded
  exemption (`platform_audit_logs`, the `tenants` tombstone); the
  schema-diff test fails on any unregistered table (P3 registers
  leave's `employeeId`-keyed set as it migrates). **Engine**
  (`erasure.ts`): owner/migration-tier scoped export + erase —
  `app_runtime` lawfully deletes only the runtime set; the
  append-only trio dies nowhere in the runtime tier by grant design
  (`audit_logs`: leave-append-only at subject scope, delete at
  tenant scope). Export decrypts `dek1.` columns under the tenant
  DEK into a single JSON bundle (file bytes base64+sha256, counts,
  ledger position); tenant erasure exports first, walks the
  manifest, shreds the DEK, deletes file bytes, and tombstones the
  tenant (`status='deleting'` + `deleted_at` — slug released).
  `dropTenantFixtures` now consumes the manifest (one ordering);
  `purgeEmployeeData` stays THE runtime-tier seam (leave §15 — both
  tiers read the one registry). **DEK lifecycle audit (B4 closed)** —
  `DEK_AUDIT` port → `CatalogDekAudit` writing `tenant.dek.ensure|
  shred|rewrap` `PlatformAuditLog` rows (chain-append core extracted
  to `platform-audit-entry.ts`). **Operator surface** —
  `apps/api/src/erase.ts` (`pnpm -F api erase export|subject|tenant`;
  `node dist/erase.js` in-image): `--confirm <slug>` on the
  destructive verbs, `--skip-export` an explicit acknowledgement,
  DSN chain `--dsn`→`ERASURE_DATABASE_URL`→`MIGRATION_DATABASE_URL`→
  repo `.env` (never the api's standing env — cond 3), stdout-only
  JSON report. The `tenant.erase.*` platform-audit row carries the
  collected `fileRefs` (`id`/`bucket`/`storageKey`) and is written
  before the byte sweep — the recovery handle for storage bytes
  orphaned by a mid-sweep crash (a re-driven erase re-collects zero
  refs once the rows are gone). **PR-60 review hardening** —
  `tombstoneTenant` quiesces the tenant (committed `deleting`) BEFORE
  the export so live writes can't slip a file between snapshot and
  delete; both walks carry a straggler sweep that aborts on rows
  landed mid-walk (an in-flight write racing the erase); subject
  erasure re-checks `employees.user_id` FOR UPDATE (a mid-walk relink
  keeps the account); subject file-refs delete only unreferenced
  `file_objects` rows (shared attachments survive, byte sweep
  reflects the deleted set); slug-ambiguous tenants refuse and `--id`
  binds by uuid; `supersedes_id` leaves `selfNull` (0056's CHECK
  rejects the NULL — the NO ACTION self-FK passes whole-set);
  destructive verbs refuse on export file failures; artifacts write
  `0o600` under `0o700` dirs; `purgeEmployeeData`'s comment records
  the dual-coverage seam honestly. Docs: `14` → v0.8 (§5 credential
  rule + terminal state + verbs incl. `--id`/docker `--out`, §6
  DEK/erasure audit rows); `03` → v1.10 (§11 the manifest + the two
  deletion tiers); `employee-core` →
  v0.9.3 (§11 the one-registry rule); both backlogs' cond-12 rows →
  discharged; **Phase 2's gate exits on this card's merge.**

- **P2-T13 — Gate closure: evidence, posture & docs** (2026-11-28,
  prepared on `feature/p2-evidence-posture` — review findings landed;
  merge SHA fills at merge) — repairs the evidence/posture trail from
  `docs/reviews/2026-11-28-full-codebase-review.md`: **dead proofs
  restored** — `shared/crypto/crypto.integration.spec.ts` composes the
  `SpecCryptoModule` shim so the three DEK tests (A↛B isolation,
  crypto-shred, audit redaction on real `dek1.` ciphertext) EXECUTE;
  `documents.spec.ts` calls
  `APIResponse.status()` (was comparing the method to a number).
  **Posture** — `migrate drift` now enumerates column-level privileges
  (`pg_attribute.attacl`); `policy-coverage.json`'s `grantExceptions`
  baselines the two legitimate grants (`lifecycle_events.applied_at`,
  `compensation_records.effective_to`); injected
  `GRANT UPDATE (…) ON audit_logs` fails drift (proven live).
  **Credential fix** — cookie-session responses omit `refreshToken` on
  `login`/`mfa.verify`/`refresh`/`invite.accept`/`password-reset`; the
  BFF/mobile body form survives as explicit `tokenTransport: "body"`
  opt-in; a present `mohr_refresh` cookie always wins. **Operator
  path** — `apps/api/src/invite.ts` (`pnpm -F api invite
  <invite|reset>` / `node dist/invite.js` in the image): mints
  invite/reset `user_tokens` rows + prints the accept-link — unblocks
  multi-user installs while the mailer stays deferred. **Docs
  reconciliation** — `00` §6 D14 → decided + D-P2-1/2 mirrored into §9;
  spec `13` rewritten to shipped truth (`/me` rowsets, `capabilities`,
  §4 token transports, §5 subset, §6 real mechanism); `14` §6 records
  the live `consistency.check` drift audit; `03` §9 records the
  own-read audit exemption; employee-core §8.4 records bounded-create
  semantics; compat `006–014` backfill Phase-2 shapes + expand
  migrations. **Latent fixes found proving the card** —
  `JobRunnerService`/`JobConsumersService` gained explicit
  `@Inject(ConfigService)` (tsx emits no `design:paramtypes`; the
  dev-workspace `provision`/`invite` boot injected `undefined`);
  `dropTenantFixtures` extended to the Phase-2 table set (probe rows
  leaked). Verification: api **440/440**, db-business **26/26**,
  e2e **19/19** on rebuilt images, compat **14/14**, drift-injection
  PASS — per-lane evidence in the card's block.

- **Phase-2 closure cards seeded from the full-codebase review**
  (2026-11-28, `feature/p2-gate-closure`) —
  `docs/reviews/2026-11-28-full-codebase-review.md` landed (the cloud
  review of `development` @ `5a80983`, Phase 0+1+2, migrations
  0001→0060 — verdict: the gate does not close on shipped evidence)
  + the finding→disposition table in `phase-2-backlog.md`, and two
  cards ahead of P3-T1: **P2-T13** (evidence, posture & docs — the
  dead `crypto.integration.spec.ts` DEK proof, the `status()` e2e
  fix, column-grant posture enumeration + `grantExceptions` baselined,
  cookie-flow refresh-token omitted from the body, the `invite.js`
  operator path, D14 `provisional → decided`, `13`/`14`/`00`
  reconciled to shipped truth, compat backfill, the nits batch) and
  **P2-T14** (`adr/0007` cond 12 — scoped export + cascade delete +
  DEK shred operator path, `PlatformAuditLog` on DEK lifecycle ops,
  before leave's `employeeId`-keyed tables land). Phase-3 backlog:
  cond-12 row names P2-T14; P3-T6's acceptance carries employee-core
  §11's data assertions + a findings surface (review S3).

- **P2-T12 — `docs/spec/modules/leave.md` authored (the Phase-3 gate —
  closes Phase 2)** (2026-11-28, landed —
  PR #57 @ `5a80983`) — the normative Phase-3 module spec per the
  roadmap §3 spec-one-phase-ahead rule (the P1-T13 mandate that
  produced `employee-core.md`). 17 sections, MUST/SHOULD normative
  voice, `[DECIDED]` markers on every resolution the roadmap row
  named: **LeaveType** — system-seeded `ANNUAL`/`SICK`/`UNPAID` +
  tenant-authored, `code_normalized` reserved forever, per-type `unit`
  denomination (§2); **LeavePolicy** — effective-dated versioning on
  the comp-record precedent (window-close PATCH, live-window fields
  immutable), `accrualFrequency ∈ none|monthly|yearly|perPeriod`
  anchor semantics, `eligibility` JSONB grammar
  (legalEntityIds/minTenureDays/employmentTypes) (§3); **the math** —
  integer quantum-count arithmetic (0.5d/0.25h, no floats),
  delta-posting idempotent accrual, `none|daily|completed-months`
  proration on point grants, carryover cap + FIFO + expiry-residue
  semantics, `period` = `leave.yearStart` boundary (§4);
  **day-counting** — `weeklyPattern` + holidays from the employee's
  org placement (`LEAVE_SCHEDULE_MISSING` recorded, no invented
  default), per-date charge-cap overlap rule, period-boundary
  rejection (§5); **the ledger** — `entitled/taken/pending/adjusted`
  materialization table, one-tx write spine (row + balance + workflow
  + outbox + audit), `FOR UPDATE` serialization, `consistency.check`
  drift assertions enumerated (§6); **the approval core** — minimal
  `WorkflowInstance`/`WorkflowTask` shapes defined column-by-column in
  `platform/workflows/` (domain-agnostic binding — `06` §1's
  same-abstraction constraint), one linear manager task, resolution
  via `managerId` → `resolveCoverage` delegates → `leave:approve`
  parked pool, the Phase-5 boundary an explicit NOT-built table (§7);
  **lifecycle** — five-state machine with per-transition write spines,
  separation cascade on `employee.resigned|terminated`, `active ↔
  onLeave` = causal-tx edge writes + `leave.presence` reconciler
  (suspended/separated guarded, hour-unit never flips) (§8);
  **permissions** — `leave:{read,write,approve,archive,restore,purge,
  hard-delete}`, self reads+submits own, manager approves via task
  assignment + `team:read` (§9); **surfaces** — `13` §1 rows verbatim
  with per-endpoint server semantics + capability flips + the full
  error-code vocabulary (§10); **attachments** — the shared upload
  engine + clean-gated issuance (§11); **events/notifications/audit**
  — `leave.*` outbox types, in-app derivation table (`06` §2/§4),
  audit vocabulary incl. `workflow.task.decided` + delegate/override
  attribution (§12); **jobs** — four `leave.*` sweeps on the existing
  runner (§13); **migration shaping** — FK/grant/unique postures per
  table (§14). **Findings, not forks** — four additive `03` §6/§7
  amendments recorded in spec §17 (F-LEAVE-1 `leave_types.unit`,
  F-LEAVE-2 `leave_requests.amount`, F-LEAVE-3 idempotency columns,
  F-LEAVE-4 workflow-shape detail) each with a recorded fallback.
  `spec/modules/README` row flipped `scheduled → authored`;
  `docs/roadmap/phase-3-backlog.md` seeded — ten cards P3-T1…T10
  (schema → config surfaces → ledger → approval core → requests →
  sweeps → ESS → notifications → web UI → `config-engine.md` gate) +
  inherited-gate carries + D-P3-1…4 + the Phase-3 exit gate. Docs-only
  — no code changes.

- **P2-T11 — ESS surface: the `13` §1 Phase-2 subset on real employee
  data** (2026-11-28, landed —
  PR #56 @ `899df17`) — `BffModule` fills its D13 shell: `EssController` +
  `EssMeController` mount embedded inside the api under `/bff/v1/`
  (**D13 discharged** — embedded confirmed, no separate deployable),
  riding the cookie-session web auth surface (`13` §4; the OIDC token
  flow is a later card and `AuthPrincipal`/`loadPrincipal` stay
  transport-agnostic for it). **Surface:** `GET /capabilities`
  advertises exactly the shipped subset — `me`/`profile`/`documents`/
  `directory`/`team` true, leave/attendance/schedule/approvals/
  payslips/notifications/`ask` present-but-false, plus the tenant's
  entitlement `features` snapshot + upload/page `limits`
  (authenticated — the payload is tenant-scoped; recorded decision);
  `GET /me` resolves the §2.1 `userId` link chain (unlinked →
  `employee: null`, never an error); `GET /me/profile` is the
  own-record composite — employee DTO + addresses + contacts +
  dependants + compensation + MASKED bank + tax identifiers, every
  section re-gated through the §8.3 self column (notes structurally
  absent — the self cell is `never`); `PATCH /me/profile` writes
  §10's Phase-2 carve-out ONLY (`preferredName`/`phone` via
  `EmployeeService.SELF_WRITE_FIELDS` — any other key answers a
  per-field `VALIDATION_FAILED` 422, never a silent drop; grouped
  self-writes ride Phase-3's approval-gated PATCH); own
  `emergency-contacts`/`dependants` CRUD through `RowsetService`'s
  new self axis (`assertSelfWritable` + `*Own` variants sharing the
  holder impls — another employee's row id 404s); `GET /documents`
  lists the caller's own non-sensitive docs (the `sensitive` filter
  is IN THE QUERY — a withheld row never eats the page); `POST
  /documents` gates `documentType.employeeSubmittable` → 422
  `DOCUMENT_TYPE_NOT_SUBMITTABLE` + stored-bytes drop, forces
  `sensitive: false`, and honors §5's `Idempotency-Key` — migration
  `0059` adds `employee_documents.idempotency_key` (partial
  `UNIQUE(tenant_id, idempotency_key)`), a raced resubmit replays the
  FIRST mint's document instead of a 409 (the admin upload route
  reads the same header); `GET /documents/{id}/content` mints the §9
  signed descriptor — another employee's id 404s before any group
  gate, an own SENSITIVE doc 403s on `download:non-sensitive`; `GET
  /directory` is the tenant's LIVE employee set (separated excluded)
  projected through §8.3's directory allowlist — the joined read
  carries no grouped columns, so a leak is impossible by construction;
  `GET /team` answers the `team:read` subtree via the existing
  `ScopeResolver` mechanics — a holder with an empty subtree pages
  empty, a non-holder 403s (recorded non-manager shape). **New
  seams:** `packages/contracts/src/ess.ts` (`ESS_CONTRACT_VERSION = 1`
  + the capabilities/me/directory wire shapes — versioned like `13`);
  `shared/documents/upload-module.ts` `documentUploadModule()` — the
  multer registration extracted so BFF and HRM mount the identical
  engine + limits; `EmployeeService.selfProfile`/`updateSelfProfile`
  (the PATCH's write tail extracted to `writeEmployeeFields` — admin
  and self share diff → row + outbox + audit), `directory`/`team` on
  the new `listDirectoryEntries` joined read; `employeeNotLinked`
  404 + `documentTypeNotSubmittable` 422 error helpers; `EmployeeDto`
  is now a `type` alias (the implicit index signature the
  `Record<string, unknown>` wire needs). **Recorded decisions**
  (backlog evidence): authenticated capabilities; grouped-PATCH deny
  shape = 422 per-field; directory scope = tenant-wide live set;
  non-manager `/team` = 403; `/bff/v1/` is the FIRST-PARTY `13`
  namespace only (third-party consumers get their own surface when
  that card lands — D-P2-2 note). `bff.integration.spec.ts` — 7
  DB-gated cases covering the full acceptance list on the real seam
  stack + the spec-local INSTREAM fake (authored; DB env absent
  locally, runs in CI's integration lane). Review pass (2026-11-28):
  the idempotent replay is now context-bound — the lookup filters
  live rows and the service checks `employeeId` on the first mint,
  so a key consumed by another employee's upload (or a tombstoned
  mint) answers 409 `DOCUMENT_IDEMPOTENCY_CONFLICT` instead of
  replaying the foreign document into the wrong session. Review
  pass 2 (2026-11-28): `upload`/`list` take `employeeId: string |
  "self"` — the linked employee resolves INSIDE the gate tx (one
  authoritative scope snapshot for gate + row), so `uploadOwn`/
  `listOwn` collapse to thin delegates with no advisory
  pre-resolve tx. Devin-Review pass (2026-11-28, PR #56 — 9
  comments, 6 fixed/3 replied): migration `0060` adds
  `idempotency_key` to `emergency_contacts` + `employee_dependants`
  (partial unique; retry replays the first mint — no duplicate
  rows); `documentContent` rides `issueDownloadOwn` (ownership
  gated under the doc lock BEFORE grant checks — platform
  `documents:download` no longer mints coworker links on the self
  route); the idempotent replay re-applies the sensitive read gate
  at replay time (a doc flipped sensitive mid-flight is withheld);
  `assertSelfWritable`/`updateSelfProfile`/`upload`'s self branch
  re-check `employee.userId === actor.userId` under the FOR UPDATE
  lock (unlink race closed); `listDirectoryEntries` selects a slim
  column subset (grouped columns never fetched); cursors validate
  as UUIDs at the DTO. Replied no-change: bootContext seam posture
  (matches every gated suite), bank-mask `via` resolution
  (authorized, not a leak), upload rate-limit (platform-level
  concern, recorded). Devin-Review pass 2 (2026-11-28, PR #56):
  the keyed contact/dependant replay moved to check-BEFORE-insert
  under `assertSelfWritable`'s employee-row lock — a PostgreSQL
  unique violation aborts the transaction, so the in-tx replay
  lookup could never have run (retries 500'd); the unique catch
  keeps only the one-primary conflict mapping (a different key on
  a second primary now answers `CONTACT_PRIMARY_CONFLICT` 409,
  spec-asserted).

- **P2-T10 — Sensitive records: compensation + bank accounts + tax
  identifiers** (2026-11-28, landed —
  PR #55 @ `70823c5`) — the DEK layer's first consumers (adr/0007
  cond-10's hard order satisfied: `TenantDekService.encryptField`/
  `decryptField` from P2-T4 is the only path plaintext takes).
  **Tables (migrations `0056`–`0058`):**
  `business.compensation_records` (append-only per §2.3 — `SELECT,
  INSERT` on `app_runtime` + the single recorded column-grant seam
  `UPDATE(effective_to)`, mirroring `0055`'s `applied_at` precedent;
  `supersedes_id` names the row a `correction` replaces — written at
  INSERT on the new row, `supersededBy` derived at read),
  `business.bank_accounts` (+ `account_number_last4` plaintext display
  column — the `financial` self-axis `read:masked` never decrypts;
  partial `UNIQUE(tenant_id, employee_id) WHERE is_primary`, the
  `emergency_contacts` precedent — raced primaries floor to 409),
  `business.tax_identifiers`
  (`UNIQUE(tenant_id, employee_id, country, type)` → 409). All:
  `(tenant_id,id)` PKs, composite FKs to `employees` CASCADE (§10's
  valueless-child rule), RLS+FORCE + tenant-isolation policy,
  `policy-coverage.json` rows (`compensation_records` enters
  `grantExceptions` with the append-only reason recorded).
  **Encryption seam:** `SensitiveRepository` (tx-parameterized, the
  rowset precedent) writes `accountNumber`/`routingCode`/`value`
  through `TenantDekService` only — `dek1.` envelopes at the row level,
  plaintext exists only inside `SensitiveService`; AAD binds
  {tenant,field} so a bank ciphertext can't open under the tax column's
  context (proven on real rows). **§8.3 gates:** reads run the parent
  `assertRowReadable` (404 on an uncovered row) → `scopeGroupRead`
  (403 on a covered row with a group miss); writes run
  `assertRowWritable` + `scopeGroupWrite`. The self axis gets the
  masked bank projection (`••••`+last4 — a readable row, never a 403)
  and plain comp/tax reads. Admin DELETE on bank/tax only — comp has
  no update or delete route. **Invariants:** comp windows never overlap
  — a succession write closes the open-ended predecessor in the same
  tx under a per-employee advisory lock; a residual overlap → 409
  `COMPENSATION_OVERLAP`; a `correction` must name a live row on the
  same employee → 422. Primary-bank swap demotes-then-promotes in one
  tx. **Audit:** writes carry `[REDACTED]` markers for every encrypted
  column AND `amountMinor` (§11's grouped-values rule); a non-owner
  read of any surface audits `employee.<surface>.read`, the owner's
  doesn't; no ciphertext/plaintext in any audit row, DTO, or log.
  **§3.2 promotion seam:** `lifecycleEventBody`'s `promotion` variant
  gained a `compensation` block (13 §5 money shape) — `planEvent`
  mints the record id + stores `changes.compensation.to` +
  `compensationRecordId` in the payload (the pending-apply sweep's
  durable input), `apply` writes the record through
  `applyCompensationWrite` in the SAME tx (a colliding window fails
  the whole event loudly); the returned event payload strips both
  comp keys for readers without `compensation:read` on the row.
  `purgeEmployeeData` covers all three tables. `employee-core` → 0.9
  (§2.3 landed mechanics + delete posture + §3.2 payload shape),
  `03` → 1.8 (§5 column lists: `supersedesId`, `accountNumberLast4`).

- **P2-T9 — Tenant-scoped job runner + the §7 CSV employee import**
  (2026-11-27, `feature/p2-jobs-import`, PR #54 in review) —
  adr/0007 cond-11's acceptance card: the first
  background-job surface, so the runner contract itself ships here.
  **Tables (migrations `0052`–`0055`):** `business.scheduled_jobs`
  + `business.import_jobs` per `03` §8 — `(tenant_id,id)` PKs,
  RLS+FORCE, `policy-coverage.json` rows; `import_jobs` carries a
  partial `UNIQUE(tenant_id) WHERE status IN
  ('staged','validating','importing')` — §7.4's one-active-import
  floor, raced inserts floor to 409 `IMPORT_ACTIVE_EXISTS`;
  `file_objects.quarantined_at` (the `07` §8 30-day purge's age
  basis AND durable done-marker — NULL post-purge, row survives
  for audit); a narrow `GRANT UPDATE(applied_at)` on
  `lifecycle_events` — the P2-T6-recorded pending-apply seam
  (column-level grants are invisible to the `relacl` drift audit
  by design — no coverage change). **Runner contract
  (`shared/jobs/`):** `JobRunnerService` — in-process interval
  driver (the compose api IS the Phase-2 scheduler; a second
  replica claiming concurrently is safe via `FOR UPDATE SKIP
  LOCKED` per the `drainPending` precedent). Per tenant per tick:
  reclaim stale `running` rows past `JOBS_STALE_SECONDS` → ensure
  the five sweep rows idempotently (`SWEEP_DEFS` — interval-driven
  rows, `run_at` computed off `last_run_at`) → claim due jobs →
  run each handler inside `withTenant(payload.tenant_id)`
  re-established AT CLAIM — the payload is the job's only tenant
  pointer and EVERY handler data access rides that context. A
  payload whose `tenant_id` disagrees with the row's fails closed
  (the fictional-collision guard — malformed payloads are `failed`,
  never retried). Bookkeeping mirrors outbox discipline:
  `attempts+1`/`last_error`/backoff reschedule, terminal `failed`
  at `JOBS_MAX_ATTEMPTS`, `ctx.heartbeat()` refreshes `locked_at`
  for long handlers. **The `{type → handler}` registry**
  (`JobConsumersService`) — sweeps and import are consumers, never
  bespoke runners: `lifecycle.apply-pending` (§3.3 — due pending
  events apply through the EXISTING `planEvent`/apply machinery,
  per-event failure lands `last_error` and retries only the still-
  due rows), `document.expiring` (§5.2/`06` §4 — emits outbox
  events inside each configured lead point, dedup = the outbox
  table itself — emit-once per `(document, leadDays)`),
  `file.quarantine-purge` (`07` §8 — storage OBJECT hard-deletes
  past 30 days via `StorageProvider.delete`, `quarantinedAt` NULL
  marks done, status stays `quarantined` for audit),
  `consistency.check` (§11 — `PostureAuditService` runs the
  drift/posture audit through the runtime connection —
  `diffPosture` extracted from the migrate lane; findings throw →
  `last_error`, never silent), `outbox.drain` (the crash-recovery
  net — commit-time drain misses ride the 60 s catch-up).
  **§7 import surface:** `POST /imports/employees` stages
  (FileObject + import_jobs row + `import.validate` job in ONE tx
  via `DocumentService.stageImportFile` — the AV scan drives
  post-commit, bytes never parse before `clean`;
  `ensureFileScanned` re-drives the fail-queued posture at
  validate); the validate handler parses RFC-4180/UTF-8-BOM,
  normalizes headers onto the FIXED `§7.2` registry (case/
  whitespace/`_`/`-`-insensitive; identity-group columns gate on
  the actor's `identity:write` AT `validating`; §2.3 sensitive
  columns exist nowhere in the registry; unknowns warn
  `column-ignored`), resolves anchors employeeNumber-normalized-
  then-workEmail + org refs code-then-name among live rows
  (unresolvable = row error, never auto-create), and lands the
  full dry-run `preview` + `rowErrors` on `validating` — ZERO
  writes. `POST :id/confirm` flips `importing` + enqueues
  `import.execute`: per-row atomic commits through
  `EmployeeService.hire`/`applyImportUpdate` (empty cell never
  clears — absent keys only; `from===to` diffs land `rowsSkipped`;
  `sendInvite` mints `User('invited')` + `UserToken` +
  `employee.user_id` bind inside the row tx via
  `issueImportInvite`; `employee.hired` outbox per insert);
  file/infra failures only ever land `failed`. §7.4 caps bind at
  stage (10 MB) + validate (5,000 rows) + the partial unique.
  **Supporting seams:** `AuthRepository.principalForUserTx`
  (the job-side principal — permissions + roles + folded
  `user_roles` grant descriptors re-derived live at execute, so a
  grant revoked between stage and execute binds); `TENANT_DIRECTORY.
  listActiveTenants` (the claim enumeration — active tenants only);
  `hire` accepts `{sendInvite, homeAddress}` and
  `applyImportUpdate` returns `{changed}` (`employee:import`-scoped
  — the seeded key IS the row-write grant). **Endpoints:** stage/
  confirm/list/get under `employee:import`. **Evidence (DB-gated,
  fresh migrated scratch DB):** `job-runner.integration.spec.ts`
  — the cond-11 acceptance gate: tenant-A probe reading tenant-B's
  employee sees `undefined` (same row resolves under its own
  tenant), tampered `payload.tenant_id` fails closed un-run,
  retry/backoff/cap bookkeeping + sweep-ensure idempotence;
  `import.integration.spec.ts` — real CSV through the full
  pipeline: dry-run preview with zero writes, per-row summary
  (9 rows → 2 inserted + 1 updated + 6 skipped),
  `conflicting-keys`/`duplicate-in-file`/`anchor-missing`/
  `unresolvable-ref`/`required-empty` all reported not rolled
  back, `employee.hired` per insert, invited users + tokens
  bound, `address.*` home upsert, 409 on second active stage;
  `csv.spec.ts` — 11 pure-unit cases (RFC-4180 quoting, BOM,
  file-level rejects, registry normalization, strict coercions);
  migration lane PASS (coverage — both tables RLS+FORCE+policy;
  isolation; drift).

- **P2-T8 — Field-group permissions live + the employee row set**
  (2026-11-26) — two coupled halves: the `03` §9 field-group model
  becomes the system-wide rule AND the employee-core §6 row set lands
  the data it scopes (landed — PR #53 @ `c504cf1`). Six business-schema tables via migrations
  `0045`–`0050` — `employee_notes` (author + body, `notes` group),
  `emergency_contacts` (partial `UNIQUE(tenant_id,employee_id)
  WHERE is_primary` — one primary, insert AND promote conflict
  409s), `employee_dependants` (`coversFrom`/`coversTo` window
  CHECK + merged-window 422 on partial patches),
  `employee_skills` (level vocab CHECK), `employee_qualifications`
  (+ attachment FileObject ref), `delegations` (`scope` enum incl.
  `all`, `fromDate`/`toDate`, `revokedAt`, `actorId` audit
  attribution) — `(tenant_id,id)` PKs, composite CASCADE FKs to the
  parent employee (valueless-without-parent children die with the
  row, `addresses` precedent — NO lifecycle columns), RLS+FORCE,
  `policy-coverage.json`. **Scope dimension (`03` §3 consumed):**
  `AuthPrincipal.scope.grants` carries `ScopedGrant[]` — role key +
  permission keys + `scopeDepartmentId|scopeLocationId|
  scopeManagerId` bounds loaded from real `user_roles` rows via
  `listScopedUserGrants`; `assignUserRole` accepts the bounds.
  `ScopeResolver` expands grants inside the caller's tenant tx —
  each bound = one indexed read, bounds INTERSECT into one set,
  unbounded = "all"; `team:read`'s set is the subtree rooted at
  `scopeManagerId` else the actor's OWN linked employee
  (`listSubtreeEmployeeIds` bounded recursive CTE, roots cached per
  resolve) — never baked into the guard. `scopeCovers`/
  `scopeVisibleIds`/`scopeGroupRead|Write|Download` are pure set
  algebra over the resolved scope: row-miss = 404, group-miss =
  403, self axis = `ownEmployeeId`. **Field-group mechanism
  (`field-groups.ts`):** `FIELD_GROUP_KEYS` registry + `GRANT_MATRIX`
  — §8.3 encoded as testable data (admin/manager/self ×
  base/org/compensation/financial/identity/documents/notes);
  `omitFields`/`selfGroupRead`/`selfGroupDownload`/`assertGroupWrite`
  the one mechanism every group-gated surface rides — employee DTO,
  the six §6 entities, documents. Omit-on-read (never 403 the row),
  deny-on-write (`PERMISSION_DENIED`), `team:read` widens rows never
  fields. **§6 entities:** EmployeeNote rides `notes:*`; contacts/
  dependants/skills/qualifications ride `employee:*`; delegation =
  coverage never a grant — `delegator→delegate` + window + scope,
  app-enforced non-overlap per delegator (`findOverlappingDelegation`
  + `acquireDelegationLock` in-tx), expiry date-driven (expired/
  revoked rows never resolve — `resolveCoverage` returns DISTINCT
  delegates, `all` covers every scope), zero `user_roles` writes,
  `actorId` stays the real user. **Seed:** `manager` role (`team:read`
  + `org:read` — exactly the matrix's manager column) via the
  seed-refresh path. **Endpoints:** employee-scoped CRUD under
  `/employees/:id/{notes,contacts,dependants,skills,qualifications,
  delegations}` + `POST /delegations/:id/revoke` + coverage
  resolution; documents surface scope-gated (`list`/`get`/`upload`/
  `update`/`issueDownload` resolve scope in-tx — self reads own
  non-sensitive, holders read covered rows, non-owner sensitive
  audit retained). **Evidence:** DB-gated spec **15/15** on a fresh
  migrated database — §8.3 matrix row-by-row (real seeded `manager`
  role = `{team:read, org:read}` exactly, every matrix surface key a
  real seeded permission, manager subtree + no-group-fields + write
  deny, self column incl. sensitive-doc withholding + notes-never),
  scope_* end-to-end through `loadPrincipal` (a real scoped
  `user_roles` row → bounded principal → `scopeDepartmentId` bounds
  `employee:read`, `scopeManagerId` roots the subtree at the BOUND
  manager not the actor), field-group bypass (omit-on-read +
  deny-on-write + notes whole-resource gate), §6 invariants (second
  primary 409 insert + promote, inverted dependant window 422
  create + merged patch, delegation overlap 409 + expired/revoked
  inert + DISTINCT coverage + never a grant), §6 sub-resources
  inherit parent scope.

- **P2-T8 catalog retrofit — tenant-catalog pattern for skills +
  qualification types** (2026-11-26, same branch — landed PR #53) —
  design-review ruling replacing P2-T8's free-text
  `employee_skills.name` / `employee_qualifications.title` typing:
  every curatable string-domain gets a per-tenant catalog —
  `name_normalized` unique on LIVE rows + `is_default` suggestion
  flag + `merged_*_id` redirect tombstone + §10 reference profile.
  `business.skills` + `business.qualification_types` land by
  AMENDING `0048`/`0049` in place (clean schema history; ledger
  hashes change). `name_normalized` = generated
  `lower(trim(collapse-ws(punct→space)))` — a search key NOT a
  §10-reserved code (the partial live-only unique is deliberate);
  `category` is nullable free text on `skills` only;
  `qualification_types` seeds the starter vocab
  (BSc|MSc|PhD|MBA|Professional Qualification|Higher Diploma|
  Diploma|Certificate, `is_default=true`, system `createdBy`) at
  tenant provisioning; `skills` starts EMPTY. `employee_skills`
  reshapes to `skill_id` NOT NULL composite RESTRICT FK +
  `UNIQUE(tenant_id,employee_id,skill_id)` — collision-free merge
  target rule; `employee_qualifications` gains
  `qualification_type_id` RESTRICT (`title` STAYS free text —
  type = the class `BSc`, title = the specific `Computer
  Science`; same-type quals co-exist, merge repoint is
  collision-free). **Reuse-on-write** (`shared/catalog/`):
  normalize → live exact → fuzzy candidates → else insert
  `is_default=false` (`createdBy` = caller); one-hop redirect —
  an archived-merged match attaches the target, archived-without-
  merge re-creates fresh; `ON CONFLICT` returns the same row on
  race. Fuzzy = app-side bigram-Dice (no `pg_trgm` on the shared
  schema). **Merge tx order is fixed** — repoint references → set
  tombstone → archive source (RESTRICT makes any other order fail
  loudly); employee-skill collisions dedupe target-wins
  `max(level, years)`; merge-into-archived FORBIDDEN (one-hop
  pointer); promote/demote flip suggestion visibility only —
  `is_default` is NEVER an approval gate (three states only:
  live-default suggested | live-non-default usable | archived).
  **Lifecycle:** catalogs ride `lifecycleOps` reference profile +
  the new `archiveRequiresZeroReferences` descriptor flag — a
  referenced catalog row must merge-first (tightens §10's
  "references stay valid" default for catalogs; restore of a
  name-reclaimed row is a domain 409, never a raw 23505).
  **Permissions:** `skills:*` + `qualification-types:*`
  (read|write|archive|restore|purge|hard-delete) seeded;
  employee-facing add rides `employee:write` (§8.3 base surface).
  REST: `GET|POST /skills`, `GET|POST /qualification-types`,
  `PATCH`, `POST :id/merge|promote|demote` + §10 transitions.
  `employee-core` §6 records the catalog pattern as the V2 rule;
  `03` v1.5 §5 gains the catalog shapes.

- **P2-T8 scope-group extension — named scope collections**
  (2026-11-26, owner design-review ruling, same branch
  `feature/p2-field-groups` — landed PR #53) — `user_roles` gains
  a fourth bound `scope_group_id` → `scope_groups`: one grant
  row now binds a maintained set of departments/locations
  (20 offices = one row; office #21 lands via a member insert,
  zero `user_roles` writes). New tables via migration `0051`
  (committed numbering untouched): `scope_groups` (name +
  GENERATED `name_normalized` — the catalog normalization —
  + `description` + §10 reference profile + live-only partial
  name unique) and `scope_group_members` (one bound per row,
  `department_id XOR location_id` CHECK, composite RESTRICT
  FKs to group + org nodes, per-bound partial uniques);
  `user_roles` gains the column + RESTRICT FK and the scope-
  unique gains `scope_group_id` (NULLS NOT DISTINCT).
  `ScopeResolver` expands the group LIVE — member bounds →
  `listEmployeeIdsByDepartment`/`…Location` UNIONed into one
  bound set, memoized per resolve, then intersected with the
  row's other bounds (within-grant intersect / across-grant
  union unchanged; NULL-bound still swallows to "all").
  Recorded ruling: member = node-only (no subtree expansion —
  deferred "subtree groups" flag). Admin surface under
  `platform/access/` (`/scope-groups` + `/:id/members`): CRUD
  + member add (live-node validated, idempotent) + remove;
  §10 reference profile — archive gated on `user_roles` ONLY
  (new `archiveReferences` descriptor slot; members are the
  group's own content), hard-delete gated on both; restore-
  after-reclaim → domain 409. `scope-groups:*` six-verb keys
  seeded, tenant-admin holds all; org `references:` counts
  `scopeGroupMember` bounds; `assignUserRole` accepts
  `scopeGroupId`. DB-gated spec 8/8 — live widen/narrow
  through the real `loadPrincipal` path, intersect/union,
  NULL-swallow, node-only, RESTRICT + lifecycle gates.
  `03` §3 → v1.6 (4th column + both table shapes);
  `employee-core` §8 → v0.7 (§8.4 records the model).
  Review-pass fixes: `active=false` now SUSPENDS a bound
  group — `listScopeGroupMemberBounds` joins the group row
  (`active AND deleted_at IS NULL`) so deactivation expands
  to zero bounds (narrows to nobody, never widens);
  delegation rejects dead parties (`deletedAt`/`purgedAt`
  checks both sides — archived delegator 409, archived
  delegate 422); qualification `attachmentFileObjectId`
  validates the FileObject exists (domain 422, never a raw
  23503); the suggestion ranker score-filters `default` +
  `redirect` buckets once `q` is typed (non-matching rows
  no longer flood the did-you-mean list) and `canCreateNew`
  is false on an empty query; `employee-core` §8.2 records
  that group keys never grant row visibility alone
  (`documents:read`-only 404s the parent — spec-proven).
  Devin-Review pass (2026-11-27): migration `0051` is now
  EXPAND-ONLY — the six-column `user_roles` unique STAYS as
  the N−1 upsert arbiter alongside the new seven-column key
  (ON CONFLICT infers by exact column match; the old shape
  replayed via `compat/005-user-roles.sql`), contract step
  deferred until old writers retire — window constraint:
  one (user, role, dept, loc, mgr) key admits at most ONE
  group binding; merge now repoints inbound `merged_*_id`
  tombstones before archiving the source (chained merges no
  longer strand aliases on an archived intermediate) and
  aliases count as references — an aliased merge target must
  merge-first for archive AND hard-delete (never a raw
  23503); `resolveCatalogRow` re-validates the resolved row
  FOR UPDATE (merge/archive lock) and redirects when it
  archived mid-wait — employee writes can't attach a row a
  concurrent merge retired; delegation rejects `separated`
  parties on BOTH sides (domain status, not just
  `deletedAt`); the seed refresh skips starter
  qualification types whose archived-merged tombstone still
  resolves live (a merged default name is a redirect, not
  free namespace); `canCreateNew` is false when the typed
  name matches a live redirect (the write path would attach
  the target, never create); document `list` pushes the
  self column's `excludeSensitive` into the query (a
  withheld row can't consume the lookahead and strand the
  cursor); `issueDownload` runs `assertRowReadable` first
  (a `documents:download` grant never substitutes for row
  visibility — same rule as `documents:read`) AND
  re-authorizes under the doc row lock at mint (a
  sensitivity flip mid-issuance can no longer sneak a
  self-service URL through); doc hard-delete counts
  qualification `attachment_file_object_id`s on its
  FileObject as references (409 DOCUMENT_REFERENCED, not a
  raw 23503); `updateNote` withholds `body` from callers
  lacking `notes:read` on the row (write ≠ read — a pin
  echo can't leak restricted text). `03` → v1.7.
  Devin-Review pass 2 (2026-11-27): `resolveCatalogRow` now
  follows the locked row's committed `merged_*_id` forward —
  a candidate retired mid-lock-wait hands the walk its new
  target in pointer order (the merge's own lock order:
  aliases then source), so a write never re-creates a name
  through a redirect that still resolves live; hard-delete
  dead-ends free the name (tombstone re-resolve, then
  insert); restore CLEARS `merged_*_id` — a live row never
  carries the alias marker (a revived tombstone would count
  as its own inbound reference and self-reference on a
  reverse merge) — and `repoint*Aliases` excludes the
  target row outright (belt-and-braces), with alias counts
  restricted to tombstones; the exact live redirect is
  pinned ahead of the ranked buckets so the suggestion cap
  can't drop the only matching option while
  `canCreateNew=false`; `issueDownload`'s mint tx locks
  doc → file (hardDelete's canonical teardown order — the
  file-first shape deadlocked an overlapping removal) and
  mints against `doc.fileObjectId` re-read under the doc
  lock.
  Devin-Review pass 3 (2026-11-27): the resolver's
  archived-WITHOUT-merge dead end now re-resolves the
  name's tombstone once before inserting — an older
  same-name redirect can share the name (the live unique
  doesn't cover archived rows), so a live candidate
  archived mid-wait with no pointer no longer mints a
  duplicate shadowing a live redirect; restore audit rows
  carry `previousValues` (the removed redirect is
  identifiable as the cleared `merged_*_id`, symmetric
  with `hardDeleted`); the exact redirect pin yields to an
  exact LIVE match — a redirect under a live-covered name
  is history, not the resolution, and no longer displaces
  a default/fuzzy suggestion.
  Devin-Review pass 4 (2026-11-27): restore audit records
  the redirect's removal EXPLICITLY —
  `restoreClearFields` on the descriptor declares the
  domain fields its write clears on `deletedAt === null`
  (catalogs: `mergedSkillId`/`mergedTypeId`), so the
  restore event lists the pointer in `changedFields`, its
  `null` in `newValues`, and the dropped target in
  `previousValues`.
  Devin-Review pass 5 (2026-11-27): `restoreClearFields`
  now reports only fields that actually transitioned
  non-null → null — a never-merged row's restore no
  longer writes a phantom `merged_*_id` change into the
  permanent audit record.
  Devin-Review pass 6 (2026-11-27): the catalog spec now
  ASSERTS the restore audit — a merged tombstone's
  restore lists `mergedSkillId`/`mergedTypeId` in
  `changedFields`, `null` in `newValues`, and the dropped
  target in `previousValues`; a never-merged restore
  writes no phantom field. Both catalogs covered.
  Devin-Review pass 7 (2026-11-27): the phantom-direction
  assertion now covers the qualification-type twin too —
  a never-merged type's restore writes no `mergedTypeId`.

- **P2-T7 — Documents + FileObject pipeline** (2026-11-26)
  — the file-security card: upload → AV-scan → signed-serve with
  bytes served ONLY from `clean` (landed — PR #52 @ `7049050`). Two business-schema tables
  via migrations `0043`/`0044` — `file_objects` (generated
  `storageKey`, `bucket`, display-only `originalName`,
  `mimeDeclared`/`mimeDetected`, `sizeBytes`, `status`
  `uploaded|scanning|clean|quarantined`, `uploadedBy`) +
  `employee_documents` (composite RESTRICT FKs to employee +
  fileObject, `documentType`, `sensitive`, `expiryDate`, AND the
  universal visibility columns — the owning-card landing `03` §10
  v1.4 recorded), `(tenant_id,id)` PKs, `UNIQUE(tenant_id,
  storage_key)`, status/type CHECKs, RLS+FORCE. **Provider seams
  per `02` §2:** `StorageProvider` (put/get/delete by generated
  uuid key — zero user-input derivation) —
  `LocalDiskStorageProvider` shipping impl (`FILE_STORAGE_ROOT`,
  `wx` no-clobber writes, `filedata` compose volume) + fail-closed
  `S3StorageProvider` stub (the `SaasKmsProvider` posture);
  `AvScanner` port — **`ClamAvScanner` is the working adapter**
  (clamd INSTREAM over `node:net` TCP — an additive compose
  service, NOT a datastore, `14` §1's Postgres-only baseline
  survives) + `UnavailableAvScanner` fail-closed stub
  (`AV_SCANNER=disabled`). **Fail posture recorded = fail-queued:**
  an unreachable/erroring scanner leaves the file `scanning` —
  never serves — and the next issuance attempt lazily re-drives
  the scan, so queued files release without re-upload. **Gates
  (employee-core §5.1 [DECIDED]):** type allowlist
  pdf/jpeg/png/webp/csv/docx/xlsx (code default + `FILE_ALLOWED_MIME`
  deployment replacement, never tenant-editable); 25 MB
  `FILE_MAX_BYTES` enforced at the busboy limit AND re-asserted at
  the service — truncated streams delete their partial object;
  detected-MIME governs — `file-type` magic + UTF-8 probe maps
  binary-silent text to `text/plain`, csv↔text equivalence
  honored, declared/detected mismatch REJECTS 422 with no row and
  no bytes (the declaration is untrusted input). **Serving
  authorization (`03` §9):** signed issuance via `signFileToken`
  (`purpose=file-content`, `sub`=FileObject, `tid`-bound,
  `FILE_DOWNLOAD_TTL_SECONDS` 30s–1h) — gate order is visibility
  FIRST then `clean`-only at BOTH issuance and fetch (a token
  minted at `clean` dies if the file leaves `clean` or the doc
  archives); `documents:download` issues; sensitive docs gate on
  the `documents` field-group — non-owner sensitive reads audit
  `document.sensitive.read`, owner self-reads don't (§8.3); EVERY
  issuance appends `document.download.issued` `AuditLog` same-tx —
  meta only, never bytes. **§10 domain profile:** archive/purge/
  restore/unpurge/hardDelete ride `lifecycleOps` with
  `domainOwnedStatus` — visibility columns only, the pipeline
  `status` never fabricated; hard delete retires doc row → file
  row → BYTES. REST: `POST`/`GET /employees/:id/documents`
  (`?view=list|archived|purged`, multipart `file` streams through
  a custom multer `StorageEngine` to the provider — never a 25 MB
  buffer; the `FileUpload` component's `File[]`→`FormData`
  contract fits), `GET`/`PATCH /documents/:id`, issue `POST
  /documents/:id/download`, public stream `GET
  /files/:fileObjectId/content?token=`, transition endpoints on
  `documents:*` keys (read/write/download/archive/restore/purge/
  hard-delete seeded via `SEED_PERMISSIONS`). CSV import files
  ride the same FileObject gate (§7.1 — the import SURFACE is
  P2-T9's). **Evidence:** DB-gated spec **18/18** on the real seam
  stack — incl. the REAL `ClamAvScanner` driven over a spec-local
  INSTREAM fake engine (EICAR verdict path end-to-end, kill-switch
  for the fail-queued proof) — full api suite **352 pass**;
  migration lane `bootstrap`→`apply` 0001–0044 + `coverage`/
  `isolation`/`compat`/`drift` PASS on a scratch db (the dev DB's
  `0037` ledger drift was left untouched); compose `clamd`
  (digest-pinned `clamav/clamav:1.4`, signature volume) provisions
  in the canonical + e2e-merged config.

- **P2-T6 — Employee + Employment + lifecycle events** (2026-11-26)
  — the phase keystone: first real domain entity AND D14's first
  real `OutboxEvent` consumer (landed — PR #51 @ `bdbf7c6`). Six business-schema tables via
  migrations `0037`–`0042` — `employees`, `addresses`, `employments`,
  `lifecycle_events` (append-only `SELECT,INSERT` grant +
  `applied_at` pending marker), `terminations`, `outbox_events` —
  `(tenant_id,id)` PKs, composite RESTRICT FKs, RLS+FORCE, the
  partial `userId` link unique + normalized `employeeNumber` unique.
  **Two-layer record lifecycle (owner ruling):** `lifecycleOps`
  extracted to `shared/lifecycle/visibility-ops.ts` — one engine
  parameterized per descriptor (`domainOwnedStatus` splits reference
  vs domain behavior). On employees, archive/purge write ONLY
  `deletedAt`/`purgedAt` (`status` never fabricated, zero
  `lifecycle_events` rows — administrative actions are audit events,
  not business history); restore returns the prior `status` intact;
  bulk restore takes no status prompt; unpurge + purged view stay
  `system-administrator`-role-gated; hard delete = privilege OR-gate
  then zero-references. **§3.2 four-write spine:** every event type
  lands state mutation + `lifecycle_events` + `outbox_events` +
  audit in ONE tx; §3.3 backdated latest-mover map per field;
  future-dated events record `applied_at NULL` pending (P2-T9
  applies); §4.4 manager-DAG walk in-tx under
  `HIERARCHY_LOCK_MANAGERS=3` + separation report-reassignment.
  **`shared/outbox`:** same-tx `append` + post-commit in-process
  `drainPending` through a per-type + `*` handler registry; a
  throwing handler marks `attempts`/`lastError` — never loses the
  row. P2-T5 `references:` stubs wired — employee/employment inbound
  counts gate org hard-deletes. §8.2 field filtering —
  `identity:read`-less callers get rows minus `personalEmail`/
  `dateOfBirth`/addresses (omit, never 403). REST per §10 on
  `employee:*` keys; §8.1 group keys seeded via the seed-refresh
  path; demo seed gains four fictional Arcadia employees +
  employments + lifecycle events. Spec edits: `03` §10 → **v1.4**
  two-layer rewrite (the exemption clause is gone — `User`/
  `EmployeeDocument` land the columns with their owning cards);
  `07` unreconciled — §8 retention wording already layer-agnostic;
  `employee-core` 0.3→0.4. Verified: **22/22** employee + **34/34**
  org DB-gated specs green; migration lane `bootstrap`→`apply`
  `0001`–`0042` + `coverage`/`isolation`/`drift` PASS; turbo
  build/typecheck/lint + `format:check` clean.

- **P2-T6 review expansion — employment history + manager-assignment
  conflict guards** (2026-11-26, `feature/p2-employee`) — two
  review-driven additions on the same card. **Employment History
  (§3.5):** `POST employees/{id}/employments` records an ended period
  on an existing employee — ended `Employment` + `Termination`
  (`lastWorkingDate` bounded inside the period; garden-leave legal) +
  honest `payload.historical` event pair + outbox + audit in one tx;
  org refs relax liveness to existence (archived accepted), managerId
  existence-only; never touches `Employee.status`/mirrors/cascade —
  a second ended stint is just another add (no historical-rehire
  path). **Former-employee door:** `POST employees` with an ended
  first period → `422 EMPLOYEE_PAST_PERIOD` until
  `confirmHistorical: true` — lands `status=separated`, rehireable;
  `endDate == today` is a direct `EMPLOYEE_INVALID_EVENT`, and the
  confirmed path classifies the period BEFORE live manager/org checks
  so a since-separated manager or archived department lands.
  **Assignment-conflict guards:** every `managerId` write (hire,
  transfer, promotion, rehire, cascade) runs a temporal check —
  covering employment + no unsuperseded separation on THAT period
  (matched by `payload.employmentId`; a same-day rehire's new period
  is clean) → `422 EMPLOYEE_MANAGER_SEPARATED`; separations gate on
  `422 EMPLOYEE_ASSIGNMENT_CONFLICT` with discriminated
  `details.{conflictingReports, pendingAssignments,
  scheduledEmployments}` — postdating report assignments without
  override, unsuperseded pending events landing ≥ the separation
  (rehires by proposed `startDate`; events bound to already-ended
  employments are dead rows), and `status='future'` employments that
  still start under the departed (retargets clear only when the
  latest unsuperseded change lands ≤ the scheduled start). The gate
  runs at record time for pending separations AND inside `separate()`
  at apply. `employee-core` 0.4→0.5. Verified: **59/59** employee +
  **34/34** org DB-gated specs green; typecheck/lint/format clean.

- **P2-T5 — Org structure + the four-state record lifecycle**
  (2026-11-26) — the first business-domain card: the org scaffolding
  every later module hangs off, PLUS the platform-wide `03` §10
  lifecycle the expansion landed mid-card (landed — PR #50 @ `7e4d180`). Nine business-schema
  tables via migrations `0028`–`0036` — `legal_entities`,
  `departments`, `grades`, `positions`, `cost_centers`, `locations`,
  `work_schedules`, `holiday_calendars`, `holidays` — all on the `03`
  §4 canon shapes: `(tenant_id, id)` composite PKs, composite FKs
  (`ON DELETE RESTRICT` on EVERY relation — `holidays→calendar` is
  RESTRICT too, Holiday ruled a lifecycle entity not a cascade child),
  RLS + `FORCE ROW LEVEL SECURITY` on every table, generated
  `code_normalized` columns with per-tenant uniques that stay GLOBAL
  across all lifecycle states — codes reserve forever, restore can
  never collide, partial uniques are spec-forbidden. **Lifecycle
  (`03` §10, v1.3):** every org table carries `active` + `deleted_at`
  + `purged_at` + `created_by` — Active/Inactive/Archived/Purged per
  the state table; archived rows always go inactive in the same write.
  Generic transition engine in `OrgService` (`lifecycleOps`
  descriptor map over the nine collections): archive (`org:archive`;
  referenced rows archive fine — references stay valid history),
  purge (`org:purge`, archived-only, REQUIRES a reason carried in the
  audit payload not a column — `ORG_PURGE_REASON_REQUIRED`),
  single-restore → Active + bulk-restore → operator-prompted target
  `active` (all-or-nothing tx), unpurge (`system-administrator` ROLE
  gate — `AuthPrincipal.roles` is new, loaded via
  `listRoleKeysForUser`; purged→archived only, never purged→active),
  hard delete — the ONLY physical-removal path, gated privilege-first
  (record's `createdBy` OR `org:hard-delete` OR sysadmin) AND
  zero-references (`ORG_REFERENCED` 409 counts ALL referencing rows,
  incl. `user_roles.scope_*` value-refs). Views = the query contract:
  `?view=list|archived|purged` on every collection — List is
  `deleted_at IS NULL` (inactive rows ride along), Purged is
  sysadmin-gated at the read (the mini-sidebar mount is the later UI
  card's job — same P2-T3 split). Reference validation is
  active-only — create/update writes to an inactive/archived/purged
  target reject `ORG_INACTIVE_REFERENCE` 422; lifecycle columns are
  transition-endpoint-only (PATCH on a purged row, or `active` on an
  archived row, is `ORG_INVALID_TRANSITION` 409; archived rows still
  take field edits as history corrections). Audit per `07` §6 —
  distinct actions (`activated`/`deactivated`/`archived`/`restored`/
  `purged`+reason/`hardDeleted`+snapshot/`unpurged`), never generic
  updates; `org:archive`/`org:restore`/`org:purge`/`org:hard-delete`
  seed keys + the `system-administrator` role ride the P1-T6
  `seed refresh` upgrade path. §4 invariants still enforced at write
  time inside ONE `withTenant()` transaction: department-forest
  acyclicity via ancestor walk (`MAX_ANCESTOR_HOPS = 25`,
  `ORG_CYCLE` 422), entity-consistent ancestry
  (`ORG_ANCESTRY_MISMATCH` 422), `WorkSchedule` pattern validation +
  the §4.4 `hoursPerWeek` consistency warning (`data.item.warnings`
  — `DataEnvelope` stays `{data, requestId}`). `OrgRepository` in
  `shared/org/` — the ADR-0004-deferred domain-repo seam: composes
  `db-business` `org-queries` helpers, every service unit of work
  one tx, audit appended same-tx via `AuditWriter`. Deny matrix —
  unauthenticated 401 `UNAUTHENTICATED`, authenticated-without-key
  403 `PERMISSION_DENIED`, wrong-tenant RLS-invisible (404/empty,
  never a leak). Picker surface P2-T6 consumes:
  `GET /org/departments/tree` returns the forest sorted by
  `codeNormalized` with materialized `path` + nested `children`.
  Fictional demo org ("Arcadia", `08` §9) behind opt-in
  `pnpm -F @myofficehrm/api seed demo --tenant <id>` — the neutral
  tenant seed stays canonical-only. Tests: 29-test DB-gated
  integration spec — every §4 invariant has a rejecting case + the
  §10 transition matrix (archive sets both flags / purge gates +
  reason-in-audit / unpurge→archived only / single+bulk restore /
  hard-delete privilege prongs / three exact view sets /
  code-reserved-after-archive / PATCH-can't-resurrect /
  activate-deactivate audit actions); deny matrix minted through real
  sessions + access tokens via `shared/` providers (`hrm/` can't
  reach `platform/` under the boundary matrix) + the principal's
  `roles` load asserted; cross-tenant RLS invisibility. The spec
  caught two real bugs: drizzle's `23505` lives on `error.cause`
  (canonical cause-walking `isUniqueViolation` mirrored into
  `db-business`), and a post-violation holder lookup CANNOT run on
  the aborted tx (`25P02`) — code-reservation is a deterministic
  pre-check, the unique constraint backstops the check→write race;
  plus the e2e-caught double-envelope on all nine GET-single
  handlers + the tree (`{data:{data:{…}}}`). Specs bumped: `03`
  1.2→1.3 (§10 four-state rewrite + §4 lifecycle note), `07`
  0.4→0.5 (retention sweeps `deleted_at`, `purged_at` is UI-state),
  employee-core 0.2→0.3 (§4.3 retirement bullet reconciled).
  Review hardening (PR #50): lifecycle transitions + PATCH guards now
  read the target `FOR UPDATE` (purge-overlapping-restore can't corrupt
  state; bulk restore iterates in sorted lock order); placement writes
  serialize on `pg_advisory_xact_lock` per (tenant, forest) so
  concurrent reparents can't both validate a stale graph and commit a
  cycle; descendant closure walks ALL lifecycle states (an archived
  child's entity claim still binds — restorable); UUIDs canonicalize
  at the DTO boundary + service compares case-free (mixed-case spellings
  can't evade cycle/self checks); `departmentTree` reads the whole
  forest via internal keyset paging (>500 rows nothing dropped);
  descendant walk carries a visited set (corrupted graphs reject
  bounded); `weeklyPattern` rejects two keys resolving to the same
  weekday; `holidayCreateBody.date` is `z.iso.date()` + year-0 refine
  (impossible dates are VALIDATION_FAILED, not driver 500s); blank
  purge reasons reach the domain check (`ORG_PURGE_REASON_REQUIRED`,
  not VALIDATION_FAILED); demo seed dedupes on lifecycle-unfiltered
  natural-key existence (archived fixtures don't duplicate); refresh
  grants to an existing admin audit `tenant.seed.role-granted`;
  `countUserRolesScopedTo*` moved into `queries.ts` (identity-side
  reads live with identity queries). Spec → 33 tests (+4 regressions:
  archived-child closure, corrupted-cycle bound, mixed-case cycles,
  DTO gates, >500 tree, deterministic bulk-rollback).
  Review hardening round 2 (PR #50 — lock-order deadlocks):
  placement PATCHes now take the forest advisory lock BEFORE the moved
  row's `FOR UPDATE` in both forests — a reparent's FK key-share on the
  new parent can never wait while a row lock is held (the abort cycle
  is gone; the walks' own lock calls stay as the create-path backstop);
  `restoreRows` is two-phase — all sorted row locks + validation first,
  then writes + audits, so the tenant audit-chain lock is only ever
  held by a tx that needs nothing else (row-lock ↔ audit-lock
  interleave removed); the seed-refresh `tenant.seed.role-granted`
  append is reordered to the acceptance path's token-write →
  audit-lock order for a still-invited admin (no
  audit-lock × invite-row cycle). Spec → 34 (+1: concurrent valid
  reparents both commit across two real transactions).
  Review hardening round 3 (PR #50 — bulk dup + test rigor): a
  repeated id in one `restoreBulk` request now rejects
  `ORG_INVALID_TRANSITION` in the validation phase (seen-set — a bulk
  request is a set, not a list; two writes + two audit rows for one
  transition can't happen). The concurrent-reparent regression is now
  DETERMINISTIC: a dedicated tx pins the forest lock, the reparent's
  ungranted advisory request is observed in `pg_locks`, and a
  `FOR UPDATE NOWAIT` probe proves the queued move holds no row lock —
  `Promise.all` ordering luck can't mask a row-first regression; the
  probe block is `try/finally`-guarded so a thrown assertion still
  releases the forest gate (no stranded connection at pool shutdown),
  and the pass path re-awaits both txs so a real commit/reparent
  failure fails the test instead of being swallowed by the settle.
  New spec-seam probes in `org-queries` (`isHierarchyLockQueued`,
  `tryLockDepartment` + `isLockNotAvailable` `55P03` cause-walk) +
  repo passthroughs alongside `purgeOrgData`.
- **P2-T4 — Per-tenant DEK envelope encryption / `KMSProvider`**
  (2026-11-25) — the cond-10 encryption layer (landed — PR #49 @ `8f7e161`): `KMSProvider` seam in
  `packages/sdk` (`06` §5 — generate/wrap/unwrap/rewrap + `keyId`,
  context → AAD); `EnvKmsProvider` self-hosted deployment master key
  (`KMS_MASTER_KEY` env-sealed, never a row — `07` §4) +
  `KMS_MASTER_KEY_PREVIOUS` retired-KEK list for rotation +
  `SaasKmsProvider`/`UnconfiguredKmsProvider` fail-closed seams;
  `catalog.tenant_deks` (migration `0027`) — wrapped-DEK store, FK
  `ON DELETE CASCADE` = structural crypto-shred, partial unique
  `(tenant_id, purpose) WHERE active` claim primitive (`03` §2 +
  `TenantDek`, `03` → v1.2); `TenantDekService` — the
  repository-boundary `encryptField`/`decryptField` contract P2-T10
  consumes (`dek1.` envelopes, fresh random IV per seal, tenant+field
  AAD, `EncryptedField` closed union over the `07` §4 designated
  columns; decrypt never conjures keys — `DekNotFoundError`, all cipher
  failures collapse to `FieldCipherError`); `TENANT_KEY_STORE` port +
  `CatalogTenantKeyStore` impl sealed behind the platform executor via
  `@Global() CryptoModule` (the only path across the bucket→catalog
  import ban). KEK rotation implemented (`rewrapStaleDeks` sweep);
  crypto-shred is `shred(tenant)` hard-delete + cache purge — the
  cond-12 primitive; DEK-value rotation recorded as protocol
  (`status='retired'` stragglers supported). **TOTP disposition =
  MIGRATE** (Phase-1 review S3): `enroll` writes `dek1.`, `v1.` reads
  lazily re-seal + persist under the tenant DEK — the `adr/0006`
  interim-key path is read-legacy-only until the last `v1.` row
  migrates. Security proofs on real rows: A↛B isolation,
  crypto-shred, FK-cascade shred, KEK rewrap, claim race, tamper,
  P1-T7 redaction storing `[REDACTED]` for real ciphertext —
  `shared/crypto` + `catalog/crypto` spec suites +
  `tenant-dek.service.spec.ts` unit coverage;
  `docs/architecture/dek-envelope-encryption.md` is the explainer.
- **P2-T3 — Screen-pattern substrate** (2026-11-25) — the
  `myofficehrm-theme` `feature/portal-ui` shared screen layer ported
  into `packages/ui` (landed — PR #48 @ `032b29c`): `StatusPill` + the `statusTints`/`statusTone` registry
  (`lib/status.ts` — the prototype's `--status-*` ramp does not exist
  here; tones resolve to the canon roles — `success`/`warning`/`danger`
  ride the `17` §4 enumerated status-tint fills on the global
  `--success`/`--warning`/`--destructive` tokens, `info` →
  `bg-accent-10 text-accent`, `neutral` → `bg-muted
  text-muted-foreground`), `EmptyState`, `SortableHead` (aria-sort on
  the `th`), `Pagination` (incl. loading skeleton variant),
  `TableSkeleton`, `Sheet` (Radix Dialog side panel — the prototype's
  `animate-drawer-in` keyframe ported as the Tailwind `starting:`
  variant, no bespoke CSS), `ConfirmDialog`, `UnsavedChangesDialog`,
  `NotificationList` (mock `DEMO_NOTIFICATIONS` dropped → honest
  `EmptyState`; the router `Link` footer became a `footer` slot — no
  router import in the package), `PageIntro`, `Stepper`
  (`aria-current="step"`), `DatePicker` (Popover + in-package
  month-grid calendar, Monday-first, en-AU), `FileUpload` (dropzone +
  file list; oversize rejects through `sonner` — `<Toaster/>` now
  mounts at the app root), `SettingsCard` (the demo `settingsMeta`
  registry → controlled `options`/`values`; reset `ConfirmDialog`
  stays built-in). `lib/tints.ts` `decorativeTints`/`avatarTintCycle`
  resolve to token classes only — the prototype's raw palette hues
  are not portable (`17` §2); `chartSwatches` is deliberately NOT
  ported (inline hex fills — `17` §7 `colourMap` is the canon for
  non-CSS surfaces). `navigationGuard` splits pure/registry
  (`apps/web/src/lib/navigation-guard.ts`) vs react-router bindings
  (`use-guarded-navigate`, `use-unsaved-changes-guard`), consultative
  per prototype semantics — `useBlocker` would trap the
  session-death `/login` redirect; consult points wired: ⌘K palette
  `run()`, sidebar `NavLink`s, the module rail + mobile section
  select. Real mounts: the header bell → `NotificationList`'s honest
  empty feed; the dashboard → `PageIntro` header, a session-gated
  nav-model table driving sort/pager/skeleton/empty branches, `Sheet`
  hosting `FileUpload`, `SettingsCard` on the one real client
  preference (`localStorage["mode"]` — the `ModeToggle` mechanism),
  and the dirty-field guard check. One story set per pattern (14
  `UI/<Name>` stories, `autodocs`). e2e
  `screen-patterns.spec.ts` asserts every pattern in place —
  15/15 lane green with all pre-existing specs unmodified.
- **P2-T3 review pass** (2026-11-25, PR #48) — Devin Review
  remediation: `monthGrid` builds each calendar cell by day offset
  (`new Date(year, month, 1 - lead + i)`) — ms arithmetic broke the
  grid across a DST fall-back; `useDarkMode` is now a module-level
  store consumed via `useSyncExternalStore` (per-hook `useState`
  copies let the Preferences card and the header `ModeToggle`
  diverge and write stale values back); `FileUpload` enforces
  `accept` inside the shared selection path — `.ext`, exact MIME,
  `type/*` — so drops can no longer bypass the picker filter;
  same-path navigations bypass the leave guard (a nav to the
  current path is not a leave — `useGuardedNavigate` + the palette
  `run()` skip the consult, sidebar/rail consult clicks are
  primary-button/no-modifier only); the nav table's failed branch
  owns its retry (`EmptyState.action` → the dashboard's own
  `session.retry`); `StatusPill` status tones pair
  `bg-<status>/10` with the card `foreground` — the status colour
  itself was ~3:1 on tint (fails §4's AA floor at 11px) and the
  `-foreground` tokens are dark in both schemes — the solid colour
  survives as the dot; `SortableHead`'s unlisted `opacity-60`
  dropped; the e2e month-name regex accepts any word length (en-AU
  `June`/`July`/`Sept`); the guard spec reworked — same-route
  consults close silently with the draft intact, the intercept
  path is exercised by a "Simulate a leave" check whose deferred
  action reports via toast; `navigation-guard.test.ts` pins the
  registry semantics in vitest. Second round: same-path consults no
  longer push a duplicate history entry (the `navigate` call is
  skipped outright — extras still run); `useDarkMode` syncs
  `localStorage["mode"]` across tabs via the `storage` event +
  reconciles `.dark` once at init (the pre-paint→eval staleness
  window closed); the clean-consult e2e asserts a FRESH toast (the
  Discard toast's auto-dismiss is awaited first). Third round: the
  `usePinLight` class pin moved into the `useDarkMode` controller
  (`pinLight()` gates `.dark` — the preference keeps tracking
  cross-tab writes under the pin and release re-syncs from the live
  mode; a mount-time snapshot could be clobbered by the new
  `storage` listener or clobber it back); a two-tab e2e test holds a
  workspace through theme writes while a pinned recovery tab signs
  in — its writes sequenced so each event is a proven transition on
  the pinned tab (unsequenced, coalesced delivery can re-read the
  final value and early-return, asserting nothing). e2e 16/16 green
  after the pass.
- **P2-T2 — Auth surface reskin** (2026-11-25) — the `myofficehrm-theme`
  `feature/portal-ui` auth pages ported onto the live P1-T9 flow
  (landed — PR #47 @ `51b0025`):
  `BrandPanel` split-layout — the radial `accent-*` washes + dot
  texture expressed as Tailwind arbitrary classes on theme tokens,
  no prototype CSS — and the prototype's form language (field sizing,
  label/button hierarchy, error placement) applied to login + the
  `mfaRequired` challenge step (TOTP ↔ recovery-code toggle, NO
  resend affordance; the P1-T10 expired-challenge → "Session expired
  — sign in again." reset preserved verbatim). `/forgot-password`
  closes the carried Phase-1 gap — request → `POST
  /auth/password-reset/request` with the oracle-free sent state
  identical for real and ghost emails — and `/reset-password?token=`
  confirms against `POST /auth/password-reset/confirm`
  (`PASSWORD_POLICY_VIOLATION` `details.violations` rule ids surface
  verbatim; `INVALID_USER_TOKEN` renders the dead-link state).
  `ErrorPage` 403/404/500 variants wire at the router — `*`
  catch-all 404 + explicit `/403` inside the shell, `RouteError`
  boundaries standalone on auth routes and in-shell via a pathless
  boundary route so chrome survives render failures. Auth surfaces
  pin LIGHT via `usePinLight` (the prototype's `6abb4ff` direction —
  dark brand panel + light form independent of scheme/OS); panel copy
  lives in `theme/brand.ts`; `LogoWordmark` gains an `inverse`
  variant. Recorded additive extension: `authApi` gains
  `requestPasswordReset`/`confirmPasswordReset` (additions only —
  zero diff in `services/api.ts`, `auth-context.tsx`,
  `require-auth.tsx`, `apps/api/src/platform/auth/`, grep-verified).
  e2e: existing specs green UNMODIFIED (`login`/`deny`/`mfa`/
  `csrf-tabs`/`nav-chrome` — the transport-diff proof) plus new
  `error-pages.spec.ts` (catch-all 404 inside the shell + `/403`) and
  `password-reset.spec.ts` (oracle-free request asserted for a real
  user AND a ghost; a psql-planted `user_tokens` `passwordReset` row
  — the global-setup seam, sha256(raw) — drives the confirm
  round-trip; the reset target is unique per run so the
  recently-used history rule can't collide on re-runs) — 13/13 lane
  green.

- **P2-T2 review pass** (2026-11-25, PR #47) — Devin Review
  dispositions: MFA challenge countdown is wall-clock derived
  (`challengeExpiresAt` — a backgrounded tab's suspended timers
  can't overstate the credential's remaining life); all `17` §4
  alpha violations on `BrandPanel` converted to solid steps
  (`accent-30`/`accent-10` text, `border-border` card edge,
  `accent-50` footer divider) and `theme/brand.ts`'s gradient washes
  rewritten as opaque `accent-*` stops with the dot texture on solid
  `accent-70` (the `opacity-30` dropped) — the enumerated status-tint
  exceptions remain the only alphas; `required` added to
  `login-email`/`login-password`/`reset-token`/`reset-password`/
  `reset-confirm` inputs (matching the mfa/forgot inputs — `Field`'s
  `*` is `aria-hidden`, the attribute is what AT sees). No-change
  replies: `NoopAuthMailer` is the recorded P1-T4 mailer-port
  binding (delivery provider = separate provisioning seam, shared
  with invite/welcome), and the `PASSWORD_POLICY_VIOLATION`
  envelope carries bare rule ids (no params — the min-length count
  can't be named client-side). Second-round findings: the opaque
  gradient's `accent-50` center dropped `accent-30` microcopy to
  3.53:1 — bloom center now `accent-70` (≥5.6:1 everywhere); the
  countdown deadline math is extracted to `mfa-countdown.ts` and
  unit-tested (ceil, at-deadline, suspended-resume — the reset it
  triggers is the `mfa.spec.ts`-covered shared path). Third round:
  `accent-30`-on-`accent-70` is only 4.35:1 in the pink palette —
  all small panel text moved to `accent-10` (≥6.71:1 in every
  palette); `accent-30` survives only at display scale (headline,
  icons) where the 3:1 threshold applies.

- **P2-T1 — App shell + chrome** (2026-11-25) — the `myofficehrm-theme`
  `feature/portal-ui` shell ported onto the real session: `AppSidebar`/
  `AppHeader`/`ModuleLayout`/`AppShell` + the ⌘K palette adapted to
  `packages/ui` primitives + `packages/theme` tokens (zero prototype
  colourmap/token imports; the prototype's `/60` alphas became solid
  token steps and its status fills ride the `17` §4 tint exception).
  Nav-as-data in `config/nav.ts` — label/icon/route plus `permission`
  (`resource:action`) and `feature` (`TenantSetting`) gates;
  `visibleNavGroups` drops gated items AND empty groups (absent, never
  styled away — `00` §3) and the sidebar, palette, and breadcrumbs all
  read the same gated groups so they can't drift. User menu = real
  `GET /auth/me` identity + tenant line from `GET /tenancy/context`
  (extended to carry the catalog `name` alongside `slug` — a recorded
  api extension; the plan line still awaits `13` §1's `/bff/v1/me`) +
  the existing
  sign-out path; the placeholder `UserBadge` is superseded. Env banner
  is config-driven off `VITE_APP_ENV` — the `VITE_API_URL` surface
  mirrored (`.env.example` + Dockerfile ARG + compose build arg);
  `vite dev` defaults to "development", unset/production renders none;
  `EnvBanner` lands in `packages/ui` with stories. The ⌘K palette
  works (commands derive from the gated nav data — no deferral); the
  prototype's workspace-switcher became a static tenant card,
  `guardedLeave` was dropped, and the mock notifications became an
  honest empty state — all recorded in the card evidence. e2e gains
  `nav-chrome.spec.ts` (alpha + beta browser shells — beta via the new
  `localhost` host-map alias, member gating, banner, palette, both
  sign-out paths — 10/10 lane green) and `login.spec.ts` tracks the
  menu-bound identity; `nav.test.ts` covers the gate (6 tests).

- **P1-T14 — Phase-1 review disposition** (2026-11-25) — the cloud
  review of `development` @ `9aa7391` landed at
  `docs/reviews/2026-11-25-phase-1-review.md`; every finding maps to a
  landed fix, an owner ruling, or recorded context. **Rulings
  applied:** R1 — `03` §9 `identity` row corrected (scoped permission;
  `TaxIdentifier.value` is the group's only encrypted column —
  `dateOfBirth`/`personalEmail`/`Address` are scoped + audited, never
  column-encrypted) and `03` §5 `CompensationRecord` heading drops the
  stale "+ encrypted" tag (scoped + full audit stands; `07` §4's
  designated-encrypted list verified unchanged); R2 — `14` §6 records
  the drift audit's shipped scope as the scheduled CI fixture audit and
  names live-deployment drift telemetry a pre-production gate (Phase 7
  / first install, `adr/0007` cond 5); R3 — `00` §6 D16 recorded
  decided (this repo is the docs home) with D8/D13/D14 trigger-
  deferrals canonized inline (first-push consumer / Phase-7 mobile;
  confirm embedded BFF before P2-T11; outbox first consumer = P2-T6).
  **S4 reconciled** — `14` §2 now records shipped commit boundaries:
  tenant birth on `PLATFORM_EXECUTOR`, `seed` a separate resumable
  `withTenant()` step via `TenantSeedRepository`; shipped CLI/API
  distinguished from wizard/invite-stub targets. **S1 fixed** —
  `TenantResolver`'s fixed path no longer memoizes: it re-reads +
  re-verifies `active` per request so a suspended fixed tenant stops
  resolving (`14` §2/`07` §3); spec asserts `suspended →
  TENANT_UNRESOLVED` on the next call. **S2 fixed** — `posture.ts`
  gains `CANONICAL_TENANT_PREDICATE` + `matchesTenantPredicate`
  (whitespace-insensitive equality against the PG18 `pg_get_expr`
  deparse of the shipped predicate — `tenant_id = 'literal'` or wrong
  equality now FAIL even when both identifiers appear), consumed by
  `coverage` + `drift`; relation/grant inventories include `relkind
  'p'` partitioned parents (children inherit their policies — the gate
  sees them). New `posture.test.ts` unit suite + three DB-gated checks
  (bad predicate fails coverage, flagged `policy-shape` drift;
  partitioned parent in inventory + named drift). **S3 carried** —
  P2-T4's acceptance gains the TOTP ciphertext disposition (migrate
  `adr/0006` interim `totpSecret` under `KMSProvider` or record the
  permanent-deployment-key exception — decide in-card). **N1/N2
  reconciled** — `AGENTS.md` + the inherited-gate paragraphs match the
  recorded free-plan exception (local `pre-push` hook + PR convention;
  server-side protection needs a plan upgrade); `multi-tenancy.md` §8
  names the exact two e2e deny cases. `phase-2-backlog` gains the
  "Phase-1 review carried" findings→dispositions map — B1 context-noted
  (free-tier CI minutes exhausted: usage-limit pause, not a gate
  failure; hosted runs resume on quota reset). Header bumps: `00`
  v0.5.5, `03` v1.1, `14` v0.5, `employee-core` v0.2,
  `multi-tenancy` v0.4.
- **P1-T13 — `docs/spec/modules/employee-core.md` authored** (2026-11-25)
  — the Phase-2 gate, closing Phase 1 per the roadmap §3
  spec-one-phase-ahead rule. Normative module spec (v0.1) detailing the
  `09` §4 scope over `03` §§4–5 canon: userId link semantics (one User
  ↔ one Employee, invite-targeted via `UserToken.employeeId`),
  employeeNumber assignment rules (actor-assigned, normalized
  uniqueness, never reused cross-person), employment invariants, the
  lifecycle-event taxonomy (append-only rows, per-type write map,
  backdated/future-dated semantics, `employee.*` outbox types — D14's
  first real consumer), org-structure invariants (forest dept trees,
  acyclicity, entity-consistent ancestry, normalized code uniques,
  retirement-over-deletion, managerId cycle prevention powering
  `team:read`), the FileObject/AV pipeline rules (detected-MIME
  governs, allowlist, caps, quarantine disposition, download audit),
  notes/contacts/dependants/skills/qualifications/delegation detail,
  the CSV import mapping rules (normalization, fixed registry,
  anchor-key duplicate detection, update-vs-insert +
  empty-cells-never-clear, per-row-atomic partial commit, dry-run
  preview, caps, `sendInvite` seam — sensitive field groups excluded),
  and the field-group default grant matrix (group × admin/manager/self).
  Card rulings marked `[DECIDED]`; `00` §6 untouched — deviations are
  `00` §9 stop-and-raise. `spec/modules/README` row flipped
  `scheduled → authored`. Second deliverable:
  `docs/roadmap/phase-2-backlog.md` — inherited gates (adr/0007 conds
  10/11/12 with the cond-10 P2-T4→P2-T10 ordering constraint explicit,
  pending-owner D8/D13/D14/D16, the six-lane merge-gating exception),
  card set P2-T1…P2-T12 (chrome/auth/substrate ports from
  `myofficehrm-theme` `feature/portal-ui` → DEK → org → employee +
  lifecycle → documents → field groups → job runner + CSV import →
  sensitive records → ESS subset → `leave.md` tail), Phase-2 exit gate,
  Phase-3 lookahead.
- **P1-T12 tenancy explainer extension** (2026-11-25) —
  `docs/architecture/multi-tenancy.md` → v0.3, extending the P1-T2 doc
  over what landed since (extension, not rewrite): new §10 tours
  provisioning on the executor split — `catalog/provisioning/` on
  `PLATFORM_EXECUTOR` + `shared/provisioning/TenantSeedRepository` as
  the only legal `withTenant()` crossing; the resolution-exempt
  `/setup/*` seam; first-run vs `PROVISIONING_SETUP_TOKEN` operator
  gate (`decideSetupAccess` — window shuts at tenant *birth*);
  `pg_advisory_xact_lock` birth invariant; `UNIQUE (tenant_id, step)`
  claim/reclaim/converge ledger; `TENANT_FIXED_ID` insert-time pin +
  the self-host post-install pin step. New §11 records both audit
  writers riding the split — `PlatformAuditWriter` global chain on
  `platform.transaction()` vs `AuditWriter` per-tenant chain inside
  `withTenant()` (ordering inherits the tx scope; `03` §8 canon). A §4
  note lands the `EntitlementCheckService` → `TenantSetting`
  zero-catalog-read check path (structural — no `PLATFORM_EXECUTOR`
  edge exists); §2 documents the P1-T11 `""` = unset normalization
  (`TENANT_FIXED_ID=""` reads absent → precedence falls through); §8
  refreshed with the P1-T3 pool-isolation suite + the `tooling/e2e`
  wire evidence (two-tenant host-map fixtures, cross-tenant denial
  both directions, role-less member → `PERMISSION_DENIED`). Header
  `landed:` records P1-T4…T7/T10/T11; `architecture/README` row
  flipped to the completed scope.
- **P1-T11 ops hardening** (2026-11-24) — supply-chain pins, scheduled
  drift audit, the empty-string env trap closed, nginx security
  headers, and the orm-spike codegen race serialized. **Pins (`10` §9
  → v0.5):** all `uses:` in `ci.yml` pinned to commit SHAs (`# vX`
  comment kept); all base/service images pinned to manifest digests
  (`node:22-alpine`, `nginx:alpine`, `postgres:18` across Dockerfiles,
  compose, CI services, spike fixtures); dependabot gains `docker` +
  `docker-compose` ecosystems. `dependency-review-action@v4` was a
  moving branch, not a tag — pinned to its head (v4.9.0); compose's
  postgres treated as a shipped fixture (pinned, not exempted).
  **Drift audit (`14` §6 → v0.4, adr/0007 cond 5):** nightly
  `.github/workflows/drift-audit.yml` (cron `37 2 * * *` +
  `workflow_dispatch`, digest-pinned postgres:18 service, `migrate
  bootstrap → apply → drift`) — a red run IS the alert, the step log
  names the drifted object; runbook `docs/architecture/drift-audit.md`.
  **Empty-string env trap — real root cause + two-layer fix:** the
  leak is `ConfigService.get`'s `process.env` hop (injected `""`
  survives `assignVariablesToProcess`, wins every lookup, the
  `z.preprocess` guarded only the validated view — verified against
  @nestjs/config 4.0.4 internals). `validateEnv` now deletes `""`
  schema keys from the merged config AND `process.env` before parse;
  compose api `environment:` switched to list form (unset stays unset
  — `docker compose config` renders `null`, verified); `seed.ts`
  reads `TENANT_FIXED_ID` post-boot; `env.schema.spec.ts` (7 tests)
  proves `config.get` → `undefined` with `""` injected. The `""` =
  unset rule is canonized in `14` §1 + `.env.example`'s header —
  injectors omit unset keys; a literal `KEY=` still yields unset at
  the api.
  **`Domain=` verdict: BENIGN** — `cookie@0.7.2` drops falsy domains
  entirely, no `Domain=` attribute reaches the wire (wire-verified:
  `Set-Cookie` carries no Domain); `AUTH_COOKIE_DOMAIN` schema gained
  a cookie-domain regex so malformed values fail at boot, not request
  time. **Virgin-install acceptance:** virgin `.env.example` shape →
  `docker compose up --build` → migrate converged → api healthy →
  `node dist/provision.js` → tenant `active`, trap keys proven ABSENT
  (not `""`) in-container; second provision correctly refused.
  **nginx:** `default.conf.template` gains `X-Frame-Options DENY` +
  `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy`,
  `Permissions-Policy`, and a starter CSP (`script-src`/`style-src
  'unsafe-inline'` for the pre-paint theme script — recorded
  trade-off); wire-verified live; **e2e re-run 6/6 green** — no
  SPA/proxy/font/inline-script regression. **orm-spike:** shared
  `@myofficehrm/orm-spike#spike:generate` turbo task
  (`outputs: ["src/generated/**"]`) — `build`/`typecheck` depend on
  it, `prisma generate` stripped from scripts (5× `--force` runs
  couldn't repro the flake; the structural hole is closed anyway).
  **Deferred `adr/0007` conditions — owner + phase recorded** (owner:
  product owner each): cond 10 DEK → Phase-2 employee-core (before
  first sensitive-field consumer); cond 12 scoped erasure → before
  first real tenant data / first DSR; cond 11 tenant-scoped jobs →
  before the first background job ships. **Merge gating — verified
  ABSENT:** the free private plan exposes no branch protection
  (`protected:false`, `enforcement_level:"off"`, protection 404,
  rulesets → plan-upgrade 403) — exception recorded; the six-lane
  `development` requirement lands when the plan upgrades or the repo
  goes public.
- **P1-T10 web e2e harness** (2026-11-24) — `tooling/e2e` (new workspace
  package — recorded decision: Playwright `@playwright/test` 1.65.x
  exact-pinned; home under `tooling/` because the scenarios span
  api + web + seed orchestration, and the package deliberately ships no
  playwright `test` script so turbo's unit lane never picks it up).
  The canonical compose install IS the fixture: a dedicated
  `docker compose -p e2e` project (isolated `POSTGRES_DB=e2e` + volume,
  non-default host ports) brought up with
  `tooling/e2e/compose.env` + `tooling/e2e/compose.override.yml` —
  the override null-unsets `TENANT_FIXED_ID`/`TENANT_BASE_DOMAIN`/
  `AUTH_COOKIE_DOMAIN`/`ENTITLEMENT_LICENSE_PUBLIC_KEY`, the `${VAR:-}`
  empty-string trap the card warned about (`TENANT_FIXED_ID=""` crashes
  `selectTenantForProvisioning` — reproduced in the lane). `POSTGRES_PORT`
  added to `docker-compose.yml` so the lane's postgres never contends
  for 5432. `globalSetup` provisions two tenants
  (`127.0.0.1`→`e2e-alpha`, `e2e-beta.test`→`e2e-beta` through the nginx
  Host pass-through — a second loopback IP is Linux-only under Docker
  Desktop's Windows forwarder, so beta rides an explicit `Host`
  header) via `dist/provision.js` + real invite-accept; role-less
  fixture users land through a `user_tokens` row consumed by the same
  endpoint (canon seeds only `tenant-admin`; the Noop mailer makes an
  issued invite unrecoverable). Six chromium specs: UI login + identity
  + sign-out, identical generic error for wrong-password/unknown-user,
  `PERMISSION_DENIED` on `POST /auth/invite` (+ admin contrast +
  cross-tenant Bearer/credential refusals), the P1-T9-carried
  expired-MFA-challenge UX fix (validly-signed `exp`-past challenge →
  "Session expired — sign in again." + password-step reset — the
  `UNAUTHENTICATED` `applyError` branch in `login-page.tsx`), live TOTP
  verify to the shell, and the cross-tab CSRF heal asserted on the
  wire (`[403, 201]` on logout + sign-out propagation). `08` §6
  backlog annotated per-phase in the harness README; `08` §8 taxonomy
  → six lanes (`e2e` hangs off `gate`, needs running services not just
  a DB — its own lane, spec v0.5); flake hygiene: serial workers,
  `CI ? 1 : 0` retries, no `waitForTimeout`, programmatic session
  bootstrap (one UI-login spec), trace-on-retry + screenshot/video on
  failure uploaded `if: failure()`, `down -v` under `if: always()`.
  Local run: 6/6 green (Docker 29.10.0 / Compose v5.8.0).
- **P1-T9 web auth surface + `VITE_API_URL` consumer** (2026-11-24) —
  `apps/web` gains its first real surface: `features/auth/` — login
  page (password → `mfaRequired` MFA step → recovery-code alternate),
  `AuthProvider` (bootstrap refresh probe → BootScreen; no shell flash
  on an unauthenticated first paint), `RequireAuth` (deep links
  preserved via `state.from`), and the `UserBadge` identity read
  (`GET /auth/me` proves the cookie session end-to-end) + sign-out in
  the topbar. `services/api.ts` is the canon transport (`02` §10 /
  `13` §5): `DataEnvelope`/`ErrorEnvelope` unwrap, `X-Request-Id`
  surfacing, `AUTH_ERROR_CODES`-aware `ApiError` with `Retry-After`
  extraction, `credentials:"include"` + `X-CSRF-Token` on mutations,
  `Idempotency-Key`, the memory-held access token (never persisted —
  it dies with the tab), CSRF re-mint + retry on `CSRF_FAILED`, and a
  **single-flight refresh** concurrent 401s share (parallel refreshes
  race the rotating credential — reuse detection kills the session
  family; adr/0006). `INVALID_CREDENTIALS` renders ONE generic error —
  the no-enumeration contract stays honest client-side too.
  **D19 recorded** (`00` §6 → v0.5.4): web↔api reachability is a
  same-origin `/api/` reverse proxy in every serving tier — no api URL
  in the bundle, no api CORS surface. `API_UPSTREAM` names the proxy
  target per tier (`vite dev` `server.proxy` default
  `http://localhost:3000`; the web image's envsubst'd nginx template
  default `http://api:3000`, `proxy_cookie_path / /api/` re-scoping
  `mohr_refresh`/`mohr_csrf`); `VITE_API_URL` survives as the optional
  browser-facing base baked at build (browser-direct needs api-side
  CORS + cross-site cookies — deferred, no consumer). Rejected:
  build-time-only bake and runtime `config.js`/`window.__config`
  injection. Normative text in `14` §1 (→ v0.3), `02` §11 (→ v0.6),
  `13` §4 (→ v0.4). `docker-compose.yml` web service: `API_UPSTREAM`
  env + `WEB_PORT` wired (was dead), build arg now optional;
  `apps/web/Dockerfile` drops the bake-only default, copies
  contracts/types, ships the nginx template; `.env.example` web block
  rewritten. First real `apps/web` test runner — vitest mirroring
  `packages/contracts`: 15 transport tests (envelope, error mapping,
  429, network/protocol errors, credential posture, CSRF re-mint,
  single-flight dedup, cold bootstrap mint, `VITE_API_URL` honored).
- **P1-T8 `Money` wire/DB serialization — decided once** (2026-11-24) —
  **D18 recorded** (`00` §6 → v0.5.3): the wire shape is
  `{ "amountMinor": "<int-string>", "currencyCode": "<ISO-4217>" }` —
  decimal-string integer minor units, lossless past 2^53 and
  scale-blind (JPY=0 / BHD=3 / CLF=4 / MGA·MRU non-decimal all
  serialize without the consumer knowing the exponent table); the DB
  convention reconciles to `amountMinor bigint` + `currencyCode
  char(3)` (`03` §10 → v1.0, CompensationRecord field renamed) — one
  integer-minor-unit model end-to-end: domain `bigint` ↔ column ↔
  wire. Canon home `13` §5 (→ v0.3) with the rejection rules;
  shared-conventions pointer in `02` §8/§10 (→ v0.5).
  `packages/contracts` ships its first real content: `MoneyDto` +
  `serializeMoney`/`parseMoney`/`isMoneyDto` + `MoneyParseError` —
  the parser is STRICT (JSON numbers, float/exponent strings,
  non-integer minor units, empty/whitespace, non-alpha-3 codes all
  rejected — malformed money is a 422-class input error, never a
  truncated amount; no `Number()` anywhere in the wire path). Helper
  home decided + lint-enforced: `contracts` imports the domain
  `Money` from `@myofficehrm/types`, `types` never imports
  `contracts` (`pkg-types` ↛ `@myofficehrm/contracts` + relative
  escapes; boundary self-test 40 → 42). Real `test` + `test:contract`
  scripts wired — the CI `contract` job's self-activation seam is
  live. 55 tests: >2^53 exact, negatives, zero, every minor-unit
  class, the full reject suite.
- **P1-T7 hash-chained audit service** (2026-11-24) — the `03` §8
  tamper-evidence model becomes code (`03` → v0.9: `seq` + the
  append-only grant posture are now normative). `business.audit_logs`
  lands via migration `0025` — PK `(tenant_id, id)`, `seq` with
  `UNIQUE (tenant_id, seq)`, nullable `actor_id` (system events),
  `actor_type` CHECK `user|apikey|system`, the jsonb triple
  (`changed_fields`/`previous_values`/`new_values`), `request_id`,
  `ip` inet, `user_agent`, `prev_hash`, `hash NOT NULL`, ENABLE+FORCE
  RLS + the canonical tenant predicate; migration `0026` backfills
  `seq` on `catalog.platform_audit_logs` (shipped T1 as shape-only).
  **Grant posture decided:** `app_runtime` holds `SELECT, INSERT` on
  both tables — never UPDATE/DELETE; row mutation is the vector the
  chain exists to detect, so the runtime role cannot reach it. The
  drift baseline's uniform-DML assumption gained the per-table
  exception the T3 review foresaw: `grantExceptions` in
  `policy-coverage.json`, loaded by `coverage.ts`, consumed by
  `drift.ts`. **Chain mechanics:** SHA-256 over a canonical envelope
  (`v:1`, `chain` binds a row to its table's chain, sorted-key
  canonicalJson, ms-precision ISO timestamps, `host(ip::inet)`
  normalization — reproducible byte-for-byte by an independent
  verifier; spec'd in `canonical.ts` and `docs/architecture/audit.md`).
  Scope: per-tenant for business, global for platform. Appends
  serialize on `pg_advisory_xact_lock(hashtextextended(…))` keyed by
  chain scope — transaction-scoped only (the T5 pool-leak reason is
  on record); `UNIQUE (…, seq)` is the 23505 backstop if the lock is
  skipped. The row commits in the SAME tx as the state change — the
  audited unit-of-work lives in the repository, never a post-commit
  emitter. **Redaction:** a reviewed denylist + suffix rules
  (`*hash`/`*secret`/`*token`/`*password`/`*credential`/`*salt` +
  credential-`*key` compounds — bare `*key` deliberately unmatched so
  `roleKey`/`permissionKey` stay audit substance
  + the `07` §4/`03` §9 encrypted-group columns) replace values at
  any depth with `"[REDACTED]"` — never the value, never a hash of
  the value (a digest oracle on a low-entropy field is still a leak);
  the hash binds the post-redaction payload. **Writers wired:**
  `shared/audit/AuditWriter` (invite-accept + completion, password
  change/reset, email verify, MFA enroll/confirm, role/permission
  mutations, tenant seed); `catalog/audit/PlatformAuditWriter`
  (tenant.created/activated, entitlement.created/updated,
  license.uploaded — spec `14` §6's operator surface); `requestId`
  rides `RequestMeta` into rows. **Verification:** `pnpm -F
  @myofficehrm/api run audit verify [--tenant <id>|--platform]`
  recomputes every chain and reports the first divergence with row id
  (JSON out, exit 1 on tamper; `run` required — `audit` is a pnpm
  builtin). The honest bound is recorded: whole-tail rewrite
  by a DB owner re-chains — tamper-EVIDENCE, not tamper-proof.
  13 DB-gated tests prove concurrent appends land one contiguous
  chain, rollback leaves no row, forged rows are flagged at exactly
  their position (three divergence classes), app_runtime UPDATE/DELETE
  fails 42501, sensitive keys never land, and a real platform write
  chains; 19 unit tests pin the canonical contract (incl. the
  unknown-`fooSecret` suffix proof).
- **P1-T6 entitlement snapshot → `TenantSetting`** (2026-11-24) — the
  D4 mechanism becomes code, homed per the T5 precedent:
  `catalog/entitlement/` owns the resolver + SaaS source + admin routes
  on `PLATFORM_EXECUTOR`; `shared/entitlement/` owns the
  `TenantSetting` seam through `withTenant()`, the request-time
  `EntitlementCheckService` primitive, and the offline verifier.
  `business.tenant_settings` lands via migration `0024` — PK
  `(tenant_id, key)`, RLS+FORCE, `app_runtime` grants (`03` §8 → v0.8).
  Source by topology: `TENANT_FIXED_ID` set → the uploaded license
  token (compact JWS, EdDSA/Ed25519 — `validUntil`/`validFrom` are data
  claims evaluated under grace, not JWT gates; `sub` binds the tenant)
  stored at `entitlement.license` and re-verified offline on each
  resolve; unset → the catalog `Entitlement` row, its resolved
  `features` jsonb copied verbatim (`module:<name>`/`cap:<name>`
  vocabulary — plan→feature derivation stays upstream ops data).
  Snapshot at `entitlement.snapshot` carries `features`/`validUntil`/
  `graceDeadline` (`+30d`)/`fetchedAt`/`sourceVersion`; invalidation is
  an explicit refresh seam — provision step, upload,
  `POST /entitlement/refresh`, `pnpm api entitlement refresh`, and
  `updateCatalogEntitlement` (mutation + refresh in one wired call —
  the SaaS surface ops/billing paths must use) — never a lazy catalog
  read on the business path, and no lazy TTL (determinism over
  staleness latency). Grace semantics: features on
  through `graceDeadline`, soft-deny after, checks always return a
  boolean. Upload gate: `settings:write` (new seeded permission) — the
  vendor signature is the authenticity barrier;
  `PROVISIONING_SETUP_TOKEN` scopes provisioning, not admin ops; a bad
  signature never writes, and catalog `licenseTokenId`/`validUntil`/
  `plan` bookkeeping stays truthful. Phone-home is absent, not stubbed
  — no client exists. The embedded verification key is a tracked
  placeholder (rotate before first production issuance — P1-T6
  follow-ups); a malformed `ENTITLEMENT_LICENSE_PUBLIC_KEY` logs loudly
  at boot and fails canon `ENTITLEMENT_VERIFICATION_UNAVAILABLE` (503),
  never a raw 500. `pnpm api seed refresh --tenant <id>` is the
  upgrade path for seed-canon changes — idempotent `ensure*` re-run
  grants pre-T6 tenants `settings:write` (and every future seed row)
  without re-provisioning. **ADR 0005** records token format/claims/key
  management/grace/invalidation; explainer in
  `docs/architecture/entitlement.md`. 28 unit tests + 10 DB-gated tests
  prove the SaaS resolve, refresh-on-change, offline verify (valid →
  written; forged/wrong-tenant → refused, nothing written), the
  community baseline, and the zero-catalog-read check path (a module
  graph with no `PLATFORM_EXECUTOR` at all).
- **P1-T5 tenant provisioning job — concurrent-retry safe**
  (2026-11-24) — the first flow spanning BOTH executors, homed per the
  T4 precedent: `catalog/provisioning/` owns the ledger + orchestrator +
  catalog-side steps on `PLATFORM_EXECUTOR`; `shared/provisioning/`'s
  `TenantSeedRepository` runs the business `seed` through `withTenant()`
  (the only executor crossing the matrix allows); the seed *content*
  lives in `packages/db/business/src/seed.ts` as schema-domain canon
  (roles/permissions/policy + the argon2id placeholder hash — never a
  real credential). `catalog.provisioning_jobs` gains
  `UNIQUE (tenant_id, step)` (migration `0023`; `03` §2 → v0.7) so every
  step claim is a compare-and-set; `insertTenant` is born `done` inside
  the create tx, `attempts` counts claims (cap 10 → `failed`), stale
  `running` rows reclaim after 30 s, followers converge or report
  `PROVISIONING_IN_PROGRESS`. Concurrent same-slug provisions race the
  `tenants_slug_key` index — the loser's `23505` (unwrapped through
  Drizzle's `cause`) resolves the winner and both converge: one tenant.
  `activate` re-checks all-prior-`done` inside the status tx — a failed
  side effect never half-activates. Admin credential = the T4 invite
  model: `invited` user + sha256-at-rest invite token returned in the
  response (the delivery seam until a real mailer); `acceptInvite`
  gained the invited-user completion branch. Entry points:
  `GET /setup/status` + `POST /setup/provision` (tenant-resolution
  exempt, `@Public`, rate-limited) behind the first-run/operator gate —
  `PROVISIONING_SETUP_TOKEN` unset = open until ANY non-deleted tenant
  exists — a `provisioning` row counts, the window shuts at tenant
  birth, and same-slug resumes stay legal as convergence. That count
  check is the UX pre-check: the invariant itself is
  `pg_advisory_xact_lock` wrapping gate recount + tenant INSERT in one
  transaction, so a concurrent different-slug racer blocks, re-counts,
  and gets `PROVISIONING_SETUP_CLOSED` — exactly one tenant is ever
  born. Set =
  `x-setup-token` always required; `TENANT_FIXED_ID` pins the tenant
  `id` and closes the deployment to non-converging slugs. Headless path:
  `pnpm -F @myofficehrm/api provision --slug …` /
  `docker compose exec api node dist/provision.js`. **D14 recorded
  decision** (`00` §9 stop-and-raise): the job ledger is the side-effect
  mechanism — `welcome` sits behind the `WELCOME_MAILER` port (Noop
  default, never inline delivery); no outbox migration ships (noted in
  `docs/architecture/provisioning.md` §6 + the card evidence). 13-test
  DB-gated suite + 15 unit tests prove concurrency, kill-resume at all
  six boundaries, terminal failure, gate (incl. the concurrent
  different-slug race → one tenant + one `SETUP_CLOSED`, and the
  mid-provisioning close), fixed-tenant pin, idempotent re-invoke.
- **P1-T4 per-tenant auth + session rotation** (2026-11-24) — the
  `07` §1/§2 + `adr/0002`-as-amended model becomes code on the T1
  identity schema, behind the T2 pipeline: resolution → `TenantContext`
  → a fail-closed global `AuthGuard` (`@Public()` opts out;
  `claims.tid` must equal the resolved tenant before RLS even sees the
  query; live user/session/permissions load through `withTenant()` so a
  revoked session kills access tokens next request). Credentials are
  argon2id (RFC 9106 first-recommended params, dummy-verify keeps the
  unknown-user path constant-time) under the tenant's `PasswordPolicy`
  — complexity, expiry, history, lockout — with constant-shape
  `INVALID_CREDENTIALS` failures (no enumeration oracle) and
  `AuthenticationEvent` telemetry on every post-resolution attempt.
  Sessions: opaque `<sessionId>.<secret>` refresh credentials, sha256
  at rest, 30-day expiry, strict rotation-on-use — replaying a
  rotated-out token revokes the family (`reuse-detected`); access JWTs
  are HS256 (`sub`/`sid`/`tid`, 15 min) with an ephemeral-key dev
  fallback. Web gets httpOnly `mohr_refresh` + `mohr_csrf` cookies
  (HMAC-derived `X-CSRF-Token` guard); BFF/mobile get the OIDC-shaped
  bearer pair. `UserToken` flows (invite/reset/verify — sha256 at
  rest, single-use, per-type TTL) sit behind a `Mailer` port (noop
  until delivery lands). MFA seam: RFC 6238 TOTP over AES-256-GCM-
  encrypted secrets + single-use recovery codes. RBAC: `@RequiresPermissions(
  "resource:action")` on the real guard, permissions loaded per request.
  Fixed-window auth rate limiting (`RATE_LIMITED` + `Retry-After`,
  `route × req.ip` keyed — socket address; XFF honored only under a
  configured `TRUST_PROXY`).
  Migration `0022` widens `sessions.revoked_reason` for
  `credential-change` revocation (spec `03` §3 reconciled → v0.6).
  ADR 0006 consumes its reserved slot (token formats, HS256 signing,
  argon2id, TOTP-secret encryption); `adr/README` + `00` §6 indexed.
  `/tenancy/context` now requires a session. DB-gated suite
  (`auth-flows.integration.spec.ts`, 16 tests) proves login,
  rotation, reuse-family-revoke, lockout/expiry/history, deny matrix,
  cross-tenant `tid`+RLS denial, token flows, MFA, and hash-at-rest.
- **P1-T2 tenant resolution + executor layer** (2026-11-24) — the
  structural asymmetry (AGENTS.md, `adr/0007` conds 6–8) becomes code.
  `TenantResolutionMiddleware` + `TenantResolver`
  (`shared/tenancy/`) resolve every tenant-scoped route server-side —
  `TENANT_FIXED_ID` → `TENANT_HOST_MAP` → `TENANT_BASE_DOMAIN`
  subdomain precedence, catalog `tenants` read through the
  `TENANT_DIRECTORY` port (defined in `shared/`, implemented in
  `catalog/` over the platform executor), `active`-only, fail-closed
  `TENANT_UNRESOLVED` canon envelope; browser-supplied tenant headers
  are logged as probes and ignored (`00` §3). `TenantContext` is an
  AsyncLocalStorage store — jobs re-establish identical context via
  `run({ tenantId, source: "job" })` (cond 11). `withTenant()` lands:
  `createTenantExecutor` (`@myofficehrm/db-business`) issues
  `set_config('app.current_tenant_id', …, true)` inside
  `db.transaction()` — transaction-scoped only; `TENANT_EXECUTOR` DI
  token is the only object repositories receive. `PLATFORM_EXECUTOR`
  (`@myofficehrm/db-catalog`) is constructed in `catalog/`, sets no
  tenant context, is never exported/re-exported through `shared/`.
  `db/runtime-pool.ts` is the URL-keyed single-pool registry
  (`app_runtime`; one `pg.Pool` when both URLs coincide) with
  shutdown lifecycle. Query helpers live in the `db-*` packages (the
  driver denylist bars operators from `catalog/` too). Symbol-export
  gap closed: `no-restricted-imports` `importNames` + seam-specifier
  bans deny pool/factory/platform-executor/tenant-internal/resolution
  names through matrix-allowed edges incl. `export … from` and
  `import *` escapes — self-test 28 → 40 cases. ADR 0004 written at
  decision time; `adr/README` + `00` §6 F6/F13 index updated;
  `docs/architecture/multi-tenancy.md` explainer landed; CI
  `integration` runs the DB-gated executor/resolution specs
  (`CATALOG_DATABASE_URL` added). `packages/types` internal imports
  gained `.js` suffixes (first NodeNext consumer — enabling fix).
- **P1-T3 RLS posture completion — production-pool isolation + drift
  audit** (2026-11-24). The `adr/0007` acceptance conditions T1's
  migrate-CLI checks could not prove are now asserted end-to-end.
  Cond 9: `shared/db/pool-isolation.integration.spec.ts` runs through
  the production construction — `createTenantExecutor(getRuntimePool(
  BUSINESS_DATABASE_URL))`, the same calls the `TENANT_EXECUTOR`
  provider makes — as `app_runtime` (`NOSUPERUSER NOBYPASSRLS`,
  asserted in-suite). Sequential alternating-tenant reuse, a
  rendezvous interleave of two open tenant transactions, and a burst
  larger than the pool max (queued checkouts onto reused connections —
  the case T2's `max: 1` smoke could not cover) each assert every
  tenant sees only its own rows; the `08` §4/`07` §3 deny matrix runs
  through the executor path (cross-tenant INSERT + UPDATE-move
  rejected by `WITH CHECK`, foreign UPDATE/DELETE touch zero rows);
  unset-context read/write fails closed. A post-traffic sweep checks
  out EVERY pooled connection and asserts clean
  `app.current_tenant_id` + zero rows — the session-`SET` detector,
  proven red against a deliberately session-scoped executor build
  (`is_local=false`; recorded on the card). Cond 5: `migrate drift`
  is the posture-audit skeleton (`14` §6) — diffs live
  `pg_policy`/`pg_class` RLS+FORCE flags/`pg_roles` attrs/table ACLs
  (incl. the owner-only `schema_migrations` ledger, the Phase-0 B2
  mode) against the `policy-coverage.json` baseline — both directions,
  so a dropped table is `table-missing` drift (catalog via the
  enumeration, business via `src/schema.ts`); drift surfaces as a
  structured report + non-zero exit, never silently. The
  pg_class/pg_policy introspection is factored into
  `src/migrate/posture.ts` — one copy shared by the coverage gate and
  the audit, CLI-internal (never api-importable — cond 3). The
  scheduler + alert sink stay P1-T11; CI `integration` runs
  `migrate drift` and the api DB-gated suite (`adr/0007` conds 4 + 9
  asserted end-to-end).
- **Phase-1 backlog authored — `docs/roadmap/phase-1-backlog.md`**
  (2026-11-23). Phase 1 began without its planning doc — P1-T1 merged
  via PR #23 ahead of it — so this authors the missing backlog
  retroactively: P1-T1 recorded COMPLETE (evidence = the merge pointer;
  it folded the lookahead's catalog schema, business-identity schema,
  and migration-runner items into one card — numbering in the new doc
  is canonical over earlier 13-card sketches), P1-T2…P1-T13 drafted
  from the Phase-0 lookahead minus what T1 consumed (executor layer +
  ADR 0004, RLS-posture completion — production-pool isolation + drift
  skeleton, per-tenant auth + session rotation + ADR 0006,
  concurrent-retry-safe provisioning, entitlement snapshot →
  `TenantSetting` + ADR 0005, hash-chained audit service, `Money`
  wire/DB serialization decided once in `13`/`contracts`, web auth
  surface + `VITE_API_URL` consumer, e2e harness, ops hardening —
  pin policy + deferred `adr/0007` condition owners, tail docs), the
  pending-owner items D8/D13/D14/D16 + the merge-gating verification
  mapped onto the cards they touch, and the Phase-1 exit gate stated.
  Docs-only change — no code touched.
- **P1-T1 migration runner productized + Phase-1 schema foundation**
  (2026-11-23). The P0-T7 spike is ported into `packages/db/business`
  (never imported — ported): the apply engine (one contiguous
  `NNNN_<catalog|business>_<name>.sql` sequence, sha256 immutability
  gate, session-scoped `pg_advisory_lock`, per-migration transaction
  with `failed`-attempt ledger rows and resume semantics, a
  `-- migrate: non-transactional` header directive for future
  `CREATE INDEX CONCURRENTLY` steps), bootstrap (roles/schemas/ledger
  created before the default-privileges net + `REVOKE` heal, role
  `NOSUPERUSER NOBYPASSRLS` healing + assertions, owner-only-ledger ACL
  assertion, role passwords derived from the URL credentials), and the
  `migrate` CLI (`pnpm -F @myofficehrm/db-business migrate
  <bootstrap|apply|status|coverage|isolation|compat|reset>`) driven by
  env-only URLs (`MIGRATION_ADMIN_URL`/`MIGRATION_DATABASE_URL`/
  `BUSINESS_DATABASE_URL` — never wired into the api env, adr/0007
  cond 3). First real migration set (`migrations/0001–0021`): catalog
  `tenants`, `identity_stubs`, `platform_users`, `platform_sessions`,
  `entitlements`, `usage_records`, `provisioning_jobs`,
  `platform_audit_logs` (hash-chained shape per 03 §8),
  `platform_settings`; business identity `users` (full §3 field list +
  `deleted_at` per 03 §10), `password_history`, `user_tokens`, `roles`,
  `permissions`, `role_permissions`, `user_roles` (nullable scope
  columns), `sessions`, `mfa_recovery_codes`, `api_keys`,
  `authentication_events`, `password_policies` — every business table
  with `PRIMARY KEY (tenant_id, id)`, composite `(tenant_id, …)` FKs
  `ON DELETE CASCADE`, `ENABLE`+`FORCE` RLS and a `FOR ALL TO PUBLIC`
  policy using the SARGABLE `tenant_id = nullif(current_setting(
  'app.current_tenant_id', true), '')::uuid` predicate, plus explicit
  `app_runtime` DML grants. Checks productized as asserted tests +
  CLI: coverage (policy command/roles/expression structure + catalog
  enumeration + RLS-free assertion, exemptions via
  `migrations/policy-coverage.json`), isolation (self-seeding `chk-`
  fixtures through `app_runtime`; per-tenant sets, WITH-CHECK write
  rejection, unset-GUC zero, owner-under-FORCE zero, admin-sees-all),
  N/N−1 `compat/` replay. Drizzle `pg-core` table sets mirroring the
  SQL in `packages/db/{catalog,business}` (`drizzle-orm` + `pg` in the
  db packages only). One-shot `migrate` compose service (+ its
  Dockerfile) so `docker compose up` reaches a migrated schema; CI
  `integration` job now runs the productized runner — the spike stays
  runnable as the dated proof. No Phase-1 backlog file exists yet —
  this card's evidence lives here pending the owner creating one.
- **P0-T13 Phase-0 review remediation** (2026-11-23). Independent cloud
  review of `development@ea8b389`
  (`docs/reviews/2026-11-23-phase-0-review.md` — verdict "block Phase-0
  sign-off": 2 blockers, 8 should-fix, 2 nits) remediated finding-by-
  finding; the dated review file is added to `docs/reviews/` with this
  change. **Blockers:** migration-spike bootstrap now creates
  `catalog.schema_migrations` BEFORE the default-privileges net (plus
  `REVOKE ALL` for pre-fix databases) and asserts post-bootstrap that
  `app_runtime` holds no privilege on the ledger and both roles are
  `rolsuper=false`/`rolbypassrls=false`; the decision gate is recorded —
  `17` §9 D-th-1/2 decided (curated launch subset `default`/`teal`/
  `ember`/`graphite` — implemented via the `LAUNCH_SCHEMES` export the
  web picker consumes; names confirmed), D-th-3 deferred, D-th-4 → Phase
  4, `08` §8 fan-out decided intentional (spec amended to the real
  DAG), `08` §3 + `migration-runner.md` direction decided (old code
  against expanded new schema), D8/D13/D14/D16 marked **pending owner**
  (not invented). **Should-fix:** spike `rls`/`coverage` commands
  converted from prints to hard assertions (exact per-tenant row sets,
  closed-GUC zero, FORCE-governed owner zero; policy command + `PUBLIC`
  role + permissive + tenant-context expressions; catalog tables
  asserted RLS-/policy-free); `packages/types` defects fixed —
  ambiguous-wallclock resolver now enumerates every zone offset and
  returns the earliest instant (Berlin/Lord_Howe regressions added),
  `isTimeZone` rejects offset strings, `directionOf` resolves script
  via `Intl.Locale.maximize()` (`ha-NG`/`ku-TR` → ltr), bigint counts
  pass through `createTranslator` unconverted, `formatCurrency` follows
  the model's minor-unit table (MGA/MRU deliberate deviation); avatar
  initials moved to `text-accent-90` on `bg-accent-10` (AA ≥ 4.5 across
  all 30 scheme/mode pairs) and `validate-theme.mjs` gates that
  primitive pairing; boundary lint covers `.storybook/` + app-root
  configs, bans `shared/`→`db-catalog`, pulls spike sources into their
  own all-elements disallow, and the self-test asserts the expected
  policy per edge (21 → 28 cases); Compose `API_PORT` becomes the host
  publish port, `apps/web` ships an nginx SPA fallback, and the CI
  contract job detects `test:contract` scripts instead of echoing a
  placeholder; dev-dependency advisories cleared via
  `pnpm-workspace.yaml` overrides (`glob` 14, `effect` 3.22). **Nits:**
  T2–T5 + `762306c` backfilled below; T1–T5 gained retrospective
  evidence blocks; `v1`/`v1.1` trackers named in `docs/README.md`; ADR
  0003 supersession note added; `theming.md` overstatements corrected.
  Carried to Phase 1 (recorded, not implemented): pin-to-SHA/digest
  policy (owner-deferred), pool-isolation tests, provisioning
  concurrency, `VITE_API_URL` consumer, merge-gating verification,
  `adr/0007` drift audit + DEK/scoped-erasure ownership.
- **P0-T12 docs + spec hygiene — Phase 0 closed** (2026-11-23).
  `docs/architecture/theming.md` written — the explainer the
  architecture index reserved at Phase 0: the token pipeline
  (`colourmap.json` single source → `colours.ts` typed accessor →
  `scheme-css` Vite plugin → `virtual:schemes.css` → `index.css` role
  aliases + `@theme inline` map + base layer), the scheme model as
  built (15 named schemes; 5-step accent scale + shared-ladder neutral
  ramp per lt/dk; `dk` inversion keeps step = role; state = adjacent
  step or dedicated token, never opacity; `-foreground` pairs emitted
  AA-by-construction), the `applyScheme`/`resetScheme`/`currentScheme`/
  `initScheme` runtime API and the app-side `localStorage["mode"]`
  seam, consumers (`apps/web` ordered imports + inline pre-paint
  script; `apps/storybook` scheme + mode toolbar globals;
  `packages/ui` primitives; the `colourmap.json` subpath export
  serving non-DOM surfaces per `17` §7), and the tooling
  (`validate-theme.mjs` structure + WCAG AA gate wired as the package
  `test`; `generate-theme-tokens.mjs` emitting the generated
  `theme-tokens.md` reference). Phase-1 lookahead gains the **web e2e
  harness** card — spec `08` §6's scenario list is the backlog; runner
  choice + CI wiring are Phase-1 decisions; lands once a real surface
  exists. Index sync: `architecture/README.md` table corrected
  (`theming.md` written, `theme-tokens.md` generated,
  `migration-runner.md` written — its "planned" framing was stale);
  `docs/README.md` tree + changelog row; `spec/modules/README.md` and
  `adr/README.md` verified drift-free. Stale-identifier sweep
  (`db/tenant`, `TENANT_DATABASE_URL`, `ee/`, `DB-per-tenant`,
  `Prisma`) found no doc-level residue outside decision-log,
  changelog, dated-review and ADR-record context.
- **P0-T11 AGENTS.md sync + boundary-lint coverage** (2026-11-23).
  `AGENTS.md` layout rewritten to the real tree (apps `api`/`web`/
  `storybook`, all packages incl. `theme`/`ui`/`db`/`packs`
  placeholders, `tooling/`, and the root shape — compose, Dockerfiles,
  `ci.yml`); every boundary rule now carries an enforcement tag — 8
  lint-covered, 3 review-only (studio declarative JSON, expand-contract
  migrations, fictional-data-only) plus the symbol-level executor-export
  gap kept and tightened (`importNames` ban at Phase-1); the 4 tenancy
  rules tagged runtime (executor construction + RLS, not lint). New
  contributor/agent quickstart section. `tooling/eslint/
  api-boundaries.mjs` coverage extended `apps/api/src` → `apps/**/src` +
  `packages/**/src` — the DB-driver and `db-*` package bans now reach
  `apps/web`, `apps/storybook`, and every non-db package (new elements
  `app-storybook`/`pkg-theme`/`pkg-ui`/`pkg-packs`; symmetric
  `db-catalog`↛`db-business` bans per spec `03` §2/§11); `tooling/`
  stays uncovered by design. Lint self-test
  `tooling/eslint/boundaries.test.mjs` + `fixtures/` — 21 cases via
  `node --test` + the ESLint Node API, zero new deps — runs inside
  turbo `test`. `eslint-plugin-boundaries` pinned exact (7.4.4) — the
  enforcement layer's rule semantics must not float. Fixed a real false positive the extension surfaced:
  `apps/web` importing `@myofficehrm/theme/index.css` (subpath export)
  was denied as local `pkg-theme` — the `flag-as-external` pattern
  `@myofficehrm/*` cannot cross `/`; widened to `@myofficehrm/**`.
- **P0-T10 TZ/locale/money foundation** (2026-11-23). `packages/types`
  becomes real — `Money` as `bigint` minor units + branded ISO-4217
  `CurrencyCode`, the pair inseparable by construction (spec `03` §10);
  minor-unit exceptions table (0/3/4-exponent lists + MGA/MRU non-decimal
  specials modelled at exponent 2 with a documented 1/5-subunit
  deviation); `add`/`sub`/`negate`/`compare`/`equals`/`isZero`/`zero`
  with `CurrencyMismatchError` on cross-currency (conversion is a `15`
  §1 domain decision); `fromMajor`/`toMajorString`; `rescaleMinorUnits`
  exposing `half-up`/`half-even`/`truncate` — the per-component rounding
  primitive `15` §1 requires. Owner-timezone business dates (`03` §10):
  branded `LocalDate`/`LocalTime`/`TimeZone`, `localDateTimeToInstant`
  and `businessDateToInstantRange` (half-open `[start, end)`) via
  zero-dependency `Intl` parts-extraction — ambiguous fall-back
  wallclocks resolve to the earliest instant, spring-forward gaps and
  skipped dates (Apia 2011-12-30) roll forward to the first valid
  instant; `instantToLocalDate`/`todayIn`/`addLocalDays`; Temporal is
  documented as the migration target once stable in Node. Compile-time
  branded ids (`Brand<Name>` + 18 `new*Id()` UUID v4 factories) — value
  validation stays a schema-layer concern. i18n scaffold (`02` §8):
  `formatDate` with mandatory owner `timeZone`, `formatLocalDate`,
  `formatNumber`, `formatCurrency` (exact decimal-string operand —
  honours the minor-unit table, no float), `createTranslator` over a
  dictionary map (`{{param}}` interpolation + `Intl.PluralRules`
  categories), `directionOf` on CLDR RTL script/language sets. Vitest
  wired (`catalog:` devDep, `test: vitest run`) — first tests in
  `packages/*`; tsconfig split (typecheck-only vs `tsconfig.build.json`)
  so colocated `*.test.ts` never emit to `dist`.
- **P0-T9 docker-compose dev + self-host shape** (2026-11-23). Root
  `docker-compose.yml` — the canonical self-host install per spec `14`
  §1 (one compose file + Postgres; no Redis/S3/optional deps) — builds
  the P0-T8 production Dockerfiles: `postgres:18` (named volume at the
  18+ `VOLUME` path `/var/lib/postgresql`, `pg_isready` healthcheck,
  loopback-only `:5432`), `api` (env wired explicitly; both
  `CATALOG_DATABASE_URL`/`BUSINESS_DATABASE_URL` point at the single
  `myofficehrm` DB via the `postgres` service DNS — canon: `catalog` +
  `business` schemas in one physical DB), `web` (nginx on `:80` —
  bare-URL install; `VITE_API_URL` is now a Dockerfile `ARG` baked at
  build time, runtime injection deferred to Phase-1 config work).
  `.env.example` reconciled to the single-DB canon with a compose
  section (service-hostname URLs vs host-run-dev localhost). Bootstrap /
  migrations / first-tenant provisioning are intentionally NOT wired —
  the documented Phase-1 seam. Also fixes a latent `.dockerignore`
  defect found by the first local `compose build`: the `!apps/api`
  whitelist re-inclusions resurrected whole package subtrees, defeating
  the earlier `**/node_modules` exclusion — host junctions (dangling
  backslash symlinks on Linux) entered the context and clobbered the
  image's own install links. All exclusions now follow the whitelist;
  invisible to T8 CI (fresh checkout, no `node_modules`).
- **P0-T8 full CI pipeline** (2026-11-23). `.github/workflows/ci.yml`
  restructured to the spec `08` §8 stage order: `gate` (ubuntu/node 22 —
  install → format:check → typecheck → lint) as the single fast lane all
  expensive stages `needs`; `checks` (ubuntu+windows × node 22/24 — unit →
  build) keeps matrix breadth; `integration` runs the P0-T7 migration-spike
  fixture against a `postgres:18` service (bootstrap → apply → provision →
  coverage → rls → compat); `contract` self-activating placeholder
  (`pnpm -r --if-present test:contract`); `security-sbom` — CycloneDX via
  `anchore/sbom-action` + advisory-only `pnpm audit`, both uploaded as the
  `sbom` artifact; `images` — buildx multi-arch (`linux/amd64,linux/arm64`)
  builds of the new `apps/api`/`apps/web` Dockerfiles, build-only (no
  push/login). Dockerfiles are minimal multi-stage production shape
  (`node:22-alpine` + `pnpm deploy --prod` for api; vite build →
  `nginx:alpine` for web); root `.dockerignore` added.
- **P0-T7 migration-runner design + prototype** (2026-11-23). Design doc
  `docs/architecture/migration-runner.md` (first real explainer doc):
  numbered expand-contract steps in ONE coordinated sequence over the
  `catalog`/`business` PostgreSQL schemas in a single DB; `pg_advisory_lock`
  apply serialization; `catalog.schema_migrations` attempts-ledger;
  roles + schemas + ledger as a bootstrap/runbook step (not a migration);
  `app_migration`/`app_runtime` role separation with no `BYPASSRLS` on the
  migration role — cross-tenant data migrations iterate `set_config`
  tenant context; provisioning = one-tx `INSERT tenants` + tenant-scoped
  seed. Working prototype at `tooling/migration-spike/` (`pg` driver
  isolated there): fixture migrations from spec `03` v0.5,
  kill-and-resume, schema-policy coverage check (pass + rogue-table
  fail), per-role RLS isolation proof, one-tx idempotent provisioning,
  N/N−1 compat replay — session output recorded in its README.
- **P0-T5 `apps/web` React skeleton** (2026-11-23, backfill). Vite+React
  +TS consuming `packages/theme`/`packages/ui`; React Router + shell
  layout; dark-mode + scheme persistence applied pre-paint (`17` §6);
  `02` §11 folder conventions.
- **P0-T4 `apps/api` NestJS skeleton** (2026-11-23, backfill). `02` §5
  bucket layout with module + README boundary note per bucket;
  env-validated config; `/health` envelope endpoint; request-ID +
  error-envelope interceptors; boundary lint + vitest wired.
- **P0-T3 theme extraction** (2026-11-23, backfill). `colourmap.json`
  moved into `packages/theme` (single source) + `colours.ts` +
  `scheme-css` Vite plugin + base `index.css`; the 20 primitives in
  `packages/ui` verified against `17` §4 v0.2's alpha exception table;
  `apps/storybook` with scheme/mode toolbar globals; generated
  `theme-tokens.md` reference.
- **P0-T2 monorepo scaffold** (2026-11-23, backfill). pnpm workspace +
  Turborepo (`package.json`, `pnpm-workspace.yaml`, `turbo.json`) with
  `build/typecheck/lint/test/format` tasks; `apps/`, `packages/`,
  `tooling/` skeleton per roadmap §1.2; base pipeline seeded
  (`ci.yml` + `dependabot.yml` — expanded at T8).
- Repository bootstrap: spec canon under `docs/` (specs, ADRs, roadmap,
  reviews), agent rules (`AGENTS.md`), brand assets, and governance files.

### Changed

- **CI pipeline made cost-aware for private-repo Actions minutes**
  (2026-11-30, prepared on `feature/p3-review-fixes` — uncommitted
  pending owner review) — `gate` now owns centralized path detection and
  heavy lanes are job-level conditional rather than always fanning out:
  PRs run only applicable integration/e2e/contract/security/image lanes;
  `development` merge pushes reduce to gate + the applicable
  migration/RLS integration lane instead of repeating the full PR pipeline;
  `main` pushes and manual dispatches remain full-validation backstops.
  `checks` becomes the ubuntu/node-24 PR fast lane with Turbo
  `--affected` package selection; the os×node breadth moves to the new
  weekly/manual/main/toolchain-scoped `compat-matrix.yml`. Integration,
  contract, and e2e use filtered pnpm installs, the e2e lane caches
  Playwright browsers, the images job is split into closed api/web/migration-runner
  input sets (including the previously unvalidated migration image) and
  its buildx legs use GitHub Actions layer cache. The drift-audit fixture
  workflow keeps the same bootstrap→apply→drift validation but moves from
  nightly to weekly (Monday 02:37 UTC) with manual dispatch retained.
  Spec `08` → v0.6 records the applicability + merge-validation posture;
  spec `14` → v0.9 records the weekly drift-audit cadence; spec `00` →
  v0.5.8 and an ADR 0007 amendment keep the condition-5 cadence canonical.
- **P2-T1 review pass** (2026-11-25) — `SchemePicker` removed from
  header chrome: org colour scheme is admin-set per-tenant (`17` §9
  ThemeToken/config-as-data), not a per-user control — no reachable
  switcher until the Organization → Colour scheme card. `ModeToggle`
  re-landed as the prototype index page's icon button (Sun/Moon over
  the same `useDarkMode`/`localStorage["mode"]` mechanism — the
  Switch + "Dark" label version is gone). `TenantContextValue` +
  `GET /tenancy/context` extended to carry the catalog `name`
  alongside `slug` (the resolution read already selects it — the
  context just stopped dropping it; `job` contexts keep re-
  establishing by id only): the sidebar tenant card, breadcrumb, and
  menu workspace line render the organization display name (`slug`
  fallback), `data-testid` `tenant-slug` → `tenant-name`.
- **CI `images` job gated on image-relevant paths** (2026-11-24) —
  the multi-arch buildx steps (amd64 + arm64 under QEMU) now run only
  when the Docker layer's coverage surface changed: `**/Dockerfile`,
  `.dockerignore`, workspace manifests + `pnpm-lock.yaml` (the
  `pnpm deploy --prod` pruned install), and `ci.yml` itself. The job
  still runs on every PR so the required check reports green via a
  ~30 s filter pass instead of ~10 min of emulated arm64 time —
  src-level compile correctness is `checks`' job, not this one's.
- **F10 decided — ORM = Drizzle** (`docs/adr/0003-orm-selection.md`,
  2026-11-23). P0-T6 spike measured Prisma-client-per-tenant vs
  Drizzle-pool-per-tenant on the five roadmap §4 metrics across 200
  template-cloned tenant DBs: footprint/connection parity (Prisma 7's
  engine-free client removed the historical overhead objection), warm-pool
  p95 ~1.7× in Drizzle's favour, and Prisma's native `migrate deploy`
  shown unsuited to the mandated `Tenant.schemaVersion`-keyed,
  resumable fan-out runner (~7× slower per DB; P3005 on non-empty DBs;
  `migrate resolve` ceremony on mid-apply kill). Normative references
  moved Prisma → Drizzle (`03` §11, `02` §2, `AGENTS.md`, `08`/`09`/`14`);
  spec 03 renamed to `03-Database-and-Data-Access-Design.md`. Spike
  harness committed at `tooling/orm-spike/` (ORM deps isolated there;
  scratch artifacts gitignored).
- **F6 revised — shared business DB + PostgreSQL RLS**
  (`docs/adr/0007-tenant-data-placement.md`, 2026-11-23). Canon revision
  superseding DB-per-tenant as the default tenant-data placement
  (managed-Postgres DB-per-instance caps incl. free-tier 1 DB;
  instance-scoped PITR; fleet machinery cost) — **not a revert** of the
  original shared-schema supersession: mandatory RLS + `FORCE`, runtime/
  migration role separation, single `withTenant()` scoped-executor data
  path + platform executor, per-tenant DEK crypto-isolation,
  deployment-level isolation tiers, and CI/nightly `pg_policies` audit are
  the new defensibility conditions. ADR 0001 → partially superseded;
  ADR 0002 → amended; `00` §6 F6/F7/F13/F14 revised; docs/specs/roadmap/
  `AGENTS.md` swept; `packages/db/tenant` → `packages/db/business`,
  `TENANT_DATABASE_URL` → `BUSINESS_DATABASE_URL`. Executor homes are
  structural: `withTenant()` in `shared/`, platform executor in
  `catalog/` (never re-exported) — DB-driver imports denied to every api
  element except `shared/` via a closed source set in
  `api-boundaries.mjs`. ADR 0003/T6 stands as valid ORM evidence — its
  DB-per-tenant framing is dated context. Recorded capability
  regression: per-tenant ops are scoped row export/delete/crypto-shred,
  not drop-database.
- **Spec 03 entity amendments → v0.5** (`docs/spec/03`, 2026-11-23) —
  gap-fixes against `07` §1 auth requirements. Identity & access: `User`
  gains `normalizedEmail` (the `(tenant_id, normalizedEmail)` uniqueness
  key — `email` is display form), `emailVerifiedAt`, lockout state
  (`failedLoginAttempts`/`lockedUntil`) and `lastPasswordChangeAt`;
  invite/reset/email-verify tokens merge into one `UserToken` table
  (`status=invited` gains its backing store; per-type audit columns
  rejected at V1); new `PasswordHistory` (enforces
  `PasswordPolicy.historyCount`), `MfaRecoveryCode`, `AuthenticationEvent`
  (login auditing — separate from org `AuditLog`); `Session` gains
  `revokedReason`. Catalog: `IdentityStub.userId` value reference (no
  cross-domain FK). Org: `LegalEntity.code`/`taxNumber`/
  `logoFileObjectId`; `registrationNumber` → `businessRegistrationNumber`.
  People: `Employment.employeeNumber` (per-period, tenant-unique),
  `employmentBasis`, `probationEndDate`, `confirmationDate`; new
  `Termination` (structured record — `LifecycleEvent` keeps the event).
  Platform: new `NotificationTemplate` (tenant-edited,
  `(tenant_id, key, channel, locale)`-unique; studio ownership flagged
  for Phase-4 review). `07` §1 names the delivering entities → v0.4.

- **Org timezone fields require a named IANA zone** (2026-11-29,
  `feature/p3-leave-ledger` — P3-T3 review rounds). `tzField`
  (`org.dto.ts` — legal-entity, work-schedule, and location writes)
  now refines to a named zone via `isTimeZone`
  (`@myofficehrm/types`); previously any non-empty ≤64-char string
  stored. **Effect on existing data:** pre-existing non-IANA values
  are treated as corrupt inputs by the §5.2 business-date chain —
  `resolveBusinessZone` skips them to the next leg (work schedule →
  legal entity → UTC) instead of evaluating them. That includes
  UTC-offset strings such as `"UTC+05:30"`: Node can evaluate them,
  but they are not named zones under `03` §10's `Location.timezone`
  contract, so they resolve through the fallback rather than as an
  offset — an employee's leave "today" can never 500 on a stored
  value, and the carryover-expiry boundary never silently shifts on
  a corrupt zone.

### Fixed

- **Phase-3 review disposition (`feature/p3-review-fixes`, uncommitted
  pending owner review)** (2026-11-30) — the valid findings in
  `docs/reviews/2026-11-29-phase-3-review.md`: the platform-audit
  tamper case is transaction-scoped and rolls its forged row back, so
  repeated runs on one database no longer poison the append-only
  chain; the leave approval fixture derives “next Monday” in the
  fixture's `Asia/Colombo` business zone and freezes a Date-only
  boundary clock in the regression test; task-bound decision replay
  now explicitly requires the original decider or a §9.2-authorized
  reader before trusting the core's replay-hit (foreign principal +
  valid key → `409 APPROVAL_TASK_STATE`, with positive decider/reader
  controls); the e2e `globalSetup` restarts the disposable api process
  because its auth rate-limit buckets are in-memory, making immediate
  reruns converge without `down -v`. Hosted CI's `gate` failure is
  definitively characterized as account-level Actions billing/spending
  restriction (zero steps, `runner_id: 0`, GitHub's billing
  annotation), not an in-repo defect. Bookkeeping landed: D-P4-7
  per-type leave years, D-P4-8 `checklists.md` authorship, the §16/§17
  deferral sweep, `leave.cancelled.system` in leave.md v0.9.1, and
  P3-T10's real PR #76/`e48add9` evidence block.
- **P3-T9 review round 3 (PR #70)** (2026-11-30, same branch) — the
  third pass's 3 findings: the unread inbox's empty-with-cursor
  auto-load looped on failure (each failed fetch cleared `loadingMore`
  and re-fired — `error === null` now gates the effect, leaving the
  Retry action visible); a Retry after that failure raced the stale
  cursor — `load()` doesn't set `loadingMore`, so the effect could
  fire a second fetch whose response appended items the fresh first
  page already carries (`loadingMore` now held for EVERY fetch); and
  leg 11's browser Download click covered
  only the requester surface — the approver's ApprovalCard download
  handler is a different code path, now driven as mgr on `/approvals`
  (inbox card → Download → signed `/files/` URL + byte-for-byte).
- **P3-T9 review round 2 (PR #70)** (2026-11-30, same branch) — the
  second Devin Review pass's 4 findings: **a real download bug the
  browser leg caught** — `issueAttachmentDownload` unwrapped the
  envelope's `data` where the BFF ships `data.item`, so `url` was
  `undefined` and `window.open(undefined)` opened a stuck `about:blank`
  tab (Download never worked live — the service now reads `data.item`,
  fixing the requester AND approver paths); the spec's PNG fixture had
  a hand-assembled IDAT that fails decompression (replaced with the
  canonical decodable 1×1 pixel — a byte-for-byte download now also
  returns an image a viewer can open); the request-list anchor's
  `preventDefault` swallowed Ctrl/Cmd/middle clicks (the modified-click
  guard now falls through to native new-tab semantics); and the
  `?unread` inbox could show "all caught up" while a live cursor still
  held unread pages (empty-with-cursor now auto-loads instead of the
  empty state). Leg 11 gained the real browser Download click —
  `window.open` attributes the download event to the OPENER (probed
  live), asserting the signed `/files/` URL + bytes end-to-end through
  the web origin.
- **P3-T9 review round (PR #70)** (2026-11-30, same branch) — Devin
  Review's 13 findings addressed: **Bugs** — an open-ended LIVE
  policy window could never close (`WindowEndSheet` hid the picker
  while `openEnded` stayed checked; now future-only, the live sheet
  always requires an end date); a half-day draft switching to a
  no-half/hour type sent its hidden flags through the PATCH
  (`updateDraftRequest` preserves omitted fields →
  `LEAVE_HALF_DAY_NOT_ALLOWED` on the merged shape — the patch body
  now clears them explicitly); `/leave` request rows were unreachable
  by keyboard (the Type cell now carries a real anchor through the
  guarded nav — `08` §7's DoD); `Team` "Today" cleared the calendar
  without re-fetching when already anchored on today (skeleton
  forever — now a no-op); a read notification stayed in the
  `?unread` filtered list (the empty state never landed — unread
  mode now drops the row, cursor preserved); dev downloads opened
  the SPA, not the file (vite gained the `/files/` pass-through the
  production template has — signed links are root-relative);
  `PolicySheet` couldn't un-pick an end date (open-ended checkbox
  bound to `effectiveTo === ""`) and disabled the accrual-rate field
  without clearing it on "None" (rate clears with the frequency —
  the save gate's `rateWithNone` can no longer trip on a field the
  admin can't edit); `/admin/leave` gated on `leave:read` only —
  a `leave:false` build still opened it for an admin (the nav item
  + `RequireGate` now AND the `leave` module like the other leave
  surfaces); `formatRelativeTime` divided by the bucket's upper
  bound, not the unit — a 2-hour-old notification read "this hour"
  (each step carries its own `unitSeconds` divisor). **Analysis** —
  spec 13's contract table gained the two attachment rows (`POST
  …/attachments`, `POST …/{id}/attachment/download`) the BFF ships
  (v0.8); `scanning` attachments render the Download affordance on
  both surfaces — issuance re-drives a stuck scan server-side, so
  it IS the retry (`quarantined` stays terminal); the e2e suite
  gained the §11 round-trip leg (multipart upload → bound request →
  signed bytes through the web origin for requester AND approver),
  and `leave.spec.ts` row lookups now page the 25-row "Load more"
  list (cancelled/rejected residue stays listed — accumulated runs
  had pushed new rows to page 2).

- **Tailwind v4 `@source` gap — `packages/ui` was never scanned**
  (2026-11-25). v4 auto-detection covers only the importing
  project's root (`apps/web`), so every ui-only utility
  (`bg-popover`, `select-none`, `min-w-40`, `inline-flex`,
  `focus:`/`data-[disabled]` variants, status tints incl.
  `bg-warning/10`) was silently absent from built bundles — dropdowns
  rendered transparent, and the avatar's `items-center`/
  `justify-center` were inert (`display:block` → initials pinned
  top-left). Registered `@source "../ui/src"` in
  `packages/theme/index.css` — the single CSS entry every app imports;
  the avatar's initials span also gained `leading-none` for optical
  centering (verified dx/dy ≈ 0 at sm/md/lg).
- **`762306c` orm-spike build ordering** (2026-11-23, backfill). CI
  `build` runs `prisma generate` before `tsc` in `tooling/orm-spike` —
  the generated client is a compile input, so a fresh checkout failed
  typecheck without it.
