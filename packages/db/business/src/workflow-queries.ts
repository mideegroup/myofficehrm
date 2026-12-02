import { and, asc, eq, isNull, type SQL } from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { workflowInstances, workflowTasks } from "./schema.js";

/**
 * leave.md §7 — the minimal approval core (`WorkflowInstance`/
 * `WorkflowTask`), P3-T4. Append-literate helpers on the two P3-T1
 * tables, composed by `shared/workflows/` inside `withTenant()` (RLS
 * scopes every statement).
 *
 * VOCABULARY-FREE BY DESIGN (`06` §1 — the one-approval-abstraction
 * rule): nothing here names a subject domain — `subjectType`/
 * `subjectId` are opaque value refs; subject→employee resolution is
 * the shared core's registry contract, and per-subject lookups (e.g.
 * the leave binding's `leave_requests.employee_id` read) live beside
 * their own tables (`leave-queries.ts`), never here.
 *
 * Postures carried:
 *
 *  • §7.1 — ONE live approval process per subject: the partial
 *    unique `(tenant_id, subject_type, subject_id) WHERE
 *    status='pending'` is the dedupe primitive (the strict-insert leg
 *    surfaces 23505 for the caller's domain error — never a silent
 *    converge). Instance `status` DERIVES from the task set — the
 *    writes below are the only two the derivation ever needs.
 *  • §7.2 — Phase 3 mints exactly ONE task per instance
 *    (`sequence=1, kind='approval'`); the shape carries ordering, the
 *    helpers mint no chains.
 *  • §7.3 — `assignee_employee_id` NULL is the parked state, a valid
 *    pending state; the parked pool is scope-BOUNDED upstream
 *    (existence-disclosure — the helper returns the unbounded set,
 *    the core intersects it with the caller's bound).
 *  • F-LEAVE-3 — `decision_idempotency_key` is a STORE check: the
 *    recorded decision answers a replay, never a re-decide (the 0059
 *    partial-unique precedent).
 *  • §14 — SELECT/INSERT/UPDATE grants only; decision and derivation
 *    writes touch exactly their own columns. `updated_at` bumps on
 *    every write — the row's own mutation marker (the audit row
 *    carries the fact).
 */

export type WorkflowInstanceRow = typeof workflowInstances.$inferSelect;
export type WorkflowTaskRow = typeof workflowTasks.$inferSelect;

export type WorkflowInstanceStatus =
  "pending" | "approved" | "rejected" | "completed" | "cancelled";

export type WorkflowTaskStatus =
  "pending" | "approved" | "rejected" | "completed" | "skipped" | "cancelled";

/** §7.3's decide vocabulary — the two terminal task writes. */
export type WorkflowTaskDecision = "approved" | "rejected";

function where(...clauses: (SQL | undefined)[]): SQL | undefined {
  const present = clauses.filter((c): c is SQL => c !== undefined);
  if (present.length === 0) return undefined;
  return and(...present);
}

// ── Instance + task inserts — the §7.2 linear mint ───────────────────

export interface InsertWorkflowInstanceInput {
  /** §7.1's open `type` vocabulary — the registry's `type` field. */
  type: string;
  subjectType: string;
  subjectId: string;
  /** Value ref → users; NULL = system-minted. */
  requestedBy?: string | null | undefined;
  createdBy?: string | null | undefined;
}

/**
 * The instance mint — plain INSERT (the strict leg): a raced second
 * pending instance on the same subject hits the partial unique and
 * surfaces 23505 for the caller to translate, never converges.
 */
export async function insertWorkflowInstance(
  tx: BusinessTx,
  tenantId: string,
  input: InsertWorkflowInstanceInput,
): Promise<WorkflowInstanceRow> {
  const rows = await tx
    .insert(workflowInstances)
    .values({
      tenantId,
      type: input.type,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      requestedBy: input.requestedBy ?? null,
      createdBy: input.createdBy ?? null,
    })
    .returning();
  const row = rows[0];
  if (row === undefined)
    throw new Error("workflow_instances insert returned no row");
  return row;
}

