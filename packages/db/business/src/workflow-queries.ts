import {
  and,
  asc,
  desc,
  eq,
  gt,
  isNotNull,
  isNull,
  lte,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { SEED_LEAVE_REQUEST_WORKFLOW, SYSTEM_PRINCIPAL_ID } from "./seed.js";
import {
  workflowDefinitions,
  workflowInstances,
  workflowNodes,
  workflowTasks,
  workflowTransitions,
  workflowVersions,
} from "./schema.js";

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
 *    recorded decision answers a replay, never a re-decide (the employee_documents idempotency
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
  /** P5 pinned graph identity — required on every N-binary mint; legacy
   * rows may still carry NULL during the §7 convergence window. */
  workflowDefinitionId?: string | null | undefined;
  workflowVersionId?: string | null | undefined;
  currentNodeId?: string | null | undefined;
  context?: unknown;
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
      createdBy: input.createdBy ?? SYSTEM_PRINCIPAL_ID,
      workflowDefinitionId: input.workflowDefinitionId ?? null,
      workflowVersionId: input.workflowVersionId ?? null,
      currentNodeId: input.currentNodeId ?? null,
      context: input.context ?? {},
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
  workflowNodeId?: string | null | undefined;
  title?: string | null | undefined;
  instructions?: string | null | undefined;
  status?: WorkflowTaskStatus | undefined;
  dueAt?: Date | null | undefined;
  reminderDueAt?: Date | null | undefined;
  timeoutDueAt?: Date | null | undefined;
  completedBy?: string | null | undefined;
  completedAt?: Date | null | undefined;
  /** Optional explicit mint timestamp — the graph executor passes the same
   *  instant it uses for SLA derivation so W5 can compare exact timestamps. */
  createdAt?: Date | undefined;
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
      workflowNodeId: input.workflowNodeId ?? null,
      title: input.title ?? null,
      instructions: input.instructions ?? null,
      status: input.status ?? "pending",
      dueAt: input.dueAt ?? null,
      reminderDueAt: input.reminderDueAt ?? null,
      timeoutDueAt: input.timeoutDueAt ?? null,
      completedBy: input.completedBy ?? null,
      completedAt: input.completedAt ?? null,
      createdBy: input.createdBy ?? SYSTEM_PRINCIPAL_ID,
      ...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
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

/** §8.4's additive escalation axis — pending tasks where the employee is
 *  either the original accountable assignee OR the recorded secondary
 *  authority. The original assignee is never rewritten away. */
export async function listPendingWorkflowTasksByDirectAuthority(
  tx: BusinessTx,
  employeeId: string,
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
        or(
          eq(workflowTasks.assigneeEmployeeId, employeeId),
          eq(workflowTasks.escalatedToEmployeeId, employeeId),
        ),
        eq(workflowTasks.status, "pending"),
        eq(workflowInstances.status, "pending"),
      ),
    )
    .orderBy(asc(workflowTasks.createdAt), asc(workflowTasks.id));
}

/** §8.3's reminder claim shape — the partial
 *  `workflow_tasks_tenant_reminder_due_idx` predicate verbatim, oldest due
 *  first. The batch is a claim candidate set only: state is rechecked under
 *  the instance lock before anything fires. */
export async function listDueWorkflowReminderTasks(
  tx: BusinessTx,
  now: Date,
  limit: number,
  excludeIds: readonly string[] = [],
): Promise<WorkflowTaskRow[]> {
  return tx
    .select()
    .from(workflowTasks)
    .where(
      and(
        eq(workflowTasks.kind, "approval"),
        eq(workflowTasks.status, "pending"),
        isNull(workflowTasks.remindedAt),
        lte(workflowTasks.reminderDueAt, now),
        excludeIds.length > 0
          ? notInArray(workflowTasks.id, [...excludeIds])
          : undefined,
      ),
    )
    .orderBy(asc(workflowTasks.reminderDueAt), asc(workflowTasks.id))
    .limit(limit);
}

/** §8.3's timeout claim shape — the partial
 *  `workflow_tasks_tenant_timeout_due_idx` predicate verbatim, oldest due
 *  first. The branch itself still requires the pinned approval node's
 *  `timeout` edge under the instance lock. */
