import { HttpException, Inject, Injectable } from "@nestjs/common";
import type { z } from "zod";

import {
  SEED_LEAVE_REQUEST_WORKFLOW,
  SYSTEM_PRINCIPAL_ID,
  type WorkflowGraphRows,
} from "@myofficehrm/db-business";

import {
  validateWorkflowDefinitionContent,
  validateWorkflowGraph,
  workflowDefinitionContentSchema,
  workflowGraphNodeSchema,
  workflowGraphTransitionSchema,
  WORKFLOW_SUBJECT_REGISTRY,
  type WorkflowCondition,
  type WorkflowDeliveryMode,
  type WorkflowTransitionOutcome,
  type WorkflowValidationRegistry,
} from "@myofficehrm/studio-schemas";

import { type AuditEntryInput, AuditWriter } from "../audit/audit-writer.js";
import { validationFailed } from "../auth/errors.js";
import { ConsistencyRepository } from "../consistency/consistency.repository.js";
import type { AuthPrincipal } from "../auth/principal.js";
import { ScopeResolver, scopeCovers } from "../auth/scope-resolver.js";
import { OutboxService } from "../outbox/outbox.service.js";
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
  workflowDefinitionUnavailable,
  workflowNotFound,
} from "./workflow.errors.js";
import {
  isUniqueViolation,
  WorkflowRepository,
  type WorkflowInstanceRow,
  type WorkflowNodeRow,
  type WorkflowTaskDecision,
  type WorkflowTaskRow,
  type WorkflowTaskStatus,
  type WorkflowTaskWithInstance,
} from "./workflow.repository.js";
import {
  asRecord,
  assertContextBounded,
  evaluateWorkflowCondition,
  outcomeEdge,
  runtimeGraph,
  type RuntimeGraph,
} from "./workflow-runtime.js";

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
export interface WorkflowSubjectTriggerBinding {
  eventType: string;
  /** Extract the subject id from the canonical trigger payload. The
   *  registry owns this mapping; the engine never knows payload shape. */
  extractSubjectId(payload: Record<string, unknown>): string | undefined;
}

export interface WorkflowUpdateTargetExecution {
  instance: WorkflowInstanceRow;
  node: { id: string; key: string; type: string; config: unknown };
  value: unknown;
  task?: WorkflowTaskRow | undefined;
  decision?: WorkflowTaskDecision | undefined;
  actor?: AuthPrincipal | undefined;
  /** Provenance of the approval decision that put the graph on this path.
   *  `task`/`actor` remain the current cause (for example an operational
   *  task completer); these fields always name the approval actor/task. */
  decisionTask?: WorkflowTaskRow | undefined;
  decisionActorId?: AuthPrincipal["userId"] | undefined;
  meta?: WorkflowRequestMeta | undefined;
  context: Record<string, unknown>;
}

