# myOfficeHRM — Phase 5 Backlog — Workflow + Reporting + Webhooks

<!--
status: normative planning artifact — cards reference canon; canon/specs win on conflict
version: 0.6
owner: product owner
last-updated: 2026-12-06
-->

Phase 5 (`09` §7, verbatim): **"Workflow engine — internal engine (all
approvals migrate onto it) · report definitions → table + CSV with query
governor (`06` §3) · webhooks on outbox events."**

The authored build spec is `docs/spec/modules/workflow-reporting.md`
(P4-T12) — **the normative contract**. This backlog sequences its
implementation; where this file and the module spec diverge, the module
spec wins and the backlog is corrected. Phase-4's config-engine precedent
applies: spec-carrying cards land AFTER the spec, deferred cards are
implemented by their own cards, and no tenant-facing configuration ships
without its full admin lifecycle (`00` §3).

Assumed-module order check (`09` §7): leave + employee-core + config
engine are the only modules the workflow migration and initial report
data sources consume. Attendance is next phase (`09` §8), so its spec
card is the closing gate card here; no attendance implementation enters
Phase 5.

## Inherited gate — carried from Phase 4

Phase-5 cards must not silently decide these. Status per `00` §6 —
provisional items follow the recorded default or stop and raise per
`00` §9.

### `adr/0007` deferred conditions

| Cond | Gate | Where it bites in Phase 5 | Ordering constraint |
|------|------|---------------------------|---------------------|
| 11 | Jobs carry `tenant_id` + re-establish `withTenant()` context | `workflow.sla`, `report.export`, `report.artifact-purge`, and `webhook.deliver` ride the P2-T9 runner contract — heartbeat, retry/backoff, exhaustion, no raw SQL | every new job type lands through the existing runner, not a bespoke loop |
| 12 | Scoped row export/delete + crypto-shred | every new tenant-scoped table registers `ERASURE_MANIFEST` scope/mode in the same change that migrates it; report artifacts ride FileObject storage/expiry | every schema card updates the manifest in the same change — coverage tests are structural |
| 5 | Weekly `pg_policies` drift audit | all new tenant-scoped tables enter `policy-coverage.json` enumeration as they migrate | every card adding a tenant-scoped table updates the baseline in the same change |

### Pending owner (`00` §6)

| ID | Decision | Cards it touches | Blocking? |
|----|----------|------------------|-----------|
| D8 | Self-hosted push relay | workflow notifications remain in-app/provider-seam only; no push consumer | no — decide before the first push consumer |
| D14 | Eventing — **decided** | workflow/report runtime events append transactionally through the outbox; webhooks consume them | no — P5-T9 implements the recorded posture |
| D16 | Docs home | none — recorded decided | no |

### Verification carried (owner action)

- **Merge gating** (`08` §8 — six lanes must gate merges): the recorded
  free-plan exception stands — enforcement is the local `pre-push` hook +
  PR convention until the plan upgrades or the repo goes public.

### Spec findings to dispose (`workflow-reporting.md` §23 — recorded, not edited)

P4-T12 authored nine findings against `03`/`06`/`07`/`13` canon. They are mirror or
amendment work, not permission to edit canon inside implementation
cards; each owning card records what it disposes.

| # | Finding | Disposition | Owning card |
|---|---------|-------------|-------------|
| F-WR-1 | `03` §7 names workflow/report definition entities without column detail — spec §§2/11 own it | `03` §7 mirror at next canon edit; informational only | D-P5-1 |
| F-WR-2 | generalized non-approval completion needs additive `completed` instance/task statuses | expand CHECK vocabularies + mirror note | P5-T1/P5-T3 |
| F-WR-3 | trigger subscription vs `leave.requested`'s same-transaction `taskId` needs bounded `transactional`/`outbox` delivery modes | implement the spec §5.1 distinction; canon mirror later | P5-T3 |
| F-WR-4 | minimal workflow shapes lack version pinning/node linkage/context/SLA fields | additive expand-contract columns + backfill | P5-T1/P5-T3 |
| F-WR-5 | `WebhookSubscription` lacks a delivery entity/exact retry/SSRF posture | `WebhookDelivery` + §16 implementation; canon mirror later | P5-T9 |
| F-WR-6 | report definition `permissions` semantics undefined in `06` §3 | implement additional restrictive keys per spec §12.2; canon mirror later | P5-T7 |
| F-WR-7 | bulk-report audit granularity, execution/artifact representation, retention, and multi-subject artifact erasure are undefined in canon | implement execution-level audit + FileObject expiry + broad artifact purge per spec §§13–14; narrower indexing is D-P5-8 | P5-T7 |
| F-WR-8 | `create task` node lacks a canon actor-facing inbox/ESS boundary | implement assignment-authorized platform REST per spec §9; long-lived inbox boundary is D-P5-10 | P5-T5 |
| F-WR-9 | `07` §11 cites `06` §4 for report definitions; reporting is `06` §3 | cross-reference correction at next `07` canon edit; informational only | D-P5-1 |

### Phase-4 deferred cards carried (referenced, not re-litigated)

- **D-P4-8** — `checklists.md` authorship as the prerequisite for any
  later checklist build. Explicitly separate: workflow operational tasks
  are not checklist items (`workflow-reporting.md` §10). Do not fold
  either the spec or the build into Phase-5 workflow cards.
