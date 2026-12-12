# 0002 — Authentication Model: Per-tenant Credentials, Two Flows

<!--
status: superseded by 0008 (2026-12-12) — accepted (backfill — decided
          2026-11, recorded as ADR 2026-11-22; amended by 0007, 2026-11-23)
decides: 00 §6 F7 (identity placement), F8 (sessions), D7 (web auth model)
spec-of-record: 07 §1 (authn), 03 §3 (User/Session entities), 13 §4 (BFF auth)
date: 2026-11-22
-->

> **Superseded by ADR 0008 (2026-12-12):** credentials, MFA secrets, and
> refresh sessions move to one global catalog Account; tenant access
> stays tenant-owned as `business.users` principals + tenant sessions,
> entered via the two-step platform → tenant token exchange. The
> web/BFF transport split (cookie+CSRF vs OIDC-shaped token flow) is
> unchanged. The body below is the dated record.

> **Amendment note (ADR 0007, 2026-11-23):** every "credentials/sessions in
> the tenant DB" statement below now reads **tenant-scoped rows in the
> shared business DB** — the per-tenant trust boundary is enforced by RLS,
> not by physical separation. Token flows (cookie+CSRF web, OIDC-shaped
> BFF) are unchanged. The body is the dated record.

## Context

F6 put each tenant's complete world in its own DB — authentication
followed: credentials, MFA secrets, and sessions live tenant-side (F7).
The product serves two client classes with different flows: browser
admin/ESS web apps and the BFF clients (mobile app, third-party ESS
clients — `13`).

## Decision

- **Credentials in the tenant DB** — `User` (auth) ≠ `Employee` (HR
  domain), both tenant-side. Catalog holds only `IdentityStub`
  (email→tenant discovery index, rebuildable, fail-open) and
  `PlatformUser` (vendor operators — never tenant users).
- **Sessions**: `Session`/refresh state in the tenant DB, hashed at
  rest, expiry + rotation-on-use, reuse-detection revokes the session
  family (F8). Device/IP/user-agent metadata powers admin session views.
- **Web clients**: httpOnly cookie + CSRF (D7).
- **BFF clients**: OIDC-shaped authorization-code + PKCE — the identity
  layer is OIDC-shaped from day 1 so premium SSO builds on it, not
  around it (`07` §1).
- Password policy is tenant-configurable (`PasswordPolicy`, `03` §3);
  TOTP architecture from Phase 1, required for privileged roles on SaaS;
  SSO/SAML/SCIM is a premium pack (`12`).

## Options considered

- Credentials in catalog (shared identity service) — rejected
  (superseded `00` §6): tenant DB must contain the customer's complete
  world; catalog shrinks to a derived index.
- Single JWT flow for all clients — rejected: browser clients get the
  cookie+CSRF hardening; the token flow is for BFF clients.
- Full OIDC provider (external IdP) — rejected for V1: the
  OIDC-*shaped* flow preserves the SSO path without operating an IdP.

## Consequences

- Tenant discovery on hosted tier: email → `IdentityStub` → org list →
  pick → auth against that tenant; self-hosted: base URL is the tenant
  (`13` §4).
- Support access has no standing credentials in tenant DBs — break-glass
  is audited (`14` §6).
- Session rotation/reuse, rate limiting, and tenant-scoped tokens are
  tested security surfaces (`08` §4, `07` §12).
