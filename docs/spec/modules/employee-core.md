# myOfficeHRM — Module Spec: Employee Core (Phase 2)

<!--
status: normative
version: 0.9.8
owner: product owner
depends-on: 00 (§3 non-negotiables, §6 decision log — F7, F12, F14, D13, D14,
            D18, D19, D20, D23, D26, D27), adr/0008, adr/0009, adr/0011,
            01 (§4 V1 scope), 02 (§7 outbox, §8 primitives, §10
            conventions), 03 (§3 identity entities, §4–§5 organisation +
            people canon + employment-scoping framework, §8 platform entities,
            §9 field groups, §10 conventions + record lifecycle, §11 access
            rules), 05 (§4 pipeline contracts), 06 (§1 approvals, §2 events,
            §4 notifications), 07 (§2 authorization, §4 encryption, §5 file
            security, §8 privacy), 08 (§4 security tests, §7 DoD), 09 (§4
            phase scope), 13 (§1 ESS surface, §5 conventions), 14 (§4
            metering, §5 portability), adr/0007 (conditions 10–12)
last-updated: 2027-01-01
-->

Phase-2 build spec per `09` §4. Entity shapes live in `03` §§4–5 — they are
**canon**; this document details semantics, invariants, and the decisions the
roadmap §3 row named for it (entity detail beyond `03` §§4–5, lifecycle event
taxonomy, CSV import mapping rules, field-group defaults). Module specs
**detail, they never re-decide**: nothing here amends `03`'s shapes or `00`
§6's decisions, and anything that needs a new ruling is a `00` §9
stop-and-raise, not a spec edit. Where this spec deliberately resolves an
ambiguity `03` leaves open, the resolution is marked **[DECIDED]** so a later
reader can tell authored canon from card-level rulings.

Scope (`09` §4): Employee (+ `userId` link, lifecycle events, addresses,
compensation records, bank accounts, tax identifiers) · Employment ·
LegalEntity · Departments · Positions · Grades · CostCenters · Locations ·
WorkSchedule · HolidayCalendar · Documents + FileObject pipeline · Notes ·
Contacts · Dependants · Delegation · CSV import · field-group permissions live.

Normative language: **MUST** = required, **SHOULD** = expected unless
justified, **MAY** = permitted.

---

## 1. Canon Relationship & Module Boundaries

- Every entity in this module is a **tenant-scoped row** in the shared
  business DB — `tenant_id NOT NULL`, RLS + `FORCE`, composite
  `(tenant_id, …)` keys per `03` §§10–11. Repositories receive only the
  `withTenant()` executor (`03` §11, `adr/0007` conds 6–8); this module never
  touches the platform executor or the raw pool.
- Module home: `apps/api/src/hrm/` (`02` §2 bucket). Cross-domain reads go
  through module interfaces or outbox events — never direct table reads
  (`05` §4).