export async function listDueWorkflowTimeoutTasks(
  tx: BusinessTx,
  now: Date,
  limit: number,
  excludeIds: readonly string[] = [],
): Promise<WorkflowTaskRow[]> {
  return tx
    .select()
    .from(workflowTasks)
    .where(
      and(
        eq(workflowTasks.kind, "approval"),
        eq(workflowTasks.status, "pending"),
        isNull(workflowTasks.timedOutAt),
        lte(workflowTasks.timeoutDueAt, now),
        excludeIds.length > 0
          ? notInArray(workflowTasks.id, [...excludeIds])
          : undefined,
      ),
    )
    .orderBy(asc(workflowTasks.timeoutDueAt), asc(workflowTasks.id))
    .limit(limit);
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

  updatedBy?: string | null | undefined;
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
      rowversion: sql`${workflowTasks.rowversion} + 1`,
      status: patch.status,
      decidedBy: patch.decidedBy,
      decidedAt: patch.decidedAt,
      comment: patch.comment ?? null,
      decisionIdempotencyKey: patch.decisionIdempotencyKey ?? null,
      updatedBy: patch.updatedBy ?? patch.decidedBy,
      updatedAt: new Date(),
    })
    .where(eq(workflowTasks.id, id))
    .returning();
  return rows[0];
}

/** §8.3 reminder stamp — conditional on the un-reminded state so a
 *  retried/concurrent claim cannot overwrite the first visit. The instance
 *  lock is still the race boundary; this predicate is the write-side proof. */
