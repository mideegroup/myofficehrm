# myOfficeHRM — Deployment & Operations

<!--
status: normative
version: 0.14
class: normative
owner: product owner
depends-on: 00 (F3, F6–F8, F13, D4, D8, D19, D23, D24, D27), 03 (catalog schema, §11 RLS/migration rules),
            adr/0007 (placement + isolation tiers), adr/0008 (Accounts),
            adr/0009 (principals), adr/0010 (placement routing),
            12 (procurement assets)
last-updated: 2027-01-01
-->

Deployment topology and the operations layer for all three modes. One
invariant up front:

> **Topology is configuration + ops layer, not code.** A feature that can
> only work on SaaS is a design smell — flag it in review. The three modes
> differ in infrastructure and entitlements, never in schema or code path.

---

## 1. Three Topologies, One Code Path

| | Self-hosted | SaaS | Dedicated |
|---|---|---|---|
| Infra | User's Postgres; docker-compose canonical, Helm later | Managed Postgres cluster(s); one origin — tenant context from the signed tenant token (`adr/0008`), no wildcard subdomain routing | Separate dedicated deployment (isolation is deployment-level, `adr/0007`); catalog holds exactly one tenant |
| Install | First-run wizard → catalog seed + tenant row #1 provisioned (single-tenant deployment, fixed tenant id) | Signup → slug claim → provisioning job → admin accepts invite (creates/links Account) → `select-tenant` | Ops-driven provisioning + residency pinning |
| License | Signed token upload (D4) | Plan flags in catalog | Plan flags + instance PITR |
| Baseline deps | **Postgres only** — no Redis (in-process queue), no S3 (local disk via `StorageProvider`), push relay optional (D8) | Redis/queue + object storage | Same as SaaS, isolated |
| Addressing | Any URL the operator chooses | One origin (e.g. `app.myofficehrm.com`); tenant picked via `select-tenant` (F13); vanity hosts via `TENANT_HOST_MAP` are the exception | Custom domain via `TENANT_HOST_MAP` (must agree with the tenant token), or the dedicated deployment's own origin |

The deployment declares its topology explicitly with
`DEPLOYMENT_TOPOLOGY=selfhosted|saas|dedicated` (default `selfhosted`). The
key is an input to the one code path, not a feature branch: today its only
security effect is the canon SaaS mandate that seeded privileged tenant
roles require MFA even when the tenant-wide `SecurityPolicy.requireMfa` is
false (`07` §1). `TENANT_FIXED_ID`, `TENANT_HOST_MAP`, and
`TENANT_BASE_DOMAIN` remain tenant-resolution sources and MUST NOT be used
as proxies for topology. UUID configuration is case-insensitive:
`TENANT_FIXED_ID` is accepted in either spelling and canonicalized to
PostgreSQL's lowercase output before resolution, auto-selection, and
host/token comparisons.

The self-hosted row is the differentiator — `01`'s "easy to install" means
*one compose file and Postgres*. Every optional dependency is exactly that:
optional, behind a provider interface, degrading cleanly when absent.

**Web tier (`00` §6 D19).** The compose `web` service is more than static
hosting: it terminates the browser's origin and reverse-proxies `/api/*` to
the api — the bundle carries no api URL, and the cookie-authenticated flow
stays same-origin so the api needs no CORS surface at all (the absent CORS
policy is itself a CSRF defence layer). `API_UPSTREAM` selects the proxy
upstream (`http://api:3000` in-compose; the `vite dev` proxy uses the same
variable, default `http://localhost:3000`); api-minted cookie paths are
re-scoped under `/api/` by the proxy so the browser presents them on api
calls. `VITE_API_URL` remains the optional escape hatch — a browser-facing
api base baked into the bundle for direct-call deployments, which require
an api CORS allowlist + cross-site cookies that are deliberately absent
today (deferred until a consumer exists).

