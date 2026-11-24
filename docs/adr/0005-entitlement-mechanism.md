# 0005 — Entitlement Mechanism

<!--
status: accepted
decides: 00 §6 D4 (token format + claims + key management + grace
         semantics + invalidation — the detail D4 left to design)
spec-of-record: 02 §6 (service), 03 §8 (TenantSetting), 12 §4
              (self-hosted purchase flow), 14 §4 (check-path rule)
date: 2026-11-24
-->

## Context

D4 decided (2026-11-22): signed license tokens + offline signature
verification; phone-home optional and disabled by default; 30-day grace,
never hard-fail; SaaS = catalog-managed `Entitlement` records. P1-T6
implements it and needs the mechanics D4 deliberately left open — the
reserved slot this ADR consumes:

- Token **format and algorithm** — what the vendor signs and every
  self-hosted deployment verifies.
- **Claim schema** — license id, tenant binding, feature set, validity
  window, issuer.
- **Key management** — where the signing/verification keys live.
- **Snapshot shape + invalidation** — what `TenantSetting` caches, and
  how an entitlement change propagates with no event bus.
- **Grace semantics** — concretely what happens at `validUntil`,
  `validUntil + 30d`, and what "never hard-fail" means for feature
  checks.
- Why phone-home is **absent, not stubbed**.

## Decision

### Token format — compact JWS, EdDSA/Ed25519

The license token is a compact JWT signed with **EdDSA (Ed25519)** —
`jose` is already the repo's JWT seam (adr/0006). Asymmetric is the
decisive property: every deployment verifies with a *verify-only* public
key while the signing private key stays vendor-side. A shared HS256
secret embedded in every installation would be a mint-anything
credential — the same reasoning as 0006's asymmetric rejection for
user-facing tokens, stronger here because the "attacker" is the
deployment operator themselves.

`validUntil`/`validFrom` are **data claims, not `exp`/`nbf`**: license
validity is a business datum evaluated under grace semantics at check
time — an expired-in-grace token still verifies (the signature is the
gate; the window is business logic). JWT `exp` would make jose hard-fail
verification precisely where D4 demands the soft path.

### Claim schema

| Claim | Value | Role |
|---|---|---|
| `iss` | `"myofficehrm-license"` | closed vendor format — no federation |
| `sub` | catalog `tenants.id` | tenant binding — a license belongs to ONE tenant |
| `jti` | license id | dedupe/audit + the snapshot's `sourceVersion` |
| `plan` | plan code | mirrors catalog `plan_code` |
| `features` | `Record<string, boolean>` | resolved flags — the feature map verbatim |
| `validFrom` | ISO instant, optional | not-yet-valid licenses reject |
| `validUntil` | ISO instant \| null | validity end; null = perpetual |
| `iat` | issued-at | set by the issuer |

**Feature-key vocabulary:** `module:<name>` gates premium package
registration (`12` §3 candidates); `cap:<name>` gates capabilities
(push relay, mobile-app license, usage ceilings). Both sources — the
catalog `entitlements.features` jsonb and the token's `features` claim —
carry these keys *already resolved*: **plan→feature derivation is ops
data, resolved before the token is minted; the app consumes resolved
flags and has no plan catalog.** This is load-bearing, not stylistic:
a plan catalog inside the app would couple license semantics to release
lines (a plan change would need an app upgrade to reach the fleet) and
would smuggle commercial data — what a plan contains, and for how long —
into the AGPL codebase where it doesn't belong. The catalog row is the
resolved record; the issuer resolves for tokens. The resolver copies
the map verbatim into the snapshot; request-path code never derives.

### Key management

- **Vendor private key** — vendor-side ops only; the issuance service
  is a card non-goal and never enters this repo.
- **Verification public key** — the base64url Ed25519 `x` coordinate is
  **embedded in-repo** (`VENDOR_LICENSE_PUBLIC_KEY`): a public key is
  not a secret, and binding it in source keeps "the vendor's key" the
  default rather than an operator-settable value — an env-only key
  would invite self-minted licenses. Rotation ships with releases;
  `ENTITLEMENT_LICENSE_PUBLIC_KEY` is the recorded override seam for
  vendor issuance tests and deployments pinning a rotated key ahead of
  their release line. The embedded constant ships as a clearly-marked
  placeholder until first real issuance rotates it.

### Snapshot shape (`TenantSetting` keys)

`business.tenant_settings` (migration `0024`, `PRIMARY KEY
(tenant_id, key)`, RLS+FORCE) holds two entitlement-owned keys:

- `entitlement.snapshot` — `{ schemaVersion: 1, source: "catalog" |
  "license" | "community", planCode, features, validUntil,
  graceDeadline, fetchedAt, sourceVersion }`
- `entitlement.license` — `{ token, uploadedAt }`: the uploaded token
  verbatim (self-hosted only) so refresh can re-verify offline.

`sourceVersion` = the catalog row's `updated_at` or the token's `jti`
— ops/audit compares snapshot vs source without a request-path read.

### Invalidation — explicit refresh seams, never lazy

With no event bus, "invalidate on entitlement change" is a fixed set of
**explicit refresh seams** — and the seam list is the contract:

1. the provisioner's `entitlement` step (first snapshot at birth),
2. license upload (`POST /entitlement/license`, CLI) — verify → store →
   snapshot in one call,
3. `POST /entitlement/refresh` + `pnpm api entitlement refresh` — the
   operator re-resolve,
4. `EntitlementService.updateCatalogEntitlement` — the SaaS mutation
   surface: catalog-row change + refresh in one call, so future
   ops/billing paths cannot split them.

