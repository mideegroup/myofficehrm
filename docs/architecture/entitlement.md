# Entitlement — resolver, snapshot, and the check path

Explainer for the P1-T6 mechanism (normative canon: `02` §6, `03` §8,
`14` §4; the decision record is `adr/0005`). Describes the system as
built — what reads what, where writes land, and why the hot path can
never touch catalog.

## The shape

```text
                 SaaS                          self-hosted
        ┌────────────────────┐         ┌──────────────────────────┐
        │ catalog.entitlements│        │ entitlement.license       │
        │ (features jsonb —   │        │ (uploaded JWS — Ed25519,  │
        │  resolved flags)    │        │  verified OFFLINE, stored │
        └─────────┬──────────┘         │  verbatim)                │
                  │                    └───────────┬──────────────┘
                  │  EntitlementService            │
                  │  (catalog/entitlement/)        │
                  └───────────┬────────────────────┘
                              ▼
                    business.tenant_settings
                `entitlement.snapshot` = {
                  schemaVersion, source, planCode,
                  features, validUntil, graceDeadline,
                  fetchedAt, sourceVersion }
                              │
                              ▼   withTenant() — business DB only
                EntitlementCheckService (shared/entitlement/)
                  hasFeature / status / snapshot
```

- **Source by topology** — `TENANT_FIXED_ID` set → the uploaded signed
  license token in `TenantSetting`, re-verified offline on each
  resolve. Unset → the catalog `Entitlement` row; its `features` jsonb
  is already the resolved flag set and is copied verbatim.
- **The snapshot answers every check** — `EntitlementCheckService`
  reads `entitlement.snapshot` through `withTenant()` only. It has no
  platform-executor edge at all: zero catalog reads on the request path
  is structural, proven by a spec booting it in a module where
  `PLATFORM_EXECUTOR` is unregistered.
- **The license token is compact JWS, EdDSA/Ed25519** — signature,
  issuer (`myofficehrm-license`), required claims, and the `sub` tenant
  binding are verified; `validUntil`/`validFrom` are *data* claims
  evaluated under grace at check time, not JWT gates. Verification key:
  the vendor public `x` embedded in-repo; `ENTITLEMENT_LICENSE_PUBLIC_KEY`
  overrides (issuance tests, pinned rotations).

## Writes — the explicit invalidation seams

There is no event bus and **deliberately no lazy TTL** (adr/0005 — a
TTL makes invalidation timing nondeterministic: flaky tests,
unanswerable "why did this feature turn off?"). The snapshot is
rewritten by exactly four seams, and the list is the contract:

1. the provisioner's `entitlement` step (first snapshot at birth),
2. `POST /entitlement/license` / `pnpm api entitlement upload`
   (self-hosted — verify → store → snapshot; a bad signature never
   writes, and catalog bookkeeping `licenseTokenId`/`validUntil`/`plan`
   stays truthful for ops),
3. `POST /entitlement/refresh` / `pnpm api entitlement refresh`
   (the operator re-resolve — re-verify failure keeps the last-good
   snapshot; a tampered token cannot extend its own recorded window),
4. `EntitlementService.updateCatalogEntitlement` — the SaaS mutation
   surface: catalog-row change + refresh in ONE call, so ops/billing
   paths cannot split them.

**The contract (adr/0005):** entitlement mutations write through
`updateCatalogEntitlement()` / `uploadLicense()`; the raw
`updateEntitlement`/`insertEntitlement` catalog queries exist for the
service's tx-joining path, specs, and migration tooling only — a
product caller reaching them directly is a review blocker. A caller
holding a `platform.transaction` that owns the change (billing) MUST
pass it; never wrap the call in a second tx — a rollback after the
snapshot write is the irreducible cross-DB straddle (catalog row stays
source of truth; a later refresh converges).

**Any new path that mutates entitlement state must land on a wired
seam** — write through `updateCatalogEntitlement` or call
`refreshSnapshot` in the same call path. The failure mode "no event
bus" makes possible is a mutation that silently skips refresh: stale
snapshot, no signal. All four land on the same `EntitlementService`;
routes are tenant-resolved and require `settings:write` (seeded
permission).

## Grace — "never hard-fail"

`validUntil` and `graceDeadline` (`+30d`, D4) are stamped into the
snapshot at resolve time. Checks: `now ≤ validUntil` → on;
inside grace → **still on**; past `graceDeadline` → gated features
answer `false` while the deployment keeps serving — soft deny, never a
lockout. No snapshot or unknown key → `false` (fail-closed for gating).

## File map

| Path | Role |
|---|---|
| `apps/api/src/catalog/entitlement/` | resolver + SaaS source + admin routes (platform executor) |
| `apps/api/src/shared/entitlement/snapshot.ts` | snapshot shape + pure grace/check logic |
| `…/license-token.ts` | offline Ed25519 verifier + key seam |
| `…/entitlement.repository.ts` | `TenantSetting` reads/writes through `withTenant()` |
| `…/entitlement-check.service.ts` | the `hasFeature` primitive domain buckets consume |
| `apps/api/src/entitlement.ts` | scriptable CLI (`pnpm api entitlement …`) |
| `packages/db/business/migrations/0024_business_tenant_settings.sql` | the table — PK `(tenant_id, key)`, RLS+FORCE |

Fixtures are fictional; specs mint their own Ed25519 pair — the
verification-key seam is public-key only (`LICENSE_VERIFICATION_KEY`
provider override, the `WELCOME_MAILER` pattern).
