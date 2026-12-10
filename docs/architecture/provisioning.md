# Tenant Provisioning — job ledger → resumable steps → activation

<!--
status: explainer
version: 0.1
owner: product owner
class: explainer — how the provisioning mechanism works in code
       (spec 10 §2); normative rules live in spec 03 §2/§11, 14 §1–2,
       adr/0007, cited throughout
depends-on: 03 §2 (ProvisioningJob), 03 §11 (never CREATE DATABASE),
            14 §1–2 (setup wizard IS the flow), 00 §9 (D14 — see §6),
            adr/0007 (executor asymmetry, cond 11), multi-tenancy.md
last-updated: 2026-11-24
landed: P1-T5 — apps/api/src/catalog/provisioning/,
        apps/api/src/shared/provisioning/,
        packages/db/business/src/seed.ts, the provisioning_jobs unique index
-->

P1-T5 built the first flow that spans BOTH executors: `ProvisioningService`
orchestrates the canonical step order `insertTenant → seed → registerStub →
entitlement → welcome → activate` over the `catalog.provisioning_jobs`
ledger. This doc describes what exists; the specs say what must be true.

## 1. Where the pieces live — and why

```
POST /setup/provision ─┐
GET  /setup/status    ─┤  catalog/provisioning/setup.controller.ts
                       │  (@Public + service-side gate, rate-limited)
pnpm api provision    ─┤  apps/api/src/provision.ts — same service,
                       │  no HTTP listener
                       ▼
        catalog/provisioning/provisioning.service.ts
          PLATFORM_EXECUTOR → catalog.provisioning_jobs ledger
            ├─ insertTenant      (the create tx itself — born `done`)
            ├─ registerStub      upsert identity_stubs
            ├─ entitlement       insert entitlements row
            ├─ welcome           WELCOME_MAILER port (Noop default)
            └─ activate          tx: all-done check + status flip
          TenantSeedRepository (shared/provisioning/) — the ONLY
            executor crossing the matrix allows: `seed` runs
            withTenant(tenantId, …) on TENANT_EXECUTOR
          packages/db/business/src/seed.ts — the canonical content:
            SEED_ROLES, SEED_PERMISSIONS, SEED_ROLE_PERMISSIONS,
            SEED_PASSWORD_POLICY, SEED_PLACEHOLDER_PASSWORD_HASH
```

Home follows the T4 precedent (orchestration in the owning bucket,
cross-DB seams in `shared/`): `catalog/` is the only bucket holding the
platform executor, and it may not import `db-business`; `shared/` is the
only edge that can run `withTenant()` on a job-carried tenant id
(adr/0007 cond 11). The seed *content* lives in `packages/db/business`
because it is schema-domain canon, not application behaviour —
`shared/auth`'s `DEFAULT_PASSWORD_POLICY` derives from
`SEED_PASSWORD_POLICY` so "seeded" and "absent-but-closed" read one
source.

## 2. The ledger is the transaction

`insertTenant` lands inside one tx: `tenants` row (`status=
'provisioning'`) + the six ledger rows, `insertTenant` itself marked
`done`. The provisioning_jobs unique index makes `(tenant_id, step)` UNIQUE so every later
step is a compare-and-set on exactly one row:

- **claim** — `UPDATE … SET status='running', attempts=attempts+1` where
  `status IN ('pending','failed') OR (status='running' AND updated_at <
  stale)` AND `attempts < cap`. Only the claimer executes the body.
- **stale reclaim** — a `running` row untouched for 30 s is presumed
  abandoned (kill between claim-commit and outcome-write) and becomes
  claimable again.
- **follower convergence** — a runner that can't claim waits on the
  ledger (poll ≤15 s), then reports `in-progress` honestly — it never
  double-executes and never invents a second tenant.
- **attempts cap** — `attempts` counts CLAIMS, not failures; at 10 the
  row goes `failed` and the tenant stays non-`active` — the recovery
  path is "fix the cause, call provision again" (a `failed` row under
  the cap is always re-claimable by a new call — that IS the retry).

Concurrent same-slug requests race the `tenants_slug_key` partial unique
index first: the loser's `23505` (unwrapped through Drizzle's `cause`
chain) resolves to the winner's row and *both* runners then converge on
the same ledger — exactly one tenant, two honest callers.

## 3. Step bodies — idempotent or resumable