- **D-P4-1** — form targets + custom-field hosts beyond `employee`.
- **D-P4-2** — freeform colour-token overrides (`17` §8's MAY-door).
- **D-P4-3** — external-URL + deep-link menu items.
- **D-P4-4** — multiple dashboards / context surfaces.
- **D-P4-5** — `NotificationTemplate` studio surface.
- **D-P4-6** — custom fields on CSV import + directory exposure.
- **D-P4-7** — per-type leave years.
- **D-P4-9** — horizontal cache-invalidation policy (applies if workflow
  or report definitions join the definition cache).
- **D-P4-10** — structured builder UX (row/grid/condition editors
  replacing JSON surfaces).
- **D-P3-3** — approval-gated ESS profile PATCH consumer: the generalized
  workflow engine supplies the approval machinery, but the employee-core
  consumer remains its own domain card; P5 cards must not implement it as
  workflow-demo scope.
- **D-P3-1/D-P3-2/D-P3-4** — leave-domain deferrals; untouched here.

### Implementation debt carried forward

- P4-T5 concurrency-test harness; HTTP-level studio smoke pass;
  `prepareTree` migrated-content persistence refactor.
- P4-T7 export lifecycle-fidelity ruling; import/publish lock-order
  inversion; export/import HTTP smoke.
- P4-T8 theme supersession/display-override rulings already recorded —
  implementation debt only if a Phase-5 surface touches the same seam.

---

## Task cards

### P5-T1 — Workflow definition schema foundation (spec §§2, 3, 19)

**Objective:** the workflow definition tables
(`workflow_definitions`/`workflow_versions`/`workflow_nodes`/
`workflow_transitions`) + additive runtime columns on
`workflow_instances`/`workflow_tasks` + `workflow:*` permission seeds land
— migrations + drizzle schema + `policy-coverage.json` +
`ERASURE_MANIFEST` + seed-refresh path, expand-contract only (`14` §3).

**Context:** spec §2 carries the table shapes/invariants: one logical
definition per workflow `type`; one draft + one published per definition;
node keys unique per version; one transition per `(fromNode,outcome)`;
uniform `schemaVersion`; §10 visibility layer. Spec §6 carries additive
runtime columns (`workflowVersionId`, pinned `currentNodeId`, bounded
`context`, task node linkage/manual-task/SLA fields) and additive
`completed` statuses (F-WR-2/F-WR-4). FK tightening waits for the
convergence window — expansion stays nullable/compatible first.

**Requirements:** migrations expand-contract only; the additive columns
are nullable/defaulted so N−1 binaries keep running (`14` §3); every new
table enumerated in `policy-coverage.json` + `ERASURE_MANIFEST` in the
same change; seeds idempotent through `seed refresh`; no engine/runtime
logic beyond what schema typing requires.

**Acceptance:** fresh + populated migrations apply cleanly; invariants
enumerated in schema/tests; RLS/grants/erasure coverage green; seeded
`workflow:*` keys present; compatibility tests prove N−1 reads/writes do
not break on the expanded shapes; `pnpm turbo build typecheck lint test`
+ format gate green.

**Evidence:** implemented uncommitted on `feature/p5-workflow-schema`
(pending owner review; no commit authorization). Migration ids
`0095_business_workflow_definitions` … `0099_business_workflow_runtime_expand`.
Fresh Postgres 18 path: bootstrap/apply through `0099`, status converged,
coverage PASS, isolation PASS, compat PASS (15/15 incl.
`015-workflow-runtime.sql`), drift PASS. Populated path: scratch DB
applied through `0094`, Phase-3 pending instance/task rows planted,
`0095`–`0099` applied, and the rows remained pending/readable with
`workflow_version_id/current_node_id` NULL, `context={}`, and all new
task columns NULL. Live invariant probes rejected duplicate definition
`type`, duplicate version, second draft, second published, duplicate node
key, duplicate `(fromNode,outcome)`, and invalid outcome with the named
constraints; owner-version delete cascaded nodes+transitions to zero
rows. DB-gated `workflow-schema.test.ts` adds the same assertions under
`app_runtime`; `seed.test.ts` pins the seven workflow keys on both admin
roles and not manager; the erasure manifest releases both assignee and
escalated-to employee authority pointers. Final local gates:
`pnpm turbo build typecheck lint` 45/45 PASS, root `pnpm test` 31/31
tasks PASS, and `pnpm format:check` PASS (DB-gated integration specs skip
without local database env).

**Non-goals:** workflow grammar evaluation, lifecycle services, runtime
migration/backfill, report/webhook tables, UI surfaces.

---

### P5-T2 — Workflow grammar + schemaVersion machinery (spec §§3.3, 4)

**Objective:** `packages/studio-schemas` gains the `workflow` definition
kind: schema constants/floor, decoder registry, validators, migrate
chains, export/import envelope support, and publish-time graph validation
per spec §§3.3/4.

**Context:** Phase-4 owns the machinery; this card extends it rather
than inventing workflow-specific versioning. Grammar rules include the
closed node/transition vocabulary, bounded predicate algebra, registry
references, single-trigger/single-active-path validation, terminal-path
validation, approval-required validation, and bounded SLA side branches.

**Requirements:** writes store current; reads decode `[floor,current]`;
publish/import runs `migrateDef`; newer-than-current rejects
`SCHEMA_VERSION_UNSUPPORTED`; below-floor is unreadable-by-contract;
validators produce path-mapped diagnostics; no executable content of any
kind; adversarial fixtures cover cycles, fan-out, missing outcomes,
unknown node types, unsafe predicates, unresolved registry keys, and
invalid SLA branches.

**Acceptance:** validator/decoder/migration unit + integration coverage
green; malformed graphs cannot publish/import; old-version fixtures at
the floor decode; newer fixtures reject honestly; package typecheck/tests
+ full turbo gate green.

**Evidence:** implemented uncommitted on `feature/p5-workflow-grammar`
(pending owner review; no commit authorization). `workflow` is registered
beside the Phase-4 kinds at `SCHEMA_VERSIONS.workflow=1` with decoder
floor 1 and a deliberately empty v1 migration chain — there is no
historical workflow v0 grammar to invent. Fixture proof covers v1 row
decode, identity `migrateDef` at current, v0 `SCHEMA_VERSION_BELOW_FLOOR`,
v2 `SCHEMA_VERSION_UNSUPPORTED`, strict runtime-shaped row rejection, and
an export/import-shaped entry keeping tenant-authored `version=7` distinct
from grammar `schemaVersion=1` with no tenant ids/database node ids in the
portable graph. The valid fixture proves a linear approval path, a
rejoining conditional diamond, and a bounded three-node SLA branch whose
notification is non-terminal because §4.2 requires its `always` edge.
Adversarial fixtures prove cycles, duplicate-outcome fan-out/parallel
paths, missing/unexpected/terminal outcomes, duplicate/dangling nodes,
unreachable/dead-end paths, trigger/terminal cardinality, unknown node and
outcome vocabularies, depth-4/13-leaf/mistyped/out-of-projection
predicates, unresolved event/subject/permission/template/update/employee
and recipient-source references, unpermitted delivery, missing mandatory
approval paths, invalid approved terminals, wrong/oversized/cyclic/
rejoining/outside/main-path SLA branches, and multiple timeout/escalate
nodes. `packages/studio-schemas` is 6/6 files + 161/161 tests green
(including the purity boundary scan), package typecheck/lint green;
`pnpm turbo build typecheck lint` 45/45 PASS, root `pnpm test` 31/31
tasks PASS, and `pnpm format:check` PASS (DB-gated integration specs skip
without local database env).

**Decision recorded (deviation from card text, endorsed at review):** the
card said the workflow kind "joins the §8.3 bundle contract"; the
implementation instead pins `/studio/definitions` export/import to the five
Phase-4 kinds via `STUDIO_DEFINITION_KINDS`. Rationale: the §8.3 bundle
*posture* (portable key-based content, envelope `schemaVersion`,
migrate-on-import, per-def unsupported-version isolation) is implemented
and fixture-proven at package level, but exposing workflow defs through the
studio bundle now would let tenants import graphs with no runtime to
execute them and no publish path — and a re-imported `leave.request` def
could collide with P5-T3's built-in mint. The pin is a one-line allowlist
widened when the lifecycle lands (P5-T3+); workflow joining the live bundle
surface is therefore deferred there, not implemented here.

**Non-goals:** runtime execution, database tables beyond what P5-T1
already landed, admin UI, report grammar.

---

### P5-T3 — Generalized workflow runtime + leave-approval migration (spec §§5–7, 10)

**Objective:** the Phase-3 approval core generalizes onto pinned workflow
definitions; all existing leave approvals migrate; new leave submissions
are minted through the published graph without a parallel approval path.

**Context:** spec §5 defines node semantics; §6 the subject registry,
instance/task state machines, fail-closed behavior, and transactional
execution; §7 the exact migration sequence; §10 what is and is not a
`WorkflowTask`. The leave write/decide spines preserve their invariants:
submission remains atomic and `leave.requested` continues to carry the
minted `taskId`; decision application/balance writes remain in the leave
module behind registered update targets.

**Requirements:** implement transactional/outbox trigger delivery modes
(F-WR-3); expanded subject registry; pinned-graph execution; manual-task
completion mechanics where reached; legacy backfill migration minting the
built-in `leave.request` graph and populating existing instances/tasks;
bounded legacy NULL compatibility plus the temporary five-minute
`workflow.legacy-backfill` job only during the rolling window;
exactly-once notification migration semantics with no duplicate sends;
migration is idempotent and verifiable in batches.

**Acceptance:** fresh tenants seed the built-in graph; populated fixtures
backfill all legacy instances/tasks without replaying decisions or
notifications; leave submit/decide/cancel regression matrix passes;
in-flight pinned instances continue after a definition republish;
approval-required fail-closed tests pass; no residual parallel approval
writer exists; consistency assertions W2–W4 are clean on the migrated
fixture; full turbo + integration gates green.

**Evidence:**
- Branch `feature/p5-workflow-runtime`; all changes intentionally left
  uncommitted for owner review. Migration id:
  `0100_business_workflow_leave_builtin.sql`.
- Conversion transcript on a populated local PG scratch database migrated
  through `0099`: before — 3 legacy instances (pending/approved/rejected)
  and 3 tasks with NULL pins, 0 definitions; after — 3/3 instances pinned to
  definition/version, only the pending instance pinned `currentNodeId`,
  3/3 tasks pinned, exactly 1 definition + 1 published version + 7 nodes +
  6 transitions, 0 notifications and 0 outbox rows emitted. Immediate re-run
  inserted no duplicates and changed no pinned rows.
- DB-gated suites against the migrated local database:
  `leave.integration.spec.ts` 59/59 PASS,
  `notifications.integration.spec.ts` 4/4 PASS,
  `platform/workflows/workflows.integration.spec.ts` 12/12 PASS.
- Behavior preservation: leave submission mints through the transactional
  trigger in the request transaction and `leave.requested` still carries
  `taskId`; approve/reject executes notification + terminal graph nodes
  while requester notification derivation remains exactly-once. Replayed
  triggers/decisions do not re-execute downstream nodes; legacy backfill is
  pin-only. The legacy reader/job are marked W4-clean retirement candidates.
- Owner review 2026-12-03: **approved**. The two caveat proofs
  (pinned-v1 completion after v2 publish; planted registry-shrink →
  trigger rejection + in-flight consistency finding) and the W4-clean
  retirement of the legacy reader/backfill job are carried as named
  P5-T10 acceptance items.


**Non-goals:** SLA sweep execution detail beyond fields/runtime hooks it
needs, visual designer, checklists, attendance/expense/profile-patch
consumers, report implementation.

---

### P5-T4 — Workflow SLA, reminders & escalation jobs (spec §§8, 17–18)

**Objective:** approval-node SLA reminders, timeout side branches, and
escalation semantics execute through the tenant-scoped job runner with
audit/events/notifications.

**Context:** spec §8 fixes the semantics: reminder at T, timeout branch
at 2T, one escalation per task, additive visibility/secondary authority
for `next-approver`, delegation notification for `delegation`, parked
fallback + consistency finding on unresolved targets. Jobs use the P2-T9
runner (`adr/0007` cond 11): tenant context, heartbeat, retry/backoff,
exhaustion.

**Requirements:** `workflow.sla` sweep claims due rows in bounded batches;
state recheck under instance lock makes late jobs no-ops; reminder and
timeout are once-only; notifications dedupe per task/recipient; audit +
outbox events land in the same transaction as state changes; no network
or domain writes occur outside the module-owned seams.

**Acceptance:** deterministic job fixtures prove reminder/timeout/escalate
timing, delegation resolution, parked fallback, cancellation no-op, retry
and exhaustion behavior; authority matrix tests cover assignee, escalated
employee, delegates, and override paths; full turbo + integration gates
green.

**Evidence:** implemented on `feature/p5-workflow-sla` (uncommitted
pending owner review; branch cut from `development` tip `76c027c`).

- **Sweep + atomic facts:** `workflow.sla` is registered in the P2-T9
  runner at the §18 15-minute cadence. Each consumer pass claims a
  bounded tenant-scoped batch through the reminder/timeout partial-index
  shape, heartbeats per task, isolates each task in its own transaction,
  and aggregates task failures into the job failure path so retry/backoff
  and terminal `last_error` are the runner's normal semantics. Reminder,
  timeout, and escalation each stamp state first under the instance lock
  and write the §17.1 audit row plus §17.2 outbox event in that same
  transaction; notification rows derive only from the outbox.
- **Job fixtures (`apps/api/src/workflow-sla.integration.spec.ts`):**
  7/7 on a migrated local database. The deterministic clock fixture
  proves no reminder before T, exactly one reminder at T with the
  execution-time covering delegate included, retry no-op without a
  duplicate event/notification, exactly one timeout branch at 2T, and the
  main approval still pending after the bounded branch. A second fixture
  proves claim → user decision → execution is a no-op and a cancelled
  task is a no-op. The runner leg poisons a pinned graph after minting
  and proves a failing sweep retries and exhausts with `workflow.sla` in
  `last_error`, not silence.
- **Authority matrix:** after `next-approver` escalation, the original
  assignee can still win; the recorded escalated employee can win;
  delegates of either authority can decide; override-permission holders
  retain the fallback; first decision wins and the other authority's
  later decision receives the immutable-state conflict. Inbox visibility
  includes both direct authorities without rewriting assignee
  accountability.
- **Escalation resolution:** `next-approver` walks the pinned main path's
  `approved` route through automated/routing nodes and records the next
  approval assignee in `escalatedToEmployeeId`; `delegation` notifies
  currently covering delegates without rewriting authority; unresolved
  targets stamp one parked escalation and journal
  `workflow.escalation.unresolved`; already-escalated tasks do not
  re-escalate.
- **Timeout edge posture:** a pinned approval node without a `timeout`
  edge never auto-decides and launches no side branch; the timeout visit
  is still stamped/audited once, matching §8.3's terminal visit sentence.
- **Reminder/escalation ordering (review note):** a post-escalation
  reminder is unreachable by construction — `reminderDueAt = createdAt +
  T` is strictly earlier than `timeoutDueAt = createdAt + 2T`, both are
  once-only, and `processSlaTask` evaluates the reminder block before the
  timeout block in every pass. Escalation exists only inside the timeout
  branch, so whenever an escalation exists the reminder is necessarily
  already stamped. §8.3's "assignee and currently covering delegates"
  therefore always means the original assignee at reminder time; the
  escalated authority's notification is the separate
  `workflow.task.escalated` event. Parked escalations stamp `escalatedAt`
  like resolved ones (one escalation per task is verbatim); the operator
  path for a later-resolvable target is the journal-only
  `workflow.escalation.unresolved` finding plus the override-permission
  fallback, not an automatic retry.
- **Consistency lane:** planted W5 drift in the approval task SLA pair
  journals `workflow.task.sla-drift` and resolves by absence after the
  timestamp is restored. The carried registry-shrink proof plants a live
  instance against a node removed from the pinned graph, journals
  `workflow.registry-shrink`, and resolves by absence; findings remain
  journal-only with no repair path.

**Non-goals:** repeating escalation chains, quorum/voting, reassignment
UX, in-flight graph migration, premium designer.

---

### P5-T5 — Workflow administration, inspection & ESS generalization (spec §9)

**Objective:** platform REST + minimal admin surface for workflow
definitions/validation/import-export, runtime instance inspection, and
operational-task completion; `13` approvals contract generalizes across
registered subject types without a breaking shape change.

**Context:** workflow definitions are configuration-layer objects but the
visual designer is premium (`12` §3). Phase-5 may ship a structured/JSON
power-user surface if validation errors are path-mapped and WCAG-AA; it
must never expose raw executable content. Runtime inspection preserves
subject-registry read permissions; the approvals BFF remains thin.

**Requirements:** implement spec §9 endpoints/conventions/idempotency;
permission seeds and scope behavior; export/import uses the Phase-4
envelope semantics; draft validation is editor-only; operational
`kind='create-task'` work is never misrepresented as an approval; nav entries
gate on `workflow:*`; API/contract tests cover disclosure and version
pinning.

**Acceptance:** admin lifecycle round-trip works end-to-end; approvals
inbox rows render leave plus registry-provided test subjects through one
abstraction; unauthorized instance reads remain 404; no reporting or
workflow-admin capability leaks into the BFF contract; accessibility and
full turbo gates green.

**Evidence (2026-12-04, `feature/p5-workflow-admin`, uncommitted pending
owner review):**

- Endpoint matrix: definition CRUD/revise/publish/unpublish/lifecycle/delete,
  validate, export/import, instance inspection, task list/complete implemented
  under `/workflow/*`; admin keys remain separate from assignment authority;
  unauthorized instance reads use the subject 404 posture.
- ESS: inbox rows pass through one registry-summary abstraction and exclude
  operational create-task rows; leave keeps the shipped decision projection,
  other subjects decide through the generic approval core.
- Tests: `workflow-core.service.spec.ts` pins two registry subjects through
  one inbox abstraction plus create-task exclusion; targeted workflow
  controller + core specs pass 4/4; `studio-schemas` passes 161/161. Root
  `pnpm test` passes (api unit surface 215 passed; DB-gated integration files
  skip without local env).
- UI: `/admin/workflows` is permission-gated, keyboard-operable, uses labelled
  controls and inline path-mapped diagnostics, and exposes lifecycle,
  import/export, and instance inspection.
- Gates: `pnpm turbo build typecheck lint` green; root `pnpm test` green;
  `pnpm format:check` green. DB-gated verification against migrated `p5t3_spec`:
  `workflows.integration.spec.ts`, `bff.integration.spec.ts`,
  `studio.integration.spec.ts`, `studio-builders.integration.spec.ts`, and
  `studio-forms.integration.spec.ts` passed 87/87. The run exposed and fixed
  migration `0102`'s pre-existing unnamed-CHECK spelling (`workflow_definitions_check`
  vs the Drizzle-only name); both legacy spellings are dropped before the
  canonical replacement is added.

