# myOfficeHRM — Database & Data-Access Design

<!--
status: normative
version: 1.14
owner: product owner
depends-on: 00 (F6–F8, F12–F14, D18), adr/0007 (placement + RLS conditions)
last-updated: 2026-12-10
-->

Replaces the original doc 03. The tenancy model is **a shared business DB
with PostgreSQL row-level security** (`00` §6 F6, `adr/0007`). Two logical
schema sets exist — the catalog schema (platform-global metadata, one per
deployment) and the business schema (tenant-scoped rows, one shared schema
for all tenants). One physical PostgreSQL database is the
default-compatible minimum: managed tiers cap databases per instance (free
tier = 1), so the core default must not require two physical DBs. Separate
physical DBs for catalog and business are optional topology, never
required.

ORM note: **Drizzle** (`00` §6 F10, decided 2026-11-23 — `adr/0003`,
measured spike). This document specifies the data model; access-layer
mechanics are in `02`.

---

## 1. Catalog + Business Model

```text
┌────────────────────────────────────────────────────────────┐
│  one physical PostgreSQL database (default-compatible min)  │
│                                                            │
│  ┌─────────────────────┐    ┌────────────────────────────┐ │
│  │  catalog/platform   │    │  business schema           │ │
│  │  tables             │    │  (tenant-scoped rows, RLS) │ │
│  │  - tenants          │    │  - users                   │ │
│  │  - identity stub    │    │  - employees               │ │
│  │  - platformuser     │    │  - config                  │ │
│  │  - entitlements     │    │  - audit                   │ │
│  │  - metering         │    │  - sessions                │ │
│  │  (platform-global:  │    │  (tenant_id NOT NULL on    │ │
│  │   no RLS policy;    │    │   every row — RLS+FORCE)   │ │
│  │   tenant_id is a    │    │                            │ │
│  │   plain ref to      │    │                            │ │
│  │   Tenant, never an │    │                            │ │
│  │   isolation key)   │    │                            │ │
│  └─────────────────────┘    └────────────────────────────┘ │
└────────────────────────────────────────────────────────────┘
```

Rules:

- **No cross-domain foreign keys and no cross-domain JOINs.** Anything a
  tenant query must JOIN lives in the business schema. Reference data
  (e.g. country lists, statutory-pack content) is replicated into the
  business schema, not shared from catalog — the boundary holds whether
  catalog and business share one physical DB or two.
- **The business schema contains each tenant's complete world as
  tenant-scoped rows** — users, credentials, employees, config, audit,
  sessions. Isolation is engine-enforced (RLS), not physical; per-tenant
  ops are scoped row export/delete/crypto-shred (§11).
- **Catalog/platform tables are NOT tenant-scoped** (`adr/0007`) — they
  carry no RLS policy; a `tenant_id` column where present
  (`IdentityStub`, `Entitlement`, `UsageRecord`, `ProvisioningJob`) is a
  plain reference to `Tenant`, never an isolation key. They are
  platform-global by definition. Catalog data is either platform-owned or
  a derived index:
  IdentityStub can be rebuilt by scanning business-schema user rows; if it
  drifts, direct tenant auth still works (fail-open to auth, never a
  lockout).
- **Catalog never stores HR/payroll business data** — tenant metadata
  only: `Tenant`, `IdentityStub`, `Entitlement`, metering/operator
  metadata.
- Every tenant-scoped row carries `tenant_id NOT NULL` (F14 — now the
  mandatory isolation key, the RLS predicate column; also uniform
  repository code, self-describing domain events, and analytics exports).

## 2. Catalog Schema — Platform-Global Entities

All tables here are platform-global: no RLS policy (`adr/0007`). A
`tenant_id` column where present (`IdentityStub`, `Entitlement`,
`UsageRecord`, `ProvisioningJob`, `TenantDek`) is a plain reference
to `Tenant` — never an isolation key.

### Tenant
```text
id
slug                    -- used for subdomain-per-tenant on SaaS
name
status                  -- provisioning | active | suspended | deleting
region                  -- data-residency routing for dedicated tier
planCode
createdAt
updatedAt
deletedAt
```

No `dbName`/`dbHostRef`/`schemaVersion` — there is one shared business
schema at one version per deployment (`adr/0007`).

### IdentityStub
Derived index for org discovery on the hosted tier (F7). Minimal PII — email
only, no credentials.

```text
id
normalizedEmail         -- unique per (normalizedEmail, tenant_id)
tenant_id
userId                  -- nullable; last-known business-schema User id
createdAt
```

`userId` is a **value reference only — no cross-domain FK** (§12 rule): it
exists for reconciliation precision (find stub rows by user, not just
email). Uniqueness stays `(normalizedEmail, tenant_id)`, never `userId`;
the rebuild path is unchanged.

### PlatformUser / PlatformSession
Vendor operator accounts — never tenant users. Separate auth domain with its
own audit trail. Field shape mirrors User/Session (§3).

### Entitlement
```text
id
tenant_id
planCode
features                -- JSONB resolved feature flags
licenseTokenId          -- reference to signed token where applicable
validUntil
createdAt
updatedAt
```

### UsageRecord
Metering for PEPM billing and plan enforcement.

```text
id
tenant_id
period                  -- e.g. 2026-11
metric                  -- activeEmployees | adminUsers | storageBytes | ...
value
recordedAt
```

### ProvisioningJob
Provisioning is `INSERT tenants` + tenant-scoped seed + retryable external
side effects — it **never creates databases**. The job coordinates the
tenant row, initial admin seed, `IdentityStub`, entitlement snapshot, and
welcome flow, and provides retry/resume semantics for the steps that can
fail outside the transaction (stub write, welcome notification,
entitlement fan-in).

```text
id
tenant_id
step                    -- insertTenant | seed | registerStub | entitlement | welcome | activate
status                  -- pending | running | done | failed
error
attempts
createdAt, updatedAt

UNIQUE (tenant_id, step)  -- one row per step: the claim is a
                          -- compare-and-set UPDATE on it (P1-T5).
                          -- `attempts` counts claims, not failures;
                          -- stale `running` rows are reclaimable.
```

