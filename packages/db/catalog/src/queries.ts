import {
  and,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";

import type { PlatformDb, PlatformTx } from "./executor.js";
import {
  entitlements,
  platformAuditLogs,
  provisioningJobs,
  tenantDeks,
  tenantMemberships,
  tenants,
  usageRecords,
  userIdentities,
} from "./schema.js";

/**
 * Catalog query functions — the ONLY place drizzle operators are composed
 * for catalog reads. `catalog/` module code cannot import `drizzle-orm`
 * (the AGENTS.md driver denylist covers it), so queries live here in the
 * driver-layer package and bucket code orchestrates them through the
 * platform executor.
 *
 * Every function accepts the executor's handle (`PlatformDb`) or a
 * transaction (`PlatformTx`) — the caller chooses the scope.
 */
export interface TenantLookup {
  id: string;
  slug: string;
  name: string;
  status: string;
  isolationTier: string;
  dbClusterKey: string;
}

const TENANT_SELECT = {
  id: tenants.id,
  slug: tenants.slug,
  name: tenants.name,
  status: tenants.status,
  isolationTier: tenants.isolationTier,
  dbClusterKey: tenants.dbClusterKey,
} as const;

/** Active-sense tenant read by id — soft-deleted rows never resolve. */
export async function selectTenantById(
  db: PlatformDb | PlatformTx,
  id: string,
): Promise<TenantLookup | undefined> {
  const rows = await db
    .select(TENANT_SELECT)
    .from(tenants)
    .where(and(eq(tenants.id, id), isNull(tenants.deletedAt)))
    .limit(1);
  return rows[0];
}

/** Active-sense tenant read by slug — the SaaS-resolution path (F13). */
export async function selectTenantBySlug(
  db: PlatformDb | PlatformTx,
  slug: string,
): Promise<TenantLookup | undefined> {
  const rows = await db
    .select(TENANT_SELECT)
    .from(tenants)
    .where(and(eq(tenants.slug, slug), isNull(tenants.deletedAt)))
    .limit(1);
  return rows[0];
}

/**
 * Placement the audit-verification operator surface trusts for routing.
 * These reads deliberately include `deleted_at` tombstones: tenant erasure
 * leaves the catalog row in place, and whole-deployment verification still
 * enumerates it. They are NOT tenant-resolution reads — the normal tenant
 * directory remains live-only — and callers must not use them to make a
 * tombstoned tenant addressable by product traffic.
 */
export interface TenantAuditPlacement {
  id: string;
  isolationTier: string;
  dbClusterKey: string;
}

const TENANT_AUDIT_PLACEMENT_SELECT = {
  id: tenants.id,
  isolationTier: tenants.isolationTier,
  dbClusterKey: tenants.dbClusterKey,
} as const;

/** Audit-verification placement read by id — tombstones included on purpose. */
export async function selectTenantAuditPlacement(
  db: PlatformDb | PlatformTx,
  id: string,
): Promise<TenantAuditPlacement | undefined> {
  const rows = await db
    .select(TENANT_AUDIT_PLACEMENT_SELECT)
    .from(tenants)
    .where(eq(tenants.id, id))
    .limit(1);
  return rows[0];
}

/** Whole-deployment audit-verification enumeration — tombstones included. */
export async function listTenantAuditPlacements(
  db: PlatformDb | PlatformTx,
): Promise<TenantAuditPlacement[]> {
  return db.select(TENANT_AUDIT_PLACEMENT_SELECT).from(tenants);
}

export interface InsertTenantInput {
  slug: string;
  name: string;
  status?: string;
  region?: string;
  planCode?: string;
  /**
   * Optional caller-chosen id — required by the fixed-tenant self-host
   * path (P1-T5): the provisioned row's id must equal `TENANT_FIXED_ID`
   * or fixed-mode resolution can never see it (spec 14 §1–2). Omit for
   * generated ids.
   */
  id?: string;
  deletedAt?: Date;
}

/**
 * The `INSERT tenants` primitive (spec 03 §11 — provisioning step 1).
 * Returns the new tenant id. Caller owns status/region/planCode defaults.
 * Postgres `23505` on the partial `tenants_slug_key` index is the
 * concurrent same-slug backstop — callers resolve the winner by slug.
 */
export async function insertTenant(
  db: PlatformDb | PlatformTx,
  input: InsertTenantInput,
): Promise<string> {
  const rows = await db
    .insert(tenants)
    .values({
      ...(input.id === undefined ? {} : { id: input.id }),
      slug: input.slug,
      name: input.name,
      status: input.status ?? "active",
      region: input.region ?? "dev",
      planCode: input.planCode ?? "free",
      ...(input.deletedAt === undefined ? {} : { deletedAt: input.deletedAt }),
    })
    .returning({ id: tenants.id });
  const id = rows[0]?.id;
  if (id === undefined) {
    throw new Error("tenants insert returned no id");
  }
  return id;
}

/**
 * List every tenant row (id + slug + status) — fixture teardown for the
 * P1-T5 integration suite, which sweeps its own slug prefixes in
 * beforeAll so a crashed run's leftovers cannot wedge the first-run gate.
 */
export async function listTenants(
  db: PlatformDb | PlatformTx,
): Promise<Pick<TenantLookup, "id" | "slug" | "status">[]> {
  return db
    .select({ id: tenants.id, slug: tenants.slug, status: tenants.status })
    .from(tenants);
}

/** P2-T9 — the job runner's claim enumeration: live tenants whose
 *  status permits background work (`active` — a suspended/deleting
 *  tenant's jobs wait out the state, they don't run). */
export async function listActiveTenants(
  db: PlatformDb | PlatformTx,
): Promise<TenantLookup[]> {
  return db
    .select(TENANT_SELECT)
    .from(tenants)
    .where(and(eq(tenants.status, "active"), isNull(tenants.deletedAt)));
}

/**
 * Hard delete by slug — the fixture/teardown seam (mirroring the
 * migration runner's `chk-` fixture discipline). Tenant lifecycle ops
 * (suspend/delete flows) are P1-T5 and land as their own functions.
 */
export async function deleteTenantsBySlug(
  db: PlatformDb | PlatformTx,
  slugs: string[],
): Promise<void> {
  if (slugs.length === 0) return;
  await db.delete(tenants).where(inArray(tenants.slug, slugs));
}

/**
 * Session diagnostic: the `app.current_tenant_id` GUC as the connection
 * sees it ("" = unset). The platform executor must ALWAYS report unset —
 * tests and the P1-T3 drift audit assert it stays that way.
 */
export async function currentTenantSetting(
  db: PlatformDb | PlatformTx,
): Promise<string> {
  const rows = await db.execute<{ v: string | null }>(
    sql`SELECT current_setting('app.current_tenant_id', true) AS v`,
  );
  return rows.rows[0]?.v ?? "";
}

// ── Provisioning job ledger (spec 03 §2 ProvisioningJob, §11) ─────────────
//
// The ledger is the transaction boundary for the steps that cannot share
// the tenants INSERT's transaction (spec 14 §2: "the job table is their
// transaction"). One row per (tenant, step) — migration 0015 makes that
// structural so the claim UPDATE below is a compare-and-set on exactly
// one row and `ensureProvisioningLedger` is a safe idempotent retry.

/**
 * Canonical step order — spec 14 §2 / 03 §11. Runner iterates this list.
 * No catalog identity step: the admin stays an INVITED principal with no
 * Account; the membership index row appears at invite acceptance
 * (adr/0008).
 */
export const PROVISIONING_STEPS = [
  "insertTenant",
  "seed",
  "entitlement",
  "welcome",
  "activate",
] as const;
export type ProvisioningStep = (typeof PROVISIONING_STEPS)[number];

export type ProvisioningJobRow = typeof provisioningJobs.$inferSelect;

/**
 * Ensure the step ledger exists beside a tenant row — idempotent
 * (`ON CONFLICT DO NOTHING` on the 0015 unique). Called inside the
 * tenant-create transaction (atomic birth — `insertTenant` lands `done`
 * because the INSERT itself is that step's work) and again on resume so
 * a tenant that predates this card gains its ledger instead of dangling.
 */
export async function ensureProvisioningLedger(
  db: PlatformDb | PlatformTx,
  tenantId: string,
): Promise<void> {
  await db
    .insert(provisioningJobs)
    .values(
      PROVISIONING_STEPS.map((step) => ({
        tenantId,
        step,
        status: step === "insertTenant" ? "done" : "pending",
      })),
    )
    .onConflictDoNothing({
      target: [provisioningJobs.tenantId, provisioningJobs.step],
    });
}

/** Read one step row — the runner re-evaluates after a failed claim. */
export async function selectProvisioningJob(
  db: PlatformDb | PlatformTx,
  tenantId: string,
  step: ProvisioningStep,
): Promise<ProvisioningJobRow | undefined> {
  const rows = await db
    .select()
    .from(provisioningJobs)
    .where(
      and(
        eq(provisioningJobs.tenantId, tenantId),
        eq(provisioningJobs.step, step),
      ),
    )
    .limit(1);
  return rows[0];
}

/** All ledger rows for a tenant — the runner's state + the response trace. */
export async function listProvisioningJobs(
  db: PlatformDb | PlatformTx,
  tenantId: string,
): Promise<ProvisioningJobRow[]> {
  return db
    .select()
    .from(provisioningJobs)
    .where(eq(provisioningJobs.tenantId, tenantId));
}

/**
 * Atomic step claim — the compare-and-set that lets concurrent runners
 * (and a resumer racing a dead owner's stale `running`) converge on one
 * executor. Claimable states:
 *   `pending`                    — never attempted;
 *   `failed`                     — an earlier attempt terminated; a NEW
 *                                  provision() call may retry it;
 *   `running` && updatedAt stale — the owner died mid-step (kill); a
 *                                  fresh `running` row belongs to a live
 *                                  runner and is NOT claimable.
 * `attempts` increments on every claim (run-count, not failure-count);
 * rows at the cap are unclaimable — the runner marks them `failed` and
 * the tenant stays non-`active`.
 */
export async function claimProvisioningJob(
  db: PlatformDb | PlatformTx,
  tenantId: string,
  step: ProvisioningStep,
  staleBefore: Date,
  maxAttempts: number,
): Promise<ProvisioningJobRow | undefined> {
  const rows = await db
    .update(provisioningJobs)
    .set({
      status: "running",
      attempts: sql`${provisioningJobs.attempts} + 1`,
      error: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(provisioningJobs.tenantId, tenantId),
        eq(provisioningJobs.step, step),
        lt(provisioningJobs.attempts, maxAttempts),
        or(
          eq(provisioningJobs.status, "pending"),
          eq(provisioningJobs.status, "failed"),
          and(
            eq(provisioningJobs.status, "running"),
            lt(provisioningJobs.updatedAt, staleBefore),
          ),
        ),
      ),
    )
    .returning();
  return rows[0];
}

/** Step outcome write — its own statement so a kill leaves `running`. */
export async function markProvisioningJobDone(
  db: PlatformDb | PlatformTx,
  tenantId: string,
  step: ProvisioningStep,
): Promise<void> {
  await db
    .update(provisioningJobs)
    .set({ status: "done", error: null, updatedAt: new Date() })
    .where(
      and(
        eq(provisioningJobs.tenantId, tenantId),
        eq(provisioningJobs.step, step),
      ),
    );
}

export async function markProvisioningJobFailed(
  db: PlatformDb | PlatformTx,
  tenantId: string,
  step: ProvisioningStep,
  error: string,
): Promise<void> {
  await db
    .update(provisioningJobs)
    .set({ status: "failed", error, updatedAt: new Date() })
    .where(
      and(
        eq(provisioningJobs.tenantId, tenantId),
        eq(provisioningJobs.step, step),
      ),
    );
}

/** Steps not yet `done` — the activate guard asserts this is 0. */
export async function countUnfinishedProvisioningSteps(
  db: PlatformDb | PlatformTx,
  tenantId: string,
  excludingStep: ProvisioningStep,
): Promise<number> {
  const rows = await db
    .select({ n: count() })
    .from(provisioningJobs)
    .where(
      and(
        eq(provisioningJobs.tenantId, tenantId),
        sql`${provisioningJobs.step} <> ${excludingStep}`,
        sql`${provisioningJobs.status} <> 'done'`,
      ),
    );
  return rows[0]?.n ?? 0;
}

/** Full tenant row for the provisioner (planCode/region feed later steps). */
export interface TenantProvisioningRow {
  id: string;
  slug: string;
  name: string;
  status: string;
  region: string;
  planCode: string;
}

export async function selectTenantForProvisioning(
  db: PlatformDb | PlatformTx,
  id: string,
): Promise<TenantProvisioningRow | undefined> {
  const rows = await db
    .select({
      id: tenants.id,
      slug: tenants.slug,
      name: tenants.name,
      status: tenants.status,
      region: tenants.region,
      planCode: tenants.planCode,
    })
    .from(tenants)
    .where(and(eq(tenants.id, id), isNull(tenants.deletedAt)))
    .limit(1);
  return rows[0];
}

/**
 * Tenants that exist at all (any status — `provisioning` included),
 * optionally excluding the slug a request would converge on. The
 * first-run gate's input: "first-run-only" means the window shuts the
 * moment the first provisioning job is born — not when it reaches
 * `active` — so the count is non-deleted, not active-only.
 */
export async function countNonDeletedTenants(
  db: PlatformDb | PlatformTx,
  excludeSlug?: string,
): Promise<number> {
  const rows = await db
    .select({ n: count() })
    .from(tenants)
    .where(
      and(
        isNull(tenants.deletedAt),
        ...(excludeSlug === undefined ? [] : [ne(tenants.slug, excludeSlug)]),
      ),
    );
  return rows[0]?.n ?? 0;
}

/**
 * The tenant-birth mutex (P1-T5): the first-run gate's count check is a
 * UX pre-check — THIS is the correctness layer. `provision()` wraps
 * gate decision + tenant INSERT in one transaction holding this lock,
 * so a second racer blocks, re-counts after the winner commits, sees the
 * first `provisioning` row, and closes — exactly one tenant is ever born
 * in first-run mode.
 *
 * `pg_advisory_xact_lock`, NOT `pg_advisory_lock`: xact-scoped releases
 * at commit/rollback — a session-scoped advisory lock would leak into
 * the shared `app_runtime` pool (the same reason `withTenant()` sets
 * `app.current_tenant_id` transaction-locally). The signature is
 * `PlatformTx`-only (not the usual `PlatformDb | PlatformTx` union):
 * outside a transaction the lock acquires and releases in the same
 * instant — a silent no-op the type system should not permit. Key
 * follows the migration runner's `hashtextextended` convention.
 */
export async function acquireProvisioningLock(tx: PlatformTx): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('myofficehrm-provisioning', 0))`,
  );
}

/**
 * Final transition — only ever `provisioning → active` (the runner proves
 * all sibling steps `done` in the same transaction before calling). An
 * already-`active` row returns empty: the activate step treats that as
 * its own idempotent no-op.
 */
export async function activateTenant(
  db: PlatformDb | PlatformTx,
  id: string,
): Promise<TenantProvisioningRow | undefined> {
  const rows = await db
    .update(tenants)
    .set({ status: "active", updatedAt: new Date() })
    .where(and(eq(tenants.id, id), eq(tenants.status, "provisioning")))
    .returning({
      id: tenants.id,
      slug: tenants.slug,
      name: tenants.name,
      status: tenants.status,
      region: tenants.region,
      planCode: tenants.planCode,
    });
  return rows[0];
}

// ── Catalog-side provisioning steps (entitlement) ───────────────────────

export type EntitlementRow = typeof entitlements.$inferSelect;

export async function findEntitlementByTenant(
  db: PlatformDb | PlatformTx,
  tenantId: string,
): Promise<EntitlementRow | undefined> {
  const rows = await db
    .select()
    .from(entitlements)
    .where(eq(entitlements.tenantId, tenantId))
    .limit(1);
  return rows[0];
}

/**
 * Provisioning-time entitlement write — the row the P1-T6 resolver reads
 * later. `features` starts empty; plan-code → feature mapping is the
 * resolver's job, not the provisioner's.
 */
export async function insertEntitlement(
  db: PlatformDb | PlatformTx,
  input: { tenantId: string; planCode: string },
): Promise<void> {
  await db.insert(entitlements).values({
    tenantId: input.tenantId,
    planCode: input.planCode,
    features: {},
  });
}

/**
 * Self-hosted license bookkeeping (P1-T6, adr/0005): after a license
 * token verifies and lands in `TenantSetting`, the provision-time
 * catalog row records its `jti`/plan/validity so ops reads stay
 * truthful. The row is upserted — a deployment licensed before its
 * provisioning step ran still gets a record.
 */
export async function updateEntitlementLicense(
  db: PlatformDb | PlatformTx,
  tenantId: string,
  input: {
    licenseTokenId: string;
    planCode: string;
    validUntil: Date | null;
  },
): Promise<void> {
  const updated = await db
    .update(entitlements)
    .set({
      licenseTokenId: input.licenseTokenId,
      planCode: input.planCode,
      validUntil: input.validUntil,
      updatedAt: new Date(),
    })
    .where(eq(entitlements.tenantId, tenantId))
    .returning({ id: entitlements.id });
  if (updated[0] === undefined) {
    await db.insert(entitlements).values({
      tenantId,
      planCode: input.planCode,
      licenseTokenId: input.licenseTokenId,
      validUntil: input.validUntil,
    });
  }
}

/**
 * The catalog `entitlements` row-mutation primitive (P1-T6). **Do not
 * call this from product code** — entitlement mutations write through
 * `EntitlementService.updateCatalogEntitlement`, which refreshes the
 * `TenantSetting` snapshot in the same call (adr/0005: no event bus —
 * a mutation without a refresh is a silent stale snapshot, review
 * blocker). Legitimate direct callers: the service's tx-joining path
 * (`PlatformTx` — a caller's `platform.transaction` that must make the
 * entitlement change atomic with sibling catalog writes), integration
 * specs, and migration/tooling.
 */
export async function updateEntitlement(
  db: PlatformDb | PlatformTx,
  tenantId: string,
  input: {
    features?: Record<string, boolean>;
    validUntil?: Date | null;
    planCode?: string;
  },
): Promise<void> {
  await db
    .update(entitlements)
    .set({
      ...(input.features === undefined ? {} : { features: input.features }),
      ...(input.validUntil === undefined
        ? {}
        : { validUntil: input.validUntil }),
      ...(input.planCode === undefined ? {} : { planCode: input.planCode }),
      updatedAt: new Date(),
    })
    .where(eq(entitlements.tenantId, tenantId));
}

// ── Fixture seams (integration specs only — mirrors deleteTenantsBySlug) ──

/**
 * `pg` unique-violation check — the concurrent same-slug (or fixed-id)
 * loser path. Walks the `cause` chain: drizzle re-throws query failures
 * as its own error with the driver error on `cause` — the `23505` code
 * lives down the chain.
 */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null; depth += 1) {
    if (typeof current !== "object") return false;
    if ((current as { code?: string }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Hard-delete the catalog rows a provisioned tenant owns — fixture
 * teardown for the P1-T5 integration suite (the lifecycle delete flow is
 * a later card; this is the test seam, mirroring `deleteTenantsBySlug`).
 * Order matters: ledger/memberships/identities/entitlements reference
 * `tenants`.
 */
export async function deleteProvisioningFixtureRows(
  db: PlatformDb | PlatformTx,
  tenantIds: string[],
): Promise<void> {
  if (tenantIds.length === 0) return;
  await db
    .delete(provisioningJobs)
    .where(inArray(provisioningJobs.tenantId, tenantIds));
  await db
    .delete(tenantMemberships)
    .where(inArray(tenantMemberships.tenantId, tenantIds));
  await db
    .delete(userIdentities)
    .where(inArray(userIdentities.tenantId, tenantIds));
  await db
    .delete(entitlements)
    .where(inArray(entitlements.tenantId, tenantIds));
  await db
    .delete(usageRecords)
    .where(inArray(usageRecords.tenantId, tenantIds));
  await db.delete(tenants).where(inArray(tenants.id, tenantIds));
}

/**
 * Backdate a ledger row's `updated_at` — the test seam that ages an
 * abandoned `running` claim past the stale threshold without sleeping.
 */
export async function backdateProvisioningJob(
  db: PlatformDb | PlatformTx,
  tenantId: string,
  step: ProvisioningStep,
  ageMs: number,
): Promise<void> {
  await db
    .update(provisioningJobs)
    .set({ updatedAt: new Date(Date.now() - ageMs) })
    .where(
      and(
        eq(provisioningJobs.tenantId, tenantId),
        eq(provisioningJobs.step, step),
      ),
    );
}

// ── Platform audit chain (P1-T7) ────────────────────────────────────────
// The global (non-tenant) hash-chain append primitives. The
// PlatformAuditWriter composes these inside a platform transaction:
// lock the chain, read the head, append the linked row — before the
// audited platform write commits. spec 03 §8.

export type PlatformAuditLogRow = typeof platformAuditLogs.$inferSelect;

/**
 * The chain-head mutex — `pg_advisory_xact_lock`, NOT
 * `pg_advisory_lock`: xact-scoped releases at commit/rollback (a
 * session-scoped lock would leak into the shared `app_runtime` pool —
 * the T5 provisioning lock documents the lesson). One global lock:
 * platform_audit_logs' prev_hash links span the whole table, so every
 * platform append serializes on the same key. `PlatformTx`-only: the
 * lock is a no-op outside a transaction.
 */
export async function acquirePlatformAuditLock(tx: PlatformTx): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended('myofficehrm-audit-platform', 0))`,
  );
}

