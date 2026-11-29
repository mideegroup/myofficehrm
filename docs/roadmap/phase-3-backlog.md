# Phase-3 Backlog — Leave

<!--
status: normative
version: 0.5.1
owner: product owner
class: process — execution-ready task list (spec 09 §11 task template)
depends-on: 00 (decision log — pending-owner items), 09 (§5 phase
            definition, §6 Phase-4 scope, §11 task template),
            spec/modules/leave (the build spec),
            adr/0007 (deferred conditions 11–12), roadmap/development-
            roadmap, roadmap/phase-2-backlog (gate carries + card
            format)
last-updated: 2026-11-30
-->

Spec `09` §5: "LeaveType · LeavePolicy (accrual, proration, carryover) ·
LeaveEntitlement/LeaveBalance · LeaveRequest (draft → submitted →
approved/rejected/cancelled) · LeaveAdjustment · **approvals via the
workflow engine** (`06` §1 core: instance + tasks + assignment; Phase 5
generalizes) · calendar · holidays · ESS self-service surface. Pipeline
contracts stubbed (05 §4: Leave→Attendance, Leave→Payroll,
Attendance→Leave)."

The normative build spec is `docs/spec/modules/leave.md` (P2-T12 —
authored per the roadmap §3 spec-one-phase-ahead rule). Cards reference
its section numbers (`spec §N` below) rather than re-deciding scope
here.

> **Cards describe what is LEFT** — the convention carries over from
> `phase-2-backlog`: each card is drafted from `09` §5 + the module
> spec minus what earlier phases already consumed (job runner +
> `consistency.check` consumer, outbox dispatcher, ScopeResolver +
> `resolveCoverage` delegation, ESS surface + capabilities machinery,
> FileObject AV pipeline + upload engine, seed/refresh permission
> path).
>
> **Card format** (per `09` §11 + the carried convention): Objective /
> Context / Requirements / Acceptance / Evidence-on-completion /
> Non-goals. Evidence blocks land on completion in the awaiting-review
> posture (`feature/*` branch + PR; `development` is PR-only).
>
> **UI convention:** leave web surfaces are net-new design on the
> shipped design system (`packages/ui`/`packages/theme`, the P2-T1
> chrome + nav-as-data gating) — no external prototype port exists for
> leave; nav entries gate on the `leave:*`/capability axes the spec
> defines.

## Inherited gate — carried from Phase 2

Phase-3 cards must not silently decide these. Status per `00` §6 —
provisional items follow the recorded default or stop and raise per
`00` §9.

### `adr/0007` deferred conditions

| Cond | Gate | Where it bites in Phase 3 | Ordering constraint |
|------|------|---------------------------|---------------------|
| 11 | Jobs carry `tenant_id` + re-establish `withTenant()` context | **DISCHARGED in P2-T9** — the runner contract is live; Phase-3 sweeps (`leave.accrual`/`carryover`/`carryover-expiry`/`presence`) are consumers of it, not new machinery | none — land on the registry |
| 12 | Scoped row export/delete + crypto-shred — acceptance: before first real tenant data / first DSR | Leave rows are the second real-data module — the scoped-erasure path MUST cover `employeeId`-keyed leave tables (spec §15: the CASCADE posture is the shred path) | **DISCHARGED in P2-T14** — the contract is `ERASURE_MANIFEST` (`packages/db/business/src/erasure-manifest.ts`): leave's eleven `employeeId`-keyed tables register an entry (scope/mode/FK position) in the same change that migrates them — the manifest coverage test fails a missing table, so registration is structural, not a reminder |
| 5 | Nightly `pg_policies` drift audit | regression-watch only: the eleven new tenant-scoped tables enter `policy-coverage.json` enumeration as they migrate (spec §14) | every card adding a tenant-scoped table updates the baseline in the same change |

### Pending owner (`00` §6)

| ID | Decision | Cards it touches | Blocking? |
|----|----------|------------------|-----------|
| D8 | Self-hosted push relay | none — Phase-3 notifications are in-app only (spec §12.2); push is a mobile-era concern (`16`) | no — decide before the first push consumer |
| D14 | Eventing (transactional outbox; in-process dispatch now, queue later) | `leave.*` is the second real consumer (`employee.*` first, P2-T6) — P3-T5/T6 emit on it | no hard block — cards follow the provisional default; choosing otherwise is a `00` §9 stop-and-raise |
| D16 | Docs home | none — recorded decided | no |

### Verification carried (owner action)

- **Merge gating** (`08` §8 — six lanes must gate merges): the
  recorded free-plan exception stands from Phase 1 — enforcement is
  the local `pre-push` hook + PR convention until the plan upgrades
  or the repo goes public.

### Spec findings to dispose (leave.md §17 — recorded, not edited)

P2-T12 authored four findings against `03` §6/§7 canon — each is an
**additive expand-contract amendment**, disposed at P2-T12 review;
all four survived and **landed in P3-T1** (migrations `0061`/`0064`/
`0067` carry them — `03` §6/§7 mirrors at its next edit):

| # | Finding | Disposition |
|---|---|---|
| F-LEAVE-1 | `leave_types.unit (day|hour) NOT NULL DEFAULT 'day'` — the type is the denomination point | **landed** — `0061` (column + CHECK + drizzle `default("day")`) |
| F-LEAVE-2 | `leave_requests.amount numeric(10,2)` — materialized charge frozen at submit | **landed** — `0067` (nullable pending the T5 write paths — the column exists, the freeze is a write-path rule) |
| F-LEAVE-3 | `leave_requests.idempotency_key` + `workflow_tasks.decision_idempotency_key` partial uniques — the `13` §5 replay contract | **landed** — `0067`/`0064` (the `0059` partial-unique precedent, `WHERE … IS NOT NULL`) |
| F-LEAVE-4 | `WorkflowInstance`/`WorkflowTask` column detail lands in spec §7.1 (`03` §7 lists names only) | **landed** — `0063`/`0064` carry spec §7.1 verbatim (`03` §7 mirrors at its next edit) |

### Phase-2 deferred cards carried (referenced, not re-litigated)

- **D-P2-1** — employee numbering policy + email identity rules
  (untouched by leave) — the `sign_in_email` ruling is its recorded
  open remainder (D20); discharge targeted early Phase 3 (D-P3-5).
- **D-P2-2** — "Ask MiDee AI" placement + execution model (V2; the
  `capabilities.ask` advertisement hook already exists).

---

## Task cards

### P3-T1 — Leave + workflow + notification schema foundation

**Objective:** the eleven tenant-scoped tables land (`leave_types`,
`leave_policies`, `leave_entitlements`, `leave_balances`,
`leave_requests`, `leave_adjustments`, `workflow_instances`,
`workflow_tasks`, `notifications`, `notification_preferences`,
`notification_templates` — spec §14) plus the `leave:*` permission-key
seeds, seeded leave types, and `leave.yearStart` TenantSetting.

**Context:** spec §14 carries the shaping notes — PK/FK postures
(employee refs CASCADE, type/policy refs RESTRICT, instance FK
RESTRICT, `subjectId` value-ref), grant postures (append-only ledgers,
`UPDATE(effective_to)` policies), uniques (`code_normalized` reserved
forever, balance key, partial live-instance unique, idempotency
partial uniques), `active` only on `leave_types`, §10 visibility layer
everywhere. The F-LEAVE findings (inherited gate above) are the
disposition this card consumes — expand-contract per `14` §3 (breaking
migration = defect). `policy-coverage.json` gains every table in the
same change (cond 5 carry). Seed lands `leave:*` keys via the
seed-refresh path (`tenant-admin` all; `manager` unchanged —
`{team:read, org:read}`, spec §9.1) + `ANNUAL`/`SICK`/`UNPAID` types +
`leave.yearStart = '01-01'` (spec §§2.1, 4.1).

**Requirements:** migrations expand-contract only; seeds idempotent +
re-runnable through the refresh path; no service code beyond the
schema package — service surfaces are T2+.

**Acceptance:** migrations apply clean on a fresh + populated tenant;
grants enumerated in `policy-coverage.json`; seeded rows present at
provisioning; `pnpm turbo build typecheck lint` + format gate green.

**Evidence (2026-11-28 — prepared on `feature/p3-leave-schema` @
`c23318d` + this card's diff, uncommitted pending owner review; the
landed SHA fills at merge):**

- **Eleven tables** — migrations `0061`–`0071` (one table per file, FK
  order): `leave_types` · `leave_policies` · `workflow_instances` ·
  `workflow_tasks` · `leave_entitlements` · `leave_balances` ·
  `leave_requests` · `leave_adjustments` · `notifications` ·
  `notification_preferences` · `notification_templates`. All
  `(tenant_id, id)` composite PKs, RLS + `FORCE` + the canonical
  tenant policy, §10 visibility layer everywhere, `active` ONLY on
  `leave_types` (spec §14). F-LEAVE-1…4 land in-migration:
  `leave_types.unit ('day'|'hour') NOT NULL DEFAULT 'day'`;
  `leave_requests.amount numeric(10,2)`; the `leave_requests.
  idempotency_key` + `workflow_tasks.decision_idempotency_key`
  partial uniques (the `0059` precedent); the §7.1 workflow column
  detail verbatim.
- **FK/unique postures (spec §14 verbatim)** — employee refs composite
  CASCADE; `leave_type_id` everywhere + `source_policy_id` RESTRICT;
  `workflow_tasks.workflow_instance_id` CASCADE;
  `leave_requests.workflow_instance_id` composite RESTRICT (the `03`
  §12 exception class); `attachment_file_object_id` RESTRICT;
  `subject_id`/`requested_by`/`created_by`/`actor_id` value refs (no
  FK). Uniques: `leave_types (tenant_id, code_normalized)` FULL —
  reserved forever, NOT partial; `leave_balances (tenant_id,
  employee_id, leave_type_id, period)`;
  `workflow_instances (tenant_id, subject_type, subject_id) WHERE
  status='pending'` — one live process.
- **Grants (spec §14 verbatim)** — `leave_entitlements` +
  `leave_adjustments` `SELECT, INSERT` exactly (append-only —
  REVOKE UPDATE,DELETE recorded in-migration); `leave_policies`
  `SELECT, INSERT` + column-grant `UPDATE(effective_to)`;
  requests/balances/workflow pair/notifications `SELECT, INSERT,
  UPDATE`; `leave_types` + notification trio standard DML. All eight
  restricted postures enumerated in `policy-coverage.json`
  `grantExceptions` (incl. `columns: {effective_to: [UPDATE]}` —
  the attacl baseline).
