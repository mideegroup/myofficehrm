import { Inject, Injectable } from "@nestjs/common";

import { type AuditEntryInput, AuditWriter } from "../audit/audit-writer.js";
import { validationFailed } from "../auth/errors.js";
import type { AuthPrincipal } from "../auth/principal.js";
import { ScopeResolver, scopeCovers } from "../auth/scope-resolver.js";
import type { BusinessTx } from "../db/tenant-executor.js";
import { EmployeeRepository } from "../employee/employee.repository.js";
import {
  type DelegationScope,
  EmployeeRowsetRepository,
} from "../employee/rowset.repository.js";
import { TenantContext } from "../tenancy/tenant-context.js";

import {
  approvalNotAssigned,
  approvalTaskState,
  workflowInstancePending,
  workflowInstanceState,
  workflowNotFound,
} from "./workflow.errors.js";
import {
  isUniqueViolation,
  WorkflowRepository,
  type WorkflowInstanceRow,
  type WorkflowTaskDecision,
  type WorkflowTaskRow,
  type WorkflowTaskWithInstance,
} from "./workflow.repository.js";

/**
 * The subject registry — §7.1's "generic binding" made concrete, and
 * THE domain-agnostic design decision of P3-T4: the engine carries NO
 * subject vocabulary. Every approval-bound subject type (today:
 * `leaveRequest`; Phase 5+: `attendanceCorrection`,
 * `employeeProfile-patch`, expenses…) registers ONE entry naming its
 * `workflow_instances` pair (`subjectType` camelCase, `type` dotted)
 * plus the three authority facts §7.3/§10.1 need:
 *
 *  • `overridePermission` — the scope-covering key that may decide a
 *    task it is not assigned to AND bounds the parked pool
 *    (`leave:approve` for leave.request — §7.3's path 3);
 *  • `delegationScope` — the coverage scope delegates act under at
 *    decide-time (`leaveApprovals` — `resolveDelegationCoverage`,
 *    never a mint-time retarget);
 *  • `readPermission` — the scope-covering key that may inspect the
 *    instance (the `GET /workflow/instances/:id` axis beside
 *    `requestedBy`'s own-record axis).
 *
 * …and two resolvers the core consults in-tx:
 *
 *  • `resolveSubjectEmployeeId` — the employee a subject belongs to
 *    (the override bound, the parked-pool bound, the inspection
 *    bound). `undefined` = unresolvable → the bound simply fails.
 *  • `resolveAssigneeEmployeeId` — the ACCOUNTABLE approver candidate
 *    at mint (leave.request answers the requester's `managerId`
 *    mirror — the §7.3 authority). `undefined` ⇒ parked task.
 *
 * Registration rides the `OutboxService.registerHandler` precedent —
 * code-level bindings on the engine service (`registerSubject`), never
 * configuration. `clearSubjects` exists for specs (the
 * `clearHandlers` shape). NOTHING in this file or the registry
 * imports a subject domain — `06` §1's test is grep-level.
 */
export interface WorkflowSubjectBinding {
  /** `workflow_instances.subject_type` — camelCase registry key. */
  subjectType: string;
  /** `workflow_instances.type` — the dotted open vocabulary. */
  type: string;
  /** §7.3 path 3 — the override-decide permission key. */
  overridePermission: string;
  /** §7.3 path 2 — the delegation coverage scope (`all`-scope rows
   *  cover every value per `resolveDelegationCoverage`). */
  delegationScope: Exclude<DelegationScope, "all">;
  /** The inspection route's read axis — scope-covering this key on
   *  the subject employee may read the instance (+ tasks). */
  readPermission: string;
  resolveSubjectEmployeeId(
    tx: BusinessTx,
    subjectId: string,
  ): Promise<string | undefined>;
  resolveAssigneeEmployeeId(
    tx: BusinessTx,
    subjectId: string,
  ): Promise<string | undefined>;
  /** §10.2's inbox payload — the subject's summary shape for the
   *  `/approvals` row (the leave binding answers the leave-request
   *  projection). The CORE never joins subject tables — per-subject
   *  reads live beside their own rows, and this resolver is how a
   *  binding contributes its shape to the inbox. `undefined` = the
   *  subject is unresolvable → the row answers as absent (the
   *  existence-disclosure posture every other axis applies). */
  resolveSubjectSummary(
    tx: BusinessTx,
    subjectId: string,
  ): Promise<Record<string, unknown> | undefined>;
}

