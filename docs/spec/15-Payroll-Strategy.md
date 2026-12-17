# myOfficeHRM — Payroll Strategy

<!--
status: normative
version: 0.3
class: strategy (entities & contracts named here are normative for the V1.5 build;
                jurisdiction scoring stays open until 00 D10 resolves)
owner: product owner
depends-on: 00 (F6, F12, D2, D10, D14, D26), 03 (§5 employment scoping,
            §13 deferred seam, §10 money rules), 05 (§4 pipeline contracts),
            12 (edition boundary), adr/0011 (employment scoping)
last-updated: 2026-12-18
-->

The "& Payroll" half of the product name. Two commitments define everything
below:

1. **The engine is jurisdiction-agnostic.** All country knowledge lives in
   versioned statutory packs (§2). Country rules are never hard-coded through
   the application — the constitution's configuration boundary applies to
   payroll logic exactly as it does to UI config.
2. **Payroll consumes the pipeline, never the tables.** Inputs arrive through
   the module interfaces and outbox events recorded in `05` §4 — payroll does
   not read attendance, leave, expense, or offboarding tables directly.

---

## 1. Engine Model (jurisdiction-agnostic core)

### Entities (tenant-scoped rows in the business DB — fills the `03` §13 seam)

| Entity | Purpose |
|--------|---------|
| `PayComponent` | Catalog of earnings/deductions/employer-contributions/reimbursements. Typed: `fixed \| formula \| attendance-derived \| statutory` |
| `SalaryStructure` | Component assignments + values per employment stint; defaults via Grade/Position |
| `PayCycle` / `PayPeriod` | Frequency, cut-off, pay date; a cycle covers a defined employee group (entity, location, or explicit PayGroup) |
| `PayRun` | The batch: `draft → calculated → verified → approved → locked → distributed`. A resumable job, not a request-response |
| `PayRunLine` | Per employment stint, per component, computed value — **immutable once locked** |
| `Payslip` | Versioned per-employment artifact: PDF + structured data (template is config-engine surface) |
| `PayrollInput` | Generic input envelope absorbing the pipeline contracts — attendance segments, unpaid leave, expenses, F&F, loans, retro adjustments — carrying the employment stint whenever the input is employment-scoped |
| `YtdAccumulator` | YTD aggregates per employment stint per component-type. Statutory calcs (annualized tax) need YTD, and YTD **snapshots into the run** for reproducibility — this is the hard part, design it first |
| `LoanAgreement` / `LoanRecovery` | Employment-scoped advances/loans: principal, schedule, outstanding balance; recovery emits PayrollInput lines until settled |
| `PayrollJournal` | GL-export artifact per run: account mappings, totals, export status (accounting is a provider integration, `06`) |
| `StatutoryPackVersion` (installed) | Which pack+version each entity/legal-entity pins |

D26 classifies these rows by type, not by module: employment-level inputs,
salary-structure assignments, pay-run lines, payslips, YTD accumulators,
and loan/recovery records are employment-scoped; pay-component catalogs,
cycles/periods/groups, and statutory-pack installation rows are
configuration/reference; PayRun batch/control rows, run-level outputs such
as `PayrollJournal`, and processing events are process machinery.

### Calculation model — the key design decision

Components form a **dependency DAG**: deduction = % of basic; tax = lookup on
taxable income, which is itself a computed component. The engine topologically
sorts and evaluates.

Two binding rules:

- **The formula language is a bounded declarative DSL** — expression
  tree / JSON-logic / CEL-style. **Not JavaScript.** The constitution bans
  arbitrary code execution; an `eval`'d payroll formula would breach the
  non-negotiables *and* become a tenant-data exfiltration vector.
- **Determinism contract**: same inputs + same pack version → identical
  output. Inputs snapshot into the run at calculate-time; re-runs are
  reproducible and auditable. (This is why YTD must snapshot.)

Where a statutory calc genuinely exceeds what the DSL can express, it goes in
the **engine's approved function registry** — engine-side, versioned,
code-reviewed — never in the pack. The pack stays data+bindings; the registry
is the controlled escape hatch.

### Rounding & currency

- Explicit **per-component rounding strategy** (mode + precision) and currency
  minor-unit rules (`03` §10) — rounding is the classic silent-money-leak bug;
  spec it before the first calculation, not after the first mismatched payslip.
- Multi-currency: define the conversion point — rates source, when applied
  (input conversion vs reporting conversion).

### Immutability & corrections

- Locked runs never mutate. Corrections = reversal + adjustment
  (supplemental) run, linked to the original.
- Retro/arrears emerge naturally from effective-dated `CompensationRecord`s:
  a backdated raise produces delta inputs, not edits.
- Every state transition in the PayRun lifecycle is audited (who calculated,
  verified, approved, locked — `07` payroll-event coverage).

## 2. Statutory-Pack Contract (the moat and the seam)

A pack is a **versioned, effective-dated content+rules package** — data and
declarative rule bindings, not executable code (same constitutional line as
the formula DSL).

### Contract outline

- **Declares**: jurisdiction, effective range, pack version, minimum engine
  version.
- **Implements registered extension points**: `incomeTax` ·
  `socialContributions(ee/er)` · `statutoryDeductions` (incl.
  garnishments — court-ordered/authority deductions) ·
  `statutoryLeaveFloors` · `yearEndForms` · `disbursementFileFormat`
  (e.g., WPS SIF, ACH) · `payslipRequiredFields` ·
  `employeeRegistrationFields` (which `TaxIdentifier.type`s a jurisdiction
  requires — feeds `03` §5 validation) · **`seedContent`** — jurisdiction
  leave types, holiday calendar, required `PayComponent`s provisioned into
  the tenant's business-schema scope at pack install.
