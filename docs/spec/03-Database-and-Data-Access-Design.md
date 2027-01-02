# myOfficeHRM — Database & Data-Access Design

<!--
status: normative
version: 1.29
owner: product owner
depends-on: 00 (F6–F8, F12–F14, D18, D23–D27), adr/0007 (placement + RLS
            conditions), adr/0008 (Accounts + token exchange), adr/0009
            (principals + actor integrity), adr/0010 (placement routing),
            adr/0011 (employment scoping)
last-updated: 2027-01-02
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
│  │  - tenants+placement│    │  - users (principals)      │ │
│  │  - accounts + creds │    │  - employees               │ │
│  │  - platform sessions│    │  - config                  │ │
│  │  - memberships idx  │    │  - audit                   │ │
│  │  - entitlements,    │    │  - tenant sessions         │ │
│  │    metering         │    │  - RBAC, security policy   │ │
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
- **The business schema contains each tenant's complete business world
  as tenant-scoped rows** — security principals (users), RBAC, tenant
  sessions, tenant security policy, employees, config, audit. Isolation
  is engine-enforced (RLS), not physical; per-tenant ops are scoped row
  export/delete/crypto-shred (§11). **Authentication credentials are not
  tenant data** (`adr/0008`): password hashes, MFA secrets, recovery
  codes, and platform sessions belong to the person's global Account in
  catalog — a tenant export never contains them.
- **Catalog/platform tables are NOT tenant-scoped** (`adr/0007`) — they
  carry no RLS policy; a `tenant_id` column where present
  (`TenantMembership`, `UserIdentity`, `Entitlement`, `UsageRecord`,
  `ProvisioningJob`, `TenantDek`) is a plain reference to `Tenant`, never
  an isolation key. They are
  platform-global by definition. Catalog data is platform-owned
  (tenant registry, entitlements, metering, key material), person-owned
  (Accounts and their credentials/sessions — `adr/0008`), or a derived
  index: `TenantMembership` can be rebuilt by scanning business-schema
  principals; if it drifts, the picker is stale but `select-tenant`
  still verifies the authoritative principal row (fail-open to the
  authoritative check, never a grant).
- **Catalog never stores HR/payroll business data and never stores
  tenant authorization** — roles, grants, tenant sessions, and tenant
  security policy are business rows.
- Every tenant-scoped row carries `tenant_id NOT NULL` (F14 — now the
  mandatory isolation key, the RLS predicate column; also uniform
  repository code, self-describing domain events, and analytics exports).

## 2. Catalog Schema — Platform-Global Entities

All tables here are platform-global: no RLS policy (`adr/0007`). A
`tenant_id` column where present (`TenantMembership`, `UserIdentity`,
`Entitlement`, `UsageRecord`, `ProvisioningJob`, `TenantDek`) is a plain
reference to `Tenant` — never an isolation key.

### Tenant
```text
id
slug                    -- vanity host / host-map key; display handle
name
status                  -- provisioning | active | suspended | deleting
region                  -- data-residency routing for dedicated tier
planCode
isolationTier           -- shared | dedicated (DEFAULT 'shared') — adr/0010
dbClusterKey            -- logical routing key (DEFAULT 'default'); maps
                        -- to an env-configured connection string — never
                        -- a connection string or credential in the DB
createdAt
updatedAt
deletedAt
```

No `dbName`/`dbHostRef`/`schemaVersion` — placement is a **logical**
`dbClusterKey` resolved against env config by `TenantDbResolver`
(`adr/0010`); an unknown key fails closed. The shared tier routes every
tenant to `default`, one business schema at one version per deployment
(`adr/0007`); per-cluster migration iteration is deferred, so the runtime
refuses non-`default` keys until it lands.

### Account (`platform_users`) / PlatformSession
One person's global login (`adr/0008`) — table name `platform_users`
kept; meaning widened from "vendor operators" to every person. Never
tenant authorization: tenant access is a business-schema `User`
principal (§3) linked by `User.platformUserId`.

All Account-owned catalog foreign keys use `ON DELETE RESTRICT`, including
AccountToken and PlatformOperatorGrant. Account erasure is the explicit
owner-tier child cleanup and tombstone operation in §11, never a parent
DELETE. Catalog mutable tables use `created_at` / `updated_at`; append-only
tables use `created_at` only, without business actor columns or rowversion.

```text
Account (platform_users):
  id
  displayName
  passwordHash?           -- argon2id (adr/0006); NULL = SSO-only account
  passwordProfileLength   -- smallint; recorded at set time (non-secret)
  passwordProfileClasses  -- smallint bitmask: lower|upper|digit|special
  status                  -- invited | active | disabled | deleted;
                          -- invited = created during invite acceptance but
                          -- not yet linked/sign-in capable
  failedLoginAttempts     -- account-wide consecutive-failure counter
  lockedUntil             -- account-wide soft lock; never the sole
                          -- lockout control — the per-(account, ip)
                          -- dimension is counted from AccountAuthEvent
  lastPasswordChangeAt
  credentialsChangedAt  -- credential-state epoch: any write to the
                          -- sign-in credential state (password set/
                          -- change/reset, completed sign-in email
                          -- change) bumps it; the stateless MFA login
                          -- challenge is rejected when minted before it,
                          -- so authentication-in-progress dies with the
                          -- retired credential state
  mfaEnabled
  totpSecret              -- `pdek1.` envelope under the platform DEK
  lastLoginAt
  defaultTenantId?        -- NULLABLE FK → catalog Tenant
                          -- ON DELETE SET NULL; UX selection preference
                          -- only — never tenant authorization and never a
                          -- tenant-resolution source
  createdAt, updatedAt

  INDEX (defaultTenantId) WHERE defaultTenantId IS NOT NULL
                          -- partial: unpinned Accounts never need it

PlatformSession:
  id
  platformUserId          -- FK → Account ON DELETE RESTRICT
  refreshTokenHash        -- sha256 of `<id>.<secret>`; raw never stored
  previousRefreshTokenHashes -- sha256 of the newest 20 rotated-out
                          -- credentials; replay inside that retention
                          -- window is reuse, while a never-valid secret is
                          -- only a failure. Older entries are displaced as
                          -- newer rotations arrive; beyond the window the
                          -- server cannot distinguish once-valid evidence
                          -- from a forged secret
  authMethod              -- password | sso
  mfaVerifiedAt?          -- set when the second factor passed — MFA is
                          -- verified once per platform session
  deviceInfo, userAgent, ip
  createdAt, lastUsedAt, expiresAt
  revokedAt?
  revokedReason?          -- user-signout | admin-revoke | reuse-detected |
                          -- expired | credential-change
```

Emails live in `AccountEmail`, not on the Account row. The
`passwordProfile*` pair lets `select-tenant` evaluate a tenant's
password entry policy without the plaintext (it discloses length on a DB
breach — accepted, `adr/0008`).

`defaultTenantId` is catalog-local UX state: the foreign key points to
`catalog.tenants` inside the same platform-global domain, so it does not
violate the catalog/business value-reference rule. Runtime tenant lifecycle
uses tombstones rather than row deletion, making `ON DELETE SET NULL`
primarily a fixture/operator-teardown consequence; it is not a cleanup
mechanism for authorization state because the column carries none. Invalid
or stale values are ignored by selection flow and retained until the user
repins or Account erasure scrubs them.

