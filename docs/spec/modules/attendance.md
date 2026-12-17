# myOfficeHRM — Module Spec: Attendance (Phase 6)

<!--
status: normative
version: 0.2
owner: product owner
depends-on: 00 (§2 three-layer model, §3 non-negotiables, §4 boundaries,
            §5 permanent non-goals, §6 decision log — F6, F7, F14, D13,
            D14, D18, D26, §9 change control), 01 (§4 V1 scope, §5
            boundaries), 02 (§2 buckets — hrm/shared/bff, §4 tenancy, §7
            outbox, §8 time primitives, §9 cache, §10 API conventions),
            03 (§3 RBAC + scoped roles + Delegation, §4 org + WorkSchedule +
            ShiftTemplate/ShiftAssignment + calendars, §5 people +
            employment + employment-scoping framework, §6 leave +
            AttendanceCorrection placeholder, §7 workflow entities, §8
            AuditLog/OutboxEvent/Notification/ScheduledJob/
            WebhookSubscription/TenantSetting, §9 field groups, §10
            conventions + record lifecycle, §11 access rules + erasure
            manifest, §12 integrity, §13 deferred attendance detail),
            05 (§1 V1.1 scope, §2 module map, §3 payroll-domain context,
            §4 pipeline contracts), 06 (§1 one approval abstraction, §2
            events/outbox, §4 notifications, §5 provider boundary, §6
            webhooks + API conventions), 07 (§2 authorization, §3 tenancy,
            §4 encryption, §6 application security, §7 audit, §8 privacy),
            08 (§3 compatibility, §4 security tests, §7 DoD, §9 seeds),
            09 (§8 Phase-6 scope, §11 task template), 12 (§3 edition
            boundary), 13 (§1 attendance/schedule/correction rows, §2
            versioning, §3 capabilities, §5 conventions, §7 non-goals),
            14 (§3 expand-contract, §4 metering, §5 export/erasure, §6
            observability), 15 (§1 PayrollInput + determinism/immutability,
            payroll consumes pipeline never tables), modules/employee-core
            (§2 employment span + status seam, §4 org/manager chain,
            §8 permission model + scope bounds, §11 erasure),
            modules/leave (§5 day-counting, §6 read-model discipline,
            §8 lifecycle + onLeave seam, §9 permissions, §12 events),
            modules/workflow-reporting (§4 grammar, §5 trigger/update
            semantics, §6 subject registry + runtime shapes, §8 authority,
            §9 API/ESS boundary, §10 parallel-systems boundary, §17
            events/audit, §18 consistency lane),
            roadmap/development-roadmap (§2 phase plan, §3 authoring
            rule), adr/0007 (conds 5, 11–12), adr/0011 (employment
            scoping)
last-updated: 2026-12-18
-->

Phase-6 build spec per `09` §8. `03` carries the roster and correction
seams; `05` §4 carries the cross-module pipeline contracts; Phase 5 has
generalized the workflow engine attendance corrections and timesheet
approval ride. This document details the semantics the roadmap §3 row
names for it: the clock-event model, timesheet aggregation, correction
flow, roster/day-status tri-source resolution, TOIL accrual rules, and
the payroll-facing segment contract. Module specs **detail, they never
re-decide**: nothing here amends `02`/`03`/`05`/`06`/`09`/`13` canon or
`00` §6's decisions, and anything that needs a new ruling is a `00` §9
stop-and-raise, not a spec edit. Where this spec resolves an ambiguity
canon leaves open, the resolution is marked **[DECIDED]**; where scope
is deliberately deferred, the deferral is marked **[DEFERRED — D-P6-n]**
and seeded in the Phase-6 backlog. Where canon needs a mirror or
amendment, the gap is recorded in §19, never edited by this card.

Scope (`09` §8, verbatim): "Clock events · timesheets · shifts basic ·
overtime · corrections · approval — consuming leave day-status per `05`
§4." The V1.1 packaging row adds kiosk/shared-device clock-in + IP
restriction — geo-lite, free tier (`05` §1). Advanced rostering,
geofencing, biometric/device-provider integrations, project/task time
tracking, and award interpretation stay outside this phase.

Normative language: **MUST** = required, **SHOULD** = expected unless
justified, **MAY** = permitted.

---

## 1. Canon Relationship & Module Boundaries

- Every entity in this module is a **tenant-scoped row** in the shared
  business DB — `tenant_id NOT NULL`, RLS + `FORCE`, composite
  `(tenant_id, …)` keys per `03` §§10–11. Repositories receive only the
  `withTenant()` executor (`03` §11, `adr/0007` conds 6–8); this module
  never touches the platform executor or the raw pool.
- Attendance facts are **employment-scoped** (D26/`adr/0011`, `03` §5):
  every clock event, timesheet, timesheet entry, correction, overtime/TOIL
  accrual linkage, segment, and assigned shift carries `employment_id`
  plus the `employee_id` composite-FK consistency guard. Writers resolve
  the stint by the record's effective/event date; overlap, retro, and
  future-dated writes require explicit `employment_id` and unresolved
  ambiguity rejects. Shift templates, overtime rules, work schedules, and
  holiday calendars remain configuration/reference.
- Module home: `apps/api/src/hrm/attendance/` (`02` §2 bucket —
  attendance is core HR alongside employee-core and leave). Shared
  cross-module machinery lives in `apps/api/src/shared/` only when a
  domain boundary requires it; the payroll-facing seam is §8.5's single
  named contract file. The thin ESS surface lives in `apps/api/src/bff/`
  and delegates without persistence logic.
- **One approval abstraction stands.** Timesheet approval and attendance
  corrections route through the generalized
  `WorkflowInstance`/`WorkflowTask` engine and its subject registry
  (`workflow-reporting.md` §6). A per-module approval table, approval
  status sidecar, inbox, reminder sweep, escalation path, or decide
  endpoint is a review violation (`06` §1,
  `workflow-reporting.md` §10).
- Cross-module reads go through module interfaces or outbox events —
  never direct table reads (`05` §4). Attendance consumes employee/org
  placement through the same-bucket shared repositories, consumes leave
  day-status through §9's named leave seam and `leave.*` events, and
  exposes payroll inputs only through §8/§10. Payroll never imports
  `hrm/attendance` internals.
- The engine of record for workflow behavior is `workflow-reporting.md`;
  this spec binds subjects and domain hooks but does not redefine graph
  grammar, SLA, delegation, inbox, or decide authority. The engine stays
  domain-agnostic; attendance vocabulary lives in attendance bindings,
  resolvers, update targets, and post-terminal hooks.
- `13` §7 keeps admin/configuration/reporting outside the BFF. ESS owns
  only the canon attendance rows (`13` §1): today, clock events, my
  schedule, and correction submission. Shift administration, overtime
  rules, timesheet administration, segment inspection, kiosk operation,
  and reporting remain platform REST surfaces.
- Open `00` §6 items this module touches: **D14** (transactional outbox —
  attendance events are same-transaction facts), **D13** (BFF embedded by
  default), **F6/F7/F14** (tenant isolation and per-tenant identity),
  **D26** (employment scoping). Any deviation is a `00` §9
  stop-and-raise.

## 2. Time, Service Dates & Day-Status Resolution

### 2.1 Timezone and business-date discipline [DECIDED]

All instants are `timestamptz` (`03` §10). A **service date** is a
business date in the employee's attendance timezone. The timezone chain
is the leave precedent (`leave.md` §5.2):

```text
WorkSchedule.timezone → LegalEntity.timezone → UTC
```

A dated `ShiftAssignment` never changes the timezone chain in Phase 6 —
the template carries wall-clock times but no independent timezone. The
chain resolves once when a timesheet is generated and is materialized on
the timesheet so later org edits do not silently rewrite an in-flight or
approved period. New draft periods use the then-current chain.

