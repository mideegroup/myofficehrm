# 0008 — Global Accounts & Two-Step Tenant Token Exchange

<!--
status: accepted (owner sign-off 2026-12-12 — constitution amendment `00` v0.6.0)
decides: 00 §6 F7 (revised — identity placement), F8 (revised — sessions),
         F13 (amended — tenant resolution sources), D7 detail (token
         audiences + exchange), D20 (amended — sign-in identity anchor)
supersedes: 0002 (per-tenant credentials)
amends: 0004 (resolution sources), 0006 (token claims, TOTP at-rest key),
        0007 (F7 portion — identity/session placement)
spec-of-record: 07 §1 (authn), 03 §2–§3 (Account / TenantMembership /
              TenantSession / SecurityPolicy entities), 02 §4 (resolution),
              13 §4 (BFF auth), 14 §2/§5/§6 (provisioning, erasure, support)
date: 2026-12-12
-->

## Context

ADR 0002 (amended by 0007) placed credentials, MFA secrets, and sessions
as tenant-scoped rows in the business DB: one password and one TOTP
secret **per tenant**. The product's actual population breaks that
model:

- **One person, many tenants.** Contractors, supplier representatives,
  external auditors, and payroll bureaus belong to several tenants. Per-
  tenant credentials force a separate password and TOTP enrollment per
  tenant, split-brain password resets, and per-tenant lockout state for
  the same human.
- **Invited rows cannot exist.** `business.users.password_hash NOT NULL`
  forces a placeholder hash (`SEED_PLACEHOLDER_PASSWORD_HASH`) for every
  invited user — a credential-shaped value with no credential behind it.
- **Offboarding locks people out of their own records.** Employees sign
  up with a work email; when they leave, they lose that mailbox and with
  it password reset — and with it ESS payslip/tax-statement access in
  the tenant they left *and* access to every other tenant.
- **SSO readiness.** A corporate SAML/OIDC identity is tenant-scoped, but
  the same person's personal password identity must keep working for
  their other tenants. A per-tenant credential row cannot express "one
  person, several identities, several tenants".
- **Tenant 2FA policy without double 2FA.** Tenants need to require MFA,
  but a person verified once per session must not re-enter TOTP on every
  tenant switch.

The frozen `00` §3 non-negotiable *"Credentials, MFA secrets, and
sessions are tenant-scoped rows in the business DB"* forbade every fix.
This ADR records the owner-signed amendment.

## Decision

### Identity split — Account (catalog) vs Tenant Security Principal (business)

- **Account** = `catalog.platform_users` (table name kept; meaning
  widened from "vendor operators" to "every person"). Owns the
  authentication credential: `password_hash` (nullable — SSO-only
  accounts), `mfa_enabled`, `totp_secret`, `failed_login_attempts`,
  `locked_until`, `last_password_change_at`, a non-secret
  `password_profile` (length + character-class bitmask, recorded at set
  time), and `display_name`. Status: `invited | active | disabled |
  deleted`.
- Account-owned catalog tables: `account_emails` (primary + recovery,
  one global uniqueness namespace), `account_tokens` (`passwordReset |
  emailVerify | emailChange`), `account_password_history`,
  `mfa_recovery_codes`, `user_identities` (provider/subject links —
  schema only until the SSO pack), `platform_sessions` (+
  `mfa_verified_at`, `auth_method`), `account_auth_events`.
- **Operator authority is a grant, never implied by an account:**
  `catalog.platform_operator_grants` (`operator | support`).
- **Tenant Security Principal** = `business.users` (ADR 0009) — the
  tenant-owned access row. Tenant entry, RBAC, tenant sessions, and
  tenant audit stay tenant-scoped business rows under RLS. Catalog holds
  **no tenant authorization**.
- `business.users.platform_user_id` links a principal to its Account —
  a **value reference** (no cross-domain FK, `03` §12).

### Membership index — `catalog.tenant_memberships` (replaces IdentityStub)