### AccountEmail
```text
id
platformUserId          -- FK → Account ON DELETE RESTRICT
email                   -- display form
normalizedEmail         -- UNIQUE globally — ONE namespace across primary
                        -- and recovery: an address can never be one
                        -- account's primary and another's recovery
kind                    -- primary | recovery
verifiedAt?             -- reset/sign-in use only once verified
createdAt, updatedAt

UNIQUE (platformUserId, kind)   -- one primary, at most one recovery
```

### AccountToken
Password-reset, email-verify, and email-change tokens for Accounts (the
invite token stays tenant-side — §3 UserToken). A password-reset token may
be issued for an `active` or `invited` Account behind a verified address;
consuming it rotates the credential but never changes Account status, so an
interrupted invited Account can recover without becoming sign-in capable.
A primary-email change mints a single `emailChange` token (`adr/0008`):
it verifies the NEW address (24h), and completion rewrites the primary row
and revokes every platform session with credential-change semantics. The
`emailChangeRevoke` type is dormant vocabulary — automatic reversal was
removed (adr/0008); the previous address receives informational
notifications only.

```text
id
platformUserId
type                    -- passwordReset | emailVerify | emailChange |
                        --   emailChangeRevoke (dormant — reversal removed)
targetEmail?            -- the address the token was sent to / verifies
tokenHash               -- sha256; raw never stored
expiresAt, usedAt?, status (pending | used | revoked | expired)
createdAt
```

### AccountPasswordHistory / MfaRecoveryCode
```text
AccountPasswordHistory: id, platformUserId, passwordHash, createdAt
                        -- platform credential policy historyCount
MfaRecoveryCode:        id, platformUserId, codeHash, usedAt?, createdAt
                        -- one-time; hashed at rest
```
Both reference the Account with `ON DELETE RESTRICT`; owner-tier Account
erasure explicitly deletes these children before tombstoning the Account.

### UserIdentity  (schema only — no writer until the SSO pack)
```text
id
platformUserId          -- FK → Account ON DELETE RESTRICT
provider                -- oidc | saml (password stays on the Account row)
subject                 -- provider-issued subject
tenant_id?              -- set = tenant-scoped corporate identity;
                        -- NULL = global identity
createdAt
UNIQUE (provider, subject)
```

### TenantMembership  (replaces IdentityStub)
Derived, rebuildable Account → tenant index that populates the tenant
picker before any tenant context exists (`adr/0008`). Never
authoritative — `select-tenant` re-verifies the business principal.

```text
id
platformUserId          -- FK → Account ON DELETE RESTRICT
tenant_id               -- FK → Tenant (plain reference)
businessUserId          -- VALUE ref → business User principal (§12)
status                  -- mirror of the principal status
lastAccessedAt?
createdAt, updatedAt
UNIQUE (platformUserId, tenant_id)
```

Written through the `MEMBERSHIP_INDEX` port (implemented in `catalog/`)
after the business commit; a reconcile job rebuilds it from principals.
Anonymised (`revoked`) principals have no row.

### PlatformOperatorGrant
```text
id
platformUserId          -- FK → Account
role                    -- operator | support
grantedAt, grantedBy?, revokedAt?
```
Operator authority is a grant — never implied by having an Account.

### AccountAuthEvent
Global login telemetry (login, logout, mfa-challenge, token-refresh,
password-reset, email-verify, email-change-request, email-change,
email-change-revoke, recovery-email-add, recovery-email-remove, lockout)
— platform-side, the counterpart
of the tenant `AuthenticationEvent` (§3), which records tenant entry.

```text
id, platformUserId?, emailAttempted?, eventType, success, failureReason?, ip, userAgent,
createdAt
-- platformUserId: FK → Account ON DELETE RESTRICT
-- emailAttempted: normalized address, including misses with no Account;
-- scrubbed during Account erasure

INDEX (platform_user_id, ip, created_at)   -- progressive-lockout window
```

**Progressive lockout store** (`07` §1): the per-(account, ip) attempt
count is derived from recent failed `login` rows here within the policy
window — persistent and correct across api instances, unlike the
in-process route × ip rate limiter (`adr/0006`), which stays as the
coarse front-line throttle. The Account's `failedLoginAttempts`/
`lockedUntil` carry only the account-wide soft lock.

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
tenant row, the tenant seed (system principal first, then RBAC, security
policy, and the **invited** admin principal — no Account is created at
provisioning), entitlement snapshot, and welcome flow, and provides
retry/resume semantics for the steps that can fail outside the
transaction (welcome notification, entitlement fan-in). The membership
index row appears when the admin accepts the invite (`adr/0008`) —
`registerStub` is removed.

```text
id
tenant_id
step                    -- insertTenant | seed | entitlement | welcome | activate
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
tenant-lifecycle changes, Account-security changes (email/recovery email,
MFA, operator grants), break-glass grants. `actorType` aligns with the
principal vocabulary plus `operator` (`adr/0009`). Same hash-chained shape as tenant AuditLog (§8)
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

### PlatformDek
```text
id
purpose                 -- 'account-mfa' = Account totpSecret envelope
wrapped_dek             -- sealed under the same KEK as TenantDek
kek_id
status                  -- 'active' | 'retired'
created_at, rotated_at
UNIQUE (purpose) WHERE status='active'
```

The platform-scope sibling of `TenantDek` (`adr/0008`): a cross-tenant
secret (an Account's TOTP seed) cannot be sealed under any one tenant's
DEK. Same `KMSProvider`, same KEK, same rotation posture; reachable only
through `PlatformDekService` in `catalog/crypto`. Envelope prefix
`pdek1.`. Never shredded by tenant erasure.

## 3. Business DB — Identity & Access (tenant-scoped)

### User  (Tenant Security Principal — `adr/0009`)
Everything that can act in a tenant is a `User` row; credentials live on
the catalog Account (§2, `adr/0008`), never here.

```text
id
tenant_id
userType                -- user | api_user | system_job | support
platformUserId?         -- VALUE ref → catalog Account (§12 — no
                        -- cross-domain FK); NULL while invited, always
                        -- NULL for api_user/system_job, NULL after
                        -- anonymisation
isVisible               -- false for system_job / support (hidden from
                        -- tenant directories; always visible in audit)
email?                  -- tenant contact / invite-target address (NOT the
                        -- sign-in identity — that is the Account's
                        -- primary email, D20); NULL for non-human
                        -- principals and anonymised rows
