# myOfficeHRM — Security, Privacy & Compliance

<!--
status: normative
version: 0.12
owner: product owner
depends-on: 00 (non-negotiables, F6–F8, D7, D23), 03 (§9 field groups,
            entities), adr/0008 (Accounts + token exchange), adr/0009
            (principals + actor integrity)
last-updated: 2026-12-26
-->

HR systems hold the most sensitive data a company owns — salaries, bank
details, identity documents. Security is a core architectural concern, and in
this product it is also **commercially** load-bearing: the premium triggers
(SSO, audit retention, dedicated tenancy) all depend on this layer being
credible.

---

## 1. Authentication (global Account + tenant entry policy — `00` F7/F8, `adr/0008`)

One person has **one global Account** in catalog — one password, one TOTP
enrollment, across every tenant they belong to. Tenant **access** stays
tenant-owned (`User` principals, tenant sessions, RBAC, audit under RLS).

**Account (catalog)**

- Secure password hashing — argon2id, `adr/0006` parameters
- **Platform credential policy** (`catalog.platform_settings`
  `account.password_policy`): complexity floor, history
  (`AccountPasswordHistory`), lockout — one credential, one policy
- **Lockout is progressive and keyed on (account, ip)** with a soft lock —
  never a hard account-wide lock alone (a global hard lock would let an
  attacker lock one person out of every tenant). The per-(account, ip)
  count is derived from recent failed logins in `AccountAuthEvent`
  (`03` §2 — persistent, multi-instance-safe); the Account's
  `failedLoginAttempts`/`lockedUntil` hold only the account-wide soft
  lock; the in-process route × ip limiter stays as the front-line
  throttle
- **Platform session** (`03` §2): hashed refresh credential at rest,
  expiry + strict rotation-on-use. Replay of one of the newest 20
  rotated-out, once-valid credentials is reuse and revokes the family; a
  well-formed but never-valid secret is only an authentication failure — the
  `psid` exposed in access tokens must never act as global revocation
  authority. The bounded retention window caps session-row growth; once
  displaced from that window, a once-valid credential is indistinguishable
  from a forged secret and therefore cannot safely trigger family revocation.
  Retention is count-based because every rotation shares the session's
  expiry; pruning by credential age cannot shrink a live session's evidence
  array.
  `mfaVerifiedAt` records the second factor — **MFA is verified once per
  platform session**
- MFA: TOTP; `totpSecret` sealed under the platform DEK (§4);
  `MfaRecoveryCode` one-time recovery codes on the Account
- **Emails** (`AccountEmail`): one global uniqueness namespace across
  primary and recovery addresses. Primary-email change requires
  re-authentication (password + MFA when enrolled — step-up semantics),
  keeps the current verified address active until the new address
  verifies, completes in one locked platform transaction, and revokes
  every platform session — the user signs in fresh with the new address.
  The previous address receives informational security notifications
  only (at request time and at completion) — no reversal or recovery
  link exists; the notices advise contacting an administrator if the
  change was unauthorized. Automatic email reversal was removed
  deliberately (adr/0008): bearer reversal links have no correct sweep
  semantics under adversarial click ordering. A recovery email is
  verified before use; adding/changing it requires re-authentication
  and notifies the primary address
- **Password reset** (`AccountToken`) is delivered only to the *verified
  primary* (the current sign-in address) — never to historical
  addresses, never through a recovery address. Recovery-address-based
  recovery is a separate workflow (V1 release gate —
  `docs/roadmap/account-security-deferred.md`). Reset revokes all
  platform sessions and never disables MFA. Active and invited Accounts
  are both resettable; resetting an invited Account preserves `invited`
  status, so recovery never becomes sign-in capability before a valid
  invitation links and activates it
- **Default tenant preference** (`Account.defaultTenantId`) is account
  UX state in the same self-service category as a password or recovery
  address change — never a credential, authorization input, or tenant
  resolution source. The explicit pin write is independent account
  self-service: it validates only the membership index (active membership
  in an active tenant visible from the host), never evaluates or bypasses
  tenant-entry policy, and tenant entry never waits on it. The first
  successful invitation acceptance initializes it atomically only when
  the Account had no active membership beforehand; implicit
  initialization never overwrites an existing preference
- Global login telemetry → `AccountAuthEvent`; constant-shape failures
  (unknown account / wrong password / locked / non-active are
  indistinguishable in response and timing)

**Tenant entry (`POST /auth/select-tenant`)**