/** Request-meta the audit entries carry (the `LeaveRequestMeta`
 *  shape — ip/userAgent/requestId from the controller's request). */
export interface WorkflowRequestMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

export interface WorkflowMintInput {
  type: string;
  subjectType: string;
  subjectId: string;
  /** Value ref → users; omit for system-minted instances. */
  requestedBy?: string | null | undefined;
  /** The filer — `created_by` on the instance + task. Defaults to
   *  `requestedBy`: a self-filed mint needs only the requester; an
   *  admin-filed mint (T5's `leave:write` filing path) passes the
   *  acting admin here so "who wrote the row" stays true. */
  createdBy?: string | null | undefined;
}

export interface WorkflowDecideInput {
  decision: WorkflowTaskDecision;
  /** REQUIRED on `rejected` (§7.3 — 422 `VALIDATION_FAILED` without). */
  comment?: string | null | undefined;
  /** F-LEAVE-3 — the decision store key: same task + same decision +
   *  same key returns the recorded outcome; any other use 409s. */
  idempotencyKey?: string | undefined;
  actor: AuthPrincipal;
  meta?: WorkflowRequestMeta | undefined;
}

export interface WorkflowDecideOutcome {
  task: WorkflowTaskRow;
  instance: WorkflowInstanceRow;
  /** Which §7.3 path authorized — `undefined` on a replay (the
   *  recorded outcome answers; no authorization ran). */
  via?: "assignee" | "delegate" | "override" | undefined;
  /** True when the decision key replayed — the recorded outcome is
   *  returned un-written (F-LEAVE-3). */
  replayed: boolean;
}

/** A parked pool row — the task + instance pair plus the resolved
 *  subject employee (the bound the row answered). */
export interface ParkedWorkflowTask {
  task: WorkflowTaskRow;
  instance: WorkflowInstanceRow;
  subjectEmployeeId: string;
}

/** A decideable inbox row (§10.2's `GET /approvals` item) — the
 *  pending task + its instance + the binding-rendered subject
 *  payload. `subject` is the subjectType's own shape, opaque here:
 *  the core composes the three axes, the BINDING renders the
 *  subject — a per-type join in the engine would be the exact
 *  defect the registry exists to prevent. */
export interface DecideableWorkflowTask {
  task: WorkflowTaskRow;
  instance: WorkflowInstanceRow;
  subject: Record<string, unknown>;
}

/** The server's UTC business date — delegation coverage resolves
 *  "who may act-for today" on the write path's clock (the
 *  `businessToday` convention). */
function businessToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * The approval core (P3-T4 — leave.md §7 + `06` §1's one-abstraction
 * rule): mint/decide/cancel/parked-pool on `workflow_instances` +
 * `workflow_tasks`, vocabulary-free. Every public write is
 * tx-parameterized — the caller composes ONE transaction (the §8.1
 * spine: subject row + mint + outbox + audit) and this engine rides
 * inside it; nothing here opens its own write tx.
 *
 *   mint    — resolve the accountable approver via the registry →
 *             live-employee check (`deletedAt IS NULL`, `status ≠
 *             'separated'` — §7.3) → assignee or NULL-park (parked is
 *             a VALID pending state); instance `pending` + exactly
 *             ONE task (`sequence=1, kind='approval'` — §7.2).
 *   decide  — the §7.3 three-path authorization under the instance's
 *             FOR UPDATE serialization point, the §7.1 derivation in
 *             the same tx, `workflow.task.decided` audited on the
 *             task row. The subject-row audit (`leave.request.
 *             approved`) is the CALLER's composition — §12.3's "each
 *             entity's trail is its own".
 *   cancel  — instance `cancelled` + pending tasks `cancelled` +
 *             `workflow.instance.cancelled` audit; T5's requester/
 *             admin cancel rides it.
 *   listParked — the scope-BOUNDED parked pool: NULL-assignee
 *             pending tasks whose resolved subject employee is
 *             covered by the actor's `overridePermission` bound —
 *             a bounded holder never learns of parked work outside
 *             its bound (§7.3's existence-disclosure posture).
 */
@Injectable()
export class WorkflowCoreService {
  constructor(
    @Inject(WorkflowRepository) private readonly repo: WorkflowRepository,
    @Inject(EmployeeRepository)
    private readonly employees: EmployeeRepository,
    @Inject(EmployeeRowsetRepository)
    private readonly rowset: EmployeeRowsetRepository,
    @Inject(ScopeResolver) private readonly scope: ScopeResolver,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private readonly subjects = new Map<string, WorkflowSubjectBinding>();

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  /** The tx seam for callers composing reads (inspection, specs) —
   *  same shape as the repositories'. */
  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.repo.withTx(fn);
  }

  // ── The registry ───────────────────────────────────────────────────

  /** Register a subject binding — keyed on `subjectType` (re-register
   *  replaces, like `Map.set`; bindings are code-level configuration,
   *  never tenant data). The caller asserts the `type` pairing at
   *  mint so a drifted binding can't write a mismatched instance. */
  registerSubject(binding: WorkflowSubjectBinding): void {
    this.subjects.set(binding.subjectType, binding);
  }

  /** Spec seam — `OutboxService.clearHandlers`' shape: clear every
   *  binding between cases so a suite's stub set is explicit. */
  clearSubjects(): void {
    this.subjects.clear();
  }

  /** The binding or a hard programming error — an unregistered
   *  subjectType can never be honestly authorized (its bound is
   *  unknowable); silently denying would hide the drift. */
  private subjectFor(subjectType: string): WorkflowSubjectBinding {
    const entry = this.subjects.get(subjectType);
    if (entry === undefined) {
      throw new Error(
        `unregistered workflow subjectType '${subjectType}' — ` +
          "the subject's module must call registerSubject (§7.1's generic binding)",
      );
    }
    return entry;
  }

  private auditEntry(
    action: string,
    entityType: string,
    entityId: string,
    actor: AuthPrincipal,
    meta: WorkflowRequestMeta | undefined,
    extra?: Partial<AuditEntryInput>,
    opts?: { system?: boolean },
  ): AuditEntryInput {
    const system = opts?.system === true;
    return {
      action,
      actorType: system ? "system" : "user",
      ...(system ? {} : { actorId: actor.userId }),
      entityType,
      entityId,
      ...(meta ?? {}),
      ...extra,
    };
  }

  // ── mint — §7.1's one-live-process + §7.2's one-task linear shape ──

  /**
   * Mint a pending instance + exactly ONE task. The assignee
   * resolution is §7.3 verbatim: the registry's accountable-approver
   * candidate → a LIVE employee (`deletedAt IS NULL`,
   * `status ≠ 'separated'`) keeps the assignment; anything else
   * (no candidate, dead/separated/dangling ref) parks the task —
   * `assigneeEmployeeId NULL`, a valid pending state.
   *
   * The pending-subject race surfaces as `WORKFLOW_INSTANCE_PENDING`
   * (409) via the partial unique — the strict insert never converges.
   * Delegation resolves at DECIDE-time, never here: a delegation
   * created after this mint still covers the assignee.
   */
  async mint(
    tx: BusinessTx,
    input: WorkflowMintInput,
  ): Promise<{ instance: WorkflowInstanceRow; task: WorkflowTaskRow }> {
    const entry = this.subjectFor(input.subjectType);
    if (entry.type !== input.type) {
      throw new Error(
        `workflow subject '${input.subjectType}' binds type '${entry.type}', ` +
          `not '${input.type}' — the binding's pair is authoritative`,
      );
    }
    const candidate = await entry.resolveAssigneeEmployeeId(
      tx,
      input.subjectId,
    );
    let assigneeEmployeeId: string | null = null;
    if (candidate !== undefined) {
      const employee = await this.employees.findEmployeeById(tx, candidate);
      if (
        employee !== undefined &&
        employee.deletedAt === null &&
        employee.status !== "separated"
      ) {
        assigneeEmployeeId = candidate;
      }
    }
    const instance = await this.repo
      .insertWorkflowInstance(tx, {
        type: input.type,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        requestedBy: input.requestedBy ?? null,
        createdBy: input.createdBy ?? input.requestedBy ?? null,
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) throw workflowInstancePending();
        throw error;
      });
    const task = await this.repo.insertWorkflowTask(tx, {
      workflowInstanceId: instance.id,
      sequence: 1,
      kind: "approval",
      assigneeEmployeeId,
      createdBy: input.createdBy ?? input.requestedBy ?? null,
    });
    return { instance, task };
  }

  // ── decide — §7.3's three paths + F-LEAVE-3's store check ─────────

  /**
   * Decide a task — inside the caller's tx, under the instance's
   * `FOR UPDATE` lock (the serialization point: every decision on the
   * instance's task set queues here, so the §7.1 derivation always
   * reads a serialized set).
   *
   * Order is load-bearing:
   *   1. reject-without-comment → 422 `VALIDATION_FAILED` (§7.3);
   *   2. instance row lock, then the post-lock task read (the
   *      truth under serialization);
   *   3. F-LEAVE-3 store check — the recorded key answers a replay
   *      BEFORE state or authority: a retried decision returns the
   *      recorded outcome even when the actor's live acting power
   *      has since lapsed (a delegation expiry must never turn a
   *      replay into a 403);
   *   4. task not `pending` → `APPROVAL_TASK_STATE` (re-decision is
   *      immutable history);
   *   5. the three paths → `APPROVAL_NOT_ASSIGNED` (403);
   *   6. foreign key reuse → `APPROVAL_TASK_STATE` (the key is already
   *      claimed by another task — or raced, via the partial unique);
   *   7. decide + derive + audit — one tx.
   */
  async decide(
    tx: BusinessTx,
    taskId: string,
    input: WorkflowDecideInput,
  ): Promise<WorkflowDecideOutcome> {
    const { decision, actor } = input;
    const comment =
      typeof input.comment === "string" && input.comment.trim() !== ""
        ? input.comment.trim()
        : null;
    if (decision === "rejected" && comment === null) {
      throw validationFailed([
        {
          path: "comment",
          message: "comment is required on reject (§7.3)",
        },
      ]);
    }

    const joined = await this.repo.findWorkflowTaskWithInstance(tx, taskId);
    if (joined === undefined) throw workflowNotFound("WorkflowTask");
    // THE serialization point — lock the instance BEFORE trusting the
    // task's read state (a queued decide/cancel sees only committed
    // state; the re-read under the lock is the truth).
    const locked = await this.repo.findWorkflowInstanceByIdForUpdate(
      tx,
      joined.instance.id,
    );
    if (locked === undefined) throw workflowNotFound("WorkflowInstance");
    const task = await this.repo.findWorkflowTaskById(tx, taskId);
    if (task === undefined) throw workflowNotFound("WorkflowTask");
    const instance = locked;

    // F-LEAVE-3 — the stored key answers first, before state and
    // before authority: same task + same decision → the recorded
    // outcome (no re-write); same task + different decision → the key
    // is claimed by another shape → 409. The store is SHAPE-scoped,
    // not actor-scoped (the 0059/ledger precedent — the key is claimed
    // by the write's shape, `createdBy` is never compared): `(task +
    // key + decision)` is the capability — a replay can only READ BACK
    // the recorded outcome, never write through it.
    //
    // The replay's pair is deliberately {task = RECORDED, instance =
    // LIVE}: the recorded outcome is the DECISION — a task-level fact,
    // immutable once written — while the instance row is live truth.
    // A withdrawal between decide and replay honestly answers
    // `task: approved` + `instance: cancelled` (the decision is
    // history; the withdrawal is current state). Returning a stale
    // "approved" instance would lie about live state; `replayed: true`
    // is the caller's no-write signal — a replayed decide never
    // re-emits the domain event.
    if (
      input.idempotencyKey !== undefined &&
      task.decisionIdempotencyKey === input.idempotencyKey
    ) {
      if (task.status === decision) {
        return { task, instance, replayed: true };
      }
      throw approvalTaskState("idempotency-key-foreign");
    }

    if (task.status !== "pending") {
      throw approvalTaskState(
        task.status === "approved" || task.status === "rejected"
          ? "already-decided"
          : "not-pending",
      );
    }

    const entry = this.subjectFor(instance.subjectType);
    const scope = await this.scope.resolve(tx, actor);
    const ownEmployeeId = scope.ownEmployeeId;

    // §7.3's three paths — assignee · delegate (acts-as; the audit
    // carries decidedAsDelegateOf) · override (scope-covering the
    // SUBJECT employee; the audit carries override: true). Parked
    // tasks (NULL assignee): paths 1–2 are vacuous by construction —
    // ONLY the override path decides a parked task.
    let via: "assignee" | "delegate" | "override" | undefined;
    let decidedAsDelegateOf: string | undefined;
    let subjectEmployeeId: string | undefined;
    if (
      ownEmployeeId !== undefined &&
      task.assigneeEmployeeId !== null &&
      ownEmployeeId === task.assigneeEmployeeId
    ) {
      via = "assignee";
    } else if (
      ownEmployeeId !== undefined &&
      task.assigneeEmployeeId !== null
    ) {
      const coverage = await this.rowset.resolveDelegationCoverage(
        tx,
        task.assigneeEmployeeId,
        entry.delegationScope,
        businessToday(),
      );
      if (coverage.includes(ownEmployeeId)) {
        via = "delegate";
        decidedAsDelegateOf = task.assigneeEmployeeId;
      }
    }
    if (via === undefined) {
      subjectEmployeeId = await entry.resolveSubjectEmployeeId(
        tx,
        instance.subjectId,
      );
      if (
        subjectEmployeeId !== undefined &&
        scopeCovers(scope, subjectEmployeeId, entry.overridePermission)
      ) {
        via = "override";
      }
    }
    if (via === undefined) throw approvalNotAssigned();

    // Foreign reuse — the key is already claimed by ANOTHER task (the
    // same-task cases answered above). The partial unique backstops
    // the raced claim at the write.
    if (input.idempotencyKey !== undefined) {
      const holder = await this.repo.findWorkflowTaskByDecisionKey(
        tx,
        input.idempotencyKey,
      );
      if (holder !== undefined && holder.id !== task.id) {
        throw approvalTaskState("idempotency-key-foreign");
      }
    }

    const decidedAt = new Date();
    const decided = await this.repo
      .updateWorkflowTaskDecision(tx, task.id, {
        status: decision,
        decidedBy: actor.userId,
        decidedAt,
        comment,
        decisionIdempotencyKey: input.idempotencyKey ?? null,
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) {
          throw approvalTaskState("idempotency-key-foreign");
        }
        throw error;
      });
    if (decided === undefined) throw workflowNotFound("WorkflowTask");

    // §7.1's derivation, verbatim — task `rejected` → instance
    // `rejected` (terminal — linear approval has no rework path);
    // ALL tasks `approved` → `approved`; terminal sets `completedAt`.
    const tasks = await this.repo.listWorkflowTasksByInstance(tx, instance.id);
    const derived =
      decision === "rejected"
        ? "rejected"
        : tasks.every((t) => t.status === "approved")
          ? "approved"
          : "pending";
    const derivedInstance =
      derived === "pending"
        ? instance
        : await this.repo.updateWorkflowInstanceStatus(tx, instance.id, {
            status: derived,
            completedAt: decidedAt,
          });
    if (derivedInstance === undefined) {
      throw workflowNotFound("WorkflowInstance");
    }

    await this.audit.append(
      tx,
      this.tenantId(),
      this.auditEntry(
        "workflow.task.decided",
        "workflowTask",
        task.id,
        actor,
        input.meta,
        {
          newValues: {
            workflowInstanceId: instance.id,
            subjectType: instance.subjectType,
            subjectId: instance.subjectId,
            decision,
            decidedBy: actor.userId,
            decidedAt: decidedAt.toISOString(),
            comment,
            instanceStatus: derived,
            ...(decidedAsDelegateOf !== undefined
              ? { decidedAsDelegateOf }
              : {}),
            ...(via === "override" ? { override: true } : {}),
          },
        },
      ),
    );
    return {
      task: decided,
      instance: derivedInstance,
      via,
      replayed: false,
    };
  }

  // ── cancel — the generic instance cancel ───────────────────────────

  /**
   * Instance `cancelled` + every pending task `cancelled` +
   * `workflow.instance.cancelled` audit — same tx, under the same
   * instance lock decide serializes on. §8.1's cancel spine has TWO
   * rows, and both ride this seam: `draft|submitted → cancelled`
   * (a `pending` instance) AND `approved → cancelled` (withdrawal —
   * the instance's decided task keeps its record; only pending tasks
   * cascade). `rejected`/`cancelled` instances are immutable history →
   * `WORKFLOW_INSTANCE_STATE` (409). T5's requester/admin cancel and
   * §8.3's separation cascade compose it; the subject-side writes
   * (balance restore + subject cancel + outbox) are the CALLER's
   * composition — this seam owns only the workflow rows.
   */
  async cancel(
    tx: BusinessTx,
    instanceId: string,
    actor: AuthPrincipal,
    meta?: WorkflowRequestMeta,
    opts?: { system?: boolean },
  ): Promise<{
    instance: WorkflowInstanceRow;
    cancelledTasks: WorkflowTaskRow[];
  }> {
    const instance = await this.repo.findWorkflowInstanceByIdForUpdate(
      tx,
      instanceId,
    );
    if (instance === undefined) throw workflowNotFound("WorkflowInstance");
    if (instance.status !== "pending" && instance.status !== "approved") {
      throw workflowInstanceState(instance.status);
    }
    const cancelledAt = new Date();
    const updated = await this.repo.updateWorkflowInstanceStatus(
      tx,
      instance.id,
      { status: "cancelled", completedAt: cancelledAt },
    );
    if (updated === undefined) throw workflowNotFound("WorkflowInstance");
    // Pending tasks cascade; decided/skipped rows keep their record —
    // an approved instance's task set is untouched (the decision is
    // history; the cancellation is the withdrawal).
    const cancelledTasks = await this.repo.cancelPendingWorkflowTasks(
      tx,
      instance.id,
    );
    await this.audit.append(
      tx,
      this.tenantId(),
      this.auditEntry(
        "workflow.instance.cancelled",
        "workflowInstance",
        instance.id,
        actor,
        meta,
        {
          newValues: {
            status: "cancelled",
            previousStatus: instance.status,
            // A system-driven cancel (the §8.3 separation cascade)
            // stamps no synthetic "user" — actorType goes system and
            // cancelledBy reads null (the subject-side audit carries
            // the causal actor when the event names one).
            cancelledBy: opts?.system === true ? null : actor.userId,
            cancelledAt: cancelledAt.toISOString(),
            cancelledTaskIds: cancelledTasks.map((t) => t.id),
          },
        },
        { system: opts?.system === true },
      ),
    );
    return { instance: updated, cancelledTasks };
  }

  // ── listParked — §7.3's scope-BOUNDED pool ─────────────────────────

  /**
   * The parked-task pool the ESS `/approvals` surface (T7) wires:
   * pending NULL-assignee tasks whose subject employee is covered by
   * the actor's `overridePermission` bound. The bounded holder learns
   * of NOTHING outside its bound — an unresolvable subject or an
   * unregistered subjectType answers as if the row didn't exist
   * (existence-disclosure posture, never an unfiltered pool).
   */
  async listParked(
    tx: BusinessTx,
    actor: AuthPrincipal,
  ): Promise<ParkedWorkflowTask[]> {
    const scope = await this.scope.resolve(tx, actor);
    const rows = await this.repo.listParkedWorkflowTasks(tx);
    const out: ParkedWorkflowTask[] = [];
    for (const { task, instance } of rows) {
      const entry = this.subjects.get(instance.subjectType);
      if (entry === undefined) continue;
      const subjectEmployeeId = await entry.resolveSubjectEmployeeId(
        tx,
        instance.subjectId,
      );
      if (subjectEmployeeId === undefined) continue;
      if (scopeCovers(scope, subjectEmployeeId, entry.overridePermission)) {
        out.push({ task, instance, subjectEmployeeId });
      }
    }
    return out;
  }

  // ── listDecideableTasks — §10.2's ESS inbox (the three axes) ───────

  /**
   * `GET /approvals`' task set — the pending tasks the actor may act
   * on under §7.3's SAME three axes `decide` authorizes:
   *
   *   1. ASSIGNEE — pending tasks naming the actor's linked employee;
   *   2. DELEGATE — pending tasks assigned to a delegator the actor
   *      covers TODAY under that task's binding `delegationScope`
   *      (the forward `resolveDelegationCoverage` read inverted: the
   *      delegate enumerates its covered delegators, then keeps only
   *      the tasks whose subject binding names that scope — a
   *      delegator's tasks under other scopes never resolve);
   *   3. OVERRIDE — every pending task whose resolved subject employee
   *      the actor's `overridePermission` bound covers; the parked
   *      NULL-assignee pool is inside this enumeration by
   *      construction (it is the only axis a parked task ever
   *      surfaces on).
   *
   * The union dedupes on task id (a task answerable under several
   * axes arrives once) and answers oldest-first. Each row carries
   * the subject payload through the binding's
   * `resolveSubjectSummary` — the core composes, the binding
   * renders. An unregistered subjectType or an unresolvable subject
   * drops its row (existence-disclosure — the inbox never reveals a
   * task whose subject it cannot honestly describe).
   */
  async listDecideableTasks(
    actor: AuthPrincipal,
  ): Promise<DecideableWorkflowTask[]> {
    return this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      const today = businessToday();
      const seen = new Map<string, WorkflowTaskWithInstance>();
      const offer = (rows: WorkflowTaskWithInstance[]) => {
        for (const row of rows) {
          if (!seen.has(row.task.id)) seen.set(row.task.id, row);
        }
      };
      if (scope.ownEmployeeId !== undefined) {
        // Axis 1 — assignee.
        offer(
          await this.repo.listPendingWorkflowTasksByAssignee(
            tx,
            scope.ownEmployeeId,
          ),
        );
        // Axis 2 — delegate coverage, one enumeration per registered
        // delegation scope.
        const delegationScopes = new Set(
          [...this.subjects.values()].map((b) => b.delegationScope),
        );
        for (const delegationScope of delegationScopes) {
          const delegators = await this.rowset.listDelegatorsCoveredBy(
            tx,
            scope.ownEmployeeId,
            delegationScope,
            today,
          );
          for (const delegatorId of delegators) {
            const rows = await this.repo.listPendingWorkflowTasksByAssignee(
              tx,
              delegatorId,
            );
            offer(
              rows.filter(
                (row) =>
                  this.subjects.get(row.instance.subjectType)
                    ?.delegationScope === delegationScope,
              ),
            );
          }
        }
      }
      // Axis 3 — the override bound over the full pending set (the
      // parked pool is inside by construction).
      for (const row of await this.repo.listPendingWorkflowTasks(tx)) {
        const entry = this.subjects.get(row.instance.subjectType);
        if (entry === undefined) continue;
        const subjectEmployeeId = await entry.resolveSubjectEmployeeId(
          tx,
          row.instance.subjectId,
        );
        if (subjectEmployeeId === undefined) continue;
        if (scopeCovers(scope, subjectEmployeeId, entry.overridePermission)) {
          offer([row]);
        }
      }
      const rows = [...seen.values()].sort(
        (a, b) =>
          a.task.createdAt.getTime() - b.task.createdAt.getTime() ||
          (a.task.id < b.task.id ? -1 : 1),
      );
      const out: DecideableWorkflowTask[] = [];
      for (const { task, instance } of rows) {
        const entry = this.subjects.get(instance.subjectType);
        if (entry === undefined) continue;
        const subject = await entry.resolveSubjectSummary(
          tx,
          instance.subjectId,
        );
        if (subject === undefined) continue;
        out.push({ task, instance, subject });
      }
      return out;
    });
  }

  // ── getInstance — §10.1's read-only inspection ─────────────────────

  /**
   * `GET /workflow/instances/:id` (+ tasks) — the instance read behind
   * TWO axes: `requestedBy` = the caller (the §9.2 own-record axis)
   * OR the subject employee covered by the binding's `readPermission`
   * scope. Anything else answers 404 — the anti-leak precedent: an
   * uncovered caller can never confirm the row exists.
   */
  async getInstance(
    actor: AuthPrincipal,
    id: string,
  ): Promise<{ instance: WorkflowInstanceRow; tasks: WorkflowTaskRow[] }> {
    return this.repo.withTx(async (tx) => {
      const instance = await this.repo.findWorkflowInstanceById(tx, id);
      if (instance === undefined) throw workflowNotFound("WorkflowInstance");
      let allowed = instance.requestedBy === actor.userId;
      if (!allowed) {
        const entry = this.subjects.get(instance.subjectType);
        if (entry !== undefined) {
          const subjectEmployeeId = await entry.resolveSubjectEmployeeId(
            tx,
            instance.subjectId,
          );
          if (subjectEmployeeId !== undefined) {
            const scope = await this.scope.resolve(tx, actor);
            allowed = scopeCovers(
              scope,
              subjectEmployeeId,
              entry.readPermission,
            );
          }
        }
      }
      if (!allowed) throw workflowNotFound("WorkflowInstance");
      const tasks = await this.repo.listWorkflowTasksByInstance(tx, id);
      return { instance, tasks };
    });
  }
}