An overnight shift belongs to the service date on which its scheduled
start falls. Segmentation still splits worked time at local midnight so
payroll categories reflect the actual calendar time worked (§8.3).

### 2.2 The tri-source expectation [DECIDED]

`05` §4's roster rule is verbatim posture:

```text
rostered ShiftAssignment > WorkSchedule pattern > not-scheduled
```

For `(employee, serviceDate)`:

1. a live `ShiftAssignment` (`status='scheduled'`) supplies the expected
   start/end and break template;
2. otherwise `Employee.workScheduleId → WorkSchedule.weeklyPattern`
   supplies expected minutes when that weekday's hours are positive;
3. otherwise the employee is not scheduled.

`HolidayCalendar` never creates work expectation. It classifies the date
as `holiday`; an explicit rostered assignment on a holiday remains work
expectation because source 1 wins, but the day-type stays `holiday` for
segmentation.

### 2.3 Day-status projection [DECIDED]

Attendance day-status is a derived projection, never a mutable truth
table:

```text
expectedSeconds     from §2.2
workedSeconds       from canonical timesheet entries (§4)
approvedLeaveSeconds from leave's day-status seam (§9)
absenceSeconds      max(expectedSeconds - workedSeconds
                      - approvedLeaveSeconds, 0)
dayType             workday | restDay | holiday
source              shift | workSchedule | none
exceptions          unresolved clock pairing, overlap, missing schedule
```

- Approved leave reduces absence; it never becomes attendance work and
  never emits an attendance segment.
- Actual work does not cancel approved leave automatically. If an
  employee works during approved leave, both facts remain true; payroll
  reconciliation is the consuming module's concern. Attendance's
  no-double-counting obligation is that leave hours are never duplicated
  into attendance segments (§9).
- Day-status is recalculated on relevant clock/timesheet/correction,
  roster, calendar, and leave changes. It is a read projection and
  consistency input, not a payroll object.

## 3. Shift Templates & Assignments — `03` §4 Detailed

`03` §4 shapes are canon:

```text
ShiftTemplate:   id, tenant_id, name, startTime, endTime, breaks (JSONB),
                 color
ShiftAssignment: id, tenant_id, employmentId (nullable = open shift),
                 employeeId (nullable with employmentId), date,
                 shiftTemplateId, status
```

The visibility layer (`createdBy`, `createdAt`, `updatedAt`, `deletedAt`,
`purgedAt`; `active` on the reference-style template) rides both entities
per `03` §10.

### 3.1 `ShiftTemplate` semantics [DECIDED]

- `startTime`/`endTime` are local wall times in the §2.1 timezone. Equal
  times are invalid. `endTime < startTime` means the shift crosses
  midnight; its duration never exceeds 24 hours.
- `breaks` is a bounded JSON array, maximum 8 entries:

```json
[
  {
    "startOffsetMinutes": 240,
    "endOffsetMinutes": 270,
    "paid": false
  }
]
```

Offsets are minutes after scheduled start, ordered and non-overlapping,
inside the shift duration. `paid=false` breaks are deducted during
segmentation when they overlap worked time; `paid=true` breaks remain
working time. The template does not create a clock-event requirement —
it is an expectation/deduction rule, not evidence that the break
happened.
- `color` is display metadata only (`#rrggbb`), never authorization or
  payroll input.
- A template is reference configuration. Editing it does not rewrite an
  already approved timesheet or published segment; it affects future
  draft expectation resolution and future segmentation only.

### 3.2 `ShiftAssignment` semantics [DECIDED]

- `date` is the service date of the scheduled start. `employmentId NULL`
  (with `employeeId NULL`) is an open shift: a planning placeholder only.
  Open shifts do not create attendance expectation, may not be clocked
  against, and do not segment. An assigned row carries both columns and
  binds `(tenant_id, employment_id, employee_id)` → `employments
  (tenant_id, id, employee_id)`; the pair MUST be null/not-null together.
  Assignment writes resolve the stint under D26 — the covering stint by
  default, explicit `employment_id` in overlap/retro/future-dated cases.
  Claiming/swapping open shifts is **[DEFERRED — D-P6-4]**.
- `status` vocabulary is exactly `scheduled | cancelled`. Cancellation
  is a domain state transition; it preserves roster history and removes
  future expectation. The visibility archive/restore lifecycle remains
  administrative and never substitutes for cancellation.
- An employee MUST NOT hold overlapping live assignments. Validation
  compares instant intervals, including overnight assignments, under a
  per-employee serialization lock; the consistency lane catches residual
  overlap drift (A7).
- Assignments are dated only. Rotation patterns, recurrence editors,
  demand planning, and swap requests are advanced rostering/premium scope
  (`05` §2), not Phase 6.

## 4. Time-Entry Entities — the Canonical Truth Ruling

### 4.1 Which object is canonical [DECIDED]

The **approved timesheet is the canonical attendance truth**. Clock
events are immutable capture evidence and inputs to timesheet assembly;
they are not payroll truth, overtime truth, or correction truth by
themselves. Timesheet entries are the canonical worked intervals. The
segment ledger is the only payroll-facing contract derived from that
truth (§8). No reader may treat raw clock events as a substitute for an
approved timesheet.

This layering is deliberate:

```text
ClockEvent evidence → TimesheetEntry canonical intervals
→ approved Timesheet → AttendanceSegment payroll contract
```

### 4.2 `ClockEvent` [DECIDED + F-ATT-3]

```text
ClockEvent: id, tenant_id, employmentId, employeeId,
            direction             -- in | out
            occurredAt            -- server-stamped instant
            recordedAt            -- insertion instant
            source                -- ess | kiosk
            ip?, userAgent?,
            geoLatitude?, geoLongitude?, geoAccuracyMeters?,
            idempotencyKey?, createdBy, createdAt, updatedAt,
            deletedAt, purgedAt
```

- Phase-6 ESS/kiosk clock writes are server-stamped. Clients never
  supply `occurredAt`; a wrong or missed time is corrected through
  §6, never by editing the event. Offline capture and provider/device
  imports are **[DEFERRED — D-P6-3]**.
- Capture mints are employment-scoped at insertion. The writer resolves
  `employmentId` under D26 from the server-stamped instant. When that
  resolution overlaps the current/future stints or is otherwise ambiguous,
  the caller MUST supply `employmentId` explicitly; unresolved ambiguity
  rejects rather than guessing. `employeeId` is the composite-FK
  consistency guard, never a second ownership axis.
- Events are append-only facts. There is no update path for direction or
  instant; visibility lifecycle remains administrative only. A mistaken
  fact stays visible as evidence and the correction layer changes the
  canonical timesheet.
- `geo*` fields are optional geo-lite capture metadata. They are never
  proof of presence by themselves and are not displayed to anyone
  lacking `attendance:read` or the owning self axis. Geofence
  enforcement is premium/advanced-attendance scope, not Phase 6.
- `ip`/`userAgent` are security/audit metadata captured server-side.
  Exact values never enter notification payloads or webhook payloads.
- `Idempotency-Key` on capture mints follows `13` §5: first-mint replay,
  foreign reuse `409 ATTENDANCE_IDEMPOTENCY_CONFLICT`.

### 4.3 Pairing clock events into draft entries [DECIDED]

Timesheet assembly sorts one employment stint's clock events by
`occurredAt` in the §2.1 timezone and pairs `in → out` sequentially:

- an `in` pairs with the next `out` within 18 hours, including across
  midnight;
- an unpaired `in`, an `out` without a preceding open `in`, a duplicate
  direction, or overlapping paired intervals is an exception;
- multiple pairs on one service date are legal and represent real breaks;
- unresolved exceptions block timesheet submission. The employee or an
  administrator resolves them through an approved correction, not direct
  entry editing.

