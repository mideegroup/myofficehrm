import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { SYSTEM_PRINCIPAL_ID } from "./seed.js";
import { importJobs, scheduledJobs } from "./schema.js";

/**
 * Job-side queries — spec 03 §8 (P2-T9): `scheduled_jobs` is the
 * tenant-scoped queue the runner claims; `import_jobs` is the §7 CSV
 * staging. Everything is `tx`-parameterized — the caller's tx sets the
 * tenant context (adr/0004/0007 cond 11: the payload's tenant_id is the
 * job's only tenant pointer).
 */

export type ScheduledJobRow = typeof scheduledJobs.$inferSelect;
export type ImportJobRow = typeof importJobs.$inferSelect;
export type ScheduledJobStatus =
  "pending" | "running" | "done" | "failed" | "cancelled";
export type ImportJobStatus =
  "staged" | "validating" | "importing" | "done" | "failed";

// ── scheduled_jobs ───────────────────────────────────────────────────

export interface InsertScheduledJobInput {
  type: string;
  runAt?: Date;
  cronExpr?: string | null;
  payload: Record<string, unknown>;

  createdBy?: string | null | undefined;
}

export async function insertScheduledJob(
  tx: BusinessTx,
  tenantId: string,
  input: InsertScheduledJobInput,
): Promise<ScheduledJobRow> {
  const rows = await tx
    .insert(scheduledJobs)
    .values({
      tenantId,
      type: input.type,
      runAt: input.runAt ?? null,
      cronExpr: input.cronExpr ?? null,
      payload: input.payload,
      status: "pending",
      createdBy: input.createdBy ?? SYSTEM_PRINCIPAL_ID,
    })
    .returning();
  const row = rows[0];
  if (row === undefined) {
    throw new Error("scheduled_jobs insert returned no row");
  }
  return row;
}

export async function listScheduledJobsByType(
  tx: BusinessTx,
  type: string,
): Promise<ScheduledJobRow[]> {
  return tx
    .select()
    .from(scheduledJobs)
    .where(eq(scheduledJobs.type, type))
    .orderBy(asc(scheduledJobs.createdAt));
}

