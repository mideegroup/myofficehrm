# Architecture Docs (explainer class)

**Explainer docs** — "how it works in the code" — per spec `10` §2.
Distinct from `docs/spec/` (normative canon): these describe the system
as built; specs describe what MUST be true.

**Authoring rule:** written as the code they explain lands — never ahead
of it. An explainer written early forks the spec and rots. (`theming.md`
was the sanctioned exception — the mechanism was already proven in the
external design POC and landed in `packages/theme` at Phase 0.)

## Docs

| Doc | Status | Covers |
|---|---|---|
| `theming.md` | written — Phase 0 (P0-T3 mechanism, P0-T12 doc) | token pipeline, scheme model, packages/theme usage |
| `theme-tokens.md` | **generated** — `packages/theme/scripts/generate-theme-tokens.mjs` | hex reference emitted from `colourmap.json` |
| `migration-runner.md` | written — Phase 0 (P0-T7) | single-DB migration model — bootstrap vs migration, roles, ledger, advisory-lock apply, expand-contract, provisioning, coverage check (prototype: `tooling/migration-spike/`) |
| `multi-tenancy.md` | written — Phase 1 (P1-T2, extended P1-T12 + PR-E) | resolution → `tenant_id` context, placement-routing `withTenant()` + platform executors, URL-keyed cluster pool registry, seam enforcement, provisioning + audit on the split, entitlement check path, auth context, e2e wire evidence (`adr/0004`, `adr/0007`, `adr/0010`) |
| `provisioning.md` | written — Phase 1 (P1-T5) | `provisioning_jobs` ledger, claim/resume semantics, step bodies, setup-wizard gate, D14 recorded decision |
| `entitlement.md` | written — Phase 1 (P1-T6) | topology resolver, `tenant_settings` snapshot, Ed25519 license verify, grace semantics, explicit refresh seams (`adr/0005`) |
| `audit.md` | written — Phase 1 (P1-T7) | hash-chain mechanics, canonical serialization contract, advisory-lock appends, redaction, verify CLI, tamper-evidence bound |
| `drift-audit.md` | written — Phase 1 (P1-T11) | posture-drift audit ops — the scheduled workflow, alert path, red-run triage runbook (`adr/0007` cond 5, `14` §6) |
| `dek-envelope-encryption.md` | written — Phase 2 (P2-T4) | KEK→DEK→field hierarchy, `KMSProvider` seam, `tenant_deks` store, the `TenantDekService` contract, KEK/DEK rotation protocols, crypto-shred, TOTP migration, security-proof map (`adr/0007` cond 10, `07` §4) |
| `record-concurrency.md` | written — platform record concurrency | how to add the rowversion check, merge and optional edit lock to a module: record-type registration, guarded save, `useRecordEditor`, shared checks, limits for external modules (`02` §10.1/§14) |
| `permissions.md` | planned — Phase 1–2 | RBAC + field groups + manager scope as implemented |
| `data-model.md` | planned — Phase 2 | entity tour by domain (catalog vs business) |

Add per `10` §2 as features land: api · configuration · workflows ·
reporting · security · development · deployment · plugin-development.