/** The current chain head — the newest seq-bearing row. */
export async function selectPlatformAuditHead(
  tx: PlatformTx,
): Promise<{ seq: number; hash: string } | undefined> {
  const rows = await tx
    .select({ seq: platformAuditLogs.seq, hash: platformAuditLogs.hash })
    .from(platformAuditLogs)
    .where(isNotNull(platformAuditLogs.seq))
    .orderBy(desc(platformAuditLogs.seq))
    .limit(1);
  const head = rows[0];
  return head === undefined || head.seq === null
    ? undefined
    : { seq: head.seq, hash: head.hash };
}

/**
 * The canonical inet text for hashing — `host($1::inet)` runs the input
 * through Postgres's own canonicalization so the hashed bytes match
 * what a verifier reads back from the stored column. Unparseable input
 * raises: a failed audit append fails the transaction (never a silent
 * skip).
 */
export async function canonicalPlatformInet(
  tx: PlatformTx,
  ip: string,
): Promise<string> {
  const rows = await tx.execute<{ ip: string }>(
    sql`SELECT host(${ip}::inet) AS ip`,
  );
  return rows.rows[0]!.ip;
}

/**
 * The platform chain's `actor_type` vocabulary (migration 0016): the
 * principal vocabulary (`business.users.user_type`) plus `operator`
 * (adr/0009). `user` = an Account acting on itself; `system_job` = a
 * system write (actor id NULL).
 */