normalizedEmail?
displayName
status                  -- invited | active | disabled | revoked
lastAccessAt?           -- last successful tenant entry
createdAt
updatedAt
```

| `userType` | Meaning | `platformUserId` | `isVisible` | Interactive entry |
|---|---|---|---|---|
| `user` | human tenant member | set once accepted | true | via `select-tenant` |
| `api_user` | service principal behind API keys | NULL | true (API-key admin) | never |
| `system_job` | tenant automation principal (`SYSTEM_PRINCIPAL_ID`) | NULL | false | never |
| `support` | break-glass principal, one per operator per tenant | operator's Account | false | audited window only (`14` §6) |

Constraints:

- CHECKs: `api_user`/`system_job` ⇒ `platformUserId IS NULL`;
  `system_job` ⇒ `NOT isVisible`; `invited` ⇒ `userType='user' AND
  platformUserId IS NULL AND email IS NOT NULL`; `active` with `userType
  IN ('user','support')` ⇒ `platformUserId IS NOT NULL`.
- Deliberate partial uniques (§10 exception): `UNIQUE (tenant_id,
  platform_user_id) WHERE platform_user_id IS NOT NULL` — one principal
  per Account per tenant; `UNIQUE (tenant_id, normalized_email) WHERE
  status <> 'revoked' AND normalized_email IS NOT NULL`.
- `UNIQUE (tenant_id, id, user_type)` — target of type-constrained FKs
  (ApiKey).
- **Constant system principal:** `SYSTEM_PRINCIPAL_ID`
  (`00000000-0000-0000-0000-000000000001`) is the `system_job` row in
  every tenant; provisioning seeds it first (`createdBy` = itself).
- **Never hard-deleted at runtime:** `app_runtime` holds `SELECT, INSERT,
  UPDATE` only (`policy-coverage.json` grant exception, drift-audited).
  `revoked` is terminal; subject erasure anonymises (§11).
- `status=invited` is backed by the invite `UserToken` below; acceptance
  links (or creates) the Account and sets `platformUserId` + `active`.
- **Lifecycle transition machine** (`adr/0009`): `invited → revoked`
  cancels the invitation; `active ⇄ disabled` is the administrative
  suspend/reactivate pair; `active|disabled → revoked` is terminal.
  `invited → active|disabled` is invalid — activation belongs only to
  invite acceptance, and a disabled invitation could not otherwise be
  restored to its only usable state. Any write out of `revoked` is
  invalid and the service-level transition unit locks the principal row
  before re-reading state, so a stale concurrent reactivation cannot
  reverse a committed revocation. Non-active transitions revoke the
  principal's sessions and pending invitation tokens in the same tenant
  transaction as the status write and auth event.

Retired from this entity (moved to the catalog Account, `adr/0008`):
`passwordHash`, `failedLoginAttempts`, `lockedUntil`,
`lastPasswordChangeAt`, `mfaEnabled`, `totpSecret`, `emailVerifiedAt`.
`PasswordHistory` is retired here too — it becomes
`AccountPasswordHistory` (§2).

### UserToken  (invite only)
The tenant-side invitation token. Password-reset, email-verify, and
email-change tokens moved to the catalog `AccountToken` (§2).

```text
id
tenant_id
userId?                 -- the invited principal
email?                  -- invite targeting
employeeId?             -- invite targeting
type                    -- invite
tokenHash               -- hashed at rest; raw token never stored
expiresAt
usedAt                  -- null until used
invitedBy?              -- composite FK → users (actor, §10)
acceptedAt?
acceptedPlatformUserId? -- VALUE ref → the Account that accepted
status                  -- pending | used | revoked | expired
createdAt
```

Possession of the token proves control of the invited address: a
signed-in Account accepting it links to the principal; a new person
creates the Account (email verified by the token) and links it
(`adr/0008`). That new Account is created `invited` and becomes `active`
only after the tenant link commits, so a revocation racing the
catalog/business commit boundary cannot leave an unlinked active Account.
Revoking the principal also revokes its pending invitations in the same
transaction, and acceptance preflights principal eligibility before any
catalog Account write.

### Role / Permission / RolePermission / UserRole
```text
Role:           id, tenant_id, key, name, description, isSystem, createdAt
Permission:     id, tenant_id, key (resource:action, e.g. employee:read,
                compensation:read, field:salary:read), description
RolePermission: roleId, permissionId
UserRole:       id, tenant_id, userId, roleId,
                scopeType,          -- all | self | scoped (DEFAULT 'all')
                scopeDepartmentId?, scopeLocationId?, scopeManagerId?,
                scopeGroupId?
                -- scopeType is explicit (adr/0009) — all-NULL scope
                -- columns no longer IMPLY tenant-wide:
                --   all    → unbounded within the granted keys; every
                --            scope_* NULL
                --   self   → only the principal's own linked employee
                --            (empty when unlinked); every scope_* NULL;
                --            team keys resolve to nothing
                --   scoped → the intersection below; at least one
                --            scope_* set
                -- A CHECK enforces the scopeType ↔ column consistency.
                -- scopeManagerId powers team:read — resolves to the
                -- direct-report subtree via Employee.managerId.
                -- scopeGroupId names a reusable scope collection
                -- (ScopeGroup below) — assign once, maintain centrally;
                -- membership resolves LIVE at read time, never
                -- flattened into user_roles.
                -- Scope targets are composite RESTRICT FKs →
                --   departments / locations / employees (manager) /
                --   scope_groups.
                -- The scope-unique (tenant_id, user_id, role_id,
                --   scope_type, scope_department_id, scope_location_id,
                --   scope_manager_id, scope_group_id) is NULLS NOT
                --   DISTINCT — identical bindings collapse. (The
                --   transitional six-column unique is gone — removed
                --   in the pre-release consolidation.)
```

**Lookup Data permission family (D27):** exactly four keys —
`lookup-data:read`, `lookup-data:write`, `lookup-data:archive`,
`lookup-data:restore`. There are no purge or hard-delete keys. Seeded
administrator roles receive the full family through the existing
all-permissions pattern; `lookup-data:read` is explicitly added to every
existing seeded role, including `manager` and `alumni`. This introduces
no baseline-permission resolution, default employee role, or other RBAC
architecture change. Future role administration must prevent removal of
`lookup-data:read`; that mandatory-permission guard is a separate RBAC
enhancement recorded as roadmap deferral D-RD-1, not part of this
seeding rule.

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
A `scoped` grant's bound set is `scope_department ∩ scope_location ∩
scope_manager ∩ scope_group` — bounds on ONE row INTERSECT; across
grant rows the resolved sets UNION (unchanged model). `all` resolves
"all"; `self` resolves {own employee}. The §8.3 implicit self column is
unchanged; the seeded `alumni` role carries explicit `self` grants for
keys outside it (payslip, leave read) so former employees keep ESS
access to their own records only. Group membership expands live:
`scope_group_members` → member ids → `listEmployeeIdsByDepartment`/
`…Location` — adding a member widens every grant bound to the group
with zero `user_roles` writes.

### Session  (tenant session — `adr/0008`)
A tenant session is the child of a catalog `PlatformSession` for one
tenant. It carries **no refresh credential** — refresh is platform-level.

```text
id
tenant_id
userId                  -- composite FK → User principal, RESTRICT
platformSessionId       -- VALUE ref → catalog PlatformSession (§12)
mfaSatisfiedAt?         -- copied from PlatformSession.mfaVerifiedAt at entry
deviceInfo
userAgent
ip
createdAt
lastUsedAt              -- touched (throttled) by the guard
idleExpiresAt           -- SecurityPolicy.sessionIdleMinutes
expiresAt               -- min(platform session expiry,
                        --     entry + SecurityPolicy.sessionAbsoluteMinutes)
revokedAt               -- null while active
revokedReason?          -- user-signout | admin-revoke | expired |
                        -- credential-change | principal-revoked

UNIQUE (tenant_id, platform_session_id) WHERE revoked_at IS NULL
                        -- at most ONE live tenant session per platform
                        -- session per tenant; partial so the same
                        -- platform session can re-enter after an expiry or
                        -- sign-out death (NOT after admin revocation)