The 18-hour bound is the Phase-6 product constant. Configurable pairing
windows and automatic shift-aware pairing are **[DEFERRED — D-P6-6]**.

### 4.4 `Timesheet` and `TimesheetEntry` [DECIDED + F-ATT-3]

```text
Timesheet:      id, tenant_id, employmentId, employeeId,
                periodStart, periodEnd,       -- ISO week, inclusive dates
                timezone,                     -- materialized §2.1 chain
                status                        -- draft | submitted | approved
                submittedAt?, approvedAt?, decidedBy?, decidedAt?,
                workflowInstanceId?, segmentedAt?, segmentSequence,
                idempotencyKey?, createdBy, createdAt, updatedAt,
                deletedAt, purgedAt

TimesheetEntry: id, tenant_id, timesheetId, employmentId, employeeId,
                serviceDate, startAt, endAt,
                origin                -- clock | correction
                clockInEventId?, clockOutEventId?, correctionId?,
                createdBy, createdAt, updatedAt, deletedAt, purgedAt
```

- One timesheet exists per `(tenant_id, employment_id, period_start)`.
  The Phase-6 period is the ISO week Monday–Sunday. Tenant-configurable
  period lengths/start days are **[DEFERRED — D-P6-1]**. A mid-period
  rehire therefore has separate stint timesheets for the same ISO week;
  neither entries nor segments merge across them. `employeeId` rides
  every row as the D26 consistency guard; person-centric reads may filter
  it, but ownership and uniqueness are stint-keyed.
- Timesheet writers resolve the stint under the global D26 rule. A
  retro/future-dated write or any overlap-window write requires explicit
  `employment_id`; ambiguity rejects rather than defaulting to the active
  stint.
- `TimesheetEntry` rows are dependent children of their timesheet. They
  carry the same `employmentId`/`employeeId` pair as the owning
  timesheet; a cross-stint entry is invalid even when its service date
  falls inside the period. Entries are mutable only inside the controlled
  assembly/correction writers: pre-approval assembly may regenerate them;
  an approved correction may rewrite the affected canonical interval in
  the same transaction as its decision. No REST PATCH exposes them
  directly.
- `origin='clock'` entries carry both event refs when paired.
  `origin='correction'` entries carry the controlling correction id.
  Raw clock refs remain evidence even when a correction changes the
  canonical interval.
- `decidedBy` is the deciding user id on the latest approval decision;
  `workflowInstanceId` points at the latest approval process. Rejected
  instances remain history by value reference from audit/outbox, not by
  overwriting the latest approved instance pointer.
- Timesheets are generated lazily by the first clock/read in a period
  and by the close sweep for employees with schedule/shift expectation.
  A period with no expectation and no clock events need not materialize a
  row.

### 4.5 Canonical write discipline [DECIDED]

Every controlled transition commits one transaction:

```text
domain row write + affected timesheet entries
+ workflow rows when approval binds them + segment/TOIL effects when due
+ OutboxEvent + AuditLog — all or nothing.
```

The write-spine lock order is **employee → timesheet → correction (when
present) → workflow → audit**, mirroring the leave deadlock-avoidance
precedent. Writers that touch several timesheets process one employee in
one transaction; they never hold nested employee transactions.

## 5. Timesheet Lifecycle & Approval Workflow

### 5.1 State machine [DECIDED]

```text
draft → submitted → approved
submitted → draft            -- on workflow rejection
```

- `draft`: assembly may refresh from new evidence; corrections may apply;
  no segments exist for the period.
- `submitted`: entries freeze while the approval task is pending;
  reminder/SLA/delegation machinery is inherited unchanged.
- `approved`: canonical and segmented. Post-approval changes happen only
  through an approved correction, which amends the entries and
  re-segments (§8.4). There is no payroll lock state on the timesheet;
  segment immutability, not a mutable lock flag, protects payroll.
- Rejection is not a terminal timesheet status. It returns the timesheet
  to `draft` with the rejection recorded on the terminal workflow
  instance, domain audit, notification, and event trail. Resubmission
  mints a new workflow instance after the prior terminal instance — the
  one-pending-process invariant is preserved.

Submission is allowed once the period has ended in the timesheet
timezone. Earlier submission, unresolved pairing exceptions, overlapping
entries, or an already pending instance answer `409
ATTENDANCE_TIMESHEET_STATE_INVALID` (or `422 VALIDATION_FAILED` when the
input shape itself is wrong). Administrator filing/submission uses the
same workflow path; it is clerical, never an approval bypass.

### 5.2 Workflow subject binding — `attendanceTimesheet` [DECIDED]

The module registers exactly one workflow binding for timesheet
approval, using `workflow-reporting.md` §6.1 verbatim:

| Registry field | Binding |
|---|---|
| `subjectType` | `attendanceTimesheet` |
| `type` | `attendance.timesheet` |
| trigger `eventType` | `attendance.timesheet.submitted` |
| delivery | `transactional` |
| `overridePermission` | `attendance:approve` |
| `delegationScope` | `attendanceApprovals` |
| `readPermission` | `attendance:read` |
| approval-required | `true` |
| subject employee resolver | `Timesheet.employeeId` |
| initial assignee resolver | subject employment's manager mirror |
| update target | `attendance.timesheet.apply-approval` |

The trigger is transactional because the submit write must atomically
know the minted task/instance and fail closed when no valid published
approval path exists. The built-in graph mirrors leave's proving path:
trigger → manager approval → `attendance.timesheet.apply-approval` →
requester notification → `complete(approved)`; rejection routes to
notification → `reject`. Conditional variants belong in that graph, not
in parallel code.

`projectConditionFacts` is minimum-necessary: `subjectEmployeeId`,
`requesterUserId`, `periodStart`, `periodEnd`, `timezone`,
`expectedSeconds`, `workedSeconds`, `approvedLeaveSeconds`,
`absenceSeconds`, `exceptionCount`, and mint-time `managerEmployeeId`.
Free-text correction reasons, exact IP, user agent, and geolocation are
never condition facts.

`resolveSubjectSummary` returns the inbox projection
`{id, employee:{id,name}, periodStart, periodEnd, workedSeconds,
expectedSeconds, exceptionCount}`; the BFF never joins timesheet tables.

### 5.3 Approval effects [DECIDED]

`attendance.timesheet.apply-approval` is the registered update target
that commits approval side effects in workflow order:

1. re-read and lock the timesheet, verify `status='submitted'`, and mark
   it `approved` with decision attribution;
2. run initial segmentation for the period (§8.2) and stamp
   `segmentedAt`/`segmentSequence`;
3. accrue eligible TOIL effects (§7.4);
4. emit `attendance.timesheet.approved` and
   `attendance.segment.published` in the same transaction.

The target declares `terminalOutcome: 'approved'`. Rejection uses the
binding's post-terminal hook: timesheet returns to `draft`, no
segmentation runs, and `attendance.timesheet.rejected` emits. There is
no direct decide endpoint that bypasses the generalized engine.

## 6. Correction Requests as Workflow Subjects

### 6.1 `AttendanceCorrection` — canon placeholder detailed [DECIDED + F-ATT-2]

`03` §6's shape stands, with the operational fields the workflow and
replay contracts require:

```text
AttendanceCorrection: id, tenant_id, employmentId, employeeId,
                      clockEventId?, date,
                      requestedInAt?, requestedOutAt?,
                      reason, status,
                      workflowInstanceId?, decidedBy?, decidedAt?,
                      appliedAt?, idempotencyKey?,
                      createdBy, createdAt, updatedAt,
                      deletedAt, purgedAt
```

- `status` is `submitted | approved | rejected | cancelled`. There is no
  draft surface in Phase 6; submission immediately mints the workflow.
  A pending correction may be cancelled by the requester or a covered
  `attendance:write` administrator, which cancels the workflow instance
  through the engine.
