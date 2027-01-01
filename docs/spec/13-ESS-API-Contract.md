# myOfficeHRM — ESS API Contract

<!--
status: normative
version: 0.16
class: normative — this is a PUBLIC specification (00 F5), not an endpoint list
owner: product owner
depends-on: 00 (F5, F7, F8, F13, D7, D8, D13, D18, D19, D20, D21, D27), 03 (entities it exposes),
            adr/0008 (Accounts + token exchange)
last-updated: 2027-01-01
-->

The employee-self-service API contract — **the product wedge** (`00` F5).
Written as a public spec:

- **Clients**: the myOfficeHRM mobile app (`16`), third-party ESS clients,
  and — long-term — adapters exposing this contract on other HRM systems.
- **myOfficeHRM ships the reference implementation.** Nothing in this
  contract may assume myOfficeHRM internals; a conformant implementation on
  a different backend is the design goal.
- **Scope discipline**: ESS-domain only. Admin, configuration, payroll-admin,
  and reporting APIs belong to the platform REST API — the BFF deliberately
  excludes them, which is what keeps the contract implementable by other
  systems.

---

## 1. Contract Surface (v1 outline)

| Resource | Notes |
|----------|-------|
| `GET /bff/v1/capabilities` | Contract version, enabled modules, feature flags, limits — §3's whole mechanism |
| `GET /bff/v1/me` | Identity + linked employee + tenant info |
| `GET/PATCH /bff/v1/me/profile` | ESS self-edit (PATCH fields may be approval-gated server-side) |
| `GET /bff/v1/forms/{target}` | The axis-filtered resolved descriptor — §7.4's shape verbatim; `{target}` = `FORM_TARGETS` member. The ESS profile renders its `self`-readable fields from this — never a full descriptor to filter client-side. |
| `me/profile` payload gains `customFields` | The subject's values the caller's axes + groups permit — keyed by field `key`, §3.1 shapes; grouped keys need the group read grant (omitted silently otherwise — §4.4's omit posture). |
| `PATCH me/profile` gains `customFields` | Per-key merge under §4.2's write discipline — `self`-writable ungrouped fields only; a grouped or non-self field rejects per-field `422`. |
| `GET/POST /bff/v1/me/emergency-contacts` · `PATCH/DELETE …/{id}` | Own emergency contacts; writes accept `relationshipId` UUID only (POST honors `Idempotency-Key` — §5) |
| `GET/POST /bff/v1/me/dependants` · `PATCH/DELETE …/{id}` | Own dependants; writes accept `relationshipId` UUID only (POST honors `Idempotency-Key` — §5) |
| `GET /bff/v1/leave/balances` | Balances per type/period |
| `GET/POST /bff/v1/leave/requests` · `GET/PATCH/DELETE …/{id}` · `POST …/{id}/submit` · `POST …/attachments` · `POST …/{id}/attachment/download` | Submit, view, cancel; PATCH = the owner-editable draft edit, POST …/{id}/submit = the saved draft's promote (leave.md §8.1/§10.2); `…/attachments` = the §11 upload mount (multipart `file` → bare FileObject for `attachmentFileObjectId`), `…/attachment/download` issues the request attachment's `/files/{id}/content` signed URL |
| `GET /bff/v1/attendance/today` · `POST /clock-events` | Day status + clock in/out (attendance module enabled → advertised via capabilities) |
| `GET /bff/v1/schedule` | My roster/shifts, date-range view — capability-gated on attendance |
| `GET /bff/v1/approvals` · `POST …/{id}/decision` | Pending approvals + act |
| `GET /bff/v1/documents` · `GET …/{id}/content` | My documents; signed-URL download |
| `POST /bff/v1/documents` | Employee self-upload → FileObject/AV pipeline; documentType must be employee-submittable |
| `POST /bff/v1/attendance/corrections` | Submit correction → workflow |
| `GET /bff/v1/team` · `/team/calendar` · `/team/balances` | Manager self-service — `team:read` scope, direct-report subtree only |
| `GET /bff/v1/payslips` · `GET …/{id}` | Payroll-dependent — advertised via capabilities only when payroll runs |
| `GET /bff/v1/notifications` · `POST …/{id}/read` | In-app channel |
| `GET /bff/v1/directory` | Co-worker directory (org-scoped subset) |
| `POST /bff/v1/auth/*` | OIDC-shaped auth (§4) |

Announcements are not a feed — they arrive as `Notification` items with
category `announcement` (one in-app channel for all categories; per-user
channel prefs in `03` NotificationPreference).

**Lookup Data pre-release cutover [DECIDED — D27, 2027-01-01]:** the v1
contract is still pre-first-release with no live tenants or external ESS
consumers, so Lookup Data adoption amends the v1 rowset wire shapes **in
place**. `ESS_CONTRACT_VERSION` remains `1`; no parallel v1/v2 rowset
formats, legacy free-text compatibility mode, dual-write shape, or
legacy reader exists. Emergency-contact and
dependant writes accept `relationshipId` UUIDs only — emergency contacts
validate against `SYS_EMERGENCY_CONTACT_RELATIONSHIP`, dependants against
the separate `SYS_DEPENDANT_RELATIONSHIP`, and cross-list ids reject.
Reads may pair `relationshipId` with the current `relationship` label.
Where the ESS profile or an employment projection exposes lookup-backed
attributes, it likewise pairs lookup-backed UUID fields with current
semantic labels resolved at read time through the shared Lookup Data
contract; labels are never denormalized write input. Renamed, inactive,
or archived values remain readable on retained rows, while new writes
reject non-selectable values. After the first tagged baseline the §2
versioning policy applies without this exception.

**Life events** (named mutation class): employee-initiated profile changes —
bank detail update, address change, dependant addition — flow through
**approval-gated `PATCH`**: the request creates a workflow task; HR
approval commits the change. Spec the class once, apply per-field via
config.

## 2. Versioning Policy (normative)

- **URL-versioned**: `/bff/v{n}/…`. No header-versioning — discoverability
  beats elegance for a public contract.
- **Additive within a version**: new optional fields/endpoints ship inside
  v{n}; breaking changes = v{n+1}. The only exception is the
  owner-approved pre-first-release Lookup Data cutover in §1: v1 rowsets
  are amended in place exactly once before the first tagged baseline,
  with `ESS_CONTRACT_VERSION` unchanged and no parallel wire formats.
- **Sunset**: minimum 2 major versions supported concurrently; deprecation
  announced via `capabilities` response + `Sunset`/`Deprecation` headers;
  self-hosted servers may lag the app by months — the deprecation window is
  measured in releases, not days.
- **Min-server-version**: clients declare the oldest contract they support;
  servers outside that range get a clear "upgrade required" UX, never silent
  breakage.

## 3. Capability Negotiation — THE mechanism for version skew

`GET /bff/v1/capabilities` returns contract version, enabled modules
(leave/attendance/payroll…), feature flags, limits, and deprecation notices.

The reference implementation's shape (shipped, `ESS_CONTRACT_VERSION`
rides the wire in `packages/contracts`):

