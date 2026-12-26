# myOfficeHRM — Mobile App

<!--
status: normative
version: 0.4
class: normative
owner: product owner
depends-on: 00 (F4, F5, F7, F8, D5, D8), 13 (the ONLY contract this app speaks),
            adr/0008 (Accounts + token exchange)
last-updated: 2026-12-25
-->

One shared, closed-source mobile app (Expo / React Native) connecting to any
customer environment via configurable API base URL (`00` F4).

The one rule that defines the whole doc:

> **The app speaks the `13` ESS contract only — never a bespoke endpoint.**
> Any backend implementing `13` is a valid target, including future
> third-party HRM systems. Bespoke endpoints would fork the contract and kill
> the F5 wedge.

---

## 1. Pairing & Authentication

Flow:

1. User enters **base URL** (or scans QR — SaaS pairing codes).
2. TLS validation — `http://` refused except localhost/dev builds.
3. Global login (`13` §4, `adr/0008`): OIDC-shaped flow in a system
   browser authenticates the person's **Account** once (password, then
   TOTP when enrolled) — the app never sees the password.
4. Tenant pick: the login result lists the Account's memberships and
   surfaces `defaultTenantId` as the persisted selection preference. The
   app calls `select-tenant` for the chosen one. Auto-select precedence is
   self-hosted/fixed deployment → valid pinned default → one membership;
   invalid pins are ignored, never treated as authority. Switching tenants
   in-app = another `select-tenant` on the same platform session — no
   re-entered TOTP.
5. Tokens stored in **secure enclave** (Keychain/Keystore): the platform
   refresh credential keyed by `baseUrl`, tenant access tokens keyed by
   `baseUrl + tenantId`; biometric unlock gates the app, not the token.

**Phishing posture** (the acknowledged attack surface of a shared app on
arbitrary URLs): clear server-identity display on the auth screen (host +
org name), TLS enforcement, optional per-build domain allowlists for
enterprise distributions. We cannot fully prevent a fake backend — we can
make impersonation visible.

**Sessions**: refresh rotation per `13` §4; server-side revocation works
because platform sessions (catalog) and tenant sessions (business) are
server-held rows (F8, `adr/0008`); "sign out everywhere" revokes the
platform session family, which kills every tenant session derived from
it.

## 2. Feature Scope

v1: profile view/edit · leave balances + request/cancel · approvals list +
act · notifications · directory · documents/payslips (capability-gated).
v1.x: clock-in/out with geo metadata · offline clock queue · receipt-photo
expense capture (follows the expenses module — `05`, V2) · roster view once
`GET /bff/v1/schedule` lands (`13` §1).

**Capability-driven UI**: the app calls `/capabilities` at session start and
degrades — no attendance module → no clock tab; old server → newer app
features hidden. Feature parity is tracked against `13` versions in a
compat matrix, not ad-hoc checks.

**Version compatibility**: `minServerVersion` enforced with a clear
"contact your admin to upgrade" screen; the deprecation window (`13` §2) is
what protects old self-hosted installs from app-store updates.

## 3. Offline

- **v1 — read-mostly cache**: profile, balances, approvals, recent payslips,
  documents metadata. Stale data is always labelled stale (last-synced
  timestamp).
- **v1.x — queued mutations, starting with clock-in** (bounded payload,
  idempotency-keyed per `13` §5): offline punches sync on reconnect;
  conflict policy is **server-wins + user notification** — no interactive
  merge UI.
- Full offline-first sync is a non-goal (§6).

## 4. Push (D8 — vendor relay)

Self-hosted servers cannot hold our FCM/APNs vendor credentials — so push
runs through a **vendor-operated relay**:

```text
tenant backend → (registers + posts event) → vendor relay → FCM/APNs → device
```

- Self-hosted instances register with the relay only with a valid
  entitlement — **this is the premium monetization surface** (`12` D5);
  SaaS tenants get it bundled.
- **Payload security**: notifications carry event type + opaque reference
  only — never content. Tap → app fetches over authenticated `13` call.
  Payroll approvals don't leak into Apple/Google's pipes.
- Deep links route through capability checks before rendering.

## 5. Security

- TLS-only (`13` §4); **no certificate pinning for self-hosted endpoints**
  (arbitrary customer domains make pinning impossible; SaaS endpoint MAY pin).
- Tokens in secure enclave; no credentials persisted; biometric gate is a UX
  lock, not an auth layer.
- Remote sign-out via session revocation; device list + per-device revoke
  in profile (reads the tenant `Session` table, F8).
- Jailbreak/root detection: warn-only in v1 (blocking is a policy decision,
  defer).

## 6. Non-Goals

- Offline-first full synchronization
- Admin/payroll-admin/config surfaces — ESS only, matching `13` scope
- Per-customer app builds or codebases (`00` permanent non-goal); white-label
  *builds* are a possible premium tier later, always one codebase
- Tablet-optimized layouts (functional, not polished, in v1)
- Simultaneous multi-tenant sessions (one active tenant; switching = re-auth —
  revisit if consultant demand proves it)

## 7. Distribution & Licensing

- Closed source (F4) — the contract it speaks is open; the client is the
  commercial asset. Community can always build against `13`.
- Single store listing; config-via-base-URL means one binary serves every
  deployment mode.
- Self-hosted use requires the push-relay/app entitlement (D5) — enforced at
  relay + capability level, not at the store.