The tenant picker must list a person's tenants before any tenant
context exists; catalog cannot read RLS'd `business.users` across
tenants. `tenant_memberships` (`platform_user_id`, `tenant_id`,
`business_user_id` value ref, status mirror, `last_accessed_at`,
`UNIQUE (platform_user_id, tenant_id)`) is a **derived, rebuildable
index** — the IdentityStub philosophy kept. It populates the picker
only; `select-tenant` always re-verifies the authoritative
`business.users` row inside `withTenant()`. Writes go through a
`MEMBERSHIP_INDEX` port implemented in `catalog/` (the
`TENANT_DIRECTORY` pattern) after the business commit; a reconcile job
repairs drift.

### Amendment 2026-12-25 — persisted default-tenant preference

`catalog.platform_users.default_tenant_id` is a nullable Account UX
preference, not a new identity or tenancy authority. It may influence which
membership a client attempts first; it is never a tenant-resolution source,
never satisfies host/token agreement, and never authorizes entry. The
explicit `PUT /auth/default-tenant` write is account self-service independent
of tenant entry: entry never waits on the write, write failure never blocks
entry, and entry policy is neither evaluated nor bypassed by pinning. Its
validation is Account-global membership-index validation only — active
membership in an active tenant. Host binding constrains picker visibility,
auto-selection, and entry, but never the preference write itself.

Auto-select precedence is fixed deployment → valid pinned default → sole
active membership. Validity is evaluated against the already server-filtered
membership list (tenant liveness, host binding, active membership status).
Invalid pins are ignored where read and are never silently repaired or
deleted; only an explicit repin or Account erasure changes the value. Both
preference writes are lifecycle-aware row writes, so a write queued behind
Account erasure cannot repopulate the scrubbed tombstone. First successful
invitation acceptance initializes the preference atomically only when no
active membership existed beforehand, and implicit initialization never
overwrites an existing pin.

### Amendment 2026-12-26 — web tenant restoration

**Scope.** This amendment governs the web SPA only. BFF clients own their
restoration UX; the server contract above is unchanged.

**Restoration precedence.** When the SPA bootstraps over a live platform
session (F5, a new tab, a browser restart), it enters the first tenant
this chain yields:

1. a valid `sessionStorage` hint (`mohr.tabTenantId`);
2. a valid `localStorage` hint (`mohr.lastTenantId`);
3. the server's auto-select ordering — fixed deployment → valid pin →
   sole active membership;
4. the picker.

A hint is valid only while it names an active membership in the
server-filtered list. Restoration is not a sign-in and never alters other
tabs' active context. A fresh credential sign-in (password, then MFA when
enrolled) uses position 3 → 4 only and ignores both hints.

**Layer ownership.**

| Layer | Owns |
|---|---|
| Server pin | the fresh credential sign-in, never browser restoration |
| `sessionStorage` `mohr.tabTenantId` | this tab's tenant; wins on reload |
| `localStorage` `mohr.lastTenantId` | the tenant most recently entered or restored anywhere in this browser; seeds tabs without a valid hint of their own |
| Module memory | both access tokens — unchanged |

Both hints are UX state only: never credentials, never tenant-resolution
sources, and re-verified by the server on every entry.

**Write rule.** Both hints are written on every successful entry in the
current tab — manual entry, sign-in auto-entry, bootstrap restoration, and
the re-entry after a mid-session refresh. A gated or refused entry writes
neither. Signing out and opening the picker (even when it is then
abandoned) clear neither. Invalid hints are ignored, never repaired or
deleted. Concurrent reloads in several tabs may therefore flip
`mohr.lastTenantId` between their tenants; this is harmless, because it is
only a validated fallback. A duplicated tab may inherit its parent's
`sessionStorage`; the copies diverge from then on.

**Pin scope.** Once any tenant has been entered in a browser profile,
restoration chain positions 3–4 are practically unreachable (they
resurface only on membership loss, manual storage clearing, or fresh
profiles). **The pin's entire effective surface is the fresh-sign-in
moment.** The owner accepted this consequence deliberately.