- Platform token required; the principal (`platformUserId = account`,
  `active`, interactive type) is verified inside `withTenant()` — the
  membership index only populates the picker. Unknown tenant and
  non-member return the identical `TENANT_ACCESS_DENIED`
- Auto-selection is presentation flow, not authorization: precedence is
  fixed deployment → valid default preference → sole active membership.
  Validity is evaluated against the server-filtered picker list (tenant
  liveness + host binding) and requires active membership status. A stale,
  disabled, suspended, non-member, or host-invisible pin is ignored exactly
  where it is read and is never silently repaired or deleted — preference
  state may be wrong, but it cannot widen access. Every selected tenant,
  including an auto-selected one, still enters only through the
  authoritative `select-tenant` flow
- **Tenant `SecurityPolicy`** (`03` §3, tenant-admin tunable):
  - `requireMfa`, ORed with the SaaS privileged-role mandate: when
    `DEPLOYMENT_TOPOLOGY=saas`, a principal holding either seeded privileged
    role (`tenant-admin` or `system-administrator`) is MFA-required even if
    the tenant-wide flag is false. Not enrolled → `MFA_ENROLLMENT_REQUIRED`
    (enroll globally, then enter); enrolled but the platform session not
    MFA-verified → `MFA_STEP_UP_REQUIRED`; verified →
    **enters immediately — no double 2FA**. SaaS policy writes MUST NOT
    remove the last supported MFA method. A pre-existing empty method list
    is treated as `{totp}` for those mandated roles — the safe repair
    transition, since TOTP is the only supported method — never as a
    privileged-administrator lockout
  - `minPasswordLength` / `requiredPasswordClasses` /
    `maxPasswordAgeDays` vs the Account's non-secret password profile →
    `passwordChangeRequired` for that tenant, never a silent pass
  - `sessionIdleMinutes` / `sessionAbsoluteMinutes` → tenant session
    expiry; `allowedMfaMethods` (`{totp}`); `ssoEnforced` reserved
- **Tenant session** (`03` §3): child of the platform session, no refresh
  credential; device/IP/user-agent metadata → admin "active sessions"
  views and per-device revocation. A tenant admin's revocation affects
  only that tenant and is not undone by refresh-driven automatic re-entry:
  the same platform session cannot mint a replacement tenant session after
  `admin-revoke`; re-entry requires a fresh global sign-in. Global
  sign-out / password change / Account disable kills every tenant session
  via the platform-session (`psid`) check
- Tenant-entry auditing via `AuthenticationEvent`; rate limiting on every
  credential route
- Invitations via the tenant-side invite `UserToken`; possession proves
  control of the invited address (accept links an existing Account or
  creates one)

**Tokens & transport**

- Two access-token audiences (`adr/0006` as amended): `platform`
  (Account, `psid`) and `tenant` (principal, `acct`, `tid`, `sid`,
  `psid`) — never interchangeable; the tenant token's `tid` is a
  server-side resolution source (§3)
- **Web** (D7): the platform **refresh credential** rides the httpOnly
  `mohr_refresh` cookie + CSRF. **Access tokens — platform and tenant —
  live in JS module memory only and travel as `Authorization: Bearer`**:
  never `localStorage`/`sessionStorage`, never a cookie. The tenant
  token's `tid` is a tenant-resolution source, so it must not be
  persisted where XSS can harvest it, and it must not be ambient (a
  cookie would attach tenant context to cross-site requests and
  cannot hold different tenants per tab). After a reload the client
  re-enters via `/auth/refresh` → `select-tenant`; the remembered
  tenant ids — per tab in `sessionStorage`, most recent in
  `localStorage` (`adr/0008`, amendment 2026-12-26) — are UX hints the
  server re-verifies, never credentials. **Mobile/BFF**: OIDC-shaped token flow (`13` §4) — the
  identity layer stays OIDC-shaped so premium SSO builds on it, not
  around it
- SSO/SAML/SCIM is a premium pack (`12`): corporate identities attach to
  the Account as `UserIdentity` rows (tenant-scoped when `tenant_id` is
  set), so a person keeps their password identity for other tenants;
  `SecurityPolicy.ssoEnforced` gates entry once the pack lands

## 2. Authorization

- RBAC: `Role`/`Permission`/`UserRole` as tenant-scoped rows in the
  business DB; permission keys are `resource:action` (`03` §3)
- **Principals** (`adr/0009`): every actor is a tenant `User` principal —
  `user`, `api_user`, `system_job`, `support`. API keys authenticate as
  their `api_user` principal and inherit its `UserRole` grants — one RBAC
  path, no per-key scope JSON. `system_job`/`api_user` can never log in
  interactively; `support` only inside an audited break-glass window