- `date` is always required and is the affected service date.
  `clockEventId` optionally names the evidence event being corrected.
  At least one of `requestedInAt`/`requestedOutAt` is required; a new
  missing-interval correction requires both. The resulting interval
  must have `start < end`, be within 24 hours, and intersect `date` in
  the employee timezone.
- Corrections are inherently retro/future-dated writes: the caller MUST
  supply `employment_id` explicitly (D26). `employeeId` is the
  consistency guard and must match the supplied stint; a correction can
  never retarget evidence or a timesheet owned by another stint.
- `reason` is required non-empty at submission. It is audit/subject
  detail, never a workflow condition fact.
- Corrections never edit `ClockEvent`. Approval applies a canonical
  `TimesheetEntry` change (split/merge/replace as needed) in the same
  transaction. Raw evidence remains immutable.
- Row-minting idempotency follows `13` §5: first-key replay returns the
  first correction; foreign-key reuse answers `409
  ATTENDANCE_IDEMPOTENCY_CONFLICT`.

### 6.2 Workflow subject binding — `attendanceCorrection` [DECIDED]

The correction is the canonical attendance correction subject named by
`06` §1. It binds the generalized engine exactly once:

| Registry field | Binding |
|---|---|
| `subjectType` | `attendanceCorrection` |
| `type` | `attendance.correction` |
| trigger `eventType` | `attendance.correction.requested` |
| delivery | `transactional` |
| `overridePermission` | `attendance:approve` |
| `delegationScope` | `attendanceApprovals` |
| `readPermission` | `attendance:read` |
| approval-required | `true` |
| subject employee resolver | `AttendanceCorrection.employeeId` |
| initial assignee resolver | subject employment's manager mirror |
| update target | `attendance.correction.apply-approval` |

The trigger event payload carries at minimum `correctionId`,
`employeeId`, `employmentId`, `date`, `taskId`, `assigneeEmployeeId`,
`actorId`, and `tenant_id`. The transactional trigger is required because the
submission response and correction row must atomically bind the minted
workflow task; there is no eventually consistent approval bypass.

`projectConditionFacts` is exactly `subjectEmployeeId`,
`requesterUserId`, `date`, `hasClockEvent`, `changesIn`, `changesOut`,
`targetsApprovedTimesheet`, and mint-time `managerEmployeeId`.
`requestedInAt`/`requestedOutAt` values may be used in the inbox summary
but not as condition facts in Phase 6; exact timestamps invite graphs
that encode policy better owned by overtime rules.

`resolveSubjectSummary` returns `{id, employee:{id,name}, date,
clockEventId, requestedInAt, requestedOutAt, reason}` for the generalized
approvals inbox. The engine and BFF never join correction tables.

### 6.3 Approval application and re-segmentation [DECIDED]

`attendance.correction.apply-approval` commits, in one transaction:

1. correction `submitted → approved` with decision attribution;
2. canonical entry mutation for the affected interval/date, including
   conflict validation against overlapping entries;
3. when the affected timesheet is already approved, re-segmentation of
   the whole timesheet as amendment segments (§8.4);
4. TOIL reversal/accrual effects for the net overtime delta (§7.4);
5. `attendance.correction.approved` and, when produced,
   `attendance.segment.amended` events.

Rejection/cancellation applies no entry or segment mutation. A correction
against a draft/unapproved timesheet may apply before initial
segmentation; the later initial approval produces the first segment set
already including the correction. A correction can never target a
nonexistent employee or employment, a foreign tenant row, a stint other
than its explicit `employmentId`, or a purged/archived timesheet.

No second approval path exists. REST routes may submit/cancel and expose
detail; decide authority remains only the generalized approvals surface
and the binding's override/delegation rules.

## 7. Overtime Rules & TOIL Accrual

### 7.1 `OvertimeRule` [DECIDED + F-ATT-3]

`03` §13 names `OvertimeRule` as deferred attendance detail. Phase 6
uses a deliberately small tenant-level shape:

```text
OvertimeRule: id, tenant_id, name,
              dailyThresholdMinutes?, weeklyThresholdMinutes?,
              restDayOvertime, holidayOvertime,
              nightStartTime?, nightEndTime?,
              toilAccrualEnabled, toilLeaveTypeId?,
              effectiveFrom, effectiveTo?, isDefault,
              active, createdBy, createdAt, updatedAt,
              deletedAt, purgedAt
```

- Exactly one live effective rule may be default for a tenant at a time.
  If none exists, all worked time has `penaltyCategory='ordinary'` and no
  TOIL accrues. Per-employee/per-entity assignment is **[DEFERRED —
  D-P6-2]**.
- Thresholds are categorization inputs, never pay multipliers. Pay
  multipliers, award rules, allowances, and interpretation remain
  payroll/premium-later domains (`05` §3, `15`).
- `nightStartTime`/`nightEndTime` define the only optional non-standard
  time band in Phase 6. When present, overlapped portions receive
  `timeBand='night'`; all others `standard`. Additional bands are
  **[DEFERRED — D-P6-2]**.
- `toilLeaveTypeId`, when accrual is enabled, must reference a live
  hour-unit `LeaveType` (`leave.md` §2.2). A day-unit type is `422
  ATTENDANCE_TOIL_TYPE_INVALID`.

### 7.2 Overtime classification [DECIDED]

Segmentation classifies net worked time in deterministic order:

1. split at actual local midnight, unpaid-break overlap, night-band
   boundary, and threshold transition;
2. assign `dayType` (`workday | restDay | holiday`) from §2;
3. assign `timeBand` (`standard | night`) from the effective rule;
4. classify `penaltyCategory`:
   - `ordinary` inside configured ordinary thresholds on a workday;
   - `overtime-daily` beyond the daily threshold on a workday;
   - `overtime-weekly` beyond the weekly threshold after daily overtime
     is removed;
   - `rest-day` for work on a non-scheduled rest day when
     `restDayOvertime=true`;
   - `holiday` for work on a holiday when `holidayOvertime=true`.

Rest-day/holiday classification wins over daily/weekly threshold labels
because the day itself is the payroll-significant fact. Weekly totals use
the timesheet period's net canonical seconds. No rounding beyond exact
integer seconds occurs in Phase 6; tenant rounding policies are
**[DEFERRED — D-P6-7]**.

### 7.3 Overtime approval posture [DECIDED]

There is no separate overtime approval subject in Phase 6. Overtime is
approved when the timesheet containing it is approved, or when a
correction changing it is approved. This is the meaning of `05`'s
"overtime approval → TOIL accrual" pipeline in this module: approval is
a workflow decision over the canonical attendance subject, never a
managerial edit to a segment. A future pre-authorization or separate
overtime-claim workflow is **[DEFERRED — D-P6-8]**.

### 7.4 TOIL accrual and reversal [DECIDED]

Approved net overtime seconds in these categories accrue TOIL at a
fixed Phase-6 rate of **1 hour per hour**:

`overtime-daily` · `overtime-weekly` · `rest-day` · `holiday` where the
relevant rule flag/enabled state permits accrual.

- Accrual posts a positive `LeaveEntitlement` to the configured
  hour-unit TOIL type for the owning timesheet's employment stint, with
  source metadata naming the employment/timesheet/segment batch. It is
  idempotent per `(tenant_id, employmentId, timesheetId,
  segmentSequence)` so workflow/outbox replay never double-posts. TOIL
  never posts to a person-level ledger divorced from the stint.
- A correction that reduces already-accrued overtime posts a negative
  `LeaveAdjustment` on the same employment stint naming the amendment
  batch; one that increases it posts the positive delta. Published
  segments are never mutated to create this effect.
- TOIL expiry, carryover, conversion rates other than 1:1, and cash-out
  are leave/payroll policy concerns outside Phase 6 — **[DEFERRED —
  D-P6-9]**.
