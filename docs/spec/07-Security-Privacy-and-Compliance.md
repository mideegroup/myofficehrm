# myOfficeHRM — Security, Privacy & Compliance

<!--
status: normative
version: 0.5
owner: product owner
depends-on: 00 (non-negotiables, F6–F8, D7), 03 (§9 field groups, entities)
last-updated: 2026-11-26
-->

HR systems hold the most sensitive data a company owns — salaries, bank
details, identity documents. Security is a core architectural concern, and in
this product it is also **commercially** load-bearing: the premium triggers
(SSO, audit retention, dedicated tenancy) all depend on this layer being
credible.

---

## 1. Authentication (per-tenant — `00` F7/F8)

Credentials live as **tenant-scoped rows in the shared business DB** —
never in catalog:

- Secure password hashing (argon2id/bcrypt cost-tuned)
- Org-configurable `PasswordPolicy` (`03` §3): complexity, expiry, history,
  lockout attempts/duration — enforced by the auth module, tenant-admin
  tunable; lockout/expiry state lives on `User` (`failedLoginAttempts`,
  `lockedUntil`, `lastPasswordChangeAt`), reuse checks via `PasswordHistory`
- `Session`/`RefreshToken` as tenant-scoped rows in the business DB
  (`03` §3): hashed refresh tokens at
  rest, expiry + rotation-on-use, reuse-detection revokes the session family
- Device/IP/user-agent metadata on sessions → admin "active sessions" views,
  per-device revocation, security-event auditing
- MFA: TOTP architecture from Phase 1; **required for privileged roles** on
  SaaS tier; encrypted `totpSecret`; `MfaRecoveryCode` one-time recovery
  codes (`03` §3)
- Password reset, invite and email-verification tokens via `UserToken`
  (`03` §3); rate limiting; login auditing via `AuthenticationEvent`;
  account protection
- **Web**: httpOnly cookie + CSRF (D7). **Mobile/BFF**: OIDC-shaped
  auth-code + PKCE tokens (`13` §4) — the identity layer is OIDC-shaped from
  day 1 so premium SSO builds on it, not around it
- SSO/SAML/SCIM is a premium pack (`12`) — tenant-local IdP config and
  federated identities live as tenant-scoped rows in the business DB, no
  platform-level federation needed

## 2. Authorization

- RBAC: `Role`/`Permission`/`UserRole` as tenant-scoped rows in the
  business DB; permission keys are `resource:action` (`03` §3)
- **Field-level access control is mandatory, not future scope** — `03` §9
  field groups (`compensation`, `financial`, `identity`, `documents`,
  `notes`) gate sensitive columns; entity-level permissions alone leak salary
- Scoped roles: `UserRole.scopeDepartmentId/scopeLocationId` columns exist
  now so department/location scoping lands without migration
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
mandatory. Field/department scoping inside a tenant is §2's job.

## 4. Sensitive Data & Encryption

- Envelope encryption for designated fields (`03` §9): `BankAccount`,
  `TaxIdentifier`, `totpSecret`, webhook secrets, `IntegrationConnection`
  credentials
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
  no silent access).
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
  drop-database).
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
- Webhook secrets + API keys hashed/encrypted; scoped permissions per key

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
