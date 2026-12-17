# myOfficeHRM — Modules & Feature Roadmap

<!--
status: normative
version: 0.6
owner: product owner
depends-on: 00 (decisions incl. D26), 12 (edition boundary), 15 (payroll
            detail), adr/0011 (employment scoping)
last-updated: 2026-12-18
-->

Two principles govern this document:

1. **Record everything, build in order.** This doc is the *map* — every
   module gets a row with a version bucket and edition tag, even ones that
   never get a build phase. `09` is the *build order*.
2. **Modules are designed as a pipeline, not silos** — see §4. Cross-module
   data flow is a contract, recorded before the modules exist.

Edition tags: `free` / `premium` (per `12` §3 — deviations require a `00`
decision-log entry, not a local edit). A `TBD` tag is a placeholder, not a
deferral of the edition decision: a module whose edition is `TBD` MUST NOT
enter planning or a phase backlog until its free/premium ruling is recorded
in `00` §6.

---

## 1. Version Buckets

### V1 — usable core (self-hosted; **ships fully free** — `00` D2a)
Platform (auth, tenants, users, RBAC, audit, notifications, settings) ·
Employee core (+ compensation records, addresses, lifecycle events) ·
Org structure (legal entities, departments, positions, grades, locations,
cost centers, work schedules, holiday calendars) · Documents ·
Leave (complete: types, policies, accruals, balances, approvals, holidays,
cancellation) · ESS basics · CSV employee import · Configuration engine
(custom fields, forms; reduced UI engine — 2 layouts, theme presets;
menu/dashboard builders may land at V1.1)

**Sequencing note (changed from original doc):** Leave ships before the full
UI-config engine. A configurable shell with no business module is a demo, not
a product — the config engine stays a differentiator without front-loading it.

### V1.1 — operational depth
Attendance core (clock in/out, timesheets, corrections, approval, overtime
approval → TOIL accrual,
kiosk/shared-device clock-in + IP restriction — geo-lite, free tier) ·
Shift basics (templates + assignment — `03` §4 roster seam) ·
Org chart & directory (visual tree over existing manager relations — cheap
win) · Letters & document generation (templates → offer/experience/salary
certificates; e-sign via provider interface) · Probation review workflow ·
Scheduled notifications · Report improvements · Shift basics

### V1.5 — commercial launch (**first revenue surface** — `00` D2b)
Entitlement service live · **SaaS tier** (provisioning, metering, billing,
single-origin tenant selection — `00` F13) · **Payroll framework + statutory pack #1 = Sri Lanka**
(D10) · **Mobile app v1 on ESS/BFF v1** (`13`,
`16`) · SSO/SCIM pack *if D12 lands mid-market-first* · Premium packaging
(private packages + signed tokens)

### V2 — breadth + premium surface
**Statutory pack #2 = Australia** (first premium pack — validates the pack
interface; never ship a second jurisdiction without it) · Recruitment ·
Onboarding · **Offboarding/exit
management** (resignation workflow, exit checklist, clearance, F&F handoff to
payroll, exit interviews) · Expenses & claims · Assets · HR help desk/cases ·
Policy management + acknowledgements · Compensation management (revision cycles,
pay bands) · Benefits administration *(jurisdiction-dependent, premium
candidate)* · Retirement & pension administration *(country-neutral
framework + jurisdiction rules, premium candidate)* · Performance mgmt
(goals, reviews, cycles) ·
Advanced attendance (shifts/roster, geofence, devices) `premium` ·
Visual workflow designer `premium` · Advanced & scheduled reporting `premium` ·
People analytics (headcount, attrition, absence trends) `premium` ·
Multi-company consolidation `premium` · Audit retention/export/legal hold
`premium` · SSO/SCIM `premium` *(if not already pulled to V1.5)* ·
Calendar integrations (Google/Outlook) · Plugin SDK + curated directory

### Later
Light LMS (courses, enrollment, completion) · Grievance/disciplinary case
management · Engagement surveys · Succession planning · Marketplace ·
Third-party BFF adapters (generic-contract goal, `13`) · AI features ·
Broader enterprise integrations

## 2. Module Map

The full map — every recorded module, version, edition, key dependencies.