- `Employee` (HR domain) ≠ `User` (authentication) — `00` §3. Both are
  tenant-scoped business rows; the link is a nullable same-schema FK
  (`03` §12's documented exception permits it: same schema, same tenant).
- Deferred shapes already in `03` that this phase does NOT build:
  `ShiftTemplate`/`ShiftAssignment` (roster seam — V1.1, `03` §4),
  `AttendanceCorrection` (V1.1), leave entities (Phase 3, `03` §6),
  config entities (`03` §7 — Phase 4). Employee is a `CustomFieldValue`
  host *candidate*; nothing in Phase 2 implements custom fields.
- Open `00` §6 items this module touches: **D14** (transactional outbox —
  lifecycle events are the first real outbox consumer; the provisional
  default stands), **D13** (BFF embedded — the §10 ESS surface mounts
  accordingly). Any deviation is a `00` §9 stop-and-raise.

## 2. Employee & Employment

### 2.1 Employee (`03` §5 — canon fields stand)

`id, tenant_id, employeeNumber, userId?, legalEntityId, firstName,
middleName, lastName, preferredName, titleId?, genderId?,
maritalStatusId?, workEmail, personalEmail, phone, dateOfBirth, status,
departmentId, positionId, locationId, managerId, workScheduleId,
holidayCalendarId, createdAt, updatedAt` — the §10
visibility layer (`deletedAt`, `purgedAt`, `createdBy`) on the domain-
entity profile: `status` is domain-owned (§3.2 events only), so no
`active` column exists and archive/purge/restore never write `status`.

**Lookup-backed person/employment attributes — [DECIDED — D27,
2027-01-01].** `Employee` carries nullable Lookup Data references
`titleId` (`SYS_PERSON_TITLE`), `genderId` (`SYS_GENDER`), and
`maritalStatusId` (`SYS_MARITAL_STATUS`); `Employment` carries nullable
`employmentTypeId` (`SYS_EMPLOYMENT_TYPE`) and `employmentBasisId`
(`SYS_EMPLOYMENT_BASIS`). Canonical writes use these UUID fields only:
hire, rehire, historical employment reconstruction, lifecycle payloads,
and employee PATCH/host-value writes never accept legacy free text. CSV
import uses only §7.2's strict UUID-or-exact-current-label resolution.
Every write validates UUID shape, existence, tenant/list membership, and
currently selectable state through the shared Lookup
Data resolution contract. Read projections may pair the stable UUID with
the semantic current label (`title`, `gender`, `maritalStatus`,
`employmentType`, `employmentBasis`); labels resolve at read time and are
never denormalized mirrors. Renamed, inactive, or archived values remain
readable on retained references, while new writes reject non-selectable
values. `title` is base employee data; `gender` and `maritalStatus` are
`identity`-group data; the lookup lists themselves carry no sensitivity
classification. `jobTitle` remains free text and is not Lookup Data
adoption.

**Denormalized pointers.** `employeeNumber`, `legalEntityId`,
`departmentId`, `positionId`, `locationId`, `managerId`, `workScheduleId`,
`holidayCalendarId`, `status` on `Employee` are the **current** values —
mirrors of the active `Employment` row, updated in the same transaction as
the employment/lifecycle write that changes them (`03` §5: list/grid reads
don't join). A write that changes the active employment MUST update the
mirrors atomically; a drift between `Employee` mirrors and the active
`Employment` row is a defect (asserted by the consistency job, §11).

**`status` transitions.** `active | onLeave | suspended | separated`
(`03` §5). Lifecycle events drive `active ↔ suspended` and
`→ separated` (§3); `onLeave` is set by the leave module from approved
leave, never by a lifecycle event (Phase-3 consumer — mechanism in
`modules/leave.md` §8.4; recorded so no employee-core UI offers it as a
manual transition).

**`userId` link semantics — [DECIDED]**

- An Employee MAY link at most one `User`; a User MAY be linked from at
  most one Employee — enforced by `UNIQUE (tenant_id, userId) WHERE
  user_id IS NOT NULL` on Employee (partial unique — `userId` is
  nullable and the `WHERE` predicate is the whole trick: the constraint
  binds only linked rows, so multiple unlinked employees stay legal).
- `User` here is the tenant **security principal** (`03` §3, `adr/0009`);
  only `user_type='user'` principals link to employees. Sign-in identity
  is the linked catalog Account's primary email (`00` D20 as amended,
  `adr/0008`) — `User.email` is the tenant contact / invite-target
  address, so import and matching anchors never key on sign-in email.
- A User needs no Employee (admins, external auditors, supplier
  representatives); an Employee needs no User (records-only staff). A
  former employee keeps the link: alumni stay `active` with the `alumni`
  role bound `scopeType='self'` (own records only), or are `revoked`
  when access ends. **Self-service requires the link** —
  every `13` §1 `/me/*`, `/documents`, `/team/*` read resolves
  `Employee` through the authenticated user's `userId` chain; an
  unlinked employee simply has no ESS surface.
- Linking happens (a) at invite creation — `UserToken.employeeId` is the
  canon targeting seam (`03` §3); the created `User` principal
  (`invited`, no Account yet — `platformUserId IS NULL`) binds
  `Employee.userId` immediately, and invite-accept links (or creates) the
  person's Account and activates the principal — or (b) by admin
  link/relink on an existing User.
- Unlink/relink is an admin operation, audited both directions
  (`07` §2 — it is an authorization-relevant change). Relinking to a
  different User does not rewrite history: `actorId` columns and audit
  payloads keep the original actor.

**`employeeNumber` assignment — [DECIDED]**

- Canon (`03` §5): unique per `(tenant_id, employeeNumber)` on
  `Employment`; rehire = new number per employment period; reuse for a
  *different* person is never allowed; `Employee.employeeNumber` is the
  denormalized current number.
- **Who allocates:** the creating actor (HR/admin) supplies the number at
  employment creation — it is a tenant-chosen business identifier, not a
  sequence. An auto-suggest counter MAY exist (per-tenant
  `TenantSetting`-keyed next-value, a convenience never a constraint);
  suggestion output still passes the same uniqueness gate.
- **Gaps are meaningless** — no contiguity guarantee, no reuse to fill
  gaps. **Reuse:** a number once bound to an Employment is permanently
  retired for other persons (canon); a rehired *same* person gets a new
  number on the new Employment row (canon), never the old one.
- Normalization: stored/displayed verbatim; uniqueness compares the
  trimmed, case-folded form — `EMP-01` and ` emp-01 ` collide.

**Employment invariants — [DECIDED]**

- Exactly **one active Employment** per Employee — an open-ended row
  (`endDate IS NULL`) whose `startDate` is not future. A second
  overlapping active row is a write-time 422-class rejection; a future
  row (`startDate > today`, e.g. a pre-dated rehire) MAY coexist and
  becomes active on its start date (§3.3 application rules).
- Employment-scoped writers follow `03` §5 / D26 exactly: default to the
  stint covering the record's effective/event date; in the overlap
  window, or for retro/future-dated writes, the caller MUST pass
  `employment_id` explicitly; unresolved ambiguity rejects rather than
  silently choosing the active stint.
- `Employment.status` — canon names the column, not the values;
  **[DECIDED]** `active | future | ended` (derivation: `future` while
  `startDate` is ahead, `ended` once `endDate` lands or a
  resignation/termination event writes it).
- `startDate`/`endDate` form half-open intervals `[startDate, endDate)`;
  `endDate` NULL = open-ended. Back-to-back periods SHOULD be adjacent;
  gaps between periods are legal (sabbatical-type breaks need no row).
- `Termination` (`03` §5) is the structured end-of-employment record —
  per-Employment, written by `resignation`/`termination` events (§3.2);
  `workflowInstanceId` stays null until approvals route there (Phase 3+,
  canon comment stands).
- `probationEndDate`/`confirmationDate` are denormalized query state;
  `LifecycleEvent` keeps the transition events (canon — different jobs).

### 2.2 Addresses

`Address` (`03` §5): `type = home | mailing | work`; at most **one row per
`(tenant_id, employeeId, type)`** — [DECIDED] (a second row of the same
type replaces via update, never appends). `identity` field group applies
to all addresses (`03` §9 table rows `identity` covers `Address`).

### 2.3 Compensation, Bank, Tax — the sensitive trio

`CompensationRecord`, `BankAccount`, `TaxIdentifier` (`03` §5 — canon
fields + field-group tags stand):

- `CompensationRecord` — effective-dated (`effectiveFrom`/`effectiveTo`,
  `03` §10) and **employment-scoped** (D26): each row binds
  `(tenant_id, employment_id, employee_id)` to the owning stint.
  **[DECIDED]** windows within one employment stint MUST NOT overlap;
  exactly one open-ended (`effectiveTo IS NULL`) row per stint = the
  current compensation for that stint. `reason`
  `hire|review|promotion|correction`; `correction` supersedes, never
  edits, a prior row (append-only — audit needs the trail). The mechanics
  landed in P2-T10: a correction's `supersedesId` is written at INSERT on
  the NEW row (never an edit — `supersededBy` derives at read), and a
  succession write closes the open-ended predecessor's `effectiveTo` in
  the same transaction — the single `UPDATE(effective_to)` column-grant
  seam on an otherwise `SELECT, INSERT` table. A non-correction insert
  overlapping any live window it cannot close → `409`; a `correction`
  must name a LIVE row on the same employment → `422` otherwise, and a
  correction chain never crosses a stint boundary. `amountMinor bigint` +
  `currencyCode char(3)` per `03` §10 / `00` D18 — wire shape per `13`
  §5, never major-unit floats. No update or delete route exists — a
  wrong record is corrected, never removed. Erasure/retention uses the
  owner-tier manifest path (`03` §11); employment-scoped compensation is
  not a valueless person child disposable through runtime cascade.
- **Rehire compensation (D26):** a rehire MUST write a new
  `CompensationRecord` for the new stint with `reason=hire`. Old-stint
  compensation never carries forward implicitly — not as a copied row,
  not as an open-ended window, and not as the correction chain's
  predecessor.
- `BankAccount` — `accountNumber`/`routingCode` encrypted at rest
  (`03` §5/§9). **[DECIDED]** at most one `isPrimary = true` per
  employee — setting a new primary clears the old in the same
  transaction (create + PATCH promote alike; raced primaries floor on
  the partial `UNIQUE ... WHERE is_primary` → `409`, the
  `emergency_contacts` precedent). **[DECIDED]** the masked self-read
  (`financial` self = `read:masked`) is served by a stored
  `accountNumberLast4` plaintext display column — masking never
  decrypts and the ciphertext envelope itself never leaves the service
  boundary.
- `TaxIdentifier` — `value` encrypted at rest (`03` §5/§9).
  **[DECIDED]** `UNIQUE (tenant_id, employeeId, country, type)` — one row
  per (country, type) per employee; a rotated credential is a PATCH on
  the existing row (re-seals the envelope), a second row of the same
  (country, type) → `409`. `(country, type)` is the row's identity —
  PATCH covers `value`/`expiryDate` only; a miskeyed identifier is
  deleted + recreated (two audited actions), never mutated in place.
- **Encryption gate (adr/0007 cond 10 — the phase's hardest ordering
  constraint):** `financial` and `identity` column encryption rides the
  per-tenant-DEK `KMSProvider` layer (`03` §9, `07` §4, roadmap §5). The
  DEK provider MUST land before the first write path for these columns
  ships — bank accounts and tax identifiers are the recorded first
  consumers (`phase-1-backlog` P1-T11). `compensation` is scoped +
  audited but not column-encrypted (`03` §5 heading + §9 table) — it
  gates on permissions only.
- Writes to all three tables are audited with redacted payloads
  (`03` §8, `07` §4/§7) and carry `actorId` (`03` §10).
- **Delete posture (`03` §10 record lifecycle) — [DECIDED]:**
  `BankAccount`/`TaxIdentifier` carry an admin DELETE (the restricted
  group's scoped write gate + audited redacted `previousValues`) —
  removing a superseded account or an expired credential is legitimate
  record hygiene, and the employee CASCADE still shreds on the parent.
  `CompensationRecord` has no delete route (append-only above).

## 3. Lifecycle Events

`LifecycleEvent` (`03` §5): `id, tenant_id, employeeId, type,
effectiveDate, payload (JSONB from/to), reason, actorId, createdAt` —
a transition log complementing `Employment` history. Canon comment lists
probation, confirmation, promotion, transfer, suspension, resignation,
termination, rehire; `hire` and `reinstatement` are added here
**[DECIDED]** so consumers read one event stream for the whole
employment arc (the Employment row itself remains the hire's record of
state, and a suspension needs a recorded return path — a suspended
employee has no other way back to `active`).

### 3.1 Rows are append-only — [DECIDED]

- `LifecycleEvent` rows are **append-only**: no update, no delete, no
  `updatedAt` (canon shape has none). A mistake is corrected by a new
  event whose `payload.correctsEventId` names the row it supersedes —
  the log is the truth, edits would destroy it.
- Grant posture mirrors `AuditLog`'s append-only stance where the
  migration lands it (`03` §8): `SELECT, INSERT` for `app_runtime`.

### 3.2 What each event writes — [DECIDED]

Every lifecycle write is ONE transaction: the event row + the state
mutation + the outbox event + audit rows commit together or not at all
(`03` §8's same-transaction rule applies to audit and outbox alike).

| `type` | State mutation | `payload` (from → to) |
|---|---|---|
| `hire` | creates `Employee` + `Employment` (startDate, employeeNumber, org pointers); `status=active` | initial employment snapshot |
| `probation` | `Employment.probationEndDate` | `{ probationEndDate }` |
| `confirmation` | `Employment.confirmationDate` | `{ confirmationDate }` |
| `promotion` | `Employment.positionId/gradeId/jobTitle` + `Employee` mirrors; MAY also write a `CompensationRecord` (`reason=promotion`) in the same tx | from/to for each changed field (+ comp ref: `changes.compensation.to` = the durable comp input + `compensationRecordId`, pre-minted at plan so the §3.3 pending-apply sweep re-uses it; both are stripped from the returned payload for readers without `compensation:read` on the row — P2-T10) |
| `transfer` | `Employment.departmentId/locationId/legalEntityId/managerId` + `Employee` mirrors | from/to for each moved field |
| `suspension` | `Employee.status = suspended`; `Employment.status` stays `active` (the employment continues) | `{ fromDate, toDate? }` (indefinite allowed) |
| `reinstatement` | `Employee.status = active` — returns from suspension only (a `separated` employee returns via `rehire`, never this) | `{ suspensionEventId }` |
| `resignation` | `Employment.endDate` + `status=ended`; `Employee.status=separated`; `Termination` row (voluntary class) | `{ noticeDate?, lastWorkingDate, reason }` |
| `termination` | `Termination` row (terminationDate, lastWorkingDate, reasonCode, noticePeriodDays?); `Employment.endDate` + `status=ended`; `Employee.status=separated` | `{ reasonCode, noticePeriodDays? }` |
| `rehire` | NEW `Employment` row — new `employeeNumber`, new period — plus the new stint's required `CompensationRecord(reason=hire)` (D26); `Employee.status=active`; mirrors updated | new employment snapshot + `priorEmploymentId` |

Lookup-backed fields inside hire/rehire snapshots and later lifecycle
payloads carry their stable UUID references. Display labels are resolved
at read time; event payloads never become denormalized label mirrors.

- `managerId` writes through `promotion`/`transfer`/`hire`/`rehire` run
  the §4.4 cycle check in the same transaction AND a temporal
  assignment guard — the manager must hold an employment covering the
  assignment's effective date with no unsuperseded separation on that
  period (matched by the event's `payload.employmentId`, so a same-day
  rehire's new period is not tainted by the old period's separation) at
  or before it → `422 EMPLOYEE_MANAGER_SEPARATED`. §3.5's history
  writer is exempt — reconstruction checks existence, not liveness.
- Separating an employee who has **active direct reports** MUST resolve
  them in the same flow — reports' `managerId` reassigns to the departed
  manager's own manager (skip-level default, per-report override
  allowed); the resolution lands in the event `payload`
  (`reportsReassigned: [{employeeId, toManagerId}]`). The separation is
  also gated on assignment coherence → `422
  EMPLOYEE_ASSIGNMENT_CONFLICT` with discriminated `details` when (a) a
  current report's binding event postdates the separation without an
  explicit `reportReassignments` entry, (b) an unsuperseded pending
  transfer/promotion/rehire targets the departed — transfer/promotion
  by event date, rehire when EITHER the event's effectiveDate or the
  proposed `employment.startDate` reaches past the separation — and a
  pending event bound to an employment that already ended before its
  date is a dead row, not a conflict, or (c) a `status='future'`
  employment names the departed and still starts under them — a
  retarget clears the row only when the latest unsuperseded
  manager-change lands effective ≤ the scheduled start. The gate runs
  at record time for pending separations and again inside `separate()`
  at apply.
- `endDate` on the terminating Employment and `lastWorkingDate` on
  Termination MAY differ (garden-leave class); the Employment interval
  is the canonical period.

### 3.3 Actor & effective-date semantics — [DECIDED]

- `actorId` = the User who performed the transition (nullable only for
  system-originated writes, same convention as `AuditLog.actorId`,
  `03` §8). `createdAt` = when the system recorded it; `effectiveDate` =
  when the business change takes effect — the two are deliberately
  distinct.
- **Backdated events are allowed.** The state mutation applies at write
  time with `effectiveDate` as recorded; a backdated event does NOT
  rewrite later rows — if a newer event already moved the same field,
  the service inserts/adjusts `Employment` segments by explicit date
  math rather than clobbering (e.g. a backdated promotion splits the
  interval, it does not renumber history).
- **Future-dated events are allowed** and stored pending — recorded
  immediately (audit + outbox at write time), with the state mutation
  applied on/after `effectiveDate` by a `ScheduledJob` consumer (`03`
  §8). Pending events MUST NOT self-apply at read time — reads of
  "current" state reflect only events whose application ran. (The sweep
  ships with the tenant-scoped job runner — see `phase-2-backlog`
  ordering; `adr/0007` cond 11's `withTenant()` re-establishment
  contract applies.)
- Derived "status as of date" reads project the event log — they do not
  mutate mirrors.

### 3.4 Domain events — [DECIDED] (D14 first real consumer)

Outbox event types, written same-transaction (`03` §8 `OutboxEvent`,
`00` D14 provisional default — in-process dispatch now, queue later;
this spec names types, not transport). **Every lifecycle event emits its
own outbox event** — the rule is uniform so consumers never special-case:

`employee.hired` · `employee.probation-set` · `employee.confirmed` ·
`employee.promoted` · `employee.transferred` · `employee.suspended` ·
`employee.reinstated` · `employee.resigned` · `employee.terminated` ·
`employee.rehired`

Outside the lifecycle stream but on the same outbox: the entity-level
`employee.created` (canon example, `03` §8) · `employee.updated` ·
`employee.deleted`, and `document.expiring` (`06` §4 — a §5.2 scheduled
sweep emission, not a lifecycle event and not the document write).

Consumers (`06` §2/§4): notifications derive from these types; the
metering pipeline counts `activeEmployees` from the employment arc
(`14` §4); Phase-3+ workflow triggers subscribe to them. Every event
payload carries `employeeId`, `employmentId` where applicable,
`effectiveDate`, `actorId`, `tenant_id` (F14 — self-describing rows).

### 3.5 Historical employment reconstruction — [DECIDED]

Ended periods are recorded, never replayed: `POST
employees/{id}/employments` (`employee:write`) inserts an
already-`ended` `Employment` + its `Termination` + an honest event
pair (`hire` at `startDate`, separation at `endDate`,
`payload.historical: true`) + outbox + audit — one transaction, the
same §3.2 four-write spine. It never touches `Employee.status`,
mirrors, or the report cascade: reconstruction is not a transition,
and a second ended stint needs no historical-rehire path — it is just
another add.

- Period rules: `endDate` strictly before today (a period ending
  today is still active — a `POST employees` with `endDate == today`
  is a plain `EMPLOYEE_INVALID_EVENT`, never a history confirmation);
  `endDate > startDate`; non-overlap vs existing rows (half-open —
  adjacency legal); `Termination.lastWorkingDate` inside
  `[startDate, endDate]` (an earlier last day = garden leave).
- Reference rules relax liveness, never existence: org refs must
  exist but MAY be archived/inactive; `managerId` is existence-only —
  the historical graph is not the live one, and the §3.2 temporal
  guard does not run (employee-level settings such as
  workSchedule/holidayCalendar stay live-checked on every path).
- Former employees enter through `POST employees` itself: an ended
  first period without `confirmHistorical` → `422
  EMPLOYEE_PAST_PERIOD` (the confirmation contract); with the flag
  the hire lands `status=separated` carrying the same honest history —
  rehireable by construction.

## 4. Org Structure

`03` §4 shapes are canon: `LegalEntity`, `Department`, `Position`,
`Grade`, `CostCenter`, `Location`, `WorkSchedule`, `HolidayCalendar` +
`Holiday`. This section details the invariants `03` leaves open.

### 4.1 LegalEntity (F12 — multi-company lives here)

- Several LegalEntities exist inside ONE tenant scope — never multiple
  tenants (`00` F12). `parentEntityId` builds entity groups: the parent
  chain MUST be acyclic (write-time check, §4.4).
- `code` uniqueness: `UNIQUE (tenant_id, code)` on the normalized form —
  uppercased + trimmed (`03` §4 — the constraint is normative; generated
  column vs app-layer rule is decided at schema authoring, canon already
  records that latitude).
- `currencyCode`, `timezone` seed the `02` §8 primitives their employees
  inherit (money: `00` D18; business dates carry owner timezone,
  `03` §10).

### 4.2 Department tree — [DECIDED]

- **Forest, not single-root.** `parentDepartmentId` nullable stays;
  multiple roots are legal (typically one per LegalEntity, but the
  invariant is acyclicity, not rootedness).
- A department's ancestor chain MUST be acyclic (§4.4 write check).
- If `legalEntityId` is set, every ancestor MUST carry the same
  `legalEntityId` — a dept tree never straddles entities.
- `code` uniqueness `[DECIDED]`: `UNIQUE (tenant_id, code)` on
  normalized (upper + trimmed) — same convention as `LegalEntity.code`.
- `managerId` points at an `Employee` (dept head); it is informational —
  authorization scoping runs through `UserRole.scopeDepartmentId` and
  `Employee.managerId` (`03` §3/§9), not this field.

### 4.3 Position / Grade / CostCenter / Location / calendars

- `Position` MAY reference `departmentId`/`gradeId`; references must
  resolve inside the same tenant (composite FKs, `03` §11).
- `Grade.rank` orders levels — strictly increasing means senior; gaps
  allowed (bands inserted later without renumbering).
- `CostCenter.code`, `Location.code` — `[DECIDED]` same normalized
  `(tenant_id, code)` uniqueness convention.
- `WorkSchedule.weeklyPattern` JSONB day→hours shape is data, not code —
  validated at write (day keys `0–6` or named; non-negative hours);
  `hoursPerWeek` SHOULD equal the pattern's sum (consistency check
  warning, not a hard constraint — pattern fractions like half-days are
  legal).
- `HolidayCalendar` + `Holiday` — `type` is a tenant-meaningful label
  (public/company/regional…); leave consumes these in Phase 3.
- **Retirement over deletion — [DECIDED]:** every org entity carries
  the `03` §10 two-layer record lifecycle on the reference-entity
  profile (`active` + `deletedAt`/`purgedAt` — Holiday included, ruled
  a lifecycle entity not a cascade child).
  An entity referenced by any Employee/Employment MUST NOT be
  hard-deleted — the §10 gate requires zero references — so it is
  archived (`deletedAt` + `active=false` in one transition) or
  deactivated (`active=false`). Archive/deactivation of a
  still-referenced entity is allowed (deactivation is flagged):
  active employments pointing at it keep working — the reference stays
  valid history — while new writes to it reject (`active=true`
  reference validation). The Purged state is the operator's retention
  staging, sysadmin-reversible to Archived only; physical removal
  stays the retention job's, on `deletedAt`.

### 4.4 Manager chain & cycle prevention — [DECIDED]

`Employee.managerId` powers `team:read` manager scope — the
direct-report subtree (`03` §9 Manager scope; `UserRole.scopeManagerId`,
`03` §3; `13` §1 `/team/*`). The subtree must be a DAG:

- Any write to `Employee.managerId` (direct or via §3 event) MUST walk
  the upward chain in the same transaction; a cycle — the chain reaching
  the employee being written — rejects the write (422-class).
- Chain depth is sanity-bounded: >25 hops rejects as a probable data bug
  (real hierarchies don't go deeper; keeps the walk honest even without
  cycles).
- Self-assignment (`managerId = own id`) is a cycle and rejects.
- Resolution termination: `team:read` subtree expansion walks
  `managerId` edges downward; the cycle-free write invariant is what
  makes it finite — this is the load-bearing reason the check is
  mandatory, not hygiene.

## 5. Documents & the FileObject Pipeline

`EmployeeDocument` + `FileObject` (`03` §§5, 8) and `07` §5 file
security are canon. Detail:

### 5.1 Upload → scan → serve

- **Every upload passes the AV pipeline** (`07` §5): status `uploaded →
  scanning → clean | quarantined`. No code path serves a file that is
  not `clean` — signed-download authorization checks `status='clean'`
  at issue time; `scanning`/`uploaded` show pending UX, `quarantined`
  shows blocked UX — never bytes. CSV import files are FileObjects too
  and pass the same gate before parsing (§7.1).
- `mimeDeclared` is client-supplied, `mimeDetected` is sniffed — both
  recorded (`03` §8). **[DECIDED]** mismatch disposition: detected MIME
  governs; a declared/detected disagreement rejects the upload at
  `scanning` (the declaration is untrusted input, `07` §5's
  "originalName display-only" rule extends to the declared type).
- `originalName` is display-only — storage keys are generated
  (`storageKey`, `03` §8); no path segment ever derives from it.
- **[DECIDED] allowed types** (V1): `application/pdf`, `image/jpeg`,
  `image/png`, `image/webp`, `text/csv` (imports), and Office documents
  (`docx`, `xlsx`). The allowlist is code + per-deployment override via
  config, not tenant-editable data — widening it is a code change
  (arbitrary-upload expansion is a security surface, `07` §5).
- **[DECIDED] size caps**: 25 MB per file default, deployment-adjustable
  via env; SaaS fair-use storage quotas meter at `FileObject` level
  (`14` §4). Imports cap tighter (§7.4).

### 5.2 EmployeeDocument semantics — [DECIDED]

- `documentType` starter vocabulary: `contract` · `idCopy` · `visa` ·
  `certification` · `policy` · `other`. Tenant-extensible via the config
  layer later (Phase-4 `04` entities) — the Phase-2 column is plain text
  against the starter enum.
- `sensitive = true` ⇒ `documents` field group required (`03` §9) and
  excluded from the own-record ESS read by default (§8.3).
- `employeeSubmittable` per documentType — ESS `POST /documents` creates
  `FileObject` → same pipeline → `EmployeeDocument` (`13` §1, canon).
- `expiryDate` drives `document.expiring` notifications (`06` §4) — a
  `ScheduledJob` sweep emits the outbox event at configured lead times
  (job-runner ordering per backlog; §3.4).
- **Quarantined disposition — [DECIDED]:** the `FileObject` row +
  `EmployeeDocument` row stay (audit-visible state), bytes are never
  served, the owning employee's doc list shows blocked; a retention job
  hard-purges quarantined storage objects after 30 days (`07` §8 — the
  retention policy engine's first concrete rule; the sweep rides the
  job-runner ordering).
- Download audit: every signed-content issuance on a `documents`-group
  file writes an `AuditLog` row (`03` §9 "download audit", `07` §5).

## 6. Notes, Contacts, Dependants, Skills, Qualifications, Delegation

`03` §5 names `EmployeeNote`/`EmergencyContact`/`EmployeeDependent`/
`EmployeeSkill`/`EmployeeQualification` — "shapes as in the original
doc"; the detail lands here **[DECIDED]** (all tenant-scoped, all carry
`employeeId` + `createdAt`; `updatedAt` where editable). None of these
sit inside a `03` §9 field group — base `employee:read`/`employee:write`
cover them, except `EmployeeNote` which is `notes`-restricted by default
(canon). Recorded consideration, not a ruling: contacts/dependants hold
*other people's* PII — if review wants them inside `identity`, that is
a `03` §9 amendment (canon change), not a spec edit.

