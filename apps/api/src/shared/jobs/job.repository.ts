import { Inject, Injectable } from "@nestjs/common";

import {
  claimDueJobs,
  completeJob,
  ensureSweepJob,
  failJobAttempt,
  findImportJobById,
  findScheduledJobById,
  insertImportJob,
  insertScheduledJob,
  listImportJobs,
  listScheduledJobsByType,
  reclaimStaleJobs,
  rescheduleJob,
  findActiveImportJob,
  touchJobHeartbeat,
  updateImportJob,
  type BusinessTx,
  type ImportJobRow,
  type InsertImportJobInput,
  type InsertScheduledJobInput,
  type ScheduledJobRow,
  type UpdateImportJobPatch,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/**
 * Persistence seam for the job surface (P2-T9, spec 03 §8 + adr/0007
 * cond 11) — `shared/` owns query orchestration beside the executor,
 * same shape as `EmployeeRepository`: `hrm/` never imports
 * `@myofficehrm/db-business`. Every method is tx-parameterized — the
 * caller's tx sets the tenant context, and the runner establishes it
 * via `withTenant(payload.tenant_id)` before any access (cond 11).
 */
@Injectable()
export class JobRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  /** ONE tenant-scoped transaction — the handler's unit of work. */
  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.executor.withTenant(this.tenantId(), fn);
  }

  /** The runner's per-tenant tx — the same `withTenant` the request
   *  path uses, but driven by the job's payload tenant_id (cond 11's
   *  re-establishment, not ambient request context). */
  withTenantTx<T>(tenantId: string, fn: (tx: BusinessTx) => Promise<T>) {
    return this.executor.withTenant(tenantId, fn);
  }

  // ── scheduled_jobs ───────────────────────────────────────────────

  insertScheduledJob(tx: BusinessTx, input: InsertScheduledJobInput) {
    return insertScheduledJob(tx, this.tenantId(), input);
  }
  findScheduledJobById(tx: BusinessTx, id: string, forUpdate = false) {
    return findScheduledJobById(tx, id, forUpdate);
  }
  listScheduledJobsByType(tx: BusinessTx, type: string) {
    return listScheduledJobsByType(tx, type);
  }
  claimDueJobs(tx: BusinessTx, now: Date, limit: number) {
    return claimDueJobs(tx, now, limit);
  }
  reclaimStaleJobs(tx: BusinessTx, staleBefore: Date) {
    return reclaimStaleJobs(tx, staleBefore);
  }
  touchJobHeartbeat(
    tx: BusinessTx,
    id: string,
    at: Date,
    generation: Date | null,
  ) {
    return touchJobHeartbeat(tx, id, at, generation);
  }
  completeJob(tx: BusinessTx, id: string, at: Date, generation?: Date | null) {
    return completeJob(tx, id, at, generation);
  }
  rescheduleJob(
    tx: BusinessTx,
    id: string,
    nextRunAt: Date,
    at: Date,
    generation?: Date | null,
  ) {
    return rescheduleJob(tx, id, nextRunAt, at, generation);
  }
  failJobAttempt(
    tx: BusinessTx,
    id: string,
    error: string,
    nextRunAt: Date | null,
    generation?: Date | null,
  ) {
    return failJobAttempt(tx, id, error, nextRunAt, generation);
  }
  ensureSweepJob(
    tx: BusinessTx,
    type: string,
    payload: Record<string, unknown>,
    runAt: Date,
  ) {
    return ensureSweepJob(tx, this.tenantId(), type, payload, runAt);
  }

  // ── import_jobs ──────────────────────────────────────────────────

  insertImportJob(tx: BusinessTx, input: InsertImportJobInput) {
    return insertImportJob(tx, this.tenantId(), input);
  }
  findImportJobById(tx: BusinessTx, id: string, forUpdate = false) {
    return findImportJobById(tx, id, forUpdate);
  }
  listImportJobs(tx: BusinessTx, limit?: number) {
    return listImportJobs(tx, limit);
  }
  findActiveImportJob(tx: BusinessTx) {
    return findActiveImportJob(tx);
  }
  updateImportJob(tx: BusinessTx, id: string, patch: UpdateImportJobPatch) {
    return updateImportJob(tx, id, patch);
  }
}

export type { ImportJobRow, ScheduledJobRow };