| Module | Version | Edition | Depends on |
|--------|---------|---------|------------|
| Auth/users/RBAC | V1 | free | business-DB tenant-scoped rows, sessions |
| Audit log | V1 | free (retention/export premium) | — |
| Notifications (in-app/email) | V1 | free (push via relay `16`) | outbox |
| Employees + lifecycle + comp records | V1 | free | org structure |
| Org structure (entities/depts/pos/grades/locs/CC) | V1 | free | LegalEntity |
| Documents + FileObject pipeline | V1 | free | storage provider, AV scan |
| Custom fields/forms | V1 | free | config schema versioning |
| Leave (incl. `unit: day\|hour` — hourly leave) | V1 | free | employees, workflows, holidays |
| ESS web portal | V1 | free | RBAC + employee↔user link |
| CSV import | V1 | free | ImportJob |
| Workflows (internal engine) | V1 | free | outbox events |
| Layouts/theme presets | V1 | free | design tokens |
| Menu/dashboard builders | V1.1 | free | component registry |
| Attendance core | V1.1 | free | WorkSchedule, leave day-status |
| Timesheets | V1.1 | free | attendance |
| Org chart/directory | V1.1 | free | manager relations |
| Letters/doc generation + e-sign | V1.1 | free | template engine, provider iface |
| Contracts — employment contract mgmt, templates + e-sign | V1.1 | free | letters/doc-gen, ESignProvider |
| Probation review | V1.1 | free | lifecycle events |
| Payroll engine + statutory pack #1 (Sri Lanka) | V1.5 | free | comp records, attendance/leave inputs, `15` |
| Entitlement service | V1.5 | — | catalog metadata + tenant-scoped `TenantSetting` cache in business DB |
| SaaS ops (provision/meter/bill) | V1.5 | — | catalog DB, `14` |
| Mobile app v1 + ESS API v1 | V1.5 | bundled/paid per `12` | `13` contract |
| SSO/SCIM | V1.5–V2 | premium | tenant identity model (F7) |
| Recruitment | V2 | free | workflows, letters |
| Onboarding | V2 | free | workflows, documents, letters |
| Offboarding/exit | V2 | free | lifecycle, F&F handoff → payroll |
| Expenses & claims | V2 | free | workflow → payroll component; receipt-photo capture via mobile (`16`) |
| Assets | V2 | free | employee, onboarding/offboarding checklists |
| HR help desk/cases | V2 | free | workflows, notifications |
| Policy management + employee acknowledgements | V2 | free | documents, workflows |
| Time tracking — project/task + client costing | V2+ | free | distinct from attendance timesheets |
| Workforce planning/headcount control (approved vs filled per position) | V2+ | premium candidate | positions, analytics |
| Performance mgmt — goals, reviews, competencies, feedback, cycles | V2 | free | employees, workflows |
| Compensation management | V2 | free | Grade, CompensationRecord |
| Benefits administration | V2+ | premium candidate | jurisdiction pack |
| Retirement & pension administration | V2+ | premium candidate | employment scoping (D26), payroll, jurisdiction pack |
| Statutory pack #2 (Australia) + future packs | V2 | premium | pack interface, `15` |
| Multi-company consolidation | V2 | premium | LegalEntity (F12) |
| Shift basics (ShiftTemplate + ShiftAssignment) | V1.1 | free | WorkSchedule seam (`03` §4) |
| Advanced attendance (roster rotation patterns, open shifts, swap requests, demand mgmt, geofence, devices) | V2 | premium | attendance core, shift basics |
| Visual workflow designer | V2 | premium | workflow engine |
| Advanced/scheduled reporting | V2 | premium | report engine |
| People analytics (headcount, attrition, absence trends) | V2 | premium | report engine |
| Audit retention/export/legal hold | V2 | premium | AuditLog hash chain |
| Calendar integrations | V2 | free | provider interfaces |
| Plugin SDK | V2 | free | provider interfaces, `06` |
| LMS-light | Later | TBD | — |
| Grievance/disciplinary | Later | TBD | case mgmt |
| HSE — health & safety incident log → investigation → regulatory report | Later | free/core | workflows, FileObject |
| Engagement surveys | Later | TBD | — |
| Succession planning | Later | TBD | — |
| Contingent workforce — contractors/vendors, staffing vendors, contractor billing | Later | TBD | — |
| Peer recognition/rewards | Later | TBD | — |
| Whistleblowing — anonymous ethics case intake | Later | TBD | — |
| Earned wage access / salary advance | Later | premium candidate | payroll loans/advances plumbing |
| Pay rule-sets — awards & registered agreements | Later | premium | DSL/DAG engine (`15` §1), time segments (§4) |
| Marketplace | Later | — | plugin security model |
| Third-party BFF adapters | Later | — | `13` stability |

