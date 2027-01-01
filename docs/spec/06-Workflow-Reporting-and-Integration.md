# myOfficeHRM — Workflow, Reporting & Integration

<!--
status: normative
version: 0.3
owner: product owner
depends-on: 00 (D14, D27), 03 (outbox, entities), 05 (§4 pipeline contracts)
last-updated: 2027-01-01
-->

## 1. Workflow Engine

Basic model: `Trigger → Condition → Action → Approval → Notification`

Node types: trigger · condition · approval · notification · update field ·
create task · reject · complete · **timeout** · **escalate**.

Approval nodes carry SLA configuration: reminder at T, escalate to the next
approver (or `03` Delegation) at 2T — reminders and escalations fire via
`ScheduledJob`.

Example — leave: submitted → check type → determine manager (incl.
`03` Delegation for acting approvers) → manager approval → update balance →
notify employee → complete.

Internal engine first (`05`); the **visual designer is premium** (`12`) and
rides on the same definitions — never a second engine.

**One approval abstraction.** Leave, attendance corrections, expenses, and
future modules route through `WorkflowInstance/WorkflowTask` — parallel
per-module approval systems are a review violation.

## 2. Domain Events & Outbox (`00` D14)

Every meaningful state change writes `OutboxEvent` in the same transaction
(`03` §8). The dispatcher drains in-process now; a queue provider later;
webhooks consume it later still. This is *the* integration backbone:

- Workflow triggers subscribe to event types
- Notifications derive from events
- Metering pipeline consumes events → catalog aggregation (`14` §4)
- Cross-module data flow uses events + module interfaces (`05` §4)

## 3. Reporting

Report definition: data source · columns · filters · sorting · grouping ·
aggregation · permissions · output format.

- V1: table reports + CSV export
- Later: Excel, PDF, charts, scheduled reports, email delivery (premium —
  `12`)

**Safety (new)**: reports run against live OLTP + JSONB custom fields —
enforce a **query governor** (cost/time/row limits) and async execution for
heavy exports. Report definitions are declarative — no arbitrary SQL
(`00` §3), and field-group permissions apply to report columns (`03` §9).
Lookup-backed columns are reference projections: filtering/grouping use the
stable Lookup Data UUID while display labels resolve at read time through
the shared contract. Reports never read `lookup_data_*` tables directly;
detailed registry/cell semantics live in `modules/workflow-reporting.md`.

## 4. Notifications

Abstraction over: in-app · email · **push via vendor relay** (`16` §4, D8) ·
SMS later.

Events (from outbox): leave submitted/approved/rejected · employee created ·
document expiring (`EmployeeDocument.expiryDate` drives these — `03`) ·
approval pending · security event · payroll milestones · provisioning events.

Announcements deliver as `Notification` items with category `announcement` —
one in-app channel for all categories (per-user prefs, `03`
NotificationPreference). Later: actionable emails (approve-from-email
links) — named now, specced with the email provider work.

## 5. Provider Interfaces

Business modules never couple to vendors:

`EmailProvider` · `StorageProvider` · `AuthenticationProvider` (SSO packs
implement this, `07`) · `PayrollProvider` (engine is default impl, `15` §2) ·
`AccountingProvider` (GL export, `15`) · `AttendanceProvider` (device
integrations) · `NotificationProvider` · `ESignProvider` (letters/doc-gen,
`05`) · `CalendarProvider` (Google/Outlook, `05`) · `KMSProvider`
(encryption, `07` §4) · `BillingProvider` (subscriptions, invoicing,
payment, dunning — Stripe/Paddle-class impl; **never build invoicing**,
`14` §4)

## 6. Outbound Webhooks & API Design

- `WebhookSubscription` (`03` §8): event types, encrypted secret,
  HMAC-signed deliveries, retry policy
- Platform REST + `13` ESS contract share conventions (`02` §10):
  REST · OpenAPI · stable identifiers · consistent errors · cursor
  pagination · authN/Z · request IDs · versioning strategy

## 7. Plugin Architecture

Plan early, no marketplace in V1 (`00` non-goals). Plugins may provide:
integrations · country/statutory packs (`15`) · modules · UI components ·
providers.

**Security boundary (normative)**: explicit capability grants; untrusted
third-party code is out-of-process or signed-only until a sandbox model
exists (`07` §9). The statutory-pack model (content + bindings, `15` §2) is
the reference for how extensions add power without executing arbitrary code.

## 8. Pipeline Contracts

Cross-module data flow is contractual — the six recorded pipelines
(attendance→payroll, leave→attendance, leave→payroll, expenses→payroll,
offboarding→payroll, comp-mgmt→payroll) live in `05` §4. Integration work
honors them; direct cross-module table reads are violations.