```

Lifecycle: created or reused (same `platformSessionId`, still live) by
`select-tenant` — an idle- or absolute-expired row is first marked
`revokedReason='expired'`, then a new row is inserted with `ON CONFLICT
DO NOTHING` and re-read, so two concurrent entries converge on one
session; the guard rejects it when revoked, idle-expired,
expired, or when its platform session is dead (`psid` check through the
`PLATFORM_SESSION_DIRECTORY` port). A tenant admin revoking a user's
sessions here never touches that person's other tenants, and that
administrative revocation is a per-device entry decision: the same
platform session MUST NOT silently create a replacement during refresh
or tenant reselection. Re-entry requires a fresh global sign-in (a new
platform session); expiry and user sign-out remain re-enterable because
they are not administrative security decisions. Global
sign-out / password change kills every tenant session via `psid`.
Admin "active sessions" views and security-event audit read this table
(`07`). `deviceInfo` is kept — a rename to `deviceName` was considered
and rejected.

`MfaRecoveryCode` is retired from the business schema — it moved to the
catalog Account (§2).

### ApiKey
```text
id
tenant_id
userId                  -- the api_user principal the key authenticates as
principalType           -- GENERATED ALWAYS AS ('api_user') STORED
name
keyHash                 -- raw key never stored
expiresAt
lastUsedAt
createdBy (+ uniform audit tail, §10)
createdAt

FOREIGN KEY (tenant_id, user_id, principal_type)
  REFERENCES users (tenant_id, id, user_type) ON DELETE RESTRICT
```

The key authenticates **as** its `api_user` principal and inherits that
principal's `UserRole` grants — no `scopes` JSONB, one RBAC path
(`adr/0009`). `createdBy` is a normal RESTRICT audit FK (the former
CASCADE "ownership" exception is gone). Disabling the principal disables
every key. API-key authentication runtime is a later card; the key
format embeds the tenant (`mohr_<tenant>.<keyId>.<secret>`) because a
lookup cannot cross RLS.

### AuthenticationEvent
Tenant-entry auditing (`07` §1): `select-tenant` attempts, tenant-session
revocations, and principal status changes land here, success or failure.
`userId` is the subject principal; the uniform `createdBy` actor column
(§10) names the acting principal when an administrator changes another
principal. Global login telemetry is the catalog `AccountAuthEvent` (§2).

```text
id
tenant_id
userId?                 -- composite FK → users; NULL when the attempt
                        -- did not resolve to a principal
eventType               -- tenant-entry | tenant-session-revoke |
                        -- mfa-step-up | ...
success
failureReason
ip
userAgent
createdAt
```

Deliberately separate from `AuditLog` (§8, org domain): auth telemetry has
a different volume/retention profile and feeds security-activity views —
org audit is not the sink for it.

### SecurityPolicy  (was PasswordPolicy)
Tenant-level **entry** policy (`07` §1, `adr/0008`) — org-configurable,
edited by tenant admins via `withTenant()`, evaluated by `select-tenant`
in the same transaction as the membership check. Typed columns (`00` §3
relational-first). The credential itself (complexity floor, history,
lockout) is governed by the platform credential policy
(`catalog.platform_settings` key `account.password_policy`).

```text
id
tenant_id
requireMfa              -- tenant-wide switch; SaaS ORs in the seeded
                        -- privileged-role mandate below
allowedMfaMethods       -- text[]; {totp} today
sessionIdleMinutes
sessionAbsoluteMinutes
ssoEnforced             -- reserved; inert until the SSO pack
minPasswordLength       -- vs Account.passwordProfileLength
requiredPasswordClasses -- bitmask vs Account.passwordProfileClasses
maxPasswordAgeDays?     -- vs Account.lastPasswordChangeAt
updatedAt
```

A failed password entry check returns `passwordChangeRequired` for that
tenant; MFA required + not enrolled → `MFA_ENROLLMENT_REQUIRED`; enrolled
but the platform session not MFA-verified → `MFA_STEP_UP_REQUIRED`;
verified → enters immediately (no double 2FA). On a deployment configured
as SaaS (`DEPLOYMENT_TOPOLOGY=saas`, `14` §1), the seeded privileged roles
`tenant-admin` and `system-administrator` are evaluated as MFA-required
even when this tenant-wide flag is false; unprivileged members of the same
tenant still follow the tenant flag. Tenant-level lockout and
history knobs are retired (one credential, one lockout).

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
ShiftAssignment: id, tenant_id, employmentId (nullable = open shift),
                 employeeId (nullable with employmentId), date,
                 shiftTemplateId, status
```

`ShiftTemplate` and `WorkSchedule` are configuration/reference. A
`ShiftAssignment` is employment-scoped (D26): an assigned row binds the
stint through the composite FK `(tenant_id, employment_id, employee_id)
→ employments (tenant_id, id, employee_id)`; an open shift carries both
`employment_id` and `employee_id` as NULL, and the two columns MUST be
null/not-null together.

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
userId                  -- nullable composite FK → User principal, RESTRICT
                        -- (login optional; principals are never
                        -- hard-deleted — adr/0009)
legalEntityId
firstName
middleName
lastName
preferredName
titleId                 -- nullable composite FK → LookupDataValue
                        -- (SYS_PERSON_TITLE), RESTRICT; base profile data
genderId                -- nullable composite FK → LookupDataValue
                        -- (SYS_GENDER), RESTRICT; field-group restricted
maritalStatusId         -- nullable composite FK → LookupDataValue
                        -- (SYS_MARITAL_STATUS), RESTRICT; field-group restricted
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
employmentTypeId        -- nullable composite FK → LookupDataValue
                        -- (SYS_EMPLOYMENT_TYPE), RESTRICT
employmentBasisId       -- nullable composite FK → LookupDataValue
                        -- (SYS_EMPLOYMENT_BASIS), RESTRICT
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

Lookup Data references store UUID value ids only. Semantic list
membership (`SYS_PERSON_TITLE`, `SYS_GENDER`, `SYS_MARITAL_STATUS`,
`SYS_EMPLOYMENT_TYPE`, `SYS_EMPLOYMENT_BASIS`) is validated by the shared
Lookup Data service at write time; the composite FK proves tenant-scoped
existence but cannot prove the intended list. Labels are read-time
projections through the shared resolution contract, never denormalized
columns. `jobTitle` remains free text — it is not Lookup Data adoption.