- `EmployeeNote` — `id, tenant_id, employeeId, authorId, body, pinned,
  createdAt, updatedAt`. `notes` field group (`03` §9): content is
  restricted by default — own-record ESS never sees notes (§8.3).
- `EmergencyContact` — `id, tenant_id, employeeId, name,
  relationshipValueId, phone, altPhone?, email?, isPrimary, createdAt,
  updatedAt`; at most one `isPrimary` per employee (same single-primary
  rule as BankAccount).
- `EmployeeDependent` — `id, tenant_id, employeeId, name,
  relationshipValueId, dateOfBirth, coversFrom?, coversTo?, createdAt,
  updatedAt` (coverage window feeds benefits/eligibility queries later).

`relationshipValueId` is the stored Lookup Data UUID. Wire writes name it
`relationshipId` and accept UUIDs only; emergency contacts validate
against `SYS_EMERGENCY_CONTACT_RELATIONSHIP`, dependants against the
separate `SYS_DEPENDANT_RELATIONSHIP` list, and a cross-list id rejects.
Reads may pair `relationshipId` with the current `relationship` label
through the shared resolution contract. Free-text relationship writes are
never accepted; renamed, inactive, or archived values remain readable on
existing rows.

- `EmployeeSkill` — `id, tenant_id, employeeId, skillId, level,
  yearsOfExperience?, createdAt, updatedAt`; `level` ∈
  `beginner | intermediate | advanced | expert`; `skillId` → `Skill`
  (NOT NULL, RESTRICT); `UNIQUE(tenant_id, employee_id, skill_id)` —
  one row per employee per skill, the merge-dedupe contract.
