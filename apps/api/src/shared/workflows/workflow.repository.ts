import { Inject, Injectable } from "@nestjs/common";

import {
  backfillWorkflowInstancePins,
  backfillWorkflowTaskNode,
  cancelPendingWorkflowTasks,
  completeWorkflowTask,
  ensureBuiltInWorkflowGraph,
  findPendingWorkflowInstanceBySubject,
  findPublishedWorkflowByType,
  findWorkflowDefinitionById,
  findWorkflowNodeById,
  findWorkflowVersionById,
  countWorkflowInstancesByDefinition,
  deleteWorkflowDefinition,
  deleteWorkflowGraphForVersion,
  findWorkflowDefinitionByKey,
  findWorkflowVersionByIdempotencyKey,
  listWorkflowDefinitions,
  listWorkflowTasksPage,
  listWorkflowVersionsByDefinition,
  updateWorkflowDefinition,
  updateWorkflowVersion,
  findWorkflowInstanceById,
  findWorkflowInstanceByIdForUpdate,
  findWorkflowTaskByDecisionKey,
  findWorkflowTaskById,
  findWorkflowTaskWithInstance,
  insertWorkflowDefinition,
  insertWorkflowNode,
  insertWorkflowTransition,
  insertWorkflowVersion,
  insertWorkflowInstance,
  insertWorkflowTask,
  latestWorkflowTaskSequence,
  listLegacyWorkflowInstances,
  listLegacyWorkflowInstanceScanPage,
  listLegacyWorkflowTasks,
  listLegacyWorkflowTaskScanPage,
  listPendingPinnedWorkflowInstancesScanPage,
  listPublishedWorkflowVersionsForScan,
  listWorkflowNodesByVersion,
  listPendingApprovalSlaScanPage,
  listWorkflowTransitionsByVersion,
  loadWorkflowGraphByVersionId,
  listParkedWorkflowTasks,
  listPermissionKeys,
  listPendingWorkflowTasks,
  listPendingWorkflowTasksByAssignee,
  listPendingWorkflowTasksByDirectAuthority,
  listDueWorkflowReminderTasks,
  listDueWorkflowTimeoutTasks,
  listWorkflowInstancesBySubject,
  listWorkflowTasksByInstance,
  stampWorkflowTaskEscalation,
  stampWorkflowTaskReminder,
  stampWorkflowTaskTimeout,
  updateWorkflowInstanceRuntime,
  updateWorkflowInstanceStatus,
  updateWorkflowInstanceTerminal,
  updateWorkflowTaskDecision,
  type BusinessTx,
  type DecideWorkflowTaskPatch,
  type InsertWorkflowDefinitionInput,
  type InsertWorkflowNodeInput,
  type InsertWorkflowTransitionInput,
  type InsertWorkflowVersionInput,
  type InsertWorkflowInstanceInput,
  type InsertWorkflowTaskInput,
  type WorkflowInstanceRow,
  type WorkflowInstanceStatus,
  type WorkflowTaskDecision,
  type WorkflowTaskRow,
  type WorkflowTaskStatus,
  type WorkflowTaskWithInstance,
  type WorkflowDefinitionRow,
  type WorkflowVersionRow,
  type WorkflowNodeRow,
  type WorkflowTransitionRow,
  type WorkflowGraphRows,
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

  /** §8.4's additive direct-authority enumeration — original assignee OR
   *  recorded escalated employee. */
  listPendingWorkflowTasksByDirectAuthority(
    tx: BusinessTx,
    employeeId: string,
  ) {
    return listPendingWorkflowTasksByDirectAuthority(tx, employeeId);
  }

  /** §8.3 claim candidates — index-shaped, small-batch inputs only.
   *  `excludeIds` lets one sweep pass scan past rows that already failed
   *  in THIS run so head-of-line poison cannot starve healthy candidates. */
  listDueWorkflowReminderTasks(
    tx: BusinessTx,
    now: Date,
    limit: number,
    excludeIds?: readonly string[],
  ) {
    return listDueWorkflowReminderTasks(tx, now, limit, excludeIds);
  }

  listDueWorkflowTimeoutTasks(
    tx: BusinessTx,
    now: Date,
    limit: number,
    excludeIds?: readonly string[],
  ) {
    return listDueWorkflowTimeoutTasks(tx, now, limit, excludeIds);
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

  /** §8.3/8.4's once-only SLA stamps — conditional writes beneath the
   *  instance lock, never timestamp-arithmetic dedupe. */
  stampWorkflowTaskReminder(tx: BusinessTx, id: string, remindedAt: Date) {
    return stampWorkflowTaskReminder(tx, id, remindedAt);
  }

  stampWorkflowTaskTimeout(tx: BusinessTx, id: string, timedOutAt: Date) {
    return stampWorkflowTaskTimeout(tx, id, timedOutAt);
  }

  stampWorkflowTaskEscalation(
    tx: BusinessTx,
    id: string,
    patch: {
      escalatedAt: Date;
      escalationTarget: "next-approver" | "delegation";
      escalatedToEmployeeId: string | null;
    },
  ) {
    return stampWorkflowTaskEscalation(tx, id, patch);
  }

  /** §7.1's derivation write — `status` + `completed_at` only. */
  updateWorkflowInstanceStatus(
    tx: BusinessTx,
    id: string,
    patch: { status: WorkflowInstanceStatus; completedAt: Date | null },
    actorId?: string,
  ) {
    return updateWorkflowInstanceStatus(tx, id, patch, actorId);
  }

  /** The cancel cascade — the instance's pending tasks → `cancelled`. */
  cancelPendingWorkflowTasks(
    tx: BusinessTx,
    workflowInstanceId: string,
    actorId?: string,
  ) {
    return cancelPendingWorkflowTasks(tx, workflowInstanceId, actorId);
  }

  ensureBuiltInWorkflowGraph(tx: BusinessTx) {
    return ensureBuiltInWorkflowGraph(tx, this.tenantId());
  }

  listPermissionKeys(tx: BusinessTx) {
    return listPermissionKeys(tx);
  }

  // ── P5 graph/control-plane reads ─────────────────────────────────

  findPublishedWorkflowByType(tx: BusinessTx, type: string) {
    return findPublishedWorkflowByType(tx, type);
  }

  loadWorkflowGraphByVersionId(tx: BusinessTx, workflowVersionId: string) {
    return loadWorkflowGraphByVersionId(tx, workflowVersionId);
  }

  findWorkflowVersionById(tx: BusinessTx, id: string) {
    return findWorkflowVersionById(tx, id);
  }

  findWorkflowNodeById(tx: BusinessTx, id: string) {
    return findWorkflowNodeById(tx, id);
  }

  listWorkflowNodesByVersion(tx: BusinessTx, workflowVersionId: string) {
    return listWorkflowNodesByVersion(tx, workflowVersionId);
  }

  listWorkflowTransitionsByVersion(tx: BusinessTx, workflowVersionId: string) {
    return listWorkflowTransitionsByVersion(tx, workflowVersionId);
  }

  // ── P5 runtime execution writes ──────────────────────────────────

  updateWorkflowInstanceRuntime(
    tx: BusinessTx,
    id: string,
    patch: { currentNodeId?: string | null | undefined; context?: unknown },
  ) {
    return updateWorkflowInstanceRuntime(tx, id, patch);
  }

  updateWorkflowInstanceTerminal(
    tx: BusinessTx,
    id: string,
    patch: {
      status: Exclude<WorkflowInstanceStatus, "pending">;
      completedAt: Date;
      context?: unknown;
    },
  ) {
    return updateWorkflowInstanceTerminal(tx, id, patch);
  }

  // ── Definition administration rows (P5-T5) ────────────────────────

  insertWorkflowDefinition(
    tx: BusinessTx,
    input: InsertWorkflowDefinitionInput,
  ) {
    return insertWorkflowDefinition(tx, this.tenantId(), input);
  }

  findWorkflowDefinitionById(tx: BusinessTx, id: string, forUpdate = false) {
    return findWorkflowDefinitionById(tx, id, forUpdate);
  }

  findWorkflowDefinitionByKey(tx: BusinessTx, key: string, forUpdate = false) {
    return findWorkflowDefinitionByKey(tx, key, forUpdate);
  }

  listWorkflowDefinitions(tx: BusinessTx) {
    return listWorkflowDefinitions(tx);
  }

  updateWorkflowDefinition(
    tx: BusinessTx,
    id: string,
    patch: Record<string, unknown>,
  ) {
    return updateWorkflowDefinition(tx, id, patch);
  }

  deleteWorkflowDefinition(tx: BusinessTx, id: string) {
    return deleteWorkflowDefinition(tx, id);
  }

  insertWorkflowVersion(tx: BusinessTx, input: InsertWorkflowVersionInput) {
    return insertWorkflowVersion(tx, this.tenantId(), input);
  }

  listWorkflowVersionsByDefinition(
    tx: BusinessTx,
    workflowDefinitionId: string,
    forUpdate = false,
  ) {
    return listWorkflowVersionsByDefinition(
      tx,
      workflowDefinitionId,
      forUpdate,
    );
  }

  findWorkflowVersionByIdempotencyKey(tx: BusinessTx, key: string) {
    return findWorkflowVersionByIdempotencyKey(tx, key);
  }

  updateWorkflowVersion(
    tx: BusinessTx,
    id: string,
    patch: Record<string, unknown>,
    expectedStatus?: "draft" | "published" | "superseded",
  ) {
    return updateWorkflowVersion(tx, id, patch, expectedStatus);
  }

  insertWorkflowNode(tx: BusinessTx, input: InsertWorkflowNodeInput) {
    return insertWorkflowNode(tx, this.tenantId(), input);
  }

  insertWorkflowTransition(
    tx: BusinessTx,
    input: InsertWorkflowTransitionInput,
  ) {
    return insertWorkflowTransition(tx, this.tenantId(), input);
  }

  deleteWorkflowGraphForVersion(tx: BusinessTx, workflowVersionId: string) {
    return deleteWorkflowGraphForVersion(tx, workflowVersionId);
  }

  countWorkflowInstancesByDefinition(
    tx: BusinessTx,
    workflowDefinitionId: string,
  ) {
    return countWorkflowInstancesByDefinition(tx, workflowDefinitionId);
  }

  listWorkflowTasksPage(
    tx: BusinessTx,
    query: {
      status?: WorkflowTaskStatus | undefined;
      assigneeEmployeeId?: string | undefined;
      cursor?: string | undefined;
      limit: number;
    },
  ) {
    return listWorkflowTasksPage(tx, query);
  }

  latestWorkflowTaskSequence(tx: BusinessTx, workflowInstanceId: string) {
    return latestWorkflowTaskSequence(tx, workflowInstanceId);
  }

  completeWorkflowTask(
    tx: BusinessTx,
    id: string,
    patch: { completedBy?: string | null | undefined; completedAt: Date },
  ) {
    return completeWorkflowTask(tx, id, patch);
  }

  // ── §7 migration-window scans/writes — temporary, W4-clean removable ─

  listLegacyWorkflowInstances(
    tx: BusinessTx,
    opts?: { limit?: number | undefined },
  ) {
    return listLegacyWorkflowInstances(tx, opts);
  }

  listLegacyWorkflowTasks(
    tx: BusinessTx,
    opts?: { limit?: number | undefined },
  ) {
    return listLegacyWorkflowTasks(tx, opts);
  }

  backfillWorkflowInstancePins(
    tx: BusinessTx,
    id: string,
    patch: {
      workflowDefinitionId: string;
      workflowVersionId: string;
      currentNodeId: string | null;
      context: unknown;
    },
  ) {
    return backfillWorkflowInstancePins(tx, id, patch);
  }

  backfillWorkflowTaskNode(tx: BusinessTx, id: string, workflowNodeId: string) {
    return backfillWorkflowTaskNode(tx, id, workflowNodeId);
  }

  listPendingPinnedWorkflowInstancesScanPage(
    tx: BusinessTx,
    cursor: string | undefined,
    limit: number,
  ) {
    return listPendingPinnedWorkflowInstancesScanPage(tx, cursor, limit);
  }

  listLegacyWorkflowInstanceScanPage(
    tx: BusinessTx,
    cursor: string | undefined,
    limit: number,
  ) {
    return listLegacyWorkflowInstanceScanPage(tx, cursor, limit);
  }

  listLegacyWorkflowTaskScanPage(
    tx: BusinessTx,
    cursor: string | undefined,
    limit: number,
  ) {
    return listLegacyWorkflowTaskScanPage(tx, cursor, limit);
  }

  /** §18 W5's eligible-set page — pending approvals on pending instances
   *  with their pinned node joined, keyset on the id alone (a total order
   *  immune to timestamp-precision round-trips). */
  listPendingApprovalSlaScanPage(
    tx: BusinessTx,
    cursor: string | undefined,
    limit: number,
  ) {
    return listPendingApprovalSlaScanPage(tx, cursor, limit);
  }

  listPublishedWorkflowVersionsForScan(tx: BusinessTx) {
    return listPublishedWorkflowVersionsForScan(tx);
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
  WorkflowDefinitionRow,
  WorkflowVersionRow,
  WorkflowNodeRow,
  WorkflowTransitionRow,
  WorkflowGraphRows,
};