export type PlatformAuditActorType =
  "user" | "api_user" | "system_job" | "support" | "operator";

export interface InsertPlatformAuditLogInput {
  /** Writer-supplied — the hash binds it, so it must NOT default. */
  id: string;
  seq: number;
  actorId: string | null;
  actorType: PlatformAuditActorType;
  action: string;
  entityType: string | null;
  entityId: string | null;
  timestamp: Date;
  changedFields: unknown;
  previousValues: unknown;
  newValues: unknown;
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
  prevHash: string | null;
  hash: string;
}

export async function insertPlatformAuditLog(
  tx: PlatformTx,
  input: InsertPlatformAuditLogInput,
): Promise<PlatformAuditLogRow> {
  const rows = await tx
    .insert(platformAuditLogs)
    .values({
      id: input.id,
      seq: input.seq,
      actorId: input.actorId,
      actorType: input.actorType,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      timestamp: input.timestamp,
      changedFields: input.changedFields,
      previousValues: input.previousValues,
      newValues: input.newValues,
      requestId: input.requestId,
      ip: input.ip,
      userAgent: input.userAgent,
      prevHash: input.prevHash,
      hash: input.hash,
    })
    .returning();
  return rows[0]!;
}

/** Every chain row, oldest first — NULL seq (pre-chain rows) sorts last. */
export async function listPlatformAuditLogs(
  db: PlatformDb,
): Promise<PlatformAuditLogRow[]> {
  return db.select().from(platformAuditLogs).orderBy(platformAuditLogs.seq);
}