- `EmployeeQualification` — `id, tenant_id, employeeId,
  qualificationTypeId, title, institution, field?, completedAt?,
  expiryDate?, attachmentFileObjectId?` — `qualificationTypeId` →
  `QualificationType` (NOT NULL, RESTRICT); `title` STAYS free text
  (type = the class `BSc`, title = the specific `Computer Science`);
  NO dedupe unique — two BScs co-exist legitimately and merge
  repointing here is collision-free; the attachment rides the §5
  pipeline; `expiryDate` joins the `document.expiring` sweep's scope
  for credential-expiry notices.

**The tenant-catalog pattern — [DECIDED]** for behavior-bearing
curatable string-domains requiring merge/reuse semantics (skills +
qualification_types are the two shipping instances; recruitment domains
ride it later). Each domain owns a CONCRETE per-tenant catalog table —
never a polymorphic catalog — shaped per `03` §5. D27 Lookup Data is the
separate bounded exception for simple label/active values with no
behavior of their own; it does not convert skills, qualification types,
leave types, ISO data, org entities, positions, grades, workflows, or
reports into Lookup Data. The concrete catalog shape remains:

- `name` (display, user-supplied) + `name_normalized` GENERATED as
  `lower(trim(collapse-ws(punct→space)))` — the app mirrors it exactly
  (`C++`→`c`, `Node.js`→`node js`). It is a SEARCH KEY, not a
  §10-reserved business code: `UNIQUE(tenant_id, name_normalized)
  WHERE deleted_at IS NULL` scopes the namespace to live rows —
  archiving releases the name.