- **Receives from engine**: employment context — entity, compensation, YTD
  aggregates, attendance/leave aggregates, period — plus the person-level
  identifiers a statute genuinely requires. The engine owns inputs; the
  pack owns country knowledge.
- **Lifecycle**: author → verify (golden vectors) → publish → deprecate.
  Tenant pins pack version; mid-year law changes ship as a new pack version
  with a new effective range.

### Retirement & pension boundary (D26)

The country-neutral Retirement & Pension framework is recordkeeping and
orchestration, not a hard-coded jurisdiction rules engine. Its ownership
split is fixed by `03` §5 / `adr/0011`:

- pension fund membership is **person-scoped** — it survives rehire
  untouched;
- enrolments, elections, and employee/employer contribution records are
  **employment-scoped** — they belong to the stint that created the
  obligation;
- pension scheme/plan definitions are **configuration/reference** —
  reusable setup, never employment history.

`socialContributions(ee/er)` remains a pack-owned extension point.
Jurisdiction packs own rates, caps, eligibility, tax treatment, and
statutory reporting rules. The engine supplies employment context; the
framework stores the membership/enrolment/contribution records those rules
operate over. The system must support Australian superannuation, US 401(k),
UK Workplace Pension, Sri Lankan EPF/ETF, etc., without hard-coding any one
jurisdiction into core. US and UK are design proof points only — launch
sequencing remains D10 (Sri Lanka pack #1, Australia pack #2).

### Trust & contribution model

- Vendor packs are **signed**; installation verifies signature.
- Community packs are authored as data and *can* be contributed — statutory
  content is the best community-contribution surface this product has
  (Frappe proved the model). Golden vectors are what make community packs
  safe to merge: official worked examples as tests.
- **Pack #1 is free** (`12` D2 — free users get a payroll that works);
  packs #2+ are the premium moat.
- **Pack #2 validates the interface.** `05` already says never ship a second
  jurisdiction without it; the reason: two real implementations are what
  prove the abstraction. The pack contract is provisional until two packs
  pass it.

### Adjacent seam — `PayrollProvider`

The engine itself sits behind a provider interface (`06` §6): a tenant could
export inputs to an external payroll (Sage, Xero Payroll, a local bureau)
instead of running the engine. The engine is the *default* implementation,
not the only path — a jurisdiction with no pack can still run HR + payroll
handoff.

## 3. Jurisdiction Selection Rubric (D10 content)

Score candidates against:

| Criterion | Why it matters |
|-----------|----------------|
| Statutory complexity vs interface proof | Complex enough to exercise the pack contract (brackets + contributions + statutory leave), simple enough to ship *correctly* |
| Official documentation quality | English/machine-readable tables + worked examples exist — those examples become golden test vectors |
| Market & segment fit (D12) | SMB density + OSS-HRM adoption in that market |
| Competitive gap | Frappe HR owns India payroll; OrangeHRM is weak everywhere — pick where the free-pack giveaway differentiates |
| Maintenance burden | Rate-change frequency = recurring cost on every pack we maintain |
| Distribution advantage | Markets we can reach first — a jurisdiction we know beats an elegant one we can't sell into |
| Multi-level tax trap | Avoid sub-national tax layering for pack #1 (US: federal + 50 states + local = worst possible first pick) |

**Decided (D10):**

- **Pack #1 = Sri Lanka** (free, V1.5): APIT tax tables · EPF (8%/12%) ·
  ETF (3%) · gratuity provision as F&F input.
  Rationale: distribution edge + cheapest real interface proof.
- **Pack #2 = Australia** (first premium pack, V2): PAYG withholding ·
  Super Guarantee · STP reporting · NES leave floors.
  Rationale: monetization + validates the pack interface (two real
  implementations are what prove the abstraction — §2).
  - ⚠ **STP = live ATO integration dependency** — the first pack with an
    external reporting obligation; implement as a provider-backed sub-scope,
    not pack-internal plumbing.
  - ⚠ **Award interpretation (penalty rates/overtime tiers) is explicitly
    deferred OUT of pack scope** — a separate, much larger domain; attempting
    it inside pack #2 would sink the interface validation. The rule-set /
    interpretation domain is recorded in `05` §3 — award packs reuse the
    pack signing/lifecycle model when that domain lands.

Future packs score on the rubric above. Deliberately deferred: US,
EU countries with council-level variations, India (Frappe's fortress —
revisit as pack #3+).

## 4. Testing & Non-Goals

- **Golden vectors**: every pack ships fixtures built from the tax
  authority's published worked examples — payroll correctness is only
  testable against official arithmetic.
- **Property invariants** on every run: net = gross − deductions; component
  sums reconcile; run totals balance; YTD rollforward consistent.
- **Determinism test**: calculate → snapshot → recalculate → byte-identical
  results.
- **Non-goals**: real-time tax filing APIs, multi-jurisdiction employees,
  equity/RSU compensation, payroll as a standalone product — all Later.

## 5. Open Items

| # | Item | Deadline | Status |
|---|------|----------|--------|
| — | DSL choice (JSON-logic vs CEL vs custom) | engine build start | provisional |
| — | Rounding strategy matrix per component type | engine build start | provisional |
| — | STP/ATO integration dependency (AU pack) | pack #2 build | tracked — §3 |
| — | Pack signing/publishing infra | before first community pack | deferred |