**Non-goals:** visual drag-drop designer, reporting UI, checklist UI,
notification-template editor.

---

### P5-T6 — Report definition schema + grammar machinery (spec §§11–12, 19)

**Objective:** `report_definitions` lands with schema/migration/seeding,
and `packages/studio-schemas` gains the `report` kind: schema constants,
decoder/migrate chain, validators, export/import envelope support, and
initial data-source registry validation.

**Context:** spec §11 fixes the versioned-row lifecycle and inherited
`schemaVersion` posture; §12 fixes the initial registry (`employee`,
`leave-request`, `leave-balance`), payload grammar, validation limits,
and V1 output formats. This is declarative configuration only — no SQL
or executable content.

**Requirements:** migration expand-contract; `policy-coverage.json` +
`ERASURE_MANIFEST` in the same change; one draft/published per key;
`report:*` permission seeds; registry entries declare type/capability/
field-group/access metadata; publish/import validation covers all grammar
and mixed-currency rules; no executor/query builder yet beyond compile-only
interfaces needed for validation tests.

**Acceptance:** malformed definitions cannot publish/import; floor/newer
posture proven; seeds idempotent; registry drift cases produce visible
unresolved diagnostics; full turbo gates green.

**Evidence:** migration `0103_business_report_definitions.sql` applied
locally after populated `0001`–`0102`; `migrate status` converged,
`coverage` PASS (RLS+FORCE policy row), `drift` PASS. DB-gated
`packages/db/business` suite: 40/40 including `report-schema.test.ts`
(version uniqueness, one draft, one published, status/key CHECKs, indexed
`data_source`, generated `key_normalized`). `studio-schemas` suite: 169/169
including adversarial publish fixtures for unknown source/column/operator/
permission, duplicates, depth/leaf/`in`/custom-field/column bounds,
non-V1 outputs, disallowed capabilities, malformed lossless money literals,
and unpinned mixed-currency aggregates; runtime shrink fixtures prove
unresolved columns visible+omittable and unknown sources non-executable.
`versions.test.ts` proves report v1 floor/newer posture and an empty v0
migration chain. Seed unit proof covers all nine `report:*` keys on both
administrator roles, none on manager, converging through the existing
idempotent seed-refresh ensure path. `pnpm turbo build typecheck lint`, root
`pnpm test` (api 215 passed; studio-schemas 169 passed; web 46 passed),
and `pnpm format:check` are green.