- **`03` amendments (spec §17's recorded disposition)** — `03` → v1.11:
  `LeaveType.unit`, `LeaveRequest.amount`/`idempotencyKey` land in §6;
  `WorkflowInstance`/`WorkflowTask` get their §7.1-mirroring shape
  block in `03` §7 (F-LEAVE-4's recorded "mirror at next edit").
- **`ERASURE_MANIFEST`** — all eleven registered in FK-safe order;
  new `via` kind `leave_request_subject` resolves the workflow
  instance's subject-binding (`subjectId` is a polymorphic value ref —
  bound ids are collected through BOTH arms of the request↔instance
  pair: `subject_type='leaveRequest' AND subject_id ∈ subject's
  requests` OR the FK `leave_requests.workflow_instance_id`, held by
  value BEFORE the requests' delete since the RESTRICT child-FK only
  unblocks afterwards; tasks die via the instance CASCADE, counted in
  the delete ledger). `subjectRelease` gains `workflow_tasks.
  assignee_employee_id` (a manager's erasure parks their assigned
  tasks to NULL per spec §7.3 — the requester's approval history is
  never the assignee's data). The file-refs collector + file-delete
  NOT-EXISTS guard now cover `leave_requests.
  attachment_file_object_id`. `SUBJECT_TYPE_LEAVE_REQUEST` /
  `WORKFLOW_TYPE_LEAVE_REQUEST` constants pin the §7.1 vocabulary
  across mint and collector. Subject export emits the collected
  instances' `workflow_tasks` with the bundle — the
  decidedBy/decidedAt/comment decision record is the subject's data;
  tasks the subject was merely ASSIGNED on others' requests stay out.
  The manifest test's FK-pair invariant list gained the 15 new edges.
- **`purgeEmployeeData` (runtime tier)** — the whole leave set is
  grant-exempt (no DELETE privilege anywhere in the module — the
  owner-tier engine is the shred path); `leave_requests.
  attachment_file_object_id` releases to NULL before the `fileObjects`
  delete (UPDATE is granted — the RESTRICT ref would otherwise block
  fixture teardown).
- **Seeds** — `leave:{read,write,approve,archive,restore,purge,
  hard-delete}` land in `SEED_PERMISSIONS`; tenant-admin + sysadmin
  hold all (the shared `SEED_ROLE_PERMISSIONS` map), `manager`
  unchanged. `SEED_LEAVE_TYPES` = §2.1's `ANNUAL`/`SICK`/`UNPAID`
  (`createdBy: null` system write); `leave.yearStart='01-01'` via the
  new `ensureTenantSetting` (DO-NOTHING — a refresh never clobbers a
  tenant-set value). `leave-queries.ts` carries the seed narrow
  surface (`ensureLeaveType` converging on the forever-code unique —
  all-states, never resurrects an archived starter type).
- **Lanes run (interim discipline — fresh scratch DB `p3t1` on the
  local postgres):**
  - `migrate bootstrap` + `migrate apply` — all 71 migrations apply
    clean on a fresh DB.
  - `migrate coverage` — PASS (11 new tables enumerated: RLS+FORCE +
    canonical policy each).
  - `migrate isolation` — all assertions pass; `dropTenantFixtures`
    walks the 56-table manifest cleanly at teardown.
  - `migrate compat` — 14/14 replay PASS (no `015` file — new tables
    add no contract-affecting shape; the inbound RESTRICT on
    `file_objects` can't fire for old code).
  - `migrate drift` — PASS; drift-injection sanity proven
    (`GRANT UPDATE ON leave_entitlements` → flagged
    `grant-unexpected`, revoked → PASS).
  - `pnpm -F @myofficehrm/api seed refresh` on a scratch tenant —
    three starter types land (system `created_by`), `leave.yearStart`
    =`'01-01'`, 7 `leave:*` keys bound to both admin roles (manager
    untouched); re-run converges idempotent.
  - `pnpm -F @myofficehrm/db-business test` — 19/19 (manifest
    coverage + FK-order invariants green).
  - `pnpm -F @myofficehrm/api exec vitest run
    src/erase.integration.spec.ts` — 6/6 incl. the new leave fixtures:
    bound instance dies through the subject's request, the sibling's
    parked-assignee task NULLs, attachment file refs collect.
  - `pnpm turbo build typecheck lint` · `pnpm test` · `pnpm
    format:check` — all green.

**Non-goals:** any runtime surface; the F-LEAVE dispositions
themselves (review output); notification derivation (T8 — schema
only here).

---

### P3-T2 — LeaveType + LeavePolicy admin surfaces

**Objective:** platform-REST CRUD + lifecycle for the two config
entities — `GET/POST /leave/types` · `GET/PATCH /leave/types/:id` ·
`:id/{archive,restore,purge,unpurge}` · `DELETE` (reference-gated
hard-delete); `GET/POST /leave/policies` · `GET/PATCH
/leave/policies/:id` (window-close only — spec §3.1).

**Context:** spec §2 (seeded set, code normalization + reserved-forever
unique, `active` posture, F-LEAVE-1 `unit`), §3 (effective-dated
versioning — successor closes the predecessor's `effectiveTo` in the
same tx, live-window fields immutable, `eligibility` JSONB grammar
validated at write per §3.3). Permission axes `leave:read`/`leave:write`
+ lifecycle keys (spec §9). Error codes `LEAVE_TYPE_CODE_IN_USE`,
`LEAVE_POLICY_OVERLAP` (spec §10.2 vocabulary).

**Requirements:** `03` §10 reference-entity transitions on the type;
policy non-overlap enforced app-side under a per-type advisory lock
(the delegation/compensation precedent); eligibility JSONB schema-
validated (reject malformed criteria `VALIDATION_FAILED`); audit rows
`leave.type.*`/`leave.policy.*` same-tx.

**Acceptance:** type lifecycle walks §10's transition set with
reserved-code re-use denied; a mid-flight policy POST closes the live
window atomically; overlapping windows 422; e2e covers admin-vs-
manager-vs-self authorization on every route.

**Evidence (2026-11-29 — prepared on `feature/p3-leave-admin` @
`development` tip `8d01392` post-T1-merge — uncommitted pending owner
review):**

- **Surface** — `apps/api/src/hrm/leave/` (controller/service/dto/
  errors) registered in `hrm.module.ts`; the shared-side
  `shared/leave/leave.repository.ts` (the `OrgRepository` mirror —
  hrm/ can't reach `db-business`) + all admin query helpers landed in
  `leave-queries.ts` (no second vocabulary file — T5 consumes the
  same constants).
- **Type routes (§10.1 verbatim)** — cursor-paginated list with the
  §10 view partition (`purged` sysadmin-role-gated); create
  normalizes `code` server-side + duplicate `code_normalized` →
  `LEAVE_TYPE_CODE_IN_USE` across ALL states (archived/purged holders
  named in `details.holderState`); the strict-insert leg
  (`convergeOnConflict: false`) makes a raced duplicate surface
  23505 → the domain error, never a silent converge onto a concurrent
  writer's row. PATCH edits config only — `code` rejected at the
  shape boundary naming §10; `unit` PATCH-able while unreferenced,
  frozen on first inbound reference (the recorded §2.2 ruling —
  policies/entitlements/balances/requests/adjustments all count).
  Lifecycle rides the shared `visibility-ops` engine (reference
  profile — archive writes `deleted_at + active=false`); hard-delete
  is the privilege OR-gate + zero-reference check → `LEAVE_REFERENCED`
  (the RESTRICT FK never fires — proven in spec).
- **Policy routes (§3.1)** — POST is the succession write: ONE tx
  under `pg_advisory_xact_lock(hashtext(tenant|type))` (per-type
  keying — a held lock on type A never queues type B's POST, proven
  owner-side); the comp-record rule absorbs exactly one overlap —
  the open-ended predecessor strictly before the new start — every
  other overlap → `LEAVE_POLICY_OVERLAP`. PATCH is the window-close
  ONLY: criteria/rate keys → `VALIDATION_FAILED` naming §3.1 (the
  `UPDATE(effective_to)` column grant is the physical boundary),
  live windows early-close, future-window ends reshape under
  non-overlap, closed windows are history. Audit names both
  succession sides (`closedByPolicyId` / `supersedesPolicyId`).
- **Eligibility (§3.3)** — `strictObject` grammar (unknown keys name
  themselves); `legalEntityIds` resolve to live LegalEntity rows via
  `OrgRepository` (§2.1's rule on config references — dangling /
  inactive → per-field `VALIDATION_FAILED`).
- **Authz** — real `AuthGuard` on real `LeaveController` metadata:
  admin (`leave:*`) passes, manager (`team:read`/`org:read`) and self
  deny on EVERY verb; `hardDelete`/`unpurge` asserted undecorated
  (§10's gates are not keys).
- **Rulings recorded in `leave.md` → v0.2** — the §2.2 frozen-axes
  boundary (`code` immutable by shape; `unit` reference-frozen) and
  the §3.1 PATCH boundary (`effective_to` sole writable — the grant
  IS the line; live=early-close only, future=end reshape, closed=
  history).
- **Lanes run (interim discipline — fresh scratch DB `leave_t2_spec`
  on the local postgres):**
  - `migrate bootstrap` + `migrate apply` — clean through `0071`.
  - `pnpm -F @myofficehrm/api exec vitest run
    src/leave.integration.spec.ts` — **23/23** incl. the DB-gated
    succession tx (pred closes at `newFrom` in one tx), the
    held-lock serialization proof + cross-type non-queue,
    concurrent-POST coherence (no double-close / overlap residue),
    `LEAVE_POLICY_OVERLAP` rejections, PATCH legality matrix,
    eligibility rejects, and the full §10 transition set.
  - `pnpm turbo build typecheck lint` · `pnpm test` · `pnpm
    format:check` — all green.
- **Post-review (2026-11-29, verdict approve — no blockers; nits
  landed same day):** `patchPolicy`'s lifecycle guard now checks
  `deletedAt` alongside `purgedAt` (§10 symmetry — both columns are
  structural carry-overs on policies; fixture-stamped rows now reject
  domain-cleanly rather than half-guarding); `carryoverCap` tightened
  `.min(0)` → `.positive()` (one spelling for "zero carryover" —
  `null`/absent — matching `rateField`; a literal `0` now
  VALIDATION_FAILEDs instead of storing a second spelling of NULL);
  `updateType` lazy-caches `leaveTypeReferences` across the unit-freeze
  check + deactivate warnings (one reference read per PATCH, not two).
  Leave spec re-run post-fixes: **23/23** on `leave_t2_spec`.
- **Environment:** the dev-DB drift attributed to `p1t9` was actually
  `myofficehrm` (the `.env` target — ledger `398a02d1f902` ≠ file
  `a3ac9421a9bf`; `p1t9` was a stale 27-migration relic that never
  applied 0052). Rebuilt `myofficehrm` (drop/create → bootstrap → all
  71 → `migrate drift` PASS → `provision` acme tenant on the fixed
  TENANT_FIXED_ID; seeds verified — 3 §2.1 types + 7 `leave:*` keys);
  stale scratch DBs dropped (`p1t9`, `myofficehrm_p2t9`, `p3t1`,
  `p2t13`, `erasure_scratch`, `leave_t2_spec`).

**Non-goals:** balance/entitlement surfaces (T3); accrual execution
(T6); web UI (T9).

---

### P3-T3 — Ledger engine: entitlements, balances, adjustments

**Objective:** the materialized-balance machinery + its admin
surfaces — `GET/POST /leave/entitlements` (manual grants), `GET
/leave/balances`, `GET/POST /leave/adjustments`; the §6.2 column
semantics + §6.3 write discipline.

**Context:** spec §6 — one balance row per `(employee, type, period)`
(lazy insert-or-read on the unique, `FOR UPDATE` serialization);
`entitled`/`adjusted`/`taken`/`pending` move only through causal rows;
`available` derived; `allowNegativeBalance` gate (§4.6) on every
write that would overdraw; `period` = business-date start under
`leave.yearStart` (§4.1); append-only grants posture (§14); carry-in
`carriedOver` semantics for T6.

**Requirements:** balance columns recomputed from Σ sources inside the
write tx (the row is a projection, never an input); `available`
excludes `expiryUnposted` — the unposted carry-expiry residue (§4.6's
term: a request can never consume expired-but-unadjusted carry in the
boundary↔sweep gap); manual
entitlement/adjustment posts emit `leave.entitlement.posted`/
`leave.adjusted` + audit (`actorId` user or NULL-system); reads are
`leave:read` + scope-intersected; `LEAVE_INSUFFICIENT_BALANCE` 422
per the flag.

**Acceptance:** a manual grant + adjustment + request-shape fixture
produces exact materialized columns; concurrent same-key writes
serialize on the row lock (spec proves no lost update); outbox + audit
rows land in the causal tx.

**Evidence (2026-11-29 — prepared on `feature/p3-leave-ledger` @
`development` tip `f21d696` post-T2-merge — uncommitted pending owner
review):**

- **Spine (`packages/db/business/src/leave-ledger.ts`, new)** — the
  §6.3 discipline as one seam every ledger write flows through:
  `ensureLeaveBalance` = `INSERT … ON CONFLICT DO NOTHING` then
  `SELECT … FOR UPDATE` (the row lock IS the serialization point —
  insert-or-read race converges to ONE row, proven in spec);
  `recomputeLeaveBalance` SETs each of `entitled`/`adjusted`/`taken`/
  `pending` from its §6.2 Σ-source inside the caller's tx — a
  projection, never a `+=`. §4.1 helpers: `amountToQuanta`/
  `quantaToAmount` (integer counts — day→0.5, hour→0.25; off-quantum
  rejects, never rounds), `leavePeriodStart`/`assertPeriodAligned`
  against the `leave.yearStart` TenantSetting (`'01-01'` default).
  §4.6 `expiryUnpostedQuanta` verbatim — live-policy
  `carryoverExpiryMonths` ∧ `today ≥ periodStart + N months` ⇒
  `max(0, residueNow − |posted 'carryover-expiry'|)`; self-converging
  once the sweep's adjustment lands inside `adjusted`.
- **Repositories** — `LeaveRepository` gains the tx-parameterized
  ledger wraps + re-exports the pure helpers/row types (hrm can't
  reach `db-business`); `findLeaveTypeByIdForNoKeyUpdate`,
  `findLeavePolicyByIdForNoKeyUpdate`,
  `findEmployeeByIdForNoKeyUpdate` added for the reference-validation
  lock level.
- **Routes (§10.1 verbatim)** — `GET/POST /leave/entitlements`,
  `GET /leave/balances`, `GET/POST /leave/adjustments`. GETs ride
  `assertLedgerReadable` (`leave:read`/`team:read` coverage via
  `resolveCoverage`, OR own-employee self reads — §9.2's independent
  axes, so no decorator on the GETs); POSTs are
  `@RequiresPermissions("leave:write")` + `assertLedgerWritable`
  (scope coverage + live-employee check →
  `employeeInactiveReference`). `employeeId` is required on all three
  GETs per §10.1; missing/out-of-scope employees answer 404 (the
  scope answer, not existence). Cursor = `(created_at, id)` keyset
  decoded through `extract(epoch)` — µs-exact, no ISO-truncation
  boundary duplicates.
- **Writes (ONE tx each)** — `postEntitlement`: live employee + live
  type (`findActiveLeaveTypeById`) + aligned period + on-quantum
  `amount > 0` + `carriedOver ∈ [0, amount]` + same-type live
  `sourcePolicyId` → insert → ensure+recompute →
  `leave.entitlement.posted` outbox (§12.1 verbatim) → audit
  `leave.entitlement.posted` with `newValues.balanceDelta`.
  `postAdjustment`: same guards + signed non-zero on-quantum amount +
  `manual | correction` reason (the zod enum IS the sweep-word gate —
  `carryover-expiry` never enters via a user post) + `actorId` =
  posting user → §4.6 gate on negative posts (`assertSpendable` —
  overdraw needs the type's `allowNegativeBalance`, no admin bypass)
  → insert → recompute → `leave.adjusted` outbox + audit
  `leave.adjustment.created` (the namespace split is verbatim §12.1
  vs §12.3). The balance row itself is never separately audited.
- **`available` is derived, never stored** — `GET /leave/balances`
  returns the materialized columns + `available` computed on read
  (`expiryUnposted` included via the batched derivation — one live-
  policy + one expiry-Σ read per page, not per row).
- **Lanes run (interim discipline — fresh scratch DB `leave_t3_spec`
  on the local postgres, `migrate bootstrap` + `apply` clean through
  `0071`):**
  - `pnpm -F @myofficehrm/api exec vitest run
    src/leave.integration.spec.ts` — **36/36** incl. exact-Σ columns
    on a grant+adjustment+request fixture, the held-lock
    serialization proof (owner `FOR UPDATE` + a racing post → both
    land, full Σ), the insert-or-read race converging to ONE row,
    same-tx atomicity (a CHECK-tripped post leaves no balance/outbox/
    audit residue), the `expiryUnposted` boundary fixture + post-
    sweep self-convergence, `LEAVE_INSUFFICIENT_BALANCE` on flag-off
    overdraw + flag-on honest negative, the admin-vocabulary reason
    gate, and the admin/scoped/self deny matrix on all five routes.
  - `pnpm turbo build typecheck lint` · `pnpm test` · `pnpm
    format:check` — all green.
- **Post-review (2026-11-29, verdict approve — no blockers; findings
  fixed same day):** `findEmployeeByIdForNoKeyUpdate`'s comment
  corrected — NKU↔NKU DO conflict (concurrent posts on one employee
  serialize on the row); the real distinction vs FOR UPDATE is FOR
  KEY SHARE compatibility. `findLeavePolicyLiveAt` flipped to
  `effective_from DESC` — the batch twin's Map-overwrite already kept
  latest; both helpers now pin the same row and the "latest start"
  comment is true. `deriveAvailableBatch`'s `?? "day"` fallback
  replaced with an explicit invariant throw — RESTRICT +
  zero-reference hard-delete keep the type row while balances
  reference it; a silent "day" default would mis-quantize an hour
  type. `insertLeaveRequest` left in the ledger-writes section as
  documented — it IS the T5 submit seam; a fixture-seam move would
  only be moved back. Re-verified: typecheck/lint/format clean,
  `leave.integration.spec.ts` 36/36 on `leave_t3_spec`.

**Non-goals:** accrual/carryover sweeps (T6 — this card ships the
primitives they post through); request writes (T5); ESS reads (T7).

---

### P3-T4 — The approval core: `WorkflowInstance`/`WorkflowTask`

**Objective:** `platform/workflows/` — the minimal approval
abstraction Phase 5 generalizes (spec §7): instance/task repositories,
the mint seam (one linear `approval` task per instance), the decide
seam (assignee | `resolveCoverage` delegate | `leave:approve`
override), parked NULL-assignee pool, status derivation.

**Context:** spec §7.1 shapes verbatim (`type`, `subjectType`/
`subjectId` value-refs, `workflowDefinitionId NULL`, task `sequence`/
`kind`/`assigneeEmployeeId`/`decidedBy`/`comment`), §7.2 the Phase-5
boundary (NO definitions graph, conditions, SLA, escalation, chains —
under-specify rather than invent), §7.3 resolution (managerId mirror →
live-employee check → NULL park; delegation at decide-time via
`resolveCoverage(assignee,'leaveApprovals',today)` — never a mint-time
retarget), §7.4 exclusions. `06` §1: this is THE abstraction — no
leave-bespoke approval table.

**Requirements:** domain-agnostic — the leave binding is `type
'leave.request'` + subject registry entry, nothing in the core imports
`hrm/leave`; decision writes land `workflow.task.decided` audit +
instance status derivation in one tx; `decision_idempotency_key`
replay returns the recorded outcome, foreign reuse 409
`APPROVAL_TASK_STATE`-class; reject requires `comment`.

**Acceptance:** a non-leave fixture subject (spec registry stub)
mints/decides identically to leave — the generic shape proven;
delegate decide records `decidedAsDelegateOf`; parked tasks answer to
`leave:approve` principals whose scope covers the subject employee
(the pool is scope-bounded, §7.3 — never an unfiltered pool); a
decided task rejects re-decision.

**Evidence (2026-11-29 — prepared on `feature/p3-workflow-core` @
`development` tip `958b2f7` post-T3-merge — uncommitted pending owner
review):**

- **The subject registry — §7.1's "generic binding" made concrete**
  (recorded in leave.md §7.1, spec → v0.3): the core carries NO
  subject vocabulary; every approval-bound subject registers ONE
  `WorkflowSubjectBinding` — `{subjectType, type, overridePermission,
  delegationScope, readPermission, resolveSubjectEmployeeId,
  resolveAssigneeEmployeeId}`. The three keys carry §7.3's path-3
  override + parked-pool bound (`overridePermission`), the decide-time
  delegation coverage read (`delegationScope`), and §10.1's inspection
  axis (`readPermission`); the two in-tx resolvers answer who the
  subject belongs to + who is accountable. Registration rides
  `WorkflowCoreService.registerSubject` — the
  `OutboxService.registerHandler` precedent (code-level bindings,
  never configuration); `clearSubjects` is the spec seam. T5's leave
  binding registers `leaveRequest`/`leave.request`/`leave:approve`/
  `leaveApprovals`/`leave:read`; the spec's fixture registers a stub —
  **the generic shape is proven by a non-leave subject minting/
  deciding identically**.
- **Query layer (`packages/db/business/src/workflow-queries.ts`,
  new)** — vocabulary-free append-literate helpers on the P3-T1
  tables: strict instance+task inserts (the partial-unique race
  surfaces 23505 for the caller's domain error), `FOR UPDATE` on the
  instance (the decide/cancel serialization point — the
  `ensureLeaveBalance` precedent), task reads by instance/assignee/
  parked + the task+instance join the resolvers consume, the
  grant-shaped decide update (decision columns only), the §7.1
  derivation write (`status`+`completed_at` only), the cancel cascade,
  `findTaskByDecisionKey` (F-LEAVE-3's store read). Exported from
  `index.ts`; `isUniqueViolation` re-exports through the repository
  (the `LeaveRepository` seam — domain buckets never reach
  `db-business`).
- **`shared/workflows/` — the callable engine** (the element matrix
  denies `hrm → platform`; `shared/` is where every bucket's write tx
  reaches): `WorkflowRepository` (the `LeaveRepository`-pattern
  tx-parameterized mirror) + `WorkflowCoreService`:
  - `mint` — registry resolver → live-employee check (`deletedAt IS
    NULL` ∧ `status ≠ 'separated'`) → assignee or NULL-park; instance
    `pending` + exactly ONE task `sequence=1, kind='approval'` (§7.2);
    the pending-instance race maps 23505 →
    `WORKFLOW_INSTANCE_PENDING` (409). Delegation resolves at
    DECIDE-time, never here — a post-mint delegation still covers.
  - `decide` — under the instance's `FOR UPDATE` lock: reject-without-
    comment → 422 `VALIDATION_FAILED` FIRST; F-LEAVE-3 store check
    BEFORE state+authority (same task+key+decision → recorded outcome
    `replayed: true`; same key other shape →
    `APPROVAL_TASK_STATE`-`idempotency-key-foreign` 409 — a replay
    never turns into a 403 when live acting power has lapsed);
    non-pending → `APPROVAL_TASK_STATE` 409; the three §7.3 paths —
    assignee / delegate (`decidedBy` = the REAL user, audit
    `decidedAsDelegateOf`) / scope-covering override on the SUBJECT
    employee (audit `override: true`) — none → `APPROVAL_NOT_ASSIGNED`
    403. Parked tasks (NULL assignee): paths 1–2 vacuous, ONLY the
    bound override decides. Same tx: decision write → §7.1 derivation
    (rejected→rejected terminal / all-approved→approved /
    `completedAt` on terminal) → `workflow.task.decided` audit on the
    TASK row (the subject-row audit — `leave.request.approved` — is
    the caller's composition; §12.3's "each entity's trail is its
    own").
  - `cancel` — instance `cancelled` + pending tasks `cancelled` +
    `workflow.instance.cancelled` audit under the same lock. §8.1's
    spine has TWO rows and both ride it: `pending → cancelled` AND
    `approved → cancelled` (withdrawal — the decided task keeps its
    record; `previousStatus` is audited); `rejected`/`cancelled` →
    `WORKFLOW_INSTANCE_STATE` 409 (immutable history).
  - `listParked` — the scope-BOUNDED pool T7 wires: pending NULL-
    assignee tasks whose resolved subject employee is covered by the
    actor's `overridePermission` bound — an unresolvable subject or
    unregistered subjectType answers as if the row didn't exist
    (existence-disclosure posture, §7.3).
  - `getInstance` — §10.1's read gate: `requestedBy` = caller (own-
    record axis) OR the subject employee covered by `readPermission`
    scope; else 404 (anti-leak — an uncovered caller never confirms
    existence). No `@RequiresPermissions` — the OR isn't expressible
    as a flat decorator.
- **`platform/workflows/` — the module home** (thin, the
  `platform/access` pattern): `WorkflowsModule` registered in
  `platform.module.ts`; `GET /workflow/instances/:id` (+ tasks) —
  wire-mapping only, delegates to the core.
- **Error vocabulary** (`shared/workflows/workflow.errors.ts`) —
  `WORKFLOW_INSTANCE_PENDING` + `WORKFLOW_INSTANCE_STATE` (409 class),
  `APPROVAL_NOT_ASSIGNED` (403 — §10.2 verbatim),
  `APPROVAL_TASK_STATE` (409 — §10.2 verbatim; `details.reason`
  distinguishes `already-decided` / `not-pending` /
  `idempotency-key-foreign`), `NOT_FOUND` (404 anti-leak).
- **Lanes run (interim discipline — fresh scratch DB
  `myofficehrm_p3t4_scratch` on the local postgres, `migrate
  bootstrap` + `apply` clean through `0072`):**
  - `pnpm -F @myofficehrm/api exec vitest run
    src/platform/workflows/workflows.integration.spec.ts` —
    **12/12** on a NON-LEAVE stub subject (`specRequest`) +
    `workflows.controller.spec.ts` **3/3** wire-mapping: assigned
    mint (live manager keeps), parked mints (separated + absent
    candidates), the one-live-process partial unique → domain 409,
    assignee / delegate (`decidedAsDelegateOf` audited, `decidedBy` =
    the real user) / covering-override (`override: true` audited)
    decides, stranger → `APPROVAL_NOT_ASSIGNED`, parked pool — outside
    holder neither sees (`listParked`) nor decides (403) / covering
    holder sees+decides, idempotent replay `replayed: true` unwritten
    + foreign-reuse 409 (other task AND other decision shape) +
    re-decision 409, reject-without-comment 422 then comment→
    rejected terminal, cancel cascade + `workflow.instance.cancelled`
    audit + terminal-instance 409s, `GET` gate — requestedBy reads /
    covering `spec:read` reads / stranger 404s.
  - `pnpm turbo build typecheck lint` · `pnpm test` · `pnpm
    format:check` — all green.
  - **`06` §1 grep-verified** — zero `hrm/leave` imports or leave
    vocabulary in `workflow-queries.ts`, `shared/workflows/`,
    `platform/workflows/` (doc-comment references + the
    `leaveApprovals` delegation-scope enum + the `onLeave` employee-
    status literal only — shared machinery, not domain code).
- **Post-review (2026-11-29, verdict approve — no blockers; findings
  disposed same day):**
  - **Replay scope recorded** — the reviewer asked whether the
    F-LEAVE-3 replay is actor-scoped; the 0059/ledger precedent it
    derives from is SHAPE-scoped (the key is claimed by the write's
    shape — `createdBy` is never compared — and a replay only READS
    BACK the recorded outcome, never writes through it), so the
    `(task + key + decision)` capability posture is verbatim
    precedent, not a deviation. Recorded in the `decide` F-LEAVE-3
    comment.
  - **`mint` filer param** — `createdBy` no longer conflates filer
    with requester: `WorkflowMintInput.createdBy` defaults to
    `requestedBy` (self-filed mints carry one value) so T5's
    admin-filed `leave:write` path can name the acting admin —
    spec-asserted.
  - **N+1 `listParked` + the early-shipped reads** — dispositions:
    bounded-by-pool-size resolver reads stay (a batch resolver
    contract is T7's optimization if the inbox reads hot);
    `findPendingWorkflowInstanceBySubject` /
    `listWorkflowInstancesBySubject` /
    `listPendingWorkflowTasksByAssignee` are T5/T7 seams shipped
    early by design (documented in their comments).
- **Post-review (PR #65 — devin-review lane, 3 findings, all
  addressed):**
  - **Real fix — `approved → cancelled`:** the reviewer caught that
    §8.1's withdrawal row (and §8.3's separation cascade riding it)
    needs instance cancel on `approved`, not just `pending`. `cancel`
    now accepts `pending|approved`; `rejected`/`cancelled` stay
    immutable. Decided tasks keep their record (the cascade moves
    pending only); the audit carries `previousStatus`. Spec coverage
    added — approve→cancel lands with the task still `approved`,
    rejected-instance cancel 409s.
  - **Teardown sweep — cancel-to-terminal:** §14 revokes DELETE on
    both workflow tables, so the spec can't delete residue — it now
    tracks every minted instance and `cancel`s the still-pending ones
    in `afterAll` (the only cleanup the runtime grant reaches). No
    parked NULL-assignee rows linger in the pool on a reused DB;
    terminal residue is history like every module's.
  - **Controller wire-mapping spec added:** `workflows.controller.spec`
    — non-DB unit spec over a stubbed core: the `uuidParam` gate
    answers `VALIDATION_FAILED` before the core, DTO serialization
    (dates→ISO, nulls), the `{data,requestId}` envelope, and 404
    passthrough. HTTP-level coverage stays the `tooling/e2e` lane's
    convention (no api spec runs supertest).
- **Post-review (PR #65 r2 — devin-review lane, 2 findings, both
  addressed):**
  - **Teardown gated on `pending`** — widening `cancel` to `approved`
    made the r1 sweep cancel approved fixtures (unnecessary withdrawal
    audits; approved rows sit outside the pending pool already). The
    sweep now reads the instance and cancels only `pending` — exactly
    the pool-draining job it exists for.
  - **Replay pair documented + pinned** — `{task = RECORDED,
    instance = LIVE}` is deliberate: the recorded outcome is the
    DECISION (task-level, immutable); the instance is live truth — a
    post-withdrawal replay honestly answers `task: approved` +
    `instance: cancelled`, and `replayed: true` is the caller's
    no-write signal (a replayed decide never re-emits the domain
    event). Recorded in the `decide` F-LEAVE-3 comment; spec
    asserts the pair after approve→cancel→replay.
- **Post-review (PR #65 r3 — devin-review lane, 1 finding,
  addressed):** the replay tests now assert the store check is
  READ-ONLY — exactly one `workflow.task.decided` audit row per task
  after replay (same-shape replay AND post-withdrawal replay); a
  second row would mean the replay re-fired the decision write.

**Non-goals:** the `leave.request` mint call-site (T5 wires submit);
any Phase-5 machinery (definitions/nodes/conditions/SLA — spec §7.2's
explicit boundary); the ESS `/approvals` routes (T7).

---

### P3-T5 — LeaveRequest write paths + the separation consumer

**Objective:** `hrm/leave/` request lifecycle — create/submit/cancel
per spec §8.1's transition table, day-counting per §5, the
`employee.resigned`/`employee.terminated` outbox consumer per §8.3.

**Context:** spec §5.1 composition (day vs hour, half flags, single-
date hour requests), §5.2 chargeable-day computation (`weeklyPattern`
+ `holidays` + `workScheduleId`/`holidayCalendarId` reads,
`LEAVE_SCHEDULE_MISSING`), §5.3 overlap (day-equivalent per-date cap),
§5.4 period boundary, §8.1 write spine (request + `pending`/`taken`
moves + instance mint + outbox + audit in one tx), §8.2 actors (self /
admin-filed `leave:write` / `leave:approve` override decide), §8.3
separation cascade (open requests → `cancelled` reason `separation`).
Platform routes `GET /leave/requests…` + `POST` + `/:id/cancel` +
`/:id/decision` (spec §10.1). Attachments per §11 (upload-engine
reuse, `attachmentFileObjectId` ref, `LEAVE_ATTACHMENT_REQUIRED`).

**Requirements:** `amount` computed server-side + frozen at submit
(F-LEAVE-2); eligibility evaluated at submit (`LEAVE_NOT_ELIGIBLE`);
balance gate at submit + re-check in the decide tx; `Idempotency-Key`
replay (F-LEAVE-3); error vocabulary per spec §10.2; audit
`leave.request.{created,submitted,approved,rejected,cancelled}` +
outbox `leave.{requested,approved,rejected,cancelled}`.

**Acceptance:** the full §8.1 matrix executable; separation cancels
open requests atomically; overlap/eligibility/balance/attachment/
period denies produce the named codes; an admin-filed request still
routes to the employee's manager.

**Evidence (2026-11-29 — prepared on `feature/p3-leave-requests` @
`development` tip `2a45885` post-T4-merge — uncommitted pending owner
review):**

- **The LEAVE binding registers at `LeaveService.onModuleInit`** —
  `subjectType 'leaveRequest'` / `type 'leave.request'` /
  `overridePermission 'leave:approve'` / `delegationScope
  'leaveApprovals'` / `readPermission 'leave:read'` on
  `WorkflowCoreService.registerSubject`; resolvers read
  `leave_requests.employee_id` + the active employment's `managerId`
  (§7.3's authority — the employee row's own `managerId` column is a
  different axis). The core stays vocabulary-free (the `06` §1 test
  inverted — leave code declares its vocabulary).
- **`packages/db/business/src/leave-requests-queries.ts` (new)** —
  request reads/writes (`findLeaveRequestById` ±`FOR UPDATE`,
  `findLeaveRequestByIdempotencyKey`, `findLeaveRequestByWorkflowInstance`,
  `listLeaveRequestsPage` on the `(created_at, id)` µs-precision
  keyset, `listOpenLeaveRequests` §8.3's cancel set,
  `listLeaveRequestsForOverlap`/`listApprovedDayRequestsCovering`/
  `listHolidayDatesInRange`, `updateLeaveRequest`) + the §5.2/§5.3
  pure math (`computeChargeableDays`, `dayEquivalentAt`,
  `scheduledHoursForDate`, `eachIsoDate`, `patternKeyFor` — numeric
  `dow` keys, 0=Sunday). `InsertLeaveRequestInput` extended with the
  F-LEAVE columns (halves, attachment ref, instance backfill, decided
  columns, idempotency key).
- **`LeaveService` write paths (~1300 lines)** — every §8.1 row is
  ONE tx: create-draft / `submit:true` direct-submit /
  `/:id/submit` leg / cancel (self vs `leave:write` admin-reason) /
  decide (assignee·delegate·`leave:approve` — the core's three §7.3
  paths ARE the authorization). Submit-leg gate order verbatim:
  amount > 0 → eligibility (`findLeavePolicyLiveAt` — NO live window
  ⇒ eligible, recorded §3.3) → §5.3 per-date overlap → §11 attachment
  presence → §5.4 span → `ensureLeaveBalance` lock →
  `assertSpendable`; then `status`+frozen `amount`+`period` +
  `recomputeLeaveBalance` Σ re-assert + `core.mint` SAME tx
  (`WORKFLOW_INSTANCE_PENDING` rolls the submit back) +
  `leave.requested` (verbatim §12.1 incl `taskId`/
  `assigneeEmployeeId`) + `leave.request.submitted` audit (+ `…created`
  on direct submit). Approve = decide + `assertSpendable(available +
  amount, amount)` re-check INSIDE the decide tx
  (`LEAVE_INSUFFICIENT_BALANCE` rolls the task decision back — the
  spec proves the parked task survives) → status+`decidedBy/
  decidedAt` → Σ re-assert → §8.4 edge → `leave.approved`
  (`decidedBy`+`onLeaveApplied`). Reject/cancel ride the same spine;
  `actorType 'system'` audits on the consumer path.
- **§8.4's `onLeave` edge** — `updateEmployeeOnLeaveEdge` is a
  GUARDED UPDATE on `EmployeeRepository` (the `from` status asserted
  in `WHERE` — `suspended`/`separated` take zero rows, never the
  lifecycle writer): approve flips `active→onLeave` iff day-unit
  covering today (`leave.onleave.started`); cancel re-evals
  (`leave.onleave.ended` iff no other approved day request covers).
  Hour-unit NEVER flips.
- **§8.3's consumer** — `registerHandler` on `employee.resigned` +
  `employee.terminated`: inside the dispatch tx every open request
  takes the cancel spine (`reason 'separation'`, `cancelledBy` =
  the separation's recording actor, `actorType 'system'` audits).
  `deletedAt` deliberately does NOT cascade (no handler registered).
- **§11 attachments** — `POST /leave/requests/attachments` rides
  `documentUploadModule()` (the same engine/gates — a leave
  attachment is a bare FileObject, never an EmployeeDocument);
  `attachmentFileObjectId` existence-validated at create (P2-T8's ref
  posture); submit gates presence only (`LEAVE_ATTACHMENT_REQUIRED`
  — scan state deliberately unchecked at write);
  `/:id/attachment/download` mints the clean-checked signed
  descriptor audited `leave.request.attachment-issued`
  (`DocumentService.driveFileScan` now public + `fetchContent`
  back-resolves a FileObject whose only owner is
  `leave_requests.attachment_file_object_id`).
- **F-LEAVE-3 shape-scoped replay** — the unique-violation catch
  reads the first mint back and compares employeeId+type+dates+
  halves+hours (never `createdBy` — the recorded T4 posture): same
  shape → the first row; foreign → `409 LEAVE_IDEMPOTENCY_CONFLICT`.
- **Read gates** — `GET /leave/requests` (+`/:id`) requires
  `employeeId` anchoring `leave:read`-scoped coverage OR the self
  axis (`ownEmployeeId`); out-of-scope answers 404, never discloses.
- **Errors (new vocabulary)** — `LEAVE_NOT_ELIGIBLE`, `LEAVE_OVERLAP`,
  `LEAVE_PERIOD_SPAN`, `LEAVE_SCHEDULE_MISSING`,
  `LEAVE_HALF_DAY_NOT_ALLOWED`, `LEAVE_ATTACHMENT_REQUIRED`,
  `LEAVE_REQUEST_STATE_INVALID` (409 — a transition conflict),
  `LEAVE_UNIT_MISMATCH`, `LEAVE_REQUEST_NOT_FOUND` (404).
- **Spec `leave.integration.spec.ts` 54/54 on the dev DB** (13 new
  P3-T5 cases): the full §8.1 spine (draft→submit→approve moving
  pending→taken by Σ re-assert, verbatim outbox payloads, both audit
  trails, assignee-path decide proving the mint binds the
  EMPLOYMENT's manager not the filer) · direct submit · F-LEAVE-2 (a
  mid-flight schedule edit does NOT re-derive — `taken` moves the
  STORED amount) · the atomic decide re-check (a drained balance
  fails `LEAVE_INSUFFICIENT_BALANCE` and task+request+Σ all roll
  back) · reject path · owner/admin cancel · every named deny code
  verbatim · halves edge-math (0.5 single-day, never 0.25) + hour
  shape + quantum/cap gates · idempotent replay + foreign 409 · the
  §9.2 axes (self files with NO keys; foreign 404s) · §8.4 edge both
  ways + suspended/hour never moving · §8.3 consumer (draft+
  submitted+approved cancel in one dispatch, `reason 'separation'`,
  system-actor audits) · list filters.
- **Rulings recorded in leave.md (→v0.4):** no-live-policy ⇒
  eligible (§3.3); `scheduledHours` cap is a submit gate (§3.3);
  `409 LEAVE_REQUEST_STATE_INVALID` for transition conflicts (§8.1);
  direct-submit lands BOTH audits (§8.1); draft-PATCH +
  `capabilities.modules.leave`/`.approvals` flips ride T7 (§8.1/§10.2
  — the flags belong to the consumer surface that reads them).
- **Review round 1 (2026-11-29, leave.md →v0.5)** — three settles:
  §5.3's overlap candidate set excludes `draft`
  (`LEAVE_REQUEST_CLAIMING_STATUSES` = submitted|approved — a draft
  holds no claim, so an abandoned draft can't be a submit-blocker);
  §11's serve gate gained "the approver" axis — §7.3's three decide
  paths evaluated read-only on the bound pending task (assignee /
  `leaveApprovals` delegate / `leave:approve` bound), closing with
  the decision window; §8.3's system stamp propagates INTO
  `core.cancel` (`workflow.instance.cancelled` audits
  `actorType 'system'`, no synthetic-zero-uuid "user" row).
- **Review round 2 (2026-12-14, leave.md →v0.6)** — PR #66's
  fifteen findings settled: the submit leg serializes on the
  employee row and re-checks the live type's `allowHalfDay`; overlap
  runs exact hour-space math with the holiday calendar (day-spans
  contribute nothing on a holiday; exact-fit to `scheduledHours` is
  legal); `decideRequest` gained the keyed-replay fast-path + the
  unauthorized→404 disclosure gate + the hoisted balance lock; the
  request read axes narrowed to `leave:read`|own|decideable per
  §9.2's matrix (`team:read` is `/team/calendar` presence, never
  detail); `attachmentFileObjectId` provenance-gates on the filer's
  `uploadedBy`; `stageImportFile` enforces the §5.1 MIME gate for
  the leave mount; the §8.3 consumer skips `historical` backfills,
  locks+re-reads each open request, and `applyPendingLifecycleEvents`
  re-emits the separation event at apply-time so notice-window
  filings cascade. F-LEAVE-5 records the `period`-derivation drift
  (`yearStart` mutation) deferred to a schema change. Spec →
  **57/57**.
- **Review round 3 (2026-12-14, r2 pass)** — six findings: ONE lock
  order across the whole write spine (employee → type → request →
  balance → workflow → audit — entry paths lock the employee up
  front since the onLeave edge writes it post-balance; the
  direct-submit creation audit defers to post-balance so no path
  holds the audit lock first); the keyed decision replay is
  caller-gated (`task.decidedBy` or a §9.2 reader — a client-chosen
  key alone is not the credential); the applied-separation emission
  carries recordEvent's full payload contract (`employmentId` +
  resolved `reportsReassigned`); the exact-fit test now exercises
  the real boundary (7-hour day, bookings summing to the cap); the
  §8.3 test drives the real `applyPendingLifecycleEvents` sweep.
  Spec → **57/57**.
- **Review round 4 (2026-12-14, r3 pass)** — `separate`'s per-report
  audit appends defer to after the loop (a held audit lock can never
  wait on the next report's row — the leave-cancel ↔ manager-
  separation deadlock); `submitRequest` splits type-lock from
  live-validation so a resubmit on a deactivated type answers `409
  STATE_INVALID` per the transition contract (state gate beats the
  reference error); the §8.1 ruling now names the first-acquisition
  semantics + the consumer's audit-held iteration; the separation
  spec seeds a fixed past employment start (Jan-1-safe) + a direct
  report proving `reportsReassigned`. Spec → **57/57** (employee
  suite 60/60 confirms the deferral is regression-free).
- **Review round 5 (2026-11-29, r5 pass)** — spec-side hardening of
  the round-4 fixes: `mon + N` fixture dates now clamp into the
  leave year (`clampToLeaveYear` — near year-end they spilled into
  the unfunded next period, failing setup before the assertions);
  the §8.3 consumer test seeds TWO direct reports (one report never
  exercises the cascade's next-row acquisition the audit deferral
  protects); and a new lock-order race proof holds the
  last-processed report's employee row owner-side (`FOR NO KEY
  UPDATE` — the cancel leg's first lock), parks the sweep on it
  (`pg_locks` xid-wait), then takes the audit chain advisory lock
  and commits — under the old in-loop append that closes the cycle
  and deadlocks; under the deferral the sweep resumes and applies.
  Spec → **58/58**.
- **Review round 6 (2026-11-29, r6 pass)** — the round-5 clamp could
  REVERSE a range (Dec-24-Monday years: `mon+7` stays Dec 31 while
  `mon+8` walks back to Dec 25 < start), and even a correct range
  clamp squeezes later bookings onto the same employee's earlier
  claims — a December `nextMonday` leaves at most one in-year
  Mon–Fri week. Replaced by `midYearMonday`: the first Monday after
  June 15, months of runway both ways so `mon + N` offsets can
  never spill, span years, or collide. Applied to every test
  booking beyond the first in-year week (the §5.2 amount test, the
  §8.3 consumer test, the cancel test, and the consolidated review
  test); both clamp helpers removed. Spec → **58/58**.
- **Review round 7 (2026-11-29, r7 pass)** — the last rolling-date
  site (the list-filter test's second `mon + 7` draft — harmless:
  only `submitLeg` checks year spans and drafts claim nothing)
  moved to `midYearMonday` too, so every fixture booking in the
  suite is uniformly in-year. Spec → **58/58**.

**Non-goals:** ESS routes (T7 — this card ships the domain service +
admin REST); sweeps (T6); notifications derivation (T8 — outbox
emitted, consumed later).

---

### P3-T6 — Leave sweeps + `consistency.check` assertions

**Objective:** the four `leave.*` consumers on the job runner +
drift assertions in the existing `consistency.check` consumer.

**Context:** spec §13's job table — `leave.accrual` (§4.2 delta-
posting, idempotent re-runs), `leave.carryover` (§4.4 rollover + new-
period balances + stale-pending cancel), `leave.carryover-expiry`
(§4.5 FIFO residue expiry via `LeaveAdjustment` — DAILY cadence;
§4.6's `expiryUnposted` term already gates the read path, the sweep
posts the durable marker), `leave.presence`
(§8.4 `active ↔ onLeave` convergence + `leave.onleave.*` outbox);
§6.4's assertion list rides `consistency.check` (read-only findings →
`last_error`, never repair — the fix/report split).

**Requirements:** the runner contract as-is (SWEEP_DEFS + handler
registry entries — cond 11 already discharged); per-item tx
granularity; sweep-originated writes audit `actorType 'system'`;
presence writes ride the narrow `active↔onLeave` seam only (§8.4
guards — `suspended`/`separated` untouched, hour-unit never flips).

**Acceptance:** seeded accrual/eligibility/carryover/expiry scenarios
produce spec-exact postings across re-runs (idempotent); presence
converges edge cases (backdated approval, mid-leave cancel,
reinstatement); consistency findings surface on injected drift and
stay silent clean. **Carried from the 2026-11-28 review (S3):** the
consumer also gains employee-core §11's data assertions —
Employee↔active-Employment mirror drift, dangling org references,
primary-flag violations — the job currently runs only the schema-
posture half; findings need a surface beyond `scheduled_jobs.
last_error` (recorded minimum: a queryable/admin-visible signal).

**Evidence (2026-11-29, `feature/p3-leave-sweeps` @ development
`e3d73b4` — uncommitted pending owner review):** four `leave.*`
SWEEP_DEFS rows + `LeaveSweepsService` handlers (JobsModule-provided
— `hrm → api` barred); §4.2/§4.4/§4.5 math verbatim in rational
quanta (one round half-up at posting); `isLeaveEligibleAt` extracted
to `leave-queries.ts` — `assertEligible` delegates (the boolean
extraction's recorded home). **Findings surface recorded:** NEW
`business.consistency_findings` (migration `0073`, tenant-scoped
RLS+FORCE, erasure manifest + `policy-coverage.json` + seeded
`consistency:read`); `hrm/consistency/` service + controller serve
`GET /consistency/findings`; the scan journals fingerprint-upsert +
resolve-by-absence in ONE tx, then the digest throws → `last_error`
unchanged. §11 mirror set = the 6 shared columns + status
(`workScheduleId`/`holidayCalendarId` are employee-only columns —
spec list predates them). Spec `leave-sweeps.integration.spec.ts`
6/6 on a fresh scratch DB (self-providing KEK, `specTenantDirectory`
stub): accrual monthly-points + perPeriod daily-proration +
employmentType gate, carryover cap-bind/pending-excluded/stale-
cancel/NULL-cap, expiry FIFO, presence three-state, consistency
drift→finding→`last_error`→resolve-on-repair; every consumer
double-run posts NOTHING (the expiry re-run caught a signed-Σ
`alreadyAdjusted` defect — fixed same change).

**Non-goals:** the request write paths they post beside (T5);
scheduler/delivery work (notifications are outbox-derived, T8).

---

### P3-T7 — ESS leave + approvals surface

**Objective:** the `13` §1 rows real — `GET /bff/v1/leave/balances`,
`GET/POST /bff/v1/leave/requests` + `GET/DELETE …/{id}`, `GET
/bff/v1/approvals` + `POST …/{id}/decision`, `GET /team/calendar`,
`GET /team/balances`; `capabilities.modules.leave` + `.approvals` →
`true`.

**Context:** spec §10.2's verbatim-row semantics table — balances
enumerate eligible live types (zero-materialized included), self-axis
`employeeId` binds server-side (foreign id → 404), approvals list =
assignee ∪ coverage ∪ `leave:approve`-scope-covered (the parked pool
included — §7.3's bound), decision endpoint rides
T4's seam, team surfaces ride `team:read` subtree. D13's embedded
mount + P2-T11's capability/deny conventions.

**Requirements:** e2e own-record denies (another employee's request →
404; non-manager `/team/*` → 403 `PERMISSION_DENIED`; non-authorized
decide → `APPROVAL_NOT_ASSIGNED`); capabilities flips asserted
verbatim; `Idempotency-Key` on `POST /leave/requests` + decisions.

**Acceptance:** an employee balances/lists/submits/cancels own leave;
a manager sees assigned + coverable approvals and decides; a delegate
decides inside the coverage window only; capability row truth on a
minimal build.

**Evidence (2026-11-29, `feature/p3-ess-leave` @ development
`ab56769` — uncommitted pending owner review):** `bff/ess-leave.
controller.ts` (263 lines) mounts every §10.2 row + `ess.dto.ts`
gains the leave/approvals query+body schemas; `capabilities.modules.
leave`/`.approvals` read `true` (P2-T11 contract — asserted verbatim
in spec). The approvals inbox composes on the CORE —
`WorkflowCoreService.listDecideableTasks(actor)` unions §7.3's three
axes (assignee ∪ `listDelegatorsCoveredBy` delegate coverage per
registered `delegationScope` ∪ `leave:approve`-covering over the
full pending enumeration — the parked pool inside by construction),
deduped, oldest-first; `WorkflowSubjectBinding` gains
`resolveSubjectSummary` so subjects render through the registry —
the BFF never joins leave tables (`leave.md` §7.1 → v0.8 ruling +
the workflows spec's `SPEC_BINDING` stub). `LeaveService` gains the
own-bound ESS block (balances w/ zero-materialized eligible types +
the submit gate's own `deriveAvailableQuanta`; requests list/get/
create/draft-PATCH/cancel; `decideApproval` task-bound → shared
`decideLeg` — the request-level §9.2 disclosure gate stays on the
request route while the task route answers the core's authority
codes verbatim; `listTeamCalendar`/`listTeamBalances` on
`scopeVisibleIds(team:read)` + `listDirectoryEntries` — the `/team`
bound reused, never re-derived). db-business: `listPendingWorkflow
Tasks`, `listDelegatorsCoveredBy`, `listApprovedLeaveRequestsInRange`,
`listLeaveBalancesByEmployees`, draft-patch columns on the request
update. Spec `bff.integration.spec.ts` — 4 new tests on the real
seam stack: eligible/zero-materialized balance enumeration +
ineligible-posture absence + unlinked 404; own-request CRUD +
draft-PATCH + foreign-id 404s + `Idempotency-Key` replay/conflict;
the three-axes inbox (assignee/delegate/override) + parked-pool row +
subject payload shape + the deny matrix verbatim (outside-window
delegate + stranger → `403 APPROVAL_NOT_ASSIGNED`, decided → `409`,
reject-no-comment → 422, decision-key replay + foreign-shape 409);
`/team/calendar` dates-clip + `/team/balances` taken-after-approve +
outsider exclusion + non-holder 403s.

**Non-goals:** `/notifications` endpoints (T8); admin REST (T2/T3/T5 —
already shipped); web UI (T9 — the BFF is transport-complete without
it); grouped-field PATCH approval consumer (D-P3-3 stretch).

---

### P3-T8 — Notifications core: in-app channel + derivation

**Objective:** `03` §8's notification tables (landed in T1) gain their
surface — the derivation consumer on `leave.*`/`document.expiring`
outbox types, `GET /bff/v1/notifications` + `POST …/{id}/read`,
`capabilities.modules.notifications` → `true`.

**Context:** spec §12.2's derivation table (assignee+delegates on
`leave.requested`; requester on decide/cancel; owner on
`document.expiring`); `NotificationPreference` category-channel
suppression (`security` unsuppressible); `NotificationTemplate` seeds
(keyed by outbox type, in-app channel, `en`); `06` §4's event-named
notifications; `06` §5's `NotificationProvider`/`EmailProvider` seam —
email/push ride it when providers land, NOT this card.

**Requirements:** derivation is a `registerHandler` consumer, not a
poll; preferences consulted at derivation time; read-state via the
`POST …/{id}/read` contract row; template seeds land through the
seed-refresh path.

**Acceptance:** a leave submit delivers the assignee (+covering
delegates) an in-app notification; decide/cancel notify the
requester; suppression honored per preference; capability flips.

**Evidence (2026-11-29, `feature/p3-notifications` @ development
`32d4b06` — uncommitted pending owner review):** `hrm/notifications/
notifications.service.ts` (601 lines) — the five §12.2
`registerHandler` consumers (in the dispatch tx, never a poll) + the
ESS own-read surface; `shared/notifications/notification.repository.
ts` the persistence seam (the split recorded: consumers live in hrm,
the writer in shared — `hrm → shared` is the matrix-allowed edge);
`bff/ess-notifications.controller.ts` mounts `GET /bff/v1/
notifications` (`?unread`, keyset page) + `POST …/{id}/read`;
`capabilities.modules.notifications` → `true`. db-business
`notification-queries.ts`: batch insert, DESC keyset page riding the
`(tenant,user,readAt IS NULL)` partial index (`extract(epoch from
created_at)` + `${epoch}~${id}` cursor), own+unread markRead,
type+channel+locale template lookup with `en` fallback, preference
batch read, per-event recipient dedupe read, template ensure/delete;
`SEED_NOTIFICATION_TEMPLATES` (five outbox-keyed `inapp`/`en` rows)
converge through the tenant-seed ensure pass. **Rulings recorded:**
requester = the subject employee's linked user (admin-filed requests
notify the subject, not the filer); parked NULL-assignee mints
deliver no notifications (no per-user rows for a scope);
`leave.cancelled` resolves the instance task via
`workflowInstanceId → listWorkflowTasksByInstance` — self-cancel
notifies the task's assignee whatever its state (pending→cancelled
withdrew live queue work; approved reversed a recorded decision —
§12.2's "decided work undone" names the decided case outright,
settled at review: the approved-cancel is the more important
notification), admin/system cancels notify the requester; delegate coverage = the FORWARD read
`resolveDelegationCoverage(assignee,'leaveApprovals',onDate)` at
consume time (the card's `listDelegatorsCoveredBy` mention names the
reverse read); dedupe = `payload.outboxEventId` + checked insert per
(event,recipient) — redelivery inside the same dispatch tx never
double-notifies; rendered title/body stored in `payload` (template
edits never rewrite delivered rows); `documents` = the [DECIDED]
category addition to §8's open list; `security` unsuppressible by
constant-check on the preference read; unlinked-user recipients
SKIP; the self/admin cancel split keys on the emit's trusted
`system` flag (free-text `reason 'separation'` can't counterfeit
it — review fix 1; pre-flag events keep the reason fallback);
`sensitive` documents mint NO notification — §8.2's group gate
withholds even the owner's own sensitive metadata, so the row
can't carry what the read gate denies (review fix 6); `inapp`
seeds hold `subject = NULL` (§8's email-only column) — the in-app
headline falls back to per-type code defaults (review fix 4). Spec `notifications.integration.spec.ts` 4/4 on real
`LeaveService` events + the document-expiry sweep — §12.2 recipient
sets verbatim, delegate coverage at consume, self/admin cancel
split, suppression-never-writes + `security` guard, redelivery
dedupe; `bff.integration.spec.ts` extended (own-rows-only, unread
filter, keyset page, foreign-id 404, idempotent re-read, capability
assertion).

**Non-goals:** email/push providers (recorded — `06` §5 seam);
delivery-status webhooks; template admin UI (seeds only).

---

### P3-T9 — Leave web UI (admin + ESS + manager)

**Objective:** the `apps/web` surfaces — admin leave config
(types/policies incl. effective-window editing), employee ESS
(balances, request list/create/cancel, attachment upload), manager
(approvals inbox + decide, team calendar, team balances),
notifications inbox.

**Context:** no external prototype port (the P2 backlog convention
doesn't apply — net-new design on `packages/ui`/`theme` + P2-T1
chrome/nav gating); nav items gate on `leave:*` keys / `capabilities`
modules; ESS pages consume the `/bff/v1` surface only (thin-client
posture); admin pages consume platform REST.

**Requirements:** capability-gated nav entries (`00` §3: gating is
authorization enforcement, hiding alone never is); request form
honors `requiresAttachment`/`allowHalfDay`/`unit` from the balances
enumeration; the approvals inbox renders the subject block +
delegation-parked items; notification read-state round-trips.

**Acceptance:** the full §8.1 journey executable end-to-end in the
browser; a `leave`-capability-false tenant shows no nav affordance.

**Evidence (2026-11-29, `feature/p3-leave-ui` @ development `37f1443` —
uncommitted pending owner review; merge SHA fills at merge):** the
full §8.1 journey driven end-to-end in a real browser (Playwright
against the canonical stack — api host-run on the working tree +
vite `/api/` proxy + seeded `arcadia` tenant; screenshots under
`docs/roadmap/evidence/p3-t9/`). **Surfaces** (`apps/web/src/features/
{leave,notifications}`): `/leave` balances cards (color chip, the
entitled/adjusted/taken/pending grid, `available` prominent —
zero-materialized UNPAID renders identical) + status-filterable
requests list with cursor paging; `/leave/new` + `:id/edit` the
descriptor-driven form (`type.unit` picks day-range vs hour-fields,
`allowHalfDay` the edge halves, `requiresAttachment` the required
upload — a day-type form never renders hour fields); `:id` detail
(draft Edit/Submit, the §8.1 cancel spine incl. the APPROVED self-
cancel — see rulings — workflow task line, attachment download);
`/approvals` inbox (subject block verbatim, `attachmentStatus`
badge, inline decide — reject's required-comment enforced client-
side AND the server's 422 both proven; parked NULL-assignee rows
render the "Pool — unassigned" copy); `/team` calendar (month
window over `/team/calendar`) + per-subtree balances tables;
`/notifications` inbox (newest-first, unread dot+weight, `?unread`
toggle, click→read round-trip); `/admin/leave` types (flags,
Live/Archived views, create/edit/archive dialogs — archive's
request-blocking copy verbatim) + the §3.1 policies chain (window
cards, the live one badged, closed windows read-only, "New window"
supersession, "Close window" = `effectiveTo`-only PATCH, criteria
edits go through POST succession — the §3.1 boundary honored);
nav `Leave`/`Approvals`/`Team`/`Notifications`/`Admin→Leave` all
capability-gated (`RequireGate` refuses the route, not just hides
the entry — `00` §3) + the unread badge on the nav item + the
header bell dropdown riding `moh:notifications-changed`.
**New BFF rows** (the ESS thin-client seam): `POST /bff/v1/leave/
requests/attachments` + `…/:id/attachment/download` delegate to
`leave.uploadAttachment`/`issueRequestAttachment` — an ESS page
never reaches an admin route. **Idempotency** — create + decide
carry a per-attempt `crypto.randomUUID()` `Idempotency-Key` pinned
across the logical submit's retries and rotated only after success
(the api client's `idempotencyKey` transport addition).
**Rulings recorded from the live drive:** (1) post-submit redirect
must bypass the P2-T3 leave guard — a still-dirty flag intercepted
`guardedNav` with a phantom "unsaved" prompt (the row was already
persisted; a stranded "Keep editing" would have re-minted on the
rotated key) — persisted navigations call raw `navigate` instead;
(2) `cancellable` covers `approved` — the §12.2 "decided work
undone" self-cancel is a first-class §8.1 path the initial
draft-only gate hid; (3) `VALIDATION_FAILED.details` land on their
fields (`fieldErrors` strips nested `eligibility.*` prefixes to the
grammar form's keys) while named codes render friendly+coded
(`LEAVE_ATTACHMENT_REQUIRED` proven — `07-…png`); (4) the
chargeable amount is deliberately NOT estimated client-side (§5.2
needs the schedule+calendar the client can't see — the frozen
server `amount` lands on detail, the half-day `0.5` proving it).
**Verification:** `turbo build typecheck lint` 45/45; web vitest
33/33; api 201 pass/348 DB-gated skips; `format:check` clean; the
live journey — balances → create (draft+submit) → manager inbox
subject block → reject-comment enforcement → approve → requester
sees approved + `leave.approved` notification → approved self-
cancel with balance revert — every leg screenshotted.
**Seed recipe** (reproducible): `provision.ts --slug arcadia` +
`seed.ts demo`, `/auth/invite` → `invite/accept` (dev token pins —
NoopAuthMailer never logs), `PATCH /employees/:id` userId link +
`user_roles` manager grant, `POST /leave/policies` + `entitlements`.
**e2e follow-on (2026-11-29):** `tooling/e2e/tests/leave.spec.ts`
captures the drive as committed specs — 10 legs (balances →
descriptor submit → inbox subject block → approve → `leave.approved`
unread→read round-trip → approved self-cancel → reject client+server
422 → unit/half/attachment descriptor matrix → parked pool → the
three-case deny matrix → draft save/PATCH/submit-later), seeded
fully idempotent on the real alpha tenant via the spec's own
`beforeAll` (REST for org/leave surfaces + the global-setup
invite-row seam for users; residue swept per run). **Rulings
asserted as shipped:** self-cancel on an APPROVED request mints
`leave.cancelled` to the task's assignee (decided-work-undone —
notifications.service.ts §326; the canceller gets nothing) — the
spec counts, not assumes; the `leave`-module-false gating case
rides a route-stubbed `capabilities` read (modules are the build
ship-list today — no seedable false fixture exists; recorded);
the parked pool is a REAL no-manager employee (NULL assignee) —
decidable by `leave:approve` (admin), never asserted via the
manager fixture (manager holds `{team:read, org:read}` only).
**Run result:** `playwright test tests/leave.spec.ts` 10/10 green
twice (residue-swept determinism); full lane **29/29 green** incl.
all siblings. Two lane touch-ups recorded: `screen-patterns`'s
nav-count assertions went dynamic (P3-T9's nav growth legitimately
moved the total — derived from the same gated model), and a stale
local alpha tenant needed the canon `seed refresh` for P3-T1's
`leave:*` keys (fresh lanes provision them at birth).
**Review round (2026-11-30, PR #70):** Devin Review's 13 findings
addressed — open-ended live windows can close (open-ended is
future-only), draft PATCH clears hidden half-day flags on type
switch, `/leave` rows keyboard-reachable, `Team` Today no-ops when
anchored, `?unread` drops read rows, vite proxies `/files/`,
`PolicySheet` open-ended checkbox + rate-clear-on-None,
`/admin/leave` ANDs `modules.leave`, `formatRelativeTime` divides
by the unit size, spec `13` → v0.8 (attachment rows), `scanning`
attachments keep the download affordance (issuance IS the retry),
e2e gains the §11 attachment round-trip leg + `rowVisible` pages
"Load more" (residue rows stay listed — accumulated runs pushed
fresh rows to page 2; observed runner truth: a failed leg's worker
restart re-evals the module and the sweep then cancels the prior
leg's in-flight requests — legs green ⇒ one eval). Lane 11/11 ×2,
turbo 45/45, vitest 33/33.
**Review round 2 (2026-11-30, PR #70 second pass):** the browser
Download leg caught a REAL bug — `issueAttachmentDownload` unwrapped
`data` not `data.item`, so `window.open(undefined)` opened a stuck
about:blank tab (Download never worked live). Plus: canonical
decodable PNG fixture, modified-click guard on the list anchor,
`?unread` empty-with-cursor auto-loads. Probed runner truth:
`window.open` attributes the download event to the OPENER page (the
popup stays an empty shell). Lane 11/11, turbo 45/45.
**Review round 3 (2026-11-30, third pass):** the auto-load effect's
failure mode looped (`error === null` now gates it) AND a Retry
raced the stale cursor (`loadingMore` held for every fetch — the
effect can't fire a duplicate-appending second request); leg 11
drives the APPROVER's Download handler in the browser too (a
different code path than the detail page's). Lane 11/11, turbo 45/45.

**Non-goals:** calendar aggregation beyond the spec's rows; reporting
surfaces; mobile (`16`).

---

### P3-T10 — `docs/spec/modules/config-engine.md` authored (the Phase-4 gate)

**Objective:** the Phase-4 module spec authored in the Phase-3 tail —
the same authoring rule that produced this backlog's spec (roadmap §3,
`spec/modules/README` schedule: author during Phase 3, gates Phase 4).

**Context:** `09` §6's phase scope (config entities `03` §7, the
studio declarative layer, field/layout registries); the studio-schemas
package placeholder; `00` §3's "studio stores declarative JSON only —
no executable content" boundary; mirrors P2-T12's mandate — Phase 4
opens on spec + backlog, not chat memory.

**Requirements:** normative spec with canon header + `depends-on`;
`spec/modules/README` row flips; `phase-4-backlog.md` seeded from its
sections; findings → deferred section, not canon edits.

**Acceptance:** `config-engine.md` normative; Phase-4 backlog covers
its surface; this card closes Phase 3.

**Evidence:** PR #76 merged as `e48add957448805d09fceb337cc8b50352f44536`
(`e48add9`). The index diff flips `docs/spec/modules/README.md`'s
`config-engine.md` row to **authored** (P3-T10) and adds the two gate
documents: `docs/spec/modules/config-engine.md` (the normative Phase-4
build spec) and `docs/roadmap/phase-4-backlog.md` (P4-T1..P4-T12 plus
the D-P4 deferred cards).

**Non-goals:** Phase-4 implementation; canon edits.

---

## Deferred decision cards (surfaced in spec authoring — not Phase-3 gate scope)

### D-P3-1 — Period-boundary-spanning leave requests

**Objective:** decide whether a request may span a `period` boundary
in V1.1+ (spec §5.4 rejects it in V1 — `LEAVE_PERIOD_SPAN`).

**Context:** V1 requires one request per period (the supported path —
split at the boundary). The machinery for a spanning request exists
conceptually (split `amount` across two balances, two `pending`/
`taken` moves, two outbox payload rows) but every write-path and
invariant gets harder; the spec records the restriction deliberately.

**Acceptance (when its card lands):** decision logged in `00` §6 +
spec amended (either path); if spanning ships — split-charge
semantics, two-period balance discipline, carryover interplay defined.

**Non-goals:** changing the V1 rejection ahead of the card.

---

### D-P3-2 — Hour-unit `onLeave` threshold

**Objective:** decide whether a sufficiently-long approved hour-unit
request flips `Employee.status` (spec §8.4 records: hour requests
never flip in V1).

**Context:** V1 posture — `onLeave` is a day-level signal; a 2-hour
absence is not an on-leave day. A threshold rule (e.g. hours ≥
scheduled/2) would need pattern-aware evaluation on the presence
sweep's intraday axis — the sweep currently reconciles whole days.

**Acceptance (when its card lands):** ruling recorded + spec §8.4
amended; sweep semantics defined if approved.

**Non-goals:** shipping a threshold ad-hoc inside T6.

---

### D-P3-3 — Approval-gated ESS profile PATCH consumer

**Objective:** wire the `13` §1 life-events class — ESS PATCHes of
grouped fields (`bank`, `tax`, `identity`…) mint
`employee.profile-patch` workflow instances whose approval applies
the patch (the stretch consumer spec §7.4 names).

**Context:** the seam is ready — `subjectType`/`subjectId` binding +
the decide machinery are generic (T4); employee-core §10 records the
P2-T11 deferral ("grouped self-writes await the Phase-3 approval
core"). The work is the pending-patch representation + apply-on-
approve consumer, not new approval machinery.

**Acceptance (when its card lands):** a grouped-field self-PATCH
mints an instance, parks the patch, applies on approval, denies on
reject — audited end-to-end.

**Non-goals:** widening the field groups; retroactive application.

---

### D-P3-4 — `leave.yearStart` mid-flight migration semantics

**Objective:** decide the operator-facing story for changing
`leave.yearStart` once live periods exist (spec §4.1/§4.4 record:
allowed, audited, produces a stub period — stale pending cancels,
old rows settle).

**Context:** the spec's recorded posture is honest but foot-gunny —
an operator who changes the setting mid-year forks the running
period. Options: keep recorded posture + doc note / gate the setting
behind a "no live period" check / build a repartition migration.

**Acceptance (when its card lands):** ruling in `00` §6 + spec
amended; whichever mechanism ships is specified.

**Non-goals:** per-type leave years (a separate product question —
spec §4.1 records the tenant-wide default).

---

### D-P3-5 — Pre-Phase-3 review dispositions: `sign_in_email`, addresses, checklists

**Objective:** land the five dispositions from the pre-Phase-3
requirements review — recorded here so the rulings aren't
re-litigated; each names its owning seam and landing phase.

**Context:** three proposals reviewed against canon before Phase-3
entry — an auth-identifier rename (`users.normalized_email` →
`sign_in_email`), a global address model + geo reference data +
Places-style autocomplete + tenant-localized labels, and two core
modules (onboarding/offboarding, expense reimbursements). The
recorded dispositions:

- **`sign_in_email` — D-P2-1 owns the ruling.** D20 records
  "`sign_in_email` derived anchor column" as D-P2-1's open
  remainder; the column already IS the sign-in identity
  (`auth.service.ts` `findUserByNormalizedEmail()`). The open
  question: identity and mailbox stay one column (rename =
  vocabulary) or split (`sign_in_email` as a derived anchor —
  identity ≠ mailbox). Either outcome is expand-contract; no
  standalone rename ahead of the card — it prejudges the design.
- **Address model — a Phase-4 schema card.** `addresses` (0038):
  `line1` NOT NULL; `city`/`state`/`postal_code`/`country` nullable
  text. Land: the four nullable fields → required (backfill-aware
  expand-contract); countries + states/provinces as catalog-schema
  reference tables (ISO-3166-1/-2) value-ref'd per `03` §12's
  no-cross-domain-FK rule; localities/postal stay free-text — geo
  normalization at that depth is dataset-scale and licensed
  (e.g. UK PAF), and per-country format validation is statutory-
  pack territory (`15`), not core.
- **`AddressLookupProvider` — the sdk provider seam; ToS review
  first.** Google Places = one impl (Maps Platform terms restrict
  storing Places-derived data — licensing review before any
  build); OSM/Nominatim = the self-hostable impl; `none` = manual
  entry (always available). The D-P2-2 provider-family precedent
  applies — no vendor dependency a self-hosted install can't
  satisfy. Phase 4/5-era UX, not Phase-3 scope.
- **Localized labels — the i18n seam, not bespoke config.**
  "Suburb/Postcode" vs "City/ZIP" is a locale-keyed label resource
  (`02`'s i18n service) + `TenantSetting` overrides; the schema
  stays standardized. Rides the Phase-4 i18n/config surfaces.
- **Onboarding/offboarding — a checklist primitive, not
  approvals.** Checklists (template-seeded items: assignee, due,
  completed — triggered on `employee.hired`/`separated` lifecycle
  events) are a distinct primitive from `WorkflowTask`'s
  decide-action — no `06` §1 parallel-systems violation. Welcome
  comms consume P3-T8's notifications; automated deactivation =
  lifecycle event + scheduled job. `checklists.md` is authored in
  the Phase-3 tail (companion to P3-T10 — the roadmap §3 table);
  the build lands Phase 4 alongside or after config-engine per the
  phase-4 seeding. F&F → payroll stays V2 (`05` §2 — payroll is
  Phase 7 anyway).
- **Expenses stays V2.** Multi-level approval is the Phase-5
  generalization — a Phase-3 shoehorn produces the parallel
  approval sidecar `06` §1 forbids; the payroll component is
  Phase 7. Spec card in the Phase-5/6 authoring window, not now.

**Acceptance (when its items land):** D-P2-1 closes with a `00` §6
ruling; the address schema card + catalog references landed;
`checklists.md` normative with a build card in its phase's
backlog; the provider seam registered only after the ToS review.

**Non-goals:** Phase-3 gate scope (none of these gate Phase 3); a
Google impl without the licensing review; bespoke address-label
configuration; checklists built as approval-shaped
`WorkflowTask`s; locality/postal lookup tables.

---

## Phase-3 gate — exit criteria ("Phase 3 done")

Phase 3 exits when ALL of the following hold (`09` §5 scope + the
inherited gates):

- **Schema landed** — the eleven tables + seeds + `policy-coverage`
  enumeration, expand-contract clean (P3-T1; F-LEAVE dispositions
  recorded).
- **Config surfaces live** — types + policies admin REST with §10
  lifecycle + windowing invariants (P3-T2).
- **Ledger live** — entitlements/balances/adjustments with the §6.2
  materialization + §6.3 tx discipline proven under concurrency
  (P3-T3).
- **Approval core live** — `platform/workflows/` instance/task +
  mint/decide/delegation/parked-pool; proven domain-agnostic (P3-T4).
- **Requests live** — the §8.1 matrix + §5 day-counting + §8.3
  separation cascade (P3-T5).
- **Sweeps live** — accrual/carryover/expiry/presence on the runner +
  §6.4 `consistency.check` assertions (P3-T6).
- **ESS real** — the `13` §1 leave/approvals/team rows + capability
  flips (P3-T7).
- **Notifications in-app** — derivation + read surface (P3-T8).
- **Web surfaces live** — admin + ESS + manager journeys (P3-T9).
- **Spec ahead again** — `config-engine.md` normative (P3-T10).
- **cond 12 stays discharged** — the employee-keyed leave tables
  registered into `ERASURE_MANIFEST` as they migrated (P2-T14 landed
  the contract; the coverage test makes a missing entry a build
  failure).
- **Decision-log state current** — D14 still provisional-or-decided;
  merge-gating exception still accurate (or re-verified on plan
  change).

## Phase-4 lookahead (not Phase 3 — listed so sequencing is visible)

Config & UI engine build per `modules/config-engine.md` — config
entities (`03` §7), the studio declarative layer + field/layout
registries (`09` §6, `studio-schemas`); `workflow-reporting.md`
authored in the Phase-4 tail (`spec/modules/README` schedule).
Recorded pull-forward candidates (D-P3-5): `checklists.md` —
authored in the Phase-3 tail alongside P3-T10 — lands the
onboarding/offboarding checklist primitive; `addresses` hardening
(required fields + ISO country/state catalog refs) as a schema
card; `AddressLookupProvider` + localized labels per the recorded
seams.