- Attendance never writes `LeaveBalance` directly. It uses the leave
  module's posting seam so the leave ledger write discipline, balance
  materialization, audit, and events remain owned by leave. Because those
  postings are employment-scoped leave rows, the D25/D26 leave retrofit is
  a predecessor of the attendance implementation; the current person-keyed
  built state is not an acceptable fallback target.

## 8. The Segment Contract — Payroll's Only Attendance Input

This section is load-bearing. The following owner rulings are frozen as
normative clauses verbatim:

1. **Approval gates segmentation** — segmentation does not run on
   unapproved timesheets.
2. **Segmentation produces the segment contract** — categorized segments
   are exposed via the attendance module's public interface; the
   contract object is the segment, never timesheets, raw clock events,
   or attendance tables.
3. **Payroll consumes only segments** — payroll never reads attendance
   tables or timesheet rows directly.

### 8.1 Unapproved-timesheet exposure [DECIDED]

A draft, unsubmitted, submitted-but-unapproved, or rejected/reopened
timesheet produces **no segments**, and the payroll-facing interface
exposes **nothing** for that period. There is no consumable draft object
and no segment-like placeholder. Absence deliberately does not
distinguish "no approved work" from "approval pending"; payroll-side
completeness policy is a payroll-engine concern coordinated through
**[DEFERRED — D-P6-5]**, not a reason to leak timesheet state through
the segment contract.

### 8.2 `AttendanceSegment` shape [DECIDED + F-ATT-4]

```text
AttendanceSegment: id, tenant_id, employmentId, employeeId,
                   timesheetId, correctionId?,
                   segmentSequence,         -- monotonic per timesheet
                   amendmentSequence,       -- 0 initial; >0 correction
                   kind                     -- initial | reversal | replacement
                   reversalOfSegmentId?,
                   serviceDate,
                   startAt, endAt,
                   durationSeconds,          -- signed integer
                   dayType                   -- workday | restDay | holiday
                   timeBand                  -- standard | night
                   penaltyCategory           -- ordinary | overtime-daily |
                                             -- overtime-weekly | rest-day |
                                             -- holiday
                   createdBy, createdAt, updatedAt,
                   deletedAt, purgedAt
```

- `durationSeconds` is positive for `initial`/`replacement` rows and
  negative for `reversal` rows. The reversal mirrors the full reversed
  segment's dimensions exactly, so consumers can net by simple addition.
- `segmentSequence` is assigned atomically per timesheet and is stable
  for the batch. `amendmentSequence=0` is initial approval; each approved
  correction batch increments it.
- `employmentId` is part of the payroll contract identity: payroll
  consumes time for a stint, not for an abstract person. `employeeId` is
  the consistency guard and may support person-centric inspection, but it
  never substitutes for the stint key.
- `timesheetId`/`correctionId` are lineage references only. They do not
  make the timesheet or correction part of the payroll contract object.
- Segments are tenant-scoped business rows but runtime grants are
  `SELECT, INSERT` only. There is no update/delete path. Erasure uses
  the owner-tier manifest path (§15).

### 8.3 Segmentation algorithm [DECIDED]

On initial approval, segmentation recomputes the entire timesheet from
canonical entries and the effective overtime rule:

1. clip entries to the approved period;
2. subtract overlaps with unpaid template breaks;
3. split remaining work at actual local midnight, night-band boundary,
   and category transition;
4. classify dimensions per §7.2;
5. insert positive `initial` rows and emit
   `attendance.segment.published` in the same transaction.

Zero-worked approved timesheets are legal and produce no rows; their
`segmentedAt` stamp is the completeness proof. Consistency assertion A2
distinguishes this state from segmentation failure.

### 8.4 Amendment and immutability window [DECIDED]

The immutability window begins at **first insertion**. A published
segment never changes — whether or not payroll has consumed it. This is
stronger and simpler than a consumption-dependent rule, and it is the
Phase-6 normative decision:

- post-approval corrections re-segment the **whole owning timesheet**,
  not individual cells inside a segment. Whole-period re-segmentation is
  required because weekly-threshold categories can change on dates other
  than the corrected date;
- every still-unreversed positive segment for that timesheet receives a
  full negative `reversal` row (`reversalOfSegmentId` names it);
- the corrected whole-period segmentation inserts positive `replacement`
  rows;
- `reversalOfSegmentId` is unique, so a segment can never be reversed
  twice;
- a period with no corrected work simply receives reversals and no
  replacements.

Because rows never mutate, a segment already consumed by a payroll run
cannot change. The same is true before consumption; there is no mutable
pre-consumption window to reason about. Payroll snapshots the segment
rows it consumes into `PayrollInput` (`15` §1); later corrections appear
as net amendment rows for a later/supplemental run rather than edits to
the consumed snapshot. Payroll-side delta selection/cursor policy is
**[DEFERRED — D-P6-5]** because the payroll engine spec owns run input
consumption.

### 8.5 The export seam and lint-enforceable boundary [DECIDED]

The public in-process contract seam is exactly:

```text
apps/api/src/shared/attendance/segment-contract.ts
```

That file MAY export only:

- the `AttendanceSegment` contract type/DTO shape;
- query/filter types whose fields name employments (and, only as a
  person-centric convenience, employees), service-date range, segment
  ids, and amendment sequences — never table/repository types;
- the dependency-injection token `ATTENDANCE_SEGMENT_CONTRACT`.

The implementation lives in `apps/api/src/hrm/attendance/` and is
registered behind that token. `payroll/` may import the seam file only;
it must never import `hrm/attendance`, attendance migrations/schema
objects, clock-event/timesheet repositories, or query builders. The
current element matrix already denies `payroll → hrm`; the Phase-6
implementation card MUST add a boundary-lint self-test fixture proving
`payroll → shared/attendance/segment-contract.ts` is the only allowed
attendance edge and that payroll imports of representative internal
attendance files fail. If the lint needs a narrower file-scoped rule,
that rule is implementation scope, not optional prose.

### 8.6 Contract query posture [DECIDED]

The contract returns segment rows filtered by employment ids and service
date range. It does not aggregate away amendment signs; consumers net by
summing `durationSeconds` across the dimensions they need. Response rows
are ordered by `(employmentId, serviceDate, startAt, segmentSequence,
id)` for deterministic consumption. The interface never exposes raw SQL,
timesheet entities, clock events, or table cursors. Employee-id filters
MAY exist only as person-centric convenience outside payroll's canonical
consumption path; payroll keys consumption by employment.

## 9. Leave Integration — Day-Status Without Double Counting

`05` §4's Leave → Attendance contract stands: approved leave is a
day-status source. Attendance derives absence as scheduled-workday −
attendance − approved leave; neither module invents its own answer.

The integration seam is two-part [DECIDED]:

1. `leave.approved` and `leave.cancelled` outbox events trigger
   day-status projection invalidation/recompute;
2. a narrow shared read port,
   `apps/api/src/shared/leave/day-status-contract.ts`, exposes approved
   leave coverage as `{employeeId, employmentId, date, seconds, unit,
   requestId}` to attendance. Leave implements/registers it; attendance
   never reads leave tables or reconstructs accrual/request rules, and it
   matches coverage to the timesheet's employment rather than inferring a
   person-level overlap.

No-double-counting posture [DECIDED]:

- approved leave never creates an attendance segment;
- attendance worked time never decrements or rewrites leave balances;
- overlapping actual work and approved leave remain separate facts for
  downstream policy;
- TOIL accrual/reversal uses the leave posting seam only (§7.4), never
  direct ledger writes;
- attendance does not consume `LeaveEntitlement`/`LeaveBalance` rows for
  payroll. Leave → Payroll remains the separate `05` §4 contract.

## 10. Payroll Pipeline Interface