**Env semantics (`""` = unset).** The api normalizes empty-string values
of its env keys to absent at boot (`apps/api` `env.schema.ts`
`validateEnv`), so injectors that materialize unset optionals as `""` —
compose map-form `${VAR:-}`, `docker run -e KEY=`, k8s `env: value: ""` —
cannot poison optional config (`TENANT_FIXED_ID=""` crashed the virgin
install's tenant query). The contract for env-file authors and injector
writers: omit unset keys entirely rather than setting them empty — the
canonical compose file uses pass-through list-form `environment:` for
that reason; a literal `KEY=` still yields the documented unset behavior
at the api. (P1-T11)

## 2. Tenant Provisioning

Mechanism is specced in `03` §11 (`INSERT tenants` + tenant-scoped seed +
retryable external side effects — never `CREATE DATABASE`). This doc owns
the **flow**:

- `ProvisioningJob` steps (`03` §2): `insertTenant → seed → entitlement →
  welcome → activate` — resumable, retried, failure-stated. `seed` writes
  the system principal (`SYSTEM_PRINCIPAL_ID`) first, then RBAC, the
  security policy, the Lookup Data vocabulary, and the **invited** admin
  principal — no Account is
  created at provisioning; the admin creates or links their Account at
  invite acceptance (`adr/0008`). `registerStub` is removed.
  Shipped commit boundaries (P1-T5): tenant birth commits on
  `PLATFORM_EXECUTOR` — gate recount + `INSERT tenants` inside one
  transaction under `pg_advisory_xact_lock`. `seed` is a SEPARATE
  resumable step: it crosses to the business schema through
  `TenantSeedRepository`'s `withTenant()` — the only legal
  catalog→business crossing — per `03` §11's rule that transactions
  stay inside one executor and cross-domain writes orchestrate with
  reconciliation, never 2PC. The external side effects (welcome mail,
  entitlement fan-in) are not transactional either — the job table is
  their transaction.
- **Self-hosted**: the setup wizard *is* the provisioning flow — first org =
  tenant #1, a single-tenant deployment with a fixed tenant identifier
  (`adr/0007`). Adding orgs later uses the same path via admin UI.
  The wizard/admin-UI surfaces are the spec target; the shipped entry
  points today are the headless CLI (`node dist/provision.js`) and the
  `/setup/*` API — same ledger, same step order, same resume semantics.
- **SaaS**: slug claim → provision → activate (the slug is the tenant's
  handle and vanity-host key; hosted access is single-origin with
  token-based tenant selection, `adr/0008`). Abandoned-signup cleanup
  policy (unactivated tenants expire).
- **Placement**: new tenants default to `isolation_tier='shared'`,
  `db_cluster_key='default'` (`adr/0010`). Moving a tenant to a dedicated
  cluster (export → import → flip key → verify) is deferred tooling;
  until per-cluster migration iteration lands the runtime refuses
  non-`default` keys.
- **Membership index sync** (replaces IdentityStub sync): invite
  acceptance writes the `TenantMembership` row; principal status changes
  update its mirror; anonymisation removes it. A reconciliation job
  rebuilds the index from principals — it is derived, never authoritative
  (`00` F7); `select-tenant` always re-verifies the business principal.
- **Deletion**: `active → suspended → deleting → (export offered) → gone`.
  Suspension blocks tenant entry (`select-tenant` and tenant-token
  resolution both require `active`) but preserves data — **never delete on
  suspend.** Deletion removes the tenant's scoped business rows (after
  export window) with `ON DELETE CASCADE` discipline + crypto-shred of the
  tenant DEK, and removes the tenant's catalog rows (memberships,
  entitlements, ledger). Accounts survive — they belong to people, not
  tenants.

### SaaS addressing ops
Hosted tier = **one origin** (`adr/0008`): login, tenant picker, and app
share it; the tenant context comes from the signed tenant token minted by
`select-tenant`, so no per-tenant subdomain or wildcard cert is required.
Vanity hosts / custom domains map via `TENANT_HOST_MAP` + cert
provisioning (dedicated tier first); when a vanity host and a tenant
token both resolve, they must agree. Because that agreement is enforced on
every tenant request, host-resolved origins also bind the picker and
`select-tenant` to their own tenant; the neutral hosted origin is where a
member may choose among all tenants.

## 3. Migrations on the Shared Schema — the section that needs the most care

- Catalog and business schemas each migrate **once per deployment** on the
  shared schema (`03` §11). There is no fan-out and no per-tenant
  `schemaVersion` — one migration touches all tenants.
- **Instance-wide blast radius (normative):** a single migration applies
  to every tenant's rows at once, and rolling/canary deploys may run
  version-N and version-N−1 code against the same shared schema —
  therefore business-schema migrations MUST be backward-compatible:
  expand-contract (add → migrate → drop across two releases). A breaking
  business-schema migration is a defect, not a trade-off.