## 3. Payroll-Domain Modules (named explicitly)

The "& Payroll" half of the name requires these to exist as named modules,
not a generic "payroll framework" line — detailed spec in `15`:

- Salary structures & pay components (earnings/deductions catalog)
- Payroll runs, payslips (PDF + distribution)
- Loans/advances with recovery through payroll
- Statutory compliance per jurisdiction (tax, social security) — the pack
  interface is the premium moat
- Accounting journal export / GL integration (provider interface)
- Full & final settlement (consumes offboarding output)
- Payroll approval/lock, re-run/correction, off-cycle runs
- **Pay rule-sets — awards & registered agreements** (classification
  levels, rates, penalties/OT/allowances, time-band rules): award packs =
  vendor-published premium content per industry; EAs = tenant-authored on
  the same schema; the interpretation engine is premium, **Later** — same
  DSL/DAG calculation engine as statutory calc (`15` §1), consumes the
  categorized time segments from §4

## 4. Pipeline Contracts (cross-module data flow)

One line each, recorded now so V2 doesn't redesign V1:

- **Leave → Attendance**: approved leave is a *day-status source*.
  Attendance derives "was this an absence" as scheduled-workday − attendance −
  approved leave. Neither module invents its own answer.
- **Roster → Attendance/Payroll**: day-status resolution is **tri-source** —
  rostered `ShiftAssignment` > `WorkSchedule` pattern > not-scheduled
  (`03` §4). Roster feeds attendance day-status AND the categorized
  payroll segments — the award-interpretation link (§3).
- **Attendance → Payroll**: stint-keyed `AttendanceSegment` rows
  (categorized hours by day-type, time-band, penalty category) are the
  only attendance inputs to payroll runs — consumers aggregate/net them,
  and segmentation exists so award/agreement interpretation (`15`) can
  consume the same dimensions later. Produced via the attendance module's
  public interface, never by payroll reading attendance tables directly —
  and neither module invents its own answer.
- **Leave → Payroll**: approved unpaid leave produces deduction inputs;
  leave **encashment** (cash-out — annual cap or on exit) produces earning
  inputs for the same run.
- **Attendance → Leave**: approved overtime can accrue TOIL/comp-off hours
  into a designated leave-type balance.
- **Expenses → Payroll**: approved claims become non-statutory pay
  components in the next run.
- **Offboarding → Payroll**: the exit checklist terminates in an F&F
  settlement the payroll run consumes.
- **Compensation management → Payroll**: approved revision cycles write new
  `CompensationRecord` rows; payroll reads compensation only from there.
- **Retirement/Pension ↔ Payroll**: employment-scoped enrolments and
  elections are payroll inputs; calculated employee/employer contribution
  outcomes are employment-scoped contribution records. Jurisdiction rules
  stay in statutory packs (`15` §2); pension fund membership remains
  person-scoped and scheme/plan definitions remain configuration (D26).

Every pipeline contract for an employment-scoped record carries
`employmentId` as its ownership key; `employeeId` may ride along as the
D26 consistency guard or a person-centric display/filter convenience, but
it is never the ownership key.

Mechanism: modules publish domain events via the outbox (`03` §8, `00` D14)
and expose read interfaces; cross-module table reads are a review violation.

## 5. Scope Discipline

- Build the platform and config engine strong before adding business-module
  count — but V1 *must* contain one complete business flow (leave).
- Premium tags follow `12` §3 exactly; proposing a new premium tag is a
  `00` decision-log change.
- Statutory/localization rules live in modular policy components, never
  hard-coded through the app (leave now, payroll later).
- Do not attempt: every country's legislation, every attendance vendor,
  every HR module — provider interfaces absorb the long tail.
- **Payroll bureau / multi-client (PEO) mode is out of scope** — a different
  business model; multi-company consolidation ≠ bureau.
- **Project management is out of scope** — time tracking (`timetrack`) feeds
  PM tools; it doesn't become one.
- **Award interpretation is a named premium domain** — explicitly NOT in
  statutory pack #2 scope (`15` §3 already defers it).
