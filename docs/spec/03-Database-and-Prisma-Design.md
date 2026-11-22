# myOfficeHRM — Database & Data-Access Design

<!--
status: normative
version: 0.2
owner: product owner
depends-on: 00 (F6–F8, F12–F14)
last-updated: 2026-11-19
-->

Replaces the original doc 03. The major change: the tenancy model is now
**database-per-tenant with a catalog DB** (`00` §6, F6). Two schemas exist —
the catalog schema (one per deployment) and the tenant schema (identical across
every tenant DB).

ORM note: Prisma is the baseline, pending a Phase-0 spike comparing
Prisma-client-per-tenant vs Drizzle on the tenant path (`00`, F10). This
document specifies the data model; access-layer mechanics are in `02`.

---

## 1. Two-Database Model

```text
┌─────────────────┐     ┌──────────────┐ ┌──────────────┐ ┌──────────────┐
│   catalog DB    │     │  tenant DB 1 │ │  tenant DB 2 │ │  tenant DB 3 │
│  - tenants      │────▶│  - users     │ │  - users     │ │  - users     │
│  - identity stub│     │  - employees │ │  - employees │ │  - employees │
│  - platformuser │     │  - config    │ │  - config    │ │  - config    │
│  - entitlements │     │  - audit     │ │  - audit     │ │  - audit     │
│  - metering     │     │  - sessions  │ │  - sessions  │ │  - sessions  │
└─────────────────┘     └──────────────┘ └──────────────┘ └──────────────┘
```

Rules:

- **No cross-database foreign keys and no cross-database JOINs.** Anything a
  tenant query must JOIN lives in the tenant DB. Reference data (e.g. country
  lists, statutory-pack content) is replicated into tenant DBs, not shared
  from catalog.
- **A tenant DB contains the tenant's complete world** — users, credentials,
  employees, config, audit, sessions. Backup, export, restore, and delete are
  single-database operations.
- **Catalog data is either platform-owned or a derived index.** IdentityStub
  can be rebuilt by scanning tenant DBs; if it drifts, direct tenant auth
  still works (fail-open to auth, never a lockout).
- All tenant-owned records retain a `tenantId` column (F14) — for uniform
  repository code, self-describing domain events, and analytics exports. It is
  not the isolation mechanism; the database is.

## 2. Catalog DB — Entities

### Tenant
```text
id
slug                    -- used for subdomain-per-tenant on SaaS
name
status                  -- provisioning | active | suspended | deleting
dbName
dbHostRef               -- which cluster/instance hosts it
schemaVersion           -- tenant-schema migration level
region                  -- data-residency routing for dedicated tier
planCode
createdAt
updatedAt
deletedAt
```

### IdentityStub
Derived index for org discovery on the hosted tier (F7). Minimal PII — email
only, no credentials.

```text
id
normalizedEmail         -- unique per (normalizedEmail, tenantId)
tenantId
createdAt
```

### PlatformUser / PlatformSession
Vendor operator accounts — never tenant users. Separate auth domain with its
own audit trail. Field shape mirrors User/Session (§3).

### Entitlement
```text
id
tenantId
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
tenantId
period                  -- e.g. 2026-11
metric                  -- activeEmployees | adminUsers | storageBytes | ...
value
recordedAt
```

### ProvisioningJob
Tenant provisioning is non-transactional (`CREATE DATABASE` cannot run in a
transaction) — this table provides retry/resume semantics.

```text
id
tenantId
step                    -- createDb | migrate | seed | registerStub | activate
status                  -- pending | running | done | failed
error
attempts
createdAt
updatedAt
```

### PlatformAuditLog
Platform-domain audit: operator logins, provisioning actions, entitlement and
tenant-lifecycle changes. Same hash-chained shape as tenant AuditLog (§8).

### PlatformSetting
Key/value platform configuration.

## 3. Tenant DB — Identity & Access

### User
```text
id
tenantId
email                   -- unique per tenant DB
passwordHash
displayName
status                  -- invited | active | disabled
mfaEnabled
totpSecret              -- encrypted at rest
lastLoginAt
createdAt
updatedAt
```

### Role / Permission / RolePermission / UserRole
```text
Role:           id, tenantId, key, name, description, isSystem, createdAt
Permission:     id, tenantId, key (resource:action, e.g. employee:read,
                compensation:read, field:salary:read), description
RolePermission: roleId, permissionId
UserRole:       id, tenantId, userId, roleId,
                scopeDepartmentId?, scopeLocationId?, scopeManagerId?
                -- nullable now; enables dept/location/manager-scoped roles
                -- later without migration. scopeManagerId powers team:read —
                -- resolves to the direct-report subtree via Employee.managerId
```

### Session
```text
id
tenantId
userId
refreshTokenHash        -- hashed at rest; raw token never stored
deviceInfo
userAgent
ip
createdAt
lastUsedAt
expiresAt
revokedAt               -- null while active
```

Session lifecycle: expiry + rotation on use; revocation sets `revokedAt`.
Admin "active sessions" views and security-event audit read this table (`07`).