/**
 * Fixture seams (integration specs only — the updateEntitlement fixture
 * convention). Product code never calls these: they exist so specs can
 * ATTEMPT the mutations the append-only grant posture forbids — as
 * app_runtime both throw insufficient-privilege (42501), which IS the
 * assertion.
 */
export async function attemptPlatformAuditRowUpdate(
  db: PlatformDb | PlatformTx,
  id: string,
  newValues: unknown,
): Promise<void> {
  await db
    .update(platformAuditLogs)
    .set({ newValues })
    .where(eq(platformAuditLogs.id, id));
}

export async function attemptPlatformAuditRowDelete(
  db: PlatformDb | PlatformTx,
  id: string,
): Promise<void> {
  await db.delete(platformAuditLogs).where(eq(platformAuditLogs.id, id));
}

// ── TenantDek (spec 03 §2 — adr/0007 cond 10) ───────────────────────

export type TenantDekRow = typeof tenantDeks.$inferSelect;

/**
 * The tenant's active DEK row for `purpose`, if provisioned. Callers
 * must NOT conjure keys on the read path — a missing row after shred
 * means the ciphertext is dead, which is the cond-12 contract.
 */
export async function findActiveTenantDek(
  db: PlatformDb | PlatformTx,
  tenantId: string,
  purpose: string,
): Promise<TenantDekRow | undefined> {
  const [row] = await db
    .select()
    .from(tenantDeks)
    .where(
      and(
        eq(tenantDeks.tenantId, tenantId),
        eq(tenantDeks.purpose, purpose),
        eq(tenantDeks.status, "active"),
      ),
    );
  return row;
}