- `is_default` = picker-suggestion visibility ONLY — never an
  approval state, never filtered by profile display. The emergent
  states are `{live, default}` suggested, `{live, non-default}`
  usable-unsuggested, `{archived}` gone-or-merged. NO status enum,
  NO approval queue — every row is usable the instant it exists.
- `merged_*_id` — nullable self-FK redirect tombstone; ONE hop only
  (merge-into-archived is forbidden rather than chasing chains).
- §10 reference profile (`active`, `deleted_at`, `purged_at`,
  `created_by`, `updated_at`) — BUT catalogs tighten §10's default:
  a referenced catalog row cannot archive until a merge repoints
  its references (RESTRICT backstops; archive gate is app-checked).
- `skills` adds nullable free-text `category`; `qualification_types`
  carries none and seeds the starter vocab (`BSc | MSc | PhD | MBA |
  Professional Qualification | Higher Diploma | Diploma |
  Certificate`, `is_default=true`, system `created_by`) at tenant
  provisioning; `skills` starts EMPTY — first-entered rows are
  non-default until promoted.

**Reuse-on-write** — dedupe happens at write time, never by cleanup
job: normalize input → live `name_normalized` match attaches the
existing row (one catalog row serves N employees, non-default
included) → fuzzy matches return as did-you-mean suggestions → no
match inserts `is_default=false` with `created_by` = caller.
Redirect rule: a match landing on an archived row with
`merged_*_id` resolves ONE hop to the target (kills the recreate
treadmill); archived-without-merge does NOT redirect — a re-typed
name creates a fresh live row (the partial unique permits it) and
a subsequent restore of the re-claimed original is a domain 409.
Concurrent same-name creation resolves by `ON CONFLICT` — the race
returns the same row. Fuzzy ranking is app-side bigram-Dice — no
`pg_trgm` extension on the shared schema.

**Merge (single tx, order fixed):** repoint all referencing rows to
`to_id` → set `from.merged_*_id = to_id` → archive `from`. Skills
collision rule: an employee holding both keeps the TARGET
`employee_skills` row with `max(level, years_of_experience)`; the
loser deletes in the same tx. Qualification repoint is
collision-free (no dedupe unique). Audit `*.merged` carries
`{from, to, rows_repointed}`. Promote/demote flip `is_default`
only. Catalog admin ops ride `skills:*`/`qualification-types:*`
keys; employee-facing add-skill/add-qualification rides the §8.3
`base` surface (`employee:write`).
- `Delegation` (`03` §5 — canon shape): acting-approver coverage.
  **[DECIDED] rules:**
  - `delegatorId`/`delegateId` are `employeeId`s; both MUST be active
    employees at creation. Who may create: the delegator (self-service)
    or an admin acting for them — recorded `actorId` distinguishes.
  - `scope` = `leaveApprovals | attendanceApprovals | all` (canon enum);
    Phase-2 consumers are task-resolution reads only — approval routing
    itself lands with workflows (Phase 3/5, `06` §1).
  - At most ONE active delegation per `(tenant_id, delegatorId, scope)`
    overlapping in `[fromDate, toDate]` — overlaps reject (same
    no-overlapping-window rule as compensation).
  - `toDate` inclusive; expired rows never resolve (resolution reads
    `active AND fromDate <= today <= toDate`).
  - Delegation routes approval *tasks*; it never grants permissions —
    the delegate acts "on behalf of" and their own `actorId` is still
    recorded (`07` §2 — authority widens nowhere outside the delegated
    scope).

