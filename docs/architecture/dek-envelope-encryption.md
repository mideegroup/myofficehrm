# DEK envelope encryption — per-tenant keys, provider seam, rotation

Explainer for the P2-T4 mechanism (normative canon: `adr/0007` cond 10,
`03` §2 TenantDek + §9 key hierarchy, `06` §5 `KMSProvider`, `07` §4
rotation + redaction, `14` §5 crypto-shred, roadmap §5
repository-boundary rule). Describes the system as built — the key
hierarchy, where each key lives, the service contract, and the two
rotation protocols.

## The hierarchy

```text
 KMS_MASTER_KEY (KEK)                 users.totp_secret, bank_*, …
 env/sealed config — NEVER a row         dek1.<iv>.<tag>.<ct>
        │                                    ▲
        │ wrap/unwrap (kek1.<iv>.<tag>.<ct>) │ AES-256-GCM, AAD =
        ▼                                    │ {field, tenant}
 catalog.tenant_deks                         │
 ┌──────────────────────────┐           per-tenant DEK
 │ tenant_id, purpose,      │           (32 B, generated per
 │ wrapped_dek, kek_id,     │           tenant+purpose, plaintext
 │ status, created_at…      │           never persisted)
 └──────────────────────────┘
   platform-global; FK → tenants
   ON DELETE CASCADE (= shred)
```

- **KEK** — the deployment master key. `KMS_PROVIDER=selfhosted` →
  `EnvKmsProvider` over `KMS_MASTER_KEY` (64-hex or base64, 32 bytes);
  `saas` → `SaasKmsProvider`, the recorded hosted-tier seam — a
  fail-closed stub until the adapter lands (`06` §5 — the interface is
  complete; no shape change below it). Unset key binds
  `UnconfiguredKmsProvider`: boot survives, every op throws
  `KmsUnavailableError` — the adr/0006 "not configured is honest, never
  a boot kill" posture.
- **Wrapped DEKs** live in `catalog.tenant_deks` — one active row per
  `(tenant_id, purpose)` (partial unique index; `purpose='fields'` is
  the `03` §9 sensitive-field key). Catalog placement is the §2 rule:
  platform-operated key material, not tenant data — and it makes the
  store unreachable from business code, which has no import path to
  the platform executor.
- **Field ciphertext** is `dek1.<iv>.<tag>.<ct>` — AES-256-GCM under the
  tenant DEK with `{field, tenant}` bound into AAD. A fresh random
  12-byte IV every seal — the nonce rule (AES-GCM nonce reuse is the
  class-defining defect; IVs are never derived, countered, or reused).

## The seam — `KMSProvider` (`packages/sdk`)

`generateDataKey / wrap / unwrap / rewrap` + `keyId`, all bound by a
`KmsEncryptionContext` serialized into AAD (`{purpose, tenant}` for DEK
wraps). Versioned like spec `13` — it is THE premium seam for
vendor KMS implementations; api-side selection lives in
`shared/crypto/kms.provider.ts` (`KMS_PROVIDER` env + the provider
binding). `keyId` is a truncated SHA-256 fingerprint of the active key —
metadata stamped onto `tenant_deks.kek_id` so a KEK drift is visible
and the rotation sweep has a worklist (`rewrapStaleDeks`).

## The surface — `TenantDekService`

`encryptField({tenantId, field, plaintext}) → dek1.` /
`decryptField(...) → plaintext` — the repository-boundary contract
P2-T10 consumes (roadmap §5: ciphertext never in DTOs, logs, audit).
`field` is a closed union (`EncryptedField`) — sealing a column not on
the `07` §4 designated list is a reviewed code change, not a string.
Rules the service itself enforces:

- **decrypt never provisions** — no key material → `DekNotFoundError`.
  A shredded tenant's ciphertext is dead, not resurrected.
- **one failure class** — wrong tenant, wrong field, tampered bytes all
  surface as `FieldCipherError` (distinct reasons would be an oracle);
  `KmsUnavailableError` propagates untouched so callers can map
  "unavailable" (503-class) vs "corrupt" (500).
- **plaintext DEKs** live only in a process-local cache keyed by row id
  — never logged, never persisted; `shred` purges them in-process too.

`ensureDek` is the provisioning-time hook (lazy encrypt also ensures);
the partial unique index resolves concurrent claimers — the loser
re-reads the winner's row. `shred(tenant)` hard-deletes every DEK row
regardless of status (no tombstone = no recoverable material) — the
cond-12 crypto-shred primitive `14` §5 composes over; the
`ON DELETE CASCADE` on `tenant_id` makes a tenant-row delete the same
shred by construction.

## Rotation (`07` §4)

**KEK rotation is implemented.** `rewrapStaleDeks()` re-seals every
active row whose `kek_id` ≠ the live `keyId` — the DEK is unchanged,
only its wrap; field ciphertext is untouched. On self-hosted:
`KMS_MASTER_KEY_PREVIOUS` (comma-separated retired keys) keeps old
blobs unwrap-able during the sweep — (1) move the old key to
PREVIOUS + set the new key, restart; (2) run the sweep (an ops-callable
service method — the admin/job surface that invokes it lands with its
caller); (3) when the worklist is empty, drop the previous key. The
catalog spec proves a live row re-seals under a new KEK and an
old-key-only provider can no longer unwrap it.

