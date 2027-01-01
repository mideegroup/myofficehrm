# myOfficeHRM — Module Spec: Workflow + Reporting (Phase 5)

<!--
status: normative
version: 0.4
owner: product owner
depends-on: 00 (§2 three-layer model, §3 non-negotiables, §4 boundaries,
            §5 permanent non-goals, §6 decision log — F6, F14, D2a,
            D3, D14, D17, D18, D27, §9 change control), 01 (§4 V1 scope),
            02 (§2 buckets — platform/workflows + studio-schemas, §7
            outbox, §9 config cache, §10 API conventions), 03 (§3
            RBAC + scoped roles, §5 people + delegation, §6 leave
            subjects, §7 configuration entities + Phase-3 workflow
            shapes, §8 AuditLog/OutboxEvent/Notification/ScheduledJob/
            WebhookSubscription/FileObject/TenantSetting, §9 field
            groups, §10 conventions + record lifecycle, §11 access
            rules + erasure, §12 integrity), 04 (§9 config lifecycle,
            §10 never configurable), 05 (§2 module map — workflow,
            reporting, webhooks edition rows, §4 pipeline contracts),
            06 (§1 workflow engine + one approval abstraction, §2
            events/outbox, §3 reporting + safety, §4 notifications,
            §6 webhooks + API design, §8 pipeline contracts), 07 (§2
            authorization, §3 tenancy, §4 encryption, §7 audit, §9
            extension security, §11 prohibited flexibility), 08 (§3
            compatibility, §4 security tests, §7 DoD, §9 seeds), 09
            (§7 Phase-5 scope, §11 task template), 12 (§3 edition
            boundary — visual designer + advanced reporting premium),
            13 (§1 approvals surface, §2 versioning, §3 capabilities,
            §5 conventions, §7 non-goal — reporting outside BFF), 14
            (§3 expand-contract, §5 export/erasure, §6 observability),
            modules/employee-core (§8 permission model + scope bounds),
            modules/leave (§7 minimal approval core, §9 permissions,
            §10 API/inbox behavior, §12 events/notifications/audit),
            modules/config-engine (§3 custom-field types, §4 JSONB
            values + group gating, §7 definition lifecycle, §8
            schemaVersion machinery, §14 assertions),
            roadmap/development-roadmap (§2 approval-core split, §3
            authoring rule), adr/0007 (conds 6–8, 11–12)
last-updated: 2027-01-01
-->

Phase-5 build spec per `09` §7. `06` is the canon source for workflow,
reporting, events, and webhooks; `03` §7 names the deferred workflow and
report definition entities; `leave.md` §7 is the Phase-3 approval-core
seed this engine generalizes. This document details the semantics the
roadmap §3 row names for it: node semantics + SLA/escalation mechanics,
migration of Phase-3 approvals, and the report-definition schema +
governor limits. Module specs **detail, they never re-decide**: nothing
here amends `06`, `09`, `03`, or `00` §6, and anything that needs a new
ruling is a `00` §9 stop-and-raise, not a spec edit. Where this spec
resolves an ambiguity canon leaves open, the resolution is marked
**[DECIDED]**; where canon needs a mirror or amendment, the gap is
recorded in §23, never edited by this card.

Scope (`09` §7, verbatim): "Internal workflow engine (all approvals
migrate onto it) · report definitions → table + CSV with query governor
(`06` §3) · webhooks on outbox events." The visual workflow designer and
advanced/scheduled reporting stay premium-later (`12` §3); this spec's
free V1 surface is the internal engine, table reports, CSV export, and
webhooks.

Normative language: **MUST** = required, **SHOULD** = expected unless
justified, **MAY** = permitted.

---

## 1. Canon Relationship & Module Boundaries

- Every entity in this module is a **tenant-scoped row** in the shared
  business DB — `tenant_id NOT NULL`, RLS + `FORCE`, composite
  `(tenant_id, …)` keys per `03` §§10–11. Repositories receive only the
  `withTenant()` executor (`03` §11, `adr/0007` conds 6–8); this module
  never touches the platform executor or the raw pool.