## 7. CSV Import — the mapping rules (named resolution)

`ImportJob` (`03` §8): `id, tenant_id, type='employees', fileObjectId,
mapping (JSONB column→field), status (staged | validating | importing |
done | failed), summary (JSONB counts + error report), actorId,
createdAt`. Import is **adoption-critical** (`01` §4); the ambiguities
below are decided now, not at implementation — these are the card's
named deliverable.

### 7.1 Pipeline & file handling — [DECIDED]

- Upload lands a `FileObject` and MUST pass §5's AV gate (`clean`)
  before any parse — imports are not a pipeline bypass.
- Encoding UTF-8; BOM tolerated; delimiter comma (RFC 4180 quoting);
  header row mandatory; other delimiters/encodings reject at
  `validating` as file-level errors (not row errors).
- `mapping` records the confirmed `column → field` binding; `summary`
  carries `{ rowsTotal, rowsInserted, rowsUpdated, rowsSkipped,
  rowErrors: [{row, field?, code, message}] }` — per-row truth survives
  the job (the error report is data, not a log line).

### 7.2 Header normalization & column registry — [DECIDED]

- Header normalization: case-insensitive, trimmed, internal whitespace
  collapsed, `_`/`-`/space interchangeable — `First Name`, `first_name`,
  `FIRST-NAME` all resolve `firstName`.
- The importable column set is a **fixed registry** (person fields +
  primary employment + one home-address block): `firstName`,
  `middleName`, `lastName`, `preferredName`, `title`, `workEmail`,
  `phone`, `employeeNumber`, `legalEntity` (code), `department` (code or
  name), `position`, `grade`, `costCenter`, `location`, `manager`
  (employeeNumber or workEmail), `workSchedule`, `holidayCalendar`,
  `jobTitle`, `employmentType`, `employmentBasis`, `startDate`,
  `sendInvite`.
- **`identity`-group columns import only under `identity:write`** —
  `personalEmail`, `dateOfBirth`, `gender`, `maritalStatus`,
  `address.line1/2`, `address.city`,
  `address.state`, `address.postalCode`, `address.country`: a mapped
  identity column while the import actor lacks `identity:write`
  rejects at `validating`. These carry scoped permissions, not column
  encryption (`03` §9 + `07` §4 — `TaxIdentifier.value` is the group's
  only encrypted column).
- **The §2.3 sensitive records are NOT importable in V1** — no
  compensation/bank/tax columns; a mapped column resolving to one
  rejects at `validating`. The encrypted write path stays
  single-surface (§2.3's DEK gate + `07` §10 audit discipline);
  bulk-encrypt import is a future spec, not a Phase-2 flag.
- Unknown columns are ignored with a `column-ignored` warning in
  `summary` — never errors (wide HR exports should import without
  surgery); the mapping UI lists them for explicit binding.
- Org references resolve by normalized `code` (§4.2/4.3) then exact
  name; an unresolvable reference is a row error, never an auto-create
  (imports must not silently mint org structure).
- Lookup-backed columns (`title`, `gender`, `maritalStatus`,
  `employmentType`, `employmentBasis`) accept either a value UUID or the
  exact current label as a human convenience. Resolution is strict
  against currently selectable values in the correct `SYS_*` list through
  the shared Lookup Data contract: malformed, missing, wrong-list,
  inactive, or archived input is a row error; imports never auto-create a
  missing lookup value. The stored value is always the UUID.
- Cell formats are strict: dates are ISO-8601 `YYYY-MM-DD` only (the
  `02` §8 business-date primitives — display locale never leaks into
  stored data); booleans accept `true/yes/1` vs `false/no/0`
  case-insensitively; anything else in a typed cell is a row error,
  never a silent coercion.

### 7.3 Required columns, duplicates, update-vs-insert — [DECIDED]

- **Required:** `firstName`, `lastName`; plus at least one identity
  anchor column — `employeeNumber` or `workEmail`. `startDate` +
  `legalEntity` are required for insert rows (a new Employment needs
  them); they MAY be absent on pure-update rows. Insert rows ALSO
  require `employeeNumber` — `workEmail` is a match anchor, never an
  allocation rule, and `employments.employee_number` is NOT NULL, so a
  new hire's number always comes from the file (`required-empty` at
  `validating`, never an execute-time surprise).
- **Duplicate detection:** match `employeeNumber` (normalized, §2.1)
  first, then normalized `workEmail`. If both anchors appear, they MUST
  resolve to the same employee or the row errors `conflicting-keys`.
  Two rows inside one file sharing an anchor: the later row errors
  `duplicate-in-file` (first wins — predictable, no merge lottery).
- **Update-vs-insert on re-import: matched rows UPDATE; unmatched
  INSERT.** Update writes only columns present AND non-empty —
  **an empty cell never clears a field** (a partial spreadsheet must
  not wipe data; deliberate clearing is an API operation, not an import
  side-effect). Required-field columns error on empty rather than
  write null.
- **Partial commit, per-row atomic:** each row commits or fails
  independently; valid rows land, invalid rows are reported — never an
  all-or-nothing batch (an adoption import that rolls back 4,000 good
  rows for one bad one is the failure mode this rule exists to kill).
  `failed` status is reserved for file/infrastructure-level failure
  (unreadable file, parse blowup, crash); a job with row errors still
  ends `done` — `summary` is the truth-teller. Each row's writes carry
  their own same-tx audit + `employee.hired` outbox event on insert —
  imported hires are real hires (§3.4), the job emits no parallel
  event.
- **Dry-run preview:** `validating` produces the full per-row
  would-insert/would-update/would-error report with NO writes; the
  `importing` step is a separate actor-confirmed action on the stored
  `mapping`. UI SHOULD gate commit on the preview.
- `sendInvite`: when true (job-level flag or column), insert also
  creates an invited `User` principal (`status=invited`, no Account) +
  invite `UserToken` targeted at the employee
  (`03` §3) and binds `userId` — the §2.1 link path (a); the no-mailer
  deployments deliver tokens via the admin-visible invite record (the
  P1-T5/WELCOME_MAILER precedent).

### 7.4 Caps & the job contract — [DECIDED]

