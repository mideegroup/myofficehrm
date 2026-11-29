import { Inject, Injectable } from "@nestjs/common";

import {
  cancelPendingWorkflowTasks,
  findPendingWorkflowInstanceBySubject,
  findWorkflowInstanceById,
  findWorkflowInstanceByIdForUpdate,
  findWorkflowTaskByDecisionKey,
  findWorkflowTaskById,
  findWorkflowTaskWithInstance,
  insertWorkflowInstance,
  insertWorkflowTask,
  listParkedWorkflowTasks,
  listPendingWorkflowTasks,
  listPendingWorkflowTasksByAssignee,
  listWorkflowInstancesBySubject,
  listWorkflowTasksByInstance,
  updateWorkflowInstanceStatus,
  updateWorkflowTaskDecision,
  type BusinessTx,
  type DecideWorkflowTaskPatch,
  type InsertWorkflowInstanceInput,
  type InsertWorkflowTaskInput,
  type WorkflowInstanceRow,
  type WorkflowInstanceStatus,
  type WorkflowTaskDecision,
  type WorkflowTaskRow,
  type WorkflowTaskStatus,
  type WorkflowTaskWithInstance,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/**
 * Persistence seam for the approval core (P3-T4, leave.md §7) — the
 * `shared/` half of the workflow engine, same shape as
 * `LeaveRepository`: the element matrix bars every domain bucket
 * (`hrm`, `platform`, `payroll`, `studio`) from
 * `@myofficehrm/db-business`, and `hrm → platform` is lint-denied, so
 * the instance/task rows the WHOLE system mints inside its own write
 * transactions live beside the executor.
 *
 * Every method is tx-parameterized — the caller's §8.1-style write
 * spine (subject row + instance mint + outbox + audit) is ONE
 * `withTenant()` transaction; a per-call repository would split it.
 * Vocabulary-free like the query file beneath it: subject→employee
 * resolution is `WorkflowCoreService`'s registry contract, never a
 * join here.
 */
@Injectable()
export class WorkflowRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  /** ONE tenant-scoped transaction — the caller's unit of work. */
  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.executor.withTenant(this.tenantId(), fn);
  }

  // ── §7.2's linear mint ────────────────────────────────────────────

  /** Strict insert — a raced second pending instance on the subject
   *  surfaces 23505 for the caller's domain error. */
  insertWorkflowInstance(tx: BusinessTx, input: InsertWorkflowInstanceInput) {
    return insertWorkflowInstance(tx, this.tenantId(), input);
  }

  insertWorkflowTask(tx: BusinessTx, input: InsertWorkflowTaskInput) {
    return insertWorkflowTask(tx, this.tenantId(), input);
  }

  // ── Instance reads ────────────────────────────────────────────────

  findWorkflowInstanceById(tx: BusinessTx, id: string) {
    return findWorkflowInstanceById(tx, id);
  }

  /** THE decide/cancel serialization point — `FOR UPDATE` on the
   *  instance row (the balance-row precedent): every decision on the
   *  instance's task set queues here. */
  findWorkflowInstanceByIdForUpdate(tx: BusinessTx, id: string) {
    return findWorkflowInstanceByIdForUpdate(tx, id);
  }

  /** §7.1's one-live-process read — the partial unique's lookup side. */
  findPendingWorkflowInstanceBySubject(
    tx: BusinessTx,
    subjectType: string,
    subjectId: string,
  ) {
    return findPendingWorkflowInstanceBySubject(tx, subjectType, subjectId);
  }

  listWorkflowInstancesBySubject(
    tx: BusinessTx,
    subjectType: string,
    subjectId: string,
  ) {
    return listWorkflowInstancesBySubject(tx, subjectType, subjectId);
  }

  // ── Task reads ────────────────────────────────────────────────────

  findWorkflowTaskById(tx: BusinessTx, id: string, forUpdate = false) {
    return findWorkflowTaskById(tx, id, forUpdate);
  }

  /** The instance's task set, sequence-ordered — the §7.1 derivation
   *  read + the inspection route's `+ tasks`. */
  listWorkflowTasksByInstance(tx: BusinessTx, workflowInstanceId: string) {
    return listWorkflowTasksByInstance(tx, workflowInstanceId);
  }

  /** Task + instance join — the subject-ref read the registry
   *  resolvers consume for decide authorization. */
  findWorkflowTaskWithInstance(tx: BusinessTx, taskId: string) {
    return findWorkflowTaskWithInstance(tx, taskId);
  }

  /** §7.3's assignee axis — pending tasks naming this employee. */
  listPendingWorkflowTasksByAssignee(
    tx: BusinessTx,
    assigneeEmployeeId: string,
  ) {
    return listPendingWorkflowTasksByAssignee(tx, assigneeEmployeeId);
  }

  /** §7.3's parked pool — pending NULL-assignee tasks; the caller
   *  intersects each resolved subject employee with the actor's
   *  override bound (existence-disclosure lives in the core). */
  listParkedWorkflowTasks(tx: BusinessTx) {
    return listParkedWorkflowTasks(tx);
  }

  /** §7.3's override enumeration — every pending task on a pending
   *  instance; the core intersects with the actor's override bound
   *  (same disclosure posture as the parked pool read). */
  listPendingWorkflowTasks(tx: BusinessTx) {
    return listPendingWorkflowTasks(tx);
  }

  /** F-LEAVE-3's store read — the decision key's recorded holder. */
  findWorkflowTaskByDecisionKey(
    tx: BusinessTx,
    decisionIdempotencyKey: string,
  ) {
    return findWorkflowTaskByDecisionKey(tx, decisionIdempotencyKey);
  }

  // ── Decision + derivation + cancel writes ─────────────────────────

  /** The decide write — the decision columns only (see the query). */
  updateWorkflowTaskDecision(
    tx: BusinessTx,
    id: string,
    patch: DecideWorkflowTaskPatch,
  ) {
    return updateWorkflowTaskDecision(tx, id, patch);
  }

  /** §7.1's derivation write — `status` + `completed_at` only. */
  updateWorkflowInstanceStatus(
    tx: BusinessTx,
    id: string,
    patch: { status: WorkflowInstanceStatus; completedAt: Date | null },
  ) {
    return updateWorkflowInstanceStatus(tx, id, patch);
  }

  /** The cancel cascade — the instance's pending tasks → `cancelled`. */
  cancelPendingWorkflowTasks(tx: BusinessTx, workflowInstanceId: string) {
    return cancelPendingWorkflowTasks(tx, workflowInstanceId);
  }
}

/**
 * `isUniqueViolation` re-exported here (the `LeaveRepository`
 * precedent) because domain buckets may not reach `db-business` — the
 * core maps the pending-instance and decision-key races to their
 * domain 409s through it.
 */
export { isUniqueViolation } from "@myofficehrm/db-business";

export type {
  BusinessTx,
  DecideWorkflowTaskPatch,
  InsertWorkflowInstanceInput,
  InsertWorkflowTaskInput,
  WorkflowInstanceRow,
  WorkflowInstanceStatus,
  WorkflowTaskDecision,
  WorkflowTaskRow,
  WorkflowTaskStatus,
  WorkflowTaskWithInstance,
};