### ApiKey
```text
id
tenantId
name
keyHash
scopes                  -- JSONB permission keys
expiresAt
lastUsedAt
createdBy
createdAt
```

### PasswordPolicy
Tenant-level policy enforced by the auth module (`07` §1) — org-configurable,
not a product constant.

```text
id
tenantId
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

## 4. Tenant DB — Organisation

### LegalEntity  (F12 — multi-company lives here)
```text
id
tenantId
name
registrationNumber
country
currencyCode
timezone
parentEntityId          -- nullable; entity groups inside one tenant
active
createdAt
updatedAt
```

### Department / Position / Grade / CostCenter / Location
```text
Department:  id, tenantId, legalEntityId?, name, code, parentDepartmentId,
             managerId?, active
Position:    id, tenantId, title, code, departmentId?, gradeId?, active
Grade:       id, tenantId, name, rank           -- job level/band
CostCenter:  id, tenantId, code, name, legalEntityId?
Location:    id, tenantId, name, code, country, timezone, address
```

### WorkSchedule
```text
id
tenantId
name
weeklyPattern           -- JSONB day-of-week → working hours
hoursPerWeek
timezone
```

### ShiftTemplate / ShiftAssignment  (roster seam — build V1.1, `05`)

A dated assignment overrides the `WorkSchedule` pattern for that date —
this is the third source in day-status resolution (`05` §4).

```text
ShiftTemplate:   id, tenantId, name, startTime, endTime, breaks (JSONB),
                 color
ShiftAssignment: id, tenantId, employeeId (nullable = open shift), date,
                 shiftTemplateId, status
```

### HolidayCalendar / Holiday
```text
HolidayCalendar: id, tenantId, name, country, region, active
Holiday:         id, tenantId, calendarId, date, name, type
```

## 5. Tenant DB — People

### Employee
```text
id
tenantId
employeeNumber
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
createdAt
updatedAt
```

### Address
```text
id
tenantId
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
tenantId
employeeId
legalEntityId
employmentType
startDate
endDate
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

### LifecycleEvent
Transition log complementing Employment history — probation, confirmation,
promotion, transfer, suspension, resignation, termination, rehire.

```text
id
tenantId
employeeId
type
effectiveDate
payload                 -- JSONB from/to values
reason
actorId
createdAt
```

### CompensationRecord  (field-group: `compensation` — restricted + encrypted)
```text
id
tenantId
employeeId
effectiveFrom
effectiveTo
amount
currencyCode
payFrequency            -- hourly | monthly | annual
reason                  -- hire | review | promotion | correction
actorId
createdAt
```

### BankAccount  (field-group: `financial` — restricted + encrypted)
```text
id
tenantId
employeeId
accountHolder
accountNumber           -- encrypted at rest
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
tenantId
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
tenantId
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

### Delegation
Acting-approver coverage (leave/AO delegations).

```text
id
tenantId
delegatorId             -- employeeId
delegateId              -- employeeId
scope                   -- leaveApprovals | attendanceApprovals | all
fromDate
toDate
active
```

## 6. Tenant DB — Leave

### LeaveType
```text
id
tenantId
code
name
paid
color
requiresAttachment
allowHalfDay
allowNegativeBalance
active
```

### LeavePolicy
Accrual and eligibility rules; versioned by effective dates so mid-year policy
changes don't rewrite history.

```text
id
tenantId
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
LeaveEntitlement: id, tenantId, employeeId, leaveTypeId, period, amount,
                  carriedOver, sourcePolicyId
LeaveBalance:     id, tenantId, employeeId, leaveTypeId, period,
                  entitled, taken, pending, adjusted   -- materialized
LeaveRequest:     id, tenantId, employeeId, leaveTypeId, startDate, endDate,
                  startHalf?, endHalf?, unit (day|hour), hours?,
                  reason, attachmentFileObjectId?,
                  status (draft|submitted|approved|rejected|cancelled),
                  workflowInstanceId, decidedBy, decidedAt
LeaveAdjustment:  id, tenantId, employeeId, leaveTypeId, period, amount,
                  reason, actorId, createdAt