```json
{
  "contractVersion": 1,
  "modules": { "me": true, "profile": true, "documents": true,
               "directory": true, "team": true, "leave": false,
               "attendance": false, "schedule": false,
               "approvals": false, "payslips": false,
               "notifications": false, "ask": false },
  "features": { "module:leave": false, "…": "…" },
  "limits": { "documentUploadMaxBytes": 10485760,
              "downloadTokenTtlSeconds": 60,
              "listPageSizeMax": 500 },
  "deprecations": []
}
```

`modules` is the literal ship-list — unshipped surface reads `false`,
never absent (the key set is contract vocabulary); `ask` flips only
when an `midee-ai` package registers (`00` §6 D21). `features` is the
caller's tenant entitlement snapshot verbatim. **The endpoint is
authenticated** (recorded decision): the payload is tenant-scoped — an
unauthenticated call has no snapshot to describe, and the session-start
call happens post-login anyway.

Rules:

- Servers MUST implement it — it's the one endpoint that exists from v1.0.
- Clients MUST call it at session start and **feature-degrade** (hide a
  capability, never hard-fail) on missing modules or lower contract versions.
- This is what lets one shared app serve a 2-year-old self-hosted instance
  and yesterday's SaaS simultaneously.

## 4. Authentication (D7)

- **Token flow** (`adr/0008` — pre-publication change; the v1 contract is
  not yet published): OIDC-shaped against the target instance, in two
  steps. (1) **Global login** authenticates the person's Account once
  (password, then TOTP when enrolled) and yields a *platform* access token
  (`aud=platform`) + a rotating refresh credential bound to the platform
  session. (2) **Tenant entry** — `POST /auth/select-tenant
  {tenantId, tenantSessionId?}` with the platform token — verifies the
  tenant membership server-side, applies the tenant's entry policy, and
  returns a *tenant* access token (`aud=tenant`, `tid`) bound to a tenant
  session. Every `/bff/v1/*` call carries the **tenant** token; a
  platform token is refused there, and a tenant token is refused on
  platform routes.
