# myOfficeHRM — UX Surface Conventions

<!--
status: normative
version: 0.3
owner: product owner
depends-on: 00 (§3 non-negotiables, §9 change control), 02 (§10.1 optimistic
            concurrency — the rowversion contract), 04 (§11 design
            principle), 08 (§7 DoD — the AA product target), 13 (§1 ESS
            surface), 17 (§2 token taxonomy, §4 state derivation + contrast,
            §5 shape/elevation/typography — the visual foundation this doc
            never restates), config-engine (§7.5 record locks), adr/0009
last-updated: 2026-12-30
-->

## 1. Goal & Scope

One platform-owned UX layer powering every interactive surface — the admin
web app first, the ESS portal and every future module after it. This spec is
the **surface-behavior authority**: how screens compose, how records are
read and edited, how destructive actions are confirmed, how feedback reaches
the user, and how unsaved work is protected. `17` owns how things *look*
(tokens, schemes, typography); this doc owns how surfaces *behave*. Neither
restates the other.

**The platform-ownership ruling [DECIDED — 2026-12-21 owner ruling]:** the
platform owns common UX patterns, reusable components, and interactions —
including integration with the `02` §10.1 rowversion conflict machinery and
the record lock (§10.2). Core and premium modules MUST consume
these shared capabilities, never reimplement them. Where the platform lacks
a capability a surface needs, the gap is raised and the capability lands in
the platform layer — a local fork is a review blocker, not a solution.

The `myofficehrm-theme` repository is the design-system prototype and
working proof — several conventions below originate there. **This spec is
authoritative**; where the prototype and this spec differ, the spec wins and
the prototype is evidence of intent, not canon. **Prototype fidelity has
hard limits** [DECIDED — 2026-12-21 owner ruling]: fidelity guides
appearance and interaction shape; it never overrides concurrency handling,
unsaved-change protection, permissions, or accessibility. Those four are
non-negotiable platform behaviors — where the prototype is silent or
simplified (it is a mock: no conflict machinery, no permission gating,
demo-grade guarding), they apply in full, and where a conflict appears,
they win. Storybook
(`apps/storybook`) is the official preview and reference implementation for
shared UI components [DECIDED — 2026-12-21 owner ruling]: every shared
component ships stories running on hardcoded data that demonstrate its
contract states, verified across schemes and dark mode — the spec remains
authoritative over both.

In scope: the admin web application's surfaces — module screens, studio
builders, account/profile, auth-adjacent screens inside the shell — and the
shared component inventory they compose. Out of scope: business logic, API
contracts, permission semantics (domain specs own these), the marketing
site, and the mobile app's native surface conventions (`16`).

Normative language: **MUST** = required, **SHOULD** = expected unless a
reasoned exception is recorded in the surface's review, **MAY** =
permitted.

## 2. The Platform UX Layer

The platform UX layer is two things together:

1. **The shared component inventory** — `packages/ui`: primitives (button,
   input, dialog, table, …), compositions (PageIntro, StatusPill,
   ConfirmDialog, ReasonDialog, EmptyState, TableSkeleton, SortableHead,
   Pagination, Alert, Field, Stepper, UnsavedChangesDialog, …), and the
   surface scaffolds (§4, §5). Visual behavior follows `17`; this spec owns
   their *interaction* contracts.
2. **The shell's UX infrastructure** — the web shell's shared machinery:
   the navigation guard host (§8), the concurrency conflict machinery
   (§10), the toast channel, the error-envelope decoding surfaces consume.

Consumption rules:

- Module code MUST compose platform components for anything the platform
  provides — a hand-rolled duplicate of a platform primitive or pattern is
  a review blocker. Module code MUST NOT render raw HTML form controls or
  unstyled tables where a platform component exists (`<select>`, ad-hoc
  `<table>` markup, bespoke dropdowns); the platform component internally
  chooses its implementation — Radix, native elements, or otherwise — and
  that choice is the platform's alone [DECIDED — 2026-12-21 owner ruling].