export interface InsertWorkflowTaskInput {
  workflowInstanceId: string;
  /** §7.2 — Phase 3 mints `sequence=1` only; the column carries the
   *  ordering the Phase-5 chains read. */
  sequence: number;
  /** §7.2 — `'approval'` in Phase 3; open vocabulary, no CHECK. */
  kind: string;
  /** §7.3 — the accountable approver; NULL = parked. */
  assigneeEmployeeId?: string | null | undefined;
  createdBy?: string | null | undefined;
}

export async function insertWorkflowTask(
  tx: BusinessTx,
  tenantId: string,
  input: InsertWorkflowTaskInput,
): Promise<WorkflowTaskRow> {
  const rows = await tx
    .insert(workflowTasks)
    .values({
      tenantId,
      workflowInstanceId: input.workflowInstanceId,
      sequence: input.sequence,
      kind: input.kind,
      assigneeEmployeeId: input.assigneeEmployeeId ?? null,
      createdBy: input.createdBy ?? null,
    })
    .returning();
  const row = rows[0];
  if (row === undefined)
    throw new Error("workflow_tasks insert returned no row");
  return row;
}

// ── Instance reads ───────────────────────────────────────────────────

export async function findWorkflowInstanceById(
  tx: BusinessTx,
  id: string,
): Promise<WorkflowInstanceRow | undefined> {
  const rows = await tx
    .select()
    .from(workflowInstances)
    .where(eq(workflowInstances.id, id))
    .limit(1);
  return rows[0];
}

/**
 * THE decide/cancel serialization point — `SELECT … FOR UPDATE` on
 * the INSTANCE row (the `ensureLeaveBalance` precedent): every
 * decision on any of the instance's tasks queues here, so the §7.1
 * derivation always reads a serialized task set. NO KEY UPDATE is
 * deliberately not used — the derivation write itself updates the
 * row; the lock level must match the write it serializes.
 */
export async function findWorkflowInstanceByIdForUpdate(
  tx: BusinessTx,
  id: string,
): Promise<WorkflowInstanceRow | undefined> {
  const rows = await tx
    .select()
    .from(workflowInstances)
    .where(eq(workflowInstances.id, id))
    .limit(1)
    .for("update");
  return rows[0];
}

/** §7.1's one-live-process read — the partial unique's lookup side:
 *  the pending instance bound to a subject, if one exists. */
export async function findPendingWorkflowInstanceBySubject(
  tx: BusinessTx,
  subjectType: string,
  subjectId: string,
): Promise<WorkflowInstanceRow | undefined> {
  const rows = await tx
    .select()
    .from(workflowInstances)
    .where(
      and(
        eq(workflowInstances.subjectType, subjectType),
        eq(workflowInstances.subjectId, subjectId),
        eq(workflowInstances.status, "pending"),
      ),
    )
    .limit(1);
  return rows[0];
}

/** A subject's whole instance history — terminal instances included
 *  (the partial unique bounds only the live one). */
export async function listWorkflowInstancesBySubject(
  tx: BusinessTx,
  subjectType: string,
  subjectId: string,
): Promise<WorkflowInstanceRow[]> {
  return tx
    .select()
    .from(workflowInstances)
    .where(
      and(
        eq(workflowInstances.subjectType, subjectType),
        eq(workflowInstances.subjectId, subjectId),
      ),
    )
    .orderBy(asc(workflowInstances.createdAt), asc(workflowInstances.id));
}

// ── Task reads ───────────────────────────────────────────────────────