**Non-goals:** live query execution, CSV artifacts, report UI, additional
data sources, premium outputs.

---

### P5-T7 — Report execution engine + query governor + permission enforcement (spec §§13–14)

**Objective:** the server-side report compiler/executor and
`ReportQueryGovernor` land, including row/scope filtering, field-group
column omission, grouped-read audit, interactive execution, asynchronous
CSV execution rows, FileObject artifact handling, and retention sweep.

**Context:** the governor is load-bearing (`06` §3; spec §14): structural
cost ceiling, 500-row interactive pages, 5-second interactive statement
timeout, 50k-row/10MiB CSV caps, 10-second batch timeouts, one running
CSV per tenant, read-only parameterized queries, honest governor errors,
no silent truncation. Field-group permissions apply per report column;
aggregates/counts never leak out-of-scope rows.

**Requirements:** implement execution exactly as the caller through
`withTenant()`/RLS; no elevated reporting role; compile identifiers only
from the registry; CSV export jobs through `report.export`; artifacts in
private FileObject storage with 7-day expiry and `report.artifact-purge`;
employee subject erasure purges all unexpired artifacts per spec §14.1;
grouped-field audit rows; cancellation/idempotency semantics; D18-safe
money handling.

**Acceptance:** adversarial permission matrix passes (base row denial,
scope narrowing, each field group, zero-readable-columns, grouping or
filter/sort/aggregate side-channel use of restricted columns); governor
fixtures prove row/time/byte/concurrency
caps and no partial CSV success; custom-field JSONB typed extraction is
bounded; async job retries/heartbeat/exhaustion pass; erasure/retention
coverage green; full turbo + integration gates green.

**Evidence:** migration `0104_business_report_executions.sql` applied
locally after `0001`–`0103`; `migrate status` converged, coverage +
isolation assertions PASS, `drift` PASS (the DELETE-less grant posture
verified against `policy-coverage.json`). **Adversarial permission
matrix 15/15** (`hrm/report.integration.spec.ts`, real Nest DI + RLS):
base-row denial → 403 not empty report; missing `report:execute` → 403;
definition-`permissions` narrowing intersects; two differently-bounded
grants INTERSECT (the union-widening defect proven absent — scope
filters compile into WHERE before projection/aggregation, and the
zero-scope case renders FALSE not bypass); grouped columns omit without
the group key and render with it; restricted column in
filter/sort/group/aggregate → `REPORT_FIELD_GROUP_DENIED` even when the
key never appears in the output list (the use-denial escape the matrix
caught and fixed); zero readable columns → 422; count aggregation over
out-of-scope rows counts in-scope only. **Governor matrix**: compile-time
re-assertion rejects 13-leaf/depth-4/25-column/4-sort shapes independent
of payload validation; statement timeout proven transaction-local
(`current_setting` = 5s inside the query tx); keyset pages disjoint,
ordered, cursor-continuous — exercising the 42P18 fix (bare-parameter
`IS NOT NULL` re-written into typed comparisons); byte cap → honest
`REPORT_GOVERNOR_LIMIT` failure with zero partial artifact rows;
`customFields.<key>` extraction typed/bound (object-key interpolation is
a bound parameter, never identifier interpolation) and traversal-shaped
keys never resolve — output-side omission per §11.3 degradation,
structural-side rejection non-executable (two fail-closed layers).
**Lifecycle/one-running FIFO**: mint-time denial never queues a doomed
export; first-mint idempotency replay returns the same row; queued →
running → completed writes private clean artifact; CSV column list
byte-identical to the table's enforced list; cancellation flips queued
and running executions idempotently and the worker never resurrects
them; the claim's atomic WHERE guards prove one-running + FIFO ordering
(no jump, no double-run) and the terminal-transition chain re-pends even
a completed-cleanly blocked job — zero retry attempts burned while
queued behind another export. **Artifact/retention**:
`report.artifact-purge` sweeps expired artifacts only (bytes + file row +
linkage gone, execution metadata retained, fresh artifact survives,
expired download 404s); subject erasure purges ALL unexpired tenant
artifacts — the sibling-requested artifact dies too — while execution
metadata rows survive with NULLed linkage and artifact byte refs ride
the post-commit sweep (`erase.integration.spec.ts` 7/7 including the
CLI surface and the posture audit). Grouped-read audit rows carry
report/execution/groups/column-keys and never row values; absent for
non-grouped reports. `report-csv.spec.ts` 10/10 unit pins RFC-4180
quoting, CRLF, money-as-lossless-JSON, and the type-aware
formula-injection guard. Full integration file: 31/31 + 10/10.

**Non-goals:** REST/UI presentation beyond executor smoke wiring,
runtime parameters, additional data sources, Excel/PDF/charts/schedules,
planner-cost tuning productization.

---

### P5-T8 — Report administration + table/CSV surface (spec §15)

**Objective:** platform REST + admin UI for report definitions,
validation/import/export, published table execution, asynchronous CSV
request/status/download, and honest effective-column rendering.

**Context:** reporting is explicitly not ESS (`13` §7). Phase-5's free
surface is table + CSV exactly. The UI renders returned effective
columns, never re-derives permissions client-side, and surfaces governor
errors/remedies accessibly.

**Requirements:** implement spec §15 endpoints/conventions/idempotency;
definition lifecycle + import/export round trip; query cursor contract;
export `202` flow and signed artifact issuance; CSV contract tests
(UTF-8/CRLF/RFC-4180/formula injection/canonical serialization); nav
entries gate on `report:*`; WCAG-AA admin surface.

**Acceptance:** end-to-end create→publish→query→export→download flow
passes in integration; redacted columns match API and CSV exactly;
unauthorized/scope cases return canon errors; no reporting surface in the
BFF; full turbo + accessibility gates green.

