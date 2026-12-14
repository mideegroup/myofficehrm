# 0006 — Auth Token & Secret Mechanics

<!--
status: accepted — amended by 0008 (2026-12-12)
decides: 00 §6 D7 detail (token format + signing keys), F8 detail
         (credential hash-at-rest), 07 §1 detail (totpSecret encryption)
spec-of-record: 13 §4 (auth surface), 03 §3 (User/Session/UserToken
              entities), 07 §1 (authn requirements), 08 §4 (security tests)
date: 2026-11-24
-->

## Amendments

- **2026-12-12 — ADR 0008:**
  - **Two access-token audiences.** *Platform* access token: `aud=platform`,
    `sub` = Account, `psid` = platform session, no `tid`. *Tenant* access
    token: `aud=tenant`, `sub` = tenant principal, `acct` = Account,
    `tid`, `sid` = tenant session, `psid`. Both 15 min, HS256 under
    `AUTH_TOKEN_SECRET` — signing-key decisions below are unchanged.
  - **Refresh credential** is the platform session's
    (`<platformSessionId>.<secret>`, `sha256` on
    `catalog.platform_sessions.refresh_token_hash`); strict
    single-live-token rotation and reuse-detection are unchanged. Tenant
    sessions carry no refresh hash.
  - **MFA challenge** drops `tid` (MFA is verified once per platform
    session).
  - **`UserToken` split:** invite tokens stay tenant-side
    (`business.user_tokens`); password-reset / email-verify /
    email-change tokens move to `catalog.account_tokens` — same 32-byte
    opaque + `sha256` at rest.
  - **`totpSecret` at rest:** sealed under a platform DEK
    (`catalog.platform_deks`, purpose `account-mfa`, `pdek1.` envelope)
    via the same `KMSProvider`/KEK. The `AUTH_TOTP_ENCRYPTION_KEY`
    interim key, the legacy `v1.` read-migrate path, and the tenant-DEK
    `dek1.` scheme for TOTP are retired (pre-release).
  - Argon2id parameters are unchanged.

## Context

ADR 0002 fixed the model: credentials, MFA, and sessions are
tenant-scoped business rows; web gets httpOnly cookie + CSRF, BFF/mobile
an OIDC-shaped token flow. P1-T4 implements that model and needs the
mechanics that 0002 deliberately left open — the reserved slot this ADR
consumes:

- What are the token **formats** (access, refresh, mfa-challenge,
  user-token, csrf) and how are they signed?
- Where do the **signing/encryption keys** live, and what happens when a
  deployment doesn't set them?
- Which **password hash** and what cost parameters?
- How is `totpSecret` protected **at rest** (`07` §1 demands encryption,
  not plaintext)?

## Decision

### Token formats

| Credential | Format | Lifetime | At rest |
|---|---|---|---|
| Access token | compact JWS, **HS256** — `sub` user, `sid` session, `tid` tenant, `iss` | 15 min | nowhere (stateless) |
| Refresh credential | opaque `<sessionId>.<32B secret>` | session row, 30-day absolute expiry | `sha256(token)` on `sessions.refresh_token_hash` |
| MFA challenge | compact JWS, HS256 — `purpose: "mfa-challenge"`, `sub`/`tid` | 5 min | nowhere |
| `UserToken` (invite/reset/verify) | 32-byte random, opaque | per-type TTL (72h/30m/24h) | `sha256(token)` |
| CSRF header | `HMAC-SHA256(signingKey, "csrf:"+csrfCookie)` | csrf cookie lifetime | `mohr_csrf` httpOnly cookie |

The session-id prefix on the refresh credential is a row locator, not a
secret — the whole string is sha256'd at rest so a DB read never yields
a usable token. Rotation-on-use with **strict single-live-token
semantics**: a presented credential matching neither the live hash nor a
grace window (none exists) revokes the session family
(`reuse-detected`). A leeway window for client-side retry races was
considered and deferred — clients serialize refresh; the strict model
keeps replay detection airtight.

### Signing keys

- `AUTH_TOKEN_SECRET` — symmetric HS256 secret ≥ 32 bytes for access
  JWTs, MFA challenges, and the CSRF HMAC derivation. **Unset ⇒ an
  ephemeral random key is generated at boot** (logged loudly): a
  restart only invalidates outstanding 15-minute access tokens —
  refresh sessions are DB-backed and survive. This keeps the canonical
  self-host install zero-config while staying honest: real deployments
  set the secret. Key rotation/multi-issuer federation is deferred —
  one symmetric key matches the single-issuer Phase-1 surface.
- `AUTH_TOTP_ENCRYPTION_KEY` — 32-byte AES-256-GCM key (64-hex or
  base64), the app-level "deployment master key" floor of `07` §4.
  **Unset ⇒ the MFA mechanism is unavailable** (enroll/verify fail
  closed with a logged cause) — it must not boot-kill the api since
  auth itself needs no MFA. The per-tenant DEK envelope /
  `KMSProvider` is the recorded Phase-2 successor (adr/0007 cond 10);
  the `v1.<iv>.<tag>.<ct>` envelope format leaves room for a
  decrypt-then-reencrypt migration.

### Credential hash-at-rest

**Argon2id**, RFC 9106 first-recommended interactive parameters —
`m = 64 MiB, t = 3, p = 4`. Chosen over bcrypt (64-byte input cap,
weaker memory hardness) and scrypt (comparable, less standardized
library surface). The `argon2` npm package ships musl+glibc prebuilds
for amd64+arm64 — the api image needs no toolchain (CI's multi-arch
image job proves it). `verifyDummy` keeps the unknown-user path
constant-*time* as well as constant-shape, so latency is not an
enumeration oracle either.

### Why not a full OIDC/JWK stack (asymmetric JWTs + discovery doc)?

D7 says OIDC-**shaped**: the token flow (short-lived access + rotating
refresh + OIDC-shaped pair) is what BFF/mobile build on — the issuer is
always us, so symmetric HS256 is the honest fit for Phase 1. JWKS/RSA
would buy third-party verification we don't expose; when the BFF seam
(post-D13) or SSO pack needs external verification, the claims format
(`sub`/`sid`/`tid`/`iss`) ports without client changes.

## Consequences

- One env key (`AUTH_TOKEN_SECRET`) covers signing; one
  (`AUTH_TOTP_ENCRYPTION_KEY`) covers TOTP at-rest — both documented in
  `.env.example` and threaded through `docker-compose.yml`.
- `argon2id` + the cost params above are THE normative hash choice —
  re-tuning belongs in a follow-up decision, not implementer mood.
- Sessions rotate strictly; a replayed rotated-out credential inside the
  newest-20 retention window kills the family — tested in
  `auth-flows.integration.spec.ts` (`08` §4 evidence).
- Auth-endpoint rate limiting is a fixed-window in-process counter —
  honest for the single-process Phase-1 deployment; the service is the
  seam to swap for a shared store at horizontal scale. The limit key is
  `route × req.ip` — the socket address; X-Forwarded-For only feeds it
  when the deployment declares `TRUST_PROXY` (Express `trust proxy`),
  since on direct-connect installs the header is client-controlled.
- MFA-required-for-privileged-roles on SaaS is a policy knob the
  entitlement layer flips on (`07` §1); the mechanism this ADR covers
  is already enrolled/verified/consumed today.
