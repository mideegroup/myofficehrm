import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";

import type { EssNotificationItem } from "@myofficehrm/contracts";

import type { AuthPrincipal } from "../../shared/auth/principal.js";
import { validationFailed } from "../../shared/auth/errors.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";
import { DocumentRepository } from "../../shared/documents/document.repository.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import { EmployeeRowsetRepository } from "../../shared/employee/rowset.repository.js";
import { LeaveRepository } from "../../shared/leave/leave.repository.js";
import { NotificationRepository } from "../../shared/notifications/notification.repository.js";
import {
  OutboxService,
  type OutboxHandler,
} from "../../shared/outbox/outbox.service.js";
import { WorkflowRepository } from "../../shared/workflows/workflow.repository.js";
import { notificationNotFound } from "./notifications.errors.js";

/** The handler's event parameter, typed without reaching db-business
 *  (the element matrix's `BusinessTx` rule — `OutboxHandler` re-exports
 *  the row shape through shared/). */
type OutboxEvent = Parameters<OutboxHandler>[1];

/**
 * P3-T8 — the notifications surface: leave.md §12.2's in-app
 * derivation consumers + spec `13` §1's own-read/marks rows.
 *
 * DERIVATION — one `registerHandler` per §12.2 outbox type, running
 * inside the dispatch tx (the row writes commit with `dispatched_at`
 * or roll back for retry — the outbox's own at-least-once contract):
 *
 *   • `leave.requested`  → assignee's user + each covering delegate's
 *     user (category `approval`). A PARKED mint (NULL
 *     `assigneeEmployeeId`) mints NOTHING — recorded ruling: no
 *     per-user rows for a scope-bound pool, the `leave:approve`
 *     holders see parked work in `/approvals`.
 *   • `leave.approved` / `leave.rejected` → the requester's user —
 *     resolved as the SUBJECT employee's linked user (recorded
 *     ruling: the requester of record, not `createdBy` — an
 *     admin-filed request's lifecycle events belong to its subject;
 *     the filer hears through their own role surface) — `leave`.
 *   • `leave.cancelled` → `cancelledBy` splits: the canceller's linked
 *     employee === the subject's ⇒ SELF → the pending task's
 *     assignee (decided work doesn't un-notify: a task already
 *     approved/rejected mints no row); else (admin user, system
 *     `null`, or `reason 'separation'` — the cascade is never "self"
 *     even when the separated employee's own user recorded the event)
 *     → the requester — `leave`.
 *   • `document.expiring` → the owning employee's user — `documents`
 *     (the [DECIDED] category addition).
 *
 * Every recipient resolves through `employees.userId`; an employee
 * with no linked user is a SKIP, never a failure (the row is
 * valueless without its recipient).
 *
 * THE THREE GUARDS (acceptance):
 *   • preference suppression at DERIVATION — `(user, category,
 *     'inapp', enabled=false)` ⇒ the row is never written (read-time
 *     checks would leak the notification's existence); `security`
 *     rows are ignored — the category is unsuppressible by constant,
 *     not by the absence of such rows.
 *   • dedupe — `payload.outboxEventId` + a checked insert: a re-
 *     delivered event (handler-failure retry, a drain raced by a
 *     crash, a spec re-invocation) finds its prior recipients already
 *     written and mints nothing new.
 *   • rendered copy is STORED — `payload.title`/`payload.body` carry
 *     the final text; a later template edit doesn't rewrite delivered
 *     rows.
 *
 * READ SURFACE — own rows only: `userId` binds server-side inside
 * these methods (a foreign id is unreachable by construction).
 */