- Text reaches components through props; module surfaces pass localized
  strings (i18n is a hard rule — no user-visible string literals in module
  code). Platform components MAY carry English fallback copy so they are
  demonstrable standalone in Storybook.
- Premium modules consume the same seam. A capability premium surfaces need
  that the platform lacks is a platform extension — never premium-local
  duplication (`00` §6 D21's seam principle applied to UX).
- Every shared component ships Storybook stories on hardcoded data covering
  its contract states (default, loading, empty, error, interactive,
  destructive) — the stories are the living reference implementation; this
  spec remains authoritative on conflict.

## 3. Overlays — Dialog for Decisions, Sheet for Detail

The prototype's rule is canon: **a dialog interrupts for a decision; a
sheet carries detail and editing.** Both trap focus, close on Esc and
overlay-interaction, and scroll-lock the page beneath.

- **Confirmations are mandatory, never optional.** Every destructive or
  security-sensitive action — delete, archive, purge, disable, revoke,
  force-unlock, cancel-and-discard — MUST route through `ConfirmDialog`
  (or `ReasonDialog` when the action carries a reason). `window.confirm`,
  `window.prompt` and `window.alert` are prohibited in product code. So is
  the bare-onClick mutation: significant actions route through a pending
  state that produces the dialog — nothing calls the API straight from a
  row or button click handler.
- Confirmation copy MUST name the consequence — what happens, to which
  record, and what does not survive it — in the product's own language.
  `destructive` styling matches severity: publishing is not destruction;
  archiving is.
- Non-destructive-but-significant actions (publish, submit, send) SHOULD
  confirm when the outcome is not trivially reversible; trivially
  reversible edits MAY save directly.
- Dialog validation failures stay inside the dialog — the operator corrects
  the input without reconstructing the intended action.

## 4. The Record-Sheet Convention

Detail records open in a **sheet**, read-by-default, edit-in-place. The
record sheet is the **default standard for record viewing and editing
across the product** [DECIDED — 2026-12-21 owner ruling] — the canonical
way any single record — employee, leave request, menu item, policy — is
inspected and edited. **Complex workflows MAY use full-page interfaces
where appropriate** [DECIDED — 2026-12-21 owner ruling]: multi-step
wizards, batch operations, and rich builders (the menu hierarchy editor is
the exemplar) legitimately need a page, not a panel. The sheet is the
default, never a straitjacket — and full-page interfaces still follow this
spec's editing, feedback, confirmation, and guard conventions unchanged.

Anatomy, top to bottom:

1. **Header** — the record-kind eyebrow (`EMPLOYEE PROFILE`) + close
   button.
2. **Identity block** — centered: avatar or leading visual, the record's
   display name, one-line subtitle context, `StatusPill` of the record's
   enumerated status, and the action row (visible only outside edit mode).
3. **Detail rows** — sectioned under a muted uppercase section label. Each
   row is a bordered strip: muted label left, bold value right. Rows for
   fixed facts (system ids, immutable dates) are never editable.
4. **Edit mode** — an explicit Edit affordance flips editable rows into
   controls (the same row, same position — the layout does not jump).
   Footers appear only while editing: ghost Cancel + bold accent Save.
   Cancel discards the draft and returns to read mode, restoring the
   newest server-authoritative baseline the platform holds — never the
   edit-start snapshot when a newer server version is already known
   [DECIDED — 2026-12-21 owner ruling]. Cancel never blocks on the
   network: it is the unfailing escape, so baseline freshness is owned by
   the platform's refresh policy (§10), not by the cancel action. It does
   not close the sheet.
5. **The unsaved-changes guard** — leaving mid-edit (close button,
   overlay, Esc, tab switch, record switch, route navigation) MUST route
   through `UnsavedChangesDialog`. Discard runs the leave; Keep editing
   drops it. There is no silent discard anywhere in the product.

The **`RecordSheet` scaffold** owns this contract: the editing/dirty state
machine, the guard, the identity-block and detail-row layout, the edit
footer. The consumer supplies the record's fields (label, value, optional
editor control), identity content, extra actions, and the save handler.
Save is async: resolution returns to read mode; rejection keeps the sheet
in edit mode with the failure surfaced inside it (§7) — edits are never
lost to a failed save. Surfaces with forms too complex for detail rows
(conditional logic, pickers with side effects) MAY compose bespoke bodies
inside the shell, but the read-by-default shell, the guard and the footer
conventions still apply.