`employeeNumber` lives per employment period (rehire = new number, same
person); `unique (tenant_id, employeeNumber)` on Employment — number reuse
for a *different* person is not supported. `Employee.employeeNumber` stays
as the denormalized current number, updated on employment change (list/grid
reads don't join). `LifecycleEvent` still logs probation/confirmation
transitions — the dates here are queryable denormalized state.

**Stints (D25/D26, `adr/0009`/`adr/0011`):** one `Employee` row is the
person in a tenant; each `Employment` row is one employment period
(re-hire = a new row). Employment-scoped records bind to the stint, not
merely to the person. `employments` gains `UNIQUE (tenant_id, id,
employee_id)` as the composite-FK target. Concurrent contracts remain
undecided: `employments_one_active_per_employee_key` (one `active`
stint per employee) stands, while a `future` rehire MAY coexist with
the still-active current stint. The complete ownership inventory and
write-resolution rule are in **Record ownership — employment scoping**
below; the leave binding remains a decided, deferred application of it
(§6).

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
employeeId              -- composite-FK consistency guard (D26)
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
transition event — not redundant, different jobs. As an employment-scoped
record it references `(tenant_id, employment_id, employee_id)` →
`employments (tenant_id, id, employee_id)`; the person guard can never
point at a different employee's stint.

### CompensationRecord  (field-group: `compensation` — restricted)
```text
id
tenant_id
employmentId
employeeId              -- composite-FK consistency guard (D26)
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

Compensation is employment-scoped (D26): the row references `(tenant_id,
employment_id, employee_id)` → `employments (tenant_id, id,
employee_id)`. Windows are non-overlapping within one employment stint.
A rehire MUST write a new `CompensationRecord` for the new stint with
`reason=hire`; old-stint compensation never carries forward implicitly.
A correction chain (`supersedesId`) never crosses a stint boundary.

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

`EmergencyContact` and `EmployeeDependent` carry
`relationshipValueId` (physical column `relationship_value_id`) — a
composite FK → `LookupDataValue`, RESTRICT — never free-text
`relationship`. Emergency contacts validate against
`SYS_EMERGENCY_CONTACT_RELATIONSHIP`; dependants validate against the
separate `SYS_DEPENDANT_RELATIONSHIP` list. Cross-list ids reject. Wire
writes name the UUID field `relationshipId`; read projections may pair it
with the current `relationship` label resolved through the shared Lookup
Data resolution contract.

`EmployeeSkill`/`EmployeeQualification` type their free-text fields
through **tenant catalogs** (the tenant-catalog pattern —
`employee-core` §6 records it as the repeatable rule): `EmployeeSkill`
carries `skillId` → `Skill` (NOT NULL, RESTRICT), `EmployeeQualification`
carries `qualificationTypeId` → `QualificationType` (NOT NULL, RESTRICT)
while `title` stays free text (type is the class, title is the
specifics).

### Skill / QualificationType — tenant catalogs (reference entities)
Curatable per-tenant vocabularies the §6 row set types through. For
behavior-bearing catalog domains requiring merge/reuse semantics the rule
remains concrete per-domain tables — never a polymorphic catalog table,
two concrete tables here. D27's Lookup Data is the bounded exception for
simple tenant-configurable label/active values with no behavior of their
own; it does not convert `skills`, `qualification_types`, `leave_types`,
ISO reference data, org master data, positions, grades, org units,
workflow/report definitions, fixed state machines, or invariant-bearing
domain entities into Lookup Data.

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

### Record ownership — employment scoping (D26, `adr/0011`)

`Employee` is the person root; `Employment` is the stint anchor. Every
employee-related dependent record type classifies on **exactly one** of
four axes. The classification is by **record type, never by module** —
one module may own records on several axes.

#### Employment-scoped records

Employment-scoped records bind to the employment stint
(`employment_id`), not merely to the person. The complete category
inventory is:

1. **Leave** — entitlements, balances, requests, adjustments.
2. **Compensation** — `CompensationRecord` and later compensation-
   management write results.
3. **Termination** — `Termination` (already implemented as
   per-employment).
4. **Attendance** — clock events, timesheets, timesheet entries,
   attendance corrections, overtime/TOIL accrual records or postings,
   payroll-bound attendance segments.
5. **Payroll** — employment-level payroll inputs, salary-structure
   assignments, pay-run lines, payslips, YTD accumulators, loan
   agreements/recoveries, and equivalent per-employment payroll
   artefacts. Payroll catalogs and cycles are configuration/reference;
   batch/run control and run-level output rows are process machinery.
6. **Onboarding** — onboarding cases, checklist-item instances,
   submissions, and completion records.
7. **Offboarding** — exit cases, checklist-item instances, clearance,
   resignation/exit-completion, and full-and-final handoff records.
8. **Contracts** — employment-contract instances, versions, signature
   envelopes, and acceptance records.
9. **Probation** — probation review instances, outcomes, and review
   decisions.
10. **Benefits** — benefit enrolments, elections, beneficiary-level
    coverage records, and benefit claims.
11. **Expenses & claims** — expense claims, claim lines, and
    reimbursement outcomes.
12. **Assets** — asset assignment/custody/return records.
13. **Shift assignments** — `ShiftAssignment` rows.
14. **Retirement/Pension enrolments & contributions** — enrolment /
    election records and employee/employer contribution records.

#### Person-scoped records

Person-scoped records survive rehire untouched and continue to bind the
`Employee` person root: addresses, emergency contacts, dependants,
documents, notes, skills, qualifications, bank accounts, tax
identifiers, custom-field values, **and pension fund membership**. A
document artefact is person-scoped even when its content concerns
employment; the contract-management record that uses it is the
employment-scoped row.

#### Configuration/reference records

Configuration/reference records are neither person- nor
employment-scoped: org structure, leave types/policies, shift
templates, work schedules, holiday calendars, workflow/report
definitions, and pension scheme/plan definitions. They define the
world employment records are written into; they are not themselves
events in one person's employment.

#### Process machinery

Process machinery is exempt by design: lifecycle events (the append-only
transition log; employment references inside event payloads are value
refs), workflow instances/tasks, audit/outbox rows, and notifications.
These rows record or coordinate processes; they do not acquire
employment ownership merely because their payloads name one.

#### Composite FK and write resolution

Every employment-scoped table carries `employment_id` and the
`employee_id` consistency guard and declares:

```text
FOREIGN KEY (tenant_id, employment_id, employee_id)
  REFERENCES employments (tenant_id, id, employee_id)
```

A row can therefore never reference a stint belonging to a different
employee. Nullable `employment_id` is permitted only where the record
type explicitly supports an unassigned state — the designed case is an
open `ShiftAssignment` — and `employee_id` MUST be null/not-null
together with it.

Exactly one `active` stint exists per employee, but a future-dated
rehire (`status='future'`) MAY coexist with the still-active current
stint. Writers therefore MUST NOT treat "the active stint" as a
universal default:

- writers default to the stint whose half-open `[startDate, endDate)`
  interval covers the record's effective/event date;
- in the overlap window, or for retro/future-dated writes, the caller
  MUST pass `employment_id` explicitly;
- a writer that cannot resolve one unambiguous stint MUST reject rather
  than silently choose one.

This is the single write-path ruling for leave, attendance, payroll,
and every later module.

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
eligibility             -- JSONB criteria; `employmentTypes` carries
                        --   SYS_EMPLOYMENT_TYPE value UUIDs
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

**Decided, build deferred (D25, generalized by D26 — `adr/0009` /
`adr/0011`) — employment-stint binding.** All four tables gain
`employmentId NOT NULL` with a composite FK `(tenant_id, employment_id,
employee_id) → employments (tenant_id, id, employee_id)` (the employment
must belong to the same employee); `LeaveBalance`'s unique becomes
`(tenant_id, employment_id, leave_type_id, period)`; `ON DELETE CASCADE`
on `employee_id` becomes `RESTRICT` (leave history is never disposable;
`purgeEmployeeData` ordering adapts). A re-hire's new stint therefore
starts a clean ledger instead of colliding with the prior stint's
balances. Writes resolve `employment_id` under §5's global rule — the
covering stint by default, explicit in overlap/retro/future-dated cases.
Shipped in its own follow-up card (ledger, sweeps, queries, `leave.md`, compat); the
shapes above remain the built state until then.

### AttendanceCorrection  (placeholder — attendance core lands V1.1, `05`)

Routes through `WorkflowInstance` like other approvals — the correction is
a workflow decision, not a direct edit.

```text
id
tenant_id
employmentId
employeeId              -- composite-FK consistency guard (D26)
clockEventId / date
requestedInAt
requestedOutAt
reason
status
workflowInstanceId
```

Attendance corrections are employment-scoped under the §5 framework; the
detailed pre-build shape lives in `modules/attendance` §6.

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
- `CustomFieldDefinition`'s v1 field grammar is frozen. D27 adds
  `lookup-data-ref` and `lookup-data-multi-ref` only in the additive v2
  field grammar (config-engine §3/§8); `config.listCode` is the portable
  binding, frozen when the definition is created with no rebind path, and
  never an embedded copy of list values.

### WorkflowInstance / WorkflowTask (Phase-3 minimal approval core)

The Phase-3 shape mirrors `spec/modules/leave` §7.1 verbatim (F-LEAVE-4 —
this is the recorded next-edit mirror): one linear `approval` task per
instance; `workflowDefinitionId` stays NULL until the Phase-5 definitions
graph backfills it; `subjectType`/`subjectId` bind the subject BY VALUE —
polymorphic, no FK (the `TenantMembership.businessUserId` value-ref
precedent, formerly `IdentityStub.userId` — §12's
composite-FK exception class is for independently-owned history only).
ONE live process per subject: `UNIQUE (tenant_id, subjectType, subjectId)
WHERE status='pending'`.

```text
WorkflowInstance:  id, tenant_id, type, workflowDefinitionId?,
                   subjectType, subjectId,      -- value refs, NO FK
                   requestedBy?,                -- actor FK (§10);
                                                -- NULL = system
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
actorId                 -- composite FK → users (§10, adr/0009); system
                        -- events stamp SYSTEM_PRINCIPAL_ID (NULL still
                        -- legal until every writer stamps a principal)
actorType               -- user | api_user | system_job | support — the
                        -- principal's userType at write time (part of
                        -- the canonical hash input)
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