### PlatformAuditLog
Platform-domain audit: operator logins, provisioning actions, entitlement and
tenant-lifecycle changes. Same hash-chained shape as tenant AuditLog (§8)
minus `tenant_id` — the chain is **global**: one `seq` sequence
(`UNIQUE (seq)`) and one `prev_hash` linkage across the whole table, one
advisory-lock key for appends. Same append-only grant posture
(`SELECT, INSERT` for `app_runtime`).

### PlatformSetting
Key/value platform configuration.

### TenantDek
```text
id
tenant_id               -- FK → Tenant ON DELETE CASCADE: tenant
                        -- deletion shreds key material by construction
                        -- (crypto-shred primitive, §11/14 §5, adr/0007
                        -- conds 10+12). Plain Tenant reference — never
                        -- an isolation key.
purpose                 -- 'fields' = the §9 sensitive-field DEK;
                        -- leaves room for later key kinds
wrapped_dek             -- 'kek1.<iv>.<tag>.<ct>' — the DEK sealed under
                        -- the KEK; the ONLY DEK form that may persist
kek_id                  -- the provider's key id for the seal — a
                        -- mismatch vs the live KEK = rotate-me (07 §4)
status                  -- 'active' | 'retired' (mid-rotation
                        -- stragglers; decrypt may still read them)
created_at, rotated_at

UNIQUE (tenant_id, purpose) WHERE status='active'
                        -- exactly one write DEK per tenant+purpose;
                        -- the claim primitive concurrent provision
                        -- resolves on
```

Wrapped per-tenant DEKs for envelope encryption (§9, `adr/0007` cond
10). Catalog placement is deliberate by the §2 rule: these rows are
platform-operated key material — generated, wrapped, rotated and
shredded under the deployment's KEK — not data the tenant's
application logic owns. The KEK itself is NEVER a row (`07` §4:
env/sealed config). Placement is also the isolation bound: business
code has no path to the platform executor, so the store is reachable
only through the `KMSProvider`/`TenantDekService` seam.

## 3. Business DB — Identity & Access (tenant-scoped)

### User
```text
id
tenant_id
email                   -- display form; uniqueness is on normalizedEmail
normalizedEmail         -- unique per (tenant_id, normalizedEmail)
emailVerifiedAt         -- null until verified
passwordHash
displayName
status                  -- invited | active | disabled
failedLoginAttempts     -- reset on success / lockout expiry
lockedUntil             -- null while unlocked
lastPasswordChangeAt
mfaEnabled
totpSecret              -- encrypted at rest
lastLoginAt
createdAt
updatedAt
```

`failedLoginAttempts`/`lockedUntil` implement
`PasswordPolicy.lockoutAttempts`/`lockoutDurationMinutes`, and
`lastPasswordChangeAt` implements `expiryDays` (`07` §1 — the policy knobs
existed but the state columns to enforce them did not). `status=invited`
is backed by `UserToken` below.

### PasswordHistory
Implements `PasswordPolicy.historyCount` (follow-on gap): the outgoing
hash is appended on password change or reset; the last N hashes are
checked on reuse.

```text
id
tenant_id
userId
passwordHash
createdAt
```

### UserToken
Invitation, password-reset and email-verification tokens share one shape —
implemented as a single entity:

```text
id
tenant_id
userId?                 -- an invite may precede the User row
email?                  -- invite targeting
employeeId?             -- invite targeting
type                    -- invite | passwordReset | emailVerify
tokenHash               -- hashed at rest; raw token never stored
expiresAt
usedAt                  -- null until used
invitedBy?              -- invite only
acceptedAt?             -- invite only
status                  -- pending | used | revoked | expired
createdAt
```

Merged deliberately — the three shapes are identical: one table, one RLS
policy, one migration set. Per-type audit columns were considered and
rejected as unneeded at V1. `User.status=invited` now has its backing
store.

### Role / Permission / RolePermission / UserRole
```text
Role:           id, tenant_id, key, name, description, isSystem, createdAt
Permission:     id, tenant_id, key (resource:action, e.g. employee:read,
                compensation:read, field:salary:read), description
RolePermission: roleId, permissionId
UserRole:       id, tenant_id, userId, roleId,
                scopeDepartmentId?, scopeLocationId?, scopeManagerId?,
                scopeGroupId?
                -- nullable now; enables dept/location/manager/group-scoped
                -- roles later without migration. scopeManagerId powers
                -- team:read — resolves to the direct-report subtree via
                -- Employee.managerId. scopeGroupId names a reusable scope
                -- collection (ScopeGroup below) — assign once, maintain
                -- centrally; membership resolves LIVE at read time, never
                -- flattened into user_roles.
                -- The scope-unique (tenant_id, user_id, role_id,
                --   scope_department_id, scope_location_id, scope_manager_id,
                --   scope_group_id) is NULLS NOT DISTINCT — identical
                --   bindings collapse.
                -- TRANSITION (user_roles scope-group expand-contract): the prior
                --   six-column unique (no scope_group_id) is KEPT as a
                --   second arbiter — old writers' ON CONFLICT infers
                --   by exact column match, so dropping it mid-rollout
                --   fails N−1 provisioning. Window constraint: one
                --   (user, role, dept, loc, mgr) key admits at most
                --   ONE group binding until the contract migration
                --   drops the old unique after all old writers retire.

### ScopeGroup / ScopeGroupMember   (named scope collections — P2-T8 ext)
```text
ScopeGroup:       id, tenant_id, name, nameNormalized (GENERATED —
                  live-only partial unique), description,
                  active, deletedAt, purgedAt, createdBy, updatedAt
                  -- §10 reference profile; archive is gated on
                  -- user_roles bindings ONLY (members are the group's
                  -- own content); hard-delete gates on both.
