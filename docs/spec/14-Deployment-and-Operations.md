# myOfficeHRM — Deployment & Operations

<!--
status: normative
version: 0.1
class: normative
owner: product owner
depends-on: 00 (F3, F6–F8, F13, D4, D8), 03 (catalog schema, §11 multi-DB rules),
            12 (procurement assets)
last-updated: 2026-11-19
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
| Infra | User's Postgres; docker-compose canonical, Helm later | Managed Postgres cluster(s); wildcard subdomain routing | Single-tenant hosted instance; catalog holds exactly one tenant |
| Install | First-run wizard → catalog + tenant #1 provisioned | Signup → subdomain claim → provisioning job | Ops-driven provisioning + residency pinning |
| License | Signed token upload (D4) | Plan flags in catalog | Plan flags + per-tenant PITR |
| Baseline deps | **Postgres only** — no Redis (in-process queue), no S3 (local disk via `StorageProvider`), push relay optional (D8) | Redis/queue + object storage | Same as SaaS, isolated |
| Addressing | Any URL the operator chooses | `tenant.myofficehrm.com` (F13) | Custom domain or dedicated subdomain |

The self-hosted row is the differentiator — `01`'s "easy to install" means
*one compose file and Postgres*. Every optional dependency is exactly that:
optional, behind a provider interface, degrading cleanly when absent.

## 2. Tenant Provisioning

Mechanism is specced in `03` §11 (`CREATE DATABASE ... WITH TEMPLATE` +
drift migrations). This doc owns the **flow**:

- `ProvisioningJob` steps (`03` §2): `createDb → migrate → seed →
  registerStub → activate` — resumable, retried, failure-stated. `CREATE
  DATABASE` cannot run in a transaction; the job table is the transaction.
- **Self-hosted**: the setup wizard *is* the provisioning flow — first org =
  tenant #1. Adding orgs later uses the same path via admin UI.
- **SaaS**: subdomain claim → provision → activate. Abandoned-signup cleanup
  policy (unactivated tenants expire).
- **IdentityStub sync**: provisioning writes the stub for the initial admin;
  invite flows write stubs per new user; deletion removes them. Reconciliation
  job rebuilds the index — the stub is derived, never authoritative (`00` F7).
- **Deletion**: `active → suspended → deleting → (export offered) → gone`.
  Suspension blocks auth but preserves data — **never delete on suspend.**
  Deletion drops the tenant DB (after export window) and removes catalog rows.

### SaaS addressing ops
Wildcard `*.myofficehrm.com` TLS cert; subdomain → tenant resolution at the
edge (Tenant.slug → catalog lookup → request-scoped tenant context). Custom
domains map via tenant-level config + cert provisioning (dedicated tier first).

## 3. Migration Fan-Out — the section that needs the most care

- Catalog migrates once; tenant schema fans out via the runner keyed on
  `Tenant.schemaVersion`, per-tenant success/failure tracking, resumable
  (`03` §11).
- **Version-skew rule (normative):** during fan-out, mixed schema versions
  exist across the fleet — therefore tenant migrations MUST be
  backward-compatible: expand-contract (add → migrate → drop across two
  releases). A breaking tenant migration is a defect, not a trade-off.
- **SaaS ordering**: canary cohort → rolling fan-out → automatic pause after
  N failures (blast-radius control). Runbook owner reviews before resume.
- **Self-hosted**: upgrade command migrates catalog + all tenant DBs before
  serving the new version; the operator runbook documents "one tenant DB
  failed — what now" (job state, resume, rollback boundary).
- **How far behind can a tenant DB be?** Any distance — the runner catches
  up sequentially. A long-dormant self-hosted instance upgrades through every
  intermediate migration; no version skipping.

## 4. Metering & Entitlement Ops

- **`UsageRecord` pipeline** (`03` §2, §13 delivers this): tenant-DB outbox
  events → catalog-side aggregator → `UsageRecord` rows (active
  employees/period, storage bytes, admin users). This is the PEPM billing
  feed (`12` §5).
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

- Per-tenant backup is the whole point of DB-per-tenant:
  - *Self-hosted*: documented `pg_dump` runbook + recommended cron.
  - *SaaS*: scheduled per-tenant dumps + WAL archiving.
  - *Dedicated*: per-tenant PITR + residency pinning (`12` §8 promises it —
    this doc delivers the mechanics).
- **Backup verification is mandatory** — scheduled restore drills on a
  sample of tenants; an untested backup is a hope, not a backup.
- **RPO/RTO targets (provisional, state numbers not adjectives)**:
  SaaS — RPO ≤ 15 min (WAL), RTO ≤ 4 h; Dedicated — RPO ≤ 5 min (PITR), RTO
  ≤ 2 h; Self-hosted — documented guidance, operator-owned.
- **Tenant export**: full-org bundle (schema dump + file objects + manifest
  with versions) — produced on request and automatically before deletion;
  this is also the GDPR org-erasure and churned-customer offboarding artifact.
- Upgrade runbooks + SaaS maintenance-window policy.

## 6. Observability & Compliance Ops

- **Health**: app + catalog connectivity + per-tenant-DB connectivity;
  alerting on provisioning failures, migration lag (tenants behind
  `schemaVersion`), metering-pipeline lag, backup failures, restore-drill
  failures.
- **`PlatformAuditLog`** (`03` §2) covers all operator actions — provisioning,
  entitlement changes, suspensions, support access.
- **Support/break-glass access** (F7 consequence): platform staff have no
  credentials in tenant DBs. Support access is either a per-tenant
  time-boxed support account or audited signed tokens — every access logged
  to `PlatformAuditLog` and visible to the tenant admin. No silent access.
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
fictional data (§10 `08` data policy), one tenant DB shared by all visitors.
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
- **Nightly reset**: scheduled job re-provisions the tenant DB + demo seed.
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
