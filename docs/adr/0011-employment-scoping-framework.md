# 0011 — Employment-Scoping Framework

<!--
status: accepted (owner sign-off 2026-12-18)
decides: 00 §6 D26 (employment scoping + record ownership);
         generalizes D25 (employment-stint-bound leave)
amends: 0009 (the leave-specific stint binding becomes one application of
        this framework; the principal/actor-integrity decisions are
        unchanged)
depends-on: 0009 (Employment as the stint anchor, D25)
spec-of-record: 03 §5 (record ownership + composite-FK rule),
              modules/employee-core §§2–3 (compensation + lifecycle),
              modules/attendance §§3–8/15 (pre-build correction),
              05 §§1–4 (module map + pipeline contracts),
              15 §2 (statutory-pack boundary)
date: 2026-12-18
-->

## Context

One `Employee` row is the person in a tenant; one `Employment` row is one
employment stint. ADR 0009 already decided the leave-specific instance of
that distinction (D25): leave balances, entitlements, requests, and
adjustments belong to a stint so a rehire does not collide with the prior
stint's ledger. That decision left the general architecture unrecorded.
Compensation, attendance, payroll, onboarding/offboarding, contracts,
benefits, expenses, assets, and retirement/pension records all face the
same question, and each module was otherwise left to re-litigate it
independently.

The question is not theoretical:

- exactly one `active` stint exists per employee, but a future-dated
  rehire (`status='future'`) MAY coexist with the still-active current
  stint, so "the current stint" is not always a safe inference;
- compensation already carries person-keyed correction chains even though
  compensation is economically a property of a stint;
- the attendance spec was authored with person-keyed timesheet shapes
  before the module is built;
- payroll, benefits, expenses, assets, onboarding, offboarding, contracts,
  probation, and retirement/pension are mostly pre-build, so recording
  the rule now avoids writing the wrong schema first;
- retirement/pension has a deliberate mixed lifetime: fund membership can
  survive a rehire, while enrolment and contribution obligations belong
  to the employment that created them.

This ADR records the owner-signed framework before the next
implementation cards — PR-E (tenant placement) and the leave
stint-binding follow-up — proceed. It is a documentation decision only:
no code or migration lands with it.

## Decision

### 1. Record ownership is classified on exactly one of four axes

Every employee-related record type is classified on exactly one axis. The
inventory classifies **record types, not modules**: one module may own
employment-scoped records, person-scoped records, configuration, and
process machinery at the same time.

#### Employment-scoped

Employment-scoped records bind to the employment stint
(`employment_id`), not merely to the person. The complete category
inventory is fourteen categories:

| # | Category | Employment-scoped record types |
|---|----------|--------------------------------|
| 1 | Leave | `LeaveEntitlement`, `LeaveBalance`, `LeaveRequest`, `LeaveAdjustment` |
| 2 | Compensation | `CompensationRecord` and later compensation-management write results |
| 3 | Termination | `Termination` — already implemented as per-employment |
| 4 | Attendance | clock events, timesheets, timesheet entries, attendance corrections, overtime/TOIL accrual records or postings, payroll-bound attendance segments |
| 5 | Payroll | employment-level payroll inputs, salary-structure assignments, pay-run lines, payslips, YTD accumulators, loan agreements/recoveries and equivalent per-employment payroll artefacts |
| 6 | Onboarding | employment-specific onboarding cases, checklist-item instances, submissions, and completion records |
| 7 | Offboarding | employment-specific exit cases, checklist-item instances, clearance records, resignation/exit-completion records, and full-and-final handoff records |
| 8 | Contracts | employment-contract instances, versions, signature envelopes, and acceptance records |
| 9 | Probation | probation review instances, outcomes, and review-decision records |
| 10 | Benefits | benefit enrolments, elections, beneficiary-level coverage records, and benefit claims |
| 11 | Expenses & claims | expense claims, claim lines, and reimbursement outcomes |
| 12 | Assets | asset assignment/custody/return records |
| 13 | Shift assignments | `ShiftAssignment` rows |
| 14 | Retirement/Pension enrolments & contributions | enrolment/election records and employee/employer contribution records |

The category names do not make every table in the same module
employment-scoped. Payroll catalogs and cycles are configuration/reference;
payroll run batches/control rows and run-level outputs are process
machinery. Benefit plan definitions, contract templates, checklist
templates, expense policies, and asset catalogs are configuration/reference.

#### Person-scoped

Person-scoped records survive rehire untouched and bind to the `Employee`
person root: addresses, emergency contacts, dependants, documents, notes,
skills, qualifications, bank accounts, tax identifiers, custom-field
values, **and pension fund membership** (§6).

Document artefacts are person-scoped even when their content relates to
employment; the contract-management record that uses a document is the
employment-scoped row.

#### Configuration/reference

Configuration/reference records are neither person- nor
employment-scoped: org structure, leave types/policies, shift templates,
work schedules, holiday calendars, workflow/report definitions, and
pension scheme/plan definitions. They define the world records are
written into; they are not themselves events in one person's employment.

#### Process machinery

Process machinery is exempt by design: lifecycle events (an append-only
log whose employment references are value refs), workflow
instances/tasks, audit/outbox rows, and notifications. These rows record
or coordinate processes; forcing them into the ownership model would
make the log less truthful without improving record ownership.

### 2. The composite-FK target

`employments` gains:

```text
UNIQUE (tenant_id, id, employee_id)
```

Every employment-scoped table carries `employment_id` **and**
`employee_id` and references that target as the three-column composite
FK:

```text
(tenant_id, employment_id, employee_id)
  REFERENCES employments (tenant_id, id, employee_id)
```

The third column is the consistency guard: a row can never reference a
stint belonging to a different employee. Nullable `employment_id` is
permitted only where the record type explicitly supports an unassigned
state — the designed case is open `ShiftAssignment` — and the paired
`employee_id` must be null/not-null together so the guard cannot be
half-populated.

### 3. Write-path resolution and ambiguity

Exactly one `active` stint exists per employee, but a future-dated
rehire (`status='future'`) MAY coexist with the still-active current
stint. Therefore writers MUST NOT treat "the active stint" as a universal
default.

The write-path rule is:

1. writers default to the stint covering the record's effective/event
   date;
2. in the overlap window, or for retro/future-dated writes, the caller
   MUST pass `employment_id` explicitly;
3. a writer that cannot resolve one unambiguous stint MUST reject rather
   than silently choose one.

This ruling is global. Leave, attendance, payroll, and every V2 module
MUST use it rather than re-litigating local variants.

### 4. The compensation rehire rule

A rehire MUST write a new `CompensationRecord` for the new stint with
`reason=hire`. Old-stint compensation never carries forward implicitly.
Compensation correction chains (`supersedesId`) never cross stint
boundaries: a correction may supersede only a live row on the same
employment.

### 5. Attendance correction happens on paper before build

The attendance spec's person-keyed shapes are corrected before the
module is implemented:

- `timesheets` unique becomes `(tenant_id, employment_id,
  period_start)`;
- clock events, timesheet entries, attendance corrections,
  overtime/TOIL accruals, and the payroll-bound `AttendanceSegment`
  contract bind `employment_id` (with the `employee_id` consistency
  guard);
- `ShiftAssignment` binds employment — nullable `employment_id` for open
  shifts, with `employee_id` null/not-null together — while shift
  templates and work schedules remain configuration/reference.

### 6. Retirement & Pension — country-neutral framework, deliberate split

Retirement & Pension is the fourteenth employment-scoped category, but
it deliberately splits across three axes:

- **pension fund membership is person-scoped** — the person's fund /
  member / account relationship survives rehire untouched;
- **enrolments, elections, and contribution records are
  employment-scoped** — employer-sponsored participation and the
  contribution ledger belong to the stint that created the obligation;
- **scheme/plan definitions are configuration/reference** — they are
  reusable setup, not a person's employment event.

The framework is country-neutral. Country-specific rules are provided
separately per jurisdiction; the system must support Australian
superannuation, US 401(k), UK Workplace Pension, Sri Lankan EPF/ETF, etc.,
without hard-coding any one of them into the core schema or engine.

The statutory-pack boundary is unchanged: `socialContributions(ee/er)`
is already pack-owned (`15` §2). Jurisdiction packs own rates, caps,
eligibility, tax treatment, and statutory reporting rules; the engine
supplies employment context; the country-neutral framework stores the
membership/enrolment/contribution records those rules operate over.
Launch-jurisdiction sequencing remains D10 — Sri Lanka pack #1 and
Australia pack #2. US 401(k) and UK Workplace Pension are design proof
points, not a launch-commitment change.

## Options considered

- **Keep records person-keyed by default.** Rejected: rehire collides
  with prior-stint ledgers, correction chains cross unrelated employment
  periods, and payroll/attendance history cannot answer which employment
  created an obligation.
- **Make every employee-related row employment-scoped.** Rejected:
  addresses, dependants, bank accounts, tax identifiers, documents, and
  pension fund membership are facts about the person and must survive
  rehire untouched.
- **Classify whole modules.** Rejected: the payroll module alone owns
  employment-level payslips, configuration-level pay components, and
  process-level pay runs; a module-level label would encode the wrong
  invariant.
- **Resolve every write to the currently active stint.** Rejected: a
  future-dated rehire may coexist with the active stint, and retro or
  future-dated writes can point at a different stint; silent inference is
  corrupting ambiguity, not convenience.
- **Treat retirement/pension as only benefits administration or only a
  statutory calculation.** Rejected: benefits administration does not
  capture cross-stint fund membership, and pack-owned calculations do not
  own the country-neutral membership/enrolment/contribution record model.

## Consequences

- `03` §5 becomes the canonical inventory and write-resolution rule;
  `00` §6 gains D26. D25 remains decided and is now one application of
  the generalized framework, not a competing rule.
- `employments` requires the three-column unique target; employment-
  scoped tables require `employment_id` + `employee_id` and composite
  FKs. Existing person-keyed or two-column implementations (notably
  compensation and termination) need later expand-contract retrofit
  cards. This ADR intentionally lands no migration.
- The leave stint-binding follow-up card implements D25 under this
  framework: ledger rows, sweeps, queries, erasure ordering, and module
  spec detail all use the global write-resolution rule.
- Attendance is corrected before implementation; P6 cards must build
  the employment-keyed shapes rather than retrofit them.
- Employee-core's rehire flow must require/write the new-stint
  `reason=hire` compensation row; compensation correction writers must
  enforce the same-stint chain boundary.
- Future module specs must classify each new employee-related record
  type before naming its schema. "The module is employment-scoped" is
  not an acceptable substitute.
- Retirement & Pension enters the roadmap as a country-neutral module
  family with jurisdiction packs/providers supplying country rules. Its
  detailed schema, edition boundary beyond the roadmap's premium-
  candidate posture, and jurisdiction-specific pack contents remain
  implementation/specification work — this ADR fixes only ownership and
  the statutory boundary.