- ≤5,000 data rows and ≤10 MB per job; larger files split (batching is
  the operator's move, not silent truncation). One active import per
  tenant — `staged|validating|importing` statuses serialize; a second
  upload queues as a new job or rejects while one is mid-flight.
- The import worker is a **background job** — `adr/0007` cond 11: it
  carries `tenant_id` in the payload and re-establishes context through
  `withTenant()` before any data access (the P1-T2 contract, named +
  owned in P1-T11). It is the phase's first real job surface; the
  runner it lands on serves §3.3's lifecycle sweep and §5.2's sweeps
  too.

## 8. Field-Group Permissions — live + the DEFAULT grants

Field groups are `03` §9 canon; `07` §2 makes field-level control
mandatory. Phase 2 makes them **live**: server-side enforcement on every
read/write of grouped entities and on Employee's grouped columns
(`personalEmail`, `dateOfBirth`, `gender`, `maritalStatus`). `title` is
base employee data; the lookup lists themselves carry no sensitivity
classification, and access to lookup options never substitutes for the
consuming field's group permission.

### 8.1 Permission keys — [DECIDED] (module specs name their keys)

`employee:read` · `employee:write` · `employee:create` ·
`employee:import` · `employee:delete` · `org:read` · `org:write` ·
`team:read` (manager subtree — `03` §9) · per-group
`<group>:read`/`<group>:write` for `compensation`, `financial`,
`identity`, `notes` · `documents:read` / `documents:write` /
`documents:download` (the audit-triggering issuance act). Seed-canon
additions land via the `seed refresh` upgrade path (`phase-1-backlog`
P1-T6 recorded it); `tenant-admin` holds all seeded keys as today.

### 8.2 Semantics

- Group permissions gate the **columns/entities**, not the routes —
  `employee:read` without `financial:read` returns the employee minus
  financial data (omitted, not error, on list/detail reads; a direct
  financial write without the key is 403 `PERMISSION_DENIED`).
- Group keys never grant row visibility alone — they intersect with a
  base read path: a `documents:read`-only principal still 404s on an
  employee row no `employee:read`/`team:read`/self path covers (the
  sub-resource rides the parent's scope first).
- `team:read` scope = the manager's direct-report subtree (§4.4); it
  widens nothing — a scoped read still intersects with the holder's
  granted groups.
- Download audit: `documents:download` issuance writes an `AuditLog`
  row (`03` §9); sensitive-doc reads by non-owners are likewise
  audited.

### 8.3 Default grant matrix — [DECIDED]

Defaults exist so a fresh tenant is *operable*, not open — anything a
role doesn't get here it earns by explicit tenant grant.

| Field group / surface | tenant-admin | manager (subtree) | self-service (own record, `userId` linked) |
|---|---|---|---|
| Base profile (`employee:*` non-grouped fields) | read+write+create+import+delete | `team:read` subtree read | read (self-edit via `13` §1 approval-gated PATCH — Phase-3 mechanism) |
| Org structure (`org:*`) | read+write | read | read (directory subset) |
| `compensation` | read+write | — | read own |
| `financial` | read+write | — | read own **masked** (last-4-class), write via approval-gated PATCH (Phase-3) |
| `identity` | read+write | — | read own, write via approval-gated PATCH (Phase-3) |
| `documents` | read+write+download | — | own non-sensitive read+download + `employeeSubmittable` upload; `sensitive` docs need explicit grant |
| `notes` | read+write | — | — |

Rationale recorded: managers get *presence* (who reports to them, where,
schedule) not *secrets* — compensation/financial/identity/documents/
notes stay HR-grouped by default; self-service gets own-record
transparency except `notes` (notes are about the employee, not for
them) and sensitive documents. Deviating from this table is tenant
configuration — the defaults are the floor, not the ceiling.

Timing note on the self-service write column: `13` §1's approval-gated
PATCH is the *grant target* — the approval mechanism itself rides the
Phase-3 `WorkflowInstance/Task` core (`06` §1, roadmap §2 sequencing
note — the core's minimal shape is `modules/leave.md` §7). Phase-2 ESS
writes cover non-grouped own fields only (§10); grouped self-writes stay
admin-side until that core lands.

### 8.4 Scope bounds & named scope collections — [DECIDED] (P2-T8 ext)

Every `user_roles` binding may carry up to four scope bounds
(`03` §3): `scope_department_id`, `scope_location_id`,
`scope_manager_id`, `scope_group_id`. Set algebra: bounds on ONE row
**intersect** (a group + a location narrows to their overlap); the
resolved sets across an actor's grant rows **union**; an all-NULL
grant resolves `"all"` and swallows any scoped grants beside it.

`scope_group_id` names a **ScopeGroup** — a reusable, centrally
maintained collection of dept/location bounds (`scope_group_members`,
one bound per row, `department_id XOR location_id` CHECK). The point:
a 20-office scope is ONE grant row, not 20, and adding office #21 to
the group widens every grant bound to it with zero `user_roles`
writes — membership expands **live at resolve time**
(`scope_group_members` → member ids → employee ids), never flattened
eagerly, so org churn propagates.

Recorded rulings:

- **Member = node-only.** A department member bounds that dept's
  direct membership — subtree expansion is a deferred "subtree
  groups" flag, not implicit. (`scope_department_id` itself stays
  direct-membership too — verified against
  `listEmployeeIdsByDepartment`.)
- **RESTRICT is the intent.** Member FKs RESTRICT the bound org node
  (`departments`/`locations` can't delete while a group bounds on
  them — force-admin-awareness) and RESTRICT the group (it can't
  delete under members). `user_roles.scope_group_id` RESTRICTs the
  group likewise.
- **`active=false` is the suspend lever** — archive can't fire under
  live `user_roles` bindings, so deactivation is the only way to take
  a bound group's reach away without touching grants. Resolution
  honors it: an inactive (or archived) group expands to ZERO member
  bounds — the bound still counts in the grant's intersect, so
  suspension narrows every bound grant to nobody and can never
  widen one.
- **Lifecycle gates split.** §10 reference profile; **archive** is
  gated on `user_roles` bindings only (members are the group's own
  content and survive for restore); **hard-delete** gates on
  `user_roles` + member rows both (the org-side `references:` count
  names `scopeGroupMember` bounds alongside `userRole` scope bounds).
- **Keys**: `scope-groups:read|write|archive|restore|purge|
  hard-delete` seeded via `seed refresh`; tenant-admin holds all.
  Grant assignment rides the existing user-role write surface —
  `assignUserRole` accepts `scopeGroupId`.
- **Bounded grants do not bound CREATE** — recorded ruling (P2-T13,
  review N5). Scope bounds govern reads/writes on EXISTING rows;
  `employee:create` mints a row that does not exist yet, so there is
  nothing to bound — a department-bounded `employee:create` holder can
  hire anywhere in the tenant by design (the hire's own org placement
  is payload, not scope). Consequence recorded, not hidden: a creator
  who lands the row outside their bounds cannot subsequently read or
  write it — post-create access is scope-gated normally. Bounding
  create (e.g. "hire only into a bound department") is a future
  capability if a real deployment asks; the flat-key check is the
  shipped posture, not a gap.

## 9. Import → Database Notes (migration-shaping detail)

- New tenant-scoped tables carry `(tenant_id, id)` PKs, composite FKs,
  RLS+`FORCE` and `policy-coverage.json` enumeration — the `adr/0007`
  canon of the P1-T1 identity set (`phase-1-backlog` P1-T1).
- Unique indexes: `Employment (tenant_id, employeeNumber)` · `Employment
  (tenant_id, id, employeeId)` as the D26 composite-FK target · `Employee
  (tenant_id, userId)` partial · `TaxIdentifier (tenant_id, employeeId,
  country, type)` · `Address (tenant_id, employeeId, type)` ·
  normalized `(tenant_id, code)` on `LegalEntity` (canon) +
  `Department`/`CostCenter`/`Location` (§4.2/4.3 [DECIDED]) ·
  `Delegation` overlap guard is app-enforced (no clean exclusion
  constraint without an extension — recorded, not demanded).
- Employment-scoped rows declare the D26 composite FK `(tenant_id,
  employment_id, employee_id) → employments (tenant_id, id, employee_id)`;
  compensation and termination retrofits to that shape are implementation
  follow-up, not part of this documentation decision.
- `LifecycleEvent` append-only grant posture per §3.1.

## 10. API & ESS Surface

- Platform REST (`02` §10 conventions — envelope, cursor, idempotency,
  request IDs): `employees` CRUD (`confirmHistorical` on the hire =
  §3.5's former-employee door) + `employments` (`POST
  employees/{id}/employments` = §3.5's ended-period write) +
  `employees/{id}/lifecycle-events` (the §3 write path) · `org/*`
  (entities/departments/positions/grades/cost-centers/locations/
  work-schedules/holiday-calendars) · `employees/{id}/documents` +
  `files/{id}/content` (signed issuance) · `imports` (upload → mapping
  → validate → import → summary) · the §6 row set ·
  `employees/{id}/{compensation,bank-accounts,tax-identifiers}`.
  Compensation reads expose `employmentId`; writes accept it as the
  explicit-stint discriminator whenever D26 resolution requires one and
  always verify that the supplied stint belongs to the path employee.
- **Lookup-backed write/read shapes** [DECIDED — D27]: canonical writes
  accept UUID fields only — `titleId`, `genderId`, `maritalStatusId`,
  `employmentTypeId`, `employmentBasisId`, and row-set `relationshipId`.
  They never accept legacy free text. Read projections may pair each UUID
  with the current semantic label under `title`, `gender`,
  `maritalStatus`, `employmentType`, `employmentBasis`, or
  `relationship`; labels are shared-contract read-time projections, never
  stored mirrors. Inactive or archived values remain readable on retained
  rows but are rejected for new writes. Emergency contacts and dependants
  use their separate relationship lists, so cross-list relationship ids
  reject. Studio host values, ESS rowsets, CSV import, report filtering,
  grouping, columns, and export use the same stored UUIDs and shared
  label-resolution contract. The CSV exact-label convenience resolves to
  a UUID before the write; it is not a legacy free-text storage or wire
  mode.
- **Employee editing is one guarded record** (`02` §10.1) —
  [DECIDED — 2026-12-28]. One `rowversion`, the employee's, covers the
  employee row and its addresses:
  - `GET employees/{id}` adds `rowversion`, `updatedBy {id, name}` and,
    with `identity:read`, `addresses { home, mailing }` (each an address
    or `null`). That address read is audited exactly as
    `GET employees/{id}/addresses` is. The PATCH response and a 409's
    `current` are the same projection. Lists, audit payloads and the ESS
    profile do not carry these fields.
  - `PATCH employees/{id}` requires `expectedRowversion` and accepts
    `addresses { home?, mailing? }` — sparse upserts needing
    `identity:write` — saved with the employee fields in one
    transaction. An invalid address rejects the whole save, with paths
    such as `addresses.home.city`.
  - `PUT` and `DELETE employees/{id}/addresses/{type}` require the
    employee's `expectedRowversion` in the body, bump it, and return the
    new `rowversion` beside `item`.
  - A stale save answers `409 EMPLOYEE_CONCURRENT_MODIFICATION`.
  - A caller holding `employee:write` without a read path gets
    `{ id, rowversion }` from the PATCH, never the record.
  - Custom-field group and rule checks (config-engine §4.2) are part of
    validation, so they run after the version check.
  - Lifecycle events, visibility transitions and self-service saves do
    not check the version (declared on their endpoints, `02` §10.1); nor
    do imports, which run as a job. All of them still bump it.
- **The employee page locks the record while it is edited**
  (config-engine §7.5) — [DECIDED — 2026-12-28]. `/employees/:id` opens
  read-only. Edit, offered with `employee:write`, takes the lock on record
  type `hrm.employee` and loads the latest version; Save, Cancel or
  leaving the page releases it. The lock covers the employee and its
  addresses, like the `rowversion`. Archive, purge and hard delete remove
  it in the same transaction, and erasure removes it with the subject. No
  employee write requires it.
- ESS (`13` §1 — canon contract, embedded deploy per D13 default):
  Phase-2 subset = `GET /bff/v1/me` (+linked employee) ·
  `GET/PATCH /me/profile` — Phase-2 PATCH covers non-grouped own fields
  (`preferredName`, `phone`) + own contacts/dependants rows; `identity`/
  `financial` self-writes route through `13` §1's approval-gated PATCH,
  which lands with the Phase-3 approval core (`06` §1) — until then
  they are admin-side writes. The profile PATCH takes no
  `expectedRowversion` yet and still bumps the employee's · `GET /documents` +
  `GET …/{id}/content` + `POST /documents` (employeeSubmittable only) ·
  `GET /directory` (org-scoped subset — base profile fields only, never
  grouped data) · `GET /team` (manager subtree via `team:read`).
  Leave/attendance/payslip/approval endpoints are their own phases —
  `capabilities` advertisement reflects it (`13` §3).
- Permission keys per §8.1 enforced server-side on every route
  (`07` §2 — hiding UI is not authorization).

## 11. Cross-Cutting Rules

- **Audit**: every state write lands a same-tx `AuditLog` row
  (`03` §8); encrypted/grouped values are redacted in payloads
  (`07` §4); `documents` downloads audited (§8.2); auth telemetry stays
  in `AuthenticationEvent`, never here (`03` §3).
- **Consistency job**: Employee↔active-Employment mirror drift,
  dangling org references, primary-flag violations surface via a
  scheduled consistency check (`03` §12's balance-invariant pattern) —
  rides the same job runner (§7.4).
- **Erasure**: employee rows are tenant-scoped — cond-12 scoped
  erasure/export covers them; crypto-shred of the tenant DEK takes
  `financial`/`identity` ciphertext with it (`03` §9/§11, `14` §5).
  Shipped machinery (P2-T14): ONE registry —
  `ERASURE_MANIFEST` (`03` §11) — drives the runtime-tier purge
  (`purgeEmployeeData`, leave §15's named seam) AND the owner-tier
  subject/tenant erasure engine; a new `employeeId`-keyed table
  registers there once and both tiers pick it up. Subject erasure
  NULLs the recorded pointer set (manager/scope refs) before row
  deletes — no dangling composite refs; `audit_logs` stays
  append-only at subject scope (`03` §11). Retention/legal-hold spec
  precedes the first DSR (`07` §8 — carried gate).
- **Seeds/fixtures**: fictional only (`00` §3, `08` §9) — demo
  employees are invented people.

## 12. Non-Goals (Phase 2)

- Payroll-domain fields and entities (`03` §13, `15`) — comp records
  are payroll's *plugs*, not its engine.
- Leave/attendance/shifts — `03` §§4–6 placeholders consumed by later
  phases; `status=onLeave` transitions are leave-driven (§2.1 —
  `modules/leave.md` §8.4 owns the mechanism).
- Approval routing of lifecycle events — `Termination.workflowInstanceId`
  is the seam (`03` §5); workflows land Phase 3/5 (`06` §1).
- Custom fields on employee entities — Phase-4 `04` scope.
- Org-chart visualisation, letters/doc-gen, probation review — V1.1
  (`05` §1).
- Sensitive-column CSV import (§7.2), approval-gated ESS self-writes on
  grouped fields (Phase-3 approval core, §10), marketplace/premium
  employees modules (`12`), ESS contract endpoints outside the §10
  subset.
- Job-title Lookup Data adoption (`jobTitle` stays free text),
  `EmployeeQualification.title` lookup conversion, automatic creation of
  missing lookup values, relationship value-mapping tables, and
  conversion of skills/qualification types into Lookup Data.
- Contradicting `00` §6 — open items stay open; deviations are
  stop-and-raise (`00` §9), not edits here.
