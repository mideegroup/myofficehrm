# Audit — hash-chained logs, redaction, and verification

Explainer for the P1-T7 mechanism (normative canon: `03` §8 AuditLog +
PlatformAuditLog, `07` §7 redaction requirements, `02` §3 the
audit-interceptor seam, `14` §6 "no silent operator access"). Describes
the system as built — the chain mechanics, the canonical serialization
an independent verifier re-implements, and what the mechanism can and
cannot prove.

## The shape — two chains

```text
 business.audit_logs              catalog.platform_audit_logs
 (tenant-scoped, RLS+FORCE)       (platform-global, no RLS)
 ┌─────────────────────────┐      ┌─────────────────────────┐
 │ tenant_id, seq, hash,   │      │ seq, hash, prev_hash,   │
 │ prev_hash, actor_*, …   │      │ actor_*, action, …      │
 └─────────────────────────┘      └─────────────────────────┘
   one chain PER tenant             ONE global chain
   UNIQUE (tenant_id, seq)          UNIQUE (seq)
```

- **Business chain** (`AuditWriter`, `shared/audit/`): scope is a
  tenant — `prev_hash` links only within `tenant_id`; `seq` is that
  tenant's contiguous position starting at 1.
- **Platform chain** (`PlatformAuditWriter`, `catalog/audit/`): scope is
  the deployment — one lock, one sequence, one linkage across every
  platform action (provisioning lifecycle, entitlement/license changes —
  spec `14` §6's "no silent operator access" is about exactly these).
- Both are append-only at the grant level: `app_runtime` holds
  `SELECT, INSERT` — **not** UPDATE/DELETE (the audit-chain table grants,
  `grantExceptions` in `policy-coverage.json`, enforced by
  `migrate drift`). Row mutation is the tamper vector the chain exists
  to detect, so the runtime role cannot reach it at all.

## Append mechanics — same-tx, serialized

An audited write carries its audit row in the **same transaction** —
never post-commit (a post-commit emitter leaves a kill-window of
unaudited writes). The writer path, in order:

1. `pg_advisory_xact_lock(hashtextextended('…audit…', scope))` — the T5
   lock convention, transaction-scoped (xact locks die with the tx; the
   pool-leak reason is on record). Keyed by chain scope: tenant id for
   business, a constant for platform.
2. Read the chain head (`max(seq)` row) under that lock — two writers
   can never read the same head.
3. `seq = head.seq + 1`, `prev_hash = head.hash` (genesis: `seq=1`,
   `prev_hash=null`).
4. Compute the canonical hash, `INSERT`.
5. `UNIQUE (tenant_id, seq)` / `UNIQUE (seq)` is the backstop: a writer
   that skips the lock collides (23505), never forks.

Callers join the caller's tx: `AuditWriter.append(tx, entry)` inside
`withTenant(tenant, tx => …)`, `PlatformAuditWriter.append(tx, entry)`
inside `platform.transaction(tx => …)`. `record`/`recordFor` are the
own-tx convenience forms.

## Canonical serialization — the verifier's contract

`hash` = lowercase-hex SHA-256 of `canonicalJson(envelope)`.

`canonicalJson` sorts object keys recursively (UTF-16 code-unit order),
preserves array order, `JSON.stringify` escaping for strings,
`JSON.stringify` numbers. jsonb key reorder on storage is irrelevant —
both write and read paths re-canonicalize.

The envelope field set is normative (`v: 1`; bump on any change so an
old verifier fails loudly rather than silently agreeing on a stale
layout):

```json
{"v":1,"chain":"business.audit_logs","id":"…","tenantId":"…","seq":1,
 "actorId":null,"actorType":"system","action":"…","entityType":null,
 "entityId":null,"timestamp":"2026-11-24T…Z","changedFields":null,
 "previousValues":null,"newValues":null,"requestId":null,"ip":null,
 "userAgent":null,"prevHash":null}
```

Normalization rules an independent verifier must reproduce:

- `chain` binds the row to its chain — a copied row can never pass as a
  member of the other table's chain.
- uuids: lowercase RFC-4122 dashed text (`id`, `tenantId`, `actorId`,
  `entityId`).
- `timestamp`: ISO-8601 UTC millisecond precision — writer-supplied; a
  µs-precision `now()` could never round-trip byte-identically.
- `changedFields`: sorted array of field names.
- `ip`: Postgres's own canonical inet text (`host(ip::inet)` —
  compressed lowercase IPv6, mask stripped); the writer resolves it
  through `host($1::inet)` so write-side and read-side bytes agree.
- `previousValues`/`newValues`: the **redacted** payloads — the hash
  binds the post-redaction value, so the chain itself never contains a
  secret.
- `prevHash`: predecessor's stored hash, or `null` at seq 1.

`prev_hash`, `hash`, and the whole envelope are `NOT NULL` on write;
every key is present in the envelope (`null` where the column is null).

## Verification — `pnpm -F @myofficehrm/api run audit verify`

```text
audit verify                 platform chain + every tenant's chain
audit verify --platform      the global chain only
audit verify --tenant <id>   one tenant's chain
```

(`run` is required: `audit` is a pnpm builtin — `pnpm … audit verify`
without it resolves to `pnpm audit`, the dependency-advisory command.)