@Injectable()
export class NotificationsService implements OnModuleInit {
  constructor(
    @Inject(NotificationRepository)
    private readonly repo: NotificationRepository,
    /** The §12.2 recipient chain's last leg — employee → linked user. */
    @Inject(EmployeeRepository)
    private readonly employees: EmployeeRepository,
    /** The `leaveApprovals` coverage + qualification-label reads. */
    @Inject(EmployeeRowsetRepository)
    private readonly rowset: EmployeeRowsetRepository,
    /** `leave.cancelled`'s "was the task still pending" read. */
    @Inject(WorkflowRepository)
    private readonly workflowRepo: WorkflowRepository,
    /** The request row + type-name reads the copy renders. */
    @Inject(LeaveRepository)
    private readonly leaveRepo: LeaveRepository,
    /** The `document.expiring` label read. */
    @Inject(DocumentRepository)
    private readonly docRepo: DocumentRepository,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /** §12.2's one consumer per outbox type — in-process registration,
   *  NEVER a poll (the spec's verbatim posture). */
  onModuleInit(): void {
    for (const type of Object.keys(NOTIFICATION_CATEGORY_FOR_TYPE)) {
      this.outbox.registerHandler(type, (tx, event) =>
        this.deriveFromEvent(tx, event),
      );
    }
    // P5-T3 review — leave.approved/rejected KEEP their derivation
    // registration even though new decisions derive through the graph's
    // workflow.notification.requested: a pre-cutover decision whose domain
    // event is still queued when the last N−1 worker exits would otherwise
    // never notify. Exactly-once across the two events of one decision is
    // the domain-event-keyed dedupe in deriveFromEvent — the paired domain
    // event is the decision's notification identity on BOTH paths, so the
    // prior runtime's unmodified per-event dedupe hits whichever worker
    // version drains second, with no schema constraint an N−1 insert
    // could violate (PR #93 round-2 — a unique index the frozen binary
    // can hit is a breaking schema change; the partial unique is deferred
    // to the post-window retirement wave, P5-T10 exit gate).
    // P5-T3 — workflow notification nodes queue derivation through this
    // generalized event. The template key remains the stored notification
    // type, so consumers/ESS see the same leave.approved/leave.rejected
    // rows Phase 3 produced while derivation moves onto the graph event.
    this.outbox.registerHandler(
      "workflow.notification.requested",
      (tx, event) => this.deriveFromEvent(tx, event),
    );
  }

  /**
   * The derivation spine — resolve §12.2's recipient set → suppress
   * disabled preferences → dedupe prior deliveries → render the
   * template copy ONCE (the rendered `title`/`body` is shared by all
   * recipients) → batch the per-user rows. Total by construction:
   * every unresolvable leg is a skip (a derived row is value, never
   * state — a thrown handler would wedge the event on retry).
   */
  async deriveFromEvent(tx: BusinessTx, event: OutboxEvent): Promise<void> {
    const data = (event.payload ?? {}) as Record<string, unknown>;
    const workflowRequested = event.type === "workflow.notification.requested";
    const notificationType = workflowRequested
      ? str(data["templateKey"])
      : event.type;
    if (notificationType === undefined) return;
    const category = NOTIFICATION_CATEGORY_FOR_TYPE[notificationType];
    if (category === undefined) return;
    const resolution = workflowRequested
      ? await this.resolveWorkflowRecipients(tx, data)
      : await this.resolveRecipients(tx, notificationType, data);
    if (resolution.recipients.size === 0) return;
    // Preference suppression — a `(user, category, 'inapp')` row with
    // `enabled=false` writes NO row. `security` prefs are read but
    // never honored (the unsuppressible guard is a constant-check).
    const preferences = await this.repo.listNotificationPreferences(
      tx,
      [...resolution.recipients],
      "inapp",
    );
    const suppressed = new Set(
      preferences
        .filter(
          (p) =>
            !p.enabled &&
            p.category === category &&
            !UNSUPPRESSIBLE_CATEGORIES.has(p.category),
        )
        .map((p) => p.userId),
    );
    const candidates = [...resolution.recipients].filter(
      (id) => !suppressed.has(id),
    );
    if (candidates.length === 0) return;
    // Dedupe — at-least-once redelivery re-runs this handler inside a
    // fresh tx; the checked insert is the durable no-double posture.
    //
    // Decision pairing (P5-T3 review round-2) — ONE decision emits two
    // events post-conversion, committed in the SAME transaction: the
    // canonical domain event (leave.approved/rejected) and the graph's
    // workflow notification echo. The DOMAIN event is the decision's
    // notification identity: rows derived from the echo are keyed with
    // the paired domain event's id, so an N−1 worker draining the
    // domain event afterwards hits its UNMODIFIED per-event dedupe —
    // exactly-once across every mixed-version drain ordering with no
    // schema constraint the frozen binary could violate. The pair is
    // at-most-one by construction (one decide mints one domain event)
    // and always visible (same commit); the fallback to the drained
    // event's own key covers a pair erased before a delayed drain.
    // The lookup takes the domain row FOR UPDATE (round-3): the
    // domain dispatcher already holds that lock for its handler tx in
    // every runtime version, so concurrent request-time/scheduled
    // drains of the two events SERIALIZE on it — the second handler's
    // dedupe reads the first's committed rows instead of both passing
    // dedupe independently and double-inserting.
    const refsTaskId = resolution.refs["taskId"];
    const decisionTaskId =
      typeof refsTaskId === "string" ? refsTaskId : undefined;
    const decisionScoped =
      (notificationType === "leave.approved" ||
        notificationType === "leave.rejected") &&
      decisionTaskId !== undefined;
    const deliveryEventId =
      workflowRequested && decisionScoped
        ? ((await this.repo.findDecisionDomainEventId(
            tx,
            notificationType,
            decisionTaskId,
          )) ?? event.id)
        : event.id;
    const notified = new Set(
      await this.repo.listNotificationRecipientIdsForEvent(
        tx,
        notificationType,
        deliveryEventId,
      ),
    );
    // Task-scoped union — belt over the pairing: rows keyed under ANY
    // event of this decision (a fallback-keyed echo drain, a pre-pairing
    // row) still suppress re-delivery.
    if (decisionScoped && decisionTaskId !== undefined) {
      for (const userId of await this.repo.listNotificationRecipientIdsForDecision(
        tx,
        notificationType,
        decisionTaskId,
      )) {
        notified.add(userId);
      }
    }
    const deliverable = candidates.filter((id) => !notified.has(id));
    if (deliverable.length === 0) return;
    const copy = await this.repo.findTemplateCopy(
      tx,
      notificationType,
      "inapp",
    );
    const payload = {
      // `subject` is `03` §8's EMAIL-channel column — inapp seeds
      // hold NULL, so the headline falls back to the per-type
      // default (template edits still override when a row sets it).
      title: renderTemplate(
        copy?.subject ?? INAPP_TITLE_DEFAULTS[notificationType] ?? "",
        resolution.context,
      ),
      body: renderTemplate(copy?.body ?? "", resolution.context),
      outboxEventId: deliveryEventId,
      ...resolution.refs,
    };
    await this.repo.insertNotifications(
      tx,
      deliverable.map((userId) => ({
        userId,
        type: notificationType,
        channel: "inapp" as const,
        payload,
      })),
    );
  }

  // ── §12.2's recipient sets ────────────────────────────────────────

  private async resolveRecipients(
    tx: BusinessTx,
    type: string,
    data: Record<string, unknown>,
  ): Promise<RecipientResolution> {
    switch (type) {
      case "leave.requested":
        return this.resolveLeaveRequested(tx, data);
      case "leave.approved":
      case "leave.rejected":
        return this.resolveLeaveDecided(tx, data);
      case "leave.cancelled":
        return this.resolveLeaveCancelled(tx, data);
      case "document.expiring":
        return this.resolveDocumentExpiring(tx, data);
      case "workflow.task.reminded":
      case "workflow.task.timed-out":
      case "workflow.task.escalated":
        return this.resolveWorkflowSlaEvent(tx, data);
      default:
        return EMPTY_RESOLUTION;
    }
  }

  /** workflow-reporting §5.4's live recipient-source resolution. The
   *  built-in leave graph uses only `requester`; the other closed sources
   *  are resolved conservatively from the execution refs the node queued. */
  private async resolveWorkflowRecipients(
    tx: BusinessTx,
    data: Record<string, unknown>,
  ): Promise<RecipientResolution> {
    const facts =
      typeof data["facts"] === "object" && data["facts"] !== null
        ? (data["facts"] as Record<string, unknown>)
        : {};
    const sources = Array.isArray(data["recipientSources"])
      ? (data["recipientSources"] as Record<string, unknown>[])
      : [];
    const recipients = new Set<string>();
    const subjectEmployeeId = str(facts["subjectEmployeeId"]);
    const decisionTaskId = str(data["decisionTaskId"]);
    // Task-relative recipients resolve through the approval task when a
    // decision exists, else the CURRENT task — an operational create-task
    // completed before any approval is still a legitimate assignee/
    // delegates base. `decisionTaskId` itself stays pure provenance: it
    // feeds the decision-scoped dedupe below and must never carry an
    // operational id.
    const recipientTaskId = decisionTaskId ?? str(data["taskId"]);
    const recipientTask =
      recipientTaskId === undefined
        ? undefined
        : await this.workflowRepo.findWorkflowTaskById(tx, recipientTaskId);
    for (const source of sources) {
      const type = str(source["type"]);
      if (type === "requester" && subjectEmployeeId !== undefined) {
        const user = await this.employeeUserId(tx, subjectEmployeeId);
        if (user !== undefined) recipients.add(user);
      } else if (
        type === "assignee" &&
        recipientTask?.assigneeEmployeeId != null
      ) {
        const user = await this.employeeUserId(
          tx,
          recipientTask.assigneeEmployeeId,
        );
        if (user !== undefined) recipients.add(user);
      } else if (
        type === "employee" &&
        typeof source["employeeId"] === "string"
      ) {
        const user = await this.employeeUserId(tx, source["employeeId"]);
        if (user !== undefined) recipients.add(user);
      } else if (
        type === "delegates" &&
        recipientTask?.assigneeEmployeeId != null
      ) {
        for (const employeeId of await this.rowset.resolveDelegationCoverage(
          tx,
          recipientTask.assigneeEmployeeId,
          "leaveApprovals",
          businessToday(),
        )) {
          const user = await this.employeeUserId(tx, employeeId);
          if (user !== undefined) recipients.add(user);
        }
      }
      // permission recipients are intentionally not broadened into an
      // unbounded user enumeration here; no P5-T3 built-in graph uses the
      // source. Validation still bounds the vocabulary for future surfaces.
    }
    const copyInput = {
      employeeId: subjectEmployeeId,
      leaveTypeId: facts["leaveTypeId"],
      startDate: facts["startDate"],
      endDate: facts["endDate"],
      amount: facts["amount"],
      unit: facts["unit"],
    };
    const context = await this.leaveCopyContext(tx, copyInput);
    const decidedBy = str(data["decidedBy"]);
    if (decidedBy !== undefined) {
      context["deciderName"] =
        (await this.userDisplayName(tx, decidedBy)) ?? "";
    }
    return {
      recipients,
      context,
      refs: {
        requestId: str(data["subjectId"]),
        taskId: decisionTaskId,
        employeeId: subjectEmployeeId,
        leaveTypeId: facts["leaveTypeId"],
        decidedBy,
      },
    };
  }

  /** `leave.requested` — assignee's user + each covering delegate's
   *  user (`resolveDelegationCoverage` under `leaveApprovals` at
   *  consume time — a delegate minted after the event doesn't get the
   *  historical row, a lapsed one at consume time doesn't either).
   *  NULL assignee = the §7.3 parked pool → NO notification (the
   *  recorded ruling — no per-user rows for a scope-bound set). */
  private async resolveLeaveRequested(
    tx: BusinessTx,
    data: Record<string, unknown>,
  ): Promise<RecipientResolution> {
    const employeeId = str(data["employeeId"]);
    const assigneeEmployeeId = data["assigneeEmployeeId"];
    if (employeeId === undefined) return EMPTY_RESOLUTION;
    if (typeof assigneeEmployeeId !== "string") {
      return EMPTY_RESOLUTION;
    }
    const recipients = new Set<string>();
    const assigneeUser = await this.employeeUserId(tx, assigneeEmployeeId);
    if (assigneeUser !== undefined) recipients.add(assigneeUser);
    const coverage = await this.rowset.resolveDelegationCoverage(
      tx,
      assigneeEmployeeId,
      "leaveApprovals",
      businessToday(),
    );
    for (const delegateEmployeeId of coverage) {
      const user = await this.employeeUserId(tx, delegateEmployeeId);
      if (user !== undefined) recipients.add(user);
    }
    const context = await this.leaveCopyContext(tx, data);
    return {
      recipients,
      context: { ...context, assigneeEmployeeId },
      refs: pickRefs(data, [
        "requestId",
        "taskId",
        "employeeId",
        "leaveTypeId",
        "assigneeEmployeeId",
      ]),
    };
  }

  /** `leave.approved` / `leave.rejected` — the requester's user:
   *  the SUBJECT employee's linked user (requester-of-record ruling —
   *  not `createdBy`; the two diverge only on admin-filed requests). */
  private async resolveLeaveDecided(
    tx: BusinessTx,
    data: Record<string, unknown>,
  ): Promise<RecipientResolution> {
    const employeeId = str(data["employeeId"]);
    if (employeeId === undefined) return EMPTY_RESOLUTION;
    const recipients = new Set<string>();
    const requesterUser = await this.employeeUserId(tx, employeeId);
    if (requesterUser !== undefined) recipients.add(requesterUser);
    const context = await this.leaveCopyContext(tx, data);
    const decidedBy = str(data["decidedBy"]);
    if (decidedBy !== undefined) {
      context["deciderName"] =
        (await this.userDisplayName(tx, decidedBy)) ?? "";
    }
    return {
      recipients,
      context,
      refs: pickRefs(data, [
        "requestId",
        "taskId",
        "employeeId",
        "leaveTypeId",
        "decidedBy",
      ]),
    };
  }

  /** `leave.cancelled` — the `cancelledBy` split: SELF (the
   *  canceller's linked employee IS the subject's) → the task's
   *  assignee — §12.2's "the assignee's user (decided work undone)":
   *  every task state on the cancelled request's instance is work
   *  undone for its assignee — pending→cancelled withdraws their
   *  queue item; approved reverses their decision (the approved
   *  leave silently vanishes from their staffing picture — the more
   *  important of the two). `rejected` can't occur (terminal requests
   *  can't cancel); a NULL assignee has nobody to notify; a draft's
   *  NULL instance has no task at all. ADMIN/SYSTEM (another
   *  employee's user, a non-employee user, `null`, or the emit's
   *  `system` flag — a user-typed reason can never counterfeit it)
   *  → the requester. A separated user's session is dead but the
   *  row is harmless — still written (recorded ruling). */
  private async resolveLeaveCancelled(
    tx: BusinessTx,
    data: Record<string, unknown>,
  ): Promise<RecipientResolution> {
    const employeeId = str(data["employeeId"]);
    const requestId = str(data["requestId"]);
    if (employeeId === undefined || requestId === undefined) {
      return EMPTY_RESOLUTION;
    }
    const context = await this.leaveCopyContext(tx, data);
    const refs = pickRefs(data, [
      "requestId",
      "employeeId",
      "leaveTypeId",
      "cancelledBy",
      "reason",
    ]);
    const cancelledBy = str(data["cancelledBy"]);
    // The emit's own `system` flag is the trusted discriminator — a
    // user-typed reason collides with the 'separation'/'period-
    // rollover' system sentinels (free text, never a kind). Events
    // emitted before the flag existed keep the reason fallback — the
    // only system path whose cancelledBy could still collide with
    // the subject's user is the separation sweep.
    const systemCancel =
      data["system"] === true ||
      (data["system"] === undefined && data["reason"] === "separation");
    let self = false;
    if (cancelledBy !== undefined && !systemCancel) {
      const canceller = await this.employees.findEmployeeByUserId(
        tx,
        cancelledBy,
      );
      self = canceller !== undefined && canceller.id === employeeId;
      context["cancellerName"] =
        (await this.userDisplayName(tx, cancelledBy)) ?? "";
    }
    const recipients = new Set<string>();
    if (self) {
      // Self-cancel → the instance task's assignee, whatever its
      // state: pending→cancelled withdrew live queue work; approved
      // undid a recorded decision — §12.2's "decided work undone"
      // names the decided case outright, and the pending withdrawal
      // is the same assignee learning the same fact.
      const request = await this.leaveRepo.findLeaveRequestById(tx, requestId);
      if (request?.workflowInstanceId != null) {
        const tasks = await this.workflowRepo.listWorkflowTasksByInstance(
          tx,
          request.workflowInstanceId,
        );
        for (const task of tasks) {
          if (task.assigneeEmployeeId === null) continue;
          const user = await this.employeeUserId(tx, task.assigneeEmployeeId);
          if (user !== undefined) recipients.add(user);
        }
      }
    } else {
      const requesterUser = await this.employeeUserId(tx, employeeId);
      if (requesterUser !== undefined) recipients.add(requesterUser);
    }
    return { recipients, context, refs };
  }

  /** `document.expiring` — the owning employee's user (category
   *  `documents`). The rendered label resolves live (document type /
   *  qualification title; a deleted row falls back to `kind` — the
   *  expiry fact was recorded at emit, the label is decoration).
   *  A `sensitive` document mints NO notification (recorded ruling):
   *  the §8.2 group gate withholds even the OWNER's own sensitive
   *  metadata (`read:non-sensitive` qualifier) — a notification
   *  carrying type/expiry/id is exactly the read the gate denies.
   *  Suppression at derivation again: the row never exists. */
  private async resolveDocumentExpiring(
    tx: BusinessTx,
    data: Record<string, unknown>,
  ): Promise<RecipientResolution> {
    const employeeId = str(data["employeeId"]);
    if (employeeId === undefined) return EMPTY_RESOLUTION;
    const kind = str(data["kind"]) ?? "document";
    const documentId = str(data["documentId"]);
    let documentLabel = kind;
    if (documentId !== undefined && kind !== "qualification") {
      const doc = await this.docRepo.findEmployeeDocumentById(tx, documentId);
      if (doc?.sensitive === true) return EMPTY_RESOLUTION;
      if (doc !== undefined) documentLabel = doc.documentType;
    }
    if (documentId !== undefined && kind === "qualification") {
      const qual = await this.rowset.findEmployeeQualificationById(
        tx,
        documentId,
      );
      if (qual !== undefined) documentLabel = qual.row.title;
    }
    const recipients = new Set<string>();
    const ownerUser = await this.employeeUserId(tx, employeeId);
    if (ownerUser !== undefined) recipients.add(ownerUser);
    return {
      recipients,
      context: {
        documentLabel,
        expiryDate: str(data["expiryDate"]) ?? "",
        leadDays: scalar(data["leadDays"]),
      },
      refs: pickRefs(data, ["documentId", "kind", "employeeId"]),
    };
  }

  /** workflow-reporting §8.5/§17.3 — reminder/timeout/escalation delivery
   *  derives from the SLA outbox event, never from an inline Notification
   *  write in the sweep. The sweep resolves the employee recipient set at
   *  execution time (the §8.3 delegate-coverage rule) and carries it in the
   *  event; derivation still resolves employee → user live and applies the
   *  ordinary preference/dedupe guards. */
  private async resolveWorkflowSlaEvent(
    tx: BusinessTx,
    data: Record<string, unknown>,
  ): Promise<RecipientResolution> {
    const facts =
      typeof data["facts"] === "object" && data["facts"] !== null
        ? (data["facts"] as Record<string, unknown>)
        : {};
    const recipientEmployeeIds = Array.isArray(data["recipientEmployeeIds"])
      ? data["recipientEmployeeIds"].filter(
          (id): id is string => typeof id === "string",
        )
      : [];
    const recipients = new Set<string>();
    for (const employeeId of new Set(recipientEmployeeIds)) {
      const user = await this.employeeUserId(tx, employeeId);
      if (user !== undefined) recipients.add(user);
    }
    const context = await this.leaveCopyContext(tx, {
      ...facts,
      employeeId: data["employeeId"] ?? facts["subjectEmployeeId"],
    });
    return {
      recipients,
      context,
      refs: {
        requestId: str(data["subjectId"]),
        taskId: str(data["workflowTaskId"]),
        employeeId: str(data["employeeId"]),
        leaveTypeId: facts["leaveTypeId"],
        assigneeEmployeeId: str(data["assigneeEmployeeId"]),
        escalatedToEmployeeId: str(data["escalatedToEmployeeId"]),
        escalationTarget: str(data["escalationTarget"]),
      },
    };
  }

  // ── Shared resolution legs ────────────────────────────────────────

  /** employee → linked user; NULL = SKIP (never a failure — the row
   *  is valueless without its recipient). */
  private async employeeUserId(
    tx: BusinessTx,
    employeeId: string,
  ): Promise<string | undefined> {
    const employee = await this.employees.findEmployeeById(tx, employeeId);
    return employee?.userId ?? undefined;
  }

  /** The leave copy's shared placeholders — `{{leaveTypeName}}` +
   *  the verbatim request fields the payloads carry. */
  private async leaveCopyContext(
    tx: BusinessTx,
    data: Record<string, unknown>,
  ): Promise<Record<string, string>> {
    const leaveTypeId = str(data["leaveTypeId"]);
    let leaveTypeName = "";
    if (leaveTypeId !== undefined) {
      const type = await this.leaveRepo.findLeaveTypeById(tx, leaveTypeId);
      leaveTypeName = type?.name ?? leaveTypeId;
    }
    const employeeId = str(data["employeeId"]);
    let requesterName = "";
    if (employeeId !== undefined) {
      const employee = await this.employees.findEmployeeById(tx, employeeId);
      if (employee !== undefined) requesterName = displayName(employee);
    }
    return {
      requesterName,
      leaveTypeName,
      startDate: str(data["startDate"]) ?? "",
      endDate: str(data["endDate"]) ?? "",
      amount: scalar(data["amount"]),
      unit: str(data["unit"]) ?? "",
    };
  }

  private async userDisplayName(
    tx: BusinessTx,
    userId: string,
  ): Promise<string | undefined> {
    return (await this.employees.findUserById(tx, userId))?.displayName;
  }

  // ── `13` §1's own surface ─────────────────────────────────────────

  /** `GET /bff/v1/notifications` — own rows, `?unread` + the newest-
   *  first keyset page. No employee-link gate: notifications are
   *  user-addressed (a user without a linked employee simply has an
   *  empty feed — invite/security rows can target users directly). */
  async listOwnNotifications(
    q: {
      cursor?: string | undefined;
      limit?: number | undefined;
      unread?: boolean | undefined;
    },
    actor: AuthPrincipal,
  ): Promise<{ items: EssNotificationItem[]; nextCursor: string | null }> {
    const limit = q.limit ?? 100;
    const after = decodeCursor(q.cursor);
    return this.repo.withTx(async (tx) => {
      const rows = await this.repo.listNotificationsPage(tx, {
        userId: actor.userId,
        limit: limit + 1,
        ...(q.unread === true ? { unreadOnly: true } : {}),
        ...(after === undefined ? {} : { after }),
      });
      const items = rows.slice(0, limit);
      const last = items.at(-1);
      return {
        items: items.map(toEssNotificationItem),
        nextCursor:
          rows.length > limit && last !== undefined
            ? `${last.cursorEpoch}~${last.id}`
            : null,
      };
    });
  }

  /** `POST /bff/v1/notifications/{id}/read` — own + unread → `readAt
   *  = now()`; an already-read row answers unchanged (the write's own
   *  predicate is the idempotency); a foreign or unknown id → 404. */
  async markOwnNotificationRead(
    id: string,
    actor: AuthPrincipal,
  ): Promise<{ item: EssNotificationItem }> {
    return this.repo.withTx(async (tx) => {
      const marked = await this.repo.markNotificationRead(tx, {
        id,
        userId: actor.userId,
      });
      if (marked !== undefined) {
        return { item: toEssNotificationItem(marked) };
      }
      const existing = await this.repo.findNotificationByIdAndUser(
        tx,
        id,
        actor.userId,
      );
      if (existing === undefined) throw notificationNotFound();
      return { item: toEssNotificationItem(existing) };
    });
  }
}

// ── Module helpers ──────────────────────────────────────────────────

/** `03` §8's category list is open — §12.2's per-type mapping is the
 *  derivation's own vocabulary (`documents` is the [DECIDED] addition;
 *  `security` never maps here — the categories it names are the four
 *  below). */
const NOTIFICATION_CATEGORY_FOR_TYPE: Record<string, string> = {
  "leave.requested": "approval",
  "leave.approved": "leave",
  "leave.rejected": "leave",
  "leave.cancelled": "leave",
  "document.expiring": "documents",
  "workflow.task.reminded": "approval",
  "workflow.task.timed-out": "approval",
  "workflow.task.escalated": "approval",
} as const;

/** `03` §8's app-enforced rule — `security` rows can never suppress.
 *  A constant-check at the suppression filter: a preference row
 *  `('security', *, false)` is read and ignored, not trusted absent. */
const UNSUPPRESSIBLE_CATEGORIES: ReadonlySet<string> = new Set(["security"]);

/** §8 reserves `subject` for the `email` channel — the in-app
 *  headline's fallback when the template row leaves it NULL (the
 *  seeds' posture). These strings ARE the in-app titles until an
 *  `email` template lands. */
const INAPP_TITLE_DEFAULTS: Record<string, string> = {
  "leave.requested": "Leave request awaiting approval",
  "leave.approved": "Leave request approved",
  "leave.rejected": "Leave request rejected",
  "leave.cancelled": "Leave request cancelled",
  "document.expiring": "Document expiring soon",
  "workflow.task.reminded": "Approval reminder",
  "workflow.task.timed-out": "Approval deadline passed",
  "workflow.task.escalated": "Approval escalated",
};

interface RecipientResolution {
  /** Deduped recipient USER ids (employee → `employees.userId`). */
  recipients: Set<string>;
  /** The `{{key}}` render inputs — shared by every recipient's row. */
  context: Record<string, string>;
  /** Flat event refs stored on `payload` beside the rendered copy. */
  refs: Record<string, unknown>;
}
const EMPTY_RESOLUTION: RecipientResolution = {
  recipients: new Set(),
  context: {},
  refs: {},
};

/** The `{{key}}` substitution — mustache-style scalar tokens only,
 *  no sections/partials/escaping (the copy is plain text; a missing
 *  key renders empty rather than leaving a literal token). */
function renderTemplate(text: string, context: Record<string, string>): string {
  return text.replace(
    /\{\{\s*([A-Za-z][\w.]*)\s*\}\}/g,
    (match, key: string) => {
      void match;
      return context[key] ?? "";
    },
  );
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** String-or-number scalar → render text (the payloads' `amount`/
 *  `leadDays` are numbers; NULL/absent → empty). */
function scalar(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function pickRefs(
  data: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const refs: Record<string, unknown> = {};
  for (const key of keys) {
    if (data[key] !== undefined) refs[key] = data[key];
  }
  return refs;
}

/** §12.2's consume-time coverage window — the server's UTC business
 *  date, the `emitExpiringDocuments` convention. */
function businessToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/** The `created_at DESC, id DESC` keyset cursor — `epoch~uuid`,
 *  extract(epoch)'s full µs precision (the ledger cursor convention). */
function decodeCursor(
  cursor: string | undefined,
): { epoch: string; id: string } | undefined {
  if (cursor === undefined) return undefined;
  const idx = cursor.indexOf("~");
  const epoch = idx > 0 ? cursor.slice(0, idx) : "";
  const id = idx > 0 ? cursor.slice(idx + 1) : "";
  if (!/^\d+(\.\d+)?$/.test(epoch) || !UUID_PATTERN.test(id)) {
    throw validationFailed([
      { path: "cursor", message: "malformed pagination cursor" },
    ]);
  }
  return { epoch, id: id.toLowerCase() };
}

const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** §10.2's display convention (the leave.service precedent) — the
 *  preferred name over the legal first, then last. */
function displayName(e: {
  firstName: string;
  preferredName: string | null;
  lastName: string;
}): string {
  return `${e.preferredName ?? e.firstName} ${e.lastName}`;
}

function toEssNotificationItem(row: {
  id: string;
  type: string;
  channel: string;
  payload: unknown;
  readAt: Date | null;
  createdAt: Date;
}): EssNotificationItem {
  return {
    id: row.id,
    type: row.type,
    channel: row.channel,
    payload: row.payload as EssNotificationItem["payload"],
    readAt: row.readAt === null ? null : row.readAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}
