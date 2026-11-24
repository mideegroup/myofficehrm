# myOfficeHRM — ESS API Contract

<!--
status: normative
version: 0.4
class: normative — this is a PUBLIC specification (00 F5), not an endpoint list
owner: product owner
depends-on: 00 (F5, F7, F13, D7, D8, D13, D18, D19), 03 (entities it exposes)
last-updated: 2026-11-24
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
| `GET /bff/v1/leave/balances` | Balances per type/period |
| `GET/POST /bff/v1/leave/requests` · `GET/DELETE …/{id}` | Submit, view, cancel |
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

**Life events** (named mutation class): employee-initiated profile changes —
bank detail update, address change, dependant addition — flow through
**approval-gated `PATCH`**: the request creates a workflow task; HR
approval commits the change. Spec the class once, apply per-field via
config.

## 2. Versioning Policy (normative)

- **URL-versioned**: `/bff/v{n}/…`. No header-versioning — discoverability
  beats elegance for a public contract.
- **Additive within a version**: new optional fields/endpoints ship inside
  v{n}; breaking changes = v{n+1}.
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

Rules:

- Servers MUST implement it — it's the one endpoint that exists from v1.0.
- Clients MUST call it at session start and **feature-degrade** (hide a
  capability, never hard-fail) on missing modules or lower contract versions.
- This is what lets one shared app serve a 2-year-old self-hosted instance
  and yesterday's SaaS simultaneously.

## 4. Authentication (D7)

- **Token flow**: OIDC-shaped authorization-code + PKCE against the
  target instance; access + rotating refresh; tokens are tenant-scoped —
  issued against the resolved `tenant_id` context (`00` F7), with session
  state held as tenant-scoped rows in the business DB.
- **Tenant discovery** (hosted tier): `email → IdentityStub → org list →
  pick → auth against that tenant`. Self-hosted: base URL *is* the tenant —
  direct auth, no discovery call.
- **Web clients** of the platform use httpOnly cookie + CSRF instead — this
  doc covers the token flow that BFF clients use. Web is deployed
  same-origin: the web tier reverse-proxies `/api/` to the api (`14` §1,
  `00` §6 D19), so the web surface needs no CORS policy and the
  cookie-scoped paths are re-prefixed at the proxy, never in the bundle.
- **TLS only.** Clients MUST refuse `http://` base URLs (localhost/dev
  exception allowed).
- Revocation: refresh rotation detects reuse → session family revoked
  (`03` Session table carries the state).

## 5. Conventions (canon — every endpoint follows)

- **Error envelope**: `{ "error": { "code", "message", "details?",
  "requestId" } }` — machine `code` stable within a version.
- **Pagination**: cursor-based (`?cursor=`, `?limit=`, response
  `nextCursor`) — offsets forbidden on unbounded collections.
- **Idempotency**: `Idempotency-Key` header on all mutations; retries are
  safe by contract.
- **Request IDs**: `X-Request-Id` echoed everywhere for support/debugging.
- **Rate limiting**: `429` + `Retry-After` + `X-RateLimit-*` headers.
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

- **OpenAPI-first**: the spec is an OpenAPI document maintained
  contract-first; server implementation and generated clients derive from it.
- **Contract tests** (Pact or equivalent) between the mobile app and the
  reference implementation — a release breaks either side visibly, in CI,
  not in production.
- **Changelog**: every contract change is versioned and documented; the spec
  lives in its own repo eventually (`00` F5's generic-contract direction).
- **Stability tiers**: mark endpoints `stable` / `beta` in the spec; beta
  endpoints may change without a major bump but must be flagged.

## 7. Non-Goals

- Admin/configuration/reporting APIs (platform REST API's job)
- Payroll administration (ESS reads payslips; it never administers payroll)
- Real-time collaboration, websockets (polling + push suffice for v1)
- Multi-tenant fan-in — one session = one tenant, always