/**
 * Every row that may still decrypt for this tenant+purpose — active
 * first, then 'retired' rows so a mid-rotation DEK keeps opening its
 * stragglers until the re-encryption sweep deletes them.
 */
export async function listDecryptableTenantDeks(
  db: PlatformDb | PlatformTx,
  tenantId: string,
  purpose: string,
): Promise<TenantDekRow[]> {
  const rows = await db
    .select()
    .from(tenantDeks)
    .where(
      and(
        eq(tenantDeks.tenantId, tenantId),
        eq(tenantDeks.purpose, purpose),
        inArray(tenantDeks.status, ["active", "retired"]),
      ),
    )
    .orderBy(tenantDeks.createdAt);
  return rows.sort((a, b) =>
    a.status === b.status ? 0 : a.status === "active" ? -1 : 1,
  );
}

/**
 * Claim-insert a wrapped DEK. The partial unique index
 * `tenant_deks_active_key` is the race arbiter: the loser of a
 * concurrent provision gets `undefined` here and re-reads the winner
 * via {@link findActiveTenantDek} — never a second active row.
 */
export async function insertTenantDek(
  db: PlatformDb | PlatformTx,
  input: {
    tenantId: string;
    purpose: string;
    wrappedDek: string;
    kekId: string;
    status?: string;
  },
): Promise<TenantDekRow | undefined> {
  const [row] = await db
    .insert(tenantDeks)
    .values({
      tenantId: input.tenantId,
      purpose: input.purpose,
      wrappedDek: input.wrappedDek,
      kekId: input.kekId,
      status: input.status ?? "active",
    })
    .onConflictDoNothing()
    .returning();
  return row;
}