- **Bounded pre-first-release Lookup Data exception (owner-approved,
  D27):** exactly the Lookup Data adoption migrations
  `0040_business_employees.sql`, `0042_business_employments.sql`,
  `0049_business_emergency_contacts.sql`,
  `0050_business_employee_dependants.sql`, and
  `0072_business_custom_field_definitions.sql` may be rewritten in place
  to their final fresh-database shapes before the first tagged release.
  Migration numbers do not change; lookup tables land later in the
  sequence and consumer FK constraints are added only after those tables
  exist. This is a dependency-order constraint, not an expand-contract
  shim. There is no backfill, dual-write, legacy column, legacy reader,
  or legacy write acceptance. Disposable development/test databases must
  be reset because edited migration checksums no longer match their
  ledgers; compatibility probes covering the old free-text shapes are
  updated or retired honestly, and meaningful N/N−1 compatibility resumes
  from the first tagged baseline.
- **SaaS ordering**: expand step → rolling deploy → contract step next
  release; failed applies roll back in-transaction and pause the deploy
  (blast-radius control). Runbook owner reviews before resume.
- **Self-hosted**: upgrade command migrates catalog + business schemas
  before serving the new version; the operator runbook documents "apply
  failed mid-upgrade — what now" (job state, re-run, rollback boundary).
- **How far behind can an instance be?** Any distance — the runner catches
  up sequentially through every intermediate migration; no version
  skipping.
- **Applied-migration immutability becomes absolute at the first tagged
  release:** the pre-release consolidation/renumbering landing with the
  `rowversion` schema convention is the final sanctioned renumber, and
  the Lookup Data exception above rewrites content without renumbering;
  after the first tagged release, applied migration bytes are immutable
  without exception.

## 4. Metering & Entitlement Ops

- **`UsageRecord` pipeline** (`03` §2, §13 delivers this): business-DB outbox
  events → catalog-side aggregator → `UsageRecord` rows (active
  employees/period, storage bytes, admin users). This is the PEPM billing
  feed (`12` §5).
- **Paid-tier trigger is dual** (`adr/0007`): the first paying customer of
  any kind **or** a scale threshold (N tenants / X GB) — whichever fires
  first — gates the managed paid-tier ops investment.
- **Billing**: metering feeds a `BillingProvider` (`06` §5 —
  Stripe/Paddle-class: subscriptions, invoicing, payment, dunning).
  Invoicing is never built in-app.
- **Self-hosted purchase flow**: purchase → license token issuance →
  upload → entitlement (D4). The issuance service is vendor-side ops.
- **Self-hosted license**: token upload → offline signature verify →
  optional phone-home refresh → **30-day grace, never hard-fail** (D4).
- **Entitlement snapshot** cached in `TenantSetting` — request-time checks
  never touch catalog (`03` §8).
- **SaaS fair-use**: per-tenant rate limits and storage quotas at the edge —
  noisy-neighbor control is an ops requirement, not a feature.

## 5. Lifecycle, Backups & Data Portability

- Backups and PITR are **deployment/instance-level** — the shared database
  backs up and restores as one (`adr/0007` recorded that managed PITR is
  instance-scoped anyway):
  - *Self-hosted*: documented `pg_dump` runbook + recommended cron.
  - *SaaS*: scheduled instance dumps + WAL archiving.
  - *Dedicated*: per-deployment PITR + residency pinning (`12` §8 promises
    it — this doc delivers the mechanics).
- **Backup verification is mandatory** — scheduled restore drills on a
  sample of deployments; an untested backup is a hope, not a backup.
- **RPO/RTO targets (provisional, state numbers not adjectives)**:
  SaaS — RPO ≤ 15 min (WAL), RTO ≤ 4 h; Dedicated — RPO ≤ 5 min (PITR), RTO
  ≤ 2 h; Self-hosted — documented guidance, operator-owned.