export async function stampWorkflowTaskReminder(
  tx: BusinessTx,
  id: string,
  remindedAt: Date,
): Promise<WorkflowTaskRow | undefined> {
  const rows = await tx
    .update(workflowTasks)
    .set({
      rowversion: sql`${workflowTasks.rowversion} + 1`,
      remindedAt,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(and(eq(workflowTasks.id, id), isNull(workflowTasks.remindedAt)))
    .returning();
  return rows[0];
}

/** §8.3 timeout stamp — same once-only write posture as the reminder. */
export async function stampWorkflowTaskTimeout(
  tx: BusinessTx,
  id: string,
  timedOutAt: Date,
): Promise<WorkflowTaskRow | undefined> {
  const rows = await tx
    .update(workflowTasks)
    .set({
      rowversion: sql`${workflowTasks.rowversion} + 1`,
      timedOutAt,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(and(eq(workflowTasks.id, id), isNull(workflowTasks.timedOutAt)))
    .returning();
  return rows[0];
}

/** §8.4 escalation stamp — one escalation per task. `escalatedToEmployeeId`
 *  is nullable because an unresolved escalation is deliberately parked
 *  rather than rewritten or silently dropped. */
export async function stampWorkflowTaskEscalation(
  tx: BusinessTx,
  id: string,
  patch: {
    escalatedAt: Date;
    escalationTarget: "next-approver" | "delegation";
    escalatedToEmployeeId: string | null;
  },
): Promise<WorkflowTaskRow | undefined> {
  const rows = await tx
    .update(workflowTasks)
    .set({
      rowversion: sql`${workflowTasks.rowversion} + 1`,
      escalatedAt: patch.escalatedAt,
      escalationTarget: patch.escalationTarget,
      escalatedToEmployeeId: patch.escalatedToEmployeeId,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(and(eq(workflowTasks.id, id), isNull(workflowTasks.escalatedAt)))
    .returning();
  return rows[0];
}

/** Low-level correction seam for the SLA schedule pair. Workflow-core owns
 *  the invariant derivation; this primitive exists for migrations, tests,
 *  and future operator repair flows that must update the pair atomically. */

/** Test-only fixture seam — writes created_at at full microsecond
 *  precision (the shape database-defaulted rows carry, per the
 *  column's defaultNow) through a text cast; the JS driver's Date
 *  serialization truncates to milliseconds and cannot plant it. */
export async function updateWorkflowTaskCreatedAt(
  tx: BusinessTx,
  id: string,
  isoWithMicros: string,
): Promise<void> {
  await tx
    .update(workflowTasks)
    .set({
      rowversion: sql`${workflowTasks.rowversion} + 1`,
      createdAt: sql`${isoWithMicros}::timestamptz`,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(eq(workflowTasks.id, id));
}

export async function updateWorkflowTaskSlaSchedule(
  tx: BusinessTx,
  id: string,
  patch: {
    reminderDueAt?: Date | null;
    timeoutDueAt?: Date | null;
  },
): Promise<WorkflowTaskRow | undefined> {
  const set: Record<string, unknown> = {
    updatedBy: SYSTEM_PRINCIPAL_ID,
    updatedAt: new Date(),
  };
  if ("reminderDueAt" in patch)
    set["reminderDueAt"] = patch.reminderDueAt ?? null;
  if ("timeoutDueAt" in patch) set["timeoutDueAt"] = patch.timeoutDueAt ?? null;
  const rows = await tx
    .update(workflowTasks)
    .set({ ...set, rowversion: sql`${workflowTasks.rowversion} + 1` })
    .where(eq(workflowTasks.id, id))
    .returning();
  return rows[0];
}

/** Low-level node-config write. Lifecycle services decide whether the
 *  owning version is mutable; the query layer deliberately stays a row
 *  primitive (the same posture as the insert/transition primitives). */
export async function updateWorkflowNodeConfig(
  tx: BusinessTx,
  id: string,
  config: unknown,
  actorId?: string,
): Promise<WorkflowNodeRow | undefined> {
  const rows = await tx
    .update(workflowNodes)
    .set({
      rowversion: sql`${workflowNodes.rowversion} + 1`,
      config,
      updatedBy: actorId ?? SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(eq(workflowNodes.id, id))
    .returning();
  return rows[0];
}

/** The cancel cascade — pending tasks of the instance → `cancelled`
 *  (decided/skipped rows keep their record; `cancelled` carries no
 *  decision stamp). Returns the rows it moved. */
export async function cancelPendingWorkflowTasks(
  tx: BusinessTx,
  workflowInstanceId: string,
  actorId?: string,
): Promise<WorkflowTaskRow[]> {
  return tx
    .update(workflowTasks)
    .set({
      rowversion: sql`${workflowTasks.rowversion} + 1`,
      status: "cancelled",
      updatedBy: actorId ?? SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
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
  actorId?: string,
): Promise<WorkflowInstanceRow | undefined> {
  const rows = await tx
    .update(workflowInstances)
    .set({
      rowversion: sql`${workflowInstances.rowversion} + 1`,
      status: patch.status,
      completedAt: patch.completedAt,
      currentNodeId: null,
      updatedBy: actorId ?? SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(eq(workflowInstances.id, id))
    .returning();
  return rows[0];
}

// ── Definition/version/graph rows — P5's pinned control plane ───────

export type WorkflowDefinitionRow = typeof workflowDefinitions.$inferSelect;
export type WorkflowVersionRow = typeof workflowVersions.$inferSelect;
export type WorkflowNodeRow = typeof workflowNodes.$inferSelect;
export type WorkflowTransitionRow = typeof workflowTransitions.$inferSelect;

export interface InsertWorkflowDefinitionInput {
  key: string;
  name: string;
  description?: string | null | undefined;
  type: string;
  subjectType: string;
  createdBy?: string | null | undefined;
}

export async function insertWorkflowDefinition(
  tx: BusinessTx,
  tenantId: string,
  input: InsertWorkflowDefinitionInput,
): Promise<WorkflowDefinitionRow> {
  const rows = await tx
    .insert(workflowDefinitions)
    .values({
      tenantId,
      key: input.key,
      name: input.name,
      description: input.description ?? null,
      type: input.type,
      subjectType: input.subjectType,
      createdBy: input.createdBy ?? null,
    })
    .returning();
  return rows[0]!;
}

export async function findWorkflowDefinitionById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<WorkflowDefinitionRow | undefined> {
  const q = tx
    .select()
    .from(workflowDefinitions)
    .where(eq(workflowDefinitions.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function findWorkflowDefinitionByKey(
  tx: BusinessTx,
  key: string,
  forUpdate = false,
): Promise<WorkflowDefinitionRow | undefined> {
  const q = tx
    .select()
    .from(workflowDefinitions)
    .where(eq(workflowDefinitions.key, key))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function listWorkflowDefinitions(
  tx: BusinessTx,
): Promise<WorkflowDefinitionRow[]> {
  return tx
    .select()
    .from(workflowDefinitions)
    .orderBy(asc(workflowDefinitions.key), asc(workflowDefinitions.id));
}

export async function updateWorkflowDefinition(
  tx: BusinessTx,
  id: string,
  patch: Record<string, unknown>,
): Promise<WorkflowDefinitionRow | undefined> {
  const rows = await tx
    .update(workflowDefinitions)
    .set({
      ...patch,
      rowversion: sql`${workflowDefinitions.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(workflowDefinitions.id, id))
    .returning();
  return rows[0];
}

export async function deleteWorkflowDefinition(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(workflowDefinitions).where(eq(workflowDefinitions.id, id));
}

export async function findWorkflowDefinitionByType(
  tx: BusinessTx,
  type: string,
): Promise<WorkflowDefinitionRow | undefined> {
  const rows = await tx
    .select()
    .from(workflowDefinitions)
    .where(
      and(
        eq(workflowDefinitions.type, type),
        isNull(workflowDefinitions.deletedAt),
        isNull(workflowDefinitions.purgedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

export interface InsertWorkflowVersionInput {
  workflowDefinitionId: string;
  version: number;
  schemaVersion?: number | undefined;
  status?: "draft" | "published" | "superseded" | undefined;
  publishedAt?: Date | null | undefined;
  publishedBy?: string | null | undefined;
  idempotencyKey?: string | null | undefined;
  idempotencyFingerprint?: string | null | undefined;
  createdBy?: string | null | undefined;
}

export async function insertWorkflowVersion(
  tx: BusinessTx,
  tenantId: string,
  input: InsertWorkflowVersionInput,
): Promise<WorkflowVersionRow> {
  const rows = await tx
    .insert(workflowVersions)
    .values({
      tenantId,
      workflowDefinitionId: input.workflowDefinitionId,
      version: input.version,
      schemaVersion: input.schemaVersion ?? 1,
      status: input.status ?? "draft",
      publishedAt: input.publishedAt ?? null,
      publishedBy: input.publishedBy ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      idempotencyFingerprint: input.idempotencyFingerprint ?? null,
      createdBy: input.createdBy ?? null,
    })
    .returning();
  return rows[0]!;
}

export async function findWorkflowVersionById(
  tx: BusinessTx,
  id: string,
): Promise<WorkflowVersionRow | undefined> {
  const rows = await tx
    .select()
    .from(workflowVersions)
    .where(eq(workflowVersions.id, id))
    .limit(1);
  return rows[0];
}

export async function listWorkflowVersionsByDefinition(
  tx: BusinessTx,
  workflowDefinitionId: string,
  forUpdate = false,
): Promise<WorkflowVersionRow[]> {
  const q = tx
    .select()
    .from(workflowVersions)
    .where(eq(workflowVersions.workflowDefinitionId, workflowDefinitionId))
    .orderBy(asc(workflowVersions.version), asc(workflowVersions.id))
    .$dynamic();
  return forUpdate ? q.for("update") : q;
}

export async function findWorkflowVersionByIdempotencyKey(
  tx: BusinessTx,
  idempotencyKey: string,
): Promise<WorkflowVersionRow | undefined> {
  const rows = await tx
    .select()
    .from(workflowVersions)
    .where(eq(workflowVersions.idempotencyKey, idempotencyKey))
    .limit(1);
  return rows[0];
}

export async function updateWorkflowVersion(
  tx: BusinessTx,
  id: string,
  patch: Record<string, unknown>,
  expectedStatus?: "draft" | "published" | "superseded",
): Promise<WorkflowVersionRow | undefined> {
  const rows = await tx
    .update(workflowVersions)
    .set({
      ...patch,
      rowversion: sql`${workflowVersions.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(workflowVersions.id, id),
        expectedStatus === undefined
          ? undefined
          : eq(workflowVersions.status, expectedStatus),
      ),
    )
    .returning();
  return rows[0];
}

/** Replace a draft graph as one content tree. Transitions are removed first
 * because their endpoint FKs are RESTRICT; version hard-delete still uses the
 * owning definition cascade. */
export async function deleteWorkflowGraphForVersion(
  tx: BusinessTx,
  workflowVersionId: string,
): Promise<void> {
  await tx
    .delete(workflowTransitions)
    .where(eq(workflowTransitions.workflowVersionId, workflowVersionId));
  await tx
    .delete(workflowNodes)
    .where(eq(workflowNodes.workflowVersionId, workflowVersionId));
}

export async function countWorkflowInstancesByDefinition(
  tx: BusinessTx,
  workflowDefinitionId: string,
): Promise<number> {
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(workflowInstances)
    .where(eq(workflowInstances.workflowDefinitionId, workflowDefinitionId));
  return rows[0]?.count ?? 0;
}

export async function countWorkflowInstancesByVersion(
  tx: BusinessTx,
  workflowVersionId: string,
): Promise<number> {
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(workflowInstances)
    .where(eq(workflowInstances.workflowVersionId, workflowVersionId));
  return rows[0]?.count ?? 0;
}

/** Platform operational-task list. The row layer applies only caller-supplied
 * filters; assignment authority is intersected in the workflow core so
 * definition-admin keys never become task authority. */
export async function listWorkflowTasksPage(
  tx: BusinessTx,
  query: {
    status?: WorkflowTaskStatus | undefined;
    assigneeEmployeeId?: string | undefined;
    cursor?: string | undefined;
    limit: number;
  },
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
        query.status === undefined
          ? undefined
          : eq(workflowTasks.status, query.status),
        query.assigneeEmployeeId === undefined
          ? undefined
          : eq(workflowTasks.assigneeEmployeeId, query.assigneeEmployeeId),
        query.cursor === undefined
          ? undefined
          : gt(workflowTasks.id, query.cursor),
      ),
    )
    .orderBy(asc(workflowTasks.id))
    .limit(query.limit);
}

/** The current executable version for a workflow type — the unique
 *  published row joined through the type-unique logical definition. */
export async function findPublishedWorkflowByType(
  tx: BusinessTx,
  type: string,
): Promise<
  { definition: WorkflowDefinitionRow; version: WorkflowVersionRow } | undefined
> {
  const rows = await tx
    .select({ definition: workflowDefinitions, version: workflowVersions })
    .from(workflowDefinitions)
    .innerJoin(
      workflowVersions,
      and(
        eq(workflowVersions.tenantId, workflowDefinitions.tenantId),
        eq(workflowVersions.workflowDefinitionId, workflowDefinitions.id),
      ),
    )
    .where(
      and(
        eq(workflowDefinitions.type, type),
        eq(workflowVersions.status, "published"),
        isNull(workflowDefinitions.deletedAt),
        isNull(workflowDefinitions.purgedAt),
        isNull(workflowVersions.deletedAt),
        isNull(workflowVersions.purgedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

export interface InsertWorkflowNodeInput {
  workflowVersionId: string;
  key: string;
  type: string;
  config?: unknown;
  schemaVersion?: number | undefined;
  createdBy?: string | null | undefined;
}

export async function insertWorkflowNode(
  tx: BusinessTx,
  tenantId: string,
  input: InsertWorkflowNodeInput,
): Promise<WorkflowNodeRow> {
  const rows = await tx
    .insert(workflowNodes)
    .values({
      tenantId,
      workflowVersionId: input.workflowVersionId,
      key: input.key,
      type: input.type,
      config: input.config ?? {},
      schemaVersion: input.schemaVersion ?? 1,
      createdBy: input.createdBy ?? null,
    })
    .returning();
  return rows[0]!;
}

export interface InsertWorkflowTransitionInput {
  workflowVersionId: string;
  fromNodeId: string;
  toNodeId: string;
  outcome: string;
  schemaVersion?: number | undefined;
  createdBy?: string | null | undefined;
}

export async function insertWorkflowTransition(
  tx: BusinessTx,
  tenantId: string,
  input: InsertWorkflowTransitionInput,
): Promise<WorkflowTransitionRow> {
  const rows = await tx
    .insert(workflowTransitions)
    .values({
      tenantId,
      workflowVersionId: input.workflowVersionId,
      fromNodeId: input.fromNodeId,
      toNodeId: input.toNodeId,
      outcome: input.outcome,
      schemaVersion: input.schemaVersion ?? 1,
      createdBy: input.createdBy ?? null,
    })
    .returning();
  return rows[0]!;
}

export async function listWorkflowNodesByVersion(
  tx: BusinessTx,
  workflowVersionId: string,
): Promise<WorkflowNodeRow[]> {
  return tx
    .select()
    .from(workflowNodes)
    .where(eq(workflowNodes.workflowVersionId, workflowVersionId))
    .orderBy(asc(workflowNodes.key));
}

export async function listWorkflowTransitionsByVersion(
  tx: BusinessTx,
  workflowVersionId: string,
): Promise<WorkflowTransitionRow[]> {
  return tx
    .select()
    .from(workflowTransitions)
    .where(eq(workflowTransitions.workflowVersionId, workflowVersionId))
    .orderBy(asc(workflowTransitions.id));
}

export async function findWorkflowNodeById(
  tx: BusinessTx,
  id: string,
): Promise<WorkflowNodeRow | undefined> {
  const rows = await tx
    .select()
    .from(workflowNodes)
    .where(eq(workflowNodes.id, id))
    .limit(1);
  return rows[0];
}

export interface WorkflowGraphRows {
  definition: WorkflowDefinitionRow;
  version: WorkflowVersionRow;
  nodes: WorkflowNodeRow[];
  transitions: WorkflowTransitionRow[];
}

export async function loadWorkflowGraphByVersionId(
  tx: BusinessTx,
  workflowVersionId: string,
): Promise<WorkflowGraphRows | undefined> {
  const version = await findWorkflowVersionById(tx, workflowVersionId);
  if (version === undefined) return undefined;
  const definition = await findWorkflowDefinitionById(
    tx,
    version.workflowDefinitionId,
  );
  if (definition === undefined) return undefined;
  const [nodes, transitions] = await Promise.all([
    listWorkflowNodesByVersion(tx, workflowVersionId),
    listWorkflowTransitionsByVersion(tx, workflowVersionId),
  ]);
  return { definition, version, nodes, transitions };
}

// ── Runtime execution/backfill writes ────────────────────────────────

/** Move the in-flight execution pointer/context without touching the
 *  terminal-state pair. `currentNodeId=null` is how automated chains
 *  clear the wait position before minting the next one. */
export async function updateWorkflowInstanceRuntime(
  tx: BusinessTx,
  id: string,
  patch: {
    currentNodeId?: string | null | undefined;
    context?: unknown;
    updatedBy?: string | null | undefined;
  },
): Promise<WorkflowInstanceRow | undefined> {
  const set: Record<string, unknown> = {
    updatedBy: patch.updatedBy ?? SYSTEM_PRINCIPAL_ID,
    updatedAt: new Date(),
  };
  if ("currentNodeId" in patch) {
    set["currentNodeId"] = patch.currentNodeId ?? null;
  }
  if ("context" in patch) set["context"] = patch.context ?? {};
  const rows = await tx
    .update(workflowInstances)
    .set({ ...set, rowversion: sql`${workflowInstances.rowversion} + 1` })
    .where(eq(workflowInstances.id, id))
    .returning();
  return rows[0];
}

/** Generalized terminal write — the graph terminal nodes own status,
 *  completedAt, and the cleared current node in one row mutation. */
export async function updateWorkflowInstanceTerminal(
  tx: BusinessTx,
  id: string,
  patch: {
    status: Exclude<WorkflowInstanceStatus, "pending">;
    completedAt: Date;
    context?: unknown;
    updatedBy?: string | null | undefined;
  },
): Promise<WorkflowInstanceRow | undefined> {
  const rows = await tx
    .update(workflowInstances)
    .set({
      rowversion: sql`${workflowInstances.rowversion} + 1`,
      status: patch.status,
      completedAt: patch.completedAt,
      currentNodeId: null,
      ...(patch.context !== undefined ? { context: patch.context } : {}),
      updatedBy: patch.updatedBy ?? SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(eq(workflowInstances.id, id))
    .returning();
  return rows[0];
}

/** The latest sequence number minted on an instance — graph execution
 *  increments it inside the instance lock. */
export async function latestWorkflowTaskSequence(
  tx: BusinessTx,
  workflowInstanceId: string,
): Promise<number> {
  const rows = await tx
    .select({ sequence: workflowTasks.sequence })
    .from(workflowTasks)
    .where(eq(workflowTasks.workflowInstanceId, workflowInstanceId))
    .orderBy(desc(workflowTasks.sequence))
    .limit(1);
  return rows[0]?.sequence ?? 0;
}

/** Automated execution records complete in the same transaction; this
 *  narrow write is also the future create-task completion seam. */
export async function completeWorkflowTask(
  tx: BusinessTx,
  id: string,
  patch: {
    completedBy?: string | null | undefined;
    completedAt: Date;
    updatedBy?: string | null | undefined;
  },
): Promise<WorkflowTaskRow | undefined> {
  const rows = await tx
    .update(workflowTasks)
    .set({
      rowversion: sql`${workflowTasks.rowversion} + 1`,
      status: "completed",
      completedBy: patch.completedBy ?? null,
      completedAt: patch.completedAt,
      updatedBy: patch.updatedBy ?? patch.completedBy ?? SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(eq(workflowTasks.id, id))
    .returning();
  return rows[0];
}

// ── §7 migration-window scans/writes — temporary, W4-clean removable ─

/** Legacy instance rows still missing pinned definition/version/node
 *  linkage. The query is deliberately broad enough for the temporary
 *  backfill job and the W4 assertion; N binaries never write these. */
export async function listLegacyWorkflowInstances(
  tx: BusinessTx,
  opts?: { limit?: number | undefined },
): Promise<WorkflowInstanceRow[]> {
  return tx
    .select()
    .from(workflowInstances)
    .where(
      and(
        eq(workflowInstances.type, "leave.request"),
        eq(workflowInstances.subjectType, "leaveRequest"),
        isNull(workflowInstances.workflowDefinitionId),
      ),
    )
    .orderBy(asc(workflowInstances.createdAt), asc(workflowInstances.id))
    .limit(opts?.limit ?? 500);
}

export async function listLegacyWorkflowTasks(
  tx: BusinessTx,
  opts?: { limit?: number | undefined },
): Promise<WorkflowTaskRow[]> {
  return tx
    .select()
    .from(workflowTasks)
    .where(isNull(workflowTasks.workflowNodeId))
    .orderBy(asc(workflowTasks.createdAt), asc(workflowTasks.id))
    .limit(opts?.limit ?? 500);
}

export async function backfillWorkflowInstancePins(
  tx: BusinessTx,
  id: string,
  patch: {
    workflowDefinitionId: string;
    workflowVersionId: string;
    currentNodeId: string | null;
    context: unknown;
  },
): Promise<WorkflowInstanceRow | undefined> {
  const rows = await tx
    .update(workflowInstances)
    .set({
      rowversion: sql`${workflowInstances.rowversion} + 1`,
      workflowDefinitionId: patch.workflowDefinitionId,
      workflowVersionId: patch.workflowVersionId,
      currentNodeId: patch.currentNodeId,
      context: patch.context,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(workflowInstances.id, id),
        isNull(workflowInstances.workflowDefinitionId),
      ),
    )
    .returning();
  return rows[0];
}

export async function backfillWorkflowTaskNode(
  tx: BusinessTx,
  id: string,
  workflowNodeId: string,
): Promise<WorkflowTaskRow | undefined> {
  const rows = await tx
    .update(workflowTasks)
    .set({
      rowversion: sql`${workflowTasks.rowversion} + 1`,
      workflowNodeId,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(and(eq(workflowTasks.id, id), isNull(workflowTasks.workflowNodeId)))
    .returning();
  return rows[0];
}

/** §18 registry-shrink scan's eligible set — PENDING instances pinning a
 *  version, filtered in SQL and keyset-paged on the id alone so the scan
 *  covers the whole population before resolve-by-absence runs. The earlier
 *  unfiltered oldest-first `LIMIT 1000` shape was the same defect class as
 *  the P5-T4 W5 review defect, one level worse: terminal instances
 *  accumulate forever, so a tenant past 1000 lifetime rows would scan only
 *  dead rows — registry-shrink coverage would silently die AND open
 *  findings would falsely resolve-by-absence while the drift persists.
 *  The id keyset is the precision-immune total order (see the W5 scan's
 *  createdAt microsecond note below). */
export async function listPendingPinnedWorkflowInstancesScanPage(
  tx: BusinessTx,
  cursor: string | undefined,
  limit: number,
): Promise<WorkflowInstanceRow[]> {
  return tx
    .select()
    .from(workflowInstances)
    .where(
      and(
        eq(workflowInstances.status, "pending"),
        isNotNull(workflowInstances.workflowVersionId),
        cursor === undefined ? undefined : gt(workflowInstances.id, cursor),
      ),
    )
    .orderBy(asc(workflowInstances.id))
    .limit(limit);
}

/** W4 scan pages — the same filters as the bounded backfill helpers but
 *  keyset-paged to completion on the id alone: the assertion lane's
 *  resolve-by-absence is only honest when every straggler reproduces each
 *  scan, however large the unconverged population. The bounded helpers
 *  above stay the backfill job's per-run batch shape. */
export async function listLegacyWorkflowInstanceScanPage(
  tx: BusinessTx,
  cursor: string | undefined,
  limit: number,
): Promise<WorkflowInstanceRow[]> {
  return tx
    .select()
    .from(workflowInstances)
    .where(
      and(
        eq(workflowInstances.type, "leave.request"),
        eq(workflowInstances.subjectType, "leaveRequest"),
        isNull(workflowInstances.workflowDefinitionId),
        cursor === undefined ? undefined : gt(workflowInstances.id, cursor),
      ),
    )
    .orderBy(asc(workflowInstances.id))
    .limit(limit);
}

export async function listLegacyWorkflowTaskScanPage(
  tx: BusinessTx,
  cursor: string | undefined,
  limit: number,
): Promise<WorkflowTaskRow[]> {
  return tx
    .select()
    .from(workflowTasks)
    .where(
      and(
        isNull(workflowTasks.workflowNodeId),
        cursor === undefined ? undefined : gt(workflowTasks.id, cursor),
      ),
    )
    .orderBy(asc(workflowTasks.id))
    .limit(limit);
}

/** §18 W5's scan shape — the ELIGIBLE set filtered in SQL (pending approval
 *  tasks on pending instances pinning a node), keyset-paged on
 *  `(created_at, id)` so the scan covers the whole population before
 *  resolve-by-absence runs. Filtering after truncation was the P5-T4
 *  review defect: historical completed rows could permanently crowd
 *  newer eligible approvals out of the oldest-first page. The join also
 *  answers the instance + pinned node in one round-trip (no per-row
 *  N+1 in the scan loop). */
export async function listPendingApprovalSlaScanPage(
  tx: BusinessTx,
  cursor: string | undefined,
  limit: number,
): Promise<
  {
    task: WorkflowTaskRow;
    instance: WorkflowInstanceRow;
    node: WorkflowNodeRow;
  }[]
> {
  return tx
    .select({
      task: workflowTasks,
      instance: workflowInstances,
      node: workflowNodes,
    })
    .from(workflowTasks)
    .innerJoin(
      workflowInstances,
      and(
        eq(workflowTasks.tenantId, workflowInstances.tenantId),
        eq(workflowTasks.workflowInstanceId, workflowInstances.id),
      ),
    )
    .innerJoin(
      workflowNodes,
      and(
        eq(workflowTasks.tenantId, workflowNodes.tenantId),
        eq(workflowTasks.workflowNodeId, workflowNodes.id),
      ),
    )
    .where(
      and(
        eq(workflowTasks.kind, "approval"),
        eq(workflowTasks.status, "pending"),
        eq(workflowInstances.status, "pending"),
        cursor === undefined ? undefined : gt(workflowTasks.id, cursor),
      ),
    )
    .orderBy(asc(workflowTasks.id))
    .limit(limit);
}

export async function listPublishedWorkflowVersionsForScan(
  tx: BusinessTx,
): Promise<WorkflowVersionRow[]> {
  return tx
    .select()
    .from(workflowVersions)
    .where(eq(workflowVersions.status, "published"))
    .orderBy(asc(workflowVersions.createdAt), asc(workflowVersions.id));
}

// ── Built-in graph provisioning — seed refresh's idempotent ensure ───

export type BuiltInWorkflowGraph = typeof SEED_LEAVE_REQUEST_WORKFLOW;

/**
 * Idempotently provision one built-in definition + immutable v1 graph.
 * The ensure is existence-based and never rewrites tenant-visible metadata
 * or graph rows: seed refresh converges a fresh/partially claimed seed
 * without resurrecting tenant edits. It returns the pinned row ids the
 * runtime migration/backfill job uses for legacy convergence.
 */
export async function ensureBuiltInWorkflowGraph(
  tx: BusinessTx,
  tenantId: string,
  graph: BuiltInWorkflowGraph = SEED_LEAVE_REQUEST_WORKFLOW,
): Promise<{
  definition: WorkflowDefinitionRow;
  version: WorkflowVersionRow;
  nodes: WorkflowNodeRow[];
}> {
  let definition = await findWorkflowDefinitionByType(
    tx,
    graph.definition.type,
  );
  definition ??= await insertWorkflowDefinition(tx, tenantId, {
    ...graph.definition,
    createdBy: SYSTEM_PRINCIPAL_ID,
  });

  const existingVersions = await tx
    .select()
    .from(workflowVersions)
    .where(
      and(
        eq(workflowVersions.workflowDefinitionId, definition.id),
        eq(workflowVersions.version, graph.version),
      ),
    )
    .limit(1);
  let version = existingVersions[0];
  version ??= await insertWorkflowVersion(tx, tenantId, {
    workflowDefinitionId: definition.id,
    version: graph.version,
    schemaVersion: 1,
    status: "published",
    publishedAt: new Date(),
    publishedBy: SYSTEM_PRINCIPAL_ID,
    createdBy: SYSTEM_PRINCIPAL_ID,
  });

  const nodeIds = new Map<string, WorkflowNodeRow>();
  for (const node of graph.nodes) {
    const existing = await tx
      .select()
      .from(workflowNodes)
      .where(
        and(
          eq(workflowNodes.workflowVersionId, version.id),
          eq(workflowNodes.key, node.key),
        ),
      )
      .limit(1);
    const row =
      existing[0] ??
      (await insertWorkflowNode(tx, tenantId, {
        workflowVersionId: version.id,
        key: node.key,
        type: node.type,
        config: node.config,
        schemaVersion: 1,
        createdBy: SYSTEM_PRINCIPAL_ID,
      }));
    nodeIds.set(node.key, row);
  }
  for (const edge of graph.transitions) {
    const from = nodeIds.get(edge.fromKey);
    const to = nodeIds.get(edge.toKey);
    if (from === undefined || to === undefined) {
      throw new Error(
        `built-in workflow graph references missing node ${edge.fromKey}->${edge.toKey}`,
      );
    }
    const existing = await tx
      .select()
      .from(workflowTransitions)
      .where(
        and(
          eq(workflowTransitions.workflowVersionId, version.id),
          eq(workflowTransitions.fromNodeId, from.id),
          eq(workflowTransitions.outcome, edge.outcome),
        ),
      )
      .limit(1);
    if (existing[0] === undefined) {
      await insertWorkflowTransition(tx, tenantId, {
        workflowVersionId: version.id,
        fromNodeId: from.id,
        toNodeId: to.id,
        outcome: edge.outcome,
        schemaVersion: 1,
        createdBy: SYSTEM_PRINCIPAL_ID,
      });
    }
  }
  return { definition, version, nodes: [...nodeIds.values()] };
}