**Ordering guarantee.** Automatic re-entry never overrides a newer
user-initiated entry: when the user enters another tenant, leaves for the
picker, or signs out while a re-entry is in flight, its result — success or
refusal — is discarded whole. Likewise, the client's automatic retry after a
session or CSRF failure never replays a tenant request under a different
tenant than the one it was sent for; the original error surfaces instead.

**Expected behavior, not defects.** With the pin on Beta:

- Sign in → Beta. Switch to Demo. F5 → Demo. Browser restart → Demo. Sign
  out and sign in → Beta.
- Tab A is on Demo and tab B on Beta. Signing out in tab B ends both tabs'
  sessions; signing back in through tab B enters Beta. Tab A still holds
  its Demo hint, so there are two correct outcomes in tab A: **reloading**
  it restores over the new session → Demo, while **typing credentials**
  into it is a fresh sign-in → Beta.

### Two-step token exchange

1. **Global login** (`POST /auth/login`, platform scope): primary email
   → Account → argon2id (adr/0006 parameters unchanged) → progressive
   lockout → if `mfa_enabled`, MFA challenge (`POST /auth/mfa/verify`).
   Issues a **platform session** (`catalog.platform_sessions`; rotating
   refresh credential — cookie for web, body for BFF, adr/0006 semantics
   unchanged) and a **platform access token** (`aud=platform`,
   `sub`=account, `psid`, 15 min). The response carries the usable
   `memberships[]` from the index; on a fixed/vanity/subdomain host the
   list is bound to that host tenant, while the neutral hosted origin lists
   every active membership. One membership (or a fixed-tenant deployment)
   auto-selects.
2. **Tenant entry** (`POST /auth/select-tenant {tenantId,
   tenantSessionId?}`, platform token): platform session live → tenant
   `active` (directory) → inside `withTenant()`: principal with
   `platform_user_id = account`, `status='active'`, interactive type →
   evaluate the tenant **SecurityPolicy** → create or reuse a **tenant
   session** → `AuthenticationEvent` → mint a **tenant access token**
   (`aud=tenant`, `sub`=principal, `acct`, `tid`, `sid`=tenant session,
   `psid`, 15 min). A fixed/vanity/subdomain host binds selection to its
   resolved tenant — minting a token the host/token check would reject is
   itself refused. Unknown tenant, host mismatch, and non-member return the
   identical constant-shape `TENANT_ACCESS_DENIED`.
3. **Switching tenants** is another `select-tenant` call; refresh rotates
   the platform credential, then re-enters via `select-tenant` with the
   live `tenantSessionId` (a non-authoritative hint). Reuse detection is
   precise inside a bounded window: replaying one of the newest 20
   rotated-out, once-valid refresh credentials revokes the family, while a
   well-formed but never-valid secret is merely invalid — otherwise the
   `psid` exposed in access tokens would carry global revocation authority.
   Older evidence is displaced from the bounded window and can no longer be
   distinguished from a forged secret. The cap is count-based because every
   rotation shares the session's `expiresAt`; expiry-based pruning cannot
   shrink the array while that session remains live.

### Tenant entry policy — no double 2FA

The tenant **SecurityPolicy** is a tenant-scoped business singleton
(`business.security_policies`, the renamed `password_policies`) with
typed columns — tenant admins edit it via `withTenant()`, and
`select-tenant` reads it in the same transaction as the membership check
(request-time checks read business, never catalog):

- `require_mfa`, ORed with the SaaS privileged-role mandate (`07` §1):
  when `DEPLOYMENT_TOPOLOGY=saas`, principals holding the seeded
  `tenant-admin`/`system-administrator` roles are MFA-required even if the
  tenant-wide flag is false. Account not enrolled → `403
  MFA_ENROLLMENT_REQUIRED` (enroll globally,
  then enter); enrolled but the platform session has no
  `mfa_verified_at` → `401 MFA_STEP_UP_REQUIRED`; already verified →
  **enters immediately**. MFA is verified once per platform session.