/**
 * Every DECRYPTABLE DEK row stamped with a DIFFERENT `kekId` — the KEK
 * rotation sweep's worklist (07 §4). 'retired' stragglers are included
 * deliberately: a retired DEK still opens its straggler ciphertext, so
 * excluding it would keep the old KEK alive as a decryption dependency
 * forever (or orphan the stragglers the moment it was dropped).
 * Rotation means `rewrap` under the live KEK then
 * {@link updateTenantDekWrap}.
 */
export async function listTenantDeksForRewrap(
  db: PlatformDb | PlatformTx,
  kekId: string,
): Promise<TenantDekRow[]> {
  return db
    .select()
    .from(tenantDeks)
    .where(
      and(
        inArray(tenantDeks.status, ["active", "retired"]),
        ne(tenantDeks.kekId, kekId),
      ),
    );
}

/**
 * Re-wrap outcome: new wrapped blob + the KEK it was sealed under.
 * `rotatedAt` omitted → stamped now (every real rewrap); an explicit
 * value (incl. `null`) restores a prior stamp — the test-restore path.
 */
export async function updateTenantDekWrap(
  db: PlatformDb | PlatformTx,
  id: string,
  input: { wrappedDek: string; kekId: string; rotatedAt?: Date | null },
): Promise<void> {
  await db
    .update(tenantDeks)
    .set({
      wrappedDek: input.wrappedDek,
      kekId: input.kekId,
      rotatedAt: input.rotatedAt === undefined ? new Date() : input.rotatedAt,
    })
    .where(eq(tenantDeks.id, id));
}

/**
 * Crypto-shred (adr/0007 cond 12 primitive): hard DELETE every DEK row
 * the tenant owns — no tombstone, so no wrapped key material survives
 * anywhere. Returns the deleted count.
 */
export async function deleteTenantDeks(
  db: PlatformDb | PlatformTx,
  tenantId: string,
): Promise<number> {
  const rows = await db
    .delete(tenantDeks)
    .where(eq(tenantDeks.tenantId, tenantId))
    .returning({ id: tenantDeks.id });
  return rows.length;
}
