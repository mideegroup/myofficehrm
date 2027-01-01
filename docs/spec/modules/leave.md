# myOfficeHRM — Module Spec: Leave (Phase 3)

<!--
status: normative
version: 0.9.5
owner: product owner
depends-on: 00 (§3 non-negotiables, §6 decision log — F7, F12, F14, D13,
            D14, D18, D25, D26, D27, §9 change control), adr/0009 (stint
            binding), adr/0011 (employment scoping), 01 (§4 V1 scope),
            02 (§2 buckets, §7 outbox, §8 primitives, §10 conventions),
            03 (§3 scoped roles, §4 org + schedules + calendars, §5 people +
            delegation + employment-scoping framework, §6 leave canon,
            §7 config entities, §8 platform entities, §9 field groups,
            §10 conventions + record lifecycle, §11 access rules, §12
            integrity, §13 deferred),
            05 (§1 V1 bucket, §4 pipeline contracts), 06 (§1 approvals,
            §2 events, §3 reporting deferred, §4 notifications, §5
            providers), 07 (§2 authorization, §4 encryption, §5 file
            security, §7 audit, §8 privacy), 08 (§4 security tests, §7
            DoD, §9 seeds), 09 (§5 phase scope, §11 task template), 12
            (§3 edition boundary), 13 (§1 ESS surface, §3 capabilities,
            §5 conventions), 14 (§3 expand-contract, §4 metering),
            modules/employee-core (§2.1 status seam + employment span,
            §2.3 succession precedent, §3 lifecycle machinery, §4.4
            manager chain, §5.1 file pipeline, §6 delegation, §7
            import, §8 permission model, §10 ESS subset),
            roadmap/development-roadmap (§2 approval-core split, §3
            authoring rule), adr/0007 (conds 6–8, 11–12)
last-updated: 2027-01-01
-->

Phase-3 build spec per `09` §5. Entity shapes live in `03` §6 — they are
**canon**; this document details semantics, invariants, and the decisions
the roadmap §3 row named for it (Phase-3 approval-core scope,
accrual/proration math, hourly-leave unit, ESS leave surface detail).
Module specs **detail, they never re-decide**: nothing here amends `03`'s
shapes or `00` §6's decisions, and anything that needs a new ruling is a
`00` §9 stop-and-raise, not a spec edit. Where this spec deliberately
resolves an ambiguity `03` leaves open, the resolution is marked
**[DECIDED]** so a later reader can tell authored canon from card-level
rulings. Where the canon shape genuinely cannot express a needed rule the
gap is recorded as a **finding** (§17) for a `03` amendment — not forked
here.

Scope (`09` §5): LeaveType · LeavePolicy · LeaveEntitlement ·
LeaveBalance · LeaveRequest · LeaveAdjustment · approvals via the
minimal `WorkflowInstance`/`WorkflowTask` core (roadmap §2's Phase-3/5
split — Phase 5 generalizes) · calendar · holidays · ESS self-service
surface. The pipeline contracts (`05` §4) are stubbed: attendance/payroll
consume the same interfaces later.

Normative language: **MUST** = required, **SHOULD** = expected unless
justified, **MAY** = permitted.

---

## 1. Canon Relationship & Module Boundaries

- Every entity in this module is a **tenant-scoped row** in the shared
  business DB — `tenant_id NOT NULL`, RLS + `FORCE`, composite
  `(tenant_id, …)` keys per `03` §§10–11. Repositories receive only the
  `withTenant()` executor (`03` §11, `adr/0007` conds 6–8); this module
  never touches the platform executor or the raw pool.
- Module home: `apps/api/src/hrm/leave/` (`02` §2 bucket — leave is
  `hrm/` core HR alongside employee-core). The approval core's home is
  `apps/api/src/platform/workflows/` (`02` §2/`03` §7 — workflows are
  platform services on the business DB); it is domain-agnostic machinery
  leave binds to, never a `hrm/leave` sidecar (`06` §1).
- Cross-module reads go through module interfaces or outbox events —
  never direct table reads (`05` §4). The org/employee data leave reads
  (manager mirror, `WorkSchedule`, `HolidayCalendar`, employment spans)
  is same-bucket `hrm/` data through the shared repositories; what
  reaches OUT (payroll's unpaid-leave inputs, attendance's day-status)
  is published via the `leave.*` events + read interfaces below.
- `Employee.status=onLeave` is a **denormalized mirror the leave module
  owns** — `employee-core` §2.1 records "set by the leave module from
  approved leave, never by a lifecycle event." §8 defines the mechanism;
  no other writer may flip `active ↔ onLeave`.
- Deferred shapes already in `03` that this phase does NOT build:
  `WorkflowDefinition`/`WorkflowVersion`/`WorkflowNode`/
  `WorkflowTransition` graph (`03` §7 — Phase 5), `AttendanceCorrection`
  consumer (V1.1, `03` §6), `ShiftTemplate`/`ShiftAssignment` (V1.1,
  `03` §4), config entities (`03` §7 — Phase 4), report definitions
  (`06` §3 — Phase 5).
- Open `00` §6 items this module touches: **D14** (transactional outbox —
  `leave.*` is the second real consumer after `employee.*`; the
  provisional default stands), **D8** (self-hosted push — no push
  consumer here; Phase-3 notifications are in-app + the provider seam).
  Any deviation is a `00` §9 stop-and-raise.

## 2. LeaveType (`03` §6 — canon fields stand)

`id, tenant_id, code, name, paid, color, requiresAttachment,
allowHalfDay, allowNegativeBalance, active` — plus the `03` §10
reference-entity profile (`deletedAt`, `purgedAt`, `createdBy`,
`createdAt`, `updatedAt`).

### 2.1 Posture — seeded starter set + tenant-authored [DECIDED]

`03` §11's lookup-table rule ("enums as lookup tables where
tenant-extensible") applies to LeaveType — but it is NOT a
tenant-catalog (`employee-core` §6): a leave type carries behavior
config (`paid`, `requiresAttachment`, `allowHalfDay`,
`allowNegativeBalance`, `color`), not a curatable string domain, and
`code` is a `03` §10-reserved business code — there is no
`name_normalized` search key, no `is_default` suggestion axis, no
merge machinery.

- **System-seeded starter set** at provisioning (`createdBy` = system —
  the `qualification_types` precedent): `ANNUAL` (`paid`, `allowHalfDay`)
  · `SICK` (`paid`, `allowHalfDay`) · `UNPAID` (`!paid`,
  `allowNegativeBalance`, `allowHalfDay` — the always-bookable unpaid
  type; accrual-free by default since no policy is seeded). Seeded types
  are ordinary rows — archive/edit freely (the code stays reserved
  forever per §10).
- **Tenant-authored** beyond the seeds; `code` normalized
  (upper+trimmed) `UNIQUE (tenant_id, code)` — reserved forever across
  the visibility lifecycle, §10's uniques-reserve rule (no partial
  unique: an archived type still holds its code).
- `active=false` (deactivate or archive) blocks NEW references —
  policies, entitlements, and requests validate `active=true AND
  deletedAt IS NULL` at write (§10 reference validation). Existing
  balances/requests stay valid history; an archived type's live balances
  keep reading/deciding.
- `color` is display metadata — `#rrggbb` hex, validated; a renderer
  hint for calendars, never an authorization input.
- `paid` is the `05` §4 Leave→Payroll plug: `paid=false` marks the
  type's approved leave as deduction-input material for the payroll
  run that consumes it later (Phase 7 — the flag is the seam, no
  deduction writes land here).

### 2.2 Unit — one denomination per type [DECIDED + FINDING F-LEAVE-1]

A LeaveType's balances are denominated in exactly ONE unit — a
`day`-denominated type never carries an hour balance and vice versa.
Mixed-unit arithmetic inside one materialized `entitled/taken/pending`
row would make the `03` §12 invariant unverifiable; the per-type unit
is the only coherent denomination point.

- **Canon gap:** `03` §6's `LeaveType` carries no `unit` column —
  `unit (day|hour)` sits on `LeaveRequest`. Finding **F-LEAVE-1**
  (§17): `leave_types.unit (day|hour) NOT NULL DEFAULT 'day'` — an
  additive expand-contract amendment; all unit semantics below are
  written under its assumption.
- `LeaveRequest.unit` is then the request's **denormalized mirror** of
  the type's unit — it MUST equal the type's unit at write
  (`422 VALIDATION_FAILED` on mismatch), never a free choice.
- Fallback if the amendment is rejected at review (recorded, not
  preferred): a type's effective unit is pinned by its first request
  and enforced uniform at write (`LEAVE_UNIT_MISMATCH` 422) — the
  denomination invariant still holds, just without a declared column.
- **Frozen-axes boundary [P3-T2 ruling]:** `code` and `unit` are the
  type's two frozen axes. `code` is immutable after create — §10's
  forever-reservation makes the normalized code a permanent key, so a
  `code`-carrying PATCH rejects `422 VALIDATION_FAILED` naming §10.
  `unit` is PATCH-able ONLY while the type is unreferenced; the moment
  any inbound reference exists (a policy, entitlement, balance,
  request, or adjustment — the §10 hard-delete reference set) it
  freezes — a live balance/request denominated in `day` must never
  see the type flip to `hour`. The check is reference-gated, not
  state-gated: an unreferenced `day → hour` PATCH stays legal at any
  point before first use.

## 3. LeavePolicy (`03` §6 — canon fields stand)

`id, tenant_id, leaveTypeId, name, accrualRate, accrualFrequency,
prorationRule, carryoverCap, carryoverExpiryMonths, eligibility (JSONB),
effectiveFrom, effectiveTo` — plus the `03` §10 visibility layer
(`deletedAt`, `purgedAt`, `createdBy` — a history entity: no `active`,
the effective window IS its domain state).

### 3.1 Effective-dated versioning — the comp-record precedent [DECIDED]