### RecordLock  (optional edit lock — config-engine §7.5)
One row per locked record; the row's existence is the lock. It tells other
users that someone is editing, so they do not waste effort. It carries no
integrity: saves are guarded by `rowversion` (`02` §10.1).

```text
id
tenant_id
recordType              -- a module's registered record type
recordId                -- value ref to a table only that module knows
holderId                -- composite FK → users
lockedAt
```

Unique per `(tenant_id, recordType, recordId)`. Standard audit columns, RLS +
`FORCE`. Locks have no expiry. Taking one inserts and releasing deletes, so
`app_runtime` holds no UPDATE (`policy-coverage.json` `grantExceptions`). The
module removes the lock with its record; subject erasure removes locks on the
subject's record and locks the subject holds.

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

### LookupDataList / LookupDataValue — bounded tenant Lookup Data (D27)

Lookup Data is tenant-owned configuration data for simple non-sensitive
selection values. It is the narrow D27 exception to the concrete-catalog
rule: a list or value carries no behavior of its own, no domain-specific
invariant, and no module ownership. Sensitive personal data MUST never be
placed in lookup values; sensitivity belongs to consuming business
fields, never to lookup lists. The physical tables are
`business.lookup_data_lists` and `business.lookup_data_values`; both are
implementation details behind the platform contracts (`02` §10.2/§14.1).

Both normalized columns reuse the existing tenant-catalog normalization
rule verbatim — the generated-column rule used by the skills,
qualification-type, and scope-group catalogs and mirrored app-side by
`normalizeCatalogName`: ASCII punctuation becomes a space, whitespace
runs collapse to one space, and the outcome is trimmed and lowercased.
Non-ASCII punctuation is unchanged. Lookup Data defines no divergent
normalization rule. The normalized forms are uniqueness keys only; they
never rewrite the stored canonical code or display label.

```text
lookup_data_lists:
  tenant_id
  id
  code                    -- immutable uppercase-snake business code;
                          -- SYS_ is reserved for platform-seeded lists
  code_normalized         -- GENERATED tenant-catalog-normalized form
                          -- (rule above); forever-unique per tenant
                          -- across every lifecycle state
  name
  description?
  module?                 -- optional administration-filter text only
  child_code?             -- optional child list code for dependent
                          -- list resolution; service-validated, no FK
  is_builtin              -- provisioning provenance only
  idempotency_key?
  idempotency_fingerprint?
  active                  -- boolean NOT NULL DEFAULT true
  purged_at               -- reserved schema metadata only; no purge surface
  PRIMARY KEY (tenant_id, id)
  UNIQUE (tenant_id, code_normalized)

lookup_data_values:
  tenant_id
  id                      -- UUID is the only public stable identity;
                          -- there is no user-facing value code
  list_id
  label                   -- editable display label
  label_normalized        -- GENERATED tenant-catalog-normalized form
                          -- (rule above); forever-unique per list across
                          -- active+inactive+archived
  position                -- nullable integer dense rank; active values
                          -- own contiguous positions 1..count(active), while
                          -- inactive/archived values carry NULL
  is_seeded               -- provisioning provenance only
  idempotency_key?
  idempotency_fingerprint?
  active                  -- boolean NOT NULL DEFAULT true
  purged_at               -- reserved schema metadata only; no purge surface
  PRIMARY KEY (tenant_id, id)
  UNIQUE (tenant_id, list_id, label_normalized)
  FOREIGN KEY (tenant_id, list_id)
    REFERENCES lookup_data_lists (tenant_id, id) ON DELETE RESTRICT
```

`position` carries only the simple database CHECK that a stored rank is
positive; it intentionally has no uniqueness or contiguity CHECK because
dense ranking is a multi-row write invariant. The administration service
maintains it inside one tenant transaction while holding the parent-list row
lock; every shifted sibling is rowversioned and audited. Owner-tier/manual
writes that bypass the service can therefore break the invariant and are
outside the supported write path.

Both tables carry the canonical §10 ownership/audit tail, composite
actor FKs, RLS + `FORCE`, tenant-scoped policy coverage, and runtime
grants `SELECT, INSERT, UPDATE` only — no runtime `DELETE` grant.
`purged_at` is retained only for schema consistency. Lookup Data has no
purge/unpurge endpoint, permission, administration view, UI, or
runtime/physical-delete surface; owner-tier whole-tenant erasure remains
the manifest-driven operational path. The rows are configuration data,
not subject data: they register `ERASURE_MANIFEST` scope `tenant`, ride
tenant export/delete, and have no subject-erasure behavior.

`module` is optional plain classification text. It is validated only for
basic shape/length, never membership in a hard-coded authoritative module
registry. Administration UI suggestions may align with high-level product
areas such as `hr`, `time-leave`, `payroll`, `reports`, and
`administration` without making those suggestions restrictive; seeded HRM
lists may use `hr`. Classification never affects permissions, business
validation, lookup availability, references, ownership, entitlement,
lifecycle, or cross-module use. Administration filtering is: no `module`
query parameter = All; `module=<id>` filters one classification; an
explicit unclassified filter may exist; unclassified lists remain visible
under All.

`child_code` is the approved simplified dependency model: a parent list
may optionally identify one child list; multiple parent lists may share
the same child; there are no value-level relationship or mapping tables,
no fixed hierarchy, no exclusive ownership, and no transitive graph
machinery. Ordinary lookup controls remain independent, and consuming
fields perform no field-scoped dependency validation in this program. The
service validates existence, tenant ownership, code shape, and
non-self-reference when `child_code` is written; a hard self-referential
FK is unnecessary because list codes are immutable and rows are never
physically deleted at runtime. `child_code` is editable through list
administration with `lookup-data:write`; the central UI may display it,
while dependent parent/child control UI belongs to a future dedicated
consuming control.

Lifecycle state is represented by `active` plus `deleted_at` and applies
identically to lists and values:

| State | Meaning | New selections | Existing stored values | Available action |
|---|---|---|---|---|
| Active | `active=true`, `deleted_at IS NULL` | Allowed | Readable | Deactivate or Archive |
| Inactive | `active=false`, `deleted_at IS NULL` | Not allowed | Readable | Activate or Archive |
| Archived | `deleted_at IS NOT NULL` | Not allowed | Readable | Restore to Active |

Additional lifecycle rules:

- restore from Archived returns the row to Active;
- value positions follow the dense-rank invariant above: deactivating or
  archiving an Active value nulls its position and closes the active-rank
  gap; Activate/restore appends at `count(active)+1`; rows already outside
  Active hold no position;
- archiving a list does not cascade archive its values, but values under
  an inactive/archived list are not editable or selectable;
- creating values under an inactive/archived list is rejected;
- value edits and value lifecycle transitions are rejected while the
  parent list is inactive/archived;
- parent and child lifecycle states are independent. Deactivating or
  archiving a parent never deactivates, archives, restores, or otherwise
  changes the child. While the child itself is active it remains
  independently available through
  `GET /lookup-data/options/:listCode`, even when every parent referring
  to it is inactive or archived;
- seeded rows follow exactly the same administration and lifecycle rules
  as tenant-created rows;
- seed refresh is insert-if-absent only and never reactivates, restores,
  renames, or reorders administrator-managed rows;
- provenance (`is_builtin`/`is_seeded`) makes provisioning reliable and
  auditable only; it never changes user-facing behavior.

The lifecycle permission mapping is fixed: Active ↔ Inactive =
`lookup-data:write`; Active/Inactive → Archived = `lookup-data:archive`;
Archived → Active = `lookup-data:restore` (§3). Every transition is
audited. List/value creates carry the normal idempotency-key/fingerprint
configuration-atom protection; mutating writes carry `02` §10.1
`expectedRowversion` concurrency.

Normalized value labels are forever-unique per list across active,
inactive, and archived rows. Creation and rename both apply the same
tenant-catalog normalization rule and check every state before writing;
the database unique index is the final integrity backstop. A collision
is rejected with `LOOKUP_DATA_VALUE_LABEL_IN_USE` as specified in `02`
§10.2 — never by creating a duplicate and never by implicitly activating
or restoring the existing row.

Correct list membership is validated by the shared Lookup Data service at
write time. The database FK proves tenant-scoped existence; it cannot
prove that a value belongs to the semantically intended list. Stored
references remain readable after rename, deactivation, or archive through
the shared resolution contract; the runtime picker endpoints expose only
currently selectable values and are not historical-label-resolution APIs.

Seeding happens through tenant provisioning/seed refresh, never through
consumer-data migration. Seeded values use fixed committed UUID constants
for deterministic tests and portable platform seeds; those UUIDs remain
the only public identifiers and introduce no hidden user-facing value
code. The initial vocabulary is:

| List code | Seeded labels |
|---|---|
| `SYS_PERSON_TITLE` | Mr, Mrs, Ms, Miss, Dr, Prof |
| `SYS_GENDER` | Male, Female |
| `SYS_MARITAL_STATUS` | Single, Married, Divorced, Widowed, Separated |
| `SYS_EMERGENCY_CONTACT_RELATIONSHIP` | Spouse, Parent, Child, Sibling, Relative, Friend, Guardian, Other |
| `SYS_DEPENDANT_RELATIONSHIP` | Spouse, Child, Parent, Sibling, Other |
| `SYS_EMPLOYMENT_TYPE` | Permanent, Contract, Temporary, Intern |
| `SYS_EMPLOYMENT_BASIS` | Full-time, Part-time, Casual |

## 9. Sensitive Data & Field Groups

Field groups are permission scopes beyond entity-level RBAC (`07`).
Sensitivity belongs to the consuming business field, never to a Lookup
Data list: `title` is base employee data; `gender` and `maritalStatus`
are identity-group data regardless of the list that supplies their
labels.

| Group | Covers | Controls |
|-------|--------|----------|
| `compensation` | CompensationRecord, future payroll entities | scoped permission + full audit on read/write |
| `financial` | BankAccount | scoped permission + column encryption |
| `identity` | TaxIdentifier, dateOfBirth, personalEmail, Address, gender, maritalStatus | scoped permission; column encryption applies to `TaxIdentifier.value` only |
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
- **Canonical ownership/audit tail** (D23, `adr/0009`) on **every
  tenant-scoped business table**, in this physical column order after
  the domain columns:

  ```text
  rowversion   bigint      NOT NULL DEFAULT 1   -- 02 §10.1 (shipped)
  created_by   uuid                              -- composite FK → users
  created_at   timestamptz NOT NULL DEFAULT now()
  updated_by   uuid                              -- composite FK → users
  updated_at   timestamptz NOT NULL DEFAULT now()
  deleted_by   uuid                              -- composite FK → users
  deleted_at   timestamptz                       -- visibility layer (below)
  ```

  Domain terms `rowversion`/`createdBy`/`createdAt`/`updatedBy`/
  `updatedAt`/`deletedBy`/`deletedAt`. The entity shapes elsewhere in
  this document list domain columns and MAY omit the tail — it is
  implied on every tenant-scoped business entity. Rules:
  - **Uniform, including append-only tables** (`AuditLog`,
    `LifecycleEvent`, `CompensationRecord`, `OutboxEvent`, …) — the
    tail is a structural invariant the migration test checks on every
    tenant-scoped table. Where the runtime grant forbids UPDATE/DELETE,
    `updatedBy`/`deletedBy`/`deletedAt` stay NULL.
  - Trailing lifecycle extras (`purgedAt`, completion/revocation-style
    timestamps) follow the tail and keep their domain meaning; domain
    state columns (`status`, `active`, version counters) stay in the
    entity attribute block.
  - Write paths stamp `createdBy` on insert, `updatedBy` on every
    update (beside the `rowversion` bump — `02` §10.1 conflict
    messaging reads it), and `deletedBy` on archive; system writes stamp
    `SYSTEM_PRINCIPAL_ID`. NULL stays legal in this phase; a NOT NULL
    contract follows once every write path stamps.
  - `createdBy` is load-bearing for lifecycle entities: it is one prong
    of the hard-delete privilege gate (below).
  - **Exempt:** `iso_countries` / `iso_subdivisions` — platform-global,
    RLS-exempt reference rows without `tenant_id` and with no tenant
    actor; they carry `rowversion`, `createdAt`, `updatedAt` only.
  - *Built-state note:* today every table has `rowversion`; `createdBy`
    and `deletedAt` exist on the lifecycle tables only and `updatedBy`/
    `deletedBy` nowhere. The full tail and its FKs land together in one
    pass (core-identity PR-B) — never as unconstrained value refs first.
- **Referential actor integrity** (D23, `adr/0009`): every business-table
  actor column — the tail's `createdBy`/`updatedBy`/`deletedBy` and the
  domain actor columns (`AuditLog.actorId`,
  `CompensationRecord.actorId`, `LifecycleEvent.actorId`,
  `Termination.actorId`, `ImportJob.actorId`, `Delegation.actorId`,
  `LeaveAdjustment.actorId`, `LeaveRequest.decidedBy`,
  `WorkflowTask.decidedBy`, `WorkflowInstance.requestedBy`,
  `ReportExecution.requestedBy`, every `publishedBy`,
  `FileObject.uploadedBy`, `UserToken.invitedBy`,
  `AuthenticationEvent.userId`) — is a **composite FK** `(tenant_id, X)
  REFERENCES users (tenant_id, id) ON DELETE RESTRICT`. Rules:
  - `users`' own self-references use `NO ACTION` (owner-tier tenant
    teardown deletes every principal in one statement; RESTRICT checks
    row by row — the `compensation_records` self-FK precedent).
  - No extra indexes on actor columns: runtime never deletes
    principals, and teardown deletes children first (each FK check uses
    the `(tenant_id, …)` PK prefix).
  - Composite FKs to `users` from tables created before
    `business.users` cannot exist; every tenant-scoped table is created
    after it, so the FKs are declared inline in each CREATE.