- **Tenant discovery**: the login response lists the Account's usable
  memberships (`memberships[]`, from the derived membership index); the
  client picks one and calls `select-tenant`. Auto-select precedence is:
  (1) a self-hosted fixed-tenant deployment (`TENANT_FIXED_ID`), (2) the
  Account's valid pinned default tenant, then (3) exactly one active
  membership. A pinned default is valid only when, after the server's
  tenant-liveness and host-binding filters, it names a `memberships[]`
  row whose membership status is active; otherwise it is ignored in place
  and never repaired or deleted as a side effect. On a host-resolved
  tenant origin (fixed tenant, vanity host, or subdomain), the list and
  `select-tenant` are bound to that host tenant — a server MUST NOT mint a
  tenant token the host/token resolution check will reject. On the neutral
  hosted origin, every active membership remains selectable. Switching
  tenants = another `select-tenant` call with the same platform session;
  MFA verified at login is never re-prompted on entry (no double 2FA).
  Self-hosted: base URL *is* the tenant.
- **Default-tenant preference** (pure selection state, never tenant
  authorization): session-issuing responses and refresh carry
  `defaultTenantId` beside `memberships[]` and `autoSelectTenantId`, and
  `GET /auth/account` carries the same top-level value. A client pins it
  with `PUT /auth/default-tenant` and body `{ "tenantId": "<uuid>" }`;
  success is `200` with data `{ "defaultTenantId": "<uuid>" }`. UUID
  spelling is canonicalized case-insensitively at validation. The write is
  idempotent for the same tenant and last-write-wins across different
  tenants. Validation stops at the membership-index level — an active
  membership in an active tenant, independent of the host the write arrives
  on. Unknown, non-member, disabled-membership, and suspended-tenant targets
  all return the identical `403 TENANT_ACCESS_DENIED` shape; a failed write
  leaves the existing preference unchanged. Host binding still constrains
  picker visibility, auto-selection, and every entry attempt: a valid
  cross-host pin may be stored but is ignored in the host-filtered list and
  never authorizes cross-host entry. If the Account itself is no longer
  active when the row write lands (an erasure/disablement race), the request
  fails unauthenticated and no preference is written. Tenant-entry
  policy (MFA, password age, privileged-role rules) is deliberately NOT
  evaluated by this route: pinning a tenant whose entry would be gated is
  lawful, every actual entry still goes through `select-tenant`, and a
  preference-write failure must never block or delay tenant entry. The
  first successful invitation acceptance initializes the preference only
  when the Account had no active membership beforehand; implicit
  initialization never overwrites an existing value.
- **Entry outcomes** (canon error envelope, `§5`):
  `TENANT_ACCESS_DENIED` (unknown tenant and non-member are
  indistinguishable), `MFA_ENROLLMENT_REQUIRED` (enroll on the Account,
  then retry), `MFA_STEP_UP_REQUIRED` (challenge in the body), and a
  `passwordChangeRequired` flag on success when the tenant's password
  policy is not met.