export async function findScheduledJobById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<ScheduledJobRow | undefined> {
  const q = tx
    .select()
    .from(scheduledJobs)
    .where(eq(scheduledJobs.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/**
 * The claim: due pending rows, schedule-ordered, FOR UPDATE SKIP
 * LOCKED → status='running' + locked_at, committed in the caller's tx.
 * SKIP LOCKED is the multi-replica safety: a second api claiming
 * concurrently skips in-flight rows rather than double-running them.
 */
export async function claimDueJobs(
  tx: BusinessTx,
  now: Date,
  limit: number,
): Promise<ScheduledJobRow[]> {
  const due = tx
    .select({ id: scheduledJobs.id })
    .from(scheduledJobs)
    .where(
      and(
        eq(scheduledJobs.status, "pending"),
        or(isNull(scheduledJobs.runAt), lte(scheduledJobs.runAt, now)),
      ),
    )
    // Unscheduled (run_at NULL) jobs claim FIRST — Postgres' nulls-
    // last default would queue immediate work behind dated rows.
    .orderBy(
      sql`${scheduledJobs.runAt} ASC NULLS FIRST`,
      asc(scheduledJobs.createdAt),
    )
    .limit(limit)
    .for("update", { skipLocked: true })
    .$dynamic();
  return tx
    .update(scheduledJobs)
    .set({
      rowversion: sql`${scheduledJobs.rowversion} + 1`,
      status: "running",
      lockedAt: now,
      lastError: null,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: now,
    })
    .where(inArray(scheduledJobs.id, due))
    .returning();
}

/** Stale-claim reclamation — a runner that claimed then died leaves
 *  `running` rows with an old `locked_at`; they're returned to pending
 *  (attempts+1, the failure recorded) so the work isn't lost. */
export async function reclaimStaleJobs(
  tx: BusinessTx,
  staleBefore: Date,
): Promise<ScheduledJobRow[]> {
  return tx
    .update(scheduledJobs)
    .set({
      rowversion: sql`${scheduledJobs.rowversion} + 1`,
      status: "pending",
      attempts: sql`${scheduledJobs.attempts} + 1`,
      lastError: "runner lost the claim",
      lockedAt: null,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(scheduledJobs.status, "running"),
        lt(scheduledJobs.lockedAt, staleBefore),
      ),
    )
    .returning();
}

/** The ownership fence: the claim's `locked_at` is the generation
 *  token — the handler's tx commits at claim time, so every follow-up
 *  write (heartbeat/complete/fail) must still see `status='running'`
 *  under the locked_at THIS run last wrote. A stale-reclaim or a
 *  competing claim rewrote it → the fence no-ops (the new owner
 *  decides the row's fate). `IS NOT DISTINCT FROM` so a NULL
 *  generation still fences correctly. */
const claimFence = (id: string, generation: Date | null) =>
  and(
    eq(scheduledJobs.id, id),
    eq(scheduledJobs.status, "running"),
    sql`${scheduledJobs.lockedAt} IS NOT DISTINCT FROM ${generation}`,
  );

/** Heartbeat — a long-running handler's only permitted write outside
 *  its own tx: a tiny `locked_at` touch so the stale reclaimer knows
 *  the runner is alive. Fenced on the current generation — the touch
 *  itself IS the new generation (each heartbeat advances it). Returns
 *  whether the write landed. */
export async function touchJobHeartbeat(
  tx: BusinessTx,
  id: string,
  at: Date,
  generation: Date | null,
): Promise<boolean> {
  const rows = await tx
    .update(scheduledJobs)
    .set({
      rowversion: sql`${scheduledJobs.rowversion} + 1`,
      lockedAt: at,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: at,
    })
    .where(claimFence(id, generation))
    .returning({ id: scheduledJobs.id });
  return rows.length > 0;
}

/** One-shot completion (no recurrence): status='done' + last_run_at.
 *  `generation` fences on the caller's claim when given; omit for an
 *  unconditional bookkeeping write. */
export async function completeJob(
  tx: BusinessTx,
  id: string,
  at: Date,
  generation?: Date | null,
): Promise<boolean> {
  const rows = await tx
    .update(scheduledJobs)
    .set({
      rowversion: sql`${scheduledJobs.rowversion} + 1`,
      status: "done",
      lastRunAt: at,
      lockedAt: null,
      lastError: null,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: at,
    })
    .where(
      generation === undefined
        ? eq(scheduledJobs.id, id)
        : claimFence(id, generation),
    )
    .returning({ id: scheduledJobs.id });
  return rows.length > 0;
}

/** Recurring completion — an interval job returns to 'pending' with the
 *  next `run_at` recomputed from `payload.intervalSeconds`. Fenced
 *  when `generation` is given. */
export async function rescheduleJob(
  tx: BusinessTx,
  id: string,
  nextRunAt: Date,
  at: Date,
  generation?: Date | null,
): Promise<boolean> {
  const rows = await tx
    .update(scheduledJobs)
    .set({
      rowversion: sql`${scheduledJobs.rowversion} + 1`,
      status: "pending",
      runAt: nextRunAt,
      lastRunAt: at,
      lockedAt: null,
      lastError: null,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: at,
    })
    .where(
      generation === undefined
        ? eq(scheduledJobs.id, id)
        : claimFence(id, generation),
    )
    .returning({ id: scheduledJobs.id });
  return rows.length > 0;
}

/** Handler failure — attempts+1 and either a backoff reschedule or
 *  terminal 'failed' at the runner's cap. `last_error` is the
 *  consistency-check/drift finding channel too (§11). `generation`
 *  fences the write when given (the runner's post-handler path);
 *  callers writing an unconditional terminal mark (the cond-11
 *  refusal, spec bookkeeping) omit it. */
export async function failJobAttempt(
  tx: BusinessTx,
  id: string,
  error: string,
  nextRunAt: Date | null,
  generation?: Date | null,
): Promise<boolean> {
  const rows = await tx
    .update(scheduledJobs)
    .set({
      rowversion: sql`${scheduledJobs.rowversion} + 1`,
      status: nextRunAt === null ? "failed" : "pending",
      attempts: sql`${scheduledJobs.attempts} + 1`,
      runAt: nextRunAt ?? undefined,
      lockedAt: null,
      lastError: error.slice(0, 4000),
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(
      generation === undefined
        ? eq(scheduledJobs.id, id)
        : claimFence(id, generation),
    )
    .returning({ id: scheduledJobs.id });
  return rows.length > 0;
}

/** Ensure a sweep row exists for a tenant — idempotent AND
 *  self-healing: a row that burned through `JOBS_MAX_ATTEMPTS` lands
 *  `failed`, but a failed sweep is a dead canary (consistency.check
 *  losing its voice is the worst case), so ensure resurrects it to
 *  `pending` with a fresh schedule. `attempts` resets — `last_error`
 *  is deliberately KEPT (the finding history stays truthful; the
 *  next success's `completeJob`/`rescheduleJob` clears it anyway).
 *  Called per-tick so tenants provisioned after the runner boots
 *  acquire their sweep rows without a provisioning touch. */
export async function ensureSweepJob(
  tx: BusinessTx,
  tenantId: string,
  type: string,
  payload: Record<string, unknown>,
  runAt: Date,
): Promise<void> {
  // Two replicas' first ticks can both observe "no row" — a
  // transaction-scoped advisory lock serializes the check+insert so
  // the loser sees the winner's committed row and stays a no-op.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`${tenantId}|${type}`}))`,
  );
  const existing = await tx
    .select({ id: scheduledJobs.id, status: scheduledJobs.status })
    .from(scheduledJobs)
    .where(eq(scheduledJobs.type, type))
    .limit(1);
  const row = existing[0];
  if (row === undefined) {
    await insertScheduledJob(tx, tenantId, { type, payload, runAt });
    return;
  }
  // `cancelled` resurrects the same as `failed` — DELIBERATE (review
  // N10): a sweep is infrastructure, not user work — the runner
  // re-ensures it per tick, so an operator cannot keep one cancelled.
  // Cancelling a sweep is not a supported operator act; if one is ever
  // wanted it needs an off-switch the ensure loop consults (a
  // tenant_settings flag), not a row state the next tick resurrects.
  if (row.status === "failed" || row.status === "cancelled") {
    await tx
      .update(scheduledJobs)
      .set({
        rowversion: sql`${scheduledJobs.rowversion} + 1`,
        status: "pending",
        runAt,
        attempts: 0,
        lockedAt: null,
        updatedBy: SYSTEM_PRINCIPAL_ID,
        updatedAt: new Date(),
      })
      .where(eq(scheduledJobs.id, row.id));
  }
}

// ── import_jobs ──────────────────────────────────────────────────────

export interface InsertImportJobInput {
  fileObjectId: string;
  mapping: Record<string, unknown>;
  actorId: string;

  createdBy?: string | null | undefined;
}

export async function insertImportJob(
  tx: BusinessTx,
  tenantId: string,
  input: InsertImportJobInput,
): Promise<ImportJobRow> {
  const rows = await tx
    .insert(importJobs)
    .values({
      tenantId,
      type: "employees",
      fileObjectId: input.fileObjectId,
      mapping: input.mapping,
      status: "staged",
      actorId: input.actorId,
      createdBy: input.createdBy ?? input.actorId,
    })
    .returning();
  const row = rows[0];
  if (row === undefined) {
    throw new Error("import_jobs insert returned no row");
  }
  return row;
}

export async function findImportJobById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<ImportJobRow | undefined> {
  const q = tx
    .select()
    .from(importJobs)
    .where(eq(importJobs.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function listImportJobs(
  tx: BusinessTx,
  limit = 25,
): Promise<ImportJobRow[]> {
  return tx
    .select()
    .from(importJobs)
    .orderBy(asc(importJobs.createdAt))
    .limit(limit);
}

/** §7.4's single-active check — one import per tenant in
 *  staged|validating|importing (the partial unique is the floor; this
 *  query is the friendly 409 surface). */
export async function findActiveImportJob(
  tx: BusinessTx,
): Promise<ImportJobRow | undefined> {
  const rows = await tx
    .select()
    .from(importJobs)
    .where(inArray(importJobs.status, ["staged", "validating", "importing"]))
    .limit(1);
  return rows[0];
}

export interface UpdateImportJobPatch {
  status?: ImportJobStatus;
  summary?: Record<string, unknown>;
  mapping?: Record<string, unknown>;

  updatedBy?: string | null | undefined;
}

export async function updateImportJob(
  tx: BusinessTx,
  id: string,
  patch: UpdateImportJobPatch,
): Promise<ImportJobRow | undefined> {
  const rows = await tx
    .update(importJobs)
    .set({
      ...patch,
      rowversion: sql`${importJobs.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(importJobs.id, id))
    .returning();
  return rows[0];
}