| step | effect | idempotency |
|---|---|---|
| `insertTenant` | `tenants` INSERT `status='provisioning'` (+ pinned `id` when `TENANT_FIXED_ID` is set) | unique index + winner-resolution |
| `seed` | roles, permissions, grants, `PasswordPolicy`, `invited` admin, invite `UserToken` — ONE `withTenant` tx | find-then-insert / `ensure*` upserts; invite re-issues (revoke+mint → exactly one pending) |
| `registerStub` | `identity_stubs` row for the **role-bound** admin (not the input email — a drifted retry input can't fork identity) | upsert on `(normalized_email, tenant_id)` |
| `entitlement` | `entitlements` row from `tenant.plan_code` | find-then-insert |
| `welcome` | `WELCOME_MAILER.sendWelcome` — Noop default (the D14 decision, §6) | step-level: `done` rows never re-execute; at-most-once per successful claim |
| `activate` | `tenants.status='active'` | tx-internal `all-prior-done` check; already-active is a no-op |

`activate` re-verifies every sibling step is `done` **inside the status
transaction** — a failed side effect can never leave a half-active
tenant.

## 4. The admin's credential — the T4 invite model

The seed writes an `invited` admin whose `passwordHash` is
`SEED_PLACEHOLDER_PASSWORD_HASH` — a well-formed argon2id PHC of a
throwaway secret: the login path stays well-formed and simply never
matches. **No plaintext or env-sourced password is ever seeded.** The
real credential arrives when the admin completes `/auth/invite/accept`
(`UserTokenService.acceptInvite` gained an invited-user completion
branch — it updates the seeded row instead of rejecting it as a
duplicate).

The provision *response* carries a live raw invite token
(`inviteToken` + `inviteExpiresAt`, response-only — never logged, never
stored: the row holds sha256). This is the delivery seam until a real
mailer exists; a resumed run has no raw in hand (by design), so the
finalize path re-issues — revoke every pending invite, mint one — while
the admin stays `invited`. Exactly one pending invite exists after each
mint: the finalizing caller holds the live raw — any earlier response's
token is dead on arrival (revoked by the later mint).

## 5. The setup-wizard guard — two modes, never open forever

`SetupController` routes are tenant-resolution-exempt (a fresh
deployment has no tenant to resolve) and `@Public()` — the service's own
gate is the guard (`decideSetupAccess`, a pure function). The existence
test counts **non-deleted tenants of any status**, excluding the slug
the request names — so the first-run window shuts the moment the first
provisioning job is *born* (`provisioning` counts), not when it reaches
`active`, while same-slug calls stay legal as convergence/resume:

| `PROVISIONING_SETUP_TOKEN` | a tenant the request can't converge on exists | result |
|---|---|---|
| unset | no | **allow** — first-run window (self-host install) |
| unset | yes | `PROVISIONING_SETUP_CLOSED` — the window shut at tenant birth |
| set | any | valid `x-setup-token` required → else `PROVISIONING_SETUP_FORBIDDEN` |
| set, valid token, non-fixed | yes | **allow** — operator N+1 |
| set, valid token, `TENANT_FIXED_ID` | yes | `PROVISIONING_SETUP_CLOSED` — the pinned deployment is full |

Without the exclude-your-own-slug rule, a killed first provision would
deadlock: the `provisioning` row it left would shut the gate on its own
resume. With it, same-slug calls stay legal as convergence while the
window shuts at birth for every other slug.

The count-check is a UX pre-check, not the invariant — check-then-insert
across two statements would still leak a scheduling-gap race. The
correctness layer is `pg_advisory_xact_lock` on a fixed key (the
migration runner's `hashtextextended` convention): `provision()` runs
the gate recount and the tenant INSERT inside ONE transaction holding
the lock, so a second racer blocks until the winner's tx commits,
re-counts, sees the `provisioning` row as "other", and closes — exactly
one tenant is ever born in first-run mode. Xact-scoped, not
session-scoped: the lock releases at commit/rollback and can never leak
into the shared `app_runtime` pool.

Fixed-tenant pinning goes deeper than the gate: `TENANT_FIXED_ID` makes
`insertTenant` write that exact `id` (resolution must find the row it
pins), and a request whose slug disagrees with the pinned row is
`PROVISIONING_SETUP_CLOSED` — the deployment is full. Non-`active`
tenants are invisible to `TenantResolver` already — a `provisioning`
row fails closed to `TENANT_UNRESOLVED` for every real route, so only
`/setup/*` can resume it.

Both endpoints share a fixed-window limiter (10/min per route×ip —
in-process like T4's; swap seam noted in the code).

## 6. D14 — the recorded decision against the provisional default

Spec `00` §9's provisional default is a transactional outbox with
in-process dispatch. **This card ships the job ledger as the honest
side-effect mechanism instead** — recorded here, not slid past:

- `welcome` is a port call (`WELCOME_MAILER`) whose success is the step;
  failure lands `failed` and blocks activation. Exactly-once is
  *claim-scoped*: a re-claim re-executes the body, so a mailer that
  delivers-then-dies could double-send — the noop provider makes that
  theoretical today, and any real mailer lands with its own delivery
  idempotency (or an outbox, when `outbox_events` migrates — P1-T6+ era).
  The same bound covers the stale-reclaim path: a step body outliving
  `RUNNING_STALE_AFTER_MS` can have its row reclaimed by a fresh run
  while the original body still executes — every body is idempotent/
  upsert except `welcome`, whose residual is the same double-send.
- `registerStub`/`entitlement` are DB writes inside platform txs, not
  messages — upsert/find-then-insert receivers make ledger retries safe.
- The reconcile job (`00` F7 — stubs are derived/rebuildable) is
  explicitly a follow-up, not part of this card.

The outbox remains the better eventual home for fan-out effects; nothing
here forecloses adding it — the port seam is the same injection point a
`WELCOME_MAILER`-backed-by-outbox provider would use.

## 7. Operating it

```bash
# Wizard contract (what P1-T9's UI will drive):
GET  /setup/status          → { provisioned, setupTokenRequired }
POST /setup/provision       → ProvisionResult | canon error
     -H 'x-setup-token: …'    (when PROVISIONING_SETUP_TOKEN is set)
     { slug, name, adminEmail, adminDisplayName, region?, planCode? }

# Scriptable path (compose install):
docker compose exec api node dist/provision.js \
  --slug acme --name "Acme Ltd" --email admin@acme.test \
  --display-name "Acme Admin" [--region …] [--plan …] [--setup-token …]
# host-run dev:  pnpm -F @myofficehrm/api provision --slug …

# Recovery: fix the cause, re-run the same call — a `failed` row under
# the attempts cap re-claims on the next provision(); the response is
# the full ledger trace.
```

Exit codes on the CLI: `0` active, `2` in-progress, `1` failed. The
JSON `ProvisionResult.steps` trace *is* the ops diagnostic.