- Runtime workflow machinery lives in `apps/api/src/shared/workflows/`
  (the Phase-3 precedent: domain buckets compose it inside their own
  transactions) with the thin REST surface in
  `apps/api/src/platform/workflows/`. The engine remains domain-agnostic:
  it carries no leave/attendance/expense vocabulary and never joins
  subject tables (`06` §1's grep-level test).
- Workflow and report definition grammars are declarative configuration.
  They ride the `packages/studio-schemas` schema/decoder/migrate machinery
  established in Phase 4 (§3.3/§11.3): no executable content, no arbitrary
  SQL/JS/HTML/CSS (`00` §3, `04` §10, `07` §11). Definitions reference
  code-owned registries; they never register behavior.
- **One approval abstraction stands.** Leave, attendance corrections,
  employee profile patches, expenses, and future approval-bearing modules
  route through `WorkflowInstance`/`WorkflowTask`. A per-module approval
  table, status sidecar, or inbox is a review violation (`06` §1).
- Reports execute against live OLTP rows, including JSONB custom fields,
  under the caller's authorization context. There is no reporting replica,
  search index, materialized warehouse, or elevated read role in Phase 5
  (`06` §3). Cross-domain table ownership still applies: report data
  sources are code-owned read contracts, not license for arbitrary joins
  (`05` §4).
- `13` §7 keeps reporting outside the ESS/BFF contract. The only ESS
  workflow surface remains `13` §1's approvals inbox/decision rows;
  platform REST owns definition administration, report execution, and
  webhook administration (`02` §10).

## 2. Workflow Definition Entities — the `03` §7 Set Detailed

`03` §7 names `WorkflowDefinition`/`WorkflowVersion`/`WorkflowNode`/
`WorkflowTransition` without column detail. The detail lands here
(**F-WR-1**). Every definition table carries `schema_version` and the
`03` §10 visibility layer (`createdBy`, `createdAt`, `updatedAt`,
`deletedAt`, `purgedAt`); child rows decode under their version's grammar.

### 2.1 `WorkflowDefinition` — the logical workflow [DECIDED]

```text
WorkflowDefinition: id, tenant_id,
                    key                 -- stable tenant-facing key
                    key_normalized      -- forever-unique lookup form
                    name, description?
                    type                -- workflow_instances.type
                    subjectType         -- workflow_instances.subjectType
                    createdBy, createdAt, updatedAt,
                    deletedAt, purgedAt
```

- `type`/`subjectType` are the exact pair registered by the workflow
  subject registry (§6.1). Tenants never invent either value; a new
  subject type is code, not configuration.
- `UNIQUE (tenant_id, key_normalized)` reserves the key across live,
  archived, and purged rows (`03` §10's forever rule).
- **One logical definition per workflow type** [DECIDED]:
  `UNIQUE (tenant_id, type)`. Conditional variation belongs inside the
  graph, not in competing definitions; this removes trigger-selection
  ambiguity and makes "the workflow for `leave.request`" a single
  tenant-owned object. `key` names that object; `type` is the runtime
  binding.
- `key`, `type`, and `subjectType` are immutable after create. `name`
  and `description` are mutable administrative metadata and audit
  normally.

### 2.2 `WorkflowVersion` — immutable graph versions [DECIDED]

```text
WorkflowVersion:  id, tenant_id, workflowDefinitionId,
                  version              -- monotonically increasing int
                  schemaVersion        -- grammar version, §3.3
                  status               -- draft | published | superseded
                  publishedAt?, publishedBy?,
                  createdBy, createdAt, updatedAt,
                  deletedAt, purgedAt
```

- `UNIQUE (tenant_id, workflowDefinitionId, version)`.
- At most one `draft` per definition: partial unique
  `(tenant_id, workflowDefinitionId) WHERE status='draft'`.
- At most one `published` per definition: partial unique
  `(tenant_id, workflowDefinitionId) WHERE status='published'`. Because a
  definition is unique per `type` and per `key`, this is also the
  **one-published-per-key** invariant.
- `workflowDefinitionId` is a composite FK to the definition. Versions are
  dependent content rows (`CASCADE` only when the definition itself is
  hard-deleted after the zero-reference gate); a version referenced by an
  instance is never physically deleted.

### 2.3 `WorkflowNode` / `WorkflowTransition` [DECIDED]

```text
WorkflowNode:       id, tenant_id, workflowVersionId,
                    key                  -- stable inside the version
                    type                 -- §4.1's closed vocabulary
                    config               -- JSONB, grammar-validated
                    schemaVersion,
                    createdBy, createdAt, updatedAt,
                    deletedAt, purgedAt

WorkflowTransition: id, tenant_id, workflowVersionId,
                    fromNodeId, toNodeId,
                    outcome              -- §4.2's closed vocabulary
                    schemaVersion,
                    createdBy, createdAt, updatedAt,
                    deletedAt, purgedAt
```

- `UNIQUE (tenant_id, workflowVersionId, key)` on nodes; node keys are
  the export/import identity inside a graph, never database ids.
- `UNIQUE (tenant_id, workflowVersionId, fromNodeId, outcome)` on
  transitions. The single-active-path rule (§4.3) makes duplicate
  `always`/outcome edges invalid rather than ordered fan-out.
- Nodes and transitions composite-FK to their version. Transition node
  references are composite FKs inside the same version; cross-version
  edges are impossible by construction.
- `config` is declarative JSON only. It may contain literals, enum keys,
  node references, template keys, permission keys, and bounded predicate
  trees. It MUST NOT contain executable expressions, SQL fragments,
  JavaScript, HTML, CSS, or arbitrary network/container instructions.

## 3. Workflow Definition Lifecycle & `schemaVersion`

### 3.1 Lifecycle — the Phase-4 machine applied [DECIDED]

Workflow versions use the config-engine §7 lifecycle verbatim:

```text
draft --publish--> published --superseded-by-next-publish--> superseded
published --unpublish--> superseded
```

- Draft content is mutable in one transaction; published content is
  immutable. `revise` on published/superseded copies the graph into
  `version+1` draft. Publish validates the complete graph and flips the
  draft/incumbent atomically; the partial uniques resolve races as
  `409 WORKFLOW_PUBLISH_CONFLICT`.
- Publishing a new version never rewires in-flight instances. Instances
  pin `workflowDefinitionId` + `workflowVersionId` at mint (§6.2) and run
  the pinned graph to completion, cancellation, or manual migration by a
  future operator tool (no such tool in Phase 5).
- Unpublish is a tenant act with fail-closed runtime semantics (§6.4):
  without a published version the trigger does not auto-approve, bypass,
  or silently fall back to code. Subject bindings marked approval-required
  reject the domain write with `WORKFLOW_DEFINITION_UNAVAILABLE` until a
  version is republished.

### 3.2 Built-in definitions are data, not a parallel code path [DECIDED]

`leave.md` §7.2 records the migration posture: definition rows are minted
per built-in and `workflowDefinitionId` is backfilled. Therefore Phase 5
does **not** keep a permanent code-native approval engine beside the
definitions engine. The migration seeds each existing tenant's built-in
`leave.request` definition + published v1 graph, and the tenant seed path
acquires the same rows for later tenants. A temporary rolling-deploy
compatibility reader may interpret legacy rows during the migration
window only (§7); it is not a second engine and is removed after the
convergence assertion is clean.

### 3.3 `schemaVersion` posture — inherited, not redesigned

Workflow definition payloads ride the Phase-4 machinery exactly
(config-engine §8): the package registry gains a `workflow` kind beside
`field/form/menu/dashboard/theme`; `SCHEMA_VERSIONS.workflow` starts at
`1`; every write stores current; reads tolerate `[floor,current]` through
`DECODERS`; publish/import runs `migrateDef`; newer-than-current rejects
`422 SCHEMA_VERSION_UNSUPPORTED`; below-floor is unreadable-by-contract.
No workflow-specific versioning theory is introduced.

Three different versions are kept explicit [DECIDED]:

- `WorkflowVersion.version` is the tenant-authored revision of one logical
  workflow;
- `schemaVersion` is the payload grammar version used by decoders and
  `migrateDef`;
- table-shape evolution is product expand-contract migration.

They never substitute for one another. Runtime rows
(`WorkflowInstance`/`WorkflowTask`) do **not** acquire `schemaVersion`:
their shape is canon/product schema and evolves by expand-contract, while
the definition graphs they pin carry grammar versions.

The degradation half inherits the same visibility rule with one
safety-specific reading [DECIDED]: an unresolvable node type, template,
permission key, update target, or registry member is visible as an
`unresolved` finding and the publish of a new version fails closed. An
already-published version affected by registry shrinkage does not crash
runtime, but the engine MUST NOT skip an approval/update node silently —
new triggers fail closed and in-flight instances surface a consistency
finding for operator repair. This is graceful degradation for a control
plane, not silent bypass.

## 4. Workflow Grammar — Triggers, Conditions & Transitions

### 4.1 Node vocabulary (`06` §1 verbatim)

`trigger` · `condition` · `approval` · `notification` · `update-field` ·
`create-task` · `reject` · `complete` · `timeout` · `escalate`.

The vocabulary is fixed in code. Adding a node type is a product-code
change plus grammar/registry/versioning work, never tenant input.

### 4.2 Transition outcomes [DECIDED]

```text
always     -- trigger and non-branching action flow
true/false -- condition-node outcomes
approved/rejected -- approval-node decision outcomes
timeout    -- approval-node SLA side branch only
```

Every source node may emit at most one transition for a given outcome.
`trigger` has exactly one `always` edge; `condition` has exactly one
`true` and one `false`; `approval` has exactly one `approved` and one
`rejected` main-path edge, plus at most one `timeout` SLA edge;
`notification`/`update-field`/`create-task` have one `always`;
`reject`/`complete` are terminal; `timeout`/`escalate` appear only in
the bounded SLA branch described in §8.3.

### 4.3 Graph validity [DECIDED]

Publish-time validation MUST prove:

- exactly one `trigger` node and at least one terminal `reject` or
  `complete` node;
- every node reachable from the trigger; every non-terminal path reaches
  a terminal node;
- the main graph is acyclic and single-active-path — conditional branches
  may rejoin, but no node may emit parallel simultaneous work. Parallel
  approvals/fan-in synchronization are deferred (§22);
- SLA side branches are terminal, acyclic, at most three nodes, contain
  only `timeout`, `escalate`, and `notification`, contain at most one
  `timeout` and one `escalate`, and never rejoin or mutate the main path;
- every referenced event type, subject type, permission key, notification
  template, update target, and approver/recipient source exists in the
  code-owned registries;
- a subject binding marked approval-required by code has at least one
  `approval` node on every terminal main path. This prevents configuration
  from silently converting a mandatory approval into auto-approval.

### 4.4 Conditions — a bounded predicate algebra [DECIDED]

`condition` nodes evaluate a bounded predicate tree over the instance
`context` (§6.2): trigger-event fields plus the subject binding's
projected facts. The grammar is the config-engine §5 class of predicate
algebra, not arbitrary expressions:

- boolean combinators `all`/`any`/`not`, maximum depth 3 and 12 leaves;
- leaf operators `eq`, `ne`, `in`, `notIn`, `lt`, `lte`, `gt`, `gte`,
  `contains`, `startsWith`, `isNull`, `isNotNull`;
- operands are context paths or typed literals; types must match the
  registry-projected fact schema. No type coercion, arithmetic, string
  interpolation, function calls, regex evaluation, SQL, or JavaScript.

A condition failure is a routing outcome (`false`), not an engine error.
If no terminal approval path exists for an approval-required subject,
validation rejects the graph rather than letting runtime infer a bypass.

The initial `leave.request` fact projection is exactly [DECIDED]:
`subjectEmployeeId`, `requesterUserId`, `leaveTypeId`, `leaveTypeCode`,
`leaveTypeUnit`, `unit`, `amount`, `hours`, `startDate`, `endDate`,
`startHalf`, `endHalf`, `requiresAttachment`, `hasAttachment`, and the
subject employee's mint-time `managerEmployeeId`. Values are typed and
snapshotted into `context` at mint; the free-text `reason` and other
potentially sensitive notes are deliberately not condition facts in
Phase 5. Future subject bindings declare their own projections in the
registry with the same minimum-necessary rule.

## 5. Node Semantics

### 5.1 `trigger` [DECIDED]

```json
{
  "eventType": "leave.requested",
  "delivery": "transactional" // or "outbox"
}
```

- `eventType` is a registered outbox/domain event type. The subject
  registry owns the mapping `(eventType, subjectType, type)` and the
  extraction of `subjectId` from the event payload.
- `delivery` is bounded by the subject registry. **`transactional`** is
  for approval-bearing writes whose event payload or domain invariant
  must know the minted task in the same transaction — `leave.request` is
  the canonical case because `leave.requested` carries `taskId` and the
  leave decision spine is atomic. The producer invokes the engine inside
  its write transaction; the outbox event remains the integration fact.
  **`outbox`** is for automation that may start eventually; the workflow
  trigger consumes the event in the outbox dispatch transaction.
- Trigger delivery is idempotent. The one-live-process partial unique on
  the instance subject is the hard dedupe; a replayed outbox event or
  retried producer never mints a sibling process for the same pending
  subject.

### 5.2 `condition`

Evaluates §4.4 and routes `true`/`false`. It writes nothing.

### 5.3 `approval` [DECIDED]

```json
{
  "assignee": { "type": "subject-manager" },
  "sla": { "afterHours": 24 }
}
```

- Mints one `WorkflowTask` with `kind='approval'`, the node's assignee
  resolution, and SLA due timestamps. The instance waits at this node.
- Approver source vocabulary is closed:
  - `subject-manager` — the binding's accountable-manager resolver (the
    Phase-3 leave semantic);
  - `employee` — one configured employee id, liveness-validated;
  - `permission` — no individual assignee at mint; the task parks and is
    visible to holders of the named key whose scope covers the subject
    employee (the existing parked-pool posture).
- Delegation never retargets at mint. Coverage resolves at list/decide
  time exactly as the Phase-3 core established.
- `sla.afterHours = T` means reminder at `T` and the §8 timeout branch at
  `2T` (`06` §1 verbatim). Absence of `sla` means no reminder/timeout
  automation; the task remains pending.

### 5.4 `notification` [DECIDED]

```json
{
  "templateKey": "workflow.generic",
  "recipients": [{ "type": "requester" }]
}
```

Queues notification derivation through the outbox — `06` §2 says
notifications derive from events, so this node MUST NOT write
`Notification` rows inline. It appends a
`workflow.notification.requested` event in the workflow transaction,
mints a `WorkflowTask` with `kind='notification'` as its pinned
execution/history row, and completes that row once the event is durably
queued; it is not human work. Recipients use a closed source vocabulary
(`requester`, `assignee`, `employee`, `permission`, `delegates`) and the
template key references `NotificationTemplate`; free-form executable or
HTML templates are prohibited. The notification consumer resolves the
recipient sources live at dispatch, applies preference suppression and
outbox-event dedupe, renders/stores copy through the existing machinery,
and writes the per-user rows. Email/push delivery remains provider work
outside Phase-5 scope (`06` §§4–5).

### 5.5 `update-field` [DECIDED]

```json
{ "target": "leave.request.apply-approval", "value": null }
```

`target` names a registered update capability exposed by the subject's
owning module. It is never a raw column name or SQL assignment. The
capability executes inside the workflow transaction and is responsible
for domain invariants, audit, and typed validation. This is how the
canon example's "update balance" step is represented without letting
workflow configuration write leave tables directly. The node mints a
`WorkflowTask` with `kind='update-field'` as its pinned execution/history
row and completes it in the same transaction; it is not human work. A
target registry entry declares its value type; literal values validate
against it.

### 5.6 `create-task` [DECIDED]

```json
{
  "title": "Review contract",
  "instructions": "Confirm the signed contract is attached.",
  "assignee": { "type": "permission", "permission": "employee:write" },
  "dueInHours": 72
}
```

Mints a `WorkflowTask` with `kind='create-task'` — operational human
work that blocks this workflow instance until completed. It is part of
the workflow instance's state machine. Completion authority follows the
same assignee/delegate/subject-override composition as approvals, minus
the approve/reject vocabulary. The workflow resumes on completion.

### 5.7 `reject` and `complete` [DECIDED]

`reject` terminates the instance as `rejected` and records the node's
configured/static reason in context. `complete` terminates successfully
with `outcome` in its config:

```json
{ "outcome": "approved" } // or "completed"
```

- `approved` is valid only when the graph contains at least one approval
  node. It is the terminal outcome leave-style approval processes use.
- `completed` is the terminal outcome for non-approval automation or
  mixed workflows whose successful end is not an approval decision.
- `completed` is therefore an additive terminal value in the instance
  vocabulary (**F-WR-2**); `approved`/`rejected` remain the approval
  outcomes the Phase-3 rows already use.

### 5.8 `timeout` and `escalate`

These are SLA-branch nodes only (§8.3). `timeout` stamps/emits the
timeout fact; `escalate` broadens or retargets acting authority per §8.4.
They are never general-purpose main-path nodes in Phase 5.

## 6. Runtime Entities & State Machines

### 6.1 The expanded subject registry [DECIDED]

The Phase-3 subject registry remains the boundary, expanded rather than
replaced. A binding now names:

- `subjectType`, `type`, trigger `eventType`, and allowed trigger
  delivery mode(s);
- `overridePermission`, `delegationScope`, `readPermission`;
- whether the subject is approval-required (fail-closed if no valid
  published approval path exists);
- resolvers for subject employee, initial assignee where applicable,
  subject summary/inbox projection, projected condition facts, registered
  update targets, and post-terminal domain hooks.

Bindings remain code-level registrations, never tenant configuration.
The engine composes; the owning module enforces domain invariants.

Because `03`/the Phase-3 core's hard invariant is one pending process per
`(tenant,subjectType,subjectId)` — deliberately not per workflow type —
the Phase-5 registry allows only one workflow `type` binding per
`subjectType` [DECIDED]. Conditional variation belongs in that graph.
Independent concurrent workflows over the same subject would require a
canon-level invariant change and are non-goals, alongside parallel
fan-out.

### 6.2 `WorkflowInstance` — generalized shape [DECIDED]

The existing table is expanded additively:

```text
WorkflowInstance: id, tenant_id, type,
                  workflowDefinitionId,   -- backfilled; eventually required
                  workflowVersionId,      -- additive; pinned at mint
                  subjectType, subjectId, -- value refs, no FK
                  requestedBy?, status,
                  currentNodeId?,          -- nullable after terminal
                  context,                 -- JSONB execution facts
                  createdAt, updatedAt, completedAt,
                  createdBy, deletedAt, purgedAt
```

- `workflowDefinitionId`/`workflowVersionId` pin the definition and exact
  immutable graph. Composite FKs are added once backfill convergence makes
  them enforceable; before that they remain value refs for rolling
  compatibility (§7).
- `context` is bounded JSONB (target maximum 32 KiB) containing the
  trigger event id/type/occurrence, subject id/type, projected facts used
  in conditions, and small node outputs needed downstream. It is not a
  document store, not arbitrary user JSON, and never contains secrets.
- `currentNodeId` identifies the active wait/automation node for recovery
  and inspection. Automated chains execute synchronously until the next
  human task or terminal node; there is no separate node-run table in
  Phase 5 because state transitions remain transactional and auditable.
- `status` vocabulary becomes `pending | approved | rejected | completed |
  cancelled` (**F-WR-2**). `pending` means in-flight, including waiting on
  operational tasks or automation, preserving the Phase-3 one-live-process
  unique. `UNIQUE (tenant_id, subjectType, subjectId) WHERE
  status='pending'` remains the hard invariant.

### 6.3 `WorkflowTask` — generalized shape [DECIDED]

The existing table is expanded additively:

```text
WorkflowTask: id, tenant_id, workflowInstanceId, workflowNodeId,
              sequence, kind                 -- registry-bounded node kind
              title?, instructions?,          -- create-task human work
              assigneeEmployeeId?,            -- NULL = parked/system
              status                         -- below
              dueAt?, reminderDueAt?, timeoutDueAt?,
              remindedAt?, timedOutAt?, escalatedAt?,
              escalationTarget?, escalatedToEmployeeId?,
              decidedBy?, decidedAt?, comment?,
              completedBy?, completedAt?,
              decisionIdempotencyKey?,
              createdAt, updatedAt, createdBy, deletedAt, purgedAt
```

- `WorkflowTask` is the durable node-execution row the Phase-3 shape
  anticipated ("nodes produce tasks"). `kind` remains an open,
  registry-bounded vocabulary rather than a SQL CHECK; the Phase-5
  registry starts with exactly `approval`, `update-field`,
  `notification`, and `create-task`. Trigger/condition/reject/complete/
  timeout/escalate are control nodes and do not mint task rows.
- `approval` and `create-task` are human wait rows: approvals use decide
  semantics; create-tasks use complete semantics. `update-field` and
  `notification` are automated execution/history rows normally committed
  already `completed`; `completedBy NULL` means system.
- `completed` is additive task status (**F-WR-2**):
  `pending | approved | rejected | completed | skipped | cancelled`.
- `workflowNodeId` ties the task to the pinned graph node. Existing rows
  backfill to the built-in approval node (§7); new rows always carry it.
- `sequence` remains unique per instance and monotonically increasing in
  mint order. SLA fields are snapshots computed at mint, not recalculated
  when a definition changes.
- First terminal decision/completion wins under the instance row lock.
  Re-decision is immutable history; the F-LEAVE-3 decision idempotency
  posture continues unchanged for approval tasks.

### 6.4 Execution rules [DECIDED]

- Automated nodes execute in the triggering/decision/completion
  transaction until a human wait node or terminal node. Failure rolls the
  whole transition back; retries come from the triggering event/job, not
  partial graph state.
- Approval-required subject writes fail closed when no published valid
  version exists, the trigger cannot bind, or validation/registry drift
  makes execution unsafe (`WORKFLOW_DEFINITION_UNAVAILABLE`). There is no
  implicit auto-approve path.
- Cancellation is requester/administrative and subject-scoped exactly as
  Phase 3: instance `cancelled`, pending tasks `cancelled`, outstanding
  reminder/timeout jobs become no-ops by state check, audit in the same
  transaction.
- Completed instances and tasks are history. They may be archived/purged
  only under the §10 visibility rules and never edited back into flight.

## 7. Migration of the Phase-3 Approval Core

Migration is a conversion, not a parallel run [DECIDED]:

1. **Expand** — add definition/version/node/transition tables and the
   additive runtime columns/constraints in expand-contract migrations.
2. **Mint built-ins** — a tenant-scoped data migration creates the
   built-in `leave.request` definition and published v1 graph matching
   Phase-3 behavior: trigger `leave.requested` → manager approval →
   registered leave approval application → requester notification →
   complete(`approved`), with rejection routing to requester notification
   → reject. The seed path provisions the same graph for new tenants.
3. **Backfill runtime rows** — every existing `workflow_instances` row
   receives `workflowDefinitionId`, `workflowVersionId`, and context for
   the built-in graph; every existing task receives the built-in approval
   node id. Pending instances pin `currentNodeId` at that approval node;
   terminal history has no current node. No task is re-minted, no decision
   replayed, no notification re-emitted, and subject/history ids remain
   stable.
4. **Cut over writes** — leave submission stops constructing the linear
   task by hard-coded shape. It invokes the published definition through
   the transactional trigger in the same transaction, preserving the
   `leave.requested` payload's `taskId` and the leave invariants. The
   decide spine resolves the pinned graph and executes downstream nodes
   in the same transaction.
5. **Retire compatibility** — a bounded legacy reader may treat a NULL
   `workflowDefinitionId` as the built-in graph only during the
   rolling-deploy/backfill window. New N binaries always write both
   definition and version ids; the only expected NULL source is an N−1
   binary during the rolling window. A temporary `workflow.legacy-backfill`
   job runs every five minutes in that window and converges stragglers
   without replaying decisions/notifications. W4 counts remaining NULLs or
   missing node links; once the fleet is fully on N and W4 is clean, the
   job is retired. A contract migration may tighten nullability/FKs no
   earlier than the next release train carrying that evidence. Indefinite
   NULL-as-builtin behavior is prohibited.
6. **Notifications exactly once** — approval assignment/decision
   notification derivation moves to the generalized workflow events
   without double-sending the leave-specific Phase-3 rows. The migration
   evidence must prove one notification per recipient/event pair.

The migration never changes a leave decision outcome. Rejected/cancelled
history remains terminal history; pending work keeps its assignee and
decision idempotency keys.

## 8. Approver Resolution, Delegation, SLA & Escalation

### 8.1 Decide authority

The Phase-3 three paths continue and generalize to every approval
subject: assigned employee, active delegate coverage of the assigned
employee, or the subject binding's override permission scope-covering the
subject employee. A parked task (NULL assignee) is decidable only through
the override path. Escalation may add the §8.4 escalated employee as an
additional direct authority; all acting delegates still evaluate live at
decide time.

### 8.2 Operational-task completion authority

`kind='create-task'` completion uses the same accountability composition
with `completedBy` recorded. Completion never means approval and never
writes `decidedAt`; the workflow resumes only after `completedAt` is
set.

### 8.3 SLA machinery [DECIDED]

At approval-task mint the engine computes
`reminderDueAt = createdAt + T` and `timeoutDueAt = createdAt + 2T` for
`sla.afterHours = T`. The job runner registers a `workflow.sla` sweep.
The sweep claims due tasks in small tenant-scoped batches, rechecks state
under the instance lock, and performs exactly one reminder and at most
one timeout-branch execution per task:

- at `reminderDueAt`, if still pending and not reminded, the assignee and
  currently covering delegates receive the approval reminder
  notification; `remindedAt` is stamped in the same transaction;
- at `timeoutDueAt`, if still pending and the pinned approval node has a
  `timeout` edge, the bounded SLA side branch executes once. The main
  approval remains pending unless a separate decision/completion/cancel
  transition occurs.

### 8.4 Escalation semantics [DECIDED]

`06` §1 says "escalate to the next approver (or `03` Delegation)" without
defining assignment mutation. Phase 5 adopts **additive visibility with a
recorded secondary authority**:

- `target='next-approver'` resolves the assignee that the next approval
  node in the pinned main path would use. The current task keeps its
  original assignee and records that employee in
  `escalatedToEmployeeId`; either direct assignee may decide, delegates
  of either evaluate normally, and the first decision wins under the
  instance lock.
- `target='delegation'` does not rewrite accountability. It notifies the
  assignee's currently covering delegates, who already hold acting power
  under `03` Delegation/§8.1.
- If no target resolves, the escalation is recorded as parked/unresolved
  and the override-permission pool remains the bounded fallback; a
  consistency finding surfaces the configuration.
- One escalation per task is Phase-5 scope. Repeating escalation chains,
  co-assignment groups, and voting/quorum semantics are deferred (§22 and
  D-P5-4).

### 8.5 Reminder/escalation auditability

Every reminder, timeout, and escalation writes a same-transaction audit
row and emits the workflow events in §17. Scheduled execution uses the
job runner's tenant context, heartbeat, retry/backoff, and exhaustion
contract (`adr/0007` cond 11); failures are never silent.

## 9. Workflow Permissions, API & ESS Surface

### 9.1 Keys [DECIDED — module specs name their keys]

Definition administration keys mirror the studio lifecycle convention:

`workflow:read` · `workflow:write` · `workflow:publish` ·
`workflow:archive` · `workflow:restore` · `workflow:purge` ·
`workflow:hard-delete`.

| Key | Seeded roles | Controls |
|---|---|---|
| `workflow:read` | tenant-admin, system-administrator | definition/version/graph reads + validation diagnostics |
| `workflow:write` | tenant-admin, system-administrator | create/revise drafts + import bundles |
| `workflow:publish` | tenant-admin, system-administrator | publish/unpublish live graph versions |
| `workflow:archive`/`restore` | tenant-admin, system-administrator | lifecycle visibility transitions |
| `workflow:purge`/`hard-delete` | tenant-admin, system-administrator | purge recovery + zero-reference final delete |

- `workflow:read` reads definitions/versions/graphs and validation
  diagnostics. Runtime instance inspection continues to use the subject
  binding's `readPermission` path, not this admin key alone.
- `workflow:write` creates/revises drafts and imports; `workflow:publish`
  publishes/unpublishes because it flips live process behavior.
- Lifecycle verbs follow `03` §10. A definition/version referenced by an
  instance is never hard-deleted.
- `tenant-admin` + `system-administrator` hold all keys at seed;
  `manager` holds none (assignment, not a permission key, is approver
  authority — the leave precedent).

### 9.2 Platform REST (admin — `02` §10 conventions)

```text
GET/POST /workflow/definitions · GET/PATCH /workflow/definitions/:id
POST /workflow/definitions/:id/revise
POST /workflow/definitions/:id/publish · /:id/unpublish
POST /workflow/definitions/validate
GET /workflow/definitions/export · POST /workflow/definitions/import
lifecycle verbs + DELETE under the §10 zero-reference gate
GET /workflow/instances/:id (+ pinned graph position + tasks)
GET /workflow/tasks?status=&assignee=
POST /workflow/tasks/:id/complete       -- kind='create-task' only
```

Conventions: canon envelope + cursor + request IDs + `Idempotency-Key`
on row-minting mutations (`02` §10). `GET /workflow/instances/:id` keeps
the Phase-3 disclosure posture: requester or a principal covered by the
subject binding's read permission; otherwise 404. The operational task
list/completion routes are assignment-authorized: an assignee, covering
delegate, escalated actor, or subject override principal may act without
holding `workflow:read`; definition-admin keys never substitute for task
authority.

### 9.3 ESS surface

`13` §1's approvals rows remain the contract surface and their semantics
generalize across subject types without a version-breaking shape change:

- `GET /bff/v1/approvals` lists pending approval tasks the caller may act
  on, using the subject registry for summaries;
- `POST /bff/v1/approvals/{id}/decision` decides approval tasks only;
- operational `kind='create-task'` work is not forced into the approvals
  contract in Phase 5 and is not advertised as an approval (`13` §7's
  scope discipline stands);
- `capabilities.modules.approvals` remains the honest module flag. No new
  reporting or workflow-admin capability is added to the BFF because those
  are platform-REST surfaces (`13` §7).

## 10. The Parallel-Systems Boundary — what is not a `WorkflowTask`

A `WorkflowTask` is exactly the durable execution/work row minted by an
executable workflow-instance node: approval and create-task rows wait for
people; update-field and notification rows record automated execution.
It is not a general purpose todo primitive [DECIDED]:

- onboarding/offboarding checklist items are **not** `WorkflowTask`s.
  They are template-seeded operational obligations with independent
  assignee/due/completion state and lifecycle-event triggers; D-P4-8's
  `checklists.md` owns them. They must not be folded into this spec or
  hidden inside workflow tables to satisfy that card.
- `Notification` rows are delivery artifacts, not tasks. A
  `kind='notification'` workflow task is only the pinned execution record
  that caused them; neither row carries approval authority by itself;
- domain rows (leave requests, attendance corrections, profile patches,
  expense claims) are subjects, not tasks;
- a standalone todo/reminder system is out of scope. `create-task` nodes
  exist only inside workflow instances;
- parallel per-module approval tables/statuses remain prohibited. A
  checklist primitive is legitimate precisely because it is not an
  approval system (`06` §1's boundary, not an exception to it).

## 11. `ReportDefinition` Entity & Lifecycle

### 11.1 Shape [DECIDED]

`03` §7 names `ReportDefinition` without detail (**F-WR-1**). It is a
versioned definition row rather than a separate `ReportVersion` table:

```text
ReportDefinition: id, tenant_id,
                  key, key_normalized,
                  version,
                  schemaVersion,
                  status              -- draft | published | superseded
                  name, description?,
                  dataSource          -- §12.1 registry key
                  definition          -- JSONB payload, §12.2
                  publishedAt?, publishedBy?,
                  createdBy, createdAt, updatedAt,
                  deletedAt, purgedAt
```

- `UNIQUE (tenant_id, key_normalized, version)`; `key_normalized` is
  forever-reserved across visibility states.
- At most one draft per `(tenant_id,key)` and at most one published per
  `(tenant_id,key)` — the same partial-unique invariant family as
  workflow versions, without a logical parent table because canon names
  no parent entity.
- `dataSource` is indexed outside the JSONB payload for validation and
  registry drift scans; the executable content lives in `definition`.

### 11.2 Lifecycle

The workflow §3.1 lifecycle applies verbatim: drafts mutable, published
immutable, publish validates the complete payload and supersedes the
incumbent in one transaction, revise copies a version forward, unpublish
demotes to superseded. There is no built-in report fallback: an
unpublished report simply is not executable. Published versions are the
only executable/exportable versions; drafts MAY be validated and previewed
by editors with `report:write` + `report:execute` (§13.1) but are never
shareable as live reports.

### 11.3 `schemaVersion` posture — inherited, not redesigned

Report definitions ride the same Phase-4 machinery as workflow (§3.3):
the package registry gains a `report` kind at version `1`; writes store
current; reads decode `[floor,current]`; publish/import migrates through
`migrateDef`; newer rejects `SCHEMA_VERSION_UNSUPPORTED`; below-floor is
unreadable-by-contract. Registry shrinkage degrades visibly: unknown
columns are omitted with an unresolved marker, while an unknown data
source makes the report non-executable. No silent permission widening or
raw-SQL fallback exists.

The same three-version distinction applies: `ReportDefinition.version` is
the tenant-authored revision, `schemaVersion` is the payload grammar
version, and table-shape evolution is product migration.
`ReportExecution` rows do not carry `schemaVersion`.

### 11.4 Built-in definitions & tenant enablement [DECIDED — 2026-12-08 owner ruling]

Requirements (owner): built-in reports are available to every tenant by
default; tenant administrators can enable or disable a built-in report;
tenant administrators can create custom reports (the §11 row they
already own — no special casing needed).

- **Built-in definitions are data, not a parallel code path** — the
  workflow §3.2 posture applied verbatim. A code-owned
  `BUILTIN_REPORT_DEFINITIONS` set (`{key, name, description,
  dataSource, category, definition}` — `category` from the §15.4
  registry) drives minting: the neutral tenant seed provisions each
  built-in as a published `v1` row, and a data migration backfills
  existing tenants. Seeding is idempotent on `(tenant_id,
  key_normalized)`.
- `ReportDefinition` gains **`builtin: boolean`** (default `false`,
  additive) recording provenance — provenance is display/admin metadata
  only; a built-in row rides the IDENTICAL lifecycle (revise, publish,
  archive, purge) with no special-cased gates. A tenant may customize a
  built-in by revising it under the same `key`; it never forks.
- `ReportDefinition` gains **`enabled: boolean`** (default `true`,
  additive) — the tenant-admin enable/disable switch. `enabled=false`
  is fail-closed, not cosmetic: the definition is absent from the §15.4
  nav injection AND `query`/`export`/preview reject it
  (`STUDIO_DEF_STATE_INVALID`-family state error — the report is
  disabled, not permission-denied). The flag is independent of status —
  a published row can sit disabled.
- §11.2's "no built-in report fallback" stands unchanged — built-ins
  are ROWS, not a code-side fallback: an unpublished, disabled, or
  never-seeded key has no executable shadow. Row absence means the
  report does not exist.

## 12. Report Grammar — Data Sources, Columns & Filters

### 12.1 Data-source registry [DECIDED]

Reports never name tables or SQL. `dataSource` selects a code-owned read
contract. The initial Phase-5 registry is exactly:

| key | root read contract | base row visibility |
|---|---|---|
| `employee` | employee profile + live org reference projections + `custom_fields` | `employee:read` scope coverage |
| `leave-request` | leave request + employee/type/type-status projections | `leave:read` scope coverage |
| `leave-balance` | leave balance + employee/type projections | `leave:read` scope coverage |

`team:read` is not a report row-read path in Phase 5 [DECIDED]: it is a
presence/team-view permission, while reports render detail columns and
bulk export. Presence-aware manager reporting is a separate data-source
design, not a silent widening of `team:read`. Each registry entry declares root row access, stable column keys,
labels, value types, filter/sort/group/aggregate capability, reference
display projections, sensitive field-group tags, and whether
`customFields.*` expansion is supported. Adding a data source is a code
registry amendment with tests, never tenant configuration. Attendance,
payroll, workflow-runtime, and cross-module analytics sources are later
cards (D-P5-5), not silent extensions.

Lookup-backed employee attributes (`title`, `gender`, `maritalStatus`,
`employmentType`, `employmentBasis`) are registry reference columns whose
stable value is the Lookup Data UUID and whose display projection is the
current label. `customFields.*` expansion maps `lookup-data-ref` and
`lookup-data-multi-ref` definitions to the same reference semantics
(scalar object / array of objects in cells). Report compilation resolves
labels through the shared Lookup Data contract; reports never query
`lookup_data_*` tables directly and never implement their own label
resolution. Filtering and grouping use stable UUIDs, never label text;
inactive or archived values retained on rows remain readable with their
current labels. Tenant-created value UUIDs are tenant-local in exported
report definitions and are never rewritten on import.

### 12.2 Definition payload [DECIDED]

```json
{
  "columns": [{ "key": "employeeNumber", "label": "Employee #" }],
  "filters": { "all": [{ "field": "status", "op": "eq", "value": "active" }] },
  "sorting": [{ "key": "lastName", "direction": "asc" }],
  "grouping": [{ "key": "department.name" }],
  "aggregations": [{ "op": "count", "as": "employees" }],
  "permissions": ["employee:read"],
  "outputFormats": ["table", "csv"]
}
```

- `columns` — 1..24 entries, unique keys, registry-valid. Custom fields
  use `customFields.<field-key>` and count toward a maximum of 8 per
  report. Labels are bounded display text.
- `filters` — the same bounded predicate-algebra family as §4.4, maximum
  depth 3 / 12 leaves / `in` lists 100 values. Only registry-filterable
  columns may appear; values type-validate strictly.
- `sorting` — at most 3 registry-sortable keys. The compiler appends the
  root id as final tiebreaker so cursor pagination is stable.
- `grouping` — at most 2 registry-groupable keys. Presence of grouping
  switches output from detail rows to grouped rows. Grouping without
  aggregations returns distinct group rows; aggregations without grouping
  return one grand-total row.
- `aggregations` — at most 5 entries. `count` is always valid; `sum`,
  `avg`, `min`, and `max` are valid only where the column type registry
  permits them. Mixed-currency money aggregation rejects at validation
  unless the definition groups by or filters to one currency (D18 stays
  lossless — no float conversion).
- `permissions` — additional existing permission keys, ALL required to
  execute. They narrow access only; they never grant the report keys,
  base row visibility, field groups, or scope coverage.
- `outputFormats` — non-empty subset of exactly `table` and `csv`. This
  is the V1 scope verbatim. Excel, PDF, charts, scheduled reports, and
  email delivery are **premium — deferred** (`06` §3, `12` §3).

### 12.3 Validation posture

Publish/import validation rejects unknown registry members, disallowed
operators, malformed typed literals, mixed-currency aggregates,
permission keys that do not exist, duplicate columns, and output formats
outside V1. Runtime revalidates the pinned published payload against the
current registry before execution because a registry may shrink after
publication; drift follows §11.3's visible degradation rules.

## 13. Report Permissions & Field-Group Enforcement

### 13.1 Keys [DECIDED — module specs name their keys]

`report:read` · `report:write` · `report:publish` · `report:execute` ·
`report:export` · `report:archive` · `report:restore` · `report:purge` ·
`report:hard-delete`.

| Key | Seeded roles | Controls |
|---|---|---|
| `report:read` | tenant-admin, system-administrator | definition/execution metadata reads |
| `report:write` | tenant-admin, system-administrator | create/revise drafts + import bundles |
| `report:publish` | tenant-admin, system-administrator | publish/unpublish executable versions |
| `report:execute` | tenant-admin, system-administrator | table queries/previews as the caller |
| `report:export` | tenant-admin, system-administrator | CSV export + artifact download |
| `report:archive`/`restore` | tenant-admin, system-administrator | lifecycle visibility transitions |
| `report:purge`/`hard-delete` | tenant-admin, system-administrator | purge recovery + zero-reference final delete |

- definition administration follows the workflow/studio split:
  read/write/publish plus lifecycle keys;
- `report:execute` runs table previews/queries of published definitions;
- `report:export` is additionally required for CSV because export is bulk
  data exfiltration. Scope bounds apply to both keys normally;
- `tenant-admin` + `system-administrator` hold all report keys at seed;
  `manager` receives neither execute nor export by default.

### 13.2 Rows are born-filtered as the caller [DECIDED]

A report executes as the calling principal inside the normal tenant
executor and authorization resolver. It never elevates to owner, never
uses a reporting service account, and never treats definition authorship
as data authorization. The effective row set is the intersection of:

1. the data source's base visibility rule (§12.1);
2. the caller's scope-bounded grants;
3. the definition's additional `permissions` list; and
4. report `execute`/`export` permission.

A caller without the base row read path cannot execute the report at all
(`403 PERMISSION_DENIED`). Rows outside scope never enter the query
projections, aggregates, counts, or CSV — aggregate leakage is access
exactly as row leakage.

### 13.3 Field-group columns — `06` §3's hard clause

`03` §9 field groups apply to report columns. A column the caller cannot
read does not render in their report:

- if a column carries `compensation`, `financial`, `identity`,
  `documents`, or `notes` and the caller lacks `<group>:read`, the whole
  column is omitted from the effective column list for both table and
  CSV. Grouping on an unreadable column is invalid at execution because
  the grouping values themselves are sensitive; no fallback grouping is
  invented;
- custom-field columns additionally evaluate the field def's access axis
  per subject (config-engine §9.2). Cells outside a row-dependent axis
  render as absent/null without distinguishing "restricted" from "empty";
  group omission remains column-level as above;
- field-group enforcement is use-based, not merely display-based
  [DECIDED]: a filter, sort key, grouping, or aggregation that references
  a grouped column the caller cannot read rejects execution with
  `403 REPORT_FIELD_GROUP_DENIED`. Silent omission would either leak a
  side channel or widen the result set into a misleading report. Custom
  fields whose access is row-dependent (`self`/`manager`) are display-only
  in Phase 5 — they may be selected as cells but may not filter, sort,
  group, or aggregate;
- if zero columns remain, execution rejects `422 REPORT_NO_READABLE_COLUMNS`
  rather than emitting a misleading empty-shaped export;
- execution that renders grouped data writes one audit row naming the
  report, execution id, data source, rendered field groups, and column
  keys — never row values. This satisfies `03` §9's non-owner read audit
  obligation at report granularity [DECIDED];
- omit-don't-error never widens silently: the response's effective column
  list is the truth the client renders, and CSV exports use exactly that
  same list.

## 14. Report Execution & the Query Governor

### 14.1 Execution entities [DECIDED]

Interactive table queries need no persisted row. CSV export is always
materialized through a tenant-scoped execution row because asynchronous
execution needs inspection/idempotency:

```text
ReportExecution: id, tenant_id, reportDefinitionId, reportVersion,
                 requestedBy, format ('csv'),
                 status (queued|running|completed|failed|cancelled),
                 rowCount?, byteSize?, fileObjectId?,
                 errorCode?, errorMessage?,
                 idempotencyKey?,
                 createdAt, startedAt?, completedAt?,
                 createdBy, updatedAt, deletedAt, purgedAt
```

`UNIQUE (tenant_id,idempotencyKey) WHERE idempotencyKey IS NOT NULL` gives
first-mint replay semantics. A partial unique
`(tenant_id) WHERE status='running'` backs the one-running-export governor;
queued executions run FIFO by `(createdAt,id)`. Generated CSVs live in
private `FileObject` storage, are issued only through authorized signed
download, and expire after 7 days [DECIDED]; the retention sweep deletes
expired artifacts. The artifact is generated data, not an uploaded file,
so it is written clean by construction rather than passing through
user-upload AV state.

Artifacts are derived multi-subject data and are not row-addressable by
employee. Subject erasure therefore purges **all unexpired report
artifacts in the tenant** while retaining execution metadata [DECIDED] —
the artifacts are regenerable, and selective redaction would require a
subject-indexing design Phase 5 does not have. That narrower design is
D-P5-8, not an implementation-time shortcut.

### 14.2 Governor contract — load-bearing [DECIDED]

Every report query passes through one server-side `ReportQueryGovernor`;
no controller/repository may bypass it. The governor enforces structural
cost, row, and time limits:

| Control | Phase-5 limit |
|---|---|
| Structural cost ceiling | closed data-source registry; registered joins only; no cartesian products; max 24 columns / 8 JSONB custom-field columns / depth-3 12-leaf filters / 3 sort keys / 2 group keys / 5 aggregates |
| JSONB cost | only typed `customFields.<key>` extraction by bound key; no recursive traversal, arbitrary `jsonb_path`, or user-supplied operators |
| Interactive rows | max 500 rows per page (`13`'s established page ceiling), keyset pagination only |
| Interactive time | transaction-local statement timeout 5 seconds per page |
| CSV rows | max 50,000 rows total; batches of 500 with `LIMIT cap+1` overflow detection |
| CSV bytes | max 10 MiB generated artifact |
| CSV time | transaction-local statement timeout 10 seconds per batch; job heartbeat + runner backoff apply |
| Concurrency | one running CSV export per tenant; additional exports queue. Interactive queries use normal request concurrency + per-tenant rate posture |

- A governor excess fails honestly: `REPORT_GOVERNOR_LIMIT` or
  `REPORT_GOVERNOR_TIMEOUT`. CSVs never silently truncate; a partial
  artifact is discarded and the execution is `failed` with the governor
  code. The operator remedy is narrower filters or a future governed
  premium/large-export path — not disabling the guard.
- The cost ceiling is deliberately structural: PostgreSQL planner cost is
  an estimate, not a security boundary. The enforceable cost control is
  the closed join/column/filter shape plus row/time caps; exposing raw
  planner-cost tuning is a D-P5-3 operational calibration question, not a
  Phase-5 assumption.
- Every statement is read-only, parameterized, tenant-scoped by the normal
  executor/RLS, and runs with transaction-local timeout. No string
  interpolation of field names, values, sort directions, or SQL fragments
  is permitted; identifiers come only from the registry compiler.

### 14.3 Async execution

CSV export requests return `202` with a `ReportExecution`. The
`report.export` job type runs through the existing job runner with tenant
context, heartbeat, retry/backoff, and exhaustion reporting. Governor
failures are terminal user/configuration errors and do not consume retry
attempts as transient infrastructure failures. Cancellation is explicit:
a queued execution becomes `cancelled` without running; a running
execution is cancelled between batches, marks `cancelled`, and discards
any partial artifact. Table queries execute synchronously and never
stream unbounded result sets.

## 15. Report API Surface & CSV Contract

### 15.1 Platform REST (admin — `02` §10 conventions)

```text
GET/POST /reports/definitions · GET/PATCH /reports/definitions/:id
POST /reports/definitions/:id/revise
POST /reports/definitions/:id/publish · /:id/unpublish
POST /reports/definitions/validate
GET /reports/definitions/export · POST /reports/definitions/import
lifecycle verbs + DELETE under the §10 zero-reference gate

POST /reports/definitions/:id/query     -- table; cursor paginated
POST /reports/definitions/:id/export    -- CSV; 202 ReportExecution
GET /reports/executions/:id
POST /reports/executions/:id/cancel     -- queued/running export cancellation
POST /reports/executions/:id/download   -- signed artifact issuance
```

Conventions: canon envelope + cursor + request IDs + idempotency keys on
row-minting mutations. Runtime parameter replacement is not in Phase 5;
the published definition is the query contract. Export definition bundles
follow the Phase-4 export/import posture: published definitions only,
envelope `formatVersion`, no tenant ids inside portable content, apply as
drafts.

### 15.2 Table response [DECIDED]

```json
{
  "columns": [{ "key": "employeeNumber", "label": "Employee #", "type": "text" }],
  "rows": [{ "id": "…", "cells": { "employeeNumber": "E-001" } }],
  "nextCursor": null,
  "governor": { "rowLimit": 500, "timedOut": false }
}
```

The returned `columns` are the caller-effective columns after §13.3
omission. Cells use typed JSON values: dates/timestamps ISO strings,
money the D18 object, arrays/objects as their canonical JSON value,
references `{id,displayName}` where the registry declares a projection.
Lookup-backed references use the same projection: `id` is the stable
Lookup Data value UUID and `displayName` is the current label resolved
through the shared contract, including labels of retained inactive or
archived values. A multi-value lookup cell is an array of those objects.

### 15.3 CSV contract [DECIDED]

- UTF-8, CRLF row endings, RFC-4180 quoting, one header row using the
  effective column labels.
- Scalar serialization is canonical and machine-oriented: ISO dates,
  `true`/`false`, integer/decimal strings, JSON text for objects/arrays
  (including the D18 money object), empty string for absent/null.
- Formula-injection defense is mandatory and type-aware: text cells whose
  rendered text begins with `=`, `+`, `-`, `@`, tab, or carriage return
  are prefixed with `'` after trimming leading whitespace. Canonical
  numeric/boolean cells are exempt because their typed serializer cannot
  emit operator-bearing expressions; negative numbers remain numbers.
  This is a security transformation of export text, not a mutation of
  stored data.
- The CSV row set, ordering, effective columns, redactions, grouping, and
  aggregates are exactly the table execution's semantics. Lookup-backed
  cells follow the same typed canonical serialization as every other
  object/array cell; no export-only label substitution creates a second
  read shape. CSV is never a read-all path.

### 15.4 Navigation surface — the end-user Reports menu [DECIDED — 2026-12-08 owner ruling]

All runnable reports appear under a single **Reports** menu, grouped by
domain:

```text
Reports
 ├─ HR              →  Employee · Attendance · Custom Report 1
 ├─ Payroll         →  Payroll Report 1 · … · Custom Payroll Report 1
 └─ Leave           →  Leave Report 1 · … · Custom Leave Report 1
```

- **Shape**: the `reports` nav group is a **category frame**; it carries
  routeless `module`-type parent items — the code-owned
  `REPORT_NAV_CATEGORIES` registry (`{key, label, position}` — `hr`,
  `payroll`, `leave` initially; widening is a code amendment) — whose
  children are `page`-type report leaves. Vocabulary per the
  config-engine §2.4 node model: the registry name is historical, the
  nodes are modules.
- **Content (recommended mechanism — decision note)**: report leaves are
  **injected at `resolve/menu` time** from published+enabled report
  definitions — a third, dynamic item source after the builtin compile
  and the tenant menu-overlay merge. Built-in (§11.4) and
  tenant-authored definitions interleave under each module parent,
  position-ordered, built-ins first.
  *Why injection, not `menu_items` rows*: a custom report is tenant
  DATA — it has no `NAV_ROUTE_REGISTRY` routeId, so it cannot exist as
  a menu item at all; and pushing report visibility into menu config
  would turn menu editing into a report re-gating surface, violating
  the §2.4 ownership split. Definitions already carry everything the
  leaf needs — label, category, permission projection.
- **Destination**: one parameterized viewer route —
  `report-viewer` → `/reports/:key` — renders/executes the named
  definition. Injected items carry their concrete `path`
  (`/reports/{key}`) directly; the registry holds the page-level route
  only, never per-report entries.
- **Gates**: each injected leaf projects `requiredPermission` from the
  definition's dataSource `rootRowAccess.permission` (§12.1) — the nav
  shows only reports whose data contract the caller can read —
  additionally gated on `report:execute` (the viewer-side key). Which
  non-admin roles receive `report:execute`/`report:export` is a seeded-
  grant decision; admins hold them already. A caller failing either
  gate never sees the item — born-filtered, same posture as §13.2.
- **Empty modules drop** — the menu merge's routeless-container rule
  removes a module parent with no surviving reports, so a tenant with
  zero Leave reports never sees an empty "Leave" header.
- **Cache**: report publish, §11.4 enable toggles, unpublish, archive,
  and purge invalidate the tenant's `resolve/menu` cache entries
  (`02` §9 tenant-prefixed) — the same hook menu writes already use.
- **Report Builder moves**: `admin-reports` leaves the `reports` group
  and joins `administration` → `studio` as **Report Builder**
  (`studio-reports` → `/studio/reports`), matching its sibling
  builders; the `reports` group becomes the end-user surface only.
- **What the menu definition does NOT hold**: report leaves are not
  tenant menu rows — Menu Builder never lists them, and a tenant menu
  item cannot key-match or relabel them (keys live in the definition
  namespace, not the nav item namespace).

## 16. Webhooks on Outbox Events

### 16.1 Entities [DECIDED]

`03` §8 names `WebhookSubscription`; delivery tracking is the missing
runtime half (**F-WR-5**):

```text
WebhookSubscription: id, tenant_id, url, secret, events, active,
                     createdAt, updatedAt, createdBy,
                     deletedAt, purgedAt

WebhookDelivery:     id, tenant_id, webhookSubscriptionId, outboxEventId,
                     status (pending|delivered|failed|cancelled),
                     attempts, nextAttemptAt?, responseStatus?,
                     lastError?, deliveredAt?,
                     createdAt, updatedAt, createdBy, deletedAt, purgedAt
```

- Subscription `secret` is encrypted at rest under the tenant DEK (`07`
  §4). It is shown once at create/rotate and never read back.
- `UNIQUE (tenant_id, webhookSubscriptionId, outboxEventId)` makes fan-out
  idempotent across outbox retries.
- Subscriptions are tenant-scoped admin configuration; lifecycle follows
  `03` §10. `active=false` stops new deliveries without erasing history.

### 16.2 Delivery contract [DECIDED]

- A subscription declares exact outbox event types from the code-owned
  event registry. `*` subscriptions are not Phase-5 scope. Event payloads
  are the canonical outbox payloads; no transformation DSL exists.
- Fan-out mints one pending delivery per matching active subscription in
  the outbox dispatch transaction. The `webhook.deliver` job performs the
  network call outside the database transaction.
- Request: `POST` JSON envelope `{id,type,occurredAt,tenantId,payload}`
  with headers `X-MyOfficeHRM-Event`, `X-MyOfficeHRM-Delivery`,
  `X-MyOfficeHRM-Timestamp`, and `X-MyOfficeHRM-Signature` =
  `sha256=<hex HMAC>` over `<timestamp>.<raw-body>` using the
  subscription secret.
- 2xx is delivered. Network errors, timeouts, and non-2xx responses retry
  with exponential backoff starting at 30 seconds, doubling capped at 30
  minutes, maximum 10 attempts; then the delivery is `failed` with the
  terminal response/error recorded. Redirects are not followed.
- HTTP client timeout is 10 seconds. The job runner's tenant context,
  heartbeat, and exhaustion semantics apply, but network transmission is
  never wrapped in a database transaction.

### 16.3 SSRF/security posture [DECIDED]

Phase-5 accepts public `https:` webhook endpoints only. The sender MUST
resolve defensively and refuse loopback, link-local, multicast, and
private-range targets at validation and again at connect time; redirects
are not followed. Private/internal HTTP(S) endpoint support requires an
explicit operator allowlist design and is deferred (D-P5-2). Secrets
never appear in audit payloads or responses after mint/rotation.

Webhook administration keys [DECIDED — module specs name their keys]:

| Key | Seeded roles | Controls |
|---|---|---|
| `webhook:read` | tenant-admin, system-administrator | subscription metadata + delivery inspection |
| `webhook:write` | tenant-admin, system-administrator | create/update/activate/deactivate + secret rotation |
| `webhook:archive`/`restore` | tenant-admin, system-administrator | lifecycle visibility transitions |
| `webhook:purge`/`hard-delete` | tenant-admin, system-administrator | purge recovery + final delete |

Scope bounds apply normally. Secrets never appear in list/detail/audit
payloads.

### 16.4 Platform REST [DECIDED]

```text
GET/POST /webhooks/subscriptions
GET/PATCH /webhooks/subscriptions/:id
POST /webhooks/subscriptions/:id/activate · /:id/deactivate
POST /webhooks/subscriptions/:id/rotate-secret
archive/restore/purge/unpurge + DELETE under the §10 lifecycle rules
GET /webhooks/subscriptions/:id/deliveries
GET /webhooks/deliveries/:id
```

Create/rotate responses are the only responses that include the plaintext
secret, exactly once. Rotation is immediate: undelivered retries sign
with the current secret, and no dual-secret overlap window exists in
Phase 5 [DECIDED]. List/detail responses return metadata and delivery
counters only. There is no Phase-5 test-fire endpoint, wildcard
subscription, payload-transformation input, or manual redrive API; failed
deliveries are inspected first and redrive semantics are a later
operational decision.

## 17. Audit, Events & Notifications

### 17.1 Audit vocabulary [DECIDED]

Same-transaction `AuditLog` rows (`03` §8, `07` §7) cover:

- `workflow.definition.{created,updated,published,unpublished,archived,
  restored,purged,hard-deleted,unpurged,schema-upgraded}`;
- `workflow.instance.{started,completed,rejected,cancelled}`;
- `workflow.task.{assigned,decided,completed,reminded,timed-out,
  escalated}`;
- `report.definition.{created,updated,published,unpublished,archived,
  restored,purged,hard-deleted,unpurged,schema-upgraded}`;
- `report.execution.{requested,completed,failed,downloaded}` and the
  grouped-column read audit required by §13.3;
- `webhook.subscription.{created,updated,activated,deactivated,archived,
  restored,purged,hard-deleted,unpurged}` and
  `webhook.delivery.{failed,exhausted}` (successful delivery audit is the
  delivery row; secret material is never logged).

### 17.2 Outbox events [DECIDED]

Runtime events are emitted in the same transaction as their state change
(D14) and join the event registry available to webhooks:

```text
workflow.instance.started | completed | rejected | cancelled
workflow.task.assigned | decided | completed | reminded | timed-out | escalated
report.export.completed | failed
```

Payloads carry `tenant_id`, ids, actor/system attribution, and the minimum
subject metadata consumers need — never secrets or grouped field values.
Workflow-internal events are not eligible workflow trigger types in
Phase 5; this prevents recursive workflow fan-out. Domain events such as
`leave.requested` remain the trigger inputs.

`workflow.notification.requested` is an internal coordination event, not
a public webhook event in Phase 5 [DECIDED]: it exists so notification
nodes honor the derive-from-events rule without opening recipient
internals as an integration contract. It is still written through the
same outbox, retry, and dedupe machinery.

### 17.3 Notifications

Approval assignment/reminder/escalation, operational-task assignment, and
notification-node delivery all derive from outbox events through the
existing `Notification`/`NotificationPreference`/`NotificationTemplate`
machinery; no workflow node or job writes `Notification` rows inline.
Assignment derivation moves onto the generalized workflow events during
migration without duplicate leave-specific sends (§7). `security`
notification suppression rules are untouched; workflow categories remain
`approval` or a bounded `workflow` category recorded by implementation if
a distinct category is needed.

## 18. Jobs & Consistency Assertions

New sweep types:

| type | cadence | purpose |
|---|---|---|
| `workflow.sla` | 15 minutes | reminder + timeout/escalation sweep (§8.3) |
| `workflow.legacy-backfill` | 5 minutes, temporary migration window only | converges N−1 NULL definition/node links without replaying history (§7) |
| `report.export` | per queued execution | asynchronous CSV execution (§14.3) |
| `report.artifact-purge` | daily | expired CSV artifact deletion (§14.1) |
| `webhook.deliver` | 1 minute | due webhook delivery attempts (§16.2) |

The existing `consistency.check` lane gains these assertion classes:

| # | Assertion class | Severity |
|---|---|---|
| W1 | Definition/version invariant drift — multiple drafts/published rows, dangling node/transition refs, cycles/unreachable graph in a published row | error |
| W2 | Instance pins missing/unresolvable definition/version/node after the migration convergence window | error |
| W3 | Pending approval-required subject with no pending instance | error |
| W4 | Legacy NULL `workflowDefinitionId`/node links remaining after convergence window | warning until the contract cutoff, then error |
| W5 | Approval task with SLA timestamps inconsistent with its pinned node config snapshot | warning |
| R1 | Published report references unknown data source/column/permission or below-floor grammar | error for data source/below-floor, warning for omitted columns |
| R2 | `ReportExecution` running stale beyond heartbeat/reclaim contract or artifact/file linkage drift | warning |
| WH1 | Delivery rows stuck pending past terminal backoff or subscriptions with undeliverable invalid URLs | warning |

Findings journal through `consistency_findings` and job `last_error` per
the existing posture — never silent, never auto-repairing history.

## 19. Migration-Shaping Notes

- New tenant-scoped tables: `workflow_definitions`,
  `workflow_versions`, `workflow_nodes`, `workflow_transitions`,
  `report_definitions`, `report_executions`, `webhook_subscriptions`,
  `webhook_deliveries`. All carry `(tenant_id,id)` PKs, RLS + `FORCE`,
  `policy-coverage.json` enumeration, and `ERASURE_MANIFEST` entries in
  the same migrating change (`adr/0007` cond 12).
- `workflow_instances`/`workflow_tasks` expand additively as §6 defines;
  status CHECK widening is an expand migration, with legacy values left
  valid. Contract migrations (nullability/FK tightening) wait until W4 is
  clean and are separate expand-contract steps (`14` §3).
- Definition child rows `CASCADE` only to their owning definition/version
  when the zero-reference hard-delete gate passes; instance/version/task
  references use `RESTRICT` once FKs are enforceable. Subject references
  remain value refs by the Phase-3 precedent.
- Grants are standard DML on definition/report/webhook configuration;
  runtime history remains protected by application invariants and audit,
  not by pretending definitions are append-only. Report artifacts follow
  the file-object retention/erasure machinery.
- Erasure scope: definitions and webhook subscriptions are tenant
  configuration (`tenant` scope); report executions/artifacts are tenant
  scope with requester metadata redacted by normal export rules, plus the
  §14.1 broad artifact purge on employee subject erasure; workflow
  instances/tasks retain the existing subject-linked erasure behavior,
  extended so future subject types register their own resolver kinds.

## 20. Seeds [DECIDED]

- `workflow:*`, `report:*`, and `webhook:*` permission keys seed to
  `tenant-admin` + `system-administrator` through the seed-refresh path;
  `manager` receives no definition/report/webhook admin keys.
- Each tenant receives the built-in published `leave.request` workflow
  definition through migration/provisioning seed.
- Each tenant receives every `BUILTIN_REPORT_DEFINITIONS` entry as a
  published `v1` row (`builtin: true`, `enabled: true`) through the
  same neutral seed path; a data migration backfills existing tenants
  idempotently on `(tenant_id, key_normalized)` (§11.4).
- Demo definitions (a
  second operational workflow, a sample employee report, a disabled demo
  webhook) belong only in the optional fictional demo-seed lane (`08` §9),
  never neutral tenant seed.
- Notification templates required for generic workflow reminder/task
  assignment seed in the neutral seed path when the runtime first consumes
  them; no HTML/free-form executable template content is seeded.

## 21. Cross-Cutting Rules

- Every state write audits in the same transaction; lifecycle transitions
  follow `03` §10 including purge reasons and hard-delete snapshots.
- Every new/changed table registers coverage/RLS/grants/erasure in the
  same change.
- Tenant-scoped caches for definitions invalidate on write (`02` §9);
  cache keys remain tenant-prefixed. The D-P4-9 horizontal-invalidation
  decision applies unchanged if these definitions join the cache.
- WCAG AA applies to any workflow/report admin surface (`08` §7). A JSON
  power-user editor may be the functional Phase-5 surface, but validation
  errors must be path-mapped and accessible; the drag-drop designer stays
  premium-later.
- Metering is unchanged; no per-report/per-webhook billing meter is
  introduced (`14` §4).

## 22. Non-Goals (Phase 5)

- Visual workflow designer, drag-drop graph editing, or a second premium
  engine (`06` §1, `12` §3 — premium; same definitions when it lands).
- Excel, PDF, charts, scheduled reports, email delivery, report
  subscriptions, analytics warehouse/replicas, cross-tenant rollups —
  **premium/deferred** per `06` §3 and `12` §3.
- Parallel/fan-in approvals, independent concurrent workflows over the
  same subject (D-P5-9), voting/quorum, repeating escalation chains,
  multi-assignment groups, reassignment UX, or in-flight graph migration
  tooling.
- Workflow-internal events as workflow trigger types or recursive
  cross-workflow orchestration (D-P5-7).
- Arbitrary user-trigger types, arbitrary data sources, runtime report
  parameter replacement/saved views (D-P5-6), SQL/JSONPath expressions,
  formula DSLs, or any executable configuration.
- Checklist implementation or `checklists.md` authorship (D-P4-8's own
  card); attendance/payroll/expense domain implementation; push/email
  provider implementation; OpenAPI generation for webhooks.
- Canon edits to `02`/`03`/`06`/`09` — findings live in §23 and D-P5
  backlog cards.

## 23. Findings for Canon (recorded — not edited)

| # | Finding | Disposition needed |
|---|---|---|
| F-WR-1 | `03` §7 names workflow/report definition entities without column detail — this spec owns the detail under the authoring rule. | `03` §7 SHOULD mirror §§2/11 at its next edit; informational, not a Phase-5 implementation gate. |
| F-WR-2 | The Phase-3 mirrored status vocabularies cover `pending/approved/rejected/cancelled` and task approval states only; generalized non-approval completion needs additive `completed` on instances and tasks. | `03` §7 mirror + expand CHECK constraints in the Phase-5 schema card. |
| F-WR-3 | `06` §1's trigger language does not reconcile asynchronous subscription with `leave.requested`'s same-transaction `taskId` payload. §5.1 resolves it with bounded `transactional`/`outbox` delivery modes. | `06` §1/§2 SHOULD mirror the delivery-mode distinction at next canon edit. |
| F-WR-4 | `03` §7's minimal workflow shapes lack version pinning, node linkage, execution context, and SLA fields — all required by the full engine. | `03` §7 mirror after the §6 additive columns land; no shape-breaking edit in this card. |
| F-WR-5 | `03` §8/`06` §6 name `WebhookSubscription` and HMAC retry posture but no delivery entity, exact retry contract, or SSRF posture. §16 supplies them. | `03` §8 SHOULD gain the `WebhookDelivery` mirror at next edit. |
| F-WR-6 | `06` §3's "permissions" component of a report definition does not define semantics. §12.2 records them as additional restrictive keys, never grants. | `06` §3 mirror note at next edit; no change to the safety clause itself. |
| F-WR-7 | Canon requires audit for grouped data but does not define bulk-report audit granularity, execution/artifact representation, retention, or multi-subject artifact erasure. §§13–14 resolve them with execution-level grouped-column audit, `ReportExecution`, FileObject expiry, and broad artifact purge on subject erasure. | `06` §3/`03` §§8–9 SHOULD mirror the execution/audit/artifact posture at next canon edit; D-P5-8 owns any narrower artifact-index design. |
| F-WR-8 | `06` §1 names a `create task` node but does not define the actor-facing inbox or whether it belongs in ESS. §§9/10 keep operational tasks on assignment-authorized platform REST and outside `13` rather than silently amending the BFF. | `06`/`13` SHOULD decide the long-lived task-inbox boundary at next canon edit; D-P5-10 owns that product eval. |
| F-WR-9 | `07` §11 prohibits arbitrary SQL "including … report definitions" but cites `06` §4; reporting is `06` §3. This is cross-reference drift, not a semantic conflict — the prohibition stands unchanged. | Correct the citation at the next `07` canon edit; informational only. |
| F-WR-10 | `06` §3 names no built-in report definitions, tenant enable/disable, or a Reports navigation surface — §11.4/§15.4 authored them (seeded rows + resolve-time nav injection; Report Builder relocated under Studio). | `06` §3 SHOULD mirror the built-in/enablement/nav posture at its next canon edit. |

Any rejection of these dispositions at review routes the affected
implementation card back through `00` §9 before code lands; this spec's
normative text stands as the authored resolution until then.