Record-switching rule [DECIDED — 2026-12-21 owner ruling]: a sheet instance
serves one record, and switching records while dirty MUST route through the
platform-owned unsaved-changes guard before the current editor is discarded
— identical copy, identical dialog, no silent loss whether the user leaves
the sheet or moves to a different record. Only once pending changes are
resolved (discarded by confirmation, saved, or clean) may the sheet remount
for the next record; dirty state never carries across records in either
direction.

## 5. The List-Surface Convention

Index surfaces — directories, admin grids, request lists — compose one
shape, top to bottom:

1. **`PageIntro`** — eyebrow, title, one-line description, and the action
   slot: the primary action (`Add …`) in the bold accent treatment,
   secondary actions (export, import) in secondary styling.
2. **The toolbar** — icon-embedded search input, a filter toggle badged
   with the active-filter count, view switchers where the data has
   lifecycle buckets (Live/Archived).
3. **The filter panel** — collapsible; labeled controls in a responsive
   grid; a footer carrying removable active-filter chips, a ghost Reset,
   and the apply action. Filters over controlled vocabularies use
   pickers/selects — never free text (§6).
4. **The table card** — a header row (table title + count pill + one-line
   subtitle), then the table itself:
   - Column headers uppercase microtype; sortable columns use
     `SortableHead` — click cycles asc/desc with aria-sort.
   - Per-column typography is deliberate: identifiers muted, display names
     semibold, statuses always `StatusPill` (never raw text), timestamps
     through the shared formatting helper.
   - Rows are click targets that open the record (§4) — keyboard-focusable,
     Enter activates. Row-level actions live in the trailing overflow
     menu, permission-gated, destructive items visually marked; affordances
     that the server would reject are hidden, not disabled-teased.
5. **The state inventory** — every list implements all of:
   - *loading*: `TableSkeleton` rows whose cell shapes mirror the real
     columns;
   - *empty*: `EmptyState` with an explanatory hint and a recovery action
     (clear filters, create the first record) — never a void;
   - *error*: a persistent banner (§7) with retry posture — never a toast
     for load failure;
   - *loaded*: the rows.
6. **Pagination** — platform-standardized, module-chosen [DECIDED —
   2026-12-21 owner ruling]: the platform provides a small set of
   standardized pagination components, and modules choose the pattern
   their business requirements demand — paged navigation (position
   indication + forward/back) where direct access to slices matters,
   load-more continuation where append-style consumption fits (activity
   streams, notification feeds). Existing cursor-based APIs are preserved:
   the platform components MUST deliver these patterns over cursor
   pagination without unnecessary API changes, displaying totals only
   where the API already supplies them. What is prohibited is not any
   pattern but the ad-hoc kind — a hand-rolled pager outside the platform
   options is the defect, never the choice of a sanctioned one.

The **`ListSurface` scaffold** owns the composition — layout, toolbar,
table card, the state inventory wiring, the pagination chrome — with
column definitions (label, sortability, cell renderer, skeleton shape),
filter slots, and the §5.6 pagination pattern supplied by the consumer.
Consumers own data semantics (query parameters, filter application); the
scaffold owns presentation and state discipline.

## 6. Forms, Inputs & Controlled Vocabularies

- **`Field` is the stacked-form convention** — label, control, hint, and
  error compose in one unit; errors render at the field AND aggregate into
  the validation summary (§7). Required markers are consistent.