ScopeGroupMember: id, tenant_id, scopeGroupId (RESTRICT),
                  departmentId | locationId, createdAt
                  -- ONE bound per row — exactly-one-of CHECK; composite
                  -- FKs to departments/locations RESTRICT (a referenced
                  -- org node can't be deleted while a group bounds on
                  -- it). Partial uniques dedupe one bound per
                  -- (group, target). Member = NODE-ONLY (no subtree
                  -- expansion — a deferred "subtree groups" flag could
                  -- widen a member later).
```
A grant's bound set is `scope_department ∩ scope_location ∩
scope_manager ∩ scope_group` — bounds on ONE row INTERSECT; across
grant rows the resolved sets UNION (unchanged model). An unbounded
grant still resolves "all". Group membership expands live:
`scope_group_members` → member ids → `listEmployeeIdsByDepartment`/
`…Location` — adding a member widens every grant bound to the group
with zero `user_roles` writes.

### Session
```text
id
tenant_id
userId
refreshTokenHash        -- hashed at rest; raw token never stored
deviceInfo
userAgent
ip
createdAt
lastUsedAt
expiresAt
revokedAt               -- null while active
revokedReason?          -- user-signout | admin-revoke | reuse-detected | expired | credential-change
```

Session lifecycle: expiry + rotation on use; revocation sets `revokedAt` +
`revokedReason`. Admin "active sessions" views and security-event audit read
this table (`07`). `deviceInfo` is kept — a rename to `deviceName` was
considered and rejected; the field may carry richer structure than a name.

### MfaRecoveryCode
`07` §1 requires MFA for privileged roles — without recovery codes the
only path back in is platform lockout.

```text
id
tenant_id
userId
codeHash                -- hashed at rest; raw code never stored
usedAt                  -- null until consumed
createdAt
```

### ApiKey
```text
id
tenant_id
name
keyHash
scopes                  -- JSONB permission keys
expiresAt
lastUsedAt
createdBy
createdAt
```

### AuthenticationEvent
Login auditing (`07` §1): auth attempts land here, success or failure.

```text
id
tenant_id
userId                  -- nullable: failures may not resolve to a user
eventType               -- login | logout | mfa-challenge | token-refresh | ...
success
failureReason
ip
userAgent
createdAt
```

Deliberately separate from `AuditLog` (§8, org domain): auth telemetry has
a different volume/retention profile and feeds security-activity views —
org audit is not the sink for it. Rows are written post-resolution —
pre-tenant-resolution auth failures are platform-side telemetry.

### PasswordPolicy
Tenant-level policy enforced by the auth module (`07` §1) — org-configurable,
not a product constant.

```text
id
tenant_id
minLength
requireUppercase
requireLowercase
requireDigit
requireSpecial
expiryDays
historyCount
lockoutAttempts
lockoutDurationMinutes
updatedAt
```

## 4. Business DB — Organisation (tenant-scoped)

Every entity in this section is a **lifecycle entity** per §10 — the
shapes below omit the conventional `active`, `deletedAt`, `purgedAt`,
`createdBy` columns they all carry (Holiday included; the
`Holiday → HolidayCalendar` FK is `RESTRICT`, not cascade).

### LegalEntity  (F12 — multi-company lives here)
```text
id
tenant_id
name
code                    -- short org code; unique (tenant_id, code)
businessRegistrationNumber
taxNumber               -- distinct from registration no.; payroll needs
                        -- the tax identifier
logoFileObjectId        -- → FileObject (§8); payslip/letterhead branding
country
currencyCode
timezone
parentEntityId          -- nullable; entity groups inside one tenant
active
createdAt
updatedAt
```

`code` is the human-facing lookup key — `unique (tenant_id, code)` per §11
(tenant-scoped uniques include `tenant_id`), enforced on the **normalized**
form (uppercased + trimmed — `'hq'` and `'HQ'` are the same code).
Normalization is a generated column or an app-layer rule — decided at
schema authoring; the constraint itself is normative.

### Department / Position / Grade / CostCenter / Location
```text
Department:  id, tenant_id, legalEntityId?, name, code, parentDepartmentId,
             managerId?, active
Position:    id, tenant_id, title, code, departmentId?, gradeId?, active
Grade:       id, tenant_id, name, rank           -- job level/band
CostCenter:  id, tenant_id, code, name, legalEntityId?
Location:    id, tenant_id, name, code, country, timezone, address
```

### WorkSchedule
```text
id
tenant_id
name
weeklyPattern           -- JSONB day-of-week → working hours
hoursPerWeek
timezone
```

### ShiftTemplate / ShiftAssignment  (roster seam — build V1.1, `05`)

A dated assignment overrides the `WorkSchedule` pattern for that date —
this is the third source in day-status resolution (`05` §4).

```text
ShiftTemplate:   id, tenant_id, name, startTime, endTime, breaks (JSONB),
                 color
ShiftAssignment: id, tenant_id, employeeId (nullable = open shift), date,
                 shiftTemplateId, status
```

### HolidayCalendar / Holiday
```text
HolidayCalendar: id, tenant_id, name, country, region, active
Holiday:         id, tenant_id, calendarId, date, name, type
```

## 5. Business DB — People (tenant-scoped)

### Employee
```text
id
tenant_id
employeeNumber          -- denormalized current number (see Employment)
userId                  -- nullable FK → User (login optional; F7)
legalEntityId
firstName
middleName
lastName
preferredName
workEmail
personalEmail           -- field-group restricted
phone
dateOfBirth             -- field-group restricted
status                  -- active | onLeave | suspended | separated
departmentId
positionId
locationId
managerId
workScheduleId
holidayCalendarId
customFields            -- jsonb NOT NULL DEFAULT '{}' — the Phase-4
                        -- custom-field value store (config-engine §4.1,
                        -- F-CONFIG-3): keyed by custom_field_definitions.key,
                        -- values die with the host row (§11 needs no
                        -- values-table entry)