- **Refresh**: `/auth/refresh` rotates the platform credential (strict
  single-live-token). Replay of one of the newest 20 rotated-out,
  once-valid credentials is reuse and revokes the family; a never-valid
  secret is only an invalid credential. Older rotated-out evidence is
  displaced from the newest-20 window and is then indistinguishable from a
  never-valid secret. The client then re-enters via `select-tenant`
  with its live `tenantSessionId`; that hint is non-authoritative and
  currently ignored by the server.
- **Web clients** of the platform carry the platform refresh credential
  in the httpOnly `mohr_refresh` cookie + CSRF instead of the body; their
  platform and tenant **access tokens stay in memory and travel as
  `Authorization: Bearer`** — never persisted to browser storage, never
  a cookie (`07` §1) — this doc covers the token flow that BFF clients
  use. Web is deployed
  same-origin: the web tier reverse-proxies `/api/` to the api (`14` §1,
  `00` §6 D19), so the web surface needs no CORS policy and the
  cookie-scoped paths are re-prefixed at the proxy, never in the bundle.
- **Token transport (shipped rule):** session-issuing routes
  (`POST /auth/login`, `POST /auth/mfa/verify`) accept an explicit
  `tokenTransport: "body"` opt-in — the response body then carries
  `refreshToken` and no `mohr_refresh` cookie is set. That is the
  BFF/mobile consumer path this spec assumes. **Cookie-present always
  wins:** a request already carrying the `mohr_refresh` cookie takes
  the cookie path regardless of the flag — the body credential is
  never returned on a cookie-authenticated exchange, and
  `/auth/refresh` never prefers a body token when the cookie is
  present (the opt-in can never re-open the credential path the
  cookie closes).
- **TLS only.** Clients MUST refuse `http://` base URLs (localhost/dev
  exception allowed).
- Revocation: replaying a rotated-out refresh credential retained in the
  newest-20 evidence window revokes the platform session family (`03` §2
  PlatformSession). Revoking a platform
  session (sign-out, password change, Account disable) kills every tenant
  session derived from it. A tenant admin revoking a tenant session
  (`03` §3 Session) affects that tenant only; the same platform session
  cannot silently re-enter that tenant during refresh/reselection and must
  sign in globally again.
- **Account self-service** (platform routes, re-authenticated):
  `POST /auth/email/change/request` starts a primary-email change —
  password re-authentication plus a fresh second factor when the Account
  is MFA-enrolled; the api rejects an address present anywhere in the
  global account-email namespace, mails the verification token to the NEW
  address (`POST /auth/email/change/confirm` consumes it — public,
  token-carrying, constant-shape: a consumed/expired/unknown token answers
  identically), and mails the CURRENT address an informational security
  notice that carries no action link. Confirming moves sign-in to the
  verified new address, kills EVERY platform session (tenant sessions die
  with them), retires any outstanding password-reset links, and mails the
  PREVIOUS address a second informational notice — again with no action
  link: a recipient who does not recognize the change is directed to
  their administrator (administrator-assisted recovery is a V1-gated
  capability — `docs/roadmap/account-security-deferred.md`).
  `POST /auth/password-reset/request` resolves the verified sign-in
  (primary) address only — a recovery address, verified or not, never
  receives a normal reset; recovery-address-based recovery is a separate
  future workflow.
  `POST /auth/recovery-email` adds or replaces the recovery address
  (same re-authentication; the row starts unverified and the primary
  address is notified); `POST /auth/recovery-email/remove` removes it.
  Recovery verification rides the ordinary `POST /auth/email/verify` flow.
  The Account view on login/refresh/`GET /auth/account` carries the
  primary and recovery addresses with their verified state and any
  pending primary-change target.

## 5. Conventions (canon — every endpoint follows)

- **Error envelope**: `{ "error": { "code", "message", "details?",
  "requestId" } }` — machine `code` stable within a version.