- **Tenant export**: full-org bundle = **scoped row export** — filtered
  `COPY`/query export of the tenant's rows (never `pg_dump`, which is
  whole-database) + file objects + manifest with versions — produced on
  request and automatically before deletion; this is also the GDPR
  org-erasure and churned-customer offboarding artifact.
  - *Shipped shape (P2-T14):* one JSON bundle — `formatVersion`, the
    table list with per-table row counts, `dek1.`-sealed columns
    **decrypted under the tenant DEK** (the export is the subject's
    data in usable form — sealing it would make it useless), file
    bytes base64 + sha256, and the migration-ledger position the
    export was taken at. Per-subject export is the same machinery
    scoped to one employee (`03` §11's table set + linked-user rows).
    Exports never contain credentials — password hashes, TOTP secrets,
    recovery codes, and platform sessions belong to the catalog Account
    (`adr/0008`).
- **Tenant delete/erasure**: scoped row delete with `ON DELETE CASCADE`
  discipline + crypto-shred of the tenant DEK (`03` §9/§11) — a recorded
  capability regression vs drop-database.
  - *Credential rule (decided P2-T14):* scoped erasure is an
    **owner/migration-tier operation** — `app_runtime` holds no DELETE
    on the append-only set (`audit_logs`/`lifecycle_events`/
    `compensation_records`; the grants exist precisely so runtime
    can't rewrite history) and plaintext subject PII sits in
    `compensation_records`. The operator path runs on the migration/
    admin DSN (`--dsn` → `ERASURE_DATABASE_URL` →
    `MIGRATION_DATABASE_URL` → repo `.env`; **never** exported to the
    api's standing env — `adr/0007` cond 3), pins
    `app.current_tenant_id` inside the transaction (RLS + FORCE apply
    to the owner too) AND filters `tenant_id` explicitly as
    belt-and-suspenders. The append-only posture is **tiered, never
    weakened** — don't relax a grant to make erasure convenient;
    elevate the operator path.
  - *Terminal state:* `tenants.status='deleting'` +
    `deleted_at` tombstone (the lifecycle CHECK admits no `'deleted'`
    status; the tombstone releases the slug via the partial unique).
    Export-before-delete is the default — `erase tenant` produces the
    artifact first; `--skip-export` is an explicit acknowledgement,
    never the implicit path.
  - *Operator surface:* `apps/api/src/erase.ts` (the `invite.ts`
    sibling — AppModule context, no HTTP) — `erase export
    --tenant <slug> [--employee <id>]` / `erase subject
    --tenant <slug> --employee <id> --confirm <employee-id>` /
    `erase tenant --tenant <slug> --confirm <slug> [--skip-export]
    [--id <tenant-uuid>]`; in-image: `docker compose exec api node
    dist/erase.js export --tenant <slug> --out /tmp` — the image runs
    as `node`, `/app` is unwritable, so in-image runs ALWAYS pass
    `--out` at a writable path (`/tmp`, or a mounted export volume —
    the artifact is credential-bearing, collect it out-of-band).
    `--confirm` re-types the destruction target: the employee id for
    `subject`, the resolved slug for `tenant`; `--id` binds a
    specific tenants row when a tombstone released the slug and a
    replacement claimed it. Stdout-only JSON report — the export
    artifact's path is printed, never its contents.
  - *Principal anonymisation (`adr/0009`):* subject erasure anonymises
    the linked `users` principal (`status='revoked'`, `platform_user_id
    = NULL`, PII scrubbed) instead of deleting it — actor FKs stay valid
    — and removes the `TenantMembership` row. The person's Account and
    their other tenants are untouched. Tenant teardown deletes principals
    last (their self-FKs are `NO ACTION`).
  - *Account erasure (`adr/0008`, operator path — spec target):* allowed
    only when the Account has no non-revoked memberships (or after each
    tenant anonymises the principal); deletes the Account and its
    CASCADE children; recorded in `PlatformAuditLog`.
- Upgrade runbooks + SaaS maintenance-window policy.

## 6. Observability & Compliance Ops

- **Health**: app + database connectivity; alerting on provisioning
  failures, failed migration applies, metering-pipeline lag, backup
  failures, restore-drill failures.
- **Drift/posture audit** (`adr/0007` condition 5) — two shipped lanes,
  one mechanism (`inspectPosture` + `diffPosture` against the reviewed
  `policy-coverage.json` baseline; the surface is `pg_policies`/
  `pg_class.relrowsecurity`/`relforcerowsecurity`, table grants, and
  column-level `attacl` grants):
  - **Live telemetry (cond 5's intent):** the `consistency.check` sweep
    job runs the api-side `PostureAuditService` daily inside every
    deployment, inspecting the LIVE schema under `app_runtime` (the
    posture catalogs are world-readable — the runtime role sees the
    same posture the migration-role CLI does) and surfacing findings
    through the job contract (`last_error` + `failed` on the
    `scheduled_jobs` row — the canary: `ensureSweepJob` resurrects a
    dead row, so the audit cannot be silenced by cancelling it). The
    inspection is **deployment-scoped** — it reads the whole
    `business` schema's posture, not one tenant's rows; per-tenant
    scheduling is the sweep registry's mechanism, not the audit's
    scope. This IS the live-deployment drift telemetry cond 5 asked
    for — a manual grant or policy drop on an installed deployment is
    a next-day `consistency.check` failure.
  - **CI baseline guard:** `.github/workflows/drift-audit.yml` runs
    `pnpm -F @myofficehrm/db-business migrate drift` weekly against a
    fresh per-run Postgres service container — a red run IS the alert
    for the reviewed baseline drifting between builds; manual
    `workflow_dispatch` remains the post-incident re-run path; runbook:
    `docs/architecture/drift-audit.md` (P1-T11).
  - employee-core §11's **data assertions** (row-level consistency
    findings) ride the same `consistency.check` consumer — carried
    into P3-T6's acceptance.
- **`PlatformAuditLog`** (`03` §2) covers all operator actions — provisioning,
  entitlement changes, suspensions, support access — **plus the DEK
  lifecycle and erasure ops (P2-T14):** `tenant.dek.ensure|shred|rewrap`
  (wired into `TenantDekService` via the `DEK_AUDIT` port →
  `CatalogDekAudit`) and `tenant.erase.export|subject|tenant` (the
  `erase.ts` operator path) — crypto-shred and erasure are never
  silent.
- **Support/break-glass access** (F7 consequence, `adr/0009`): platform
  staff have no standing access in tenant scopes. Operator authority is a
  `platform_operator_grants` row on the operator's own Account (`support`
  role). Break-glass creates (or re-enables) that operator's **own**
  `support` principal in the tenant (`user_type='support'`,
  `platform_user_id` = the operator's Account, `is_visible=false`),
  time-boxed and `disabled` outside the window — never a shared support
  identity. Every access is logged to `PlatformAuditLog`, every tenant
  write is stamped with the support principal (visible in tenant audit),
  and the tenant admin sees it. No silent access. (The break-glass flow
  itself remains a spec target.)
- **Secrets**: catalog credentials, license signing keys, relay keys live in
  a secrets store (env vars for self-host minimum; KMS/vault for SaaS).
- **Compliance assets** (`12` §8 — operational owners here):
  SOC2 Type I → II after first design partners · SBOM + signed releases in CI
  from Phase 0 · disclosure policy per `10` SECURITY.md · pentest before
  first enterprise RFP.
- **SaaS launch gate — commercial documents**: MSA, order form, DPA, ToS,
  license purchase agreement — required before the hosted tier takes money,
  not after (`12` §8).

## 7. Demo Ops (vendor-run demo environment)

A single self-hosted deployment on the marketing site — real architecture,
fictional data (§10 `08` data policy), one tenant (org) shared by all
visitors.
This section is **ops, not product**: nothing below creates product code
paths.

- **Mode**: shared demo org — *not* per-visitor sandbox provisioning
  (real provisioning per visitor on minimal infra is a capacity risk).
- **Visitor persona**: visitor signup creates `Department(Demo-N)` +
  `User` with dept-scoped role (`UserRole.scopeDepartmentId`, `03` §9) +
  ~5 seeded employees in that dept — real mechanism, honest containment
  (limits mangling, not confidentiality). Manager persona, not admin.
- **Config surfaces read-only**: forms/themes/dashboards/workflows are
  tenant-global — visitors view pre-configured admin surfaces; the builder
  UIs are shown via marketing screenshots/video, not live write access.
- **Provisioning path**: admin-script-over-API only — marketing site →
  service token → existing admin APIs (create dept/user/seed). **No
  `DEMO_MODE` flag in product code** — a flag is a leak; a script can't be.
- **Signup surface** (mandatory controls): captcha/honeypot + rate limit +
  email verification — an open account-creation path on a public demo is an
  abuse magnet.
- **Nightly reset**: scheduled job re-seeds the tenant's business rows +
  demo seed.
  **Reset scope: data resets, visitor Users + depts are preserved** —
  re-registration friction kills repeat visits. A visitor's dept-level mess
  self-heals nightly regardless.
- **Outbound email**: in-app notifications only — transactional mail from
  free-tier IPs to arbitrary visitor addresses risks domain deliverability.
- **Aggregate surfaces**: company-wide dashboards may show other visitors'
  depts — accepted ("looks like a real org" with fake data is a feature).
- **Infra**: minimal host (e.g. Oracle ARM free tier) + **plan B: cheap VPS
  ($5-10/mo) documented** — a dead demo is worse than no demo; free-tier
  capacity is reclaimable. CI MUST build multi-arch images
  (`linux/amd64,linux/arm64`) — the Drizzle data path (`adr/0003`) ships
  no native engine binaries, so nothing ORM-side blocks multi-arch.
- **Bonus**: the demo URL is the mobile app's pairing target — "install the
  app, point it at demo.*" closes the mobile demo story for free (`16`).
- **Marketing value**: "this demo runs our docker-compose on a minimal VM"
  is the self-hosted proof-of-story (`12` §6 SMB-land motion).

## 8. Deferred

- Helm charts / K8s operators (community will want them; not V1)
- Cross-region active-active (dedicated tier handles residency via pinning)
- Self-hosted clustered HA (documented as "single instance + backups")