**The recorded contract:** entitlement mutations write through
`EntitlementService.updateCatalogEntitlement()` (or `uploadLicense` for
the token source); the raw `updateEntitlement`/`insertEntitlement`
catalog queries exist for the provisioner's step, the service's
tx-joining path, specs, and migration tooling only — a product caller
reaching them directly bypasses refresh and is a review blocker. At
design time the only mutation call sites are the provisioner's
`entitlement` step and `uploadLicense`; both refresh in the same call
path — keeping that true is the invariant this list exists to protect.

A caller holding a `platform.transaction` that owns the change (the
future billing path) MUST pass it — the mutation joins that atomic
boundary and the refresh re-reads inside it. Never wrap the call in a
second platform transaction: a rollback after the snapshot write is
the irreducible cross-DB straddle (catalog row stays source of truth;
a later refresh converges).

**A new mutation path that changes entitlements must land on a wired
seam** — write through `updateCatalogEntitlement` (or call
`refreshSnapshot` in the same call path). The failure mode "no event
bus" makes possible is precisely a mutation that silently skips
refresh: the snapshot stays stale until the next explicit call, with
no signal it happened. Review checklist, not convention.

**"No lazy TTL" is a decision, not an absence.** A TTL on the check
path makes invalidation timing nondeterministic — entitlement tests
become timing-dependent, and "why did this feature turn off at 14:32?"
becomes unanswerable because the answer is "the TTL happened to roll."
Explicit seams trade a little staleness latency for determinism: the
snapshot changes exactly when a named seam ran, and `fetchedAt` records
when. The check path itself **never** re-resolves — a lazy catalog read
on a business request is what `14` §4 forbids; staleness handling may
re-resolve through the source only via these seams.

### Grace semantics — "never hard-fail" concretely

| When | `status` | Feature checks |
|---|---|---|
| `now ≤ validUntil` (or perpetual) | `active` | listed features on |
| `validUntil < now ≤ validUntil + 30d` | `grace` | listed features **still on** |
| `now > validUntil + 30d` | `expired` | gated features answer `false` — soft deny |
| no snapshot | `none` | `false` (fail-closed for gating) |

Checks always return a boolean, never throw. Past `graceDeadline` the
deployment keeps serving — entitlement loss degrades gated features,
it never locks the org out of its data.

### Why phone-home is absent, not stubbed

D4 says "optional and disabled by default" — the implementation ships
**no call-home code at all**: there is no client, no scheduler hook, no
disabled-flag. A stubbed-and-quiet dialer is still attack surface,
still a privacy question in an AGPL codebase operators audit, and still
dead code to maintain. If a future card wants one, it adds the real
feature behind a decision — it doesn't inherit a latent one.

### Upload path + gate

- `POST /entitlement/license` — authenticated principal holding
  **`settings:write`** (tenant-admin; new seeded permission). Verify
  → store → snapshot; **a bad signature must never write**. SaaS
  refuses with `ENTITLEMENT_SOURCE_MISMATCH`.
- `pnpm api entitlement upload --file <license.jwt>` — the scriptable
  self-hosted path (`docker compose exec api node dist/entitlement.js
  upload …`), same `EntitlementService`.
- `PROVISIONING_SETUP_TOKEN` is deliberately **not** the gate — it
  scopes the provisioning birth window, not ongoing admin operations.
  The vendor signature is the authenticity barrier; `settings:write` is
  the authorization layer.

### Structural home

Same both-executors problem as P1-T5: `catalog/entitlement/` owns the
resolver + SaaS source + upload/refresh routes (platform executor);
`shared/entitlement/` owns the `TenantSetting` seam through
`withTenant()`, the request-time `EntitlementCheckService` primitive,
and the verifier. The check path's zero-catalog-read property is
structural — `EntitlementCheckService` has no platform-executor edge to
inject (proven in the spec suite by booting it in a module graph where
`PLATFORM_EXECUTOR` does not exist).

## Options considered

- **JWT `exp`/`nbf` for validity** — rejected: hard-fails verification
  in the grace window; validity is data, not a token gate.
- **HS256 shared secret** — rejected: every deployment would carry a
  mint-anything credential.
- **RS256** — viable; EdDSA chosen for key size (32-byte keys, ~64-char
  compact key material) and modern signature properties.
- **TTL-based staleness on the check path** — rejected twice over: it
  requires the check path to know its source (a lazy catalog read in
  business request clothing), and it makes invalidation timing
  nondeterministic — flaky tests and unanswerable "why did this feature
  turn off?" forensics.
- **`PROVISIONING_SETUP_TOKEN` as the upload gate** — rejected: it
  scopes provisioning's birth gate; admin authz is `settings:write`.
- **Singleton `TenantSetting` row** — rejected: key/value rows match
  `03` §8 semantics (independent settings written/read independently).

## Consequences

- Premium module registration, feature guards, usage ceilings,
  push-relay auth, and the mobile license (D5) consume
  `EntitlementCheckService`/`hasFeature` — enforcement lands in later
  cards against this primitive.
- Catalog `entitlements.features` must carry resolved flags —
  plan→feature derivation is ops data upstream of both sources; the app
  ships no plan catalog (the vocabulary + derivation boundary above is
  the load-bearing rule, not a convenience).
- **Every entitlement-mutating path must land on a wired refresh
  seam** (the four above); `updateCatalogEntitlement` exists so future
  SaaS mutations refresh by construction, not by memory.
- Key rotation is a release-line event: vendors ship the new public key
  in-repo; pinned deployments use the env override. **Tracked work**:
  rotate the embedded placeholder key before the first production
  license issuance / first paid customer (P1-T6 follow-ups).
- A `license` source's re-verify failure keeps the last-good snapshot —
  a tampered stored token cannot extend its own recorded window.