- `allowed_mfa_methods` (`{totp}` today), `session_idle_minutes`,
  `session_absolute_minutes`, `sso_enforced` (reserved, inert until the
  SSO pack). SaaS policy writes must not empty the method list; a
  pre-existing empty list is treated as `{totp}` for the mandated
  privileged roles so enforcement cannot lock those administrators out
  of the repair surface.
- `min_password_length`, `required_password_classes`,
  `max_password_age_days` — evaluated against the Account's
  `password_profile` / `last_password_change_at`; a failure returns
  `passwordChangeRequired` for that tenant, never a silent pass.

### Layered password policy

- **Platform credential policy** (`catalog.platform_settings` key
  `account.password_policy`) owns the credential: complexity floor,
  history (`account_password_history`), lockout.
- **Tenant entry policy** (above) gates entry only. Tenant lockout and
  tenant password history are retired — one credential, one lockout.
- **Lockout is progressive and keyed on (account, ip)** with a soft
  lock, never a hard account-wide `locked_until` alone: a global hard
  lock would let an attacker lock one person out of every tenant. The
  per-(account, ip) count is derived from recent failed logins in
  `catalog.account_auth_events` (indexed `(platform_user_id, ip,
  created_at)`) — persistent and multi-instance-safe; the Account's
  `failed_login_attempts`/`locked_until` hold only the account-wide
  soft lock; the adr/0006 in-process route × ip limiter stays as the
  front-line throttle.

### Token storage on web

The platform refresh credential rides the httpOnly `mohr_refresh`
cookie + CSRF (D7, unchanged). **Both access tokens — platform and
tenant — live in JS module memory only and are sent as
`Authorization: Bearer`**; never `localStorage`/`sessionStorage`, never
a cookie. The tenant token's `tid` is a resolution source: persisting it
in XSS-readable storage would expose a tenant-context credential, and a
cookie would make tenant context ambient (cross-site attachment; one
tenant per browser instead of per tab). After a reload the client
re-enters via `/auth/refresh` → `select-tenant`; the remembered tenant
ids (amendment 2026-12-26) are UX hints the server re-verifies.

### Tenant sessions (slim) and revocation

`business.sessions` becomes the **tenant session** — a child of a
platform session: `platform_session_id` (value ref), `mfa_satisfied_at`,
`last_used_at`, `idle_expires_at`, `expires_at`, `revoked_at/reason`;
**no refresh hash** (refresh is platform-level). `UNIQUE (tenant_id,
platform_session_id) WHERE revoked_at IS NULL` anchors "create or
reuse": an expired row is first revoked (`expired`), then the insert
runs `ON CONFLICT DO NOTHING` + re-read, so concurrent `select-tenant`
calls converge on one live session while re-entry after expiry stays
possible. The guard keeps its
`withTenant()` session load and adds a platform-session liveness check
through a `PLATFORM_SESSION_DIRECTORY` port (implemented in `catalog/`):

- global sign-out / password change / account disable → platform
  session(s) revoked → every tenant session dies via `psid`;
- a tenant admin revokes a user's tenant sessions → only that tenant, and
  the same platform session cannot silently recreate a replacement during
  refresh/reselection; re-entry requires a fresh global sign-in under a new
  platform session. Expiry and user sign-out remain re-enterable because
  they are not administrative security decisions;
- a principal `disabled`/`revoked` → the per-request principal load
  fails.

### Tenant resolution — host or signed tenant token

Tenant **selection** is client-requested; tenant **resolution** stays
server-side (`00` §3 amended). Sources:

1. `TENANT_FIXED_ID` (self-hosted) and `TENANT_HOST_MAP` (vanity hosts)
   — host config, as adr/0004.
2. The `tid` claim of a verified tenant-audience access token — minted
   only after the authoritative membership check above. On the hosted
   tier, login, picker, and app share **one origin**; the token is the
   resolution source (new `TenantContextValue.source = "token"`).