**DEK rotation is recorded, not automated** — its re-encryption sweep
needs to enumerate ciphertext columns, which are P2-T10's to land. The
protocol the table supports: mark the active row `retired` (decrypt
still reads retired stragglers), insert the fresh DEK as `active`,
re-seal every field row under it, then delete the retired row. Status
vocabulary and the `listDecryptable` read path already implement it.

## TOTP disposition — MIGRATE (Phase-1 review S3, decided in-card)

`users.totp_secret` previously held `v1.` envelopes under
`AUTH_TOTP_ENCRYPTION_KEY` (adr/0006's recorded interim — its version
marker exists precisely for this). Reads now accept BOTH formats
unconditionally; `dek1.` writes activate through the
`AUTH_MFA_DEK_WRITE` gate below. When on: `enroll` writes `dek1.`, and
a `v1.` row decrypts under the interim key then **re-seals + persists
under the tenant DEK on that same read** — every legacy touch
self-heals, the write is best-effort (a DEK outage defers the
migration, never the login). The interim key stays configured only
until the last `v1.` row migrates; deployments need `KMS_MASTER_KEY`
for new enrollment. Retirement of the legacy key path is the follow-up
once a deployment sweeps to zero `v1.` rows.

**The write gate (spec 14 §3 expand-contract).** Adjacent api versions
share the business schema, and a replica of the previous release reads
`v1.` only — a `dek1.` row written mid-rollout would lock out that
user's second factor on the old replica (TOTP AND recovery codes, since
the verifier loads the secret first). `AUTH_MFA_DEK_WRITE` defaults
`false` so a fleet rolls out readers-first: deploy this build
everywhere, then flip the flag to activate `dek1.` enrollment +
migration. The canonical single-container compose sets it `true`
because a one-replica install has no mixed-version window. Flipping the
flag back off is the rollback boundary: reads keep accepting `dek1.`
rows either way.

The rollback boundary is the FLAG, not the image. `dek1.` rows already
written remain readable only on a build that still parses both formats
— an image rollback must stop at THIS build (flag off), never at a
pre-DEK image: the legacy build cannot parse `dek1.` at all, so every
migrated or newly-enrolled user loses the second factor until they
re-enroll. Disabling the flag buys back write-behaviour, it does not
unwrite rows.

**The migration write is a compare-and-set.** `loadSecret` re-seals via
`UPDATE users SET totp_secret = ? WHERE totp_secret = <the legacy value
just read>` — it touches ONLY the ciphertext column (never
`mfa_enabled`, never the recovery codes) and only while the row still
holds the legacy value. A concurrent re-enrollment or confirm wins the
write and the migration defers; the read then re-fetches the current
row once before verifying, so a replaced secret is never validated
against stale material. (`confirm`'s own commit likewise writes ONLY
`mfa_enabled` — no ciphertext write-back exists on that path either.)

## The proofs (`08` §4)

| Requirement | Where it is asserted |
|---|---|
| A↛B isolation on real rows | `shared/crypto/crypto.integration.spec.ts` — B's stored `users.totp_secret` ciphertext fails under A's DEK; catalog spec repeats it through real `tenant_deks` rows |
| Crypto-shred | shared + catalog specs — ciphertext persists, `shred` kills the key, decrypt is `DekNotFoundError`; FK-cascade variant proves tenant-delete = shred |
| KEK rotation | catalog spec — live row re-sealed, old-KEK-only provider fails to unwrap |
| Nonce hygiene | unit spec — identical plaintext never repeats ciphertext |
| Redaction on real ciphertext | shared spec — real `dek1.` payloads through `AuditWriter` store only `[REDACTED]`; serialized row contains zero ciphertext bytes |
| Claim race | unit + catalog — 8-way `ensureDek` storm lands exactly one active row |
| TOTP migration | `auth-flows` — planted `v1.` row verifies, stores `dek1.`, verifies again DEK-only |

DB-gated like the rest of the suite (`BUSINESS_DATABASE_URL` +
`CATALOG_DATABASE_URL`); unit specs in
`shared/crypto/tenant-dek.service.spec.ts` cover the same semantics
DB-free.

## Honesty bounds

- The KEK is env-held — an attacker with `app_runtime` SQL can steal
  wrapped DEKs but not unwrap them (the `dek1.` envelopes they could
  read are also dead to them). An attacker holding the env file is
  outside this layer's threat model — sealed-config management is the
  deployment's job (`14` §1).
- The DEK cache is process-local plaintext by design — it is what makes
  a real networked KMS affordable later (unwrap per row, not per call).
  It is purged on `shred` and dies with the process.
- `saas` is a seam, not an implementation — selecting it today fails
  closed everywhere crypto is used; that IS the honest state until the
  hosted tier ships.