- Effective dating (`effectiveFrom`/`effectiveTo`) for history entities:
  Employment, CompensationRecord, LeavePolicy.
- **Record lifecycle — two layers** (rule, not a list): the record-
  lifecycle model is TWO ORTHOGONAL LAYERS on every tenant-scoped
  business entity — the **visibility layer** (`deletedAt`/`deletedBy`,
  `purgedAt`, `createdBy` — administrative truth: mistakes, duplicates,
  cleanup)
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
  - **Lookup Data carve-out (D27):** `lookup_data_lists` and
    `lookup_data_values` deliberately narrow this default lifecycle
    surface. They retain `purgedAt` only for schema consistency but have
    no purge/unpurge or hard-delete endpoint, permission,
    administration view, UI, or runtime/physical-delete surface. Their
    states are exactly Active/Inactive/Archived as §8 defines; restore
    from Archived returns to Active. Creation always produces Active rows —
    a create request carrying `active:false` is rejected rather than
    coerced, and Inactive/Archived are reachable only through the lifecycle
    actions. Owner-tier whole-tenant erasure is
    the only physical removal path and is operational erasure, not a
    runtime lifecycle feature.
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
- Enums as concrete domain lookup tables where tenant-extensible and
  behavior/invariant-bearing (LeaveType), DB enums or CHECK constraints
  where fixed (status values). D27 Lookup Data is only for simple
  label/active selection values with no behavior of their own.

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
- **Placement routing** (`adr/0010`): `TENANT_EXECUTOR` is a routing
  executor behind the unchanged `TenantExecutor` interface —
  `withTenant(tenantId, fn)` asks `TenantDbResolver` for the tenant's
  `dbClusterKey` (context first, then `TENANT_DIRECTORY` with a short-TTL
  cache), takes that cluster's pool from the internal
  `BusinessPoolRegistry` (never exported; lint-banned outside
  `shared/db`), then runs the same transaction-scoped `SET LOCAL` path.
  An unknown key fails closed. The catalog always stays on the platform
  pool. Every RLS condition below applies on every cluster.
- **Cross-store reads in the auth path** go through ports, never through
  the platform executor from `shared/`: `TENANT_DIRECTORY` (tenant row +
  placement), `PLATFORM_SESSION_DIRECTORY` (platform-session liveness),
  `MEMBERSHIP_INDEX` (index writes) — all implemented in `catalog/`.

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
  business-schema migration is a defect. The only exception is the
  owner-approved bounded pre-first-release Lookup Data cutover (`14` §3):
  affected pre-release CREATE migrations may be rewritten to their final
  shapes, disposable development/test databases must be reset because
  checksums no longer match, and no backfill, dual-write, legacy columns,
  legacy readers, or legacy write acceptance exists. Meaningful N/N−1
  compatibility resumes from the first tagged baseline; after that baseline
  applied-migration immutability is absolute again.
- **Provisioning** = `INSERT tenants` + initial tenant-scoped seed
  (system principal `SYSTEM_PRINCIPAL_ID` first, then RBAC, security
  policy, Lookup Data vocabulary, invited admin principal) + retryable
  external side effects via
  `ProvisioningJob` (§2) — never `CREATE DATABASE`, never a template
  clone, never an Account (the admin's Account is created or linked at
  invite acceptance).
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
- **Principal erasure = anonymisation** (`adr/0009`): subject:user scope
  scrubs the principal's `email`/`displayName`, sets `status='revoked'`
  and `platformUserId = NULL`, and removes the `TenantMembership` row —
  it never deletes the `users` row, so every actor FK stays valid and the
  audit history keeps pointing at the (anonymised) principal. While the
  transitional credential columns remain on the principal (until PR-C
  moves them to the catalog Account), the same scrub replaces
  `password_hash` with the never-matching provisioning placeholder,
  clears `totp_secret`, and disables `mfa_enabled` — revocation blocks
  use; erasure must also end possession of the credential material. This
  replaces the current subject rule that deletes the `users` row (and,
  through it, the subject's `api_keys` by `created_by` — that cascade is
  retired with the `api_user` principal model). No SET-NULL release of
  actor pointers is needed. Subject:employee scrubbing is unchanged. Legal hold / statutory retention still
  mediates (`07` §8). `business.users` holds no DELETE grant for
  `app_runtime`; owner-tier tenant teardown deletes principals last.
- **Account erasure** is a separate catalog operator path (`adr/0008`):
  allowed only when the Account has no non-revoked memberships (or after
  each tenant is anonymised). The Account is retained as a tombstone:
  set status to `deleted`, scrub display name, null password hash, TOTP
  secret, password-profile fields and the default-tenant preference, and
  disable MFA. Explicitly delete
  its emails, tokens, password history, recovery codes, identities,
  platform sessions, operator grants and memberships in FK-safe order;
  all Account-owned catalog FKs use `ON DELETE RESTRICT`. Scrub
  `AccountAuthEvent.emailAttempted` while retaining event telemetry.
  `platform_audit_logs` is untouched; `PlatformDek` is never shredded by it.
- Transactions stay inside one DB/one executor. Cross-domain writes
  (invite acceptance → catalog Account → business principal link →
  `TenantMembership`) are orchestrated idempotently with reconciliation,
  not 2PC.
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
  reconciliation (`User.platformUserId`, `Session.platformSessionId`,
  `UserToken.acceptedPlatformUserId`; and the reverse,
  `TenantMembership.businessUserId`).
- Every business actor reference is a composite FK to a tenant principal
  (§10) — integrity is the database's job, never a stamping convention.
- Balance invariants (LeaveBalance = entitlements + adjustments − taken)
  maintained transactionally; verified by scheduled consistency job.

## 13. Deliberately Deferred

- Payroll domain entities (PayComponent, PayRun, Payslip, PayPeriod…) → `15`;
  the V1 schema already contains everything payroll plugs into
  (CompensationRecord, BankAccount, TaxIdentifier, LegalEntity, WorkSchedule).
  Employment-level payroll artefacts classify as employment-scoped under
  §5; catalogs/configuration and batch/run machinery do not inherit that
  label merely by living in the payroll module.
- Retirement & Pension framework entities → the future module spec; §5
  fixes the ownership split now (fund membership person-scoped,
  enrolments/contributions employment-scoped, scheme/plan definitions
  configuration/reference) and `15` §2 keeps jurisdiction rules in the
  statutory-pack seam.
- Attendance domain detail (ClockEvent, ShiftAssignment, OvertimeRule) →
  `modules/attendance`; WorkSchedule/Delegation/AttendanceCorrection
  placeholders included now. The attendance spec is employment-keyed
  under §5 before implementation.
- `HealthIncident` (HSE incident log → investigation workflow → regulatory
  report) → Later bucket (`05` §2); placeholder only.
- Reporting/metering rollups across tenants → `14`; catalog-side aggregate
  tables fed by outbox events.