`05` §4 and `15` §1 both bind: payroll consumes the pipeline, never the
tables. For attendance that pipeline is exactly the immutable segment
contract in §8.

- Payroll may consume segment events (`attendance.segment.published`,
  `attendance.segment.amended`) as invalidation hints, but event payloads
  are never the input data of record. The calculate-time input read uses
  the §8.5 contract and snapshots returned rows into `PayrollInput`.
- Attendance does not know or mutate PayRun state and does not implement
  payroll locking. Run immutability comes from payroll input snapshots
  plus segment row immutability.
- Payroll never receives raw clock events, unapproved timesheets,
  timesheet rows, attendance tables, or direct SQL. A violation is a
  boundary-lint failure and a review blocker.
- `PayComponent.type='attendance-derived'` consumes categorized segment
  nets. Award/agreement interpretation consumes the same segment
  dimensions later; attendance does not implement interpretation or
  rates.

## 11. Permissions, Scopes & Default Grants

### 11.1 Keys [DECIDED — module specs name their keys]

`attendance:read` · `attendance:write` · `attendance:approve` ·
`attendance:kiosk` · `attendance:archive` · `attendance:restore` ·
`attendance:purge` · `attendance:hard-delete`.

| Key | Seeded roles | Controls |
|---|---|---|
| `attendance:read` | tenant-admin, system-administrator | admin read of shifts, events, timesheets, corrections, day-status, segments within scope |
| `attendance:write` | tenant-admin, system-administrator | shift/overtime configuration, admin filing/cancellation, correction administration |
| `attendance:approve` | tenant-admin, system-administrator | override-decide privilege + parked approval pool |
| `attendance:kiosk` | tenant-admin, system-administrator + explicit operator grants | supervised shared-device clock writes |
| `attendance:archive`/`restore` | tenant-admin, system-administrator | visibility lifecycle on reference/config rows |
| `attendance:purge`/`hard-delete` | tenant-admin, system-administrator | purge/zero-reference hard-delete gates where the entity supports them |

`manager` receives no `attendance:*` key by seed. Assigned approver
authority is task assignment, exactly as leave; `attendanceApprovals`
delegation coverage is the acting-delegate scope already present in the
schema.

### 11.2 Access matrix [DECIDED]

| Surface | tenant-admin | manager (subtree) | self (linked) |
|---|---|---|---|
| Shift templates/rules admin | `attendance:read`/`write` | — | — |
| Own clock/today/schedule/correction submission | — | — | self axis |
| Timesheet/correction detail | `attendance:read` within scope | decide when assigned; no `team:read` detail expansion | own rows |
| Segment inspection | `attendance:read` within scope | — | own net summary only where the ESS contract exposes it |
| Kiosk clock write | explicit `attendance:kiosk` | — | — |

Attendance rows are own-record operational data, not a new `03` §9
field group. Exact IP/geolocation metadata is minimum-access within the
module: self sees whether geo/IP was captured, not raw precise values;
non-owner reads require `attendance:read` and audit. The canon field-group
coverage question is recorded as F-ATT-6 rather than edited here.

## 12. API & ESS Surface

### 12.1 Platform REST (admin — `02` §10 conventions)

```text
GET/POST /attendance/shift-templates · GET/PATCH /attendance/shift-templates/:id
  + lifecycle verbs + DELETE under the zero-reference gate
GET/POST /attendance/shift-assignments · GET/PATCH /attendance/shift-assignments/:id
  + POST /attendance/shift-assignments/:id/cancel
GET/POST /attendance/overtime-rules · GET/PATCH /attendance/overtime-rules/:id
  + lifecycle verbs
GET /attendance/clock-events?employeeId&from&to
GET /attendance/day-status?employeeId&from&to
GET /attendance/timesheets?employeeId&status&periodStart
GET /attendance/timesheets/:id
POST /attendance/timesheets/:id/submit
GET/POST /attendance/corrections · GET /attendance/corrections/:id
POST /attendance/corrections/:id/cancel
GET /attendance/segments?employmentId&from&to
POST /attendance/kiosk/clock-events
GET/PUT /attendance/policy
```

Conventions: canon envelope + cursor pagination + request IDs +
`Idempotency-Key` on row-minting mutations (`02` §10). Every route
enforces §11 server-side. Approval decisions are not duplicated here;
they ride `/bff/v1/approvals` for ESS actors and the generalized workflow
inspection surface for administrators. The collection routes also accept
`employmentId` as the canonical stint filter; `employeeId` remains a
person-centric convenience over the stored consistency guard. Mutation
commands that resolve to a stint carry explicit `employmentId` whenever
D26 requires it.

`GET /attendance/segments` is an administrative inspection read. It is
not the payroll consumption mechanism and does not weaken §8.5.

### 12.2 Kiosk/shared-device posture [DECIDED]

Phase-6 kiosk is a **supervised shared-device** mode: a dedicated
principal explicitly granted `attendance:kiosk` mints clock events for a
selected employee through `POST /attendance/kiosk/clock-events`; when
D26 resolution is ambiguous the kiosk write must name `employmentId`.
The tenant's `attendance.policy` may carry an IP CIDR allowlist; when
non-empty, kiosk writes outside it fail closed. The kiosk principal,
employee id, employment id, IP, and user agent audit together. This is
not employee non-repudiation proof; PIN/QR/device-trust capture is
**[DEFERRED — D-P6-3]**. ESS self clock writes are not IP-restricted unless
the policy explicitly names them, and any such restriction must fail with a
canonically-shaped 403, never a silent drop.

`attendance.policy` is a `TenantSetting` JSON value with a schema-owned
bounded shape: kiosk CIDRs, geo-capture `off|optional|required`, and
ESS IP-restriction mode. It contains no executable content (`00` §3).

### 12.3 ESS surface (`13` §1 — canon rows verbatim; behavior is this spec's)

| `13` §1 row | Server semantics [DECIDED] |
|---|---|
| `GET /bff/v1/attendance/today` | Caller-linked employee's current service-date projection: day-status source/type, expected seconds, worked seconds, approved-leave seconds, absence seconds, open/paired entry summary, unresolved exception count, and whether a clock `in` is currently open. Raw IP/geo values never appear. |
| `POST /bff/v1/clock-events` | `{direction:'in'|'out', geo?, employmentId?}` mints a server-stamped clock event for the caller-linked employee; `employmentId` is required when D26 resolution is ambiguous (the overlap case) and must belong to that employee; honors `Idempotency-Key`; validates geo shape but never geofences; returns the event id/direction/server instant and refreshed today projection. |
| `GET /bff/v1/schedule` | Caller-linked employee's date-range schedule projection: explicit assignments first, otherwise work-schedule expectation, with holiday/rest-day classification. Open shifts belonging to nobody are never exposed as the caller's schedule. |
| `POST /bff/v1/attendance/corrections` | Submit a correction for the caller-linked employee under §6; the request carries explicit `employmentId` (corrections are retro/future-dated writes under D26) and the server verifies that the stint belongs to the caller-linked employee; honors `Idempotency-Key`; returns the correction + bound task summary. Another employee cannot be addressed because the subject employee is bound server-side. |

`capabilities.modules.attendance` and `capabilities.modules.schedule`
flip true only when the corresponding routes ship. No timesheet admin,
shift admin, segment inspection, payroll, or reporting route enters the
BFF (`13` §7).

### 12.4 Error vocabulary [DECIDED]

`VALIDATION_FAILED` · `ATTENDANCE_NOT_FOUND` ·
`ATTENDANCE_TIMESHEET_STATE_INVALID` · `ATTENDANCE_PAIRING_EXCEPTION` ·
`ATTENDANCE_OVERLAP` · `ATTENDANCE_CORRECTION_STATE_INVALID` ·
`ATTENDANCE_TOIL_TYPE_INVALID` · `ATTENDANCE_IDEMPOTENCY_CONFLICT` ·
`ATTENDANCE_KIOSK_IP_DENIED` · `WORKFLOW_DEFINITION_UNAVAILABLE` ·
`APPROVAL_NOT_ASSIGNED` · `APPROVAL_TASK_STATE` · `PERMISSION_DENIED`.