- **Field-level access control is mandatory, not future scope** — `03` §9
  field groups (`compensation`, `financial`, `identity`, `documents`,
  `notes`) gate sensitive columns; entity-level permissions alone leak salary
- **Explicit grant scope** — `UserRole.scopeType`:
  `all` (unbounded), `self` (own linked employee only — ESS and alumni,
  e.g. payslip/leave read without tenant-wide exposure), `scoped`
  (department ∩ location ∩ manager subtree ∩ scope group). All-NULL scope
  columns never imply tenant-wide access
- Enforced server-side on every protected operation — hiding UI is not
  authorization (`00` §3)

## 3. Tenant Isolation — Infrastructural (RLS)

Isolation is engine-enforced PostgreSQL RLS on the shared business DB
(`00` F6, `adr/0007`): every tenant-scoped table carries `ENABLE` +
`FORCE ROW LEVEL SECURITY` with a policy on
`tenant_id = current_setting('app.current_tenant_id', true)`; the runtime
role is `NOSUPERUSER NOBYPASSRLS` and never the migration/owner role;
tenant context is transaction-scoped `SET LOCAL` only — never session
`SET`, never convention filtering (`00` §5). Catalog/platform tables are
platform-global (no policy; `tenant_id` where present is a plain
`Tenant` reference, never an isolation key) and are read via the platform
executor only. Per-tenant DEK envelope encryption adds a crypto-isolation
layer for sensitive field groups (§4). The remaining attack surface
narrows to **tenant resolution + the scoped-executor path** (§4 of `02`)
— it gets the heaviest tests (`08`): wrong-context, stale-cache,
spoofed-context, policy-coverage, and connection-reuse cases are
mandatory. Resolution sources are host config and the signed tenant
token's `tid` (`adr/0008`); added mandatory cases: cross-tenant token
replay, host/token disagreement, platform/tenant audience misuse, and
placement routing to an unknown cluster key (fails closed, `adr/0010`).
Field/department scoping inside a tenant is §2's job. The Account's
default-tenant preference is deliberately absent from that source list:
it may choose which picker row a client attempts, but it MUST NOT resolve
tenant context, satisfy host/token agreement, or authorize entry.

## 4. Sensitive Data & Encryption

- Envelope encryption for designated fields (`03` §9): `BankAccount`,
  `TaxIdentifier`, webhook secrets, `IntegrationConnection` credentials
  under the tenant DEK; the Account `totpSecret` under the **platform
  DEK** (`03` §2 `PlatformDek`, `pdek1.`) — a cross-tenant secret is never
  sealed under one tenant's key
- **Per-tenant DEK envelope encryption** for sensitive field groups
  (`adr/0007`): SaaS KEK via KMS (`14` §6); self-hosted KEK = deployment
  master key, customer-managed, **never stored in the DB** — env-var
  sealed minimum. Crypto-shred of a tenant's DEK is the erasure floor
- Encrypted-field values are **redacted in audit payloads** (`03` AuditLog)
  and never logged
- Restricted field groups get scoped permissions + read/write auditing
- **Key rotation**: envelope keys rotatable via `KMSProvider` — rotation
  policy with a documented re-encrypt path

## 5. File Security

Private by default · type + size validation (declared AND detected MIME —
`03` FileObject carries both) · safe generated object keys (original
filename display-only, never trusted) · authorized downloads via signed
access · **AV scanning in the upload pipeline** (`uploaded → scanning →
clean | quarantined`) — HR inboxes are a malware delivery vector · no
storage credentials exposed to clients · sensitive document access audited

## 6. Application Security

Input validation (DTO pipes) · output encoding · security headers · CSRF
protection on cookie flows · rate limiting + per-tenant quotas (`14` §4) ·
dependency scanning + SBOM + signed releases (`10`) · secrets in a store,
never in Git · safe production error responses · `http://` refused by BFF
clients (`13` §4)

## 7. Audit

Two audit domains (`03`):

- **Tenant AuditLog** — org domain: employee changes, compensation changes,
  payment details, permission changes, leave approvals, attendance
  corrections, payroll run transitions, config changes, security events.
  **Hash-chained** (`prevHash`/`hash`) for tamper evidence — payroll/HR
  audit requires provable logs.
- **PlatformAuditLog** (catalog) — operator actions: provisioning,
  entitlement changes, suspensions, support/break-glass access (`14` §6 —
  no silent access), Account-security changes (email, recovery email,
  MFA, operator grants).