- **Controlled vocabularies are picked, never typed.** Any value drawn from
  a registry or vocabulary — routes, permission keys, field types, modules,
  icon names, access levels — MUST be chosen through a select or picker
  over the live vocabulary. Free-typed keys are a defect class: they
  typo, they drift, and they teach users to know things the system knows.
  Where a key must be authored (a new menu item's key), the platform
  derives it (slugification from the display label); hand-editing is the
  exception, not the path.
- **Selects are the platform `Select` family** everywhere [DECIDED —
  2026-12-21 owner ruling]. The platform chooses the implementation
  internally per context (Radix or native elements as appropriate);
  consumers never make that choice and never hand-roll dropdowns.
- **Multi-step flows** compose the `Stepper`: per-step validation before
  advance, a review screen of label/value rows, a success screen with the
  outcome and the next action.
- Dates use the platform `DatePicker`; files use the platform `FileUpload`.
  Placeholders demonstrate format; they are never the only instruction.

## 7. Feedback — Toasts Transient, Banners Persistent

The prototype's rule is canon: **toasts are transient; banners stay until
resolved.**

- **Mutation success** is a toast — never inline "saved" text stranded in
  the layout. The toast names what happened ("Profile updated"); detail
  goes in its description.
- **Persistent conditions** are banners (`Alert`): validation summaries
  (danger, `items` list), warnings that affect the current task, context
  the user must keep seeing (Studio's locked-by-other, read-only, demo
  environment), and load/save failures that block the surface. A banner
  stays until its condition resolves.
- **Validation failure** aggregates: a danger banner listing every problem
  in the product's own language — problem and recovery — with the field-level
  errors repeating at their controls. Never one-error-at-a-time whack-a-mole.
- **Save failure inside a record sheet** renders inside the sheet in edit
  mode (§4) — the draft survives, the banner explains, the retry is the
  same Save button.
- System-envelope errors decode to their intended meaning — never raw
  exception text, never a JavaScript type error wearing the UI (the
  `02` §10.1 client contract's plain-rejection rule applies to every
  error surface, not just conflicts).

## 8. Editing-State Protection — the Navigation Guard

**The navigation guard is platform-owned [DECIDED — 2026-12-21 owner
ruling]:** individual screens report unsaved changes; the platform handles
navigation protection.

- **One host.** `NavigationGuardHost` is the root of the route table, so
  it covers every screen, including those outside the app shell
  (`/account/security`). It owns the navigation-scope
  `UnsavedChangesDialog`, the pending exit, the router's only blocker and
  the browser's tab-close warning.
- **A screen reports, nothing more:** `useUnsavedChangesGuard(dirty)`. It
  MUST NOT render a navigation dialog, block the router or listen for
  `beforeunload` itself.
- **App-initiated navigation asks, the router blocks only Back/Forward.**
  Links, menus, the command palette and signing out go through
  `guardedLeave` / `useGuardedNavigate` / `useGuardedClick`. Redirects are
  never held back: a user whose session has ended must reach sign-in.
- **Replacing the record on screen is leaving it** (§4's record-switching
  rule) and goes through `guardedLeave` too.
- The record sheet's internal guard (§4 — close/overlay/Esc/tab-switch) is
  the same convention at component scope. A sheet that can close over
  another dirty editor asks about its own edits itself. One dialog, one
  copy, two lanes.
- A guard that outlives its dirtiness is a defect. The hook clears on
  save, discard and unmount; a sheet that stays mounted while closed
  reports `open && dirty`.

## 9. Structured Editing — Never Serialized Text

Users never hand-write raw JSON, pipe-delimited microsyntax, or
stringly-typed configuration [DECIDED — 2026-12-21 owner ruling, refined]:

- Configuration and structured content MUST be edited through structured
  controls — forms, pickers, lists, trees — with per-field validation.
  Human-capable syntax memorization is not an editing interface.
- **JSON inspection MAY exist as a read-oriented or advanced lane where
  justified** — diagnostics, copy-out, technical review — demoted from the
  primary editing path and never the only way to accomplish a change.
  Where an advanced JSON lane exists it validates before applying and
  reports schema errors in the product's language; it is a power lane,
  not the interface.
- Bulk creation and migration belong to the import/export lanes the
  platform already owns — never to paste-JSON editing.
- Server-driven configuration shapes (studio definitions) present their
  editable surface through their schema — the UI derives control types
  from the field's type and vocabulary rather than exposing the storage
  representation.

## 10. Concurrency & Locking Integration

The concurrency machinery is platform-owned interaction in both its tiers
[DECIDED — 2026-12-21 owner ruling] — consumed by every editing surface,
never reimplemented per module. The two tiers are distinct in status and
MUST NOT be conflated:

### 10.1 Current — optimistic concurrency (rowversion)

This tier is mandatory where adopted, and is the only concurrency
integration this spec's rollout depends on:

- Editing surfaces writing `rowversion`-preconditioned rows (`02` §10.1)
  MUST route saves through the platform conflict machinery (the
  concurrent-record controller family). A conflict surfaces the shared
  conflict-resolution modal with the surface's field labels; a bare
  conflict (no `current`) surfaces the server's rejection plainly — never
  fabricated merge state. The record-sheet save seam composes with this
  machinery; surfaces do not build parallel paths.
- **Conflict attribution** is platform copy: own-write ("You saved changes
  in another window."), named-user, and generic fallback — never raw
  actor ids.

### 10.2 Current — optional record lock

Available to any lockable record type (config-engine §7.5) [DECIDED —
2026-12-28]. It is optional: it MUST NOT become a prerequisite for a
surface, and tier one applies with or without it. Every part of it is a
platform interaction (`useRecordEditor`'s `lock` option); no surface
designs its own locking UX.

- The record opens read-only with an **Edit** button. Edit takes the lock
  and reloads the record, so editing starts from the latest version. Save,
  Cancel or leaving the page releases it.
- When someone else holds the lock, Edit opens `RecordLockDialog`: their
  name and the start time. The record stays read-only. There is no
  persistent banner and no heartbeat — a lock has no expiry.
- The dialog offers **Unlock** to users with `record-locks:unlock`, behind
  a confirmation that says what it means for the holder (§3).
- The **Locked records** administration page lists every record lock with
  the same confirmed Unlock. It never shows record contents.
- **Studio menus follow the same rules.** Cancel and Save end the edit
  session and keep the editing copy; **Discard editing copy** is a
  separate, confirmed action. An editor whose draft is not flat form
  values uses `useRecordEditLock`, the same lifecycle without the form.

## 11. Accessibility & Interaction States

- AA is a product requirement (`08` §7), not a per-screen decision; `17`
  §4 owns the contrast mechanics this spec does not restate.
- Every interactive element is keyboard-reachable; icon-only buttons carry
  aria-labels; table action columns carry screen-reader headers; rows that
  open records are focusable and Enter-activated.
- Focus rings are never suppressed; focus management follows the overlay
  contracts (trapped inside dialogs/sheets, restored on close).
- Every surface designs its full state inventory — loading, empty, error,
  loaded, permission-denied — before it is review-complete. Skeletons
  mirror the shape they replace; spinners are not a layout.
- Permission-driven affordance hiding is the convention: the server owns
  enforcement; the UI does not offer dead ends. Hidden affordances are a
  usability feature, never a security claim.

## 12. Adoption & Rollout

- **New surfaces MUST compose the platform scaffolds from day one** —
  there is no "we will align it later" lane for new work [DECIDED —
  2026-12-21 owner ruling: new screens follow the approved conventions
  immediately; existing screens migrate incrementally].
- **The scaffolds are built first, ahead of any surface migration**
  [DECIDED — 2026-12-21 owner ruling]: the shared list/view/edit
  scaffolding — `ListSurface` (search, filters, table card, the state
  inventory, pagination), `RecordSheet` (identity block, detail rows,
  edit-in-place, the guard), and the feedback primitives — is the first
  implementation deliverable, as platform components in the UI layer with
  component-level Storybook previews verified against the prototype's
  demonstrated shapes. Scaffold scope is strictly what the prototype
  demonstrates — no invented capabilities. **The Add Employee wizard is
  outside the scaffolding scope** [DECIDED — 2026-12-21 owner ruling]:
  the complete Employee Management experience (the creation wizard, the
  studio-form composition) is product-feature work that consumes the
  finished scaffolds later, not a precondition of them.
- **The prototype is the reference implementation** [DECIDED — 2026-12-21
  owner ruling]: the `myofficehrm-theme` repository's `feature/portal-ui`
  branch already demonstrates these conventions as working UI with
  hardcoded data — the employees directory and record sheet, the
  multi-step onboarding flow, the overlay/feedback/form patterns in the
  prototype gallery. Implementation refers to it directly; no page-level
  replicas are built in Storybook or elsewhere. Storybook remains the
  official preview for shared UI **components** (§2) — primitives and
  scaffolds, not pages.
- **The add-employee experience follows the prototype's multi-step
  onboarding/invite pattern** — a full-page wizard (the §4 complex-workflow
  carve-out): stepper with per-step validation, the review screen reusing
  the detail-row anatomy, a success screen alongside the transient toast.
  The prototype designs this pattern explicitly with employee-shaped
  content (Personal → Employment → Review, the invite email, 2FA
  enrollment copy); the directory's "Add employee" button was simply
  never wired to it.
- **Open design questions are settled in implementation sessions against
  the prototype reference** — chief among them the composition of a
  studio-resolved dynamic form inside the record sheet's edit mode (the
  live employee edit lane is studio-driven, and that configurability is
  the point of the studio module). Whichever shape it takes, it follows
  this spec's conventions and the prototype's demonstrated patterns.
- **Existing surfaces adopt per the rollout order** — highest divergence
  first, each adoption a reviewable unit:
  1. `employees` — rebuild to the prototype's canonical list+sheet design;
     the first migration, proving the scaffolds against the surface the
     prototype designs most completely.
  2. `studio fields` — structured editing replaces serialized config input
     (§9); the last raw-JSON editing surface in the product.
  3. `workflows`, `reports` — primitives, dialogs, lifecycle treatment.
  4. `leave`, `account`, `notifications`, `profile` — detail alignment
     (feedback lanes, sheet conventions, remaining gaps).
  5. `auth` — verification against the prototype auth designs, excluding
     the pre-auth sign-in family: the login page is the SaaS demo login, a
     marketing-style surface already final by design (pinned light in every
     theme — brand panel left, task form right) and not a migration target
     [DECIDED — 2026-12-21 owner ruling].
  6. `studio menus` — the residual JSON lane is demoted per §9.
- Adoption is behavioral, not cosmetic: a surface is aligned when its
  interactions follow this spec — overlays, editing, feedback, states —
  not when it merely uses the same tokens.
- Deviations a surface genuinely needs are raised and ruled as amendments
  here or recorded in the surface's review — never silent local invention.

## 13. Boundaries

- This spec owns interaction behavior on web surfaces. `17` owns tokens,
  schemes, shape, typography — visual behavior is never re-ruled here.
- API shapes, permission semantics, lifecycle machines, and business rules
  belong to the domain specs; this spec consumes them (surfaces hide
  dead-end affordances, they do not redefine them).
- The `02` §10.1 contract owns the concurrency wire semantics; this spec
  owns their presentation.
- **Extensibility is designed-in, not bolted on** [DECIDED — 2026-12-21
  owner ruling]: modules MUST use platform components and MUST NOT
  reimplement platform-owned functionality — but platform components carry
  documented properties, slots, and extension points, and customizing
  through them is legitimate, expected use, not a deviation. Legitimate
  business-specific requirements should not always require platform
  modifications: a surface composing a scaffold's slots for its own
  content, renderers, and actions is the system working as designed.
  What remains prohibited is the other kind of tailoring — forking the
  component, overriding its internals, injecting arbitrary markup or
  styles past the documented seams (`00` §3 applies to the UX layer too).
  When a genuine requirement no documented seam can express, it is raised:
  the platform extends, or the surface's composition is review-approved as
  a recorded exception — never silently invented.