## 13. Audit, Events & Notifications

### 13.1 Audit vocabulary [DECIDED]

Same-transaction `AuditLog` rows (`03` §8, `07` §7 — attendance
corrections are named audit content) cover:

- `attendance.shift-template.{created,updated,activated,deactivated,
  archived,restored,purged,hard-deleted,unpurged}`;
- `attendance.shift-assignment.{created,updated,cancelled,archived,
  restored,purged,hard-deleted,unpurged}`;
- `attendance.overtime-rule.{created,updated,activated,deactivated,
  archived,restored,purged,hard-deleted,unpurged}`;
- `attendance.clock-event.recorded` (including source/ip/user-agent
  metadata; precise geo redacted to presence/coarse accuracy class in
  audit payload);
- `attendance.timesheet.{generated,submitted,approved,rejected}` and
  `attendance.entry.corrected` for the canonical
  interval mutation;
- `attendance.correction.{submitted,approved,rejected,cancelled,
  applied}`;
- `attendance.segment.{published,amended}` once per batch with batch
  counts/net deltas, never one noisy row per segment when a single tx
  produced the batch;
- `attendance.toil.{accrued,reversed}`;
- `attendance.policy.updated` and `attendance.kiosk.denied`.

Sweep/system writes record `actorType='system'`; delegate decisions
record the real `decidedBy` plus delegation attribution through the
workflow machinery; override decisions carry `override:true`.

### 13.2 Outbox/webhook vocabulary [DECIDED]

The following events are emitted in the same transaction as their state
changes and are **public webhook event types** — they join the
code-owned `PUBLIC_WEBHOOK_EVENT_TYPES` registry in the same change that
first emits them:

```text
attendance.clock-event.recorded
attendance.timesheet.submitted | approved | rejected
attendance.correction.requested | approved | rejected | cancelled
attendance.segment.published | amended
attendance.toil.accrued | reversed
```

Payloads carry `tenant_id`, ids, actor/system attribution, service dates,
seconds/minute totals where applicable, and minimum subject metadata.
They never carry raw IP, user agent, precise geolocation, free-text
correction reason, or segment SQL/table internals.

`attendance.day-status.recomputed` is an internal coordination event if
implementation needs it, not a public webhook type in Phase 6. Workflow
events remain governed by `workflow-reporting.md` §17.2 and are not
duplicated as attendance events.

### 13.3 Notifications [DECIDED]

Notifications derive from outbox events through the existing
`Notification`/`NotificationPreference` machinery; no attendance writer
creates notification rows inline.

| Event | Recipients | Category |
|---|---|---|
| `attendance.timesheet.submitted` | assignee + covering delegates | `approval` |
| `attendance.timesheet.approved` / `rejected` | employee's linked user | `attendance` |
| `attendance.correction.requested` | assignee + covering delegates | `approval` |
| `attendance.correction.approved` / `rejected` / `cancelled` | requester/employee linked user as applicable | `attendance` |
| `attendance.toil.accrued` | employee's linked user | `attendance` |

The `attendance` notification category is additive under `03` §8's open
category vocabulary. Template keys equal event type names; suppression
rides preferences except security-class events (none here).

## 14. Jobs & Consistency Assertions

New sweep types:

| type | cadence | purpose |
|---|---|---|
| `attendance.timesheet-close` | daily | materialize due draft timesheets after period close and surface unsubmitted workload; never auto-approves |
| `attendance.day-status-recompute` | hourly, small batches | reconcile derived day-status projections after roster/leave/clock drift |
| `attendance.segmentation-retry` | 5 minutes, bounded | retry failed segmentation/TOIL post-completion effects without replaying approvals |

The existing `consistency.check` lane gains these assertion classes:

| # | Assertion class | Severity |
|---|---|---|
| A1 | Orphan segments — segment lineage references a missing/unapproved timesheet, unknown correction, or unknown employment/person pair | error |
| A2 | Unsegmented approved timesheets — approved with `segmentedAt` NULL or positive canonical work but no initial segment batch after the retry window; zero-work sheets require the stamp | error |
| A3 | Segment/coverage drift — net signed seconds negative, positive segments overlap for one employment/instant, reversal dimensions mismatch the reversed row, or a segment is reversed twice | error |
| A4 | Unapproved segmentation — any segment exists for a timesheet not currently approved | error |
| A5 | Clock/timesheet drift — submitted/approved timesheet contains unresolved pairing exceptions, dangling clock references, overlapping canonical entries, or entries outside the period | error |
| A6 | Workflow binding drift — submitted timesheet/correction without a pending workflow instance, approved correction never applied, or terminal instance/subject status contradiction | error |
| A7 | Roster drift — overlapping live assignments, dangling template/employment references, mismatched assignment employment/person pairs, or invalid template break geometry | warning |
| A8 | Overtime/TOIL drift — multiple live default rules, dangling TOIL type, positive eligible overtime without matching accrual posture, or reversal/accrual idempotency drift | warning |
| A9 | Policy/kiosk drift — malformed CIDRs, geo required while policy disables ESS capture, or kiosk events outside a stored allowlist that predates policy hardening | warning |

Findings journal through `consistency_findings` and job `last_error`;
the lane is read-only and never repairs history. Sweeps that do write
are idempotent domain convergers, separate from assertions.

## 15. Migration-Shaping Notes

- New tenant-scoped tables: `shift_templates`, `shift_assignments`,
  `clock_events`, `timesheets`, `timesheet_entries`,
  `attendance_corrections`, `overtime_rules`, `attendance_segments`.
  All carry `(tenant_id,id)` PKs, RLS + `FORCE`,
  `policy-coverage.json` enumeration, and `ERASURE_MANIFEST` entries in
  the same migrating change (`adr/0007` cond 12).
- **FK postures [DECIDED]:** employment-scoped attendance rows carry
  `employment_id` + `employee_id` and reference `employments
  (tenant_id, id, employee_id)` as the D26 three-column composite FK,
  `RESTRICT` because attendance history has standalone operational and
  statutory value; erasure deletes in manifest order rather than relying
  on runtime cascade. `shift_assignments` allows the pair to be NULL for
  an open shift and CHECKs that the columns are null/not-null together.
  `timesheet_entries` cascade to their owning timesheet as dependent
  children while carrying the same employment/person pair. Entries
  reference clock events and corrections by composite `RESTRICT` where
  enforceable; workflow subject references remain value refs, no FK, by
  the engine invariant. Segment lineage references timesheet/correction
  as composite `RESTRICT`; `reversalOfSegmentId` references the segment
  it reverses with a unique constraint.
- **Grant postures [DECIDED]:** `clock_events` and
  `attendance_segments` are append-only (`SELECT, INSERT`);
  `timesheet_entries` is runtime `SELECT, INSERT, UPDATE` only because
  approved corrections rewrite canonical intervals under audit;
  `timesheets`/`attendance_corrections` are `SELECT, INSERT, UPDATE` for
  status/decision transitions; shift/overtime reference rows standard
  DML. No runtime DELETE is granted on append-only fact/ledger tables.
- **Uniques [DECIDED]:** `timesheets (tenant_id, employment_id,
  period_start)`; `clock_events (tenant_id, idempotency_key)` partial;
  `attendance_corrections (tenant_id, idempotency_key)` partial;
  `attendance_segments (tenant_id, reversal_of_segment_id)` partial;
  one live default overtime rule enforced through application
  serialization plus consistency assertion because effective windows are
  not cleanly expressible as a simple unique.