- **Pagination**: cursor-based (`?cursor=`, `?limit=`, response
  `nextCursor`) — offsets forbidden on unbounded collections.
- **Idempotency**: `Idempotency-Key` on row-minting mutations — shipped
  on `POST /bff/v1/documents`, `POST /me/emergency-contacts`,
  `POST /me/dependants` (a replayed key resolves to the FIRST mint,
  never a sibling; DB-level partial unique is the primitive). The
  contract direction is every row-minting mutation; coverage widens as
  the mutation surface grows (recorded gap, not a normative claim on
  today's PATCH/DELETE surface — idempotent-by-shape verbs need no key).
- **Request IDs**: `X-Request-Id` echoed everywhere for support/debugging.
- **Rate limiting**: `429` + `Retry-After` + `X-RateLimit-*` headers —
  shipped on the auth credential routes (`/auth/login`,
  `/auth/mfa/*`, `/auth/refresh` — `AuthRateLimitGuard`) and the
  provisioning setup routes; NOT yet a blanket convention on data
  endpoints (recorded gap — widens with the abuse-case review).
- **Validation**: 422 with per-field error details; consistent shape.
- **Vendor extension namespacing**: implementation-specific fields under
  `x-<vendor>-*` so third-party backends can add data without polluting the
  contract.
- **Primitives**: shared value shapes are decided once (`00` §6 D18) —
  `Money` below; every money field on the contract uses exactly this
  shape, never improvised per endpoint.

**`Money` (D18)** — the one wire shape for monetary amounts:

```json
{ "amountMinor": "12345", "currencyCode": "USD" }
```

- `amountMinor` — the count of the currency's minor units as a decimal
  integer **string**. Never a JSON number (domain `amountMinor` is
  `bigint`; `JSON.parse` already rounds integers past 2^53 before any
  consumer can see them), never a decimal-point or exponent form —
  those are 422-class input errors, not amounts to truncate. Integer
  minor units keep the shape scale-blind: JPY (0), BHD (3), CLF (4),
  and the MGA/MRU non-decimal subunits all serialize without the
  consumer knowing the ISO-4217 exponent table.
- `currencyCode` — ISO-4217 alpha-3, uppercase.
- Serialization is canonical (minimal digits; `-` only on real
  negatives). Parsers MUST reject non-integer and non-string forms —
  `"1.5"`, `"1e3"`, whitespace-padded, empty — rather than round or
  truncate; a malformed money field fails validation loudly.
- The pair is inseparable (`03` §10): `amountMinor` MUST NOT appear
  without `currencyCode`.
- `packages/contracts` ships `MoneyDto` + `serializeMoney`/`parseMoney` —
  implementations import them, never redefine (`00` §6 D18).

## 6. Governance

- **Contract source**: the canon is this document + the hand-versioned
  `packages/contracts` package (`ESS_CONTRACT_VERSION` + the DTO
  types both sides compile against — `00` §6 D9's shipped mechanism).
  An OpenAPI document is a recorded deferral, NOT a shipped artifact —
  the generated-client premise was superseded when the contracts
  package landed; if OpenAPI generation lands later this section gains
  the derivation rules then.
- **Contract tests** pin the wire shapes in CI (`contracts` test lane —
  `money.test.ts` and siblings assert canonical serialization; the api
  integration lane asserts the envelope + error shapes end-to-end). A
  Pact-style consumer-driven suite is the recorded future for the
  mobile pairing.
- **Changelog**: every contract change is versioned and documented; the spec
  lives in its own repo eventually (`00` F5's generic-contract direction).
- **Stability tiers**: mark endpoints `stable` / `beta` in the spec; beta
  endpoints may change without a major bump but must be flagged.

## 7. Non-Goals

- Admin/configuration/reporting APIs (platform REST API's job)
- Payroll administration (ESS reads payslips; it never administers payroll)
- Real-time collaboration, websockets (polling + push suffice for v1)
- Multi-tenant fan-in — one session = one tenant, always