rowversion              -- bigint NOT NULL DEFAULT 1 — optimistic-
                        -- concurrency token (`02` §10.1): every repo
                        -- update helper bumps rowversion = rowversion + 1
                        -- inside the conditional UPDATE; convention
                        -- applies to every mutable domain row
createdAt
updatedAt
```

### Address
```text
id
tenant_id
employeeId
type                    -- home | mailing | work
line1
line2
city
state
postalCode
country
```

### Employment  (effective-dated history, as before)
```text
id
tenant_id
employeeId
legalEntityId
employeeNumber          -- unique per (tenant_id, employeeNumber)
employmentType
employmentBasis
startDate
endDate
probationEndDate
confirmationDate
status
jobTitle
departmentId
positionId
gradeId
costCenterId
locationId
managerId
createdAt
updatedAt
```

`employeeNumber` lives per employment period (rehire = new number, same
person); `unique (tenant_id, employeeNumber)` on Employment — number reuse
for a *different* person is not supported. `Employee.employeeNumber` stays
as the denormalized current number, updated on employment change (list/grid
reads don't join). `LifecycleEvent` still logs probation/confirmation
transitions — the dates here are queryable denormalized state.

### LifecycleEvent
Transition log complementing Employment history — probation, confirmation,
promotion, transfer, suspension, resignation, termination, rehire.

```text
id
tenant_id
employeeId
type
effectiveDate
payload                 -- JSONB from/to values
reason
actorId
createdAt
```

### Termination
Per-employment (not per-employee) — drives payroll final settlement and
offboarding.

```text
id
tenant_id
employmentId
terminationDate
lastWorkingDate
reasonCode
reason
noticePeriodDays?
actorId                 -- who performed the termination
workflowInstanceId?     -- approval-workflow routing lands here later
                        -- without migration (LeaveRequest pattern)
createdAt
```

Termination holds the structured record; `LifecycleEvent` still logs the
transition event — not redundant, different jobs.

### CompensationRecord  (field-group: `compensation` — restricted)
```text
id
tenant_id
employeeId
effectiveFrom
effectiveTo
amountMinor
currencyCode
payFrequency            -- hourly | monthly | annual
reason                  -- hire | review | promotion | correction
supersedesId            -- the row a `correction` replaces; NULL otherwise.
                        -- written at INSERT on the new row, never edited —
                        -- `supersededBy` is derived at read (P2-T10)
actorId
createdAt
```

### BankAccount  (field-group: `financial` — restricted + encrypted)
```text
id
tenant_id
employeeId
accountHolder
accountNumber           -- encrypted at rest
accountNumberLast4      -- plaintext display column — the masked self-read
                        -- (`financial` self = read:masked) never decrypts
                        -- (P2-T10)
routingCode             -- encrypted at rest
bankName
currencyCode
isPrimary
createdAt
updatedAt
```

### TaxIdentifier  (field-group: `identity` — restricted + encrypted)
```text
id
tenant_id
employeeId
country
type                    -- nationalId | taxId | passport | workPermit
value                   -- encrypted at rest
expiryDate
createdAt
```

### EmployeeDocument
```text
id
tenant_id
employeeId
fileObjectId            -- → FileObject (§8)
documentType
issuingCountry
expiryDate              -- drives "document expiring" notifications
sensitive               -- field-group restricted when true
employeeSubmittable     -- per documentType; enables ESS self-upload
createdAt
updatedAt
```

ESS self-upload path (`13` §1): `POST /documents` creates a `FileObject`
through the same AV pipeline, then an `EmployeeDocument` of a
`documentType` flagged `employeeSubmittable`.

### EmployeeNote / EmergencyContact / EmployeeDependent / EmployeeSkill / EmployeeQualification
Shapes as in the original doc; all tenant-scoped. EmployeeNote content is
field-group `notes`-restricted by default.

`EmployeeSkill`/`EmployeeQualification` type their free-text fields
through **tenant catalogs** (the tenant-catalog pattern —
`employee-core` §6 records it as the repeatable rule): `EmployeeSkill`
carries `skillId` → `Skill` (NOT NULL, RESTRICT), `EmployeeQualification`
carries `qualificationTypeId` → `QualificationType` (NOT NULL, RESTRICT)
while `title` stays free text (type is the class, title is the
specifics).

### Skill / QualificationType — tenant catalogs (reference entities)
Curatable per-tenant vocabularies the §6 row set types through; the V2
rule for every curatable string-domain — never a polymorphic catalog
table, two concrete tables.

```text
id
tenant_id
name                    -- display, user-supplied
name_normalized         -- GENERATED lower+trim+collapse-ws(punct→space)
category                -- skills only, nullable free text
is_default              -- picker-suggestion visibility ONLY, never an approval state
merged_skill_id         -- skills: nullable self-FK → skills.id, redirect tombstone
merged_type_id          -- qualification_types: nullable self-FK → qualification_types.id
active, deleted_at, purged_at, created_by, updated_at   -- §10 reference profile
```

- `UNIQUE (tenant_id, name_normalized) WHERE deleted_at IS NULL` — the
  namespace is live-rows-only: `name_normalized` is a search key, never
  a §10-reserved code; archiving releases it.
- One-hop merge pointer: `merged_*_id` redirects to the surviving row;
  merge-into-archived is forbidden (no chains).
- Catalogs tighten §10's archive rule: a REFERENCED catalog row cannot
  archive — merge repoints references first (RESTRICT backstops).
- `is_default` flips picker visibility only; profile display never
  filters on it. The three emergent states are `{live, default}` =
  suggested, `{live, non-default}` = usable-unsuggested, `{archived}` =
  gone-or-merged — no status enum.

### Delegation
Acting-approver coverage (leave/AO delegations).

```text
id
tenant_id
delegatorId             -- employeeId
delegateId              -- employeeId
scope                   -- leaveApprovals | attendanceApprovals | all
fromDate
toDate
active
```

## 6. Business DB — Leave (tenant-scoped)

### LeaveType
```text
id
tenant_id
code
name
paid
color
requiresAttachment
allowHalfDay
allowNegativeBalance
unit                    -- day | hour (F-LEAVE-1 — the type is the sole
                        --   denomination point; NOT NULL DEFAULT 'day',
                        --   code_normalized reserved forever)