- Visibility columns follow `03` §10. Append-only facts still carry the
  columns because canon requires the layer uniformly, but no product
  lifecycle endpoint exposes archive-as-delete for clock events or
  segments; subject/tenant erasure is the deletion path.
- Erasure scope: clock events, timesheets/entries, corrections, segments,
  and non-open shift assignments are `subject:employee` /
  employment-scoped data and register in FK-safe order; shift templates
  and overtime rules are tenant configuration. Audit logs stay
  append-only at subject scope per `03` §11. Legal-hold/statutory
  retention mediation remains the existing `07` §8 policy-engine gap,
  not a Phase-6 invention.

## 16. Seeds [DECIDED]

- `attendance:*` keys seed to `tenant-admin` + `system-administrator`
  through `seed refresh`; `manager` receives none. A kiosk principal is
  never seeded — it is an explicit tenant grant.
- Each tenant receives built-in published workflow definitions for
  `attendance.timesheet` and `attendance.correction` matching §5/§6.
  Existing tenants converge through a data migration; new tenants through
  provisioning seed.
- No shift templates, assignments, overtime rules, clock events, or
  timesheets seed in neutral tenant data. Optional fictional demo rows
  belong only in the demo-seed lane (`08` §9).
- Notification templates required for the §13.3 attendance category seed
  neutrally when the runtime first consumes them; no executable/HTML
  content is seeded.

## 17. Cross-Cutting Rules

- Every state write audits in the same transaction; lifecycle transitions
  follow `03` §10 including purge reasons and hard-delete snapshots.
- Every new/changed table registers RLS/grants/coverage/erasure in the
  same change.
- Tenant-scoped caches for policy/roster reads invalidate on write and
  remain tenant-prefixed (`02` §9); derived day-status cache entries must
  never become authority.
- WCAG AA applies to admin roster/timesheet/correction surfaces and any
  kiosk UI (`08` §7): keyboard-operable time pickers, labelled controls,
  errors not color-alone, and high-contrast shift colors as visual
  reinforcement rather than meaning.
- Metering is unchanged. Attendance events may feed pipeline telemetry,
  but no per-punch/per-segment billing meter is introduced (`14` §4).
- Rate limiting and abuse controls apply to clock capture (`07` §6);
  idempotency is not a substitute for throttling repeated direction
  flapping.
- No arbitrary scripts, formulas, SQL, or executable policy configuration
  (`07` §11). Overtime configuration is typed data only.

## 18. Non-Goals (Phase 6)

- Biometric/hardware/device-provider integrations, `AttendanceProvider`
  implementation, offline capture queues, geofence enforcement, advanced
  location analytics, and anti-spoofing/device attestation.
- Advanced rostering: rotations, recurring pattern editor, open-shift
  claiming/swap requests, demand management, split-shift optimization
  (`05` §2 premium scope).
- Award/agreement interpretation, pay multipliers, allowances, penalty
  rate calculation, payroll engine integration implementation, or any
  payroll table writes. This spec supplies the segment contract only.
- Project/task/client-costing time tracking (`05` §2's distinct
  timetrack module) and timesheet comments as project annotations.
- Separate overtime-preapproval workflows, per-employee overtime rule
  assignment, configurable timesheet periods, rounding policies, TOIL
  conversion multipliers/expiry, and employee-authenticated kiosk
  credentials — all recorded as D-P6 deferrals where applicable.
- Checklist implementation or `checklists.md` authorship (D-P4-8's own
  card); payroll/statutory pack implementation; canon edits to
  `02`/`03`/`05`/`09`/`13` — findings live in §19 and D-P6 backlog
  entries.

## 19. Findings for Canon (recorded — not edited)

| # | Finding | Disposition needed |
|---|---|---|
| F-ATT-1 | `03` §4 names `ShiftTemplate`/`ShiftAssignment` without break geometry, overnight semantics, status vocabulary, overlap rules, or open-shift behavior. §3 owns the detail under the authoring rule. | `03` §4 SHOULD mirror §3 at its next edit; informational, not a Phase-6 implementation gate. |
| F-ATT-2 | `03` §6's `AttendanceCorrection` placeholder lacks idempotency, decision/application fields, cancellation posture, validation semantics, and the generalized subject binding. §6 supplies them. | `03` §6 SHOULD mirror the detailed shape at its next edit; additive expand-contract if canon amendment is approved. |
| F-ATT-3 | `03` §13 defers `ClockEvent`/`OvertimeRule` but does not name `Timesheet`, `TimesheetEntry`, or the exact overtime shape needed to implement `09` §8. §§4/7 own the detail. | `03` §13/§4 mirror at next canon edit; implementation proceeds under the module-spec authoring rule. |
| F-ATT-4 | `05` §4 names categorized segments but not their storage shape, signed amendment ledger, immutability window, or export seam. §8 resolves them. | `05` §4 SHOULD mirror the segment-contract posture at next canon edit; no relitigation of the three frozen rulings. |
| F-ATT-5 | `13` §1 names attendance endpoints without payload/behavior detail. §12.3 stays inside the existing rows; implementation evidence may show whether additive contract detail is needed. | `13` SHOULD receive additive behavior notes or contract DTO detail at its next versioned edit if implementation proves the outline insufficient. |
| F-ATT-6 | Clock IP/geolocation is privacy-sensitive operational metadata, but `03` §9 has no attendance/location field group. §11 restricts it through module keys/audit rather than inventing a canon group. | `03` §9/`07` §8 SHOULD evaluate an attendance/location sensitivity classification before advanced geo scope lands. |
| F-ATT-7 | `05` §1 names kiosk/shared-device clock-in + IP restriction without defining authentication strength. §12.2 chooses supervised kiosk honestly and defers PIN/QR/device trust. | `05`/`13`/`07` SHOULD mirror the supervised-kiosk boundary at next edit; D-P6-3 owns stronger kiosk identity. |
| F-ATT-8 | `09` §8 says overtime/approval but does not state whether overtime has a separate approval subject. §7.3 resolves it as timesheet/correction approval only. | `09` §8 or `05` §4 SHOULD mirror this reading at next edit; informational. |

Any rejection of these dispositions at review routes the affected
implementation card back through `00` §9 before code lands; this spec's
normative text stands as the authored resolution until then.

## 20. Deferred Decision Register Seeds (D-P6)

These are register seeds only; `docs/roadmap/phase-6-backlog.md` owns
the executable cards. Implementation cards must not silently absorb
them.

| ID | Decision deferred | Phase-6 floor |
|---|---|---|
| D-P6-1 | Tenant-configurable timesheet period length/week start | ISO Monday–Sunday week fixed |
| D-P6-2 | Per-employee/entity overtime assignment + richer time bands | one tenant-effective default rule; `standard`/`night` only |
| D-P6-3 | Employee-authenticated kiosk PIN/QR/device trust + offline/device capture | supervised kiosk + server-stamped ESS capture only |
| D-P6-4 | Open-shift claim/swap, rotations, recurrence, demand rostering | dated assignments only; open shifts inert |
| D-P6-5 | Payroll completeness policy, missing-timesheet handling, and consumption cursor/delta selection | unapproved periods expose nothing; immutable segment ledger is stable input |
| D-P6-6 | Configurable clock-pairing window and shift-aware pairing | fixed 18-hour sequential pairing |
| D-P6-7 | Tenant rounding/grace policies for worked time | exact integer seconds; no rounding |
| D-P6-8 | Separate overtime pre-authorization/claim workflow | timesheet/correction approval is overtime approval |
| D-P6-9 | TOIL conversion multipliers, expiry, cash-out, richer leave policy integration | 1:1 accrual/reversal to one hour-unit type |
| D-P6-10 | Attendance report data-source expansion beyond the initial registry need | reporting integration is scoped to the Phase-6 implementation card, no analytics warehouse |