**Evidence:** migration `0105_business_report_definition_idempotency.sql`
applied locally after `0001`–`0104`; `migrate status` converged.
**Endpoint matrix** (the §15.1 route list verbatim — every route
permission-pinned per §13.1):
`GET/POST /reports/definitions` (`report:read`/`report:write`),
`GET/PATCH /reports/definitions/:id` (`report:read`/`report:write`),
`POST …/:id/revise` (`report:write` + `Idempotency-Key`),
`POST …/:id/publish|unpublish` (`report:publish`),
`POST /reports/definitions/validate` (`report:read`, diagnostics-only),
`GET /reports/definitions/export` + `POST …/import` (`report:read`/
`report:write`), archive/restore/purge/unpurge under their own keys,
`DELETE …/:id` (`report:hard-delete` + zero-reference gate),
`POST …/:id/query` (`report:execute` — strict pagination-only body;
filter/value overrides are canon `VALIDATION_FAILED`),
`POST …/:id/export` (`report:export` — **202 + the execution row**,
first-mint `Idempotency-Key` replay), `GET /reports/executions/:id`
(`report:read`), `POST …/cancel` (`report:export`), `POST …/download`
(no flat key — object-level requester-or-`report:export` inside the
service, then short-TTL file-token mint). **Integration proof 20/20**
(`report-admin.integration.spec.ts`, real Nest DI + RLS): end-to-end
create → validate → publish → query → export(202 row) → status →
download with artifact bytes read through the signed
`/files/:id/content` pass-through (the document service's new third
back-resolution leg — completed + unexpired + still-linked execution,
expiry re-evaluated at serve time). **Redaction parity byte-identical**:
a DB-seeded limited user (employee:read + report keys, no
`identity:read` — DB-backed because export re-authorizes against LIVE
grants at execution time) sees `personalEmail` omitted in BOTH the
table response's effective `columns` AND the CSV header row
(`Employee #,First name` — identical key order/labels; the declared-
but-omitted column's header never appears). **Canon errors**:
unpublished execution 404; `outputFormats` refusal
(`REPORT_OUTPUT_FORMAT_DISABLED` — table-only def refuses CSV mint,
csv-only refuses query); `REPORT_FIELD_GROUP_DENIED` 403 verbatim on
restricted filter use; `REPORT_NO_READABLE_COLUMNS` 422; stranger
download 403 with non-requester `report:export` auditor pass.
**Lifecycle arcs**: publish supersedes the incumbent atomically (exactly
one published row per family at every step), revise copies forward +
draft-exists 409, unpublish demotes and execution 404s, patch writes
drafts only, archive refuses while published + archive/restore/
purge/unpurge roundtrip with wrong-edge 409s and list-view membership
honest at every step, key collision across visibility states 409s
`REPORT_DEF_KEY_IN_USE`, publish of a registry-invalid draft 422s.
**Zero-reference gate**: execution-pinned family 409s
`REPORT_DEF_REFERENCED`; unpinned family hard-deletes physically and
404s after. **Idempotency**: create replay returns the first mint;
foreign payload under the same key 409s `REPORT_IDEMPOTENCY_CONFLICT`.
**Portable bundles**: published-only export; entries carry
kind/key/version/schemaVersion/name/description/content with zero
tenant identity (`tenantId` string absent even at the envelope's
`defs` level); ingress mints v2 draft beside the untouched published
v1 (`create-draft`), re-import replaces in place (`replace-draft`),
dry-run rolls back (nothing lists), wrong `formatVersion` 422s
`REPORT_IMPORT_INVALID`. **Studio widening**: `report` joins
`STUDIO_DEFINITION_KINDS` explicit-only (never the default export —
authority disjoint from `studio:read`); the shared bundle's
report-selected export requires `report:read` (bare-`studio:*` caller
403s) and imports delegate to the draft-only ingress. **BFF exclusion**:
`bff/no-reporting.spec.ts` 2/2 — reflection over every mounted BFF
controller proves no route path or handler name mentions reports (the
capabilities key-set equality pin in `bff.integration.spec.ts` covers
the advertisement half). **Unit pins**: controller wire spec 8/8 (ISO
dates, uuid gate, §15.2 exact shape with `nextCursor: null`,
pagination-only rejection, idempotency normalization, error
passthrough); `versions.test.ts`/`definitions.test.ts` kind/nav pins
updated in the same change as the registries they mirror — the drift
posture. **Regression sweep**: T7 engine `report.integration.spec.ts`
41/41, `report-csv.spec.ts` 10/10, studio 35/35, studio-surface 7/7,
workflows 13/13, web unit 46/46, studio-schemas 175/175.
**Accessible surface**: the admin page renders the returned effective
columns verbatim (no client-side permission recompute — an omitted
column simply isn't in the response); every control is labelled
(`Label`/`htmlFor` pairs), the data table is keyboard-operable native
`<table>` with `scope="col"` headers + `sr-only` caption, async state
rides `role="status"`/`role="alert"` live regions, governor failures
surface as actionable remedy text (narrow filters — never a stack),
and no state is color-only (status renders as text: `queued`/
`running`/`completed`/`failed`/`cancelled`). **Label authority ruling**
(owner-endorsed in review): effective column labels resolve from the
code-owned registry, not the tenant-declared payload `label` — T7's
engine posture, preserved here deliberately. The registry is the
contract of record: a tenant-declared label on a sensitive column
could misleadingly relabel restricted data (a `compensation` column
renamed "Nickname" renders its values under false pretences in BOTH
surfaces), while the spec's §12.2/§15.2 examples use identical labels
so either reading satisfies the letter. The declared label remains
validated bounded display text (grammar surface) but does not drive
the wire. **CSV fixtures** (proven
through the real artifact path): header `Employee #,First name\r\n`,
CRLF row endings, RFC-4180 quoting, UTF-8 — T7's `report-csv.spec.ts`
10/10 holds the canonical-serialization/formula-injection matrix.

**Non-goals:** Excel/PDF/charts/scheduled/email delivery, dashboards fed
by reports, runtime parameters/saved views, public sharing links.

---

### P5-T9 — Webhook subscriptions + delivery worker (spec §16)

**Objective:** `webhook_subscriptions` + `webhook_deliveries` schema,
administration, event fan-out, HMAC-signed delivery, retry/backoff, and
SSRF protections land.

**Context:** canon expects webhooks on outbox events in Phase 5 but names
no delivery table (F-WR-5). Spec §16 defines the delivery row, exact
envelope/signature, retry policy, public-HTTPS/private-range posture, and
secret handling. Network transmission happens outside DB transactions;
fan-out rows mint transactionally/idempotently.

**Requirements:** migrations + RLS/grants/erasure in the same change;
`webhook:*` permission seeds; encrypted tenant-DEK secret storage;
exact-event subscriptions only; outbox fan-out dedupe; `webhook.deliver`
job; no redirects; defensive DNS/connect-time checks; terminal failure
visibility; secret shown once and never audited.

**Acceptance:** a controlled receiver harness verifies envelope/signature;
retry schedule/exhaustion fixtures pass; SSRF/private-address/redirect cases
refuse; event fan-out survives outbox replay without duplicate delivery
rows; secrets never appear in responses/logs/audit; full turbo +
integration gates green.

**Evidence:** prepared on `feature/p5-webhooks` (2026-12-09, uncommitted;
owner review approved — the registry naming workflow lifecycle events the
T3 runtime does not yet emit was dispositioned as a **T3/T4 runtime spec
gap**, carried to P5-T10 as a named closeout item, not a webhook-card
dependency). Migrations `0106_business_webhook_subscriptions` and
`0107_business_webhook_deliveries` land expand-only: tenant-PK rows,
encrypted `secret`, exact-event JSONB shape checks, delivery status/
response-range checks, RLS+FORCE, standard DML grants, the fan-out hard
dedupe `UNIQUE (tenant_id, webhook_subscription_id, outbox_event_id)`,
and the partial pending-delivery worker index; erasure registers deliveries
before subscriptions and `webhook:{read,write,archive,restore,purge,
hard-delete}` seeds land on both administrator roles and not manager.
**Runtime proofs:** `ssrf.spec.ts` + `webhook-transport.spec.ts` +
`webhook-service.spec.ts` + the controller wire spec are 40/40. They pin
public-`https:`/userinfo/port/decimal-IPv4/IPv6-literal validation;
loopback/private/link-local/CGNAT/benchmark/documentation/multicast/
reserved/IPv4-mapped-private/transition-form refusal; mixed-answer DNS
refusal; the DNS-rebind fixture resolving public at validation but private
inside the connect-time `lookup`; one-attempt redirect non-follow;
`<timestamp>.<exact raw bytes>` HMAC verification plus tamper rejection;
and the full 30s/doubling/1,800s-cap/10-attempt matrix. Service fixtures
prove 2xx increments exactly once without audit, non-2xx/network failure
honestly records `responseStatus`/`lastError`, terminal exhaustion audits
`webhook.delivery.exhausted`, and post-rotation pending work signs with the
new secret. `webhook.integration.spec.ts` (DB-gated) covers the real Nest/
RLS/outbox/tenant-DEK composition: ciphertext-at-rest/decrypt parity, create
single-disclosure and idempotent replay non-disclosure, audit rows free of
plaintext/ciphertext, invalid endpoint/registry refusal, replayed outbox
dispatch minting no sibling delivery, deactivation stopping new mints while
retaining history, and archive/purge/sysadmin-unpurge/zero-reference
hard-delete. Against a fresh bootstrapped+migrated Postgres fixture, the schema
constraint spec is 1/1 and the composition spec is 5/5; migrations
`0106`/`0107` apply cleanly and `migrate coverage`, `isolation`, `compat`,
and `drift` all pass. The DB lane exposed and fixed the real fan-out bug:
outbox handlers do not carry ambient `TenantContext`, so minting keys off
the event row rather than ambient context. **Endpoint matrix** (all canon
envelope/request-id; create/rotate only plaintext edges): `GET/POST
/webhooks/subscriptions` read/write; `GET/PATCH /webhooks/subscriptions/:id`
read/write; `POST .../:id/{activate,deactivate,rotate-secret}` write;
`POST .../:id/{archive,restore}` archive/restore keys; `POST .../:id/purge`
purge key; `POST .../:id/unpurge` purge key + system-administrator row
gate; `DELETE .../:id` hard-delete key/service OR gate + zero references;
`GET .../:id/deliveries` and `GET /webhooks/deliveries/:id` read. No
wildcard, test-fire, transformation, manual redrive, dual-secret overlap, or
private-endpoint relaxation lands.

**Non-goals:** wildcard subscriptions, transformation DSLs, private-network
operator allowlists (D-P5-2), inbound webhooks, provider-specific app
integrations.

---

### P5-T10 — Workflow/reporting hardening, consistency & compatibility closeout (spec §§17–21)

**Objective:** cross-cutting audit/events/notifications, consistency
assertions, migration/concurrency evidence, and Phase-5 compatibility
closeout land before the phase can exit.

**Context:** spec §17 defines audit/event vocabularies and notification
boundaries; §18 the consistency assertions; §§19–21 migration shaping,
seeds, cache invalidation, metering neutrality, and accessibility. This
card is the integrator — it closes seams the implementation cards could
not prove in isolation.

**Requirements:** consistency classes W1–W5/R1–R2/WH1 implemented and
journaling; N−1 rolling compatibility matrix for schema expansion and
cutover; publish/import concurrency tests (using the carried P4 harness
or an explicit extension); exact-once migration/notification proof;
cache invalidation posture decided per D-P4-9 where applicable; docs of
operational failure/remedy paths; no metering schema drift.

Carried P5-T3 review items (owner review, 2026-12-03 — approved with
these two proofs dispositioned here rather than relying on review
memory):

- **Pinned-version completion proof** — a dedicated fixture publishes a
  v2 of `leave.request` after submission and proves the in-flight
  instance completes on pinned v1 (structural enforcement exists in the
  P5-T3 engine; the e2e proof is owed here).
- **Registry-shrink fail-closed proof** — a planted registry shrink
  (e.g. update target removed) proves the new trigger rejects with
  `WORKFLOW_DEFINITION_UNAVAILABLE` AND the in-flight instance
  surfaces a `workflow.registry-shrink` consistency finding — never a
  silently skipped node.
- **W4-clean retirement task** — once the `workflow.legacy-backfill`
  job's clean-run evidence (zero legacy NULL pins) holds across the
  conversion window, DELETE the temporary `decide-legacy-reader` path
  in `WorkflowCoreService.decide`, the `workflow.legacy-backfill`
  job handler + sweep registration, and the legacy-scan repository
  seams. They are removable code, not permanent compatibility: this
  removal is a named P5-T10 exit-gate item, and the phase does not
  close with the shim still wired.
- **Deferred decision-dedupe unique index** (PR #93 review round-2,
  2026-12-03) — land the partial unique
  `(tenant_id, user_id, type, payload->>'taskId')` on `notifications`
  scoped to `leave.approved`/`leave.rejected` IN THE SAME retirement
  wave. The index is the permanent structural backstop for the
  derivation's residual check→write race, but it cannot ship while any
  N−1 binary can drain decision events: the frozen runtime's plain
  insert would violate it, wedge-looping the outbox event — a breaking
  schema change under `14` §3/`08` §3. The expand-contract staging is
  already correct for the deferral: `insertNotifications` ships
  conflict-tolerant (`ON CONFLICT DO NOTHING`) from P5-T3, so when the
  index lands every binary in the fleet already loses the race inside
  the statement. Until then exactly-once rides the domain-event-keyed
  pairing dedupe plus the pairing lookup's FOR UPDATE serialization
  (round-3 — concurrent drains of a decision's two events serialize on
  the domain row the dispatcher already locks in every runtime
  version), which covers every mixed-version ordering and overlapping
  drain deterministically; the index remains the backstop for the
  degenerate pairing-fallback path.

Carried P5-T9 review item (owner review, 2026-12-09 — approved with the
webhook card itself clean; this is a **T3/T4 runtime spec gap** surfaced
by the webhook work, not a webhook-card dependency):

- **Workflow lifecycle outbox-emission gap** — spec §17.2 requires
  `workflow.instance.{started,completed,rejected,cancelled}` and
  `workflow.task.{assigned,decided,completed,reminded,timed-out,
  escalated}` to append through the outbox **in the same transaction as
  their state change** (D14). The T4 SLA sweep already emits
  `reminded`/`timed-out`/`escalated` transactionally, but the T3 runtime
  emits none of the seven lifecycle events: instance mint/start, wait-task
  assignment, task decision, task completion, and the instance terminal/
  cancelled transitions land with audit rows only — no outbox rows. A
  tenant subscribing to `workflow.task.decided` today receives silence,
  not an error — a spec-visible dead subscription. The webhook registry
  correctly names the §17.2 vocabulary (the registry is code-owned and
  leads its emitters), so closing this gap means implementing the
  in-transaction emissions in the workflow runtime AND proving each fires
  in the same tx as its state change — registry naming alone is not the
  closeout, and the phase does not exit while the public vocabulary stays
  silent.

**Acceptance:** full consistency suite clean on seeded/migrated fixtures;
compatibility evidence recorded; adversarial audit tests pass; no code
path bypasses governor/RLS/outbox/audit; the pinned-version completion
proof and registry-shrink fail-closed proof named above pass as
dedicated fixtures; the legacy reader + `workflow.legacy-backfill`
job are deleted with W4-clean evidence cited, and the deferred
decision-dedupe partial unique on `notifications` lands in the same
wave with fleet-wide conflict-tolerance already in place; full
bootstrap → build → typecheck → lint → test → format gate green.

**Evidence:** (2026-12-06, `feature/p5-closeout`, working tree only — no commit/push)

- **§18 assertion lane.** W1–W4/R1–R2 now journal through the existing fingerprint-upsert + resolve-by-absence machinery, journal-only. W1 scans live draft/published singleton drift plus published-graph dangling refs, trigger shape, unreachable nodes, and cycles; W2 scans pinned-but-unresolvable or cross-family definition/version/node refs; W3 is the submitted-approval-subject coverage assertion; W4 scans legacy NULL pins with the explicit `WORKFLOW_LEGACY_CONTRACT_CUTOFF_AT` two-severity cutoff (warning before/unset, error at/after); R1 revalidates published reports with unknown source/permission/below-floor/malformed grammar as errors and omitted output columns as warnings; R2 scans stale running executions and artifact/file linkage drift. The DB-gated planted-drift fixture plants through SQL/owner-tier constraint manipulation where the service correctly prevents the shape (multiple published rows, dangling file linkage), proves severity + fingerprint identity, operator repair/removal, and resolve-by-absence: `workflow-sla.integration.spec.ts` **12/12**.
- **§17.2 emission closeout.** `workflow.instance.{started,completed,rejected,cancelled}` and `workflow.task.{assigned,decided,completed}` now append beside their audit rows in the same state-change transaction; `reminded/timed-out/escalated` were already transactional and are regression-covered. A deliberate terminal-hook failure rolls back the terminal state and outbox event together, and the successful rejection path emits. A real subscription to `workflow.task.decided` receives a fanned-out `WebhookDelivery` for the emitted decision event in the same spec. The public registry comment now reflects that the vocabulary is live rather than prospective.
- **Carried proofs.** Pinned-version completion is end-to-end: v2 is published after submission while the in-flight instance completes on pinned v1. Registry shrink is fail-closed end-to-end: removing the update target makes a new trigger reject `WORKFLOW_DEFINITION_UNAVAILABLE` and the in-flight instance surface `workflow.registry-shrink`. Both are in `workflow-sla.integration.spec.ts` 12/12.
- **Migration exactly-once.** A built-in-graph legacy NULL fixture converges through `backfillLegacyRows` with `1/1` instance/task pins, emits zero additional outbox rows, and a second run is exactly `0/0` with no remainder.
- **Concurrency.** Concurrent double-publish now has explicit two-phase classification in both admin services: targeting an already non-draft family remains the caller's state error; a draft observed before the lock that flips published while waiting is `WORKFLOW_PUBLISH_CONFLICT`/`REPORT_PUBLISH_CONFLICT`; unique-race backstops are mapped to the same conflict rather than a 500. Proofs: `workflows.integration.spec.ts` **14/14** and `report-admin.integration.spec.ts` **27/27**.
- **N−1 compatibility.** `pnpm -F @myofficehrm/db-business migrate compat` replayed all 15 vN−1 query files, including `015-workflow-runtime.sql` (the Phase-3 runtime insert/select/update shapes against the expanded pinned/SLA schema): **PASS**. Report/webhook definition tables are new-only surfaces with no N−1 query shape; the runtime expansion is the rolling binary surface. `migrate coverage` and `migrate drift`: **PASS**.
- **W4 retirement decision — shim retained, dated re-check.** The local migrated catalog contains no real production tenant conversion window to observe (the development catalog had zero non-deleting tenant rows when checked), so clean-run evidence across an actual N−1→N rolling window does **not** honestly exist. Per the card's conditional, `decide-legacy-reader`, `workflow.legacy-backfill`, and the legacy scan seams remain wired and named; they must not be treated as permanent compatibility. Re-check after the first production/self-host fleet completes one full N+1 window with zero W4 rows/findings, and no later than **2027-01-06**; the retirement wave then deletes the shim and lands the deferred partial notification dedupe unique `(tenant_id,user_id,type,payload->>'taskId')` in the same migration wave.
- **Cache + §21 audit.** Workflow/report/webhook definitions do not join the tenant-prefixed in-process config cache in this implementation — resolution reads the row truth through the executor, so there is no new cross-instance invalidation surface; D-P4-9 remains the decision seam if a future optimization caches them. Audit rows remain beside state writes in the same transactions; no metering schema or per-report/per-webhook meter was added; coverage/RLS/grants posture passes (`coverage`/`drift`); the existing JSON admin surfaces keep path-mapped validation and the design-system accessibility posture. No passing §21 code was rewritten.
- **Operational remedies.** Exhausted webhook delivery → inspect `webhook_deliveries` and the subscription, correct endpoint/secret/receiver posture, then deactivate or rotate/re-create as appropriate; no silent redrive API exists. Governor rejection → narrow the published report's filters/grouping or export scope; do not raise caps ad hoc (D-P5-3). Consistency finding → inspect fingerprint/detail, repair the named domain row or configuration through the owning operator path, then let the next scan resolve by absence; the checker never repairs. Stale report execution → inspect the 1:1 `report.export` job heartbeat/last error, cancel the execution if the worker cannot complete it, and re-request export. W4 finding → run/inspect `workflow.legacy-backfill`; after the cutoff it is an error-grade migration-completion defect, not a runtime repair hint.
- **Env posture.** `invite`, first-run provisioning, and platform-audit specs now explicitly establish SaaS posture by removing ambient `TENANT_FIXED_ID` before module config freezes and restoring it afterwards; operator-mode provisioning retains its fixed-posture describe. Under the fixed-tenant shell: `invite.integration.spec.ts` **8/8**, first-run provisioning **2/2**, and `platform-audit.integration.spec.ts` **4/4**; operator-mode provisioning itself is green under the same shell (**11/11**).
- **Post-review scan hardening (owner review, 2026-12-06 — approve + three nits).** Nit 1 (pre-lock draft read redundant): **rejected** — the pre-lock read is load-bearing, not redundant; race-loss and never-had-draft present identical post-lock state (no draft + published exists), so the pre-lock snapshot is the only way to keep the pre-existing `state-invalid` contract for draftless families while classifying true race losses as `*_PUBLISH_CONFLICT`. Nit 2 (legacy scan `limit: 1000` truncation): **fixed** — both legacy scans now keyset-page to completion on the id alone through `CONSISTENCY_SCAN_PAGE`, matching the W5 lane pattern. The same review pass surfaced a worse adjacent instance of the documented P5-T4 defect class in this card's own code: the registry-shrink scan read an UNFILTERED oldest-first `LIMIT 1000` slice of `workflow_instances` and JS-filtered to pending afterwards — terminal rows accumulate forever, so beyond 1000 lifetime instances coverage would silently die and open shrink findings would falsely resolve-by-absence. Fixed in the same wave: the scan is now SQL-filtered (pending + pinned version) and keyset-paged (`listPendingPinnedWorkflowInstancesScanPage`); the bounded legacy helpers remain the backfill job's deliberate per-run batch shape. Nit 3: confirmed — this block names the emission-gap closure explicitly. Regression: `workflow-sla.integration.spec.ts` **12/12** re-run green after the pagination rewrite; typecheck/lint/format clean.
- **PR review round (2026-12-06 — five confirmed findings).** All five fixed and regression-proven in `workflow-sla.integration.spec.ts`'s review-round describe: (1) W2 pin resolution dropped the lifecycle-timestamp checks — it now resolves pins against exactly the rows the runtime loader resolves (existence + family membership), so archiving a used workflow leaves W2 clean while a genuinely dangling node/version/definition pin still journals error-grade (proven through the real unpublish→archive admin lifecycle); executable-publication visibility remains W1's domain. (2) `docker-compose.yml` passes `WORKFLOW_LEGACY_CONTRACT_CUTOFF_AT` through to the api service — verified via `docker compose config` (set value reaches the container; unset stays absent). (3) `workflow.instance.started` audit + outbox attribution credits the initiating actor (`createdBy`, falling back to `requestedBy` for actor-equivalent legacy callers) — an on-behalf leave filing no longer misattributes the durable audit chain to the beneficiary; `requestedBy` remains subject metadata in the payload. (4) `workflow.task.decided` payloads carry the resolved node's id when `decide` backfills a legacy task's pin (the event previously snapshotted the pre-backfill NULL). (5) `workflow.instance.cancelled` payloads resolve the subject employee through the registered subject binding when context lacks `subjectEmployeeId` (legacy/empty-context rows) — closing the erasure-coverage gap (CWE-459: outbox erasure keys on `payload->>'employeeId'`, so those events survived subject erasure). Verified: `workflow-sla.integration.spec.ts` **15/15**, `notifications`+`erase` integration **13/13**, api typecheck/lint clean, format clean.
- **Phase-5 exit-gate evaluation.** 1 generalized approvals/migration: implementation proofs green, but the temporary legacy shim remains under the dated re-check above, so this is **conditionally done pending the retirement wave** rather than silently closed. 2 immutable pinned publishing: **done** (pinned-v1 proof). 3 governed caller-as-user reports: **done** (P5-T7/T8 suites plus 27/27 admin regression). 4 transactional signed retrying SSRF webhooks: **done** (P5-T9 evidence plus the new decided-event fan-out proof). 5 gates/bootstrap/migration/consistency: migration compat/coverage/drift current; `pnpm turbo build typecheck lint` **45/45**, root `pnpm test` **31/31** tasks (api unit lane 278 passed, DB-gated files skipped as designed), and `pnpm format:check` **PASS**. 6 P5-T11 attendance spec: **not this card** — may proceed in parallel and remains a phase-exit blocker. 7 D-P5 deferrals: **recorded, not implemented**; the notification dedupe index is deliberately tied to the W4 retirement wave.

**Non-goals:** new feature scope, premium outputs, attendance/payroll
implementation, canon edits.

---

### P5-T11 — `docs/spec/modules/attendance.md` authored (Phase-6 gate)

**Objective:** author the normative attendance module spec per roadmap
§3's ahead-of-implementation rule, covering `09` §8's attendance scope
and the workflow consumers that Phase 5 has now generalized.

**Context:** same authoring precedent as P1-T13/P2-T12/P3-T10/P4-T12:
mirror module-spec structure, consume canon + this workflow/reporting
spec, seed the Phase-6 backlog, and record findings as deferred decisions
rather than canon edits. Attendance corrections are a canonical workflow
subject; the spec must bind them to the generalized engine instead of
inventing parallel approval machinery.

**Decided segment-contract rulings (owner, P4-T12 review — the spec must
freeze these verbatim):**

1. **Approval gates segmentation** — segmentation does not run on
   unapproved timesheets. The spec must define the resulting semantics:
   a pending/unsubmitted timesheet produces no segments (and what the
   payroll-facing interface exposes in that window — nothing, or an
   explicitly non-consumable draft state).
2. **Segmentation produces the segment contract** — categorized segments
   are exposed via the attendance module's public interface; the
   contract object is the segment, not timesheets, raw clock events, or
   attendance tables.
3. **Payroll consumes only segments** — payroll never reads attendance
   tables or timesheet rows directly (`05` §4's posture, made a named
   contract the boundary lint/spec can enforce).

The spec must also resolve the amendment side the rulings imply:
post-approval corrections re-segment, and the spec defines the
immutability window — whether a segment already consumed by a payroll
run can still change (likely: corrections after consumption produce
delta/amendment segments, never mutate published ones — the spec owns
the decision, not this card's assumption).

**Requirements:** attendance canon review; module boundaries; shift and
time-entry entities; correction workflow subject binding; the
segment-contract section freezing the three rulings above + the
amendment/immutability semantics they imply; integration
with leave/payroll pipeline contracts; Phase-6 backlog seed; bookkeeping
rows/evidence.

**Acceptance:** `attendance.md` normative and structurally parallel;
`docs/spec/modules/README.md` row flips authored with `(P5-T11)`;
Phase-6 backlog covers the full spec surface; docs-only verification
green; no implementation diff.

**Evidence:** (2026-12-06, `feature/p5-attendance-spec`, working tree only — no commit/push)

- **Spec authored.** `docs/spec/modules/attendance.md` is the normative Phase-6 contract: module boundaries; timezone/service-date and roster tri-source resolution; detailed shift templates/assignments; immutable clock-event evidence; canonical timesheet/entry truth; timesheet approval as `attendanceTimesheet`/`attendance.timesheet`; corrections as `attendanceCorrection`/`attendance.correction`; overtime classification and 1:1 TOIL accrual/reversal; leave no-double-counting posture; permissions/API/ESS; audit/outbox/webhook vocabulary; jobs and A1–A9 consistency assertions; migration/erasure/seeds; non-goals; F-ATT-1…F-ATT-8 findings; D-P6-1…D-P6-10 deferrals.
- **Segment rulings frozen verbatim.** Spec §8 repeats the three owner rulings verbatim and resolves their implications: unapproved/unsubmitted periods expose **nothing** (no consumable draft object); the payroll-facing object is exactly the categorized `AttendanceSegment`; payroll consumes segments only. The immutability window starts at first insertion — published segments never mutate even before payroll consumption — and post-approval corrections emit signed full reversal rows plus replacement rows. The lint-enforceable seam is named as `apps/api/src/shared/attendance/segment-contract.ts`, with payroll forbidden from `hrm/attendance` internals.
- **Workflow binding, no parallel machinery.** Timesheet approval binds `subjectType='attendanceTimesheet'`, workflow type `attendance.timesheet`, trigger `attendance.timesheet.submitted`; corrections bind `subjectType='attendanceCorrection'`, workflow type `attendance.correction`, trigger `attendance.correction.requested`. Both use `attendance:approve`, `attendanceApprovals`, `attendance:read`, transactional delivery, manager-mirror assignee resolution, update targets, and post-terminal hooks on the generalized engine.
- **Phase-6 backlog seeded.** `docs/roadmap/phase-6-backlog.md` covers schema/migrations, roster/day-status, capture/kiosk/policy, timesheet approval, correction application, segmentation/export seam, leave/TOIL integration, platform REST/admin, ESS/BFF, consistency/events/closeout, and the P6-T11/P6-T12 payroll-engine/statutory-pack spec-authoring gates. It carries D-P6-0…D-P6-10 and the coverage matrix.
- **Bookkeeping + verification.** `docs/spec/modules/README.md` flips `attendance.md` to authored `(P5-T11)`; `CHANGELOG.md` and `docs/README.md` rows added; this backlog moves to v0.6. `pnpm format:check` is green and the working-tree diff is docs-only (`*.md` only); the card is intentionally uncommitted pending owner review.

**Non-goals:** attendance implementation, payroll integration, biometric
or hardware-provider scope, checklist implementation.

---

## Spec-surface coverage matrix

| Spec section | Owning card(s) |
|---|---|
| §1 canon relationship/boundaries | all cards; enforced by review + P5-T10 |
| §2 workflow definition entities | P5-T1 |
| §3 workflow lifecycle/schemaVersion | P5-T1/P5-T2 |
| §4 workflow grammar | P5-T2 |
| §5 node semantics | P5-T3/P5-T4 |
| §6 runtime entities/state machines | P5-T1/P5-T3 |
| §7 leave migration | P5-T3 |
| §8 approvers/delegation/SLA/escalation | P5-T4 |
| §9 workflow permissions/API/ESS | P5-T5 |
| §10 parallel-systems boundary | P5-T3 + review on every consumer card |
| §11 report entity/lifecycle | P5-T6 |
| §12 report grammar | P5-T6 |
| §13 report permissions/field groups | P5-T7 |
| §14 report execution/query governor | P5-T7 |
| §15 report API/CSV | P5-T8 |
| §16 webhooks | P5-T9 |
| §17 audit/events/notifications | P5-T4/P5-T9/P5-T10 |
| §18 jobs/consistency | P5-T4/P5-T7/P5-T9/P5-T10 |
| §19 migration shaping | P5-T1/P5-T3/P5-T6/P5-T9 |
| §20 seeds | P5-T1/P5-T3/P5-T6/P5-T9 |
| §21 cross-cutting rules | P5-T10 + review on every card |
| §22 non-goals | backlog non-goals; violations are review blockers |
| §23 findings | owning cards above + D-P5-1 |

## Deferred decisions — D-P5 cards

Implementation cards must not silently absorb these. Each returns with
its own eval before build.

### D-P5-1 — Canon mirror batch for F-WR-1…F-WR-9

`workflow-reporting.md` §23 records the mirrors `03`/`06` should receive
at their next edits. Canon edits are explicitly out of implementation
cards; batch them only after the Phase-5 implementation evidence shows
which authored resolutions proved correct.

### D-P5-2 — Private/internal webhook endpoint support

Phase 5 accepts public HTTPS endpoints and refuses private/loopback
ranges. Self-hosted tenants commonly need internal receivers; designing
the operator allowlist, DNS pinning/re-resolution policy, and audit
posture is its own security card.

### D-P5-3 — Governor calibration + operator-tunable limits

The structural cost ceiling and fixed row/time/byte caps are normative
for Phase 5. Whether planner-cost preflight, operator-tunable tenant
limits, or a larger governed export tier is safe requires production
telemetry and a dedicated eval; implementation cards must not loosen the
caps ad hoc.

### D-P5-4 — Repeating/multi-authority escalation semantics

Phase 5 implements one escalation per task with additive visibility and
a recorded secondary authority. Repeating escalation chains, co-assignment
groups, quorum/voting, and reassignment UX require a separate workflow
semantics eval.

### D-P5-5 — Additional report data sources

The initial registry is exactly `employee`, `leave-request`, and
`leave-balance`. Workflow-runtime, attendance, payroll, document, org,
and cross-module analytics sources each need a registry/pipeline-contract
card when their domain exists; tenants cannot add sources by
configuration.

### D-P5-6 — Runtime report parameters + saved views

Phase-5 execution uses the published definition as the complete query
contract. Runtime filter parameters, saved user views, sharing, and
subscriptions are a later UX/safety eval because they change governor
and audit semantics.

### D-P5-7 — Workflow-internal events as workflow triggers

Workflow runtime events are emitted for integration but are not trigger
types in Phase 5. Recursive automation, loop detection, and cross-workflow
orchestration need a dedicated design before any workflow-internal event
becomes triggerable.

### D-P5-8 — Subject-indexed report artifacts

Phase 5 treats generated CSVs as derived multi-subject artifacts: they
expire quickly and every unexpired artifact is purged on employee subject
erasure because selective redaction is impossible without a subject
index. A precise artifact→subject index, narrower deletion scope, or
alternative encrypted/ephemeral delivery design needs its own privacy
eval.

### D-P5-9 — Concurrent same-subject workflow fan-out

The canon/Phase-3 invariant remains one pending process per subject, so
Phase 5 permits one workflow type binding per subject type. Multiple
independent concurrent workflows over the same subject require a
canon-level invariant redesign plus fan-out/join semantics; implementation
cards must not weaken the unique index locally.

### D-P5-10 — Operational task inbox + ESS boundary

Phase 5 keeps `create-task` work on assignment-authorized platform REST
rather than silently widening `13`. Whether operational human tasks need
an ESS/mobile inbox, how assignees without admin navigation discover
them, and whether that is a `13` amendment or a platform-surface feature
require a product/contract eval.

### D-P5-11 — CLA enforcement bot wiring (public launch)

`CLA.md` ships with the publication branch and `CONTRIBUTING.md`/`README`
already promise a bot-enforced signature on every external PR, but the
enforcement machinery itself is not built: `cla-assistant` (or
equivalent) + `.github/cla.yml` + a signature store must be wired when
the repo flips public — the bot cannot be configured or exercised while
the repo is private. Queued with the public-launch items (repo flip,
branch rulesets, private vulnerability reporting) post-P5-T11 — not a
Phase-6 gate.

## Phase-5 gate

Before Phase 6 opens:

1. All approvals execute through the generalized engine; the Phase-3
   linear writer is gone and migration evidence proves no parallel approval
   system remains.
2. Workflow definitions publish immutably through the inherited
   `schemaVersion` machinery; in-flight instances remain pinned.
3. Reports execute only as the caller through the governor; table + CSV
   are the entire free output surface; field-group omission and grouped
   audit are proven.
4. Webhooks fan out transactionally, sign deliveries, retry honestly, and
   enforce the SSRF posture.
5. `pnpm turbo build typecheck lint test` + `pnpm format:check` green;
   bootstrap/migration/consistency evidence current.
6. P5-T11 has authored the attendance module spec and seeded the Phase-6
   backlog.
7. D-P5 deferrals are listed here rather than silently implemented or
   dropped.

## Phase-5 disposition — complete for opening Phase 6 (2026-12-06)

With P5-T10 and P5-T11 complete, the gate evaluates as follows:

1. **Generalized approvals/migration — done with a named compatibility
   carry-forward.** Approval execution is generalized and the parallel
   writer is gone; the legacy reader/backfill shim remains only under
   P5-T10's dated W4 retirement re-check (no later than 2027-01-06). That
   shim is migration compatibility, not a second approval system, and
   Phase-6 consumers must not extend it.
2. **Immutable pinned publishing — done.**
3. **Governed caller-as-user reports — done.**
4. **Transactional signed retrying SSRF-safe webhooks — done.**
5. **Build/migration/consistency evidence — current as recorded in
   P5-T10.**
6. **Attendance spec + Phase-6 backlog — done by P5-T11.**
7. **D-P5 deferrals — recorded above; none silently implemented or
   dropped.**

Disposition: **Phase 5 is complete for the purpose of opening Phase 6.**
The only carried obligation is the explicitly dated W4 retirement wave
(and its coupled notification-dedupe index), which is closeout hygiene
rather than a Phase-6 design blocker. D-P5/D-P6 deferrals return through
their own eval cards.