```

### AttendanceCorrection  (placeholder — attendance core lands V1.1, `05`)

Routes through `WorkflowInstance` like other approvals — the correction is
a workflow decision, not a direct edit.

```text
id
tenantId
employeeId
clockEventId / date
requestedInAt
requestedOutAt
reason
status
workflowInstanceId
```

## 7. Tenant DB — Configuration Entities

Carried over from the original doc — `CustomFieldDefinition`,
`CustomFieldValue`, `FormDefinition`/`FormSection`/`FormField`, `Dashboard`/
`DashboardWidget`, `MenuDefinition`/`MenuItem`, `ThemeDefinition`/`ThemeToken`,
`WorkflowDefinition`/`WorkflowVersion`/`WorkflowNode`/`WorkflowTransition`/
`WorkflowInstance`/`WorkflowTask`, `ReportDefinition` — with two additions:

- Every definition table gains `schemaVersion` — config-as-data must survive
  product upgrades; migrations touch definitions as well as tables (`04`,
  `14`).
- `CustomFieldValue` polymorphic shape (`entityType` + `entityId`) is kept
  **provisionally** — no FK enforcement and weak indexing. Evaluate
  per-entity value tables or a JSONB column on the entity during Phase-3
  design; whichever wins, uniqueness is `(tenantId, fieldDefinitionId,
  entityId)` and the value column supports typed coercion.

### Announcement
```text
id
tenantId
title
body
audience                -- all | department | location | role
publishAt
expiresAt
authorId
```

## 8. Tenant DB — Platform Entities

### AuditLog  (org domain)
```text
id
tenantId
actorId
actorType               -- user | apikey | system
action
entityType
entityId
timestamp
changedFields
previousValues          -- JSONB, redacted for encrypted fields
newValues               -- JSONB, redacted for encrypted fields
requestId
ip
userAgent
prevHash                -- hash-chain for tamper evidence
hash
```

### OutboxEvent  (D14 — transactional outbox)
Written in the same transaction as the state change; dispatcher drains to
in-process handlers now, queue later, webhooks later still.

```text
id
tenantId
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
tenantId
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
tenantId
userId
category                -- approval | leave | security | announcement | ...
channel                 -- inapp | email | push
enabled
```

### ScheduledJob
```text
id
tenantId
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
tenantId
url
secret                  -- encrypted at rest
events                  -- JSONB event types
active
createdAt
```

### IntegrationConnection
```text
id
tenantId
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
tenantId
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
tenantId
type                    -- employees
fileObjectId
mapping                 -- JSONB column → field mapping
status                  -- staged | validating | importing | done | failed
summary                 -- JSONB counts + error report
actorId
createdAt
```

### TenantSetting
Key/value org settings; also holds the deployment's cached entitlement token
and feature-flag snapshot (D4) so entitlement checks never hit catalog at
request time.

## 9. Sensitive Data & Field Groups

Field groups are permission scopes beyond entity-level RBAC (`07`):

| Group | Covers | Controls |
|-------|--------|----------|
| `compensation` | CompensationRecord, future payroll entities | scoped permission + full audit on read/write |
| `financial` | BankAccount | scoped permission + column encryption |
| `identity` | TaxIdentifier, dateOfBirth, personalEmail, Address | scoped permission + column encryption |
| `documents` | sensitive EmployeeDocument, FileObject | scoped permission + download audit |
| `notes` | EmployeeNote | scoped permission |

**Manager scope**: `UserRole.scopeManagerId` / permission `team:read`
resolves to the holder's direct-report subtree (Employee.managerId chain) —
powers the manager self-service `/team/*` endpoints (`13` §1).

Encryption is envelope-style via a KMS provider abstraction — per-tenant keys
where the deployment supports them.

## 10. Column Conventions

- `tenantId` on every tenant-DB table (F14); `NOT NULL`, indexed.
- `createdAt`/`updatedAt` everywhere; `createdBy`/`actorId` on business records.
- Effective dating (`effectiveFrom`/`effectiveTo`) for history entities:
  Employment, CompensationRecord, LeavePolicy.
- Soft delete (`deletedAt`) on: Employee, User, Department, Position,
  Location, EmployeeDocument — hard delete only via retention jobs (`07`).
- Money: `amount` (numeric) + `currencyCode` (ISO-4217) always together;
  multi-currency conversion is a payroll-domain concern (`15`).
- All timestamps `timestamptz`; all business dates carry the owning
  entity's timezone context (Location/LegalEntity.timezone).
- Enums as lookup tables where tenant-extensible (LeaveType), DB enums or
  CHECK constraints where fixed (status values).

## 11. Prisma & Migration Rules for Multi-DB

- Two Prisma schemas: `catalog` and `tenant`. Tenant schema is identical
  across every tenant DB.
- Access layer holds a `PrismaClient` registry keyed by tenant (created from
  the tenant resolution context, cached, pooled). Phase-0 spike validates
  overhead vs Drizzle (F10).
- Migrations: catalog runs once; tenant schema **fans out** via a migration
  runner that reads `Tenant.schemaVersion` and applies pending migrations
  per tenant DB, tracking success/failure — resumable by construction.
- New tenant provisioning clones a pre-migrated template DB
  (`CREATE DATABASE ... WITH TEMPLATE`) then applies any drift migrations —
  fast provisioning and a ready-made test fixture.
- Transactions stay inside one DB. Cross-DB writes (invite → User-in-tenant +
  IdentityStub-in-catalog) are orchestrated with reconciliation, not 2PC.
- Unique constraints tenant-aware where appropriate; indexes compound
  `(tenantId, …)` leading with tenantId.
- No direct Prisma calls in controllers — repositories only, per original doc.
- Never destructive auto-migration in production.

## 12. Data Integrity

- DB constraints protect invariants where practical (uniques, FKs, CHECKs);
  application validation provides UX, DB provides truth.
- One documented exception: **no cross-DB FKs** — Employee↔User works (same
  DB); catalog references from tenant DBs are by value, enforced in
  application code + reconciliation.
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