- Windows `[effectiveFrom, effectiveTo)` for one `leaveTypeId` MUST NOT
  overlap; at most one open-ended (`effectiveTo IS NULL`) row = the
  current policy. A new version written mid-flight closes the live
  predecessor's `effectiveTo` in the same transaction (the
  `CompensationRecord` succession seam — `employee-core` §2.3; the
  same `UPDATE(effective_to)`-only grant posture, §14).
- Criteria/rate fields on a LIVE window are immutable — a change is a
  new version, never an in-place edit; a wrong policy is superseded or
  its window closed early, not rewritten (audit needs the trail).
  Fields on a FUTURE window (`effectiveFrom > today`) MAY still edit —
  the version hasn't taken effect.
- **PATCH boundary [P3-T2 ruling]:** the `UPDATE(effective_to)` column
  grant is the physical line — `effective_to` is the ONLY PATCH-
  writable field on `leave_policies` (any criteria key in a PATCH body
  → `422 VALIDATION_FAILED` naming §3.1, on every window class). On a
  LIVE window `effective_to` accepts an early-close ONLY — moving it
  outward is a criteria change (a POST supersedes). On a FUTURE window
  (`effectiveFrom > today`) the end reshapes freely, subject to the
  same non-overlap rule — that IS the "future-window edit" the grant
  admits; `effective_from` and criteria never PATCH anywhere (the
  grant can't express them). A closed window is immutable history.
- Window-less types are legal: no live policy ⇒ no accrual and no
  eligibility criteria — requests are gated only by balance (§3.4).

### 3.2 `accrualFrequency` semantics [DECIDED]

`accrualRate` is the per-tick amount in the type's unit (`numeric`).
The four frequencies:

| `accrualFrequency` | Tick anchor | Semantics |
|---|---|---|
| `none` | — | No scheduled accrual. Entitlements post manually (admin grant rows) or not at all — the balance tracks usage against manual entitlements (`UNPAID`'s seeded posture). |
| `monthly` | completed calendar months | `accrualRate` per completed calendar month of eligible service inside the period. Ticks land on the LAST day of each month contained in the period; a terminal partial month does NOT accrue (completed months only — see §4). |
| `yearly` | service anniversary | `accrualRate` per completed service year — ticks land on the employment anniversary date falling inside the period. |
| `perPeriod` | period start | `accrualRate` granted once at the period's start (front-load — the classic annual allocation); `prorationRule` governs mid-period joiners. |

### 3.3 `eligibility` criteria grammar [DECIDED]

`eligibility` JSONB carries the canon's three named criteria —
`(entity, tenure, employmentType)` — as one optional-or-closed grammar:

```json
{
  "legalEntityIds": ["<uuid>", "…"],
  "minTenureDays": 90,
  "employmentTypes": ["<employment-type-value-uuid>", "…"]
}
```

- All three keys optional; an absent/empty object = no criteria =
  everyone eligible.
- `legalEntityIds` — the employee's current `legalEntityId` mirror
  must be a member.
- `minTenureDays` — calendar days since the current active
  employment's `startDate` ≥ N.
- `employmentTypes` — carries Lookup Data value UUIDs from
  `SYS_EMPLOYMENT_TYPE`. The active employment's `employmentTypeId` must
  be a member; comparison is exact UUID equality — never label matching,
  normalization, or case-insensitive free-text comparison. A new policy
  version validates UUID shape, existence, tenant/list membership, and
  currently selectable state at write. Once admitted, evaluation is pure
  UUID equality against the stored employment reference: later lookup
  lifecycle changes do not rewrite the immutable policy window or erase
  retained references; changing eligibility means a new policy version.
- Evaluation points: at **accrual** (an ineligible employee accrues
  nothing — §4) and at **submit** (ineligible → `422
  LEAVE_NOT_ELIGIBLE`). Eligibility evaluates against the policy live
  AT THE EVALUATION — losing eligibility later revokes nothing posted
  (posted entitlements are history; the employee stops accruing and
  cannot submit new requests of the type).
- **No live policy window [DECIDED, P3-T5]:** when no `leave_policies`
  window is live at the evaluation there is no grammar to fail —
  eligible by posture, gated only by balance. (The conservative
  `LEAVE_NOT_ELIGIBLE` read was rejected: an absent rule is not a
  failing rule — an admin who wants a type closed archives it or
  writes a restrictive window.)
- **`scheduledHours` cap timing [DECIDED, P3-T5]:** §5.1's
  `hours ≤ scheduledHours(startDate)` needs the employee's live
  pattern — it evaluates at submit alongside the amount; the 0.25
  quantum (a pure shape rule) still fails at create.

### 3.4 `prorationRule`, `carryoverCap`, `carryoverExpiryMonths` — referenced from §4

`prorationRule ∈ none | daily | completed-months` — point-grant
proration basis (§4.3). `carryoverCap`/`carryoverExpiryMonths` are
nullable: NULL cap = **zero carryover** (explicit, not "unlimited" —
the safe default); N = carry up to N units; NULL expiry = the carry
doesn't expire inside the period (it still re-caps at the next
rollover); N = the untaken carry residue expires N months into the
period (§4.5).

## 4. Accrual, Proration & Carryover — the math (roadmap §3's named resolution)

### 4.1 Amounts, quanta, rounding [DECIDED]

- All quantity columns (`accrualRate`, `amount`, `entitled`, `taken`,
  `pending`, `adjusted`, `carriedOver`, `carryoverCap`, `hours`) are
  `numeric(10,2)` — the `hoursPerWeek` precedent (`03` §4).
- **Quantization:** day-unit amounts quantize to `0.5` (the half-day);
  hour-unit amounts quantize to `0.25` h. Requests outside the quantum
  → `422 VALIDATION_FAILED` (per-field detail).
- All arithmetic is **integer math on quantum counts** — business
  dates and integer counts only, never floats (`02` §8 primitives).
  Proration fractions are exact integer ratios (service days ÷ period
  days); rounding happens ONCE at materialization — **round half-up**
  to the type's quantum.
- `period` — **[DECIDED]** the leave year, stored as the period's
  start business-date (`YYYY-MM-DD` date column; e.g. `2026-01-01` for
  a calendar-year tenant). The boundary is a single tenant-wide
  `TenantSetting` key `leave.yearStart` (`MM-DD`, default `01-01`,
  written under `settings:write`) — per-type leave years are a
  recorded deferral (§16). A `yearStart` change mid-flight applies to
  periods STARTING after it lands; in-flight period rows keep their
  stored start (§4.4's note on the stub-period footgun — audited, not
  forbidden).

### 4.2 The accrual sweep — delta-posting [DECIDED]

`leave.accrual` (§13) recomputes **due-to-date** per
`(employeeId, leaveTypeId, period)` and posts the difference — no
accrual-point marker column needed, re-runs are idempotent by
construction (a fully-posted schedule computes delta `0` ⇒ no row):

```text
due = Σ over accrual points p ≤ today of:
        accrualRate(policyLiveAt(p)) × eligibilityAt(p) × proration(p)
delta = due − Σ posted entitlements.amount for the period
delta > 0 → INSERT LeaveEntitlement(amount=delta,
          sourcePolicyId = policy live at the last accrual point)
```

- **Policy-live-at-point:** accrual segments by the policy version
  effective at each point — a mid-year version change does NOT
  recompute posted entitlements (effective-dated policies don't
  rewrite history — §3.1); remaining points accrue under the new
  version. A `perPeriod`/`yearly` point-grant fires wholly under the
  policy live at its grant point.
- Eligibility re-evaluates per point (§3.3) — an employee who becomes
  eligible mid-period accrues from that point (with `prorationRule`
  applied to point grants); one who drops out accrues up to it.
- One transaction per `(employee, type, period)` write; failures land
  `last_error` + retry per the runner contract (a bad row never wedges
  the tenant's sweep — §13).

### 4.3 Proration [DECIDED]

`prorationRule` governs **point grants** (`perPeriod`, `yearly`);
`monthly` accrual is inherently incremental (the cadence IS the
proration — a mid-month service start begins accruing at the first
completed month; a mid-month exit simply accrues nothing for the tail):

| `prorationRule` | Meaning |
|---|---|
| `none` | The point grant posts in full regardless of when in the period the employee became eligible — the default for "everyone gets N days" policies. |
| `daily` | grant × (eligible service days in-period ÷ days in period) — service days are calendar days covered by an active Employment interval (`employee-core` §2.1 half-open `[startDate, endDate)`), not chargeable days. |
| `completed-months` | grant × (completed calendar months of active employment in-period ÷ 12). |

### 4.4 Rollover — `leave.carryover` [DECIDED]

When a period closes (the sweep at the `leave.yearStart` boundary):

- The new period's `LeaveBalance` row opens lazily; the carry posts as
  a `LeaveEntitlement` on the NEW period —
  `amount = carriedOver = min(availableAtClose, carryoverCap)` where
  `availableAtClose = entitled + adjusted − taken` of the closing
  period (**pending excluded** — the stale-pending rule below),
  `carriedOver` marks the row
  as carry-in for the FIFO/expiry machinery (§4.5), `sourcePolicyId` =
  the policy live at rollover (NULL when none — a manual-posture
  carry).
- `carriedOver` is "of this entitlement's `amount`, how much is
  carry-in" — `entitled` materializes `Σ amount` plainly (§6.2); the
  carry marker never double-counts.
- `carryoverCap NULL` ⇒ carry `0` — the balance simply does not move
  periods (§3.4's explicit-zero posture).
- **Stale-pending rule:** requests still `submitted` whose `period`
  precedes the new current period auto-cancel (`reason
  period-rollover`) inside the sweep's per-employee tx — a request for
  last year's dates pending into this year is stale, not a future
  charge. Approved requests already moved `taken` before rollover —
  nothing to do.
- **yearStart footgun (recorded):** a mid-flight `leave.yearStart`
  change means the sweep's "current period" boundary shifts — stored
  period rows keep their start (they settle + cancel stale pending per
  the rule above) and a new period opens at the new boundary. The
  change is audited; operators SHOULD only touch it with no live
  period in flight (a provisioning-time setting).

### 4.5 Carryover expiry — `leave.carryover-expiry` [DECIDED]

When `carryoverExpiryMonths = N` (non-NULL): at `periodStart + N
months` the untaken carry residue expires. Consumption order is
**FIFO — carry-in burns before the period's own entitlement**:

```text
expired = max(0, Σ period entitlements.carriedOver − takenCarryConsumed)
        where takenCarryConsumed = min(takenToDate, Σ carriedOver)
```

The sweep posts a `LeaveAdjustment` `{amount: −expired, reason:
'carryover-expiry'}` in the period's balance — never an entitlement
rewrite (posted rows are history). Re-runs are idempotent: the posted
adjustment is the durable marker (a second run computes `expired −
alreadyAdjusted`).

**The sweep is the durable posting, not the gate.** Between the
expiry boundary and the sweep's next run the residue still sits in
`entitled` — §4.6's `expiryUnposted` term excludes it from
`available` at evaluation time, so a request can never consume
expired-but-unadjusted carry inside the gap. The adjustment row only
makes permanent what the read path already excluded; the write gate
and the ledger can never disagree.

### 4.6 `allowNegativeBalance` semantics [DECIDED]

```text
available = entitled + adjusted − taken − pending − expiryUnposted
expiryUnposted = (live policy's carryoverExpiryMonths set
                 ∧ today ≥ periodStart + N months)
               ? max(0, residueNow − |posted 'carryover-expiry'|)
               : 0
residueNow = max(0, Σ carriedOver − min(taken, Σ carriedOver))
```

`expiryUnposted` is the §4.5 residue the sweep has not yet posted —
self-converging: it is `0` once the expiry adjustment lands (posted
expiry already lives inside `adjusted`), so the derived value never
drifts once the ledger catches up. With `allowNegativeBalance = false`
a write that would push `available < 0` rejects `422
LEAVE_INSUFFICIENT_BALANCE` — checked at **submit** AND re-checked
inside the **decide** transaction (the balance may have moved
between). With `= true` the balance may go negative; future
entitlements net against the debt naturally. Adjustments honor the
same flag — an overdraw needs the type's flag on, not an admin bypass.

## 5. Units & Day-Counting

### 5.1 Request composition [DECIDED]

- `unit` mirrors the type's unit (§2.2). **Day requests:** `startDate
  ≤ endDate`, `startHalf`/`endHalf` booleans halve the edge days;
  `hours` MUST be NULL. **Hour requests:** single-date only —
  `startDate = endDate`, `hours` the charge (`0 < hours ≤ scheduled
  hours(date)`, 0.25-granularity); `startHalf`/`endHalf` MUST be NULL
  (`VALIDATION_FAILED` on shape errors). Multi-day hour bookings split
  into one request per date — recorded scope-cut.
- `allowHalfDay = false` + either half flag set → `422
  LEAVE_HALF_DAY_NOT_ALLOWED`. On a single-day request both halves
  together count `0.5`, not `0.25` — the flags name edge-halving, not
  quartering.
- `requiresAttachment = true` + no `attachmentFileObjectId` at submit
  → `422 LEAVE_ATTACHMENT_REQUIRED` (§11).

### 5.2 The chargeable-day computation [DECIDED]

The day-unit `amount` is computed from the employee's org placement —
never client-supplied:

```text
chargeable(date) = date ∈ [startDate, endDate]
                 ∧ weeklyPattern(dayOfWeek(date)).hours > 0
                 ∧ date ∉ holidays(employee.holidayCalendarId)
amount = Σ chargeable × 1.0
         − (startHalf ? 0.5 : 0) − (endHalf ? 0.5 : 0)
         (clamped ≥ 0 — a single-day request with both halves = 0.5)
```

- `weeklyPattern`/`hoursPerWeek` come from `Employee.workScheduleId →
  WorkSchedule` (`03` §4): a date is chargeable iff its day-of-week
  pattern entry has `hours > 0`. For hour-unit requests the
  "scheduled hours(date)" the `hours` cap binds is that pattern entry.
- `holidayCalendarId → Holiday` rows subtract chargeable days —
  `calendarId NULL` ⇒ no holiday subtraction.
- **Missing schedule:** `workScheduleId NULL` → `422
  LEAVE_SCHEDULE_MISSING` — counting is impossible without the
  pattern; recorded rather than an invented default.
- **Timezone:** "today", `dayOfWeek`, and the `[startDate, endDate]`
  wall are business dates in the employee's timezone context (`03`
  §10, `02` §8): `WorkSchedule.timezone` → `LegalEntity.timezone` →
  UTC (the fallback chain recorded for schedule-less computing).
- A `ShiftAssignment` dated override does NOT yet exist (V1.1 `03`
  §4) — the day-count reads the `WorkSchedule` pattern alone in V1.

### 5.3 Overlap [DECIDED]

An employee MUST NOT hold two non-terminal requests whose day-
equivalent charge on a shared date sums > `1`:

```text
dayEquivalent(request, date) = day-unit: 1.0 | 0.5 (halved edge day)
                               hour-unit: hours / scheduledHours(date)
overlap ⇔ Σ dayEquivalent(any non-terminal request, date) > 1 for
          any shared chargeable date → 422 LEAVE_OVERLAP
```

Checked at **submit** (drafts may overlap freely — they're working
state). Two same-date half-day requests compose legally (`0.5+0.5`);
two same-date hour requests up to the scheduled hours; a full-day and
anything else → rejected. The invariant is per-date, not per-range.
Implementation ruling (v0.5): "drafts may overlap freely" is read
both ways — drafts are never checked at create AND never counted in
another request's candidate set (`submitted`/`approved` only — a
draft holds no charge claim, so an abandoned draft cannot be a
permanent submit-blocker). Implementation ruling (v0.6): the
comparison runs in HOUR-space on the requesting employee's own
chargeable dates — a day-unit request contributes its day-equivalent
only where the shared date is chargeable for THAT employee (a
holiday or non-working weekday contributes zero, so a day-span and
an hour booking coexist on the employee's holiday); the cap admits
bookings summing to exactly `scheduledHours` (0.25-quantum inputs
compose without fraction drift — exact-fit is legal, not a false
positive).

### 5.4 Period boundary [DECIDED]

A request MUST NOT span a `period` boundary → `422
LEAVE_PERIOD_SPAN`; the employee submits one request per period (the
supported path). The request's `period` = the period containing its
`startDate`; the entire `amount` charges that period's balance.
Boundary-spanning is a recorded V1.1 revisit (§16), not silently
hacked.

## 6. The Ledger Entities — Entitlement, Balance, Request, Adjustment

`03` §6 shapes are canon (`period` typed `date` per §4.1). **Pending
implementation pointer:** `00` D25 binds these rows to the employment
stint (`employment_id`) — decided, build deferred, and generalized by
D26/`adr/0011` without changing the leave ruling; see F-LEAVE-8 (§17).
The follow-up card uses `03` §5's global write-resolution rule rather
than inventing a leave-local variant.

```text
LeaveEntitlement: id, tenant_id, employeeId, leaveTypeId, period,
                  amount, carriedOver, sourcePolicyId
LeaveBalance:     id, tenant_id, employeeId, leaveTypeId, period,
                  entitled, taken, pending, adjusted   -- materialized
LeaveRequest:     id, tenant_id, employeeId, leaveTypeId, startDate,
                  endDate, startHalf?, endHalf?, unit (day|hour),
                  hours?, reason, attachmentFileObjectId?,
                  status (draft|submitted|approved|rejected|cancelled),
                  workflowInstanceId, decidedBy, decidedAt
LeaveAdjustment:  id, tenant_id, employeeId, leaveTypeId, period,
                  amount, reason, actorId, createdAt
```

### 6.1 Per-entity semantics [DECIDED]

- **LeaveEntitlement** — the posted grant ledger: accrual slices,
  front-loads, carry-ins, manual admin grants. `sourcePolicyId` names
  the authoring policy (NULL for manual posts — recorded). Append-only
  (`SELECT, INSERT` — §14): a wrong posting is corrected by a
  `LeaveAdjustment`, never edited.
- **LeaveBalance** — the materialized read model: one row per
  `(tenant_id, employeeId, leaveTypeId, period)` (the unique), created
  lazily by the first touching write (entitlement, adjustment, or
  request submit). Columns move ONLY through the §6.3 write discipline
  — never PATCH.
- **LeaveRequest** — the domain entity: `status` is domain-owned per
  `03` §10 (domain entity profile — `deletedAt`/`purgedAt`/`createdBy`
  ride the visibility layer; `active` does NOT exist). `decidedBy` =
  the deciding **User** id (actor-identity convention, same as
  `actorId`); `decidedAt` the decision instant. `workflowInstanceId`
  binds the approval (§7) — NULL while `draft`, set at submit (a draft
  carries no approval process).
  - **[DECIDED + FINDING F-LEAVE-2]** — canon lacks a materialized
    charge column: `leave_requests.amount numeric(10,2)` SHOULD record
    the computed charge (§5) — computed while `draft`, frozen at
    `submitted` (the charge basis must not re-derive under a
    schedule/calendar edit between submit and decide — the frozen
    amount IS what `pending`/`taken` move). Recorded in §17.
  - **[DECIDED + FINDING F-LEAVE-3]** — `idempotency_key` for the §10/
    `13` §5 replay contract (the `employee_documents` idempotency precedent):
    partial `UNIQUE (tenant_id, idempotency_key)` — same-key replay
    returns the first mint; a foreign-key reuse → `409
    LEAVE_IDEMPOTENCY_CONFLICT`.
  - `reason` free text, required non-empty at submit.
  - `attachmentFileObjectId` — RESTRICT ref to `file_objects` (the
    existence-check precedent — the ref is a link, not a serve; §11).
- **LeaveAdjustment** — the correction ledger (manual adjustments +
  the sweep's `carryover-expiry` rows): `amount` signed non-zero,
  `reason` required (vocabulary convention `manual | correction |
  carryover-expiry` — free text recorded, convention documented),
  `actorId` = the posting user or NULL for system sweeps. Append-only.

### 6.2 The `03` §12 invariant — materialized-column semantics [DECIDED]

`LeaveBalance = entitlements + adjustments − taken` operationalizes
as:

| Column | Materializes | Moves when |
|---|---|---|
| `entitled` | `Σ amount` of the period's entitlement rows | an entitlement posts (`+=`) |
| `adjusted` | `Σ amount` of the period's adjustment rows (signed) | an adjustment posts (`+=`) |
| `taken` | `Σ amount` of `approved` requests in the period | approve (`+=`); cancel approved (`−=`); separation-cancel (`−=`) |
| `pending` | `Σ amount` of `submitted` requests in the period | submit (`+=`); decide (`−=`); cancel submitted (`−=`); stale-pending cancel (`−=`) |

- `available = entitled + adjusted − taken − pending` — **derived,
  never stored**; every writer recomputes it inside the write tx for
  the `allowNegativeBalance` gate (§4.6).
- `taken` charges at APPROVAL — approved leave is spent leave (a
  cancellation of `approved` restores it within the cancellation
  rules, §8).

### 6.3 Write discipline — one transaction, four obligations [DECIDED]

The leave write spine (the `employee-core` §3.2 four-write precedent —
one transaction, all-or-nothing):

```text
domain row (request/adjustment/entitlement) + LeaveBalance columns
+ workflow rows where the transition binds them + OutboxEvent
+ AuditLog  — commit together or not at all.
```

- **Serialization:** the balance row is `SELECT … FOR UPDATE` inside
  the write tx — the row lock serializes every mutation for that
  `(employee, type, period)` (the advisory-lock precedent for rows
  that don't exist yet: insert-or-read on the `(tenant_id,
  employee_id, leave_type_id, period)` unique, race → `ON CONFLICT`
  re-read).
- Every `pending`/`taken`/`entitled`/`adjusted` write re-asserts its
  column's Σ-source inside the tx (the drift a direct UPDATE would
  hide is a defect — the column is a projection, not an input).
- The `consistency.check` sweep gains the §6.4 assertions as READ-ONLY
  findings — it reports residual drift, it never repairs (the sweeps
  that DO write are §13's consumers).

### 6.4 `consistency.check` drift assertions [DECIDED]

New findings inside the EXISTING `consistency.check` consumer (P2-T9 —
no new job type): per `(tenant_id, employeeId, leaveTypeId, period)` —

- `entitled ≠ Σ live entitlements.amount` / `adjusted ≠ Σ
  adjustments.amount` / `taken ≠ Σ approved-requests.amount` /
  `pending ≠ Σ submitted-requests.amount` — materialization drift.
- `entitled + adjusted − taken − pending < 0` on a
  `!allowNegativeBalance` type — overdraw that should never have
  landed.
- `LeaveEntitlement.sourcePolicyId` or `LeaveRequest.leaveTypeId` /
  `attachmentFileObjectId` dangling — reference drift.
- `Employee.status='onLeave'` with no covering approved day-unit
  request today (or `active` with one) — the §8.4 mirror drift.
- A non-terminal `LeaveRequest` whose dates form no chargeable days,
  a `unit` mismatch vs its type, or an `amount` off-quantum —
  write-path bugs surfaced.
- Two `approved`/`submitted` requests violating §5.3's per-date charge
  cap — overlap drift.
- A `workflow_instances` row whose `subjectId` dangles, or a
  `LeaveRequest.workflowInstanceId` pointing at a `cancelled`/
  non-pending instance while the request sits `submitted` —
  approval-binding drift.

Findings throw → `last_error` + retry per the runner's finding channel
(`consistency.check` current behavior).

## 7. The Approval Core — `WorkflowInstance`/`WorkflowTask` (minimal)

Roadmap §2's split: **Phase 3 builds the instance/task rows + LINEAR
manager-approval only; Phase 5 generalizes the full engine on the same
abstraction.** `06` §1's hard constraint — "parallel per-module
approval systems are a review violation" — is the reason the core
ships as generic shapes in `platform/workflows/`, not leave-bespoke
tables.

### 7.1 The minimal shapes [DECIDED]

`03` §7 names these entities in the carried-over list without column
detail — the column detail lands here (the module-spec mandate):

```text
WorkflowInstance: id, tenant_id,
                  type                 -- 'leave.request' now;
                                        -- 'attendance.correction',
                                        -- 'employee.profile-patch'…
                  workflowDefinitionId -- NULL: built-in linear type
                                        -- (Phase-5 graph backfills)
                  subjectType          -- 'leaveRequest'
                  subjectId            -- value ref, no FK
                                        -- (polymorphic — the
                                        -- value-ref precedent,
                                        -- `03` §12)
                  requestedBy          -- userId (nullable — system)
                  status               -- pending | approved |
                                        --   rejected | cancelled
                  createdAt, completedAt

WorkflowTask:     id, tenant_id, workflowInstanceId,
                  sequence             -- int, ordered
                  kind                 -- 'approval'
                  assigneeEmployeeId   -- the ACCOUNTABLE approver
                                        -- (NULL = parked, §7.3)
                  status               -- pending | approved |
                                        --   rejected | skipped |
                                        --   cancelled
                  decidedBy            -- userId — the real actor
                  decidedAt, comment
                  createdAt
```

- `subjectType`/`subjectId` are the generic binding — the same row
  shape later binds `AttendanceCorrection`, `Termination`
  (`03` §5/§6 `workflowInstanceId` columns), expenses. A request binds
  BY VALUE — no cross-domain FK (`03` §12's exception class; the
  instance is independently-owned history).
- `UNIQUE (tenant_id, subjectType, subjectId) WHERE status='pending'`
  — one live approval process per subject (§14).
- **Status derivation:** instance `pending` while any task `pending`;
  a task `rejected` → instance `rejected` (terminal — linear approval
  has no rework path in V1: re-request = new request); all tasks
  `approved` → `approved`; requester/admin cancel → `cancelled` with
  remaining tasks `cancelled`.
- **The subject registry [DECIDED — P3-T4]:** "the generic binding"
  above is made concrete as a **subject registry** on the shared
  engine — one code-level binding per `subjectType` naming its
  `subjectType`/`type` pair plus the three authority facts the core
  needs: `overridePermission` (§7.3 path 3 + the parked-pool bound),
  `delegationScope` (§7.3 path 2's coverage read), `readPermission`
  (§10.1's inspection axis); and two in-tx resolvers:
  `resolveSubjectEmployeeId` (who the subject belongs to — the
  override/park/read bound) + `resolveAssigneeEmployeeId` (the §7.3
  accountable-approver candidate). The core carries NO subject
  vocabulary — every domain that mints approvals registers its own
  binding (leave registers `leaveRequest`/`leave.request`/
  `leave:approve`/`leaveApprovals`/`leave:read` in T5); `06` §1's
  test is grep-level. Registration rides the
  `OutboxService.registerHandler` precedent — code-level bindings,
  never configuration. Implementation ruling (v0.8): a THIRD
  resolver lands in T7 — `resolveSubjectSummary(tx, subjectId)`
  answers the §10.2 inbox's subject payload (the leave-request
  projection `{id, employee:{id,name}, leaveType:{code,name,color},
  startDate,endDate,unit,amount,reason,attachmentStatus}`); the core
  composes §7.3's decideable set, the binding renders the subject —
  the `/approvals` row never joins leave tables (a per-type join in
  the BFF is the exact defect the registry exists to prevent).

### 7.2 The Phase-5 boundary — explicitly NOT built [DECIDED]

Phase 3 mints **exactly one** `WorkflowTask` per instance
(`sequence=1, kind='approval'`) — the linear manager step. The SHAPE
carries the ordering; the mint doesn't build chains.

| Phase-3 core (built) | Phase-5 generalization (NOT built here) |
|---|---|
| `WorkflowInstance`/`WorkflowTask` rows + statuses | `WorkflowDefinition`/`Version`/`Node`/`Transition` graph (`03` §7) |
| Code-fixed linear step minted per `type` | trigger→condition→action evaluation, multi-step chains |
| Approver resolution via manager + `resolveCoverage` | SLA/`timeout`/`escalate` nodes (`06` §1), reminder sweeps |
| `pending/approved/rejected/cancelled` derivation | `update field`/`create task`/`notification` node kinds |
| `workflowDefinitionId = NULL` (built-in) | definition rows minted per built-in, `workflowDefinitionId` backfilled — same instance/task rows, a data migration not a shape change |

When in doubt Phase 3 under-specifies: every column above is one the
full engine needs anyway; nothing the full engine needs is left out of
the SHAPE (definitions produce instances, nodes produce tasks — the
generalization is upstream).

### 7.3 Approver resolution [DECIDED]

- `assigneeEmployeeId` = the requester's `Employee.managerId` (the
  denormalized mirror — `employee-core` §4.4's chain is the authority)
  when it resolves to a live employee (`deletedAt IS NULL`,
  `status ≠ separated`). Not resolvable → `assigneeEmployeeId NULL`:
  the task parks, visible on `GET /approvals` to `leave:approve`
  holders **whose `leave:approve` scope covers the request's
  employee** — the pool filters on the same bound as the decide path;
  a bounded holder never learns of parked work outside it
  (existence-disclosure posture, not an unfiltered pool). A parked
  task is a valid pending state, not an error.
- **Delegation resolves at decide/list time, never at mint** — the
  task names the accountable approver; `resolveCoverage(assignee,
  'leaveApprovals', today)` (`employee-core` §6, P2-T8) answers who
  may act-for today. A delegation created AFTER mint still covers —
  retargeting writes are never needed and coverage expiry naturally
  removes acting power.
- **Decide authorization (three paths):** actor's linked employee =
  `assigneeEmployeeId` · OR ∈ `resolveCoverage(assignee)` (delegate
  acts-as; `decidedBy` records the REAL user and the audit payload
  carries `decidedAsDelegateOf: assigneeEmployeeId`) · OR `leave:approve`
  scope-covering the request's employee (admin override — audit
  `override: true`).
- `comment` REQUIRED on reject (`422 VALIDATION_FAILED` without),
  optional on approve.

### 7.4 What the core does NOT do in Phase 3 [DECIDED]

No conditions/actions/SLA/escalation · no auto-approve rules · no
multi-approver chains · no reminder sweeps · no visual designer
(`12` premium anyway) · no approval-gated ESS profile PATCH consumer —
the `subjectType` binding supports it (employee-core §10's Phase-3
note) and it MAY land as a stretch card, but the leave consumer is the
core's proving ground, not a second mandate.

## 8. LeaveRequest Lifecycle & the `onLeave` Seam

### 8.1 State machine [DECIDED]

```text
draft → submitted → approved | rejected
draft → cancelled;  submitted → cancelled;  approved → cancelled
```

| Transition | Actor | Preconditions | Same-tx writes |
|---|---|---|---|
| create `draft` | self / `leave:write`-covered admin | type live+active; date/shape valid (`VALIDATION_FAILED`); `hours`/halves per §5 | request row + audit `leave.request.created` |
| `draft → submitted` (or direct submit) | same | §5.2 amount > 0; eligibility (§3.3 → `LEAVE_NOT_ELIGIBLE`); overlap (§5.3); attachment (`LEAVE_ATTACHMENT_REQUIRED`); period (§5.4); balance gate (§4.6) | `status` + `pending += amount` + mint `WorkflowInstance`+task (§7) + outbox `leave.requested` + audit `leave.request.submitted` |
| `submitted → approved` | assignee / delegate / `leave:approve` (§7.3) | task `pending`; balance re-checked in-tx (`LEAVE_INSUFFICIENT_BALANCE`) | task + instance `approved` + `status` + `decidedBy/decidedAt` + `pending −=`, `taken +=` + onLeave edge (§8.4) + outbox `leave.approved` + audit `workflow.task.decided` + `leave.request.approved` |
| `submitted → rejected` | same | task `pending`; `comment` required | task + instance `rejected` + `status` + `decidedBy/decidedAt` + `pending −=` + outbox `leave.rejected` + audits |
| `draft|submitted → cancelled` | self / `leave:write` | owner or covered admin; `reason` on admin cancel | `status` + `pending −=` + instance `cancelled` (both when submitted only — a draft carries neither) + outbox `leave.cancelled` + audit |
| `approved → cancelled` | self (until `endDate`) / `leave:write` (any) | — | `status` + `taken −=` + instance `cancelled` + onLeave re-eval (§8.4) + outbox `leave.cancelled` + audit |

- **Terminal states:** `approved|rejected|cancelled` — a rejected or
  cancelled request is immutable history; a change = cancel + a NEW
  request (the log is the truth — `employee-core` §3.1 posture).
- **Edit posture:** `draft` fields editable by the owner (amount
  recomputes per §5.2); `submitted`+ are immutable — cancel and
  resubmit.
- `DELETE` on the ESS route = `→ cancelled` uniformly (drafts land
  `cancelled` too — history, not deletion).
- **Transition-conflict status [DECIDED, P3-T5]:** an illegal
  transition (decide on `draft`, submit twice, cancel on a terminal
  state) answers `409 LEAVE_REQUEST_STATE_INVALID` — a state conflict
  like `WORKFLOW_INSTANCE_PENDING`, not a `422` shape failure.
- **Direct-submit audit shape [DECIDED, P3-T5]:** a create whose
  `submit: true` lands BOTH `leave.request.created` AND
  `leave.request.submitted` on the request row inside the same tx —
  each transition's audit names the transition it records.
- **Draft-edit surface [DECIDED, P3-T5]:** the owner-editable draft
  PATCH is the ESS surface's own endpoint (`13` §1 rows) and rides
  P3-T7 — the admin REST ships create/submit/cancel/decision only.
- **Submit serialization + live-type recheck [P3-T5 review]:** the
  submit leg takes the employee row (`FOR NO KEY UPDATE`) before
  computing charge/overlap so two concurrent submits on one employee
  serialize through it, and re-reads the TYPE inside that lock — a
  `unit`/`allowHalfDay` mutation applied after the draft was filed
  gates the submit against the live shape, not the create-time one.
- **One lock order across the write spine [P3-T5 review]:** every
  leg's FIRST acquisition of each resource class follows the same
  sequence — **employee → type → request → balance → workflow →
  audit**. The entry paths (create/submit/cancel/decide/separation)
  lock the employee row up front (the §8.4 onLeave edge writes it
  post-balance, so it must already be held), and a direct-submit's
  `leave.request.created` audit defers to after the balance lock so
  no path ever holds the tenant audit lock before the balance lock.
  Two honest nuances: the deferred creation audit legitimately
  lands BETWEEN balance and `core.mint` (the mint's own audits
  re-enter an already-held lock), and the §8.3 consumer iterates
  per request while holding the tx-wide audit lock — safe because
  employee-first ordering means no competitor can hold a later-class
  lock while the consumer waits (its only unsatisfied wait is on
  rows no one may hold without the employee lock it already owns).
- **Decide disclosure + keyed replay [P3-T5 review]:** a decide call
  from a principal with no §7.3 path (and no read axis) answers
  `404 LEAVE_REQUEST_NOT_FOUND` — existence never leaks through the
  state error; a retry carrying the SAME `Idempotency-Key` replays
  through the bound task BEFORE the state gate, so a decided
  request's duplicate answers the recorded state — never
  `409 STATE_INVALID`, never a second ledger or audit write. The key
  alone is NOT the credential — a client-chosen value is guessable,
  so the replay answers only to the ORIGINAL decider
  (`task.decidedBy`) or a §9.2-authorized reader. On the request-bound
  route anyone else gets the same 404. On the task-bound route the key
  confers nothing, so an unauthorized keyed replay falls through to the
  ordinary contract gates; because a replay-hit necessarily means the
  addressed task is already decided, that denial is
  `409 APPROVAL_TASK_STATE`.

### 8.2 Actors summarized

- **Self** (linked-`userId` axis): create/submit/cancel own requests —
  no `leave:*` key, the §9 self column.
- **Assignee/delegate:** decide — task-assignment authority (§7.3),
  independent of permission keys.
- **`leave:approve`** holders: override-decide (audited `override:
  true`) + parked-task pool.
- **`leave:write`** holders: file/cancel for other employees within
  scope (admin-filed requests mint the instance the same way — the
  manager still decides; `leave:write` filing is clerical, not a
  decision bypass).

### 8.3 Separation interaction [DECIDED]

Leave subscribes `employee.resigned`/`employee.terminated` on the
outbox dispatcher (`OutboxService.registerHandler`, P2-T6's
in-process consumer seam — the `05` §4 event mechanism, never a table
read): an in-flight separation cancels the employee's open requests —
`draft`/`submitted`/`approved` → `cancelled` with `reason 'separation'`
inside the consumer's tx, riding the §8.1 cancel spine (balance
restore + instance cancel + audit + outbox) per request. Employee
`deletedAt` (admin archive) does NOT cascade — archived employees'
leave stays history (recorded). Implementation ruling (v0.5): the
system-ness propagates INTO `core.cancel` — the workflow-side
`workflow.instance.cancelled` audit stamps `actorType 'system'`
(no `actorId`, `cancelledBy` null) under an opts flag, so the
consumer never leaves a synthetic-zero-uuid "user" row.
Implementation ruling (v0.6): the event is a CAUSE, not a narrative
— `employee-core` emits `historical: true` on backfill writes
(`writeHistoricalEmployment`'s recorded-past rows) and the consumer
skips them (a narration of a past separation must not cancel a live
employee's claims); a PENDING separation that applies at its
effective date re-emits the same type from
`applyPendingLifecycleEvents`, so requests filed inside the notice
window cascade identically — and that re-emission carries
recordEvent's full payload contract (`employmentId` + the resolved
`reportsReassigned` post-apply), so subscribers can't tell the two
emissions apart. Each open request is row-locked and re-read inside
the consumer tx before cancelling — a request decided or cancelled
mid-flight never gets a second spine pass.

### 8.4 The `Employee.status = onLeave` mechanism [DECIDED]

`employee-core` §2.1 hands the `active ↔ onLeave` edge to this module.
The mechanism is **edge writes in the causal transaction + a daily
reconciler**:

- **Approve-time:** a day-unit request covering **today** (in the
  employee's timezone, §5.2) flips `active → onLeave` in the decide tx
  — iff the employee is currently `active`.
- **Cancel-time:** the covering approved request's cancellation
  re-evaluates — `onLeave → active` iff no other approved day-unit
  request covers today.
- **`leave.presence` sweep (daily, §13):** recomputes the whole
  onLeave set from `approved` day-unit coverage and writes the
  transitions idempotently — start/end edges, backdated approvals,
  mid-leave cancellations, restored states all converge here. The
  sweep FIXES drift it recomputes; `consistency.check` independently
  ASSERTS it (§6.4 — the fix/report split).
- **Guards:** the writer touches `active ↔ onLeave` ONLY — a
  `suspended`/`separated` employee never moves (suspension dominates;
  a reinstated employee picks up `onLeave` at the next sweep).
  **Hour-unit requests never flip status** — a 2-hour absence is not
  an on-leave day (recorded posture; a ≥half-day-hour threshold is the
  V1.1 revisit, §16).
- The write rides a narrow dedicated seam on the shared employee
  repository — `active ↔ onLeave` transitions only, never the
  lifecycle writer (`employee-core` §3's event machinery stays the
  only path to `suspended`/`separated`).
- Sweep-driven flips emit `leave.onleave.started`/`leave.onleave.ended`
  outbox events (attendance/reporting consumers); the causal
  `leave.approved`/`leave.cancelled` payloads carry
  `onLeaveApplied: true` when the edge fired in-tx.

## 9. Permissions, Scopes & the Default Grants

### 9.1 Keys [DECIDED]

`leave:read` · `leave:write` · `leave:approve` · `leave:archive` ·
`leave:restore` · `leave:purge` · `leave:hard-delete` — seeded via the
`seed refresh` path (P1-T6 precedent); `tenant-admin` holds all.
`manager` keeps `{team:read, org:read}` — the §8.3 manager row: team
leave surfaces ride `team:read` scope, approver authority is task
assignment — no `leave:*` keys needed.

- `leave:read` — admin read of types/policies/balances/requests within
  scope bounds.
- `leave:write` — types/policies/entitlements/adjustments admin +
  filing requests for covered employees.
- `leave:approve` — the override-decide privilege + parked-task pool
  (§7.3) — distinct from being the assigned approver (assignment needs
  no key).
- `leave:archive|restore|purge|hard-delete` — §10 lifecycle ops,
  mounted on `LeaveType` in V1 (§14's posture table).

### 9.2 The §8.3-style matrix row [DECIDED]

Leave data is **own-record data**, not a field group — the self axis
reads it by right; manager/admin reads ride scope coverage:

| Surface | tenant-admin | manager (subtree) | self (linked) |
|---|---|---|---|
| Types/policies config (`/leave/types`, `/leave/policies`) | `leave:read`/`leave:write` | — | read-own-eligible via `GET /leave/balances` (§10) |
| Balances/entitlements/adjustments | `leave:read` (`leave:write` posts) | `team:read` → `/team/balances` | own rows via `GET /leave/balances` |
| Requests | `leave:read`/`leave:write` + `leave:approve` override | decide when assigned; `team:read` → `/team/calendar` presence view | own list/detail, submit, cancel |
| Approvals | parked pool + override via `leave:approve` | assigned tasks (assignment IS the authority) | — (own requests aren't own approvals) |

- `leave:read`/`leave:write`/`leave:approve` intersect `scope_*`
  bounds identically to other keys (the `ScopeResolver` algebra —
  bounded grants cover bound employees only).
- Group keys never enter leave — no field group applies (`03` §9's
  five groups don't cover leave rows); a `leave:read`-denied principal
  still self-serves their own rows (the axes are independent).
- **Request-detail axes [P3-T5 review]:** `GET /leave/requests/:id`
  and the §11 attachment descriptor answer to exactly three callers —
  a `leave:read`-covered admin, the request's own employee, or a
  principal decideable on the bound pending task (§7.3's three paths,
  evaluated read-only). The matrix grants `team:read` only the
  `/team/calendar` PRESENCE view — it never opens request detail or
  attachments (a manager decides because the task assigned them, not
  because `team:read` reaches the row).

## 10. API & ESS Surface

### 10.1 Platform REST (admin — `02` §10 conventions)

```text
GET/POST /leave/types · GET/PATCH /leave/types/:id
  + /:id/{archive,restore,purge,unpurge} + DELETE (§10 lifecycle)
GET/POST /leave/policies · GET/PATCH /leave/policies/:id
  (PATCH closes the window only — a criteria change is a POST: §3.1)
GET/POST /leave/entitlements?employeeId&period&leaveTypeId
  (manual grant posting — sourcePolicyId optional)
GET /leave/balances?employeeId&period
GET/POST /leave/adjustments?employeeId&period
GET /leave/requests?employeeId&status&period · GET /leave/requests/:id
  + POST /leave/requests (admin-filed, `submit: true` = direct submit)
  + /:id/submit + /:id/cancel + /:id/decision
  (the leave:approve override alias)
POST /leave/requests/attachments (§11 upload — the shared engine)
  + POST /leave/requests/:id/attachment/download (signed issue)
GET /workflow/instances/:id (+ tasks — read-only inspection)
```

Route shape follows the module-prefix precedent (`/org/legal-entities`,
`/scope-groups`); the BFF keeps `13` §1's `/bff/v1/leave/*` verbatim —
the two namespaces never collide.

The policy editor's employment-type criterion is a lookup-backed
multi-select over `SYS_EMPLOYMENT_TYPE`, populated through the shared
Lookup Data runtime/resolution contract. Platform writes accept the UUID
array only; the comma-separated free-text input does not exist in the
final contract. Existing stored criteria render current labels while
retaining the stable UUIDs.

Conventions: canon envelope + cursor + `Idempotency-Key` + request IDs
(`02` §10); keys per §9 enforced server-side on every route
(`07` §2).

### 10.2 ESS surface (`13` §1 — canon rows verbatim; behavior is this spec's)

| `13` §1 row | Server semantics [DECIDED] |
|---|---|
| `GET /bff/v1/leave/balances` | Caller-linked employee's balances — one entry per **live, eligible** type (§3.3), zero-materialized rows included so eligible types without a balance row remain requestable; each entry carries `{type: {id, code, name, color, unit, requiresAttachment, allowHalfDay}, period, entitled, adjusted, taken, pending, available}`. `?period=` optional (default = current); ineligible types excluded by posture (not authorization — you simply can't request what you're not eligible for). |
| `GET /bff/v1/leave/requests` | Own requests, cursor-paginated (`?status=`, `?period=`); another employee's data unreachable by construction (the self axis binds `employeeId` server-side). |
| `POST /bff/v1/leave/requests` | Create draft or submit in one call (`status` field, default `submitted`); §5/§8.1 gates with the named error codes; `Idempotency-Key` honored (F-LEAVE-3 — first-mint replay). |
| `GET /bff/v1/leave/requests/{id}` | Own request detail + the bound instance's task status + attachment descriptor; another employee's id → 404. |
| `DELETE /bff/v1/leave/requests/{id}` | Self-cancel → `cancelled` per §8.1 (draft/submitted/approved-per-window); 404 foreign. |
| `PATCH /bff/v1/leave/requests/{id}` | §8.1's owner-editable draft edit — the route shape the canon rows don't name (the deferral note below assigns it here; `13` §1 amended in v0.6). Editable set = the create-shape fields (`leaveTypeId`/`startDate`/`endDate`/`startHalf`/`endHalf`/`hours`/`reason`/`attachmentFileObjectId`); a non-draft row → `409 LEAVE_REQUEST_STATE_INVALID`; `amount` never carries (F-LEAVE-2 freezes at submit); `status` never flips (submit stays the transition). Nullable fields take explicit `null` as the clear — `hours: null` in particular is REQUIRED for an hour→day `leaveTypeId` switch (a stored hours value can't ride a day-unit merge; an hourly type still rejects the cleared shape). Owner-only — a foreign id 404s; the claiming checks (overlap, schedule, balance, eligibility) re-run at submit, the moment they bind — drafts claim nothing (§5.3). |
| `POST /bff/v1/leave/requests/{id}/submit` | The saved draft's promote transition — the route shape §1's rows don't name either (same deferral note as the PATCH; `13` §1 amended in v0.7). `status:"submitted"` on create covers create-and-submit; this row covers submit-later — without it an ESS-saved draft is unsubmittable. §8.1's submit gates verbatim (non-draft → `409 LEAVE_REQUEST_STATE_INVALID`, reason-required, the claiming checks bind NOW). Owner-only — a foreign id 404s. |
| `GET /bff/v1/approvals` | Pending `WorkflowTask`s the caller may act on — assignee, or ∈ `resolveCoverage(assignee,'leaveApprovals')`, or `leave:approve` scope-covering the subject employee (the parked NULL-assignee pool answers under the same bound — §7.3). Each row carries the task + the resolved subject (`leaveRequest` → `{id, employee:{id,name}, leaveType:{code,name,color}, startDate,endDate,unit,amount,reason,attachmentStatus}`) — subjects resolve through the `subjectType` registry, never a per-type join in the BFF. |
| `POST /bff/v1/approvals/{id}/decision` | `{decision: 'approved'|'rejected', comment?}` — §7.3 authorization + §8.1 decide spine; reject requires `comment`; a decided task → `409 APPROVAL_TASK_STATE`; replayed decision key → the recorded outcome (F-LEAVE-3). |

`capabilities.modules.leave` + `capabilities.modules.approvals` flip
to `true` in P3-T7 — the flags are read by the ESS surface's
capability row, so they land with the consumer that reads them, not
the domain write paths (P3-T5). Same deferral for the owner-editable
draft PATCH — the §8.1 edit posture lives on the ESS route.
| `GET /bff/v1/team/calendar` | `team:read` subtree's `approved` day+hour leave in `?from&to` — `{employeeId, name, dates[], leaveType:{code,name,color}, unit}` entries for availability planning; non-holder 403 (the P2-T11 recorded posture). |
| `GET /bff/v1/team/balances` | `team:read` subtree balance rows (same shape as the self response) — manager capacity planning; scope-bound, never outside the subtree. |

- **`capabilities` (`13` §3):** `modules.leave` + `modules.approvals`
  flip `true` when these routes ship; `modules.notifications` flips
  with §12's in-app surface. Honest advertisement — no premature
  `true` (the P2-T11 contract).
- **Error vocabulary:** `VALIDATION_FAILED` (per-field details) ·
  `LEAVE_REQUEST_NOT_FOUND` · `LEAVE_NOT_ELIGIBLE` ·
  `LEAVE_INSUFFICIENT_BALANCE` · `LEAVE_OVERLAP` ·
  `LEAVE_PERIOD_SPAN` · `LEAVE_SCHEDULE_MISSING` ·
  `LEAVE_HALF_DAY_NOT_ALLOWED` · `LEAVE_ATTACHMENT_REQUIRED` ·
  `LEAVE_REQUEST_STATE_INVALID` · `LEAVE_UNIT_MISMATCH` (fallback
  posture only) · `LEAVE_TYPE_CODE_IN_USE` · `LEAVE_POLICY_OVERLAP` ·
  `APPROVAL_NOT_ASSIGNED` · `APPROVAL_TASK_STATE` ·
  `LEAVE_IDEMPOTENCY_CONFLICT` · `PERMISSION_DENIED`.
- Implementation ruling (v0.8 — P3-T7): **the task-bound decide's
  disclosure posture differs from the request-bound one's.** On
  `/:id/decision` (request-bound) §9.2's gate answers unauthorized
  callers 404 — the request's existence is the secret. On
  `/approvals/{id}/decision` the caller addresses a TASK (the inbox
  row's identifier), so the core's §7.3 authority check IS the
  answer: unauthorized decide → `403 APPROVAL_NOT_ASSIGNED`, decided
  task → `409 APPROVAL_TASK_STATE` (`already-decided`), a task id
  that doesn't exist or whose subject isn't `leaveRequest` → 404.
  The decide leg still runs the keyed-replay lookup, the request-
  state check, and the balance re-check inside the one tx.
- Implementation ruling (v0.8): the inbox composes §7.3's three axes
  on the CORE as `listDecideableTasks(actor)` — assignee ∪
  delegate-covered-delegator tasks (the `resolveCoverage` read
  inverted per registered `delegationScope`) ∪ the
  `overridePermission`-covered set enumerated over ALL pending tasks
  (the parked NULL-assignee pool lands inside by construction — it is
  the only axis a parked task ever surfaces on); deduped on task id,
  oldest-first, subjects rendered by the binding's
  `resolveSubjectSummary` (§7.1). Rows whose subject type is
  unregistered or whose subject doesn't resolve drop silently —
  existence-disclosure, the same posture every other axis applies.

## 11. Attachments & the FileObject Flow

- `attachmentFileObjectId` references a `file_objects` row —
  existence-validated at create/update (the P2-T8 recorded posture: a
  link, not a serve — pipeline state deliberately unchecked at write).
- **Upload:** the leave routes mount the shared upload engine
  (`documentUploadModule()` — the P2-T11 extraction — same multer
  engine, same MIME/size gates, same `uploaded → scanning → clean |
  quarantined` pipeline per `07` §5/`employee-core` §5.1). ESS may
  submit a request whose attachment is still `scanning`; the
  `requiresAttachment` gate is **presence of the ref at submit**, not
  scan completion. Implementation ruling (v0.6): "same MIME/size
  gates" means the import path enforces them too —
  `stageImportFile` (the raw `file_objects` mount the request ref
  lands on) runs `evaluateUploadGate(declared, detected, allowlist)`
  under an opt flag the leave upload passes; a mismatched or
  disallowed MIME rejects at mount (`documentMimeMismatch` /
  `documentTypeNotAllowed`), never staging past the allowlist.
- **Attachment provenance [P3-T5 review]:** `attachmentFileObjectId`
  must name a file the FILER uploaded (`file_objects.uploadedBy` =
  the caller's `userId`) — an id learned from another surface (a
  document listing, another request) is not attachable; a foreign
  ref answers `422 LEAVE_INACTIVE_REFERENCE` on the field.
- **Serving:** the approver/owner/`leave:read`-covered reader gets a
  signed descriptor — issue-time `status='clean'` checked (never serve
  non-clean); issuance audited (`leave.request.attachment-issued`).
  Implementation ruling (v0.5): "the approver" = §7.3's three decide
  paths evaluated read-only on the request's bound PENDING task —
  assignee, `leaveApprovals` delegate of the assignee, or a
  `leave:approve` bound covering the subject employee. The axis rides
  the decision window: a draft (no instance) or a decided request
  (no pending task) has no approver to name.
  A `quarantined` attachment renders "unavailable — quarantined" to
  approvers; the request remains decidable (the link exists — the
  approver's call) and the `07` §8 quarantine purge still applies.
- **NOT an `EmployeeDocument`:** a request attachment lives on the
  request, not in the employee's document list (separate store point —
  recorded so no conflation; `POST /documents`'s
  `employeeSubmittable` flow is for documents, not request
  attachments).

## 12. Domain Events, Notifications & Audit

### 12.1 Outbox types (same-transaction, `03` §8/D14) [DECIDED]

```text
leave.requested            {requestId, employeeId, leaveTypeId, period,
                            amount, unit, startDate, endDate,
                            taskId, assigneeEmployeeId, actorId,
                            tenant_id}
leave.approved             + decidedBy, onLeaveApplied
leave.rejected             + decidedBy
leave.cancelled            + cancelledBy, reason, system
leave.adjusted             {adjustmentId, employeeId, leaveTypeId,
                            period, amount, reason, actorId, tenant_id}
leave.entitlement.posted   {entitlementId, employeeId, leaveTypeId,
                            period, amount, carriedOver,
                            sourcePolicyId, tenant_id}
leave.onleave.started / leave.onleave.ended
                           {employeeId, requestId?, date, tenant_id}
```

Payloads are self-describing (F14 — `tenant_id` + actor + the ids
consumers need, the `employee.*` convention). `06` §2's consumers:
notifications derive; metering counts employees not leave (`14` §4);
Phase-5 workflow triggers subscribe; the `05` §4 Leave→Payroll/
Leave→Attendance pipelines consume `leave.approved`/`leave.cancelled`
later (the stubs are these events + the §6 read interfaces — `09` §5's
"stubbed" recorded).

### 12.2 Notification derivation (`06` §4) [DECIDED]

Phase 3 lands the **in-app channel** — `Notification` +
`NotificationPreference` + `NotificationTemplate` rows (`03` §8) +
`GET /bff/v1/notifications` + `POST …/{id}/read` (`13` §1 — canon
rows; approvers can't act on work they can't see). Email/push ride
`06` §5's `EmailProvider`/`NotificationProvider` seam when they land —
`channel`/`deliveryStatus` columns already model them; no Phase-3
email provider (D8 stays open for push; a mailer is a later card).

`leave.cancelled.system` is trusted producer metadata: the leave write
spine sets it when a system-driven cancellation (for example the §8.3
separation consumer) rides the cancel path. Clients never supply it —
the outbox is server-internal, so producer-only population is
axiomatic rather than a request-validation rule. Consumers MUST treat
it, alongside `cancelledBy` and `reason`, as the authoritative
self/admin/system split when deriving recipients or rendering cause;
a consumer must not infer system-ness by guessing at actor ids.

| Outbox event | Notification rows | Category |
|---|---|---|
| `leave.requested` | assignee's user + each covering delegate's user | `approval` |
| `leave.approved` / `leave.rejected` | the requester's user | `leave` |
| `leave.cancelled` (self/admin) | the assignee's user (decided work undone) / requester (admin-cancelled) | `leave` |
| `document.expiring` (existing) | the owning employee's user | `documents` |

The `documents` category name is a [DECIDED] addition — `03` §8's
category list is open (`| …`); the leave/approval/security names are
canon-verbatim. `NotificationTemplate` keys = the outbox type names
(the `leave.approved`/`invite.sent` canon convention); `Notification`
`type` = the event type; suppression rides `NotificationPreference`
(category-channel matrix — `security` stays unsuppressible). The
derivation is an outbox consumer (in-process `registerHandler`), not a
poll.

### 12.3 Audit posture [DECIDED]

- Every state write lands a same-tx `AuditLog` row (`03` §8, `07` §7 —
  "leave approvals" is named audit content): actions `leave.type.*`,
  `leave.policy.*`, `leave.entitlement.posted`,
  `leave.request.{created,submitted,approved,rejected,cancelled}`,
  `leave.adjustment.created`, `workflow.task.decided` (decisions audit
  on BOTH the task row and the request row — each entity's trail is
  its own), lifecycle actions on LeaveType per §10.
- Sweep-originated writes record `actorType 'system'` (the
  `file.quarantine-purged` precedent); delegate decisions record the
  real `decidedBy` + `decidedAsDelegateOf`; admin overrides carry
  `override: true`.
- Balance deltas land inside the causal row's audit payload
  (`newValues.balanceDelta`) — one audit row per write; the balance
  row itself is not separately audited (its movement IS the causal
  row's payload).
- No encrypted fields exist in this module — no redaction applies
  (`07` §4 posture unchanged).

## 13. Jobs & Sweeps

All consumers ride the P2-T9 runner — `{type → handler}` registry,
`tenant_id`-payload re-establishment at claim, `attempts`/backoff/
`last_error`, `onExhausted` hooks (`adr/0007` cond 11 — the contract
is live; this module adds rows to `SWEEP_DEFS` and handlers to the
registry, never bespoke runners):

| Job type | Cadence | Work (one tx per employee-type-period unless noted) |
|---|---|---|
| `leave.accrual` | daily | §4.2 delta-posting — recompute due-to-date, post the delta `LeaveEntitlement`; emits `leave.entitlement.posted`. |
| `leave.carryover` | daily (acts at the boundary) | §4.4 rollover — open new-period balances, post carry entitlements, cancel stale-pending requests. |
| `leave.carryover-expiry` | daily | §4.5 — post `−expired` `LeaveAdjustment` rows for expiring carry residue (daily like its siblings — the gap the durable posting must close is days, not weeks). |
| `leave.presence` | daily | §8.4 — converge `Employee.status ↔ onLeave` from approved day-unit coverage; emits `leave.onleave.*`. |

- `consistency.check` gains §6.4's assertions (same consumer — the
  drift checks plug in, no new job type).
- The `employee.resigned`/`employee.terminated` consumer (§8.3) is an
  outbox handler, not a sweep — registered at module init.
- Failure posture per the runner contract: per-item failures land
  `last_error` + retry the still-due set; a malformed payload `tenant_id`
  fails closed.

## 14. Migration-Shaping Notes

- New tenant-scoped tables: `leave_types`, `leave_policies`,
  `leave_entitlements`, `leave_balances`, `leave_requests`,
  `leave_adjustments` (the `03` §6 set + F-LEAVE amendments) ·
  `workflow_instances`, `workflow_tasks` (`platform/` domain — §7) ·
  `notifications`, `notification_preferences`,
  `notification_templates` (`03` §8 — §12.2). All `(tenant_id, id)`
  PKs, RLS+`FORCE`, `policy-coverage.json` enumeration — the `adr/0007`
  canon.
- **FK postures [DECIDED]:** employee references (`employeeId` on
  entitlements/balances/requests/adjustments) → composite `CASCADE`
  (valueless-without-parent children — the `addresses`/rowset
  precedent; erasure + employee hard-delete take the ledger with the
  row). Type/policy references → `RESTRICT` (`leave_type_id` on
  policies/entitlements/balances/requests/adjustments;
  `source_policy_id` on entitlements) — shared config is never
  disposable; `LeaveType` hard-delete gates on zero references per
  §10. `workflow_tasks.workflow_instance_id` → `CASCADE` (tasks die
  with their instance). `leave_requests.workflow_instance_id` →
  composite `RESTRICT` FK — a real reference to the
  independently-owned history row (same schema, same tenant — the
  `Employee↔User` exception class, `03` §12).
  `workflow_instances.subjectId` → value ref, no FK (polymorphic).
- **Grant postures [DECIDED]:** `leave_entitlements` +
  `leave_adjustments` `SELECT, INSERT` (append-only —
  `grantExceptions` recorded, the comp/`LifecycleEvent` precedent);
  `leave_policies` `SELECT, INSERT` + `UPDATE(effective_to)` (versioning
  by closure — §3.1); `leave_requests`/`leave_balances`/
  `workflow_instances`/`workflow_tasks`/`notifications`
  `SELECT, INSERT, UPDATE` (status/visibility transitions only);
  `leave_types`/`notification_templates`/`notification_preferences`
  standard DML.
- **Uniques [DECIDED]:** `leave_types (tenant_id, code_normalized)` —
  reserved forever (§2.1 — NOT partial); `leave_balances (tenant_id,
  employee_id, leave_type_id, period)`; `workflow_instances
  (tenant_id, subject_type, subject_id) WHERE status='pending'`
  (partial — §7.1's one-live-process rule); `leave_requests
  (tenant_id, idempotency_key)` partial (F-LEAVE-3); `leave_policies`
  window non-overlap is app-enforced under a per-type advisory lock
  (the delegation/compensation precedent — no clean exclusion
  constraint); `notification_templates (tenant_id, key, channel,
  locale)` (canon).
- §10 visibility layer on every table; `active` ONLY on `leave_types`
  (the sole reference entity — policy/request/balance domain state is
  windows/status/derived, never `active`). Leave types are
  behavior-bearing reference entities and remain outside D27 Lookup
  Data.
- Employment-type eligibility is configuration inside JSONB, so the
  bounded pre-first-release Lookup Data cutover changes the canonical
  value grammar without a data migration, dual format, or legacy reader.
  Disposable development/test databases reset under `14` §3; after the
  first tagged baseline any further grammar change follows normal
  expand-contract/versioning rules.

## 15. Cross-Cutting Rules

- **Audit**: every state write lands a same-tx `AuditLog` row
  (`03` §8); §12.3's vocabulary + attribution rules.
- **Consistency job**: §6.4 assertions ride the existing
  `consistency.check` consumer — findings → `last_error`, never
  silent.
- **Erasure**: leave rows are tenant-scoped — cond-12 scoped
  erasure/export covers them; the employee-scoped purge seam
  (`purgeEmployeeData`) extends to the employee-keyed leave tables
  (the CASCADE posture is the shred path).
- **Seeds/fixtures**: fictional only (`00` §3, `08` §9) — demo leave
  types/policies/requests are invented.
- **Metering**: no new metric — `leave.*` events are pipeline fuel,
  not billing inputs (`14` §4 counts `activeEmployees`).

## 16. Non-Goals (Phase 3)

- The full workflow engine — `WorkflowDefinition`/`Node`/`Transition`
  graphs, conditions/actions/SLA/escalation, multi-step chains, the
  visual designer (`12` premium) — Phase 5 (`06` §1, roadmap §2).
  §7.2 records the boundary.
- Attendance-domain detail — `AttendanceCorrection` binds the core
  LATER (V1.1, `03` §6/§13); `ShiftAssignment` overrides in
  day-counting (§5.2 reads `WorkSchedule` only this phase).
- Payroll consumption — `paid=false` is the plug; no deduction writes
  (`05` §4 Leave→Payroll lands with payroll, Phase 7). TOIL accrual
  writes its `LeaveEntitlement` rows from attendance (V1.1) — the
  posting machinery exists for it, the producer doesn't.
- Approval-gated ESS profile PATCH consumer (the `13` §1 life-events
  class) — the seam is ready (`subjectType`); the consumer is a
  stretch card at most, recorded in §7.4.
- Period-boundary-spanning requests (§5.4) · hour-unit `onLeave` flips
  (§8.4) · per-type leave years (§4.1) · tenant-configurable quanta
  (§4.1's 0.5d/0.25h is a product constant this phase) · recurring/
  pattern leave · delegation authoring beyond the existing CRUD.
- Report definitions on leave data (`06` §3 — Phase 5); CSV import of
  leave data (employees only — `employee-core` §7); premium rulings on
  leave features (`12` §3 — deviations need a `00` entry, not a spec
  edit).
- `03`/`06`/`09`/`13`/`employee-core` canon EDITS — findings live in
  §17 and the phase-3 backlog's deferred section, not edits here.

## 17. Findings for Canon (recorded — not edited)

| # | Finding | Disposition needed |
|---|---|---|
| F-LEAVE-1 | `03` §6 `LeaveType` carries no `unit` — the type is the only coherent denomination point (§2.2). | `03` §6 amendment: `leave_types.unit (day|hour) NOT NULL DEFAULT 'day'` — additive expand-contract; lands with the first Phase-3 migration if approved. Fallback recorded §2.2. |
| F-LEAVE-2 | `03` §6 `LeaveRequest` carries no materialized charge — `pending`/`taken` movement must not re-derive under schedule drift (§6.1). | `03` §6 amendment: `leave_requests.amount numeric(10,2)` — frozen at submit. |
| F-LEAVE-3 | `13` §5's `Idempotency-Key` contract needs a store column `03` §6 doesn't carry. | `03` §6 amendment: `leave_requests.idempotency_key` (+ `workflow_tasks.decision_idempotency_key`) partial unique — the `employee_documents` idempotency precedent. |
| F-LEAVE-4 | `03` §7 lists `WorkflowInstance`/`WorkflowTask` by name only — the column detail lands in §7.1 here. | Recorded: the module spec owns the detail per the authoring rule (same latitude `employee-core` used for §6 row-set shapes) — `03` §7 SHOULD mirror the shapes at its next edit. |
| F-LEAVE-5 | `leave_requests` carries no materialized `period` — the column is spec-DERIVED (`leavePeriodStart(yearStart, startDate)`) at read, so a `yearStart` mutation on an in-use `LeaveType` silently re-buckets open requests into a different period than their balance reservation charged. | `03` §6 amendment: `leave_requests.period text` materialized at write (the F-LEAVE-2 frozen-axis posture — derive once, never re-derive), OR a type-edit rule freezing `yearStart` once referenced. Deferred to the schema change it needs — recorded here so the drift window is a named decision, not an oversight. |
| F-LEAVE-6 | §6.4's §8.4-mirror assertion reads ONE business date (UTC today) while the presence sweep converges per-employee-timezone — an employee at a tz-shifted boundary can read as drift for up to a day against the sweep's own truth. | Canon note in §6.4: the assertion's business date SHOULD resolve per employee (`businessTodayFor`) — the shipped checker approximates with UTC (recorded in the P3-T6 evidence; the finding self-resolves at the next run once both lanes agree). |
| F-LEAVE-7 | employee-core §11's mirror list names `workScheduleId`/`holidayCalendarId`, but those columns exist only on `employees` — no employment-side mirror exists to drift against (the §11 list predates the schema's employee-only placement). | employee-core next edit: shrink the mirror set to the shared columns (the shipped assertion covers `employeeNumber`/`legalEntityId`/`departmentId`/`positionId`/`locationId`/`managerId` + status correspondence). |
| F-LEAVE-8 | The ledger keys on `employee_id` (the person), so a re-hire's new employment stint collides with the prior stint's balances/entitlements, and `ON DELETE CASCADE` on `employee_id` would take leave history with the employee row. | **Decided upstream — `00` D25 / `adr/0009` / `03` §6 (2026-12-12), generalized by D26 / `adr/0011` (2026-12-18), build deferred to its own follow-up card:** all four ledger tables (incl. `leave_adjustments`) gain `employment_id NOT NULL` with composite FK `(tenant_id, employment_id, employee_id) → employments (tenant_id, id, employee_id)`; `leave_balances` unique becomes `(tenant_id, employment_id, leave_type_id, period)`; `employee_id` CASCADE → RESTRICT (`purgeEmployeeData` ordering adapts). That card re-specs §4/§6/§13 against the stint axis and applies `03` §5's write-resolution rule (the covering stint by default; explicit `employment_id` in overlap/retro/future-dated cases); concurrent contracts stay undecided (`employments_one_active_per_employee_key` stands). Until it lands, §6's shapes are the built state. |

Any of these being rejected at review downgrades to its recorded
fallback inside the card that lands the schema — the spec's normative
text stands under the amendment assumption.