export interface WorkflowPostTerminalExecution {
  instance: WorkflowInstanceRow;
  outcome: "approved" | "rejected" | "completed";
  task?: WorkflowTaskRow | undefined;
  decision?: WorkflowTaskDecision | undefined;
  actor?: AuthPrincipal | undefined;
  decisionTask?: WorkflowTaskRow | undefined;
  decisionActorId?: AuthPrincipal["userId"] | undefined;
  meta?: WorkflowRequestMeta | undefined;
  context: Record<string, unknown>;
}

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
  /** Approval-required subjects fail closed without a valid published
   *  approval path (workflow-reporting §6.4). */
  approvalRequired: boolean;
  deliveries: readonly WorkflowDeliveryMode[];
  events: readonly WorkflowSubjectTriggerBinding[];
  /** Mint-time minimum-necessary fact projection (§4.4). Sensitive
   *  free text is the owning module's responsibility to exclude. */
  projectConditionFacts(
    tx: BusinessTx,
    subjectId: string,
    triggerPayload: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  /** Registered update capabilities — never raw column writes. */
  updateTargets: Readonly<
    Record<
      string,
      {
        valueSchema: z.ZodType<unknown>;
        /** Set when `execute` commits terminal subject state — the leave
         *  approval application flips the request, deducts the balance, moves
         *  the presence edge, and queues the decision event. Publish/runtime
         *  validation then requires every main path from the update node to
         *  end at a `complete` terminal carrying this outcome with no human
         *  wait in between: a downstream `reject` would leave contradictory
         *  committed effects on a rejected request. */
        terminalOutcome?: "approved" | "completed";
        execute(
          tx: BusinessTx,
          input: WorkflowUpdateTargetExecution,
        ): Promise<Record<string, unknown> | void>;
      }
    >
  >;
  /** Domain hook for terminal outcomes that have no update-field node
   *  (the built-in rejection path). Runs in the same transaction. */
  postTerminal?:
    | ((tx: BusinessTx, input: WorkflowPostTerminalExecution) => Promise<void>)
    | undefined;
  /** Canonical write-spine ordering seam — the SUBJECT row's locks
   *  BEFORE the workflow-instance row lock. `decide`/`completeTask`/
   *  `cancel` invoke it ahead of `FOR UPDATE` on the instance: domain
   *  hooks (`postTerminal`, `updateTargets`) re-acquire the subject row
   *  INSIDE graph execution, so an instance-first order would deadlock
   *  against a domain leg holding the subject row while it waits on
   *  the instance. The implementation follows the domain's own order —
   *  for leave: employee → request. Bindings whose subject owns no
   *  lockable row leave it unset. */
  lockSubject?:
    ((tx: BusinessTx, subjectId: string) => Promise<unknown>) | undefined;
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

export interface WorkflowTriggerInput {
  eventType: string;
  delivery: WorkflowDeliveryMode;
  /** Durable trigger event id. Transactional producers pre-mint the id
   *  they then write onto the outbox row in the same transaction. */
  eventId: string;
  occurredAt?: Date | undefined;
  payload: Record<string, unknown>;
  subjectType: string;
  type: string;
  requestedBy?: string | null | undefined;
  createdBy?: string | null | undefined;
}

export interface WorkflowTriggerOutcome {
  instance: WorkflowInstanceRow;
  /** The first human wait row minted by the pinned graph (the approval
   *  task leave.requested must publish). Undefined only for a graph that
   *  reaches terminal/automation without human work. */
  waitTask?: WorkflowTaskRow | undefined;
  replayed: boolean;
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
    @Inject(ConsistencyRepository)
    private readonly consistency: ConsistencyRepository,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  private readonly subjects = new Map<string, WorkflowSubjectBinding>();
  private readonly outboxTriggerSubscriptions = new Set<string>();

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
    if (!binding.deliveries.includes("outbox")) return;
    for (const trigger of binding.events) {
      const key = `${binding.subjectType}:${trigger.eventType}`;
      if (this.outboxTriggerSubscriptions.has(key)) continue;
      this.outboxTriggerSubscriptions.add(key);
      this.outbox.registerHandler(trigger.eventType, (tx, event) =>
        this.handleOutboxTrigger(
          tx,
          event.type,
          event.id,
          event.occurredAt,
          asRecord(event.payload),
        ),
      );
    }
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
      actorType: system ? "system_job" : "user",
      ...(system ? {} : { actorId: actor.userId }),
      entityType,
      entityId,
      ...(meta ?? {}),
      ...extra,
    };
  }

  // ── pinned-graph trigger execution — workflow-reporting §§5–6 ─────

  /** Outbox-delivery entry point. The handler runs inside the outbox
   *  dispatch transaction; the partial unique remains the hard dedupe. */
  async handleOutboxTrigger(
    tx: BusinessTx,
    eventType: string,
    eventId: string,
    occurredAt: Date,
    payload: Record<string, unknown>,
  ): Promise<void> {
    for (const binding of this.subjects.values()) {
      if (!binding.deliveries.includes("outbox")) continue;
      if (!binding.events.some((event) => event.eventType === eventType)) {
        continue;
      }
      await this.trigger(tx, {
        eventType,
        delivery: "outbox",
        eventId,
        occurredAt,
        payload,
        subjectType: binding.subjectType,
        type: binding.type,
      });
    }
  }

  /** Invoke one registered trigger against the currently published
   *  graph. Transactional producers call this inside their write tx; the
   *  instance pins definition/version before any node executes. */
  async trigger(
    tx: BusinessTx,
    input: WorkflowTriggerInput,
  ): Promise<WorkflowTriggerOutcome> {
    const binding = this.subjectFor(input.subjectType);
    if (binding.type !== input.type) {
      throw workflowDefinitionUnavailable(
        `subject ${input.subjectType} binds ${binding.type}, not ${input.type}`,
      );
    }
    if (!binding.deliveries.includes(input.delivery)) {
      throw workflowDefinitionUnavailable(
        `delivery ${input.delivery} is not permitted for ${input.type}`,
      );
    }
    const triggerBinding = binding.events.find(
      (event) => event.eventType === input.eventType,
    );
    const subjectId = triggerBinding?.extractSubjectId(input.payload);
    if (triggerBinding === undefined || subjectId === undefined) {
      throw workflowDefinitionUnavailable(
        `trigger ${input.eventType} cannot bind ${input.subjectType}`,
      );
    }
    const published = await this.repo.findPublishedWorkflowByType(
      tx,
      input.type,
    );
    if (published === undefined) {
      throw workflowDefinitionUnavailable(
        `no published version exists for ${input.type}`,
      );
    }
    // Serialize pin acquisition with zero-reference hard delete. Holding the
    // definition row until the caller commits makes the delete-side reference
    // count observe this in-flight trigger instead of racing past it.
    const lockedDefinition = await this.repo.findWorkflowDefinitionById(
      tx,
      published.definition.id,
      true,
    );
    if (
      lockedDefinition === undefined ||
      lockedDefinition.deletedAt !== null ||
      lockedDefinition.purgedAt !== null
    ) {
      throw workflowDefinitionUnavailable(
        `no published version exists for ${input.type}`,
      );
    }
    const rows = await this.repo.loadWorkflowGraphByVersionId(
      tx,
      published.version.id,
    );
    if (rows === undefined) {
      throw workflowDefinitionUnavailable(
        `published version ${published.version.id} is unreadable`,
      );
    }
    const graph = await this.validateRuntimeGraph(tx, rows, binding);
    const triggerNode = rows.nodes.find((node) => node.type === "trigger");
    if (triggerNode === undefined) {
      throw workflowDefinitionUnavailable("the graph has no trigger node");
    }
    const facts = await binding.projectConditionFacts(
      tx,
      subjectId,
      input.payload,
    );
    const occurredAt = input.occurredAt ?? new Date();
    const context: Record<string, unknown> = {
      trigger: {
        eventId: input.eventId,
        eventType: input.eventType,
        delivery: input.delivery,
        occurredAt: occurredAt.toISOString(),
      },
      subject: { type: input.subjectType, id: subjectId },
      facts,
      nodes: {},
    };
    assertContextBounded(context);
    // Event-id replay is broader than the live-process unique: a redelivered
    // trigger after terminal completion must still answer its original process,
    // never mint a sibling. The subject history is bounded in practice and the
    // context witness is the durable dedupe key the partial unique cannot carry
    // once status leaves pending.
    const history = await this.repo.listWorkflowInstancesBySubject(
      tx,
      input.subjectType,
      subjectId,
    );
    const replay = history.find(
      (row) =>
        asRecord(asRecord(row.context)["trigger"])["eventId"] === input.eventId,
    );
    if (replay !== undefined) return { instance: replay, replayed: true };
    if (history.some((row) => row.status === "pending")) {
      throw workflowInstancePending();
    }
    let instance: WorkflowInstanceRow;
    try {
      // A nested tx is a SAVEPOINT here: the raced unique loser can roll back
      // only its insert and still read/translate inside the caller's tx. Without
      // the savepoint PostgreSQL aborts the whole write tx before the domain
      // 409 can be formed.
      instance = await tx.transaction(async (nested) =>
        this.repo.insertWorkflowInstance(nested, {
          type: input.type,
          subjectType: input.subjectType,
          subjectId,
          requestedBy: input.requestedBy ?? null,
          createdBy: input.createdBy ?? input.requestedBy ?? null,
          workflowDefinitionId: published.definition.id,
          workflowVersionId: published.version.id,
          currentNodeId: null,
          context,
        }),
      );
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const existing = await this.repo.findPendingWorkflowInstanceBySubject(
        tx,
        input.subjectType,
        subjectId,
      );
      const existingTrigger = asRecord(asRecord(existing?.context)["trigger"]);
      if (
        existing !== undefined &&
        existingTrigger["eventId"] === input.eventId
      ) {
        return { instance: existing, replayed: true };
      }
      throw workflowInstancePending();
    }
    const startedAt = new Date();
    // Start attribution is the INITIATING actor (`createdBy` — e.g. the
    // leave administrator filing on an employee's behalf), never the
    // beneficiary's linked login (`requestedBy` — subject metadata). The
    // fallback chain mirrors the instance row's own createdBy write;
    // genuinely actorless triggers keep system attribution.
    const startedActorId = input.createdBy ?? input.requestedBy ?? null;
    await this.audit.append(tx, this.tenantId(), {
      action: "workflow.instance.started",
      ...(startedActorId !== null
        ? { actorId: startedActorId, actorType: "user" as const }
        : { actorType: "system_job" as const }),
      entityType: "workflowInstance",
      entityId: instance.id,
      newValues: {
        workflowDefinitionId: published.definition.id,
        workflowVersionId: published.version.id,
        type: input.type,
        subjectType: input.subjectType,
        subjectId,
        eventType: input.eventType,
        delivery: input.delivery,
        triggerEventId: input.eventId,
        startedAt: startedAt.toISOString(),
      },
    });
    await this.outbox.append(tx, this.tenantId(), {
      type: "workflow.instance.started",
      occurredAt: startedAt,
      payload: {
        tenant_id: this.tenantId(),
        workflowInstanceId: instance.id,
        workflowDefinitionId: published.definition.id,
        workflowVersionId: published.version.id,
        type: input.type,
        subjectType: input.subjectType,
        subjectId,
        employeeId: asRecord(context["facts"])["subjectEmployeeId"],
        // The initiating actor + the beneficiary as separate fields —
        // same attribution rule as the start audit beside it.
        actorId: startedActorId,
        requestedBy: input.requestedBy ?? null,
        eventType: input.eventType,
        delivery: input.delivery,
        triggerEventId: input.eventId,
      },
    });
    return this.executeGraphFrom(tx, binding, graph, instance, triggerNode, {});
  }

  /** Consistency-scan seam: validate ONE pinned version against the live
   *  registry without executing or repairing anything. The scan owns the
   *  finding journal; this method only answers validity plus the first
   *  fail-closed reason. */
  async inspectWorkflowVersion(
    tx: BusinessTx,
    workflowVersionId: string,
  ): Promise<
    | { valid: true; definitionId: string; type: string; subjectType: string }
    | {
        valid: false;
        definitionId?: string;
        type?: string;
        subjectType?: string;
        reason: string;
      }
  > {
    const rows = await this.repo.loadWorkflowGraphByVersionId(
      tx,
      workflowVersionId,
    );
    if (rows === undefined) {
      return { valid: false, reason: "pinned workflow version is unreadable" };
    }
    const binding = this.subjects.get(rows.definition.subjectType);
    if (binding === undefined) {
      return {
        valid: false,
        definitionId: rows.definition.id,
        type: rows.definition.type,
        subjectType: rows.definition.subjectType,
        reason: "subject type is absent from the live runtime registry",
      };
    }
    try {
      await this.validateRuntimeGraph(tx, rows, binding);
      return {
        valid: true,
        definitionId: rows.definition.id,
        type: rows.definition.type,
        subjectType: rows.definition.subjectType,
      };
    } catch (error) {
      if (error instanceof HttpException) {
        const response = error.getResponse() as { message?: unknown };
        return {
          valid: false,
          definitionId: rows.definition.id,
          type: rows.definition.type,
          subjectType: rows.definition.subjectType,
          reason:
            typeof response["message"] === "string"
              ? response["message"]
              : error.message,
        };
      }
      throw error;
    }
  }

  /** §7 step 5's pin target — the seeded `leave.request` definition's
   *  ORIGINAL version, published or superseded alike. Legacy rows
   *  predate every revision, so resolving the CURRENTLY published graph
   *  (`findPublishedWorkflowByType`) would re-route their history
   *  through a newer publication; the seeded definition's key +
   *  version 1 are the durable identity the migration stamped. */
  private async loadBuiltInWorkflowGraph(
    tx: BusinessTx,
    binding: WorkflowSubjectBinding,
  ): Promise<WorkflowGraphRows | undefined> {
    const definition = await this.repo.findWorkflowDefinitionByKey(
      tx,
      SEED_LEAVE_REQUEST_WORKFLOW.definition.key,
    );
    if (
      definition === undefined ||
      definition.type !== binding.type ||
      definition.subjectType !== binding.subjectType
    ) {
      return undefined;
    }
    const original = (
      await this.repo.listWorkflowVersionsByDefinition(tx, definition.id)
    ).find((row) => row.version === SEED_LEAVE_REQUEST_WORKFLOW.version);
    if (original === undefined) return undefined;
    return this.repo.loadWorkflowGraphByVersionId(tx, original.id);
  }

  /** workflow-reporting §7 step 5's bounded temporary converger. It only
   *  fills NULL pins — never re-mints tasks, never replays decisions, never
   *  emits notifications — so batch boundaries and re-runs are no-ops on
   *  converged rows. W4-clean retirement candidate. */
  async backfillLegacyRows(
    tx: BusinessTx,
    limit = 500,
  ): Promise<{
    instancesPinned: number;
    tasksPinned: number;
    remainingInstances: number;
    remainingTasks: number;
  }> {
    const binding = this.subjects.get("leaveRequest");
    if (binding === undefined) {
      throw new Error("leaveRequest workflow binding is not registered");
    }
    let instancesPinned = 0;
    let tasksPinned = 0;
    const legacyInstances = await this.repo.listLegacyWorkflowInstances(tx, {
      limit,
    });
    const legacyTasks = await this.repo.listLegacyWorkflowTasks(tx, { limit });
    const remaining = async () => ({
      instancesPinned,
      tasksPinned,
      remainingInstances: (
        await this.repo.listLegacyWorkflowInstances(tx, { limit: 1 })
      ).length,
      remainingTasks: (
        await this.repo.listLegacyWorkflowTasks(tx, { limit: 1 })
      ).filter((task) => task.kind === "approval").length,
    });
    if (legacyInstances.length === 0 && legacyTasks.length === 0) {
      return remaining();
    }
    // The converger is read-only with respect to definitions. Provisioning and
    // migrations own the published built-in; a hard-deleted graph must never
    // reappear just because the recurring backfill ran. And the pin targets
    // the BUILT-IN version — legacy rows predate every revision, so the
    // currently published one must never capture their history.
    const rows = await this.loadBuiltInWorkflowGraph(tx, binding);
    if (rows === undefined) return remaining();
    const approvalNode = rows.nodes.find(
      (node) => node.key === "manager-approval",
    );
    if (approvalNode === undefined) {
      throw workflowDefinitionUnavailable(
        "the built-in graph has no manager-approval node",
      );
    }
    for (const instance of legacyInstances) {
      const existing = asRecord(instance.context);
      const facts = asRecord(existing["facts"]);
      const context =
        facts["subjectEmployeeId"] === undefined
          ? {
              trigger: {
                eventId: null,
                eventType: "leave.requested",
                delivery: "transactional",
                occurredAt: instance.createdAt.toISOString(),
              },
              subject: { type: instance.subjectType, id: instance.subjectId },
              facts: await binding.projectConditionFacts(
                tx,
                instance.subjectId,
                {},
              ),
              nodes: {},
              migration: {
                legacyBackfill: true,
                source: "workflow.legacy-backfill",
              },
            }
          : {
              ...existing,
              migration: {
                ...asRecord(existing["migration"]),
                legacyBackfill: true,
                source: "workflow.legacy-backfill",
              },
            };
      assertContextBounded(context);
      const pinned = await this.repo.backfillWorkflowInstancePins(
        tx,
        instance.id,
        {
          workflowDefinitionId: rows.definition.id,
          workflowVersionId: rows.version.id,
          currentNodeId: instance.status === "pending" ? approvalNode.id : null,
          context,
        },
      );
      if (pinned !== undefined) instancesPinned += 1;
    }
    for (const task of legacyTasks) {
      const joined = await this.repo.findWorkflowTaskWithInstance(tx, task.id);
      if (
        joined !== undefined &&
        joined.instance.type === "leave.request" &&
        joined.instance.subjectType === "leaveRequest" &&
        task.kind === "approval"
      ) {
        const pinned = await this.repo.backfillWorkflowTaskNode(
          tx,
          task.id,
          approvalNode.id,
        );
        if (pinned !== undefined) tasksPinned += 1;
      }
    }
    return remaining();
  }

  /** Build the live validation registry the publish/import/editor gates
   *  consume. Runtime bindings are the executable registry; the static
   *  declarative entry supplies fact/source metadata. A registered runtime
   *  subject missing its static half still appears with closed fallback
   *  source vocabularies and is rejected by the validator's unresolved-pair
   *  checks rather than silently widening the grammar. */
  private async buildValidationRegistry(
    tx: BusinessTx,
    nodes: readonly { config: unknown }[],
  ): Promise<WorkflowValidationRegistry> {
    const subjects = [...this.subjects.values()].map((registered) => {
      const staticEntry = WORKFLOW_SUBJECT_REGISTRY.find(
        (subject) => subject.subjectType === registered.subjectType,
      );
      return {
        subjectType: registered.subjectType,
        type: registered.type,
        approvalRequired: registered.approvalRequired,
        deliveries: registered.deliveries,
        events: registered.events.map((event) => ({
          eventType: event.eventType,
          factProjection: {},
        })),
        factProjection: staticEntry?.factProjection ?? {},
        updateTargets: Object.fromEntries(
          Object.entries(registered.updateTargets).map(([key, target]) => [
            key,
            {
              valueSchema: target.valueSchema,
              ...(target.terminalOutcome === undefined
                ? {}
                : { terminalOutcome: target.terminalOutcome }),
            },
          ]),
        ),
        assigneeSources: staticEntry?.assigneeSources ?? [
          "subject-manager",
          "employee",
          "permission",
        ],
        recipientSources: staticEntry?.recipientSources ?? [
          "requester",
          "assignee",
          "employee",
          "permission",
          "delegates",
        ],
      };
    });
    return {
      subjects,
      permissionKeys: await this.repo.listPermissionKeys(tx),
      // P5-T3 has no tenant-authored template surface; the seeded keys are
      // the code-owned fallback vocabulary the consumer renders even when a
      // tenant deleted its editable copy row.
      notificationTemplateKeys: [
        "leave.requested",
        "leave.approved",
        "leave.rejected",
        "leave.cancelled",
        "document.expiring",
        "workflow.task.reminded",
        "workflow.task.timed-out",
        "workflow.task.escalated",
      ],
      liveEmployeeIds: await this.liveReferencedEmployeeIds(tx, nodes),
    };
  }

  /** Editor/publish/import validation over portable content. This is the
   *  same live registry runtime revalidation uses; there is no parallel
   *  admin-only grammar. Shape errors stop at grammar decode, semantic and
   *  registry issues keep the validator's exact path arrays for the API's
   *  path-mapped diagnostics. */
  async validateDefinitionContent(
    tx: BusinessTx,
    content: unknown,
  ): Promise<ReturnType<typeof validateWorkflowDefinitionContent>> {
    const parsed = workflowDefinitionContentSchema.safeParse(content);
    if (!parsed.success) {
      return validateWorkflowDefinitionContent(content, {
        subjects: [],
        permissionKeys: [],
        notificationTemplateKeys: [],
        liveEmployeeIds: [],
      });
    }
    const registry = await this.buildValidationRegistry(tx, parsed.data.nodes);
    return validateWorkflowDefinitionContent(parsed.data, registry);
  }

  /** Runtime revalidation of the pinned graph against the live code
   *  registry. A registry shrink is fail-closed here — never a silent
   *  node skip. The pure validator also proves the §4.3 graph invariants. */
  private async validateRuntimeGraph(
    tx: BusinessTx,
    rows: NonNullable<
      Awaited<ReturnType<WorkflowRepository["loadWorkflowGraphByVersionId"]>>
    >,
    binding: WorkflowSubjectBinding,
  ): Promise<RuntimeGraph> {
    const graph = runtimeGraph(rows);
    if (graph === undefined) {
      throw workflowDefinitionUnavailable(
        "a transition references a missing node",
      );
    }
    // Pinned rows ride the same closed grammar as publish-time content — a
    // config outside the strict schema is unreadable, never coerced.
    const nodes = rows.nodes.map((node) => {
      const parsed = workflowGraphNodeSchema.safeParse({
        key: node.key,
        type: node.type,
        config: node.config,
      });
      if (!parsed.success) {
        const first = parsed.error.issues[0];
        throw workflowDefinitionUnavailable(
          `pinned node ${node.key} fails the closed grammar (${first?.path.join(".") ?? "config"}: ${first?.message ?? "invalid"})`,
        );
      }
      return parsed.data;
    });
    for (const edge of graph.transitions) {
      const parsed = workflowGraphTransitionSchema.safeParse({
        fromKey: edge.fromKey,
        toKey: edge.toKey,
        outcome: edge.outcome,
      });
      if (!parsed.success) {
        throw workflowDefinitionUnavailable(
          `pinned transition ${edge.fromKey} → ${edge.toKey} fails the closed grammar`,
        );
      }
    }
    const staticSubject = WORKFLOW_SUBJECT_REGISTRY.find(
      (subject) => subject.subjectType === binding.subjectType,
    );
    const registry = await this.buildValidationRegistry(tx, rows.nodes);
    const issues = validateWorkflowGraph({
      definition: {
        name: rows.definition.name,
        description: rows.definition.description,
        type: rows.definition.type,
        subjectType: rows.definition.subjectType,
      },
      nodes,
      transitions: graph.transitions.map((edge) => ({
        fromKey: edge.fromKey,
        toKey: edge.toKey,
        outcome: edge.outcome as WorkflowTransitionOutcome,
      })),
      registry,
    });
    if (staticSubject === undefined) {
      throw workflowDefinitionUnavailable(
        `subject ${binding.subjectType} is absent from the declarative registry`,
      );
    }
    if (issues.length > 0) {
      const first = issues[0]!;
      throw workflowDefinitionUnavailable(`${first.code}: ${first.message}`);
    }
    return graph;
  }

  /** Employee literals referenced by assignee/recipient config. Runtime
   *  validation proves the reference exists; separated employees are still
   *  valid historical/pinned references because assignee resolution itself
   *  live-checks and parks instead of executing a stale assignment. */
  private async liveReferencedEmployeeIds(
    tx: BusinessTx,
    nodes: readonly { config: unknown }[],
  ): Promise<string[]> {
    const referenced = new Set<string>();
    for (const node of nodes) {
      const config = asRecord(node.config);
      const assignee = asRecord(config["assignee"]);
      if (typeof assignee["employeeId"] === "string") {
        referenced.add(assignee["employeeId"]);
      }
      if (Array.isArray(config["recipients"])) {
        for (const recipient of config["recipients"]) {
          const employeeId = asRecord(recipient)["employeeId"];
          if (typeof employeeId === "string") referenced.add(employeeId);
        }
      }
    }
    const live: string[] = [];
    for (const employeeId of referenced) {
      const employee = await this.employees.findEmployeeById(tx, employeeId);
      if (employee !== undefined && employee.deletedAt === null)
        live.push(employeeId);
    }
    return live;
  }

  /** Approval provenance survives intervening human waits in instance context.
   *  A later operational completer resumes the graph, but domain writes still
   *  name the approval task/actor that selected this branch. */
  private async decisionCauseFromContext(
    tx: BusinessTx,
    instanceId: string,
    context: Record<string, unknown>,
  ): Promise<
    | {
        task: WorkflowTaskRow;
        decision: WorkflowTaskDecision;
        actorId: AuthPrincipal["userId"];
      }
    | undefined
  > {
    const stored = asRecord(context["decision"]);
    const taskId = stored["taskId"];
    const decision = stored["outcome"];
    const actorId = stored["actorId"];
    if (
      typeof taskId !== "string" ||
      (decision !== "approved" && decision !== "rejected") ||
      typeof actorId !== "string"
    ) {
      return undefined;
    }
    const task = await this.repo.findWorkflowTaskById(tx, taskId);
    if (
      task === undefined ||
      task.workflowInstanceId !== instanceId ||
      task.kind !== "approval" ||
      task.status !== decision
    ) {
      return undefined;
    }
    return {
      task,
      decision,
      actorId: actorId as AuthPrincipal["userId"],
    };
  }

  /** Execute automated nodes synchronously until a human wait/terminal.
   *  Every write rides the caller's transaction; failure rolls the whole
   *  trigger/decision transition back (§6.4). */
  private async executeGraphFrom(
    tx: BusinessTx,
    binding: WorkflowSubjectBinding,
    graph: RuntimeGraph,
    instance: WorkflowInstanceRow,
    startNode: { id: string; key: string; type: string; config: unknown },
    cause: {
      task?: WorkflowTaskRow | undefined;
      decision?: WorkflowTaskDecision | undefined;
      actor?: AuthPrincipal | undefined;
      decisionTask?: WorkflowTaskRow | undefined;
      decisionActorId?: AuthPrincipal["userId"] | undefined;
      meta?: WorkflowRequestMeta | undefined;
    },
  ): Promise<WorkflowTriggerOutcome> {
    let node = startNode;
    const current = instance;
    let context = asRecord(instance.context);
    const storedDecision = await this.decisionCauseFromContext(
      tx,
      instance.id,
      context,
    );
    const decisionCause =
      cause.decisionTask !== undefined &&
      cause.decision !== undefined &&
      cause.decisionActorId !== undefined
        ? {
            task: cause.decisionTask,
            decision: cause.decision,
            actorId: cause.decisionActorId,
          }
        : storedDecision;
    let sequence = await this.repo.latestWorkflowTaskSequence(tx, instance.id);
    for (let steps = 0; steps <= graph.rows.nodes.length + 2; steps += 1) {
      const follow = (outcome: string) => {
        const edge = outcomeEdge(graph, node.id, outcome);
        const target =
          edge === undefined ? undefined : graph.nodesById.get(edge.toNodeId);
        if (edge === undefined || target === undefined) {
          throw workflowDefinitionUnavailable(
            `node ${node.key} has no executable ${outcome} edge`,
          );
        }
        node = target;
      };
      if (node.type === "trigger") {
        follow("always");
        continue;
      }
      if (node.type === "condition") {
        follow(
          evaluateWorkflowCondition(node.config as never, context)
            ? "true"
            : "false",
        );
        continue;
      }
      if (node.type === "approval" || node.type === "create-task") {
        const config = asRecord(node.config);
        const assignee = asRecord(config["assignee"]);
        const assigneeEmployeeId = await this.resolveNodeAssignee(
          tx,
          binding,
          current,
          assignee,
        );
        const now = new Date();
        const sla = asRecord(config["sla"]);
        const afterHours =
          typeof sla["afterHours"] === "number" ? sla["afterHours"] : undefined;
        const dueInHours =
          typeof config["dueInHours"] === "number"
            ? config["dueInHours"]
            : undefined;
        const waitTask = await this.repo.insertWorkflowTask(tx, {
          workflowInstanceId: instance.id,
          workflowNodeId: node.id,
          sequence: sequence + 1,
          kind: node.type,
          title: typeof config["title"] === "string" ? config["title"] : null,
          instructions:
            typeof config["instructions"] === "string"
              ? config["instructions"]
              : null,
          assigneeEmployeeId,
          dueAt:
            dueInHours === undefined
              ? null
              : new Date(now.getTime() + dueInHours * 3_600_000),
          reminderDueAt:
            node.type === "approval" && afterHours !== undefined
              ? new Date(now.getTime() + afterHours * 3_600_000)
              : null,
          timeoutDueAt:
            node.type === "approval" && afterHours !== undefined
              ? new Date(now.getTime() + afterHours * 2 * 3_600_000)
              : null,
          createdBy: current.createdBy,
          createdAt: now,
        });
        sequence += 1;
        if (decisionCause !== undefined) {
          context = {
            ...context,
            decision: {
              taskId: decisionCause.task.id,
              outcome: decisionCause.decision,
              actorId: decisionCause.actorId,
              decidedAt: decisionCause.task.decidedAt?.toISOString() ?? null,
            },
          };
        }
        assertContextBounded(context);
        const updated = await this.repo.updateWorkflowInstanceRuntime(
          tx,
          instance.id,
          {
            currentNodeId: node.id,
            context,
          },
        );
        if (updated === undefined) throw workflowNotFound("WorkflowInstance");
        await this.audit.append(tx, this.tenantId(), {
          action: "workflow.task.assigned",
          actorType: "system_job",
          entityType: "workflowTask",
          entityId: waitTask.id,
          newValues: {
            workflowInstanceId: instance.id,
            workflowNodeId: node.id,
            nodeKey: node.key,
            kind: waitTask.kind,
            assigneeEmployeeId,
            dueAt: waitTask.dueAt?.toISOString() ?? null,
            assignedAt: now.toISOString(),
          },
        });
        await this.outbox.append(tx, this.tenantId(), {
          type: "workflow.task.assigned",
          occurredAt: now,
          payload: {
            tenant_id: this.tenantId(),
            workflowTaskId: waitTask.id,
            workflowInstanceId: instance.id,
            workflowVersionId: current.workflowVersionId,
            workflowNodeId: node.id,
            nodeKey: node.key,
            kind: waitTask.kind,
            assigneeEmployeeId,
            subjectType: current.subjectType,
            subjectId: current.subjectId,
            employeeId: asRecord(context["facts"])["subjectEmployeeId"],
            dueAt: waitTask.dueAt?.toISOString() ?? null,
          },
        });
        return { instance: updated, waitTask, replayed: false };
      }
      if (node.type === "update-field") {
        const config = asRecord(node.config);
        const targetKey =
          typeof config["target"] === "string" ? config["target"] : "";
        const target = binding.updateTargets[targetKey];
        if (target === undefined) {
          throw workflowDefinitionUnavailable(
            `update target ${targetKey} is absent from the live registry`,
          );
        }
        if (!target.valueSchema.safeParse(config["value"]).success) {
          throw workflowDefinitionUnavailable(
            `update target ${targetKey} literal no longer validates`,
          );
        }
        const output = await target.execute(tx, {
          instance: current,
          node,
          value: config["value"],
          task: cause.task,
          decision: cause.decision,
          actor: cause.actor,
          decisionTask: decisionCause?.task,
          decisionActorId: decisionCause?.actorId,
          meta: cause.meta,
          context,
        });
        sequence += 1;
        const now = new Date();
        const record = await this.repo.insertWorkflowTask(tx, {
          workflowInstanceId: instance.id,
          workflowNodeId: node.id,
          sequence,
          kind: "update-field",
          status: "completed",
          completedAt: now,
          completedBy: null,
          createdBy: current.createdBy,
          createdAt: now,
        });
        await this.audit.append(tx, this.tenantId(), {
          action: "workflow.task.completed",
          actorType: "system_job",
          entityType: "workflowTask",
          entityId: record.id,
          newValues: {
            workflowInstanceId: instance.id,
            workflowNodeId: node.id,
            nodeKey: node.key,
            kind: record.kind,
            completedAt: now.toISOString(),
          },
        });
        await this.outbox.append(tx, this.tenantId(), {
          type: "workflow.task.completed",
          occurredAt: now,
          payload: {
            tenant_id: this.tenantId(),
            workflowTaskId: record.id,
            workflowInstanceId: instance.id,
            workflowVersionId: current.workflowVersionId,
            workflowNodeId: node.id,
            nodeKey: node.key,
            kind: record.kind,
            subjectType: current.subjectType,
            subjectId: current.subjectId,
            employeeId: asRecord(context["facts"])["subjectEmployeeId"],
            completedBy: null,
          },
        });
        context = {
          ...context,
          nodes: {
            ...asRecord(context["nodes"]),
            [node.key]: { executedAt: now.toISOString(), ...(output ?? {}) },
          },
        };
        assertContextBounded(context);
        follow("always");
        continue;
      }
      if (node.type === "notification") {
        const config = asRecord(node.config);
        sequence += 1;
        const now = new Date();
        const record = await this.repo.insertWorkflowTask(tx, {
          workflowInstanceId: instance.id,
          workflowNodeId: node.id,
          sequence,
          kind: "notification",
          createdBy: current.createdBy,
          createdAt: now,
        });
        await this.outbox.append(tx, this.tenantId(), {
          type: "workflow.notification.requested",
          payload: {
            tenant_id: this.tenantId(),
            workflowInstanceId: instance.id,
            workflowVersionId: current.workflowVersionId,
            workflowNodeId: node.id,
            executionTaskId: record.id,
            templateKey: config["templateKey"],
            recipientSources: config["recipients"],
            subjectType: current.subjectType,
            subjectId: current.subjectId,
            // Top-level subject employee ref — the erasure lane's
            // outbox rule matches payload->>'employeeId'; nesting it
            // inside facts would strand personal data (the facts carry
            // leave dates/amounts) past an erasure.
            employeeId: asRecord(context["facts"])["subjectEmployeeId"],
            facts: asRecord(context["facts"]),
            trigger: asRecord(context["trigger"]),
            // The CURRENT causing task (an operational create-task on the
            // completion path) rides a separate field — `decisionTaskId`
            // stays pure approval provenance for the worker's decision-
            // scoped dedupe; task-relative recipient sources fall back to
            // the current task when no approval exists yet.
            taskId: cause.task?.id ?? null,
            decisionTaskId: decisionCause?.task.id ?? null,
            decision: decisionCause?.decision ?? null,
            decidedBy: decisionCause?.actorId ?? null,
          },
        });
        await this.repo.completeWorkflowTask(tx, record.id, {
          completedAt: now,
          completedBy: null,
        });
        await this.audit.append(tx, this.tenantId(), {
          action: "workflow.task.completed",
          actorType: "system_job",
          entityType: "workflowTask",
          entityId: record.id,
          newValues: {
            workflowInstanceId: instance.id,
            workflowNodeId: node.id,
            nodeKey: node.key,
            kind: record.kind,
            completedAt: now.toISOString(),
          },
        });
        await this.outbox.append(tx, this.tenantId(), {
          type: "workflow.task.completed",
          occurredAt: now,
          payload: {
            tenant_id: this.tenantId(),
            workflowTaskId: record.id,
            workflowInstanceId: instance.id,
            workflowVersionId: current.workflowVersionId,
            workflowNodeId: node.id,
            nodeKey: node.key,
            kind: record.kind,
            subjectType: current.subjectType,
            subjectId: current.subjectId,
            employeeId: asRecord(context["facts"])["subjectEmployeeId"],
            completedBy: null,
          },
        });
        context = {
          ...context,
          nodes: {
            ...asRecord(context["nodes"]),
            [node.key]: {
              executedAt: now.toISOString(),
              executionTaskId: record.id,
            },
          },
        };
        assertContextBounded(context);
        follow("always");
        continue;
      }
      if (node.type === "reject" || node.type === "complete") {
        const config = asRecord(node.config);
        const outcome =
          node.type === "reject"
            ? "rejected"
            : config["outcome"] === "completed"
              ? "completed"
              : "approved";
        const now = new Date();
        context = {
          ...context,
          nodes: {
            ...asRecord(context["nodes"]),
            [node.key]: {
              terminatedAt: now.toISOString(),
              ...(node.type === "reject"
                ? { reason: config["reason"] ?? null }
                : {}),
            },
          },
        };
        assertContextBounded(context);
        const terminal = await this.repo.updateWorkflowInstanceTerminal(
          tx,
          instance.id,
          {
            status: outcome,
            completedAt: now,
            context,
          },
        );
        if (terminal === undefined) throw workflowNotFound("WorkflowInstance");
        const terminalEvent =
          outcome === "rejected"
            ? "workflow.instance.rejected"
            : "workflow.instance.completed";
        await this.audit.append(tx, this.tenantId(), {
          action: terminalEvent,
          actorType: cause.actor === undefined ? "system_job" : "user",
          ...(cause.actor === undefined ? {} : { actorId: cause.actor.userId }),
          entityType: "workflowInstance",
          entityId: terminal.id,
          newValues: {
            status: outcome,
            workflowNodeId: node.id,
            nodeKey: node.key,
            completedAt: now.toISOString(),
            causeTaskId: cause.task?.id ?? null,
          },
        });
        await this.outbox.append(tx, this.tenantId(), {
          type: terminalEvent,
          occurredAt: now,
          payload: {
            tenant_id: this.tenantId(),
            workflowInstanceId: terminal.id,
            workflowDefinitionId: terminal.workflowDefinitionId,
            workflowVersionId: terminal.workflowVersionId,
            type: terminal.type,
            subjectType: terminal.subjectType,
            subjectId: terminal.subjectId,
            employeeId: asRecord(context["facts"])["subjectEmployeeId"],
            status: outcome,
            workflowNodeId: node.id,
            nodeKey: node.key,
            causeTaskId: cause.task?.id ?? null,
            decision: cause.decision ?? null,
          },
        });
        await binding.postTerminal?.(tx, {
          instance: terminal,
          outcome,
          task: cause.task,
          decision: cause.decision,
          actor: cause.actor,
          decisionTask: decisionCause?.task,
          decisionActorId: decisionCause?.actorId,
          meta: cause.meta,
          context,
        });
        return { instance: terminal, replayed: false };
      }
      throw workflowDefinitionUnavailable(
        `node ${node.key} (${node.type}) is not executable on the main path in P5-T3`,
      );
    }
    throw workflowDefinitionUnavailable("graph execution did not converge");
  }

  /** Closed assignee vocabulary (§5.3): subject-manager uses the binding;
   *  employee is live-checked; permission intentionally parks at mint. */
  private async resolveNodeAssignee(
    tx: BusinessTx,
    binding: WorkflowSubjectBinding,
    instance: WorkflowInstanceRow,
    assignee: Record<string, unknown>,
  ): Promise<string | null> {
    const candidate =
      assignee["type"] === "subject-manager"
        ? await binding.resolveAssigneeEmployeeId(tx, instance.subjectId)
        : assignee["type"] === "employee" &&
            typeof assignee["employeeId"] === "string"
          ? assignee["employeeId"]
          : undefined;
    if (candidate === undefined) return null;
    const employee = await this.employees.findEmployeeById(tx, candidate);
    if (
      employee !== undefined &&
      employee.deletedAt === null &&
      employee.status !== "separated"
    ) {
      return candidate;
    }
    return null;
  }

  // ── workflow.sla — §8.3/§8.4's sweep + bounded side branch ───────

  /** Claim due SLA candidates in the index-shaped small batch. The rows
   *  are candidates only: `processSlaTask` rechecks every state predicate
   *  under the instance lock before it stamps or emits anything. */
  async listDueSlaTasks(
    tx: BusinessTx,
    now: Date,
    limit = 25,
    excludeIds: readonly string[] = [],
  ): Promise<WorkflowTaskRow[]> {
    const reminders = await this.repo.listDueWorkflowReminderTasks(
      tx,
      now,
      limit,
      excludeIds,
    );
    const timeouts = await this.repo.listDueWorkflowTimeoutTasks(
      tx,
      now,
      limit,
      excludeIds,
    );
    const merged = new Map<string, WorkflowTaskRow>();
    for (const row of [...reminders, ...timeouts]) merged.set(row.id, row);
    return [...merged.values()]
      .sort((a, b) => {
        const dueA = Math.min(
          a.reminderDueAt?.getTime() ?? Number.MAX_SAFE_INTEGER,
          a.timeoutDueAt?.getTime() ?? Number.MAX_SAFE_INTEGER,
        );
        const dueB = Math.min(
          b.reminderDueAt?.getTime() ?? Number.MAX_SAFE_INTEGER,
          b.timeoutDueAt?.getTime() ?? Number.MAX_SAFE_INTEGER,
        );
        return dueA - dueB || (a.id < b.id ? -1 : 1);
      })
      .slice(0, limit);
  }

  /** Process ONE claimed approval task. The instance row lock is the race
   *  boundary: a decision/cancel that committed between claim and execution
   *  makes this method a no-op. Once-only is state (`remindedAt` /
   *  `timedOutAt` / `escalatedAt`), never schedule arithmetic. */
  async processSlaTask(
    tx: BusinessTx,
    taskId: string,
    now: Date,
  ): Promise<{
    noOp: boolean;
    reminded: boolean;
    timedOut: boolean;
    timeoutBranchExecuted: boolean;
    escalated: boolean;
  }> {
    const result = {
      noOp: false,
      reminded: false,
      timedOut: false,
      timeoutBranchExecuted: false,
      escalated: false,
    };
    const joined = await this.repo.findWorkflowTaskWithInstance(tx, taskId);
    if (joined === undefined) {
      result.noOp = true;
      return result;
    }
    const locked = await this.repo.findWorkflowInstanceByIdForUpdate(
      tx,
      joined.instance.id,
    );
    if (locked === undefined) {
      result.noOp = true;
      return result;
    }
    let task = await this.repo.findWorkflowTaskById(tx, taskId);
    if (
      task === undefined ||
      task.workflowInstanceId !== locked.id ||
      task.kind !== "approval" ||
      task.status !== "pending" ||
      locked.status !== "pending"
    ) {
      result.noOp = true;
      return result;
    }
    const entry = this.subjectFor(locked.subjectType);

    // Reminder at T — assignee + the delegates covering RIGHT NOW (the
    // execution-time Phase-3 rule), stamped in the same transaction as
    // its audit row and outbox event.
    if (
      task.reminderDueAt !== null &&
      task.reminderDueAt.getTime() <= now.getTime() &&
      task.remindedAt === null
    ) {
      const stamped = await this.repo.stampWorkflowTaskReminder(
        tx,
        task.id,
        now,
      );
      if (stamped !== undefined) {
        task = stamped;
        const recipients = await this.resolveReminderRecipients(
          tx,
          task,
          entry,
        );
        await this.appendSlaAuditAndEvent(tx, locked, task, {
          action: "workflow.task.reminded",
          occurredAt: now,
          recipientEmployeeIds: recipients,
          values: {
            remindedAt: now.toISOString(),
            reminderDueAt: task.reminderDueAt?.toISOString() ?? null,
            assigneeEmployeeId: task.assigneeEmployeeId,
            recipientEmployeeIds: recipients,
          },
        });
        result.reminded = true;
      }
    }

    // Timeout at 2T — timeout never auto-decides. Even when the pinned
    // node has no `timeout` edge, the visit is stamped/audited so the
    // due-row claim cannot hot-loop forever; only the side branch is
    // conditional on the edge (§8.3's terminal sentence).
    if (
      task.timeoutDueAt !== null &&
      task.timeoutDueAt.getTime() <= now.getTime() &&
      task.timedOutAt === null
    ) {
      const stamped = await this.repo.stampWorkflowTaskTimeout(
        tx,
        task.id,
        now,
      );
      if (stamped !== undefined) {
        task = stamped;
        result.timedOut = true;
        let branchGraph: RuntimeGraph | undefined;
        let branchStart: WorkflowNodeRow | undefined;
        if (locked.workflowVersionId !== null && task.workflowNodeId !== null) {
          const rows = await this.repo.loadWorkflowGraphByVersionId(
            tx,
            locked.workflowVersionId,
          );
          if (rows === undefined) {
            throw workflowDefinitionUnavailable(
              "the pinned SLA graph is unreadable",
            );
          }
          const graph = await this.validateRuntimeGraph(tx, rows, entry);
          const approvalNode = graph.nodesById.get(task.workflowNodeId);
          if (approvalNode === undefined || approvalNode.type !== "approval") {
            throw workflowDefinitionUnavailable(
              "the SLA task does not pin a resolvable approval node",
            );
          }
          const timeoutEdge = outcomeEdge(graph, approvalNode.id, "timeout");
          branchGraph = graph;
          branchStart =
            timeoutEdge === undefined
              ? undefined
              : graph.nodesById.get(timeoutEdge.toNodeId);
        }
        const branchExecuted =
          branchGraph !== undefined && branchStart !== undefined;
        // The timeout fact is causal parent of the branch: audit/event order
        // inside the transaction mirrors that causality before any escalation
        // rows the branch may append.
        await this.appendSlaAuditAndEvent(tx, locked, task, {
          action: "workflow.task.timed-out",
          occurredAt: now,
          recipientEmployeeIds: [],
          values: {
            timedOutAt: now.toISOString(),
            timeoutDueAt: task.timeoutDueAt?.toISOString() ?? null,
            assigneeEmployeeId: task.assigneeEmployeeId,
            branchExecuted,
          },
        });
        if (branchGraph !== undefined && branchStart !== undefined) {
          const branch = await this.executeSlaBranch(tx, {
            binding: entry,
            graph: branchGraph,
            instance: locked,
            approvalTask: task,
            startNode: branchStart,
            now,
          });
          result.escalated = branch.escalated;
        }
        result.timeoutBranchExecuted = branchExecuted;
      }
    }
    return result;
  }

  private async resolveReminderRecipients(
    tx: BusinessTx,
    task: WorkflowTaskRow,
    entry: WorkflowSubjectBinding,
  ): Promise<string[]> {
    if (task.assigneeEmployeeId === null) return [];
    const delegates = await this.rowset.resolveDelegationCoverage(
      tx,
      task.assigneeEmployeeId,
      entry.delegationScope,
      businessToday(),
    );
    return [...new Set([task.assigneeEmployeeId, ...delegates])];
  }

  /** Same-transaction §8.5 write: one audit row + one outbox event for
   *  one SLA state transition. Either both commit with the stamp or the
   *  whole task transaction rolls back — never one without the other. */
  private async appendSlaAuditAndEvent(
    tx: BusinessTx,
    instance: WorkflowInstanceRow,
    task: WorkflowTaskRow,
    input: {
      action:
        | "workflow.task.reminded"
        | "workflow.task.timed-out"
        | "workflow.task.escalated";
      occurredAt: Date;
      recipientEmployeeIds: string[];
      values: Record<string, unknown>;
    },
  ): Promise<void> {
    const tenantId = this.tenantId();
    const context = asRecord(instance.context);
    const facts = asRecord(context["facts"]);
    const subjectEmployeeId =
      typeof facts["subjectEmployeeId"] === "string"
        ? facts["subjectEmployeeId"]
        : null;
    await this.audit.append(tx, tenantId, {
      action: input.action,
      actorType: "system_job",
      entityType: "workflowTask",
      entityId: task.id,
      newValues: input.values,
    });
    await this.outbox.append(tx, tenantId, {
      type: input.action,
      occurredAt: input.occurredAt,
      payload: {
        tenant_id: tenantId,
        actorId: null,
        workflowInstanceId: instance.id,
        workflowVersionId: instance.workflowVersionId,
        workflowNodeId: task.workflowNodeId,
        workflowTaskId: task.id,
        subjectType: instance.subjectType,
        subjectId: instance.subjectId,
        employeeId: subjectEmployeeId,
        facts,
        recipientEmployeeIds: input.recipientEmployeeIds,
        assigneeEmployeeId: task.assigneeEmployeeId,
        escalatedToEmployeeId: task.escalatedToEmployeeId,
        escalationTarget: task.escalationTarget,
        occurredAt: input.occurredAt.toISOString(),
      },
    });
  }

  /** Execute the bounded SLA side branch. Only `timeout`, `notification`,
   *  and `escalate` are executable here — human work, update capabilities,
   *  and terminal nodes remain main-path semantics. A missing outbound
   *  `always` edge is the branch's successful end, not an error. */
  private async executeSlaBranch(
    tx: BusinessTx,
    input: {
      binding: WorkflowSubjectBinding;
      graph: RuntimeGraph;
      instance: WorkflowInstanceRow;
      approvalTask: WorkflowTaskRow;
      startNode: WorkflowNodeRow;
      now: Date;
    },
  ): Promise<{ escalated: boolean }> {
    const { binding, graph, instance, now } = input;
    let task = input.approvalTask;
    let node = input.startNode;
    let context = asRecord(instance.context);
    let sequence =
      (await this.repo.latestWorkflowTaskSequence(tx, instance.id)) + 1;
    let escalated = false;
    const maxSteps = Math.max(4, graph.rows.nodes.length + 1);
    for (let steps = 0; steps < maxSteps; steps += 1) {
      if (node.type === "timeout") {
        context = this.recordSlaNode(context, node.key, {
          executedAt: now.toISOString(),
        });
      } else if (node.type === "notification") {
        const config = asRecord(node.config);
        const record = await this.repo.insertWorkflowTask(tx, {
          workflowInstanceId: instance.id,
          workflowNodeId: node.id,
          sequence,
          kind: "notification",
          createdBy: instance.createdBy,
          createdAt: now,
        });
        sequence += 1;
        await this.outbox.append(tx, this.tenantId(), {
          type: "workflow.notification.requested",
          occurredAt: now,
          payload: {
            tenant_id: this.tenantId(),
            workflowInstanceId: instance.id,
            workflowVersionId: instance.workflowVersionId,
            workflowNodeId: node.id,
            executionTaskId: record.id,
            templateKey: config["templateKey"],
            recipientSources: config["recipients"],
            subjectType: instance.subjectType,
            subjectId: instance.subjectId,
            employeeId: asRecord(context["facts"])["subjectEmployeeId"],
            facts: asRecord(context["facts"]),
            trigger: asRecord(context["trigger"]),
            taskId: task.id,
            decisionTaskId: task.id,
            decision: null,
            decidedBy: null,
            slaBranch: true,
          },
        });
        await this.repo.completeWorkflowTask(tx, record.id, {
          completedAt: now,
          completedBy: null,
        });
        await this.audit.append(tx, this.tenantId(), {
          action: "workflow.task.completed",
          actorType: "system_job",
          entityType: "workflowTask",
          entityId: record.id,
          newValues: {
            workflowInstanceId: instance.id,
            workflowNodeId: node.id,
            nodeKey: node.key,
            kind: record.kind,
            completedAt: now.toISOString(),
            slaBranch: true,
          },
        });
        await this.outbox.append(tx, this.tenantId(), {
          type: "workflow.task.completed",
          occurredAt: now,
          payload: {
            tenant_id: this.tenantId(),
            workflowTaskId: record.id,
            workflowInstanceId: instance.id,
            workflowVersionId: instance.workflowVersionId,
            workflowNodeId: node.id,
            nodeKey: node.key,
            kind: record.kind,
            subjectType: instance.subjectType,
            subjectId: instance.subjectId,
            employeeId: asRecord(context["facts"])["subjectEmployeeId"],
            completedBy: null,
            slaBranch: true,
          },
        });
        context = this.recordSlaNode(context, node.key, {
          executedAt: now.toISOString(),
          executionTaskId: record.id,
        });
      } else if (node.type === "escalate") {
        if (task.escalatedAt === null) {
          const escalation = await this.resolveEscalation(tx, {
            binding,
            graph,
            instance,
            approvalTask: task,
            node,
          });
          const stamped = await this.repo.stampWorkflowTaskEscalation(
            tx,
            task.id,
            {
              escalatedAt: now,
              escalationTarget: escalation.target,
              escalatedToEmployeeId: escalation.escalatedToEmployeeId,
            },
          );
          if (stamped !== undefined) {
            task = stamped;
            escalated = true;
            await this.appendSlaAuditAndEvent(tx, instance, task, {
              action: "workflow.task.escalated",
              occurredAt: now,
              recipientEmployeeIds: escalation.recipientEmployeeIds,
              values: {
                escalatedAt: now.toISOString(),
                escalationTarget: escalation.target,
                escalatedToEmployeeId: escalation.escalatedToEmployeeId,
                resolution: escalation.resolution,
                recipientEmployeeIds: escalation.recipientEmployeeIds,
              },
            });
            if (escalation.resolution === "unresolved") {
              const facts = asRecord(context["facts"]);
              await this.consistency.upsertFinding(tx, {
                kind: "workflow.escalation.unresolved",
                severity: "warning",
                fingerprint: `workflow.escalation.unresolved:${task.id}`,
                detail: {
                  workflowInstanceId: instance.id,
                  workflowTaskId: task.id,
                  workflowNodeId: node.id,
                  escalationTarget: escalation.target,
                  reason: escalation.reason ?? "unresolvable",
                },
                subjectEmployeeId:
                  typeof facts["subjectEmployeeId"] === "string"
                    ? facts["subjectEmployeeId"]
                    : undefined,
              });
            }
          }
        }
        context = this.recordSlaNode(context, node.key, {
          executedAt: now.toISOString(),
          escalationTarget: asRecord(node.config)["target"] ?? null,
          alreadyEscalated: task.escalatedAt !== null && !escalated,
        });
      } else {
        throw workflowDefinitionUnavailable(
          `node ${node.key} (${node.type}) is not executable inside an SLA branch`,
        );
      }

      const edge = outcomeEdge(graph, node.id, "always");
      const next =
        edge === undefined ? undefined : graph.nodesById.get(edge.toNodeId);
      if (edge === undefined || next === undefined) {
        assertContextBounded(context);
        await this.repo.updateWorkflowInstanceRuntime(tx, instance.id, {
          context,
        });
        return { escalated };
      }
      node = next;
    }
    throw workflowDefinitionUnavailable(
      "SLA branch execution did not converge",
    );
  }

  private recordSlaNode(
    context: Record<string, unknown>,
    nodeKey: string,
    output: Record<string, unknown>,
  ): Record<string, unknown> {
    return {
      ...context,
      nodes: {
        ...asRecord(context["nodes"]),
        [nodeKey]: output,
      },
    };
  }

  private async resolveEscalation(
    tx: BusinessTx,
    input: {
      binding: WorkflowSubjectBinding;
      graph: RuntimeGraph;
      instance: WorkflowInstanceRow;
      approvalTask: WorkflowTaskRow;
      node: WorkflowNodeRow;
    },
  ): Promise<{
    target: "next-approver" | "delegation";
    resolution: "resolved" | "unresolved";
    escalatedToEmployeeId: string | null;
    recipientEmployeeIds: string[];
    reason?: string;
  }> {
    const config = asRecord(input.node.config);
    const target =
      config["target"] === "delegation" ? "delegation" : "next-approver";
    if (target === "delegation") {
      const delegates =
        input.approvalTask.assigneeEmployeeId === null
          ? []
          : await this.rowset.resolveDelegationCoverage(
              tx,
              input.approvalTask.assigneeEmployeeId,
              input.binding.delegationScope,
              businessToday(),
            );
      return delegates.length > 0
        ? {
            target,
            resolution: "resolved",
            escalatedToEmployeeId: null,
            recipientEmployeeIds: delegates,
          }
        : {
            target,
            resolution: "unresolved",
            escalatedToEmployeeId: null,
            recipientEmployeeIds: [],
            reason: "no-covering-delegate",
          };
    }
    const nextAssignee = await this.resolveNextApprovalAssignee(tx, input);
    return nextAssignee === null
      ? {
          target,
          resolution: "unresolved",
          escalatedToEmployeeId: null,
          recipientEmployeeIds: [],
          reason: "next-approver-unresolvable",
        }
      : {
          target,
          resolution: "resolved",
          escalatedToEmployeeId: nextAssignee,
          recipientEmployeeIds: [nextAssignee],
        };
  }

  /** §8.4 `next-approver`: walk the pinned MAIN path's `approved` outcome
   *  from the timed-out approval node through automated/routing nodes until
   *  the next approval node, then resolve exactly the assignee that node
   *  would mint. No rewrite of the original assignee ever happens. */
  private async resolveNextApprovalAssignee(
    tx: BusinessTx,
    input: {
      binding: WorkflowSubjectBinding;
      graph: RuntimeGraph;
      instance: WorkflowInstanceRow;
      approvalTask: WorkflowTaskRow;
    },
  ): Promise<string | null> {
    if (input.approvalTask.workflowNodeId === null) return null;
    let edge = outcomeEdge(
      input.graph,
      input.approvalTask.workflowNodeId,
      "approved",
    );
    let node =
      edge === undefined ? undefined : input.graph.nodesById.get(edge.toNodeId);
    const context = asRecord(input.instance.context);
    for (
      let steps = 0;
      node !== undefined && steps <= input.graph.rows.nodes.length;
      steps += 1
    ) {
      if (node.type === "approval") {
        return this.resolveNodeAssignee(
          tx,
          input.binding,
          input.instance,
          asRecord(asRecord(node.config)["assignee"]),
        );
      }
      if (node.type === "condition") {
        const outcome = evaluateWorkflowCondition(
          asRecord(node.config) as unknown as WorkflowCondition,
          context,
        )
          ? "true"
          : "false";
        edge = outcomeEdge(input.graph, node.id, outcome);
      } else if (
        node.type === "notification" ||
        node.type === "update-field" ||
        node.type === "create-task"
      ) {
        edge = outcomeEdge(input.graph, node.id, "always");
      } else {
        return null;
      }
      node =
        edge === undefined
          ? undefined
          : input.graph.nodesById.get(edge.toNodeId);
    }
    return null;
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
    // Subject row BEFORE the instance row — the write spine's one lock
    // order: the domain hooks re-acquire the subject inside graph
    // execution, so taking the instance first would hold-and-wait
    // against a domain leg already holding the subject row.
    await this.subjectFor(joined.instance.subjectType).lockSubject?.(
      tx,
      joined.instance.subjectId,
    );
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
    let instance = locked;

    // F-LEAVE-3 — the stored key answers first, before state and
    // before authority: same task + same decision → the recorded
    // outcome (no re-write); same task + different decision → the key
    // is claimed by another shape → 409. The store is SHAPE-scoped,
    // not actor-scoped (the employee_documents/ledger idempotency precedent — the key is claimed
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
    let escalatedAuthority = false;
    if (
      ownEmployeeId !== undefined &&
      task.assigneeEmployeeId !== null &&
      ownEmployeeId === task.assigneeEmployeeId
    ) {
      via = "assignee";
    } else if (
      ownEmployeeId !== undefined &&
      task.escalatedToEmployeeId !== null &&
      ownEmployeeId === task.escalatedToEmployeeId
    ) {
      // §8.4 — escalation is ADDITIVE authority, never reassignment.
      // The recorded escalated employee decides with the same force as
      // the original assignee; the audit marks which authority axis won.
      via = "assignee";
      escalatedAuthority = true;
    } else if (ownEmployeeId !== undefined) {
      // Delegates of EITHER direct authority evaluate normally — coverage
      // resolves live at decide time, exactly as the Phase-3 rule requires.
      for (const delegator of [
        task.assigneeEmployeeId,
        task.escalatedToEmployeeId,
      ]) {
        if (delegator === null) continue;
        const coverage = await this.rowset.resolveDelegationCoverage(
          tx,
          delegator,
          entry.delegationScope,
          businessToday(),
        );
        if (coverage.includes(ownEmployeeId)) {
          via = "delegate";
          decidedAsDelegateOf = delegator;
          escalatedAuthority = delegator === task.escalatedToEmployeeId;
          break;
        }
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
        updatedBy: actor.userId,
      })
      .catch((error: unknown) => {
        if (isUniqueViolation(error)) {
          throw approvalTaskState("idempotency-key-foreign");
        }
        throw error;
      });
    if (decided === undefined) throw workflowNotFound("WorkflowTask");

    // P5 pinned-graph continuation. The task decision is the outcome on
    // its pinned approval node; the pinned graph alone determines what
    // happens next. The legacy NULL reader below exists only for the §7
    // rolling-deploy/backfill window (W4-clean retirement candidate).
    let graphRows =
      instance.workflowVersionId === null
        ? undefined
        : await this.repo.loadWorkflowGraphByVersionId(
            tx,
            instance.workflowVersionId,
          );
    if (graphRows === undefined) {
      if (
        instance.type !== entry.type ||
        instance.subjectType !== entry.subjectType
      ) {
        throw workflowDefinitionUnavailable(
          `instance ${instance.id} has no resolvable pinned graph`,
        );
      }
      // Legacy pins resolve the BUILT-IN original version — the graph
      // the row was minted under — never the currently published
      // revision (the same posture as the recurring converger).
      graphRows = await this.loadBuiltInWorkflowGraph(tx, entry);
      if (graphRows === undefined) {
        throw workflowDefinitionUnavailable(
          `legacy instance ${instance.id} cannot resolve the built-in graph`,
        );
      }
      // Converge the straggler without replaying any history. Context is
      // projected now if the N−1 binary left the default empty object.
      let context = asRecord(instance.context);
      if (asRecord(context["facts"])["subjectEmployeeId"] === undefined) {
        context = {
          trigger: {
            eventId: null,
            eventType:
              graphRows.nodes.find((node) => node.type === "trigger")
                ?.config !== undefined &&
              typeof asRecord(
                graphRows.nodes.find((node) => node.type === "trigger")?.config,
              )["eventType"] === "string"
                ? asRecord(
                    graphRows.nodes.find((node) => node.type === "trigger")
                      ?.config,
                  )["eventType"]
                : "leave.requested",
            delivery: "transactional",
            occurredAt: instance.createdAt.toISOString(),
          },
          subject: { type: instance.subjectType, id: instance.subjectId },
          facts: await entry.projectConditionFacts(tx, instance.subjectId, {}),
          nodes: {},
          migration: { legacyBackfill: true, source: "decide-legacy-reader" },
        };
      }
      assertContextBounded(context);
      const pinned = await this.repo.backfillWorkflowInstancePins(
        tx,
        instance.id,
        {
          workflowDefinitionId: graphRows.definition.id,
          workflowVersionId: graphRows.version.id,
          currentNodeId:
            graphRows.nodes.find((node) => node.key === "manager-approval")
              ?.id ?? null,
          context,
        },
      );
      if (pinned !== undefined) instance = pinned;
    }
    const graph = await this.validateRuntimeGraph(tx, graphRows, entry);
    const node =
      task.workflowNodeId === null
        ? (graph.nodesByKey.get("manager-approval") ?? null)
        : (graph.nodesById.get(task.workflowNodeId) ?? null);
    if (node === null || node.type !== "approval") {
      throw workflowDefinitionUnavailable(
        `task ${task.id} does not pin a resolvable approval node`,
      );
    }
    if (task.workflowNodeId === null) {
      await this.repo.backfillWorkflowTaskNode(tx, task.id, node.id);
    }
    const edge = outcomeEdge(graph, node.id, decision);
    const continuation =
      edge === undefined ? undefined : graph.nodesById.get(edge.toNodeId);
    if (edge === undefined || continuation === undefined) {
      throw workflowDefinitionUnavailable(
        `approval node ${node.key} has no executable ${decision} edge`,
      );
    }
    const continued = await this.executeGraphFrom(
      tx,
      entry,
      graph,
      instance,
      continuation,
      {
        task: decided,
        decision,
        actor,
        decisionTask: decided,
        decisionActorId: actor.userId,
        meta: input.meta,
      },
    );
    const derivedInstance = continued.instance;
    const derived = derivedInstance.status;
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
            ...(escalatedAuthority ? { escalatedAuthority: true } : {}),
            ...(via === "override" ? { override: true } : {}),
          },
        },
      ),
    );
    await this.outbox.append(tx, this.tenantId(), {
      type: "workflow.task.decided",
      occurredAt: decidedAt,
      payload: {
        tenant_id: this.tenantId(),
        workflowTaskId: task.id,
        workflowInstanceId: instance.id,
        workflowVersionId: instance.workflowVersionId,
        // The RESOLVED node, not the task snapshot: the legacy-backfill
        // path above pins task.workflowNodeId mid-decide, so the row
        // snapshot still reads NULL there while `node` is the pin the
        // decision actually executed against.
        workflowNodeId: node.id,
        kind: task.kind,
        subjectType: instance.subjectType,
        subjectId: instance.subjectId,
        employeeId: asRecord(asRecord(instance.context)["facts"])[
          "subjectEmployeeId"
        ],
        decision,
        decidedBy: actor.userId,
        instanceStatus: derived,
      },
    });
    return {
      task: decided,
      instance: derivedInstance,
      via,
      replayed: false,
    };
  }

  /** Complete an operational create-task and resume its pinned graph.
   *  Authority intentionally mirrors approval authority minus the
   *  approve/reject vocabulary (§5.6); first completion wins under the
   *  instance lock. Automated downstream nodes execute in this same tx. */
  async completeTask(
    tx: BusinessTx,
    taskId: string,
    input: { actor: AuthPrincipal; meta?: WorkflowRequestMeta | undefined },
  ): Promise<{ task: WorkflowTaskRow; instance: WorkflowInstanceRow }> {
    const joined = await this.repo.findWorkflowTaskWithInstance(tx, taskId);
    if (joined === undefined) throw workflowNotFound("WorkflowTask");
    // Subject row BEFORE the instance row — the same canonical order
    // decide/cancel follow (the post-terminal hook re-acquires the
    // subject inside graph execution).
    await this.subjectFor(joined.instance.subjectType).lockSubject?.(
      tx,
      joined.instance.subjectId,
    );
    const locked = await this.repo.findWorkflowInstanceByIdForUpdate(
      tx,
      joined.instance.id,
    );
    if (locked === undefined) throw workflowNotFound("WorkflowInstance");
    const task = await this.repo.findWorkflowTaskById(tx, taskId);
    if (task === undefined) throw workflowNotFound("WorkflowTask");
    if (task.kind !== "create-task") throw approvalTaskState("not-pending");
    if (task.status !== "pending") throw approvalTaskState("not-pending");
    const entry = this.subjectFor(locked.subjectType);
    const scope = await this.scope.resolve(tx, input.actor);
    const ownEmployeeId = scope.ownEmployeeId;
    let authorized =
      ownEmployeeId !== undefined &&
      ((task.assigneeEmployeeId !== null &&
        ownEmployeeId === task.assigneeEmployeeId) ||
        (task.escalatedToEmployeeId !== null &&
          ownEmployeeId === task.escalatedToEmployeeId));
    if (!authorized && ownEmployeeId !== undefined) {
      for (const delegator of [
        task.assigneeEmployeeId,
        task.escalatedToEmployeeId,
      ]) {
        if (delegator === null) continue;
        const coverage = await this.rowset.resolveDelegationCoverage(
          tx,
          delegator,
          entry.delegationScope,
          businessToday(),
        );
        if (coverage.includes(ownEmployeeId)) {
          authorized = true;
          break;
        }
      }
    }
    if (!authorized) {
      const subjectEmployeeId = await entry.resolveSubjectEmployeeId(
        tx,
        locked.subjectId,
      );
      authorized =
        subjectEmployeeId !== undefined &&
        scopeCovers(scope, subjectEmployeeId, entry.overridePermission);
    }
    if (!authorized) throw approvalNotAssigned();
    const completedAt = new Date();
    const completed = await this.repo.completeWorkflowTask(tx, task.id, {
      completedAt,
      completedBy: input.actor.userId,
    });
    if (completed === undefined) throw workflowNotFound("WorkflowTask");
    if (locked.workflowVersionId === null || task.workflowNodeId === null) {
      throw workflowDefinitionUnavailable(
        "create-task completion requires pinned runtime rows",
      );
    }
    const rows = await this.repo.loadWorkflowGraphByVersionId(
      tx,
      locked.workflowVersionId,
    );
    if (rows === undefined)
      throw workflowDefinitionUnavailable("the pinned graph is unreadable");
    const graph = await this.validateRuntimeGraph(tx, rows, entry);
    const node = graph.nodesById.get(task.workflowNodeId);
    if (node === undefined || node.type !== "create-task") {
      throw workflowDefinitionUnavailable(
        "create-task does not pin a resolvable node",
      );
    }
    const edge = outcomeEdge(graph, node.id, "always");
    const continuation =
      edge === undefined ? undefined : graph.nodesById.get(edge.toNodeId);
    if (edge === undefined || continuation === undefined) {
      throw workflowDefinitionUnavailable(
        "create-task has no executable always edge",
      );
    }
    const decisionCause = await this.decisionCauseFromContext(
      tx,
      locked.id,
      asRecord(locked.context),
    );
    const continued = await this.executeGraphFrom(
      tx,
      entry,
      graph,
      locked,
      continuation,
      {
        task: completed,
        actor: input.actor,
        decision: decisionCause?.decision,
        decisionTask: decisionCause?.task,
        decisionActorId: decisionCause?.actorId,
        meta: input.meta,
      },
    );
    await this.audit.append(
      tx,
      this.tenantId(),
      this.auditEntry(
        "workflow.task.completed",
        "workflowTask",
        task.id,
        input.actor,
        input.meta,
        {
          newValues: {
            workflowInstanceId: locked.id,
            subjectType: locked.subjectType,
            subjectId: locked.subjectId,
            completedBy: input.actor.userId,
            completedAt: completedAt.toISOString(),
            instanceStatus: continued.instance.status,
          },
        },
      ),
    );
    await this.outbox.append(tx, this.tenantId(), {
      type: "workflow.task.completed",
      occurredAt: completedAt,
      payload: {
        tenant_id: this.tenantId(),
        workflowTaskId: task.id,
        workflowInstanceId: locked.id,
        workflowVersionId: locked.workflowVersionId,
        workflowNodeId: task.workflowNodeId,
        kind: task.kind,
        subjectType: locked.subjectType,
        subjectId: locked.subjectId,
        employeeId: asRecord(asRecord(locked.context)["facts"])[
          "subjectEmployeeId"
        ],
        completedBy: input.actor.userId,
        instanceStatus: continued.instance.status,
      },
    });
    return { task: completed, instance: continued.instance };
  }

  /** Resolve the task's subject binding for the BFF decision surface. This
   * is not an authorization answer — decide still performs the full §7.3
   * authority evaluation in the same transaction as the write. */
  async findTaskWithInstance(
    taskId: string,
  ): Promise<WorkflowTaskWithInstance | undefined> {
    return this.repo.withTx((tx) =>
      this.repo.findWorkflowTaskWithInstance(tx, taskId),
    );
  }

  /** Generic approval decision entry point for subjects without a domain
   * decision projection. Approval rows only; operational create-task work
   * completes through the platform task surface instead. */
  async decideApprovalTaskForActor(
    taskId: string,
    input: WorkflowDecideInput,
  ): Promise<WorkflowDecideOutcome> {
    return this.repo.withTx(async (tx) => {
      const joined = await this.repo.findWorkflowTaskWithInstance(tx, taskId);
      if (joined === undefined) throw workflowNotFound("WorkflowTask");
      if (joined.task.kind !== "approval") {
        throw approvalTaskState("not-pending");
      }
      return this.decide(tx, taskId, input);
    });
  }

  /** Platform REST entry point for operational completion. Domain callers
   * inside an existing write transaction continue to call completeTask with
   * that tx; the HTTP surface owns one transaction here. */
  async completeTaskForActor(
    taskId: string,
    input: { actor: AuthPrincipal; meta?: WorkflowRequestMeta | undefined },
  ): Promise<{ task: WorkflowTaskRow; instance: WorkflowInstanceRow }> {
    return this.repo.withTx((tx) => this.completeTask(tx, taskId, input));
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
    const peek = await this.repo.findWorkflowInstanceById(tx, instanceId);
    if (peek === undefined) throw workflowNotFound("WorkflowInstance");
    // Subject row BEFORE the instance row — the domain callers already
    // hold it (cancelLeg's canonical order), so this is a re-acquire for
    // them; a direct caller gets the same subject → workflow ordering.
    // `.get` rather than subjectFor — cancel stays subject-agnostic.
    await this.subjects
      .get(peek.subjectType)
      ?.lockSubject?.(tx, peek.subjectId);
    const instance = await this.repo.findWorkflowInstanceByIdForUpdate(
      tx,
      instanceId,
    );
    if (instance === undefined) throw workflowNotFound("WorkflowInstance");
    if (instance.status !== "pending" && instance.status !== "approved") {
      throw workflowInstanceState(instance.status);
    }
    const cancelledAt = new Date();
    const writeActorId =
      opts?.system === true ? SYSTEM_PRINCIPAL_ID : actor.userId;
    const updated = await this.repo.updateWorkflowInstanceStatus(
      tx,
      instance.id,
      { status: "cancelled", completedAt: cancelledAt },
      writeActorId,
    );
    if (updated === undefined) throw workflowNotFound("WorkflowInstance");
    // Pending tasks cascade; decided/skipped rows keep their record —
    // an approved instance's task set is untouched (the decision is
    // history; the cancellation is the withdrawal).
    const cancelledTasks = await this.repo.cancelPendingWorkflowTasks(
      tx,
      instance.id,
      writeActorId,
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
    // The erasure lane matches payload->>'employeeId' — a legacy instance
    // cancelled BEFORE backfill carries an empty context, so the facts
    // extraction reads nothing and the event would survive subject
    // erasure. Resolve through the subject binding whenever facts can't
    // answer; converged rows keep their cheaper facts read.
    const factsEmployeeId = asRecord(asRecord(instance.context)["facts"])[
      "subjectEmployeeId"
    ];
    const cancelEmployeeId =
      typeof factsEmployeeId === "string"
        ? factsEmployeeId
        : ((await this.subjects
            .get(instance.subjectType)
            ?.resolveSubjectEmployeeId(tx, instance.subjectId)) ?? null);
    await this.outbox.append(tx, this.tenantId(), {
      type: "workflow.instance.cancelled",
      occurredAt: cancelledAt,
      payload: {
        tenant_id: this.tenantId(),
        workflowInstanceId: instance.id,
        workflowDefinitionId: instance.workflowDefinitionId,
        workflowVersionId: instance.workflowVersionId,
        type: instance.type,
        subjectType: instance.subjectType,
        subjectId: instance.subjectId,
        employeeId: cancelEmployeeId,
        cancelledBy: opts?.system === true ? null : actor.userId,
        cancelledTaskIds: cancelledTasks.map((t) => t.id),
      },
    });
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
          // §9.3/13 §1 — the inbox is approval authority only. Operational
          // create-task work reaches its completers through the platform
          // task surface; it is never advertised as an approval.
          if (row.task.kind !== "approval") continue;
          if (!seen.has(row.task.id)) seen.set(row.task.id, row);
        }
      };
      if (scope.ownEmployeeId !== undefined) {
        // Axis 1 — direct authority: original assignee OR §8.4's recorded
        // escalated employee (additive visibility; the assignee is never
        // rewritten away).
        offer(
          await this.repo.listPendingWorkflowTasksByDirectAuthority(
            tx,
            scope.ownEmployeeId,
          ),
        );
        // Axis 2 — delegate coverage, one enumeration per registered
        // delegation scope. A delegate of EITHER the original assignee or
        // the escalated employee sees the task on the same axis.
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
            const rows =
              await this.repo.listPendingWorkflowTasksByDirectAuthority(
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

  /** Assignment-authorized operational task list for the platform REST
   * surface. The filter axes are caller-supplied, but every row is still
   * intersected with the SAME authority decide/complete use: assignee,
   * escalated direct authority, covering delegates of either, or the
   * subject override bound. Definition-admin permission keys are
   * deliberately meaningless here. */
  async listAuthorizedTasks(
    actor: AuthPrincipal,
    query: {
      status?: WorkflowTaskStatus | undefined;
      assigneeEmployeeId?: string | undefined;
      cursor?: string | undefined;
      limit?: number | undefined;
    },
  ): Promise<{
    items: WorkflowTaskWithInstance[];
    nextCursor: string | null;
  }> {
    return this.repo.withTx(async (tx) => {
      const limit = query.limit ?? 50;
      const scope = await this.scope.resolve(tx, actor);
      const ownEmployeeId = scope.ownEmployeeId;
      const items: WorkflowTaskWithInstance[] = [];
      let cursor = query.cursor;
      let nextCursor: string | null = null;
      while (items.length < limit) {
        const rows = await this.repo.listWorkflowTasksPage(tx, {
          status: query.status,
          assigneeEmployeeId: query.assigneeEmployeeId,
          cursor,
          limit: limit + 1,
        });
        if (rows.length === 0) break;
        const hasMore = rows.length > limit;
        const page = rows.slice(0, limit);
        for (const row of page) {
          const entry = this.subjects.get(row.instance.subjectType);
          if (entry === undefined) continue;
          let authorized =
            ownEmployeeId !== undefined &&
            ((row.task.assigneeEmployeeId !== null &&
              ownEmployeeId === row.task.assigneeEmployeeId) ||
              (row.task.escalatedToEmployeeId !== null &&
                ownEmployeeId === row.task.escalatedToEmployeeId));
          if (!authorized && ownEmployeeId !== undefined) {
            for (const delegator of [
              row.task.assigneeEmployeeId,
              row.task.escalatedToEmployeeId,
            ]) {
              if (delegator === null) continue;
              const coverage = await this.rowset.resolveDelegationCoverage(
                tx,
                delegator,
                entry.delegationScope,
                businessToday(),
              );
              if (coverage.includes(ownEmployeeId)) {
                authorized = true;
                break;
              }
            }
          }
          if (!authorized) {
            const subjectEmployeeId = await entry.resolveSubjectEmployeeId(
              tx,
              row.instance.subjectId,
            );
            authorized =
              subjectEmployeeId !== undefined &&
              scopeCovers(scope, subjectEmployeeId, entry.overridePermission);
          }
          if (authorized && items.length < limit) {
            items.push(row);
            nextCursor = row.task.id;
          }
        }
        if (items.length === limit || !hasMore) break;
        cursor = page[page.length - 1]?.task.id;
      }
      return { items, nextCursor: items.length === limit ? nextCursor : null };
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