Output is one JSON `ChainVerifyResult` per chain; exit 0 when every
checked chain holds, 1 on the first divergence. Three checks per row,
in seq order — `seq` position (a delete leaves a gap), `prev_hash`
linkage, hash recomputation — and the result names the **first**
divergence with row id:

```json
{"chain":"catalog.platform_audit_logs","ok":false,"rows":6,
 "divergence":{"seq":7,"id":"…","reason":"hash — stored hash ≠ recomputed canonical hash (edited row)"}}
```

Erasure tombstones do not make verification unavailable. The tenant
enumeration and `--tenant` lookup use audit-only catalog placement reads
that intentionally include `deleted_at` rows, because tenant erasure leaves
the catalog row as a tombstone. That placement is trusted only because this
operator path read it from catalog; it is passed into the tenant-scoped read
so the unchanged placement router still validates readability, cluster
configuration, and the current non-`default` refusal before opening the
RLS-scoped transaction. The normal `TENANT_DIRECTORY` remains live-only and
product traffic never uses the tombstone-aware reads. Under the current
erasure manifest, a fully erased tenant's business chain is normally empty
(the tenant-scoped rows are deleted); verification must still report that
result rather than aborting the whole deployment's output.

## Redaction — never the value, never its hash

`previous_values`/`new_values` pass through `redact.ts` before hashing
and storage. A denied key at **any depth** becomes `"[REDACTED]"` —
never the value, and never a hash of the value (a digest oracle on a
low-entropy field is still a leak).

- Exact denylist (lowercased): credential names (`totpsecret`,
  `credentials`, …) plus the spec `07` §4 / `03` §9 encrypted
  field-group columns — bank fields (`iban`, `accountnumber`, `swift`…),
  identity (`ssn`, `nationalid`, `taxidentifier`, `dateofbirth`,
  `personalemail`…), documents/notes bodies.
- Suffix rules: `*hash` (credential digests — deliberately over-broad),
  `*secret`, `*token`, `*password`, `*credential`, `*salt`, and
  credential-*compound* `*key` forms (`*privatekey`, `*apikey`,
  `*accesskey`, `*secretkey`, `*signingkey`, `*encryptionkey`,
  `*sessionkey`, `*masterkey`, `*dek`). Bare `*key` is deliberately
  unmatched — `roleKey`/`permissionKey`/`key` are audit substance, not
  secrets.

The list is a **reviewed safety net**, not a contract that anything else
may be logged — callers still pass only fields they intend to record.

## What the chain proves — and what it cannot

Tamper-EVIDENCE: any post-commit edit the chain was not rebuilt for —
a changed `new_values`, a deleted middle row (seq gap), a relinked tail —
is flagged at the first divergence. The grant posture puts the classic
primitives (UPDATE/DELETE) outside `app_runtime`'s reach entirely; the
only runtime-reachable mutation is an INSERT, which a forged row cannot
survive (its hash recomputes wrong, or its seq/prev linkage breaks).

The honest bound — say it plainly to ops: a DB-level attacker
(owner/superuser) who rewrites the **whole tail** — recompute every hash
from the edit forward — produces a chain the verifier agrees with.
Detection bounds at the earliest divergence the attacker left behind.
The chain is evidence for "did an ordinary editor touch this log", not
proof against someone who owns the database; the `head` hash in the
verify output is the anchor an off-DB export would pin (retention/export
is a premium non-goal today — `12`).

## What's wired today

| Writer | Actions |
|---|---|
| `shared/audit/` `AuditWriter` | invite-accept + user completion, password change/reset, email verify, MFA enroll/confirm, RBAC mutations (`role`/`permission` create-grant-assign-delete), tenant seed (`tenant.seeded`, `user.invited`) — all inside the state-change tx |
| `catalog/audit/` `PlatformAuditWriter` | `tenant.created`, `tenant.activated`, `entitlement.created`, `entitlement.updated`, `license.uploaded` — provisioning + operator surfaces |

`requestId` rides `RequestMeta` (`x-request-id` middleware) into the row
when the audited write happens on a request path.

## File map

| Path | Role |
|---|---|
| `apps/api/src/shared/audit/canonical.ts` | the envelope + canonicalJson + hash — the contract |
| `…/audit-writer.ts` | business writer: lock → head → hash → append; `verifyFor` + the trusted-placement verification seam |
| `…/verify.ts` | recompute-and-verify (first divergence, divergence classes) |
| `…/redact.ts` | denylist + suffix rules → `"[REDACTED]"` |
| `apps/api/src/catalog/audit/platform-audit-writer.ts` | global-chain twin + `verifyTenant`/`verifyAll` |
| `apps/api/src/audit.ts` | CLI (`pnpm -F @myofficehrm/api run audit verify`) |
| `packages/db/business/migrations/0025_business_audit_logs.sql` | the table — PK `(tenant_id, id)`, `UNIQUE (tenant_id, seq)`, RLS+FORCE, restricted grants |
| `…/0026_catalog_platform_audit_logs_seq.sql` | platform `seq` amendment + grant revoke |
| `packages/db/business/migrations/policy-coverage.json` | `grantExceptions` — the drift baseline's per-table override |