active
```

### LeavePolicy
Accrual and eligibility rules; versioned by effective dates so mid-year policy
changes don't rewrite history.

```text
id
tenant_id
leaveTypeId
name
accrualRate
accrualFrequency        -- none | monthly | yearly | perPeriod
prorationRule
carryoverCap
carryoverExpiryMonths
eligibility             -- JSONB criteria (entity, tenure, employmentType)
effectiveFrom
effectiveTo
```

### LeaveEntitlement / LeaveBalance / LeaveRequest / LeaveAdjustment
```text
LeaveEntitlement: id, tenant_id, employeeId, leaveTypeId, period, amount,
                  carriedOver, sourcePolicyId
LeaveBalance:     id, tenant_id, employeeId, leaveTypeId, period,
                  entitled, taken, pending, adjusted   -- materialized
LeaveRequest:     id, tenant_id, employeeId, leaveTypeId, startDate, endDate,
                  startHalf?, endHalf?, unit (day|hour), hours?,
                  amount,             -- materialized charge, frozen at submit
                                      --   (F-LEAVE-2, numeric(10,2))
                  reason, attachmentFileObjectId?,
                  status (draft|submitted|approved|rejected|cancelled),
                  workflowInstanceId, decidedBy, decidedAt,
                  idempotencyKey?     -- partial unique (F-LEAVE-3 — the
                                      --   13 §5 replay contract)
LeaveAdjustment:  id, tenant_id, employeeId, leaveTypeId, period, amount,
                  reason, actorId, createdAt
```

### AttendanceCorrection  (placeholder — attendance core lands V1.1, `05`)

Routes through `WorkflowInstance` like other approvals — the correction is
a workflow decision, not a direct edit.

```text
id
tenant_id
employeeId
clockEventId / date
requestedInAt
requestedOutAt
reason
status
workflowInstanceId
```

## 7. Business DB — Configuration Entities (tenant-scoped)

Carried over from the original doc — `CustomFieldDefinition`,
`FormDefinition`/`FormSection`/`FormField`, `Dashboard`/
`DashboardWidget`, `MenuDefinition`/`MenuItem`, `ThemeDefinition`/`ThemeToken`,
`WorkflowDefinition`/`WorkflowVersion`/`WorkflowNode`/`WorkflowTransition`/
`WorkflowInstance`/`WorkflowTask`, `ReportDefinition` — with two additions:

- Every definition table gains `schemaVersion` — config-as-data must survive
  product upgrades; migrations touch definitions as well as tables (`04`,
  `14`).
- `CustomFieldValue` is **retired** — the provisional polymorphic shape
  (`entityType` + `entityId`) never ships. The Phase-3/4 evaluation
  resolves to **a JSONB column on the host entity** (config-engine §4.1,
  F-CONFIG-2): `employees.custom_fields jsonb NOT NULL DEFAULT '{}'`
  keyed by `custom_field_definitions.key`. Uniqueness is structural — one
  value per field per host row by construction (the canon rule stands
  satisfied semantically: `key`↔`fieldDefinitionId` is 1:1 and keys are
  unique per object); typed coercion is native to JSONB; values ride the
  host row for erasure/export. No `custom_field_values` table exists.

### WorkflowInstance / WorkflowTask (Phase-3 minimal approval core)

The Phase-3 shape mirrors `spec/modules/leave` §7.1 verbatim (F-LEAVE-4 —
this is the recorded next-edit mirror): one linear `approval` task per
instance; `workflowDefinitionId` stays NULL until the Phase-5 definitions
graph backfills it; `subjectType`/`subjectId` bind the subject BY VALUE —
polymorphic, no FK (the `IdentityStub.userId` precedent — §12's
composite-FK exception class is for independently-owned history only).
ONE live process per subject: `UNIQUE (tenant_id, subjectType, subjectId)
WHERE status='pending'`.

```text
WorkflowInstance:  id, tenant_id, type, workflowDefinitionId?,
                   subjectType, subjectId,      -- value refs, NO FK
                   requestedBy?,                -- NULL = system
                   status (pending|approved|rejected|cancelled),
                   createdAt, completedAt
WorkflowTask:      id, tenant_id, workflowInstanceId,
                   sequence, kind ('approval'),
                   assigneeEmployeeId?,         -- NULL = parked
                   status (pending|approved|rejected|skipped|cancelled),
                   decidedBy?, decidedAt?, comment?,
                   decisionIdempotencyKey?      -- partial unique (F-LEAVE-3)