- **Actor integrity** (`adr/0009`): every tenant audit/actor reference is
  a composite FK to a tenant principal; `actorType` names the principal
  type. Support actions run as the operator's own `support` principal —
  hidden from tenant directories, always visible in tenant audit. Security
  telemetry separates subject from actor: an administrator changing another
  principal's status records the target in `AuthenticationEvent.userId` and
  the acting admin in `createdBy`. Principals are never hard-deleted, so
  audit trails cannot orphan.
- Retention tiers + export + legal hold are premium (`12`); the log itself
  is always-on and free — security is not a paid feature.

## 8. Privacy & Compliance

Architecture provides (per original doc — these enable, never guarantee,
compliance): data export (`14` tenant export) · archiving · retention
policies · deletion where legally appropriate · access logging ·
restricted fields.

- **Retention vs legal hold**: a policy engine mediates "delete vs keep" —
  GDPR deletion requests meet payroll statutory retention; legal hold
  freezes deletion. Spec before first DSR, not after. On lifecycle
  entities (`03` §10) retention sweeps on `deletedAt`; `purgedAt` is a
  UI-state marker for the operator's Purged view, not the retention
  clock — the policy engine's sweep target is unchanged.
- Per-tenant deletion/export is scoped row operations + crypto-shred by
  design (F6, `adr/0007` — recorded capability regression vs
  drop-database). A tenant export never contains credentials (they belong
  to the Account, `adr/0008`).
- **Per-tenant right-to-erasure ≠ Account erasure** (`03` §11): erasing a
  person in tenant A anonymises the A principal (`revoked`,
  `platformUserId = NULL`, PII scrubbed) and the A employee PII, and
  removes the A membership — the person stays active in tenant B. Account
  erasure is a separate catalog path, allowed only once no non-revoked
  memberships remain; the tombstone scrub includes the default-tenant
  preference together with credential material.
- The software MUST NOT claim automatic legal compliance; organisations
  configure and operate per applicable law. Docs say this plainly.
- SaaS adds: DPA, subprocessor list, data-residency option (dedicated tier),
  SOC2 roadmap (`14` §6).

## 9. Plugin & Extension Security

A plugin or integration MUST NOT gain unrestricted tenant access (`00`
non-negotiable applies to extensions):

- Explicit capability grants; provider interfaces are the boundary
- Untrusted third-party code is **out-of-process or signed-only** until a
  sandbox model exists — in-process marketplace code on shared infrastructure
  is an unacceptable blast radius (`06`)
- Webhook secrets + API keys hashed/encrypted; a key's permissions are its
  `api_user` principal's role grants (`adr/0009`)

## 10. Payroll-Specific Controls

- PayRun lifecycle transitions are individually audited (calc → verify →
  approve → lock — `15` §1)
- Compensation/bank writes require `compensation`/`financial` field-group
  scopes + step-up audit
- Payslip access is ESS-scoped to the owning employee (`13`); payslip
  payloads never appear in push notifications (`16` §4)
- Determinism + golden vectors (`15` §4) are security controls: a payroll
  that recomputes differently is a defect that hides fraud

## 11. Prohibited Flexibility (unchanged — constitution line)

No arbitrary JavaScript · no arbitrary SQL · no unrestricted HTML injection ·
no configuration that bypasses authorization — anywhere, including payroll
formula DSL and report definitions (`15` §1, `06` §4).

## 12. Security Testing (unchanged + additions)

All original coverage plus: tenant-resolution/executor abuse
(wrong-context, stale-cache, spoofed context, session-`SET` leaks) · RLS
policy-coverage and connection-reuse checks (`08`) · field-group bypass
attempts · encrypted-field exposure in
audit/log payloads · session rotation/reuse · file quarantine flow · BFF
capability-downgrade paths · license-token forgery · migration-window
cross-version access (`14` §3).

Identity additions (`adr/0008`/`0009`/`0010`): no double MFA on tenant
entry · MFA enrollment gate + step-up · cross-tenant tenant-token replay ·
host/token tenant disagreement · platform↔tenant audience misuse (both
directions) · tenant-local session revoke leaves other tenants intact ·
password change kills every tenant session · constant-shape
`TENANT_ACCESS_DENIED` (unknown tenant vs non-member) · invite accept for
existing and new Accounts + retry idempotency · reset delivered only to
verified addresses · recovery-email change notification · membership-index
rebuild parity · actor-FK violations and `app_runtime` DELETE denial on
`users` · `scopeType=self` never widens · unknown placement key fails
closed.