If host and token both resolve, they MUST agree — otherwise 401. UUID
spelling is case-insensitive: `TENANT_FIXED_ID` is canonicalized to
PostgreSQL's lowercase form at configuration validation, and the host-bound
tenant-selection comparison is case-insensitive for defense in depth. Routes
are tenant-scoped by default; `@PlatformScope()` marks the routes that
accept the platform token without tenant context (login, refresh,
logout, mfa/*, tenants, select-tenant, account/*, password-reset/*,
invite/accept). Token audiences `platform`/`tenant` prevent
confused-deputy reuse in both directions. `X-Tenant-*` headers and body
ids remain ignored as resolution sources.

### Email change and account recovery

- `account_emails` carries `kind ∈ {primary, recovery}` with a globally
  unique `normalized_email` — one address can never be one account's
  primary and another account's recovery (reset ambiguity / takeover
  vector).
- Primary email change requires re-authentication (password + MFA when
  enrolled — step-up semantics: unenrolled users are never blocked for
  lacking MFA). The current verified address stays active until the new
  address verifies; verification completes the change in one locked
  platform transaction and — being credential-grade — revokes every
  platform session, so the user signs in fresh with the new address.
- The previous address receives **informational security notifications
  only** — one when the change is requested, one when it completes.
  Neither carries a reversal or recovery link; both advise the recipient
  to contact their administrator if the change was unauthorized.
  **Automatic email reversal was removed deliberately** (2026-12-16):
  bearer reversal links create an adversarial ordering game with no
  correct sweep semantics — a kill-all sweep lets a faster (or
  pre-clicking) attacker burn the victim's only remediation, while a
  depth-aware sweep leaves stale former-mailbox authority alive after
  recovery — and the victim's true remediation belongs to the verified
  recovery method and administrator-assisted paths below.
- A recovery email is verified before use; adding or changing it
  requires re-authentication and notifies the primary address. Recovery
  methods never include historical or original-registration addresses
  automatically.
- Password reset is delivered only to the **verified primary** (the
  current sign-in address) — never to historical addresses and never
  through a recovery address: recovery-address-based recovery is a
  separate workflow with its own verification, rate-limiting, and audit
  discipline. Reset revokes all platform sessions and never disables
  MFA. Active and invited Accounts are both resettable; reset preserves
  `invited` status, so a recipient can repair credentials interrupted
  by invitation revocation without becoming sign-in capable before a
  valid replacement invitation links and activates the Account.

**Deferred to separate tasks — mandatory before the V1 release**
(registered as V1 release gates; requirements captured in
`docs/roadmap/account-security-deferred.md`):

- **Account Recovery** — user-configured verified recovery methods
  (multiple emails, mobile numbers) under User Profile, recovery flow
  with hint-based method selection, rate limiting, enumeration
  protection, and audit.
- **Administrator-assisted recovery** — System Administrator authority:
  sign-in email correction, secure password reset, authentication-factor
  review, full session revocation, audited.
- **Manage Users** administration menu.
- **Email-history review** — user-visible sign-in email change history
  with "Not Me" audit events (reusing the existing audit; no new table
  without reviewing audit first; retention/erasure rules TBD).
- **Self-hosted operator break-glass** recovery runbook.
- **Mail + cache service integration** — until it lands, the Noop mailer
  discards all security mail and the api warns loudly at production
  bootstrap.

### Invite acceptance

A tenant admin creates an `invited` principal (no Account) plus an
invite token (`business.user_tokens`, invite-only now). Possession of
the token proves control of the invited address:

- **Logged in** → links the current Account to the principal.
- **New person** → creates the Account as `invited` (email verified by the
  token, platform policy floor, tenant entry policy), links it, activates
  it, and writes the membership index.

Order: catalog (invited Account) → business link → catalog activation →
index; every step idempotent and reconciled — no 2PC (`03` §11). The
two-phase Account status closes the cross-store race: even if revocation
lands between those commits, no unlinked ACTIVE Account remains.

### At-rest protection

`totp_secret` is sealed under a **platform DEK** (`catalog.platform_deks`,
purpose `account-mfa`, wrapped by the same `KMSProvider`/KEK as tenant
DEKs; envelope prefix `pdek1.`). The tenant-DEK `dek1.` scheme cannot
protect a cross-tenant secret. Pre-release, the legacy `v1.` /
`AUTH_TOTP_ENCRYPTION_KEY` migration path and the `AUTH_MFA_DEK_WRITE`
flag are retired.

## Options considered

- **Status quo — per-tenant credentials (0002 as amended).** Rejected:
  every problem in Context is structural to it; placeholder hashes,
  split-brain resets, and post-offboarding lockout cannot be patched.
- **Replicate one credential into every tenant's business rows.**
  Rejected: N copies of a password hash and TOTP secret multiply the
  breach surface, and synchronising them is exactly the cross-store 2PC
  `03` §11 forbids.
- **Global account in catalog + tenant principals in business —
  chosen.** One credential; tenant access stays tenant-owned and
  RLS-isolated.
- **Subdomain-per-tenant with a cross-host handoff code** (global login
  on a neutral host, redirect to `<slug>.<base>`). Rejected for the
  hosted tier: host-scoped cookies force a handoff exchange per switch
  and block an in-place tenant dropdown. Host resolution remains for
  self-host and vanity hosts.
- **Fully stateless tenant tokens (drop `business.sessions`).**
  Rejected: loses the tenant-admin active-sessions view (`07` §1),
  per-tenant idle/absolute timeouts, and per-tenant revocation without
  killing the person's global session.
- **Security policy as `catalog.tenants.security_policy jsonb`.**
  Rejected: fixed, known keys are not "genuinely dynamic values" (`00`
  §3 relational-first), and request-time checks read business, never
  catalog (AGENTS.md).
- **Recovery email as columns on `platform_users`.** Rejected in favour
  of `account_emails`: two columns cannot share a uniqueness namespace
  without a trigger.

## Consequences

- **`00` amended** (v0.6.0): §3 identity + resolution bullets, F7/F8/F13
  rows, D20, two superseded-table rows, glossary. ADR 0002 →
  superseded; 0004, 0006, 0007 carry amendment notes.
- **Tenant export no longer contains credentials** — desirable: a tenant
  never held another copy of a person's password hash or TOTP secret.
- **Authentication depends on catalog availability.** On the default
  1-DB topology this is the same database. Cross-store writes (Account ↔
  principal ↔ index) are idempotent orchestration + reconciliation.
- **Guard cost:** two indexed reads per tenant request (business tenant
  session + catalog `psid` through the port). An optional short-TTL
  `psid` cache, if ever added, must state its revocation-latency bound;
  the default is no cache.
- **Account erasure** is a new catalog operator path (zero non-revoked
  memberships, or anonymise each tenant first — ADR 0009). Per-tenant
  erasure anonymises the principal and leaves the Account and other
  tenants intact.
- **D20:** the sign-in identity is the Account's primary email;
  `business.users.email` becomes the tenant contact / invite-target
  address. Import anchors cannot key on sign-in email from business
  data.
- **Pre-publication `13` §4 change:** the v1 ESS contract is unpublished;
  discovery becomes login → membership list → `select-tenant`.
- **Mandatory tests** (`08` §4): no double MFA; enrollment gate; step-up;
  cross-tenant token replay; host/token disagreement; audience misuse
  both ways; tenant-local revoke leaves other tenants; password change
  kills every tenant session; constant-shape `TENANT_ACCESS_DENIED`;
  invite accept (existing + new account, retry idempotency); reset only
  to verified addresses; membership-index rebuild parity.
- **Implementation:** PR-C (global accounts + exchange) and PR-D
  (account self-service hardening) per the core-identity plan; schema
  lands by in-place consolidation (pre-release, no tags).