```

### Announcement
```text
id
tenant_id
title
body
audience                -- all | department | location | role
publishAt
expiresAt
authorId
```

## 8. Business DB — Platform Entities (tenant-scoped)

### AuditLog  (org domain)
```text
id
tenant_id
seq                     -- chain position; UNIQUE (tenant_id, seq)
actorId                 -- nullable: system events have no actor
actorType               -- user | apikey | system
action
entityType
entityId
timestamp
changedFields
previousValues          -- JSONB, redacted for encrypted fields
newValues               -- JSONB, redacted for encrypted fields
requestId
ip                      -- inet
userAgent
prevHash                -- hash-chain for tamper evidence
hash                    -- NOT NULL
```

Chain mechanics (P1-T7): the hash chain is **per-tenant** — `prev_hash`
links within `tenant_id` only, and `seq` is the tenant's contiguous
chain position. Appends serialize on a transaction-scoped advisory lock
keyed by chain scope (`pg_advisory_xact_lock` on a hash of the scope);
`UNIQUE (tenant_id, seq)` is the structural backstop if the lock is
skipped. The audit row commits in the SAME transaction as the state
change it records — a post-commit emitter would leave unaudited writes.

Grant posture: `app_runtime` holds `SELECT, INSERT` only — **not**
UPDATE/DELETE. Row mutation is the very vector the chain exists to
detect, so the runtime role cannot reach it; the per-table grant
exception is declared in `policy-coverage.json` (`grantExceptions`) and
enforced by `migrate drift`. `PlatformAuditLog` carries the same
posture. The honest bound: a DB-level attacker (owner/superuser)
rewriting the whole tail can re-chain — the mechanism is
tamper-EVIDENCE against ordinary edits, not tamper-proof against a
database owner (docs/architecture/audit.md).

### OutboxEvent  (D14 — transactional outbox)
Written in the same transaction as the state change; dispatcher drains to
in-process handlers now, queue later, webhooks later still.

```text
id
tenant_id
type                    -- e.g. leave.approved, employee.created
payload                 -- JSONB
occurredAt
dispatchedAt
attempts
lastError
```

### Notification
```text
id
tenant_id
userId
type
channel                 -- inapp | email | push
payload
readAt
deliveryStatus
createdAt
```

### NotificationPreference
Per-user channel/category settings. Category `security` is **never
suppressible** — security events always deliver.

```text
id
tenant_id
userId
category                -- approval | leave | security | announcement | ...
channel                 -- inapp | email | push
enabled
```

### NotificationTemplate
Tenant-editable notification copy per channel and locale — `locale` is
mandatory: i18n is a foundation (`02` §8).

```text
id
tenant_id
key                     -- e.g. leave.approved, invite.sent
channel                 -- inapp | email | push
locale
subject?                -- email only
body
active
createdAt
updatedAt
```

Unique per `(tenant_id, key, channel, locale)`. Placed here (a runtime
table) rather than `studio/` definitions — templates are tenant-edited data
with per-channel rendering, not declarative UI config. Flag for Phase-4
review if studio wants to own it.

### ScheduledJob
```text
id
tenant_id
type
runAt / cronExpr
payload
status
lastRunAt
lastError
```

### WebhookSubscription
```text
id
tenant_id
url
secret                  -- encrypted at rest
events                  -- JSONB event types
active
createdAt
```

### IntegrationConnection
```text
id
tenant_id
provider
credentials             -- encrypted at rest
config                  -- JSONB
status
createdAt
updatedAt
```

### FileObject
Upload pipeline state — supports AV scanning before download authorization
(`07`).

```text
id
tenant_id
storageKey
bucket
originalName            -- display only, never trusted
mimeDeclared
mimeDetected
sizeBytes
status                  -- uploaded | scanning | clean | quarantined
uploadedBy
createdAt
```

### ImportJob  (CSV bulk import staging)
```text
id
tenant_id
type                    -- employees
fileObjectId
mapping                 -- JSONB column → field mapping
status                  -- staged | validating | importing | done | failed
summary                 -- JSONB counts + error report
actorId
createdAt
```

### TenantSetting
```text
tenant_id               -- RLS predicate column (F14)
key                     -- setting key
value                   -- JSONB
createdAt
updatedAt
PRIMARY KEY (tenant_id, key)
```
Key/value org settings — one row per setting key per tenant (independent
settings written/read independently); also holds the deployment's cached
entitlement token and feature-flag snapshot (D4) so entitlement checks
never hit catalog at request time. The entitlement surface owns two
well-known keys (adr/0005): `entitlement.snapshot` (the cached feature
snapshot every request-time check reads) and `entitlement.license`
(the uploaded signed license token — self-hosted only).

## 9. Sensitive Data & Field Groups

Field groups are permission scopes beyond entity-level RBAC (`07`):

| Group | Covers | Controls |
|-------|--------|----------|
| `compensation` | CompensationRecord, future payroll entities | scoped permission + full audit on read/write |
| `financial` | BankAccount | scoped permission + column encryption |
| `identity` | TaxIdentifier, dateOfBirth, personalEmail, Address | scoped permission; column encryption applies to `TaxIdentifier.value` only |
| `documents` | sensitive EmployeeDocument, FileObject | scoped permission + download audit |
| `notes` | EmployeeNote | scoped permission |

**Own-read exemption (recorded P2-T13):** "full audit on read/write" and
"download audit" mean **non-owner** reads. A principal reading their own
record's grouped data (compensation, bank, tax — the `*Own` self axis)
writes no `*.read` audit row — self-access is the baseline entitlement,
auditing it would flood the log with signal-free rows. The same
exemption already governed document reads; this records it uniformly
for `compensation`/`financial`/`identity`. Non-owner reads — admin,
manager, scoped-holder — always audit (`employee.<surface>.read`).

**Manager scope**: `UserRole.scopeManagerId` / permission `team:read`
resolves to the holder's direct-report subtree (Employee.managerId chain) —
powers the manager self-service `/team/*` endpoints (`13` §1).

Encryption is envelope-style via a KMS provider abstraction with
**per-tenant DEKs** (data-encryption keys) — a second, crypto-level
isolation boundary under the RLS layer (`adr/0007`). Key hierarchy:
SaaS KEK via KMS; self-hosted KEK = deployment master key,
customer-managed, **never stored in the DB**. Crypto-shred (destroy a
tenant's DEK) is the erasure floor for sensitive field groups (§11).

## 10. Column Conventions

- `tenant_id` on every tenant-scoped business table (F14 — the isolation
  key); `NOT NULL`, indexed, and part of the RLS predicate. On catalog
  tables a `tenant_id` column is a plain `Tenant` reference, never an
  isolation key.
- `createdAt`/`updatedAt` everywhere; `createdBy`/`actorId` on business
  records — `createdBy` is load-bearing for lifecycle entities: it is
  one prong of the hard-delete privilege gate (below).
- Effective dating (`effectiveFrom`/`effectiveTo`) for history entities:
  Employment, CompensationRecord, LeavePolicy.
- **Record lifecycle — two layers** (rule, not a list): the record-
  lifecycle model is TWO ORTHOGONAL LAYERS on every tenant-scoped
  business entity — the **visibility layer** (`deletedAt`, `purgedAt`,
  `createdBy` — administrative truth: mistakes, duplicates, cleanup)
  and the per-type **domain-state half**: reference/master-data
  entities carry the `active` boolean; domain entities carry a
  domain-owned `status` (Employee's §3.2 lifecycle states are the
  canonical example — `status` is business truth moved by lifecycle
  events, never by visibility transitions). The layers never write
  each other: an archive that writes `status` (or a lifecycle event
  that writes `deletedAt`) is a defect.

  | Visibility state | `deletedAt` | `purgedAt` |
  |---|---|---|
  | Live (List) | null | null |
  | Archived | set | null |
  | Purged | set | set |

  Every tenant-scoped business entity carries the visibility layer —
  the org set (LegalEntity, Department, Position, Grade, CostCenter,
  Location, WorkSchedule, HolidayCalendar, Holiday), Employee (the
  first domain entity, P2-T6), and all later arrivals. `User` and
  `EmployeeDocument` bind the same model and land the columns with
  their owning cards (the identity card and the documents card
  respectively). Dependent children with no standalone business value
  keep the FK posture below rather than a state model.

  - **Archive** (`deletedAt=now`): requires the domain's `*:archive`
    permission. Reference entities also set `active=false`; on domain
    entities `status` is UNTOUCHED (a suspended employee stays
    suspended behind the archive). Referenced records CAN be archived
    — references stay valid as history.
  - **Hard delete** — the only physical-removal path: allowed ONLY when
    the record has zero references AND the actor is the record's
    `createdBy`, holds the domain's `*:hard-delete` permission, or
    carries the `system-administrator` role. Otherwise the record must
    be archived. The privilege check runs before reference counting — a
    denied actor learns nothing about the reference graph; the RESTRICT
    FKs backstop a missed check.
  - **Purge** (`purgedAt=now`): archived rows only; the domain's
    `*:purge` permission; **requires a reason** — carried in the audit
    payload, never a column. Purge is UI-state only: retention still
    sweeps on `deletedAt` (`07` §8's policy engine is unchanged).
  - **Restore — single** (`deletedAt=null`): the record returns to the
    List view. Reference entities also set `active=true`; domain
    entities return with their prior `status` intact — no domain-state
    write ever. **Restore — bulk**: reference entities prompt for the
    target `active`; domain entities take NO status prompt (status is
    domain-owned) — `deletedAt` simply clears for every row.
  - **Unpurge**: `system-administrator` role only — a ROLE gate the
    permission set cannot express. The only supported path out of
    Purged is to Archived (`purgedAt=null`); purged → live directly
    is not supported.
  - **Reference validation**: all create/update writes MUST validate
    the referenced row's live state — `deletedAt IS NULL` plus the
    per-type state check (`active=true` on reference entities;
    status-valid on domain entities — a separated employee can never
    be a manager). Archived, purged and domain-retired rows can never
    be referenced by new writes.
  - **Uniques reserve forever**: business codes (`code_normalized` and
    peers) stay globally unique regardless of state — archived and
    purged rows continue to reserve their codes, so restore can never
    collide. Partial uniques (`WHERE deleted_at IS NULL` predicates)
    are forbidden — except where an entity spec designs one
    deliberately (Employee's `userId` link is the shipped example).
    When a duplicate-code violation's holder is invisible, the error
    copy names the state ("in use by an archived record").
  - **Views** (the read contract): **List** = `deletedAt IS NULL`
    (all live domain states together — inactive/separated rows carry a
    status badge); **Archived** = `deletedAt IS NOT NULL AND purgedAt
    IS NULL`; **Purged** = `purgedAt IS NOT NULL` —
    `system-administrator` role only, gated at the read (the UI mounts
    it as a separate nav item on the module's UI card). Point-lookups
    by id carry NO state filter — state checks apply to list reads and
    write-side reference validation only.
  - **Lifecycle columns are transition-endpoint-only**: `deletedAt`/
    `purgedAt` (and the reference-entity `active` flips) move through
    the lifecycle endpoints, never PATCH. An archived row still takes
    field edits (history corrections); a purged row is frozen
    entirely.
  - **Audit every transition** (`07` §6): activate, deactivate,
    archive, restore, purge (reason in the payload), hard delete
    (pre-delete snapshot), unpurge — as distinct audit actions.
    Visibility transitions are ADMINISTRATIVE events — audit rows
    only, never domain events (an employee archive writes no
    `lifecycle_events` row; hard delete may emit the entity's
    `*.deleted` outbox event where the domain defines one).
- FK delete postures: `ON DELETE RESTRICT` is the business-entity
  default — lifecycle entities are never disposable children.
  `CASCADE` is reserved for dependent children with no standalone
  business value.
- Money: `amountMinor` (`bigint` — a count of ISO-4217 minor units) +
  `currencyCode` (`char(3)`) always together; multi-currency conversion
  is a payroll-domain concern (`15`). The domain `Money` ↔ column
  mapping is fixed by `00` §6 D18 — one integer-minor-unit model
  end-to-end (domain `bigint`, column `bigint`, wire decimal string
  per `13` §5); the scale ambiguity a `numeric` major-unit column
  would need per-currency (JPY=0, BHD=3, CLF=4, MGA/MRU non-decimal)
  disappears into the minor-unit convention.
- All timestamps `timestamptz`; all business dates carry the owning
  entity's timezone context (Location/LegalEntity.timezone).
- Enums as lookup tables where tenant-extensible (LeaveType), DB enums or
  CHECK constraints where fixed (status values).

## 11. Data Access, RLS & Migration Rules

### Executors — two paths, not one (`adr/0007`)

- Two Drizzle schema sets: `catalog` and `business`. Access-layer code gets
  `drizzle(pool)` over one shared pool.
- **Business data**: repositories receive only a **tenant-scoped
  executor** — `withTenant(tenant_id, fn)` opens a transaction, issues
  `SET LOCAL app.current_tenant_id` (or `set_config(..., true)`), and runs
  `fn` inside it. Never session-level `SET` — connection reuse must not
  leak context.
- **Catalog/platform data**: a separate **platform executor** that sets NO
  tenant context. A tenant-scoped executor must never be used for catalog
  access — a policy on any platform table would silently zero its rows.
- The raw pool is never exported to application buckets; repositories
  cannot bypass the scoped executor.
- Background jobs carry `tenant_id` in the payload and re-establish tenant
  context (via `withTenant`) before any data access.

### Row-level security — the isolation mechanism

- Every tenant-scoped table: `ENABLE ROW LEVEL SECURITY` **and**
  `FORCE ROW LEVEL SECURITY`; policy
  `tenant_id = current_setting('app.current_tenant_id', true)`.
- Catalog/platform tables: no policy — platform-global by definition. A
  `tenant_id` column where present is a plain reference to `Tenant`,
  never an isolation key.
- **Roles**: runtime app role is `NOSUPERUSER NOBYPASSRLS` and is never the
  migration/table-owner role. Migration/owner credentials are never
  exported to runtime app code.
- **CI coverage gate**: a schema-policy test queries
  `pg_class.relrowsecurity`, `pg_class.relforcerowsecurity`, and
  `pg_policies` — a new tenant-scoped table without a policy fails the
  build. Catalog/platform tables are enumerated by an explicit domain
  list, not by column absence — adding a new catalog table without
  updating the list fails the build. Nightly `pg_policies` audit catches
  drift/manual grants/policy drops (`14` §6).
- Connection-reuse tests run through the production pool **and the
  production runtime role** — superuser/table-owner test connections mask
  RLS failures.

### Migrations & provisioning

- **One business-schema version per deployment** (replaces per-tenant
  `Tenant.schemaVersion`): catalog and business schemas each migrate once
  per deployment. Expand-contract is mandatory — one migration touches all
  tenants and has instance-wide blast radius; rolling deploys may run
  old/new code against the same shared schema (`14` §3). A breaking
  business-schema migration is a defect.
- **Provisioning** = `INSERT tenants` + initial tenant-scoped seed +
  retryable external side effects via `ProvisioningJob` (§2) — never
  `CREATE DATABASE`, never a template clone.
- **Per-tenant ops** (replaces drop-database): scoped row export via
  filtered `COPY`/queries (never `pg_dump` — it is whole-database); row
  delete with `ON DELETE CASCADE` discipline; crypto-shred via the
  per-tenant DEK (§9) for erasure. This is a recorded capability
  regression vs drop-database (`adr/0007`).
- **Erasure machinery (shipped P2-T14, `adr/0007` cond 12):** one
  enumerated registry — `packages/db/business/src/erasure-manifest.ts`
  (`ERASURE_MANIFEST`) — lists every business + catalog erasure-covered
  table in FK-safe delete order with scope (`tenant`/`subject:
  employee`/`subject:user`) and mode (`delete`/`leave-append-only`),
  or exempts it with a recorded reason; the schema-diff test fails on
  any unregistered table (a missing entry is a failure, not a
  silence — the `policy-coverage.json` posture). `dropTenantFixtures`,
  the scoped-erasure engine (`erasure.ts`), and the subject-release
  rules all consume THIS manifest — a new tenant-scoped table
  registers an entry (or a documented exemption) in the same change
  that migrates it.
- **Two deletion tiers** — `app_runtime` lawfully deletes only the
  runtime set (`purgeEmployeeData`'s list — leave §15's purge seam);
  scoped erasure (subject + tenant) is **owner/migration-tier only**
  (`14` §5's credential rule): the append-only trio (`audit_logs`,
  `lifecycle_events`, `compensation_records`) is deletable nowhere in
  the runtime tier by grant design. Subject scope **leaves
  `audit_logs` append-only** (the hash chain cannot be selectively
  pruned — redacted payloads + opaque uuid refs are the recorded
  residual); tenant scope deletes them (the whole chain dies with the
  tenant — no history to protect).
- Transactions stay inside one DB/one executor. Cross-domain writes
  (invite → tenant-scoped User + IdentityStub-in-catalog) are orchestrated
  with reconciliation, not 2PC.
- Unique constraints are tenant-scoped: uniques include `tenant_id`;
  composite FKs preserve tenant integrity; indexes compound
  `(tenant_id, …)` leading with `tenant_id`.
- No direct ORM calls in controllers — repositories only, per original doc.
- Never destructive auto-migration in production.

## 12. Data Integrity

- DB constraints protect invariants where practical (uniques, FKs, CHECKs);
  application validation provides UX, DB provides truth.
- One documented exception: **no cross-domain FKs** — Employee↔User works
  (same business schema, same tenant scope); catalog references from
  business tables are by value, enforced in application code +
  reconciliation.
- Balance invariants (LeaveBalance = entitlements + adjustments − taken)
  maintained transactionally; verified by scheduled consistency job.

## 13. Deliberately Deferred

- Payroll domain entities (PayComponent, PayRun, Payslip, PayPeriod…) → `15`;
  the V1 schema already contains everything payroll plugs into
  (CompensationRecord, BankAccount, TaxIdentifier, LegalEntity, WorkSchedule).
- Attendance domain detail (ClockEvent, ShiftAssignment, OvertimeRule) → V1.1
  spec at that milestone; WorkSchedule/Delegation/AttendanceCorrection
  placeholders included now.
- `HealthIncident` (HSE incident log → investigation workflow → regulatory
  report) → Later bucket (`05` §2); placeholder only.
- Reporting/metering rollups across tenants → `14`; catalog-side aggregate
  tables fed by outbox events.