export async function findWorkflowTaskById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<WorkflowTaskRow | undefined> {
  const q = tx
    .select()
    .from(workflowTasks)
    .where(eq(workflowTasks.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** The instance's task set, sequence-ordered — the §7.1 derivation's
 *  read + the inspection route's `+ tasks`. */
export async function listWorkflowTasksByInstance(
  tx: BusinessTx,
  workflowInstanceId: string,
): Promise<WorkflowTaskRow[]> {
  return tx
    .select()
    .from(workflowTasks)
    .where(eq(workflowTasks.workflowInstanceId, workflowInstanceId))
    .orderBy(asc(workflowTasks.sequence), asc(workflowTasks.id));
}

/** A task joined to its instance — the subject-ref read the registry
 *  resolvers consume: `subjectType`/`subjectId`/`requestedBy` for
 *  decide authorization (the override path's subject-employee bound +
 *  the own-record axis), `instance.status` for the derivation. */
export interface WorkflowTaskWithInstance {
  task: WorkflowTaskRow;
  instance: WorkflowInstanceRow;
}

export async function findWorkflowTaskWithInstance(
  tx: BusinessTx,
  taskId: string,
): Promise<WorkflowTaskWithInstance | undefined> {
  const rows = await tx
    .select({ task: workflowTasks, instance: workflowInstances })
    .from(workflowTasks)
    .innerJoin(
      workflowInstances,
      and(
        eq(workflowTasks.tenantId, workflowInstances.tenantId),
        eq(workflowTasks.workflowInstanceId, workflowInstances.id),
      ),
    )
    .where(eq(workflowTasks.id, taskId))
    .limit(1);
  return rows[0];
}

/** §7.3's assignee-axis read — pending tasks naming this employee
 *  (the ESS `/approvals` assignee leg). */
export async function listPendingWorkflowTasksByAssignee(
  tx: BusinessTx,
  assigneeEmployeeId: string,
): Promise<WorkflowTaskWithInstance[]> {
  return tx
    .select({ task: workflowTasks, instance: workflowInstances })
    .from(workflowTasks)
    .innerJoin(
      workflowInstances,
      and(
        eq(workflowTasks.tenantId, workflowInstances.tenantId),
        eq(workflowTasks.workflowInstanceId, workflowInstances.id),
      ),
    )
    .where(
      where(
        eq(workflowTasks.assigneeEmployeeId, assigneeEmployeeId),
        eq(workflowTasks.status, "pending"),
        eq(workflowInstances.status, "pending"),
      ),
    )
    .orderBy(asc(workflowTasks.createdAt), asc(workflowTasks.id));
}

/** §7.3's override-axis enumeration — EVERY pending task on a pending
 *  instance (assigned AND parked), UNBOUNDED at the row layer like
 *  the parked read: the core intersects each row's resolved subject
 *  employee with the actor's `overridePermission` bound — the bound
 *  is the disclosure gate, never the query. Oldest first. */
export async function listPendingWorkflowTasks(
  tx: BusinessTx,
): Promise<WorkflowTaskWithInstance[]> {
  return tx
    .select({ task: workflowTasks, instance: workflowInstances })
    .from(workflowTasks)
    .innerJoin(
      workflowInstances,
      and(
        eq(workflowTasks.tenantId, workflowInstances.tenantId),
        eq(workflowTasks.workflowInstanceId, workflowInstances.id),
      ),
    )
    .where(
      where(
        eq(workflowTasks.status, "pending"),
        eq(workflowInstances.status, "pending"),
      ),
    )
    .orderBy(asc(workflowTasks.createdAt), asc(workflowTasks.id));
}

/** §7.3's parked pool — pending NULL-assignee tasks, UNBOUNDED at the
 *  row layer (the caller intersects each row's resolved subject
 *  employee with the actor's override bound — the pool's
 *  existence-disclosure posture lives in the core, not the query).
 *  Oldest first — the pool's FIFO read. */
export async function listParkedWorkflowTasks(
  tx: BusinessTx,
): Promise<WorkflowTaskWithInstance[]> {
  return tx
    .select({ task: workflowTasks, instance: workflowInstances })
    .from(workflowTasks)
    .innerJoin(
      workflowInstances,
      and(
        eq(workflowTasks.tenantId, workflowInstances.tenantId),
        eq(workflowTasks.workflowInstanceId, workflowInstances.id),
      ),
    )
    .where(
      where(
        isNull(workflowTasks.assigneeEmployeeId),
        eq(workflowTasks.status, "pending"),
        eq(workflowInstances.status, "pending"),
      ),
    )
    .orderBy(asc(workflowTasks.createdAt), asc(workflowTasks.id));
}

/** F-LEAVE-3's store read — the decision key's recorded holder (the
 *  replay/foreign-reuse check: same task+decision → recorded outcome;
 *  any other holder → conflict). */
export async function findWorkflowTaskByDecisionKey(
  tx: BusinessTx,
  decisionIdempotencyKey: string,
): Promise<WorkflowTaskRow | undefined> {
  const rows = await tx
    .select()
    .from(workflowTasks)
    .where(eq(workflowTasks.decisionIdempotencyKey, decisionIdempotencyKey))
    .limit(1);
  return rows[0];
}

// ── Decision + derivation writes — the grant-shaped UPDATEs ─────────

export interface DecideWorkflowTaskPatch {
  status: WorkflowTaskDecision;
  /** The REAL deciding user (delegate decisions keep the actual
   *  actor — §7.3). */
  decidedBy: string;
  decidedAt: Date;
  /** REQUIRED on reject (the CHECK binds it; the service answers
   *  422 first). */
  comment?: string | null | undefined;
  /** F-LEAVE-3 — stored once, at the decision write. */
  decisionIdempotencyKey?: string | null | undefined;
}

/**
 * The decide write — exactly the decision columns (`status`,
 * `decided_by`, `decided_at`, `comment`, `decision_idempotency_key`)
 * + `updated_at`. One-shot by construction: the state check upstream
 * keeps a decided row immutable; a raced second write's overwrite is
 * guarded by the same-tx instance lock.
 */
export async function updateWorkflowTaskDecision(
  tx: BusinessTx,
  id: string,
  patch: DecideWorkflowTaskPatch,
): Promise<WorkflowTaskRow | undefined> {
  const rows = await tx
    .update(workflowTasks)
    .set({
      status: patch.status,
      decidedBy: patch.decidedBy,
      decidedAt: patch.decidedAt,
      comment: patch.comment ?? null,
      decisionIdempotencyKey: patch.decisionIdempotencyKey ?? null,
      updatedAt: new Date(),
    })
    .where(eq(workflowTasks.id, id))
    .returning();
  return rows[0];
}

/** The cancel cascade — pending tasks of the instance → `cancelled`
 *  (decided/skipped rows keep their record; `cancelled` carries no
 *  decision stamp). Returns the rows it moved. */
export async function cancelPendingWorkflowTasks(
  tx: BusinessTx,
  workflowInstanceId: string,
): Promise<WorkflowTaskRow[]> {
  return tx
    .update(workflowTasks)
    .set({ status: "cancelled", updatedAt: new Date() })
    .where(
      and(
        eq(workflowTasks.workflowInstanceId, workflowInstanceId),
        eq(workflowTasks.status, "pending"),
      ),
    )
    .returning();
}

/**
 * The §7.1 derivation write — `status` + `completed_at` ONLY (the
 * CHECK pairs them: pending ⟺ NULL completed). Callers compute the
 * derivation from the task set; this seam expresses exactly the two
 * columns it can move.
 */
export async function updateWorkflowInstanceStatus(
  tx: BusinessTx,
  id: string,
  patch: { status: WorkflowInstanceStatus; completedAt: Date | null },
): Promise<WorkflowInstanceRow | undefined> {
  const rows = await tx
    .update(workflowInstances)
    .set({
      status: patch.status,
      completedAt: patch.completedAt,
      updatedAt: new Date(),
    })
    .where(eq(workflowInstances.id, id))
    .returning();
  return rows[0];
}
