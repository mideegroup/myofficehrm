import { randomUUID } from "node:crypto";

import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { z } from "zod";
import {
  isTimeZone,
  todayIn,
  toTimeZone,
  type TimeZone,
} from "@myofficehrm/types";

import {
  type AuditEntryInput,
  AuditWriter,
} from "../../shared/audit/audit-writer.js";
import { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import {
  permissionDenied,
  validationFailed,
} from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import {
  type EmployeeScope,
  ScopeResolver,
  scopeCovers,
  scopeCoversAny,
  scopeHoldsKey,
  scopeVisibleIds,
} from "../../shared/auth/scope-resolver.js";
import type { Env } from "../../shared/config/env.schema.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";
import {
  DocumentRepository,
  type FileObjectRow,
} from "../../shared/documents/document.repository.js";
import type { StoredUpload } from "../../shared/documents/upload-storage.engine.js";
import {
  type DirectoryEntryRow,
  EmployeeRepository,
  SYSTEM_PRINCIPAL_ID,
} from "../../shared/employee/employee.repository.js";
import { EmployeeRowsetRepository } from "../../shared/employee/rowset.repository.js";
import {
  addLeaveMonths,
  amountToQuanta,
  availableQuanta,
  computeChargeableDays,
  dayEquivalentAt,
  eachIsoDate,
  expiryUnpostedQuanta,
  isLeaveEligibleAt,
  isLeavePeriodStart,
  isUniqueViolation,
  LEAVE_REQUEST_CLAIMING_STATUSES,
  leavePeriodEnd,
  leavePeriodStart,
  LeaveRepository,
  type LeaveAdjustmentRow,
  type LeaveBalanceRow,
  type LeaveEntitlementRow,
  type LeavePolicyRow,
  type LeaveRequestRow,
  type LeaveTypeRow,
  parseLeaveYearStart,
  quantaToAmount,
  quantizeAmount,
  scheduledHoursForDate,
  SEED_LEAVE_YEAR_START_KEY,
  SEED_SYSADMIN_ROLE_KEY,
  SUBJECT_TYPE_LEAVE_REQUEST,
  WORKFLOW_TYPE_LEAVE_REQUEST,
} from "../../shared/leave/leave.repository.js";
import { OutboxService } from "../../shared/outbox/outbox.service.js";
import {
  WorkflowCoreService,
  type WorkflowPostTerminalExecution,
  type WorkflowUpdateTargetExecution,
} from "../../shared/workflows/workflow-core.service.js";
import { WorkflowRepository } from "../../shared/workflows/workflow.repository.js";
import { approvalTaskState } from "../../shared/workflows/workflow.errors.js";
import type { WorkflowTaskWithInstance } from "../../shared/workflows/workflow.repository.js";
import {
  type ReferenceCount,
  type VisibilityDescriptor,
  type VisibilityEnv,
  type VisibilityMeta,
  visibilityArchive,
  visibilityHardDelete,
  visibilityPurge,
  visibilityRestoreRows,
  visibilityUnpurge,
} from "../../shared/lifecycle/visibility-ops.js";
import { OrgRepository } from "../../shared/org/org.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { DocumentService } from "../documents/document.service.js";
import {
  documentNotFound,
  documentQuarantined,
  documentScanning,
} from "../documents/document.errors.js";
import {
  employeeInactiveReference,
  employeeNotLinked,
} from "../employee/employee.errors.js";

import {
  businessDate,
  type CancelRequestInput,
  type CreateRequestInput,
  type DecisionInput,
  type LeavePolicyCreateInput,
  type LeavePolicyPatchInput,
  type LeaveTypeCreateInput,
  type LeaveTypePatchInput,
  type ListAdjustmentsQuery,
  type ListBalancesQuery,
  type ListEntitlementsQuery,
  type ListPoliciesQuery,
  type ListRequestsQuery,
  type ListTypesQuery,
  type PostAdjustmentInput,
  type PostEntitlementInput,
  type UpdateDraftRequestInput,
} from "./leave.dto.js";
import {
  leaveAttachmentRequired,
  leaveHalfDayNotAllowed,
  leaveIdempotencyConflict,
  leaveInactiveReference,
  leaveInsufficientBalance,
  leaveInvalidTransition,
  leaveNotEligible,
  leaveNotFound,
  leaveOverlap,
  leavePeriodSpan,
  leavePolicyBackdated,
  leavePolicyOverlap,
  leavePurgeReasonRequired,
  leaveReferenced,
  leaveRequestNotFound,
  leaveRequestStateInvalid,
  leaveScheduleMissing,
  leaveTypeCodeInUse,
  leaveUnitMismatch,
} from "./leave.errors.js";

/**
 * The leave admin surface (P3-T2 — leave.md §2 LeaveType, §3
 * LeavePolicy, §10.1 routes, `03` §10 lifecycle, `02` §10
 * conventions). First runtime surface of the module: reference-entity
 * catalog on the §10 transition set + effective-dated policy windows
 * on the §3.1 succession rule.
 *
 * Two domain postures the schema enforces physically:
 *
 *  • LeaveType's `code_normalized` unique is FULL — a code is reserved
 *    FOREVER (archived/purged rows still own it), so the duplicate
 *    check must read all-states and `code` is immutable after create.
 *    `unit` is the denomination point for every referenced row — the
 *    frozen-axes ruling: `unit` is PATCH-able while unreferenced and
 *    rejects the moment policies/entitlements/balances/requests/
 *    adjustments exist (the recorded ruling in leave.md §2.2; `code`
 *    is the other frozen axis — by shape, via the DTO).
 *
 *  • LeavePolicy is a history entity — `app_runtime` holds SELECT,
 *    INSERT + `UPDATE(effective_to)` ONLY, so the window-close is the
 *    single UPDATE the surface can express. §3.1's versioning story
 *    follows: a mid-flight POST closes the live predecessor at the new
 *    `effectiveFrom` in ONE tx under the per-type advisory lock; PATCH
 *    is the window-close (early-close a live window, reshape a FUTURE
 *    window's end) and every criteria/rate edit is a POST
 *    supersession, never a PATCH.
 *
 * RLS does the tenant isolation — a cross-tenant id read is
 * row-invisible and surfaces `NOT_FOUND`, never a leak.
 */

/** `[from, to)` windows with NULL `to` = open-ended — a date string
 *  strictly above every legal bound serves as +∞ for the compare
 *  (ISO dates order lexicographically). */
const OPEN_ENDED = "9999-12-31";

/** Half-open window overlap — `[aFrom, aTo)` ∩ `[bFrom, bTo)` ≠ ∅.
 *  Abutting windows (`aTo === bFrom`) do NOT overlap — the §3.1 chain
 *  is built of exactly such adjacencies. */
function windowsOverlap(
  aFrom: string,
  aTo: string | null,
  bFrom: string,
  bTo: string | null,
): boolean {
  return aFrom < (bTo ?? OPEN_ENDED) && bFrom < (aTo ?? OPEN_ENDED);
}

/** The server's UTC business date — the write path's "today" (the
 *  employee-service convention: tenancy config timezones are a
 *  rendering concern; window arithmetic runs on one consistent
 *  clock). */
function businessToday(): string {
  return new Date().toISOString().slice(0, 10);
}

/** The first USABLE zone in §5.2's chain — org rows store free text,
 *  so a corrupt schedule value can't dead-end the employee's leave ops
 *  (a stored `"UTC+05:30"` offset isn't an IANA zone): skip it to the
 *  legal entity's zone, then to the chain's last leg — UTC. */
function resolveBusinessZone(
  workSchedule: string | null | undefined,
  legalEntity: string | null | undefined,
): TimeZone {
  if (workSchedule != null && isTimeZone(workSchedule)) {
    return toTimeZone(workSchedule);
  }
  if (legalEntity != null && isTimeZone(legalEntity)) {
    return toTimeZone(legalEntity);
  }
  return toTimeZone("UTC");
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type LeaveRequestMeta = VisibilityMeta;

export interface LeaveResult<T> {
  item: T;
  /** Flagged-but-allowed outcomes — consistency warnings a caller
   *  surfaces, never silent (the OrgResult shape: nested inside
   *  `data`, the canon envelope carries no sibling fields). */
  warnings?: string[];
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

function paginateTypes(
  rows: LeaveTypeRow[],
  limit: number,
): Page<LeaveTypeRow> {
  const items = rows.slice(0, limit);
  return {
    items,
    nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
  };
}

/** §10.1's window-ordered default — the composite keyset cursor is
 *  `${effectiveFrom}~${id}`; `~` can appear in neither half (ISO date,
 *  uuid). */
function policyCursor(row: LeavePolicyRow): string {
  return `${row.effectiveFrom}~${row.id}`;
}

function paginatePolicies(
  rows: LeavePolicyRow[],
  limit: number,
): Page<LeavePolicyRow> {
  const items = rows.slice(0, limit);
  return {
    items,
    nextCursor:
      rows.length > limit && items.length > 0
        ? policyCursor(items[items.length - 1]!)
        : null,
  };
}

@Injectable()
export class LeaveService implements OnModuleInit {
  constructor(
    @Inject(LeaveRepository) private readonly repo: LeaveRepository,
    /** Eligibility's `legalEntityIds` resolve against live org rows —
     *  §2.1's active-reference rule applies to config references too. */
    @Inject(OrgRepository) private readonly org: OrgRepository,
    /** The ledger surfaces' employee axis — existence, liveness, and
     *  the NKU reference-validation lock (P3-T3). */
    @Inject(EmployeeRepository)
    private readonly employees: EmployeeRepository,
    /** §9.2's scope-intersect + self axis — the ledger reads ride it. */
    @Inject(ScopeResolver) private readonly scope: ScopeResolver,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(TenantContext) private readonly context: TenantContext,
    /** P3-T5 — the §7 approval core the write spine mints/decides/
     *  cancels inside its own tx (the binding registers at init). */
    @Inject(WorkflowCoreService)
    private readonly core: WorkflowCoreService,
    /** The decide spine's task-set read — the core's tx-parameterized
     *  repository seam (no domain reach-through). */
    @Inject(WorkflowRepository)
    private readonly workflowRepo: WorkflowRepository,
    /** §11 — the attachment ref's existence check + serve mint. */
    @Inject(DocumentRepository)
    private readonly documents: DocumentRepository,
    /** §11 — the upload stage + lazy rescan (the file pipeline's
     *  public seams — a leave attachment is a bare FileObject, never
     *  an EmployeeDocument). */
    @Inject(DocumentService)
    private readonly documentService: DocumentService,
    /** §11 — the signed descriptor's file token. */
    @Inject(AuthTokenService)
    private readonly tokens: AuthTokenService,
    /** §11's approver axis — the delegate-coverage read the §7.3
     *  decide paths use (same seam the core resolves). */
    @Inject(EmployeeRowsetRepository)
    private readonly rowset: EmployeeRowsetRepository,
    @Inject(ConfigService)
    config: ConfigService<Env, true>,
  ) {
    this.downloadTtlSeconds = config.get("FILE_DOWNLOAD_TTL_SECONDS", {
      infer: true,
    });
  }

  private readonly downloadTtlSeconds: number;

  /**
   * P3-T5 — the two registrations §7.1/§8.3 record at module init:
   *
   *  • The LEAVE BINDING on the approval core — `leaveRequest` →
   *    `leave.request`, `leave:approve` override, `leaveApprovals`
   *    delegation, `leave:read` inspection. Resolvers read the request
   *    row + the active employment's `managerId` (§7.3's authority)
   *    through the repositories — the core stays vocabulary-free.
   *  • The §8.3 separation consumer — `employee.resigned` /
   *    `employee.terminated` outbox handlers. The events emit ONCE at
   *    record time (a `pending` future event never re-emits at apply),
   *    so the consumer acts on the emission it gets — an in-flight
   *    separation cancels open requests immediately (recorded in
   *    leave.md §8.3).
   */
  onModuleInit(): void {
    this.core.registerSubject({
      subjectType: SUBJECT_TYPE_LEAVE_REQUEST,
      type: WORKFLOW_TYPE_LEAVE_REQUEST,
      overridePermission: "leave:approve",
      delegationScope: "leaveApprovals",
      readPermission: "leave:read",
      approvalRequired: true,
      deliveries: ["transactional"],
      events: [
        {
          eventType: "leave.requested",
          extractSubjectId: (payload) =>
            typeof payload["requestId"] === "string"
              ? payload["requestId"]
              : undefined,
        },
      ],
      projectConditionFacts: (tx, subjectId) =>
        this.leaveRequestConditionFacts(tx, subjectId),
      updateTargets: {
        "leave.request.apply-approval": {
          valueSchema: z.null(),
          // The application COMMITS approval side effects — presence edge +
          // queued decision event — so the graph may only continue to an
          // `approved` complete terminal (publish/runtime validation
          // enforces it; a routed `reject` would strand them).
          terminalOutcome: "approved",
          execute: (tx, input) => this.applyLeaveApprovalTarget(tx, input),
        },
      },
      postTerminal: (tx, input) => this.applyLeaveTerminalHook(tx, input),
      // The write spine's canonical order — employee → request →
      // workflow: the core invokes this BEFORE its instance lock so a
      // domain hook re-acquiring the request mid-execution can never
      // hold-and-wait against a leg that already holds the row (the
      // completion ↔ cancellation deadlock).
      lockSubject: async (tx, subjectId) => {
        const peek = await this.repo.findLeaveRequestById(tx, subjectId);
        if (peek === undefined) return;
        await this.employees.findEmployeeByIdForNoKeyUpdate(
          tx,
          peek.employeeId,
        );
        await this.repo.findLeaveRequestById(tx, subjectId, true);
      },
      resolveSubjectEmployeeId: async (tx, subjectId) =>
        (await this.repo.findLeaveRequestById(tx, subjectId))?.employeeId,
      resolveAssigneeEmployeeId: async (tx, subjectId) => {
        const request = await this.repo.findLeaveRequestById(tx, subjectId);
        if (request === undefined) return undefined;
        const employment = await this.employees.findActiveEmployment(
          tx,
          request.employeeId,
        );
        return employment?.managerId ?? undefined;
      },
      resolveSubjectSummary: (tx, subjectId) =>
        this.leaveRequestSubject(tx, subjectId),
    });
    this.outbox.registerHandler("employee.resigned", (tx, event) =>
      this.onSeparation(tx, event.payload),
    );
    this.outbox.registerHandler("employee.terminated", (tx, event) =>
      this.onSeparation(tx, event.payload),
    );
  }

  /**
   * §10.2's `/approvals` subject payload — the binding's
   * `resolveSubjectSummary` contribution: the task row's `subject`
   * resolves through the registry (the inbox never joins leave
   * tables; THIS is where the leave-request projection lives).
   * `attachmentStatus` renders the file's pipeline state verbatim —
   * `clean`/`scanning`/`quarantined` per §11's decided-before-clean
   * posture, `null` when no ref is bound.
   */
  private async leaveRequestSubject(
    tx: BusinessTx,
    subjectId: string,
  ): Promise<Record<string, unknown> | undefined> {
    const request = await this.repo.findLeaveRequestById(tx, subjectId);
    if (request === undefined) return undefined;
    const [employee, types] = await Promise.all([
      this.employees.findEmployeeById(tx, request.employeeId),
      this.repo.listLeaveTypesByIds(tx, [request.leaveTypeId]),
    ]);
    let attachmentStatus: string | null = null;
    if (request.attachmentFileObjectId !== null) {
      attachmentStatus =
        (
          await this.documents.findFileObjectById(
            tx,
            request.attachmentFileObjectId,
          )
        )?.status ?? null;
    }
    const type = types[0];
    return {
      id: request.id,
      employee: {
        id: request.employeeId,
        name: employee === undefined ? null : employeeDisplayName(employee),
      },
      leaveType: {
        code: type?.code ?? null,
        name: type?.name ?? null,
        color: type?.color ?? null,
      },
      startDate: request.startDate,
      endDate: request.endDate,
      unit: request.unit,
      amount: request.amount === null ? null : Number(request.amount),
      reason: request.reason,
      attachmentStatus,
    };
  }

  /** workflow-reporting §4.4's exact leave.request projection — typed,
   *  mint-time snapshot facts only; the sensitive free-text reason is
   *  deliberately absent. */
  private async leaveRequestConditionFacts(
    tx: BusinessTx,
    subjectId: string,
  ): Promise<Record<string, unknown>> {
    const request = await this.repo.findLeaveRequestById(tx, subjectId);
    if (request === undefined) return {};
    const [employee, type, employment] = await Promise.all([
      this.employees.findEmployeeById(tx, request.employeeId),
      this.repo.findLeaveTypeById(tx, request.leaveTypeId),
      this.employees.findActiveEmployment(tx, request.employeeId),
    ]);
    return {
      subjectEmployeeId: request.employeeId,
      requesterUserId: employee?.userId ?? null,
      leaveTypeId: request.leaveTypeId,
      leaveTypeCode: type?.code ?? "",
      leaveTypeUnit: type?.unit ?? request.unit,
      unit: request.unit,
      amount: request.amount === null ? null : Number(request.amount),
      hours: request.hours === null ? null : Number(request.hours),
      startDate: request.startDate,
      endDate: request.endDate,
      startHalf: request.startHalf,
      endHalf: request.endHalf,
      requiresAttachment: type?.requiresAttachment ?? false,
      hasAttachment: request.attachmentFileObjectId !== null,
      managerEmployeeId: employment?.managerId ?? null,
    };
  }

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  private auditEntry(
    action: string,
    entityType: string,
    entityId: string,
    actor: Pick<AuthPrincipal, "userId">,
    meta: LeaveRequestMeta,
    extra?: Partial<AuditEntryInput>,
  ): AuditEntryInput {
    return {
      action,
      actorType: "user",
      actorId: actor.userId,
      entityType,
      entityId,
      ...meta,
      ...extra,
    };
  }

  /**
   * §10 — lifecycle state columns move through the transition
   * endpoints only. A purged row is frozen entirely; an archived row
   * still takes field edits (history corrections) but its `active`
   * flag can only move back via restore.
   */
  private guardPatchable(
    existing: LeaveTypeRow,
    patch: { active?: boolean | undefined },
  ): void {
    if (existing.purgedAt !== null) {
      throw leaveInvalidTransition("LeaveType", "update", "purged");
    }
    if (patch.active !== undefined && existing.deletedAt !== null) {
      throw leaveInvalidTransition("LeaveType", "set active", "archived");
    }
  }

  /**
   * §10 — the Purged view is `system-administrator`-only, and this is
   * a ROLE gate (not a permission key): checked on every list read.
   * `list`/`archived` ride `leave:read` at the route.
   */
  private viewGate(
    q: { view?: "list" | "archived" | "purged" | undefined },
    actor: AuthPrincipal,
  ): void {
    if (q.view === "purged" && !actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
      throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
    }
  }

  /** A malformed keyset cursor is a 422, never a driver-level cast
   *  error — cursors are opaque to callers but still validated shape. */
  /** The id-keyset cursor (types list) — a non-uuid value would
   *  otherwise reach the `uuid` cast as a driver-level error. */
  private decodeIdCursor(cursor: string | undefined): string | undefined {
    if (cursor === undefined) return undefined;
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        cursor,
      )
    ) {
      throw validationFailed([
        { path: "cursor", message: "malformed pagination cursor" },
      ]);
    }
    return cursor.toLowerCase();
  }

  private decodePolicyCursor(
    cursor: string | undefined,
  ): { effectiveFrom: string; id: string } | undefined {
    if (cursor === undefined) return undefined;
    const idx = cursor.indexOf("~");
    const from = idx > 0 ? cursor.slice(0, idx) : "";
    const id = idx > 0 ? cursor.slice(idx + 1) : "";
    if (
      !businessDate.safeParse(from).success ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      )
    ) {
      throw validationFailed([
        { path: "cursor", message: "malformed pagination cursor" },
      ]);
    }
    return { effectiveFrom: from, id: id.toLowerCase() };
  }

  /** §10's zero-reference gate data — the hard-delete check, the
   *  `unit` freeze, and the deactivate warnings all read the same
   *  inbound-reference set (lifecycle-unfiltered: the RESTRICT FKs
   *  don't care about visibility state). */
  private async leaveTypeReferences(
    tx: BusinessTx,
    leaveTypeId: string,
  ): Promise<ReferenceCount[]> {
    const refs: ReferenceCount[] = [];
    const policies = await this.repo.countLeavePoliciesByType(tx, leaveTypeId);
    if (policies > 0) refs.push({ entity: "leavePolicy", count: policies });
    const entitlements = await this.repo.countLeaveEntitlementsByType(
      tx,
      leaveTypeId,
    );
    if (entitlements > 0)
      refs.push({ entity: "leaveEntitlement", count: entitlements });
    const balances = await this.repo.countLeaveBalancesByType(tx, leaveTypeId);
    if (balances > 0) refs.push({ entity: "leaveBalance", count: balances });
    const requests = await this.repo.countLeaveRequestsByType(tx, leaveTypeId);
    if (requests > 0) refs.push({ entity: "leaveRequest", count: requests });
    const adjustments = await this.repo.countLeaveAdjustmentsByType(
      tx,
      leaveTypeId,
    );
    if (adjustments > 0)
      refs.push({ entity: "leaveAdjustment", count: adjustments });
    return refs;
  }

  /** §3.3 — `legalEntityIds` must resolve to live LegalEntity rows
   *  (the reference-validation convention: `active AND deletedAt IS
   *  NULL`; §2.1's rule applies to config references too). The rows
   *  lock FOR NO KEY UPDATE in one id-ordered read — deletes, archive
   *  writes, and key-column updates (incl. a reparent's own row
   *  write) all conflict, so a reference validated here can never
   *  dangle behind a concurrent lifecycle write. NO KEY UPDATE
   *  specifically — not FOR UPDATE — because Postgres takes an
   *  implicit FOR KEY SHARE on an FK's parent row validating the
   *  self-FK during reparent: FOR UPDATE conflicts with it, and
   *  eligibility {A,B} vs reparent B→A cycles into a deadlock; NO KEY
   *  UPDATE coexists with KEY SHARE while still blocking every write
   *  the reference cares about. Every bad entry reports its ORIGINAL
   *  index — per-field VALIDATION_FAILED detail. */
  private async assertEligibilityReferences(
    tx: BusinessTx,
    eligibility: LeavePolicyCreateInput["eligibility"],
  ): Promise<void> {
    const ids = eligibility?.legalEntityIds ?? [];
    const rows = new Map(
      (await this.org.lockLegalEntitiesByIds(tx, ids)).map((r) => [r.id, r]),
    );
    const issues: { path: string; message: string }[] = [];
    for (const [i, id] of ids.entries()) {
      const row = rows.get(id);
      if (row === undefined) {
        issues.push({
          path: `eligibility.legalEntityIds.${i}`,
          message: "does not resolve to a LegalEntity",
        });
      } else if (!row.active || row.deletedAt !== null) {
        issues.push({
          path: `eligibility.legalEntityIds.${i}`,
          message:
            "references an inactive or archived LegalEntity — §2.1's active-reference rule applies to config references",
        });
      }
    }
    if (issues.length > 0) throw validationFailed(issues);
  }

  // ── LeaveType — reads ─────────────────────────────────────────────

  async listTypes(q: ListTypesQuery, actor: AuthPrincipal) {
    this.viewGate(q, actor);
    const cursor = this.decodeIdCursor(q.cursor);
    const rows = await this.repo.withTx((tx) =>
      this.repo.listLeaveTypesPage(tx, {
        limit: (q.limit ?? 100) + 1, // one past the page for nextCursor
        ...(cursor === undefined ? {} : { cursor }),
        ...(q.active === undefined ? {} : { active: q.active === "true" }),
        ...(q.view === undefined ? {} : { view: q.view }),
      }),
    );
    const p = paginateTypes(rows, q.limit ?? 100);
    return { ...p, items: p.items.map(toLeaveTypeDto) };
  }

  async getType(id: string) {
    const row = await this.repo.withTx((tx) =>
      this.repo.findLeaveTypeById(tx, id),
    );
    if (row === undefined) throw leaveNotFound("LeaveType");
    return toLeaveTypeDto(row);
  }

  // ── LeaveType — writes ────────────────────────────────────────────

  /**
   * §2.1/§10 — the code is normalized server-side (the generated
   * column's own rule: `upper(btrim())`) and reserved FOREVER: the
   * duplicate check reads ALL lifecycle states, so an archived or
   * purged row still collides — and the copy names the invisible
   * holder's state. The unique backstops the check→write race via the
   * strict (non-converging) insert leg.
   */
  async createType(
    input: LeaveTypeCreateInput,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
  ): Promise<LeaveResult<LeaveTypeDto>> {
    return this.repo.withTx(async (tx) => {
      const tenantId = this.tenantId();
      const holder = await this.repo.findLeaveTypeByCodeNormalized(
        tx,
        this.repo.normalizeLeaveTypeCode(input.code),
      );
      if (holder !== undefined) {
        const holderState =
          holder.purgedAt !== null
            ? ("purged" as const)
            : holder.deletedAt !== null
              ? ("archived" as const)
              : undefined;
        throw leaveTypeCodeInUse(input.code, holderState);
      }
      const row = await this.repo
        .insertLeaveType(tx, { ...input, createdBy: actor.userId })
        .catch((e: unknown) => {
          if (isUniqueViolation(e)) throw leaveTypeCodeInUse(input.code);
          throw e;
        });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "leave.type.created",
          "leaveType",
          row.id,
          actor,
          meta,
          {
            newValues: toLeaveTypeDto(row),
          },
        ),
      );
      return { item: toLeaveTypeDto(row) };
    });
  }

  /**
   * §10 — config fields editable; `code` rejected at the shape
   * boundary (reserved forever); `unit` is the frozen axis —
   * PATCH-able while unreferenced, rejected once any inbound
   * reference exists (policies/entitlements/balances/requests/
   * adjustments are denominated in it — leave.md §2.2's recorded
   * ruling). `active=false` on a still-referenced type is allowed +
   * flagged (§2.1: existing references stay valid history; new
   * references reject).
   */
  async updateType(
    id: string,
    patch: LeaveTypePatchInput,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
  ): Promise<LeaveResult<LeaveTypeDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findLeaveTypeByIdForUpdate(tx, id);
      if (existing === undefined) throw leaveNotFound("LeaveType");
      this.guardPatchable(existing, patch);

      // Both the unit-freeze check and the deactivate warnings read
      // the same reference set — pay for it once per PATCH.
      let typeRefs: ReferenceCount[] | undefined;
      const loadRefs = async () =>
        (typeRefs ??= await this.leaveTypeReferences(tx, id));

      if (patch.unit !== undefined && patch.unit !== existing.unit) {
        const refs = await loadRefs();
        if (refs.length > 0) {
          throw validationFailed([
            {
              path: "unit",
              message:
                "unit is frozen once the type is referenced — " +
                `${refs.map((r) => `${r.count} ${r.entity}`).join(", ")} ` +
                "are denominated in it (leave.md §2.2)",
            },
          ]);
        }
      }

      const row = await this.repo.updateLeaveType(tx, id, {
        ...patch,
        updatedBy: actor.userId,
      });
      if (row === undefined) throw leaveNotFound("LeaveType");

      const warnings =
        patch.active === false && existing.active === true
          ? (await loadRefs()).map(
              (r) =>
                `LeaveType is still referenced by ${r.count} ${r.entity}` +
                `${r.count === 1 ? "" : "s"} — the reference stays valid ` +
                "history; new references reject",
            )
          : [];

      const action =
        patch.active !== undefined && patch.active !== existing.active
          ? `leave.type.${patch.active ? "activated" : "deactivated"}`
          : "leave.type.updated";
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(action, "leaveType", id, actor, meta, {
          changedFields: changedKeys(existing, row),
          previousValues: toLeaveTypeDto(existing),
          newValues: toLeaveTypeDto(row),
        }),
      );
      return warnings.length > 0
        ? { item: toLeaveTypeDto(row), warnings }
        : { item: toLeaveTypeDto(row) };
    });
  }

  // ── LeaveType — §10 lifecycle transitions ─────────────────────────

  /** Active|Inactive → Archived (`deleted_at` + `active=false` in one
   *  write — the reference profile). */
  async archiveType(id: string, actor: AuthPrincipal, meta: LeaveRequestMeta) {
    return visibilityArchive(
      this.visibilityEnv(),
      this.leaveTypeDescriptor(),
      id,
      actor,
      meta,
    );
  }

  /** Archived → cleared `deleted_at`; lands Active (§10's single-
   *  restore rule). */
  async restoreType(id: string, actor: AuthPrincipal, meta: LeaveRequestMeta) {
    const r = await visibilityRestoreRows(
      this.visibilityEnv(),
      this.leaveTypeDescriptor(),
      [id],
      true,
      actor,
      meta,
    );
    return { item: r.items[0]! };
  }

  /** Archived → Purged (+ mandatory reason in the audit payload). */
  async purgeType(
    id: string,
    reason: string,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
  ) {
    return visibilityPurge(
      this.visibilityEnv(),
      this.leaveTypeDescriptor(),
      id,
      reason,
      actor,
      meta,
    );
  }

  /** Purged → Archived ONLY — system-administrator role gate. */
  async unpurgeType(id: string, actor: AuthPrincipal, meta: LeaveRequestMeta) {
    return visibilityUnpurge(
      this.visibilityEnv(),
      this.leaveTypeDescriptor(),
      id,
      actor,
      meta,
    );
  }

  /** §10 hard delete — privilege (creator / `leave:hard-delete` /
   *  system-administrator) checked FIRST, then zero references; a
   *  referenced type archives, never removes (the RESTRICT FKs
   *  backstop a missed check — the gate is the domain answer). */
  async hardDeleteType(
    id: string,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
  ) {
    return visibilityHardDelete(
      this.visibilityEnv(),
      this.leaveTypeDescriptor(),
      id,
      actor,
      meta,
    );
  }

  private visibilityEnv(): VisibilityEnv {
    return {
      audit: this.audit,
      tenantId: this.tenantId(),
      withTx: (fn) => this.repo.withTx(fn),
      auditEntry: (a, t, e, actor, meta, extra) =>
        this.auditEntry(a, t, e, actor, meta, extra),
    };
  }

  private leaveTypeDescriptor(): VisibilityDescriptor<
    LeaveTypeRow,
    LeaveTypeDto
  > {
    return {
      entity: "LeaveType",
      entityType: "leaveType",
      auditPrefix: "leave.type",
      domainOwnedStatus: false,
      hardDeletePermission: "leave:hard-delete",
      find: (tx, id) => this.repo.findLeaveTypeByIdForUpdate(tx, id),
      write: (tx, id, patch) => this.repo.updateLeaveType(tx, id, patch),
      hardDelete: (tx, id) => this.repo.hardDeleteLeaveType(tx, id),
      references: (tx, id) => this.leaveTypeReferences(tx, id),
      toDto: toLeaveTypeDto,
      errors: {
        notFound: leaveNotFound,
        invalidTransition: leaveInvalidTransition,
        purgeReasonRequired: leavePurgeReasonRequired,
        referenced: leaveReferenced,
      },
    };
  }

  // ── LeavePolicy — reads ───────────────────────────────────────────

  async listPolicies(q: ListPoliciesQuery, actor: AuthPrincipal) {
    this.viewGate(q, actor);
    const rows = await this.repo.withTx((tx) =>
      this.repo.listLeavePoliciesPage(tx, {
        limit: (q.limit ?? 100) + 1,
        ...(q.leaveTypeId === undefined ? {} : { leaveTypeId: q.leaveTypeId }),
        ...(q.view === undefined ? {} : { view: q.view }),
        after: this.decodePolicyCursor(q.cursor),
      }),
    );
    const p = paginatePolicies(rows, q.limit ?? 100);
    return { ...p, items: p.items.map(toLeavePolicyDto) };
  }

  async getPolicy(id: string) {
    const row = await this.repo.withTx((tx) =>
      this.repo.findLeavePolicyById(tx, id),
    );
    if (row === undefined) throw leaveNotFound("LeavePolicy");
    return toLeavePolicyDto(row);
  }

  // ── LeavePolicy — writes ──────────────────────────────────────────

  /**
   * §3.1's succession write — inside ONE transaction under the
   * per-type advisory lock:
   *
   *   1. the type must accept new references (§2.1 — `active AND
   *      deletedAt IS NULL`; an inactive/archived type rejects);
   *   2. `legalEntityIds` resolve to live LegalEntity rows (§3.3);
   *   3. `pg_advisory_xact_lock(hashtext(tenant|type))` serializes all
   *      writers on this type — the loser's overlap read sees the
   *      winner's committed window set; two types never queue;
   *   4. overlap check over `[from, to)` — the compensation
   *      precedent: exactly ONE overlapping row may absorb as the
   *      predecessor close, and ONLY the open-ended window started
   *      strictly before the new window; every other overlap →
   *      `LEAVE_POLICY_OVERLAP`;
   *   5. close the predecessor (`UPDATE effective_to` — the column
   *      grant's whole purpose) + insert the new version;
   *   6. audit BOTH sides — the close records `closedByPolicyId`, the
   *      insert records `supersedesPolicyId`; "window N closed by
   *      version N+1" reads straight off the trail.
   */
  async createPolicy(
    input: LeavePolicyCreateInput,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
  ): Promise<LeaveResult<LeavePolicyDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      // Lock order is the serialization story: per-type advisory →
      // type row → entity rows (eligibility). The advisory lock is
      // keyed on the id alone (no row needed); the FOR UPDATE type
      // read under it re-validates state at decision time — a type
      // archived or hard-deleted while this POST queued behind another
      // window write surfaces here, never as a stale-check insert or
      // an FK violation. Lifecycle writes hold the same row lock, so
      // one side always sees the other's committed state.
      await this.repo.acquireLeavePolicyLock(tx, input.leaveTypeId);
      const type = await this.repo.findLeaveTypeByIdForUpdate(
        tx,
        input.leaveTypeId,
      );
      if (type === undefined) throw leaveNotFound("LeaveType");
      if (!type.active || type.deletedAt !== null) {
        throw leaveInactiveReference("leaveTypeId");
      }
      await this.assertEligibilityReferences(tx, input.eligibility);

      const windows = await this.repo.listLeavePoliciesByType(
        tx,
        input.leaveTypeId,
      );
      const newTo = input.effectiveTo ?? null;
      const overlapping = windows.filter((w) =>
        windowsOverlap(
          w.effectiveFrom,
          w.effectiveTo,
          input.effectiveFrom,
          newTo,
        ),
      );
      const predecessor =
        overlapping.length === 1 &&
        overlapping[0]!.effectiveTo === null &&
        overlapping[0]!.effectiveFrom < input.effectiveFrom
          ? overlapping[0]
          : undefined;
      if (overlapping.length > 0 && predecessor === undefined) {
        throw leavePolicyOverlap();
      }
      // §3.1/§4.2's "effective-dated policies don't rewrite history" —
      // a supersede taking effect BEFORE today rewrites elapsed window
      // coverage, and the accrual sweep's policy-live-at-point re-read
      // would then recompute points already posted under the
      // predecessor (posted entitlements are history — a lower
      // backdated rate would silently swallow future grants through
      // the due-vs-posted delta). Backfilling into a coverage GAP
      // stays legal — no settled point could have had a policy.
      if (predecessor !== undefined && input.effectiveFrom < businessToday()) {
        throw leavePolicyBackdated();
      }

      if (predecessor !== undefined) {
        await this.repo.updateLeavePolicyEffectiveTo(
          tx,
          predecessor.id,
          input.effectiveFrom,
          actor.userId,
        );
      }
      const row = await this.repo.insertLeavePolicy(tx, {
        leaveTypeId: input.leaveTypeId,
        name: input.name,
        ...(input.accrualRate === undefined
          ? {}
          : { accrualRate: input.accrualRate.toFixed(2) }),
        ...(input.accrualFrequency === undefined
          ? {}
          : { accrualFrequency: input.accrualFrequency }),
        ...(input.prorationRule === undefined
          ? {}
          : { prorationRule: input.prorationRule }),
        ...(input.carryoverCap === undefined
          ? {}
          : {
              carryoverCap:
                input.carryoverCap === null
                  ? null
                  : input.carryoverCap.toFixed(2),
            }),
        ...(input.carryoverExpiryMonths === undefined
          ? {}
          : { carryoverExpiryMonths: input.carryoverExpiryMonths }),
        ...(input.eligibility === undefined
          ? {}
          : { eligibility: input.eligibility }),
        effectiveFrom: input.effectiveFrom,
        ...(input.effectiveTo === undefined
          ? {}
          : { effectiveTo: input.effectiveTo }),
        createdBy: actor.userId,
      });

      if (predecessor !== undefined) {
        await this.audit.append(
          tx,
          tenantId,
          this.auditEntry(
            "leave.policy.updated",
            "leavePolicy",
            predecessor.id,
            actor,
            meta,
            {
              changedFields: ["effectiveTo"],
              previousValues: { effectiveTo: null },
              newValues: {
                effectiveTo: input.effectiveFrom,
                closedByPolicyId: row.id,
              },
            },
          ),
        );
      }
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "leave.policy.created",
          "leavePolicy",
          row.id,
          actor,
          meta,
          {
            newValues: {
              ...toLeavePolicyDto(row),
              ...(predecessor === undefined
                ? {}
                : { supersedesPolicyId: predecessor.id }),
            },
          },
        ),
      );
      return { item: toLeavePolicyDto(row) };
    });
  }

  /**
   * §3.1/§10.1 — PATCH is the window-close ONLY:
   *
   *   • any criteria/rate key in the body → `VALIDATION_FAILED`
   *     naming §3.1 (a change is a POST supersession, never a PATCH —
   *     and the `UPDATE(effective_to)` column grant makes any other
   *     UPDATE physically impossible anyway);
   *   • a LIVE window accepts an early-close only — `effectiveTo`
   *     pulled inside its current span (an extension is a criteria
   *     change → POST);
   *   • a FUTURE window (`effectiveFrom > today`) may reshape its end
   *     freely — subject to the same non-overlap rule;
   *   • a PAST (already-closed) window is immutable history.
   *
   * Runs under the same per-type advisory lock the succession write
   * holds — a PATCH's overlap assertion must see the same committed
   * window set a concurrent POST sees.
   */
  async patchPolicy(
    id: string,
    patch: LeavePolicyPatchInput,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
  ): Promise<LeaveResult<LeavePolicyDto>> {
    const foreign = Object.keys(patch).filter((k) => k !== "effectiveTo");
    if (foreign.length > 0) {
      throw validationFailed(
        foreign.map((k) => ({
          path: k,
          message:
            "policy criteria/rate fields are immutable via PATCH — a change " +
            "is a POST supersession (leave.md §3.1); the only PATCH-writable " +
            "field is effectiveTo",
        })),
      );
    }
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const preRead = await this.repo.findLeavePolicyById(tx, id);
      if (preRead === undefined) throw leaveNotFound("LeavePolicy");
      await this.repo.acquireLeavePolicyLock(tx, preRead.leaveTypeId);
      const existing = await this.repo.findLeavePolicyById(tx, id, true);
      if (existing === undefined) throw leaveNotFound("LeavePolicy");
      if (existing.purgedAt !== null || existing.deletedAt !== null) {
        throw leaveInvalidTransition(
          "LeavePolicy",
          "update",
          existing.purgedAt !== null ? "purged" : "archived",
        );
      }

      const newTo = patch.effectiveTo;
      if (newTo === undefined) {
        // PATCH carrying only `effectiveTo`-absent keys is a no-op —
        // the row answers as-is (foreign keys already rejected above).
        return { item: toLeavePolicyDto(existing) };
      }
      // `null` CLEARS the end — a §3.1 reshape legal only on a FUTURE
      // window. On an already-open-ended row it changes nothing → the
      // row answers as-is.
      if (newTo === null && existing.effectiveTo === null) {
        return { item: toLeavePolicyDto(existing) };
      }
      if (newTo !== null && newTo <= existing.effectiveFrom) {
        throw validationFailed([
          {
            path: "effectiveTo",
            message: "effectiveTo must be after effectiveFrom",
          },
        ]);
      }

      const today = businessToday();
      if (existing.effectiveTo !== null && existing.effectiveTo <= today) {
        throw validationFailed([
          {
            path: "effectiveTo",
            message:
              "a closed window is immutable history — §3.1 permits edits only on the live or a future window",
          },
        ]);
      }

      if (existing.effectiveFrom > today) {
        // FUTURE window — the end reshapes freely (a bounded date OR
        // a clear to open-ended), subject to the same §3.1
        // non-overlap rule a POST answers to.
        const siblings = await this.repo.listLeavePoliciesByType(
          tx,
          existing.leaveTypeId,
        );
        const clash = siblings.some(
          (w) =>
            w.id !== existing.id &&
            windowsOverlap(
              w.effectiveFrom,
              w.effectiveTo,
              existing.effectiveFrom,
              newTo,
            ),
        );
        if (clash) throw leavePolicyOverlap();
      } else {
        // LIVE window — §3.1's "early-close ONLY": clearing to
        // open-ended would un-close the live span, and a new end may
        // not push past the current span (either is a new version →
        // POST). An open-ended window accepts any valid close.
        if (newTo === null) {
          throw validationFailed([
            {
              path: "effectiveTo",
              message:
                "a live window may only be early-closed — clearing to open-ended is a POST supersession (leave.md §3.1)",
            },
          ]);
        }
        const currentEnd = existing.effectiveTo ?? OPEN_ENDED;
        if (newTo > currentEnd) {
          throw validationFailed([
            {
              path: "effectiveTo",
              message:
                "a live window may only be early-closed — an extension or criteria change is a POST supersession (leave.md §3.1)",
            },
          ]);
        }
      }

      const row = await this.repo.updateLeavePolicyEffectiveTo(
        tx,
        id,
        newTo,
        actor.userId,
      );
      if (row === undefined) throw leaveNotFound("LeavePolicy");
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "leave.policy.updated",
          "leavePolicy",
          id,
          actor,
          meta,
          {
            changedFields: ["effectiveTo"],
            previousValues: { effectiveTo: existing.effectiveTo },
            newValues: { effectiveTo: newTo },
          },
        ),
      );
      return { item: toLeavePolicyDto(row) };
    });
  }

  // ── P3-T3 — the ledger surfaces (§4.1/§4.6/§6, §9.2, §10.1) ──────

  /** §9.2's read-key sets — the balance VIEW is the manager surface
   *  (`team:read` → the subtree's balance rows); the posting
   *  histories (entitlements/adjustments) are `leave:read`-only — the
   *  matrix's manager cell names `/team/balances`, not the ledger
   *  line items. The self axis (`ownEmployeeId`) is independent — a
   *  keyless principal still reads own rows. */
  private static readonly LEDGER_BALANCE_KEYS = ["leave:read", "team:read"];
  private static readonly LEDGER_HISTORY_KEYS = ["leave:read"];

  /** The employee must exist AND sit inside the caller's resolved
   *  read set — out-of-scope answers NOT_FOUND, never a 403 that
   *  confirms the row exists (the rowset readable-row precedent). */
  private async assertLedgerReadable(
    tx: BusinessTx,
    actor: AuthPrincipal,
    employeeId: string,
    keys: readonly string[],
  ): Promise<void> {
    const employee = await this.employees.findEmployeeById(tx, employeeId);
    if (employee === undefined) throw leaveNotFound("Employee");
    const scope = await this.scope.resolve(tx, actor);
    if (
      !scopeCoversAny(scope, employeeId, keys) &&
      employeeId !== scope.ownEmployeeId
    ) {
      throw leaveNotFound("Employee");
    }
  }

  /** The write gate — `leave:write` covering the employee (404
   *  posture like the read), then the liveness check under the NKU
   *  lock: deletedAt/purgedAt/separated → 422 (a separation landing
   *  mid-post serializes on the row lock, never validates stale). */
  private async assertLedgerWritable(
    tx: BusinessTx,
    actor: AuthPrincipal,
    employeeId: string,
  ): Promise<void> {
    const employee = await this.employees.findEmployeeByIdForNoKeyUpdate(
      tx,
      employeeId,
    );
    if (employee === undefined) throw leaveNotFound("Employee");
    const scope = await this.scope.resolve(tx, actor);
    if (!scopeCovers(scope, employeeId, "leave:write")) {
      throw leaveNotFound("Employee");
    }
    if (
      employee.deletedAt !== null ||
      employee.purgedAt !== null ||
      employee.status === "separated"
    ) {
      throw employeeInactiveReference("employeeId");
    }
  }

  /** §5.2's business-date "today" for THIS employee —
   *  `WorkSchedule.timezone → LegalEntity.timezone → UTC` (the
   *  recorded fallback chain). The expiryUnposted boundary and the
   *  live-policy window evaluate in the zone the employee works —
   *  UTC-only evaluation under-counts expired carry for up to a day
   *  around the boundary. Public since P3-T6 — the presence/accrual/
   *  carryover sweeps evaluate "today" per employee through the same
   *  chain (a UTC-only sweep would drift against the §8.4 edge). */
  async businessTodayFor(tx: BusinessTx, employeeId: string): Promise<string> {
    const zones = await this.employees.findEmployeeTimezone(tx, employeeId);
    return todayIn(
      resolveBusinessZone(zones?.workSchedule, zones?.legalEntity),
      new Date(),
    );
  }

  /** §4.1's `leave.yearStart` TenantSetting (`MM-DD`) — the canon
   *  `'01-01'` default on absent/malformed values. Public since
   *  P3-T6 — the sweeps derive periods through the same read (never
   *  a second source of "which year is this"). */
  async leaveYearStart(tx: BusinessTx): Promise<string> {
    const row = await this.repo.getTenantSetting(tx, SEED_LEAVE_YEAR_START_KEY);
    return parseLeaveYearStart(row?.value);
  }

  /** `period` is derived structure, never free input — a posted
   *  period must be a legal leave-year start. */
  private assertPeriodAligned(yearStart: string, period: string): void {
    if (!isLeavePeriodStart(yearStart, period)) {
      throw validationFailed([
        {
          path: "period",
          message:
            `period must be a leave-year start under leave.yearStart ` +
            `(${yearStart}) — the leave year containing this date starts ` +
            leavePeriodStart(yearStart, period),
        },
      ]);
    }
  }

  /** §4.1 — off-quantum REJECTS, never rounds. Returns the integer
   *  quantum count. */
  private assertOnQuantum(unit: string, path: string, amount: number): number {
    const quanta = quantizeAmount(unit, amount);
    if (quanta === null) {
      throw validationFailed([
        {
          path,
          message:
            `${path} must quantize to the type's ${unit} quantum ` +
            `(${unit === "hour" ? "0.25" : "0.5"} multiples)`,
        },
      ]);
    }
    return quanta;
  }

  /** §2.1's active-reference rule under the NKU validation lock —
   *  missing → NOT_FOUND, inactive/archived/purged → 422 (the
   *  createPolicy convention). */
  private async assertLiveTypeForLedger(
    tx: BusinessTx,
    leaveTypeId: string,
  ): Promise<LeaveTypeRow> {
    const type = await this.repo.findLeaveTypeByIdForNoKeyUpdate(
      tx,
      leaveTypeId,
    );
    if (type === undefined) throw leaveNotFound("LeaveType");
    if (!type.active || type.deletedAt !== null || type.purgedAt !== null) {
      throw leaveInactiveReference("leaveTypeId");
    }
    return type;
  }

  /** `sourcePolicyId` — a live policy OF THE SAME TYPE (§6.1's
   *  provenance ref); missing/visibility-dead → 422, cross-type or
   *  outside the `[effective_from, effective_to)` window →
   *  VALIDATION_FAILED (a grant permanently names its authoring
   *  policy — provenance can't cite a policy that wasn't live). */
  private async assertLedgerSourcePolicy(
    tx: BusinessTx,
    policyId: string,
    leaveTypeId: string,
    today: string,
  ): Promise<void> {
    const policy = await this.repo.findLeavePolicyByIdForNoKeyUpdate(
      tx,
      policyId,
    );
    if (
      policy === undefined ||
      policy.deletedAt !== null ||
      policy.purgedAt !== null
    ) {
      throw leaveInactiveReference("sourcePolicyId");
    }
    if (policy.leaveTypeId !== leaveTypeId) {
      throw validationFailed([
        {
          path: "sourcePolicyId",
          message: "must name a LeavePolicy of the same leave type",
        },
      ]);
    }
    if (
      policy.effectiveFrom > today ||
      (policy.effectiveTo !== null && policy.effectiveTo <= today)
    ) {
      throw validationFailed([
        {
          path: "sourcePolicyId",
          message:
            "must name a LeavePolicy live at the posting date " +
            `(the [effective_from, effective_to) window contains ${today})`,
        },
      ]);
    }
  }

  /**
   * §6.2 — `available` for ONE balance row, `expiryUnposted`
   * included (§4.6): derived on read AND on write-gate evaluation,
   * never stored. The Σ reads run only when the live policy's
   * `carryoverExpiryMonths` boundary is crossed — otherwise the term
   * is 0 by construction. Integer quantum counts throughout.
   */
  private async deriveAvailableQuanta(
    tx: BusinessTx,
    balance: LeaveBalanceRow,
    unit: string,
    today: string,
  ): Promise<number> {
    const key = {
      employeeId: balance.employeeId,
      leaveTypeId: balance.leaveTypeId,
      period: balance.period,
    };
    const takenQuanta = amountToQuanta(unit, balance.taken);
    const policy = await this.repo.findLeavePolicyLiveAt(
      tx,
      balance.leaveTypeId,
      today,
    );
    const months = policy?.carryoverExpiryMonths ?? null;
    let expiryUnposted = 0;
    if (months !== null && today >= addLeaveMonths(key.period, months)) {
      const [carried, posted] = await Promise.all([
        this.repo.sumLeaveCarriedOver(tx, key),
        this.repo.sumCarryoverExpiryAdjustments(tx, key),
      ]);
      expiryUnposted = expiryUnpostedQuanta({
        carryoverExpiryMonths: months,
        period: key.period,
        today,
        carriedQuanta: amountToQuanta(unit, carried),
        postedExpiryQuanta: amountToQuanta(unit, posted),
        takenQuanta,
      });
    }
    return availableQuanta({
      entitledQuanta: amountToQuanta(unit, balance.entitled),
      adjustedQuanta: amountToQuanta(unit, balance.adjusted),
      takenQuanta,
      pendingQuanta: amountToQuanta(unit, balance.pending),
      expiryUnpostedQuanta: expiryUnposted,
    });
  }

  /** The batched twin for a balances page — one type-set read, one
   *  live-policy read, and the two Σ reads grouped over ONLY the
   *  keys whose carry could be past the boundary (a page of
   *  non-expiring balances pays zero Σ queries). Returns the
   *  DERIVED DECIMAL amount per balance id (the quanta→wire
   *  conversion happens here — the batch owns the unit map). */
  private async deriveAvailableBatch(
    tx: BusinessTx,
    employeeId: string,
    rows: LeaveBalanceRow[],
    today: string,
  ): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (rows.length === 0) return out;
    const typeIds = [...new Set(rows.map((r) => r.leaveTypeId))];
    const [types, policies] = await Promise.all([
      this.repo.listLeaveTypesByIds(tx, typeIds),
      this.repo.listLeavePoliciesLiveAt(tx, typeIds, today),
    ]);
    const unitByType = new Map(types.map((t) => [t.id, t.unit]));
    const policyByType = new Map(policies.map((p) => [p.leaveTypeId, p]));
    const expiryKeys = rows
      .filter((r) => {
        const months = policyByType.get(r.leaveTypeId)?.carryoverExpiryMonths;
        return (
          months !== null &&
          months !== undefined &&
          today >= addLeaveMonths(r.period, months)
        );
      })
      .map((r) => ({ leaveTypeId: r.leaveTypeId, period: r.period }));
    const [carried, posted] = await Promise.all([
      this.repo.sumLeaveCarriedOverByPeriods(tx, employeeId, expiryKeys),
      this.repo.sumCarryoverExpiryByPeriods(tx, employeeId, expiryKeys),
    ]);
    for (const row of rows) {
      const unit = unitByType.get(row.leaveTypeId);
      if (unit === undefined) {
        // RESTRICT + the zero-reference hard-delete keep the type row
        // while any balance references it — a miss is corruption, and
        // a silent "day" fallback would mis-quantize an hour type.
        throw new Error(
          `leave_balances row ${row.id} references missing leave type ${row.leaveTypeId}`,
        );
      }
      const takenQuanta = amountToQuanta(unit, row.taken);
      const keyId = this.repo.leaveLedgerKeyId(row);
      const expiryUnposted = expiryUnpostedQuanta({
        carryoverExpiryMonths: policyByType.get(row.leaveTypeId)
          ?.carryoverExpiryMonths,
        period: row.period,
        today,
        carriedQuanta: amountToQuanta(unit, carried.get(keyId) ?? "0"),
        postedExpiryQuanta: amountToQuanta(unit, posted.get(keyId) ?? "0"),
        takenQuanta,
      });
      out.set(
        row.id,
        Number.parseFloat(
          quantaToAmount(
            unit,
            availableQuanta({
              entitledQuanta: amountToQuanta(unit, row.entitled),
              adjustedQuanta: amountToQuanta(unit, row.adjusted),
              takenQuanta,
              pendingQuanta: amountToQuanta(unit, row.pending),
              expiryUnpostedQuanta: expiryUnposted,
            }),
          ),
        ),
      );
    }
    return out;
  }

  /** §4.6's gate — the spend's post-state must stay `available >= 0`
   *  unless the type allows overdraw; there is NO admin bypass (an
   *  adjustment post answers to the same gate a request will). */
  private assertSpendable(
    unit: string,
    type: { allowNegativeBalance: boolean },
    availableQuanta: number,
    spendQuanta: number,
  ): void {
    if (availableQuanta - spendQuanta < 0 && !type.allowNegativeBalance) {
      throw leaveInsufficientBalance(
        quantaToAmount(unit, availableQuanta),
        quantaToAmount(unit, spendQuanta),
      );
    }
  }

  /** The posting ledgers' `(created_at, id)` keyset — the cursor
   *  carries `extract(epoch …)`'s full µs precision (a Date would
   *  truncate to ms and duplicate the boundary row). */
  private decodeLedgerCursor(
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

  /** The balances' `(period, leave_type_id)` keyset. */
  private decodeBalanceCursor(
    cursor: string | undefined,
  ): { period: string; leaveTypeId: string } | undefined {
    if (cursor === undefined) return undefined;
    const idx = cursor.indexOf("~");
    const period = idx > 0 ? cursor.slice(0, idx) : "";
    const leaveTypeId = idx > 0 ? cursor.slice(idx + 1) : "";
    if (
      !businessDate.safeParse(period).success ||
      !UUID_PATTERN.test(leaveTypeId)
    ) {
      throw validationFailed([
        { path: "cursor", message: "malformed pagination cursor" },
      ]);
    }
    return { period, leaveTypeId: leaveTypeId.toLowerCase() };
  }

  // ── LeaveEntitlement — §10.1 (manual grant posting) ───────────────

  async listEntitlements(q: ListEntitlementsQuery, actor: AuthPrincipal) {
    const limit = q.limit ?? 100;
    const after = this.decodeLedgerCursor(q.cursor);
    return this.repo.withTx(async (tx) => {
      await this.assertLedgerReadable(
        tx,
        actor,
        q.employeeId,
        LeaveService.LEDGER_HISTORY_KEYS,
      );
      const rows = await this.repo.listLeaveEntitlementsPage(tx, {
        employeeId: q.employeeId,
        limit: limit + 1,
        ...(q.period === undefined ? {} : { period: q.period }),
        ...(q.leaveTypeId === undefined ? {} : { leaveTypeId: q.leaveTypeId }),
        after,
      });
      const items = rows.slice(0, limit);
      const last = items.at(-1);
      return {
        items: items.map(toLeaveEntitlementDto),
        nextCursor:
          rows.length > limit && last !== undefined
            ? `${last.cursorEpoch}~${last.id}`
            : null,
      };
    });
  }

  /**
   * §10.1's manual grant — the §6.3 spine in ONE tx:
   *
   *   1. `leave:write` covering the employee + the employee is live
   *      (the NKU reference lock serializes a mid-post separation);
   *   2. the type accepts new references (§2.1, NKU lock); `period`
   *      is a legal leave-year start under `leave.yearStart`;
   *      `amount` lands ON the type's quantum; `sourcePolicyId` names
   *      a live policy of the same type;
   *   3. `ensureLeaveBalance` — insert-or-read + FOR UPDATE, THE
   *      serialization point: every concurrent writer on
   *      `(employee, type, period)` queues here;
   *   4. the append-only insert, then `recomputeLeaveBalance` — each
   *      materialized column SET from its Σ-source (a projection,
   *      never `+=`);
   *   5. `leave.entitlement.posted` outbox + audit (same tx —
   *      `newValues.balanceDelta` records the entitled movement; the
   *      balance row itself is never separately audited).
   */
  async postEntitlement(
    input: PostEntitlementInput,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
    opts: { idempotencyKey?: string } = {},
  ): Promise<LeaveResult<LeaveEntitlementDto>> {
    const tenantId = this.tenantId();
    let result: LeaveResult<LeaveEntitlementDto>;
    try {
      result = await this.repo.withTx(async (tx) => {
        await this.assertLedgerWritable(tx, actor, input.employeeId);
        const type = await this.assertLiveTypeForLedger(tx, input.leaveTypeId);
        const yearStart = await this.leaveYearStart(tx);
        this.assertPeriodAligned(yearStart, input.period);
        const amountQuanta = this.assertOnQuantum(
          type.unit,
          "amount",
          input.amount,
        );
        // The CHECK's `> 0` as a domain answer — service-direct
        // callers (T5's sweeps, T6) bypass the DTO edge.
        if (amountQuanta <= 0) {
          throw validationFailed([
            { path: "amount", message: "amount must be positive" },
          ]);
        }
        const carriedQuanta =
          input.carriedOver === undefined || input.carriedOver === null
            ? null
            : this.assertOnQuantum(type.unit, "carriedOver", input.carriedOver);
        if (carriedQuanta !== null && carriedQuanta > amountQuanta) {
          throw validationFailed([
            {
              path: "carriedOver",
              message:
                "carriedOver must be within [0, amount] (the §6.1 CHECK)",
            },
          ]);
        }
        if (
          input.sourcePolicyId !== undefined &&
          input.sourcePolicyId !== null
        ) {
          const today = await this.businessTodayFor(tx, input.employeeId);
          await this.assertLedgerSourcePolicy(
            tx,
            input.sourcePolicyId,
            input.leaveTypeId,
            today,
          );
        }
        const key = {
          employeeId: input.employeeId,
          leaveTypeId: input.leaveTypeId,
          period: input.period,
        };
        await this.repo.ensureLeaveBalance(tx, key, actor.userId);
        const row = await this.repo.insertLeaveEntitlement(tx, {
          ...key,
          amount: quantaToAmount(type.unit, amountQuanta),
          carriedOver:
            carriedQuanta === null
              ? null
              : quantaToAmount(type.unit, carriedQuanta),
          sourcePolicyId: input.sourcePolicyId ?? null,
          idempotencyKey: opts.idempotencyKey ?? null,
          createdBy: actor.userId,
        });
        await this.repo.recomputeLeaveBalance(tx, key, yearStart, actor.userId);
        await this.outbox.append(tx, tenantId, {
          type: "leave.entitlement.posted",
          payload: {
            tenant_id: tenantId,
            entitlementId: row.id,
            employeeId: row.employeeId,
            leaveTypeId: row.leaveTypeId,
            period: row.period,
            amount: row.amount,
            carriedOver: row.carriedOver,
            sourcePolicyId: row.sourcePolicyId,
          },
        });
        await this.audit.append(
          tx,
          tenantId,
          this.auditEntry(
            "leave.entitlement.posted",
            "leaveEntitlement",
            row.id,
            actor,
            meta,
            {
              newValues: {
                ...toLeaveEntitlementDto(row),
                balanceDelta: { entitled: `+${row.amount}` },
              },
            },
          ),
        );
        return { item: toLeaveEntitlementDto(row) };
      });
    } catch (error) {
      // §10.1's `Idempotency-Key` convention — a retried post's insert
      // hit the partial unique; answer the FIRST mint's row (the
      // replay writes no second outbox/audit — the original post's
      // rows are the one true event). A key claimed by a DIFFERENT
      // shape (another employee, another amount/policy/period) or only
      // a dead row can never answer this post → 409.
      if (opts.idempotencyKey !== undefined && isUniqueViolation(error)) {
        const replayed = await this.repo.withTx((tx) =>
          this.repo.findLeaveEntitlementByIdempotencyKey(
            tx,
            opts.idempotencyKey!,
          ),
        );
        if (
          replayed === undefined ||
          replayed.employeeId !== input.employeeId ||
          replayed.leaveTypeId !== input.leaveTypeId ||
          replayed.period !== input.period ||
          Number(replayed.amount) !== input.amount ||
          (replayed.carriedOver === null
            ? null
            : Number(replayed.carriedOver)) !== (input.carriedOver ?? null) ||
          (replayed.sourcePolicyId ?? null) !== (input.sourcePolicyId ?? null)
        ) {
          throw leaveIdempotencyConflict();
        }
        return { item: toLeaveEntitlementDto(replayed) };
      }
      throw error;
    }
    await this.outbox.drainPending(tenantId).catch(() => {});
    return result;
  }

  // ── LeaveBalance — §10.1 (the materialized read model) ────────────

  async listBalances(q: ListBalancesQuery, actor: AuthPrincipal) {
    const limit = q.limit ?? 100;
    const after = this.decodeBalanceCursor(q.cursor);
    return this.repo.withTx(async (tx) => {
      await this.assertLedgerReadable(
        tx,
        actor,
        q.employeeId,
        LeaveService.LEDGER_BALANCE_KEYS,
      );
      const rows = await this.repo.listLeaveBalancesPage(tx, {
        employeeId: q.employeeId,
        limit: limit + 1,
        ...(q.period === undefined ? {} : { period: q.period }),
        after,
      });
      const items = rows.slice(0, limit);
      const today = await this.businessTodayFor(tx, q.employeeId);
      const available = await this.deriveAvailableBatch(
        tx,
        q.employeeId,
        items,
        today,
      );
      const last = items.at(-1);
      return {
        items: items.map((r) => toLeaveBalanceDto(r, available.get(r.id) ?? 0)),
        nextCursor:
          rows.length > limit && last !== undefined
            ? `${last.period}~${last.leaveTypeId}`
            : null,
      };
    });
  }

  // ── LeaveAdjustment — §10.1 (the correction ledger) ───────────────

  async listAdjustments(q: ListAdjustmentsQuery, actor: AuthPrincipal) {
    const limit = q.limit ?? 100;
    const after = this.decodeLedgerCursor(q.cursor);
    return this.repo.withTx(async (tx) => {
      await this.assertLedgerReadable(
        tx,
        actor,
        q.employeeId,
        LeaveService.LEDGER_HISTORY_KEYS,
      );
      const rows = await this.repo.listLeaveAdjustmentsPage(tx, {
        employeeId: q.employeeId,
        limit: limit + 1,
        ...(q.period === undefined ? {} : { period: q.period }),
        after,
      });
      const items = rows.slice(0, limit);
      const last = items.at(-1);
      return {
        items: items.map(toLeaveAdjustmentDto),
        nextCursor:
          rows.length > limit && last !== undefined
            ? `${last.cursorEpoch}~${last.id}`
            : null,
      };
    });
  }

  /**
   * §10.1's admin adjustment — the same §6.3 spine as the grant,
   * PLUS the §4.6 spendable gate: a negative amount whose post
   * drives `available < 0` requires the type's
   * `allowNegativeBalance` — evaluated under the balance row lock
   * against the derived `available` (expiryUnposted included), with
   * NO admin bypass. Outbox is `leave.adjusted`, audit
   * `leave.adjustment.created` (§12.1 vs §12.3 verbatim); `actorId`
   * binds the posting user (NULL is the sweep's, never a user
   * post's).
   */
  async postAdjustment(
    input: PostAdjustmentInput,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
    opts: { idempotencyKey?: string } = {},
  ): Promise<LeaveResult<LeaveAdjustmentDto>> {
    const tenantId = this.tenantId();
    let result: LeaveResult<LeaveAdjustmentDto>;
    try {
      result = await this.repo.withTx(async (tx) => {
        await this.assertLedgerWritable(tx, actor, input.employeeId);
        const type = await this.assertLiveTypeForLedger(tx, input.leaveTypeId);
        const yearStart = await this.leaveYearStart(tx);
        this.assertPeriodAligned(yearStart, input.period);
        const amountQuanta = this.assertOnQuantum(
          type.unit,
          "amount",
          input.amount,
        );
        // The CHECK's `<> 0` as a domain answer (DTOs reject it at the
        // edge; the service is the contract for T5/T6's direct posts).
        if (amountQuanta === 0) {
          throw validationFailed([
            { path: "amount", message: "amount must be non-zero" },
          ]);
        }
        const key = {
          employeeId: input.employeeId,
          leaveTypeId: input.leaveTypeId,
          period: input.period,
        };
        const balance = await this.repo.ensureLeaveBalance(
          tx,
          key,
          actor.userId,
        );
        if (amountQuanta < 0) {
          // §5.2's chain — the expiry boundary resolves in the
          // EMPLOYEE's business date, never the server's UTC clock.
          // Looked up only when spendability needs it — a corrupt
          // stored zone can't reach a spend-free post.
          const today = await this.businessTodayFor(tx, input.employeeId);
          const available = await this.deriveAvailableQuanta(
            tx,
            balance,
            type.unit,
            today,
          );
          this.assertSpendable(type.unit, type, available, -amountQuanta);
        }
        const row = await this.repo.insertLeaveAdjustment(tx, {
          ...key,
          amount: quantaToAmount(type.unit, amountQuanta),
          reason: input.reason,
          actorId: actor.userId,
          idempotencyKey: opts.idempotencyKey ?? null,
          createdBy: actor.userId,
        });
        await this.repo.recomputeLeaveBalance(tx, key, yearStart, actor.userId);
        await this.outbox.append(tx, tenantId, {
          type: "leave.adjusted",
          payload: {
            tenant_id: tenantId,
            adjustmentId: row.id,
            employeeId: row.employeeId,
            leaveTypeId: row.leaveTypeId,
            period: row.period,
            amount: row.amount,
            reason: row.reason,
            actorId: actor.userId,
          },
        });
        await this.audit.append(
          tx,
          tenantId,
          this.auditEntry(
            "leave.adjustment.created",
            "leaveAdjustment",
            row.id,
            actor,
            meta,
            {
              newValues: {
                ...toLeaveAdjustmentDto(row),
                balanceDelta: {
                  adjusted: row.amount.startsWith("-")
                    ? row.amount
                    : `+${row.amount}`,
                },
              },
            },
          ),
        );
        return { item: toLeaveAdjustmentDto(row) };
      });
    } catch (error) {
      // §10.1's `Idempotency-Key` convention — same replay rule as the
      // grant: the FIRST mint answers a same-shape retry; a key
      // claimed by a different shape or only a dead row 409s.
      if (opts.idempotencyKey !== undefined && isUniqueViolation(error)) {
        const replayed = await this.repo.withTx((tx) =>
          this.repo.findLeaveAdjustmentByIdempotencyKey(
            tx,
            opts.idempotencyKey!,
          ),
        );
        if (
          replayed === undefined ||
          replayed.employeeId !== input.employeeId ||
          replayed.leaveTypeId !== input.leaveTypeId ||
          replayed.period !== input.period ||
          Number(replayed.amount) !== input.amount ||
          replayed.reason !== input.reason
        ) {
          throw leaveIdempotencyConflict();
        }
        return { item: toLeaveAdjustmentDto(replayed) };
      }
      throw error;
    }
    await this.outbox.drainPending(tenantId).catch(() => {});
    return result;
  }

  // ── P3-T5 — LeaveRequest write paths (§5/§8/§10.1) ──────────────
  //
  //   POST /leave/requests            create draft · direct submit
  //   POST /leave/requests/:id/submit  draft → submitted
  //   POST /leave/requests/:id/cancel  draft|submitted|approved → cancelled
  //   POST /leave/requests/:id/decision the §7.3 decide composition
  //   GET  /leave/requests[/:id]      the §9.2 read axes
  //   POST /leave/requests/attachments          §11 upload (bare FileObject)
  //   POST /leave/requests/:id/attachment/download  §11 signed descriptor
  //
  // Every transition is ONE `withTx` — the §8.1 spine: subject row +
  // Σ re-assert + instance mint/decide/cancel + outbox + audit.

  /** §9.2's request read axes — `leave:read` coverage OR the
   *  own-record axis; out-of-scope answers NOT_FOUND (the ledger
   *  read posture, named on the request resource). */
  private async assertRequestReadable(
    tx: BusinessTx,
    actor: AuthPrincipal,
    employeeId: string,
  ): Promise<void> {
    const scope = await this.scope.resolve(tx, actor);
    if (!(await this.requestReadable(tx, scope, employeeId))) {
      throw leaveRequestNotFound();
    }
  }

  private async requestReadable(
    tx: BusinessTx,
    scope: EmployeeScope,
    employeeId: string,
  ): Promise<boolean> {
    const employee = await this.employees.findEmployeeById(tx, employeeId);
    if (employee === undefined) return false;
    // §9.2's request row — `leave:read` coverage OR the own-record
    // axis. `team:read` deliberately does NOT reach request detail:
    // the manager row grants the /team/calendar PRESENCE view (and
    // decide-when-assigned), not reasons/attachments — private
    // leave data stays behind leave:read or the decision itself.
    return (
      scopeCovers(scope, employeeId, "leave:read") ||
      employeeId === scope.ownEmployeeId
    );
  }

  /** §11's "the approver" axis — §7.3's decide paths evaluated
   *  read-only against the request's bound PENDING task: either direct
   *  authority (original assignee OR §8.4's recorded escalated
   *  employee), a `leaveApprovals` delegate of either, or a
   *  `leave:approve` bound covering the subject employee. A draft
   *  (no instance) or a decided request (no pending task) has no
   *  approver left — the serve window rides the decision window. */
  private async requestDecideable(
    tx: BusinessTx,
    scope: EmployeeScope,
    request: LeaveRequestRow,
  ): Promise<boolean> {
    if (request.workflowInstanceId === null) return false;
    const tasks = await this.workflowRepo.listWorkflowTasksByInstance(
      tx,
      request.workflowInstanceId,
    );
    const task = tasks.find((t) => t.status === "pending");
    if (task === undefined) return false;
    const own = scope.ownEmployeeId;
    if (own !== undefined) {
      // §8.4's additive authority — the pending task's decide set is the
      // original assignee OR the recorded escalated employee, plus the
      // covering delegates of EITHER (the same composition `decide`
      // authorizes; a request-based decide/read must never be narrower
      // than the task-bound route or the escalated approver 404s on the
      // very request the inbox asks them to decide).
      const authorities = [
        ...new Set(
          [task.assigneeEmployeeId, task.escalatedToEmployeeId].filter(
            (id): id is string => id !== null,
          ),
        ),
      ];
      for (const authority of authorities) {
        if (own === authority) return true;
        const coverage = await this.rowset.resolveDelegationCoverage(
          tx,
          authority,
          "leaveApprovals",
          businessToday(),
        );
        if (coverage.includes(own)) return true;
      }
    }
    return scopeCovers(scope, request.employeeId, "leave:approve");
  }

  /** §8.2's filing gate — `employeeId` absent or = the actor's linked
   *  employee is the SELF axis (no key); a foreign id needs
   *  `leave:write` scope-covering, else 404 (the T3 posture — the
   *  clerical filer still never decides). Returns the target id. */
  private async assertFileable(
    tx: BusinessTx,
    actor: AuthPrincipal,
    employeeId: string | undefined,
  ): Promise<string> {
    const scope = await this.scope.resolve(tx, actor);
    const targetId = employeeId ?? scope.ownEmployeeId;
    if (targetId === undefined) throw employeeNotLinked();
    const employee = await this.employees.findEmployeeByIdForNoKeyUpdate(
      tx,
      targetId,
    );
    if (employee === undefined) throw leaveNotFound("Employee");
    if (
      targetId !== scope.ownEmployeeId &&
      !scopeCovers(scope, targetId, "leave:write")
    ) {
      throw leaveNotFound("Employee");
    }
    if (
      employee.deletedAt !== null ||
      employee.purgedAt !== null ||
      employee.status === "separated"
    ) {
      throw employeeInactiveReference("employeeId");
    }
    return targetId;
  }

  /** The cancel/submit row gate — the request's OWNER or a
   *  `leave:write` holder covering its employee; don't-disclose 404
   *  like the write posture everywhere else. */
  private async assertRequestOwned(
    tx: BusinessTx,
    actor: AuthPrincipal,
    request: LeaveRequestRow,
  ): Promise<{ self: boolean }> {
    const scope = await this.scope.resolve(tx, actor);
    if (request.employeeId === scope.ownEmployeeId) return { self: true };
    if (!scopeCovers(scope, request.employeeId, "leave:write")) {
      throw leaveRequestNotFound();
    }
    return { self: false };
  }

  /** §5.2's org reads for a request — the active employment + the
   *  employee's schedule pattern + holiday set. `workScheduleId NULL`
   *  → LEAVE_SCHEDULE_MISSING (counting is impossible; recorded
   *  rather than an invented default). */
  private async requestSchedule(
    tx: BusinessTx,
    employeeId: string,
    range?: { startDate: string; endDate: string } | undefined,
  ): Promise<{
    employment: NonNullable<
      Awaited<ReturnType<EmployeeRepository["findActiveEmployment"]>>
    >;
    weeklyPattern: Record<string, number>;
    holidays: ReadonlySet<string>;
  }> {
    const employment = await this.employees.findActiveEmployment(
      tx,
      employeeId,
    );
    const employee = await this.employees.findEmployeeById(tx, employeeId);
    if (employment === undefined || employee === undefined) {
      throw leaveScheduleMissing();
    }
    if (employee.workScheduleId === null) throw leaveScheduleMissing();
    const schedule = await this.org.findWorkScheduleById(
      tx,
      employee.workScheduleId,
    );
    if (schedule === undefined) throw leaveScheduleMissing();
    const weeklyPattern = schedule.weeklyPattern as Record<string, number>;
    const holidays = new Set<string>();
    if (employee.holidayCalendarId !== null && range !== undefined) {
      for (const date of await this.repo.listHolidayDatesInRange(
        tx,
        employee.holidayCalendarId,
        range.startDate,
        range.endDate,
      )) {
        holidays.add(date);
      }
    }
    return { employment, weeklyPattern, holidays };
  }

  /** §3.3's grammar against the policy LIVE AT THE EVALUATION
   *  (`findLeavePolicyLiveAt`). The predicate itself lives in
   *  `isLeaveEligibleAt` (P3-T6 — ONE evaluator the submit gate and
   *  the accrual sweep's `eligibilityAt(p)` share); this is only its
   *  throwing façade. §3.1 rules the empty case: NO live policy ⇒ no
   *  eligibility criteria — eligible, gated only by balance. */
  private assertEligible(
    policy: LeavePolicyRow | undefined,
    employment: {
      legalEntityId: string;
      startDate: string;
      employmentType: string | null;
    },
    today: string,
  ): void {
    if (!isLeaveEligibleAt(policy, employment, today)) {
      throw leaveNotEligible();
    }
  }

  /** §5.3's per-date day-equivalent sum — the candidate's chargeable
   *  dates each read every OTHER claiming (submitted|approved)
   *  request's equivalent; any shared date over `1` → LEAVE_OVERLAP.
   *  Drafts hold no claim — "drafts may overlap freely" means they
   *  neither get checked at create nor count against a submit
   *  (LEAVE_REQUEST_CLAIMING_STATUSES — the recorded ruling). Hour
   *  equivalents bind the SAME employee's live pattern (§5.3's
   *  formula reads live). */
  private async assertNoOverlap(
    tx: BusinessTx,
    candidate: {
      id?: string | undefined;
      employeeId: string;
      unit: string;
      startDate: string;
      endDate: string;
      startHalf: boolean | null;
      endHalf: boolean | null;
      hours: string | null;
      chargeableDates: { date: string; equivalent: number }[];
    },
    weeklyPattern: Record<string, number>,
    holidays: ReadonlySet<string>,
  ): Promise<void> {
    const others = await this.repo.listLeaveRequestsForOverlap(tx, {
      employeeId: candidate.employeeId,
      statuses: LEAVE_REQUEST_CLAIMING_STATUSES,
      startDate: candidate.startDate,
      endDate: candidate.endDate,
      excludeId: candidate.id,
    });
    for (const day of candidate.chargeableDates) {
      const cap = scheduledHoursForDate(weeklyPattern, day.date);
      // Exact hour-space comparison — §5.3's equivalent e is e·cap
      // hours: day = cap, halved edge = cap/2 (binary-exact halving),
      // hour = its raw hours (quarter-hour grid ⇒ binary-exact).
      // Summing the FRACTIONS re-rounds and can tip an exact full
      // day over 1 (4.5/7 + 2.25/7 + 0.25/7 = 1.0000000000000002).
      let sum =
        candidate.unit === "hour"
          ? Number(candidate.hours ?? "0")
          : day.equivalent === 1
            ? cap
            : cap / 2;
      for (const other of others) {
        if (other.unit === "day" && holidays.has(day.date)) {
          // A holiday charges nothing on a day-unit span — it can't
          // crowd out an hour booking that legally lands there.
          continue;
        }
        if (other.unit === "hour") {
          if (other.startDate === day.date) {
            sum += Number(other.hours ?? "0");
          }
        } else {
          const eq = dayEquivalentAt(other, day.date, cap);
          sum += eq === 1 ? cap : eq === 0.5 ? cap / 2 : 0;
        }
        if (sum > cap) throw leaveOverlap(day.date);
      }
    }
  }

  /** The §8.1 submit leg — shared by direct-submit create and the
   *  `/:id/submit` transition. Gate order is the precondition column
   *  verbatim: amount > 0 → eligibility → overlap → attachment →
   *  period → balance, then the writes in one tx. */
  private async submitLeg(
    tx: BusinessTx,
    args: {
      request: LeaveRequestRow;
      type: LeaveTypeRow;
      actor: AuthPrincipal;
      meta: LeaveRequestMeta;
      /** Direct-submit's `leave.request.created` entry — deferred to
       *  AFTER the balance lock so every path's first audit append
       *  sits past `ensureLeaveBalance` (employee → type → request →
       *  balance → workflow → audit is the write spine's ONE lock
       *  order; an audit-first append inverts it against decide). */
      creationAuditEntry?: AuditEntryInput | undefined;
    },
  ): Promise<LeaveRequestRow> {
    const { request, type, actor, meta } = args;
    const tenantId = this.tenantId();
    // §5.3's cap is per-EMPLOYEE across every type — serialize the
    // submit paths on the employee row before any gate reads (a
    // FOR NO KEY UPDATE lock: concurrent submits queue here and the
    // loser re-reads the winner's committed request in the overlap
    // set; FK checks don't contend). The balance lock is per-type —
    // it can't serialize cross-type submits.
    await this.employees.findEmployeeByIdForNoKeyUpdate(tx, request.employeeId);
    // The LIVE type re-check — `allowHalfDay` is mutable on a
    // referenced type; a draft filed while halves were allowed must
    // not sneak one past a later disable.
    if (
      type.unit === "day" &&
      !type.allowHalfDay &&
      (request.startHalf === true || request.endHalf === true)
    ) {
      throw leaveHalfDayNotAllowed();
    }
    const schedule = await this.requestSchedule(tx, request.employeeId, {
      startDate: request.startDate,
      endDate: request.endDate,
    });
    const today = await this.businessTodayFor(tx, request.employeeId);
    const yearStart = await this.leaveYearStart(tx);

    // §5.2's amount — computed NOW (drafts recompute; the frozen
    // column sets at THIS write, F-LEAVE-2).
    let amount: number;
    let chargeableDates: { date: string; equivalent: number }[];
    if (request.unit === "hour") {
      const hours = Number(request.hours);
      const scheduled = scheduledHoursForDate(
        schedule.weeklyPattern,
        request.startDate,
      );
      if (scheduled <= 0 || hours > scheduled) {
        throw validationFailed([
          {
            path: "hours",
            message: `hours must be in (0, scheduledHours(${request.startDate})=${scheduled}] — §5.1`,
          },
        ]);
      }
      amount = hours;
      chargeableDates = [
        { date: request.startDate, equivalent: hours / scheduled },
      ];
    } else {
      const charged = computeChargeableDays({
        weeklyPattern: schedule.weeklyPattern,
        holidays: schedule.holidays,
        startDate: request.startDate,
        endDate: request.endDate,
        startHalf: request.startHalf === true,
        endHalf: request.endHalf === true,
      });
      amount = charged.amount;
      chargeableDates = charged.days;
    }
    if (!(amount > 0)) {
      throw validationFailed([
        {
          path: "endDate",
          message:
            "no chargeable days in [startDate, endDate] — §5.2's amount must be > 0",
        },
      ]);
    }
    // §4.1's quantum — hour amounts ride the 0.25 grid too.
    const amountQuanta = this.assertOnQuantum(type.unit, "amount", amount);

    // §3.3 — eligibility under the LIVE-AT-SUBMIT policy window.
    const policy = await this.repo.findLeavePolicyLiveAt(
      tx,
      request.leaveTypeId,
      today,
    );
    this.assertEligible(policy, schedule.employment, today);

    // §5.3 — the per-date overlap cap.
    await this.assertNoOverlap(
      tx,
      {
        id: request.id,
        employeeId: request.employeeId,
        unit: request.unit,
        startDate: request.startDate,
        endDate: request.endDate,
        startHalf: request.startHalf,
        endHalf: request.endHalf,
        hours: request.hours,
        chargeableDates,
      },
      schedule.weeklyPattern,
      schedule.holidays,
    );

    // §11 — presence of the ref at submit (scan state deliberately
    // NOT checked — the recorded posture).
    if (type.requiresAttachment && request.attachmentFileObjectId === null) {
      throw leaveAttachmentRequired();
    }

    // §5.4 — the request's period = the period containing startDate;
    // endDate must land inside it.
    const period = leavePeriodStart(yearStart, request.startDate);
    if (request.endDate >= leavePeriodEnd(yearStart, period)) {
      throw leavePeriodSpan();
    }

    // §4.6 — the submit-time balance gate under the row lock.
    const key = {
      employeeId: request.employeeId,
      leaveTypeId: request.leaveTypeId,
      period,
    };
    const balance = await this.repo.ensureLeaveBalance(tx, key, actor.userId);
    const available = await this.deriveAvailableQuanta(
      tx,
      balance,
      type.unit,
      today,
    );
    this.assertSpendable(type.unit, type, available, amountQuanta);

    // The writes — status + FROZEN amount first (the Σ re-assert then
    // picks `pending` up), the mint inside the same tx (a pending-
    // unique race rolls the SUBMIT back), instance id backfilled.
    let updated = await this.repo.updateLeaveRequest(tx, request.id, {
      status: "submitted",
      updatedBy: actor.userId,
      amount: quantaToAmount(type.unit, amountQuanta),
    });
    if (updated === undefined) throw leaveRequestNotFound();
    await this.repo.recomputeLeaveBalance(tx, key, yearStart, actor.userId);
    const employee = await this.employees.findEmployeeById(
      tx,
      request.employeeId,
    );
    // P5-T3 — invoke the published pinned graph through the transactional
    // trigger. The outbox event id is pre-minted so the instance context can
    // honestly name the trigger event before the event row itself exists;
    // both writes commit or roll back together.
    const eventId = randomUUID();
    const basePayload = {
      tenant_id: tenantId,
      ...this.requestPayload(updated, period),
      actorId: actor.userId,
    };
    const triggered = await this.core.trigger(tx, {
      eventType: "leave.requested",
      delivery: "transactional",
      eventId,
      occurredAt: new Date(),
      payload: basePayload,
      subjectType: SUBJECT_TYPE_LEAVE_REQUEST,
      type: WORKFLOW_TYPE_LEAVE_REQUEST,
      requestedBy: employee?.userId ?? null,
      createdBy: actor.userId,
    });
    const instance = triggered.instance;
    const task = triggered.waitTask;
    if (task === undefined) {
      throw new Error(
        "leave.request published graph minted no approval wait task — approvalRequired fail-closed validation is broken",
      );
    }
    updated = await this.repo.updateLeaveRequest(tx, request.id, {
      workflowInstanceId: instance.id,
      updatedBy: actor.userId,
    });
    if (updated === undefined) throw leaveRequestNotFound();
    await this.outbox.append(tx, tenantId, {
      id: eventId,
      type: "leave.requested",
      payload: {
        ...basePayload,
        taskId: task.id,
        assigneeEmployeeId: task.assigneeEmployeeId,
      },
    });
    // The deferred creation audit lands HERE — after the trigger's
    // definition pin, adjacent to the submission audit — so the
    // persisted order still reads created → submitted while EVERY
    // submit path takes the definition lock before the audit chain.
    // Appending earlier would invert the draft-submit order
    // (definition → audit) into a hold-and-wait deadlock against a
    // concurrent submission.
    if (args.creationAuditEntry !== undefined) {
      await this.audit.append(tx, tenantId, args.creationAuditEntry);
    }
    await this.audit.append(
      tx,
      tenantId,
      this.auditEntry(
        "leave.request.submitted",
        "leaveRequest",
        request.id,
        actor,
        meta,
        {
          newValues: {
            ...toLeaveRequestDto(updated, period),
            workflowInstanceId: instance.id,
            taskId: task.id,
          },
        },
      ),
    );
    return updated;
  }

  /** §12.1's shared request payload fields (the `+` rows carry these
   *  verbatim plus their named extras). */
  private requestPayload(
    request: LeaveRequestRow,
    period: string | null,
  ): Record<string, unknown> {
    return {
      requestId: request.id,
      employeeId: request.employeeId,
      leaveTypeId: request.leaveTypeId,
      period,
      amount: request.amount === null ? null : Number(request.amount),
      unit: request.unit,
      startDate: request.startDate,
      endDate: request.endDate,
    };
  }

  /** §8.4 — flip `active → onLeave` iff this DAY-unit request covers
   *  today and the employee is currently `active` (the guarded seam
   *  answers `undefined` for every other state — suspended/separated
   *  never move; hour-unit NEVER flips). Emits the edge event on an
   *  actual transition. */
  private async applyOnLeaveEdge(
    tx: BusinessTx,
    request: LeaveRequestRow,
    today: string,
    actorId?: string,
  ): Promise<boolean> {
    if (request.unit !== "day") return false;
    if (request.startDate > today || request.endDate < today) return false;
    const flipped = await this.employees.updateEmployeeOnLeaveEdge(
      tx,
      request.employeeId,
      "onLeave",
      actorId,
    );
    if (flipped === undefined) return false;
    await this.outbox.append(tx, this.tenantId(), {
      type: "leave.onleave.started",
      payload: {
        tenant_id: this.tenantId(),
        employeeId: request.employeeId,
        requestId: request.id,
        date: today,
      },
    });
    return true;
  }

  /** §8.4's cancel re-eval — `onLeave → active` iff NO other approved
   *  day-unit request covers today (the cancelled row already left
   *  `approved` in-tx, so the coverage read excludes it). */
  private async reevaluateOnLeaveEdge(
    tx: BusinessTx,
    request: LeaveRequestRow,
    today: string,
    actorId?: string,
  ): Promise<boolean> {
    if (request.unit !== "day") return false;
    const covering = await this.repo.listApprovedDayRequestsCovering(
      tx,
      request.employeeId,
      today,
    );
    if (covering.length > 0) return false;
    const flipped = await this.employees.updateEmployeeOnLeaveEdge(
      tx,
      request.employeeId,
      "active",
      actorId,
    );
    if (flipped === undefined) return false;
    await this.outbox.append(tx, this.tenantId(), {
      type: "leave.onleave.ended",
      payload: {
        tenant_id: this.tenantId(),
        employeeId: request.employeeId,
        requestId: request.id,
        date: today,
      },
    });
    return true;
  }

  /** §8.1's cancel spine — shared by the route path AND the §8.3
   *  consumer (`reason`, `cancelledBy`, `actorType` carry the caller). */
  private async cancelLeg(
    tx: BusinessTx,
    args: {
      request: LeaveRequestRow;
      actor: AuthPrincipal;
      meta: LeaveRequestMeta | undefined;
      reason: string | null;
      cancelledBy: string | null;
      system?: boolean | undefined;
    },
  ): Promise<LeaveRequestRow> {
    const { request, actor, meta, reason, cancelledBy } = args;
    const tenantId = this.tenantId();
    const yearStart = await this.leaveYearStart(tx);
    const today = await this.businessTodayFor(tx, request.employeeId);
    const updated = await this.repo.updateLeaveRequest(tx, request.id, {
      status: "cancelled",
      updatedBy: actor.userId,
    });
    if (updated === undefined) throw leaveRequestNotFound();
    // Σ re-assert — `pending` (submitted) or `taken` (approved) drops;
    // a draft carries no balance contribution.
    if (request.status === "submitted" || request.status === "approved") {
      const key = {
        employeeId: request.employeeId,
        leaveTypeId: request.leaveTypeId,
        period: leavePeriodStart(yearStart, request.startDate),
      };
      await this.repo.ensureLeaveBalance(tx, key, actor.userId);
      await this.repo.recomputeLeaveBalance(tx, key, yearStart, actor.userId);
    }
    if (request.workflowInstanceId !== null) {
      await this.core.cancel(tx, request.workflowInstanceId, actor, meta, {
        system: args.system === true,
      });
    }
    let onLeaveApplied = false;
    if (request.status === "approved") {
      onLeaveApplied = await this.reevaluateOnLeaveEdge(
        tx,
        request,
        today,
        actor.userId,
      );
    }
    const period =
      request.amount === null
        ? null
        : leavePeriodStart(yearStart, request.startDate);
    await this.outbox.append(tx, tenantId, {
      type: "leave.cancelled",
      payload: {
        tenant_id: tenantId,
        ...this.requestPayload(updated, period),
        cancelledBy,
        reason,
        system: args.system === true,
        onLeaveApplied,
      },
    });
    const entry: AuditEntryInput = {
      action: "leave.request.cancelled",
      actorType: args.system === true ? "system_job" : "user",
      ...(args.system === true ? {} : { actorId: actor.userId }),
      entityType: "leaveRequest",
      entityId: request.id,
      ...(meta ?? {}),
      newValues: {
        ...toLeaveRequestDto(updated, period),
        cancelledBy,
        reason,
        previousStatus: request.status,
        onLeaveApplied,
      },
    };
    await this.audit.append(tx, tenantId, entry);
    return updated;
  }

  /**
   * §8.3's consumer — `employee.resigned`/`employee.terminated` ride
   * this on the outbox dispatch tx: every open request takes the §8.1
   * cancel spine (`reason 'separation'`, `actorType 'system_job'` audit).
   * `deletedAt` archive deliberately does NOT cascade — no handler is
   * registered for it (the recorded posture).
   */
  private async onSeparation(tx: BusinessTx, payload: unknown): Promise<void> {
    const data = (payload ?? {}) as {
      employeeId?: string;
      actorId?: string;
      historical?: boolean;
    };
    // `historical` events backfill a PAST employment's recorded
    // separation — they name no current departure and must not touch
    // the employee's live requests (writeHistoricalEmployment emits
    // them with `historical: true`).
    if (data.employeeId === undefined || data.historical === true) return;
    const requests = await this.repo.listOpenLeaveRequests(tx, data.employeeId);
    if (requests.length === 0) return;
    // The write spine's one lock order — employee FIRST: the cancel
    // legs below re-eval the onLeave edge on this row after their
    // balance locks, so it must already be held (the submit/decide/
    // cancel paths all take employee before balance too).
    await this.employees.findEmployeeByIdForNoKeyUpdate(tx, data.employeeId);
    // `core.cancel`'s signature still takes an AuthPrincipal — with
    // `system: true` the workflow-side audit stamps actorType
    // 'system_job', while the leave row's write tail uses this same
    // system principal id.
    const actor = {
      userId: data.actorId ?? SYSTEM_PRINCIPAL_ID,
    } as AuthPrincipal;
    for (const request of requests) {
      // The list read is unlocked — a concurrent submit could have
      // flipped a draft since the snapshot. Lock and re-read each row
      // (request BEFORE instance — the write spine's one lock order)
      // so cancelLeg's balance/instance cleanup runs on the true
      // state; a request no longer open is skipped, not unwound.
      const locked = await this.repo.findLeaveRequestById(tx, request.id, true);
      if (
        locked === undefined ||
        (locked.status !== "draft" &&
          locked.status !== "submitted" &&
          locked.status !== "approved")
      ) {
        continue;
      }
      await this.cancelLeg(tx, {
        request: locked,
        actor,
        meta: undefined,
        reason: "separation",
        cancelledBy: data.actorId ?? null,
        system: true,
      });
    }
  }

  /**
   * P3-T6 / §4.4's stale-pending rule — the carryover sweep's seam:
   * every still-`submitted` request on the pair whose derived period
   * precedes `beforePeriod` takes the §8.1 cancel spine
   * (`reason 'period-rollover'`, `actorType 'system_job'` audit,
   * `leave.cancelled` outbox) inside the caller's per-(employee,type)
   * tx. Each row locks FOR UPDATE and re-checks `submitted` — a
   * concurrent decide/cancel that landed between the sweep's
   * enumeration and the item tx skips, never unwinds. Drafts are NOT
   * stale (§4.4 names `submitted` only — a draft holds no claim).
   * Returns the cancelled request ids.
   */
  async cancelStaleSubmittedRequests(
    tx: BusinessTx,
    args: {
      employeeId: string;
      leaveTypeId: string;
      beforePeriod: string;
    },
  ): Promise<string[]> {
    const stale = await this.repo.listSubmittedLeaveRequestsBefore(
      tx,
      args.employeeId,
      args.leaveTypeId,
      args.beforePeriod,
    );
    if (stale.length === 0) return [];
    // Same system principal as the §8.3 consumer — `system: true`
    // makes the workflow-side audit actorType 'system_job', while the
    // leave row's write tail uses this same principal id.
    const actor = {
      userId: SYSTEM_PRINCIPAL_ID,
    } as AuthPrincipal;
    const cancelled: string[] = [];
    for (const row of stale) {
      const locked = await this.repo.findLeaveRequestById(tx, row.id, true);
      if (locked === undefined || locked.status !== "submitted") continue;
      await this.cancelLeg(tx, {
        request: locked,
        actor,
        meta: undefined,
        reason: "period-rollover",
        cancelledBy: null,
        system: true,
      });
      cancelled.push(locked.id);
    }
    return cancelled;
  }

  // ── POST /leave/requests (§8.1 create; draft OR direct submit) ──

  async createRequest(
    input: CreateRequestInput,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
    opts: { idempotencyKey?: string } = {},
  ): Promise<LeaveResult<LeaveRequestDto>> {
    const tenantId = this.tenantId();
    let result: LeaveResult<LeaveRequestDto>;
    // The self axis resolves inside the tx — the replay catch compares
    // against the RESOLVED id (a body's absent employeeId is the
    // linked self, never a foreign row).
    let resolvedEmployeeId: string | undefined;
    try {
      result = await this.repo.withTx(async (tx) => {
        const employeeId = await this.assertFileable(
          tx,
          actor,
          input.employeeId,
        );
        resolvedEmployeeId = employeeId;
        const type = await this.assertLiveTypeForLedger(tx, input.leaveTypeId);
        if (input.unit !== undefined && input.unit !== type.unit) {
          throw leaveUnitMismatch();
        }
        const issues: { path: string; message: string }[] = [];
        if (type.unit === "hour") {
          if (input.startHalf === true || input.endHalf === true) {
            issues.push({
              path: "startHalf",
              message: "half flags are not valid on an hour-unit request",
            });
          }
          if (input.endDate !== input.startDate) {
            issues.push({
              path: "endDate",
              message:
                "hour-unit requests are single-date — multi-day bookings split into one request per date",
            });
          }
          if (input.hours === undefined) {
            issues.push({
              path: "hours",
              message: "hours is required on an hour-unit request",
            });
          }
        } else {
          if (input.hours !== undefined) {
            issues.push({
              path: "hours",
              message: "hours must be absent on a day-unit request",
            });
          }
        }
        if (issues.length > 0) throw validationFailed(issues);
        if (
          type.unit === "day" &&
          !type.allowHalfDay &&
          (input.startHalf === true || input.endHalf === true)
        ) {
          throw leaveHalfDayNotAllowed();
        }
        if (input.hours !== undefined) {
          this.assertOnQuantum("hour", "hours", input.hours);
        }
        if (
          input.attachmentFileObjectId !== undefined &&
          input.attachmentFileObjectId !== null
        ) {
          const file = await this.documents.findFileObjectById(
            tx,
            input.attachmentFileObjectId,
          );
          // §11's provenance gate — existence alone isn't enough: the
          // ref must name a file the CALLER uploaded (`uploadedBy`
          // stamped by the leave upload route). Reaching for a file
          // id learned from a document list would turn this into a
          // download-capability mint (403-shaped deny — the row
          // "isn't attachable" from the caller's view).
          if (file === undefined || file.uploadedBy !== actor.userId) {
            throw leaveInactiveReference("attachmentFileObjectId");
          }
        }
        const reason = input.reason ?? null;
        if (input.submit === true && (reason === null || reason === "")) {
          throw validationFailed([
            {
              path: "reason",
              message: "reason is required non-empty at submit",
            },
          ]);
        }
        const request = await this.repo.insertLeaveRequest(tx, {
          employeeId,
          leaveTypeId: input.leaveTypeId,
          startDate: input.startDate,
          endDate: input.endDate,
          startHalf: type.unit === "day" ? (input.startHalf ?? false) : null,
          endHalf: type.unit === "day" ? (input.endHalf ?? false) : null,
          unit: type.unit,
          hours:
            type.unit === "hour" && input.hours !== undefined
              ? String(input.hours)
              : null,
          reason,
          attachmentFileObjectId: input.attachmentFileObjectId ?? null,
          status: "draft",
          idempotencyKey: opts.idempotencyKey ?? null,
          createdBy: actor.userId,
        });
        const creationAudit = this.auditEntry(
          "leave.request.created",
          "leaveRequest",
          request.id,
          actor,
          meta,
          { newValues: toLeaveRequestDto(request, null) },
        );
        if (input.submit === true) {
          // Direct submit — the creation audit DEFERS into the leg:
          // appending it here would take the tenant audit lock before
          // the balance lock while decide holds them the other way
          // (the deadlock the one-order rule exists to kill).
          const submitted = await this.submitLeg(tx, {
            request,
            type,
            actor,
            meta,
            creationAuditEntry: creationAudit,
          });
          const period = leavePeriodStart(
            await this.leaveYearStart(tx),
            submitted.startDate,
          );
          return { item: toLeaveRequestDto(submitted, period) };
        }
        await this.audit.append(tx, tenantId, creationAudit);
        return { item: toLeaveRequestDto(request, null) };
      });
    } catch (error) {
      // F-LEAVE-3 — the partial unique claimed the key; the FIRST mint
      // answers a same-shape replay, a foreign shape 409s.
      if (opts.idempotencyKey !== undefined && isUniqueViolation(error)) {
        const replayed = await this.repo.withTx((tx) =>
          this.repo.findLeaveRequestByIdempotencyKey(tx, opts.idempotencyKey!),
        );
        if (
          replayed === undefined ||
          replayed.employeeId !== (resolvedEmployeeId ?? input.employeeId) ||
          replayed.leaveTypeId !== input.leaveTypeId ||
          replayed.startDate !== input.startDate ||
          replayed.endDate !== input.endDate ||
          (replayed.startHalf ?? false) !== (input.startHalf ?? false) ||
          (replayed.endHalf ?? false) !== (input.endHalf ?? false) ||
          (replayed.hours === null ? undefined : Number(replayed.hours)) !==
            input.hours ||
          replayed.reason !== (input.reason ?? null) ||
          replayed.attachmentFileObjectId !==
            (input.attachmentFileObjectId ?? null) ||
          // The stored row proves the mint's shape ONLY when it is
          // still a draft — a later-submitted row can't distinguish
          // "created draft" from "created submitted", and returning
          // the first mint's CURRENT state is the honest replay.
          (replayed.status === "draft" && input.submit === true)
        ) {
          throw leaveIdempotencyConflict();
        }
        const period =
          replayed.amount === null
            ? null
            : leavePeriodStart(
                await this.repo.withTx((tx) => this.leaveYearStart(tx)),
                replayed.startDate,
              );
        return { item: toLeaveRequestDto(replayed, period) };
      }
      throw error;
    }
    await this.outbox.drainPending(tenantId).catch(() => {});
    return result;
  }

  // ── POST /leave/requests/:id/submit (draft → submitted) ──────────

  async submitRequest(
    id: string,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
  ): Promise<LeaveResult<LeaveRequestDto>> {
    const tenantId = this.tenantId();
    const result = await this.repo.withTx((tx) =>
      this.submitRequestLeg(tx, { id, actor, meta, selfOnly: false }),
    );
    await this.outbox.drainPending(tenantId).catch(() => {});
    return result;
  }

  /** §8.1's submit spine shared by the admin route and the ESS
   *  `POST /requests/{id}/submit` — `selfOnly` collapses the gate to
   *  the owner axis alone (the same own-bound posture the draft PATCH
   *  + self-cancel rows carry; a foreign id is a 404 by construction,
   *  never an admin-shaped allow). */
  private async submitRequestLeg(
    tx: BusinessTx,
    args: {
      id: string;
      actor: AuthPrincipal;
      meta: LeaveRequestMeta;
      selfOnly: boolean;
    },
  ): Promise<LeaveResult<LeaveRequestDto>> {
    const { id, actor, meta, selfOnly } = args;
    {
      // Canonical write-spine lock order — employee → type → request
      // (createRequest takes the same sequence: assertFileable's
      // employee lock before the type lock before the insert). The
      // peek reads the immutable refs unlocked; the re-locked row is
      // the one every gate and write sees.
      const peek = await this.repo.findLeaveRequestById(tx, id);
      if (peek === undefined) throw leaveRequestNotFound();
      await this.employees.findEmployeeByIdForNoKeyUpdate(tx, peek.employeeId);
      // Re-read under the employee lock's serialization — a draft
      // PATCH that switched `leaveTypeId` commits before our employee
      // wait ends, so the peek's id could lock the WRONG type row and
      // the spend check would apply the stale type's rules while the
      // balance key reads the fresh row's id. Unlocked, but every
      // `leaveTypeId` mutation funnels this lock — the read is the
      // latest committed shape.
      const fresh = await this.repo.findLeaveRequestById(tx, id);
      if (fresh === undefined) throw leaveRequestNotFound();
      // Ownership resolves BEFORE the type reference check — a
      // foreign id paired with an unknown type must not answer a
      // type error where a missing id answers a request error
      // (existence-disclosure, the PATCH review's posture).
      if (selfOnly) {
        const scope = await this.scope.resolve(tx, actor);
        if (fresh.employeeId !== scope.ownEmployeeId) {
          throw leaveRequestNotFound();
        }
      } else {
        await this.assertRequestOwned(tx, actor, fresh);
      }
      // Type LOCK in canonical position (employee → type → request) —
      // but the LIVE check defers past the request's own state gate:
      // a repeated submit on a deactivated type answers the
      // `409 STATE_INVALID` the transition contract promises (the row
      // can never submit again — the reference error would pretend a
      // reactivation fixes it).
      const type = await this.repo.findLeaveTypeByIdForNoKeyUpdate(
        tx,
        fresh.leaveTypeId,
      );
      if (type === undefined) throw leaveNotFound("LeaveType");
      const request = await this.repo.findLeaveRequestById(tx, id, true);
      if (request === undefined) throw leaveRequestNotFound();
      if (request.status !== "draft") {
        throw leaveRequestStateInvalid("submit", request.status);
      }
      if (!type.active || type.deletedAt !== null || type.purgedAt !== null) {
        throw leaveInactiveReference("leaveTypeId");
      }
      const reason = request.reason;
      if (reason === null || reason.trim() === "") {
        throw validationFailed([
          { path: "reason", message: "reason is required non-empty at submit" },
        ]);
      }
      const updated = await this.submitLeg(tx, { request, type, actor, meta });
      const period = leavePeriodStart(
        await this.leaveYearStart(tx),
        updated.startDate,
      );
      return { item: toLeaveRequestDto(updated, period) };
    }
  }

  // ── POST /leave/requests/:id/cancel (§8.1's two cancel rows) ─────

  async cancelRequest(
    id: string,
    input: CancelRequestInput,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
  ): Promise<LeaveResult<LeaveRequestDto>> {
    const tenantId = this.tenantId();
    const result = await this.repo.withTx((tx) =>
      this.cancelRequestLeg(tx, { id, input, actor, meta, selfOnly: false }),
    );
    await this.outbox.drainPending(tenantId).catch(() => {});
    return result;
  }

  /** §8.1's cancel spine shared by the admin route and the ESS
   *  self-cancel — `selfOnly` collapses the gate to the owner axis
   *  alone (a `leave:write` holder's foreign cancel stays on the
   *  admin route; the ESS surface's foreign id is a 404 by
   *  construction, never an admin-shaped allow). */
  private async cancelRequestLeg(
    tx: BusinessTx,
    args: {
      id: string;
      input: CancelRequestInput;
      actor: AuthPrincipal;
      meta: LeaveRequestMeta;
      selfOnly: boolean;
    },
  ): Promise<LeaveResult<LeaveRequestDto>> {
    const { id, input, actor, meta, selfOnly } = args;
    // Same canonical order — employee before request: cancelLeg's
    // onLeave re-eval WRITES the employee row after the balance
    // lock, so the row must already be held (decide + submit take
    // it ahead of the balance too).
    const peek = await this.repo.findLeaveRequestById(tx, id);
    if (peek === undefined) throw leaveRequestNotFound();
    await this.employees.findEmployeeByIdForNoKeyUpdate(tx, peek.employeeId);
    const request = await this.repo.findLeaveRequestById(tx, id, true);
    if (request === undefined) throw leaveRequestNotFound();
    let self: boolean;
    if (selfOnly) {
      const scope = await this.scope.resolve(tx, actor);
      if (request.employeeId !== scope.ownEmployeeId) {
        throw leaveRequestNotFound();
      }
      self = true;
    } else {
      ({ self } = await this.assertRequestOwned(tx, actor, request));
    }
    if (
      request.status !== "draft" &&
      request.status !== "submitted" &&
      request.status !== "approved"
    ) {
      throw leaveRequestStateInvalid("cancel", request.status);
    }
    if (self && request.status === "approved") {
      const today = await this.businessTodayFor(tx, request.employeeId);
      if (request.endDate < today) {
        throw leaveRequestStateInvalid(
          "cancel",
          `${request.status} past endDate`,
        );
      }
    }
    const reason = input.reason?.trim() || null;
    if (!self && reason === null) {
      throw validationFailed([
        {
          path: "reason",
          message: "an admin cancel requires a reason (§8.1)",
        },
      ]);
    }
    const updated = await this.cancelLeg(tx, {
      request,
      actor,
      meta,
      reason,
      cancelledBy: actor.userId,
    });
    const period =
      updated.amount === null
        ? null
        : leavePeriodStart(await this.leaveYearStart(tx), updated.startDate);
    return { item: toLeaveRequestDto(updated, period) };
  }

  // ── POST /leave/requests/:id/decision (§7.3 + §8.1's decide rows) ─

  async decideRequest(
    id: string,
    input: DecisionInput,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
    opts: { idempotencyKey?: string } = {},
  ): Promise<LeaveResult<LeaveRequestDto>> {
    const tenantId = this.tenantId();
    const result = await this.repo.withTx((tx) =>
      this.decideLeg(tx, {
        requestId: id,
        input,
        actor,
        meta,
        idempotencyKey: opts.idempotencyKey,
        boundTask: undefined,
      }),
    );
    await this.outbox.drainPending(tenantId).catch(() => {});
    return result;
  }

  /** The decide spine — shared by `/:id/decision` (request-bound) and
   *  the ESS `/approvals/:taskId/decision` (task-bound). `boundTask`
   *  is the task the route already resolved: its state gates BEFORE
   *  the request-state check so a decided task answers
   *  `APPROVAL_TASK_STATE` verbatim (the request-level gate would
   *  mislabel it `LEAVE_REQUEST_STATE_INVALID`). */
  /** The registered `leave.request.apply-approval` capability — the only
   *  write path behind the built-in update-field node. It owns the leave
   *  invariants, domain event, and subject audit inside the workflow tx. */
  private async applyLeaveApproval(
    tx: BusinessTx,
    input: WorkflowUpdateTargetExecution | WorkflowPostTerminalExecution,
  ): Promise<Record<string, unknown>> {
    const actorId = input.decisionActorId ?? input.actor?.userId;
    const task = input.decisionTask ?? input.task;
    // The graph's own edges/outcome are the routing authority — the
    // provenance only has to name a DECIDED approval task. A decided
    // approve can legitimately terminate on a `reject` node (and a
    // reject on an `approved` one) when a condition rewires the path;
    // requiring the task's outcome to match would roll back a valid
    // decision after it was already written.
    if (
      actorId === undefined ||
      task === undefined ||
      (task.status !== "approved" && task.status !== "rejected")
    ) {
      throw new Error(
        "leave.request.apply-approval requires a decided approval actor/task",
      );
    }
    const tenantId = this.tenantId();
    const id = input.instance.subjectId;
    const request = await this.repo.findLeaveRequestById(tx, id, true);
    if (request === undefined) throw leaveRequestNotFound();
    if (request.status === "approved") {
      return {
        requestStatus: "approved",
        appliedAt: request.decidedAt?.toISOString() ?? null,
      };
    }
    const yearStart = await this.leaveYearStart(tx);
    const period = leavePeriodStart(yearStart, request.startDate);
    const key = {
      employeeId: request.employeeId,
      leaveTypeId: request.leaveTypeId,
      period,
    };
    const type = await this.repo.findLeaveTypeById(tx, request.leaveTypeId);
    if (type === undefined) {
      throw new Error(
        `leave_requests row ${request.id} references missing type ${request.leaveTypeId}`,
      );
    }
    const today = await this.businessTodayFor(tx, request.employeeId);
    const balance = await this.repo.ensureLeaveBalance(tx, key, actorId);
    const amountQuanta = amountToQuanta(type.unit, request.amount ?? "0");
    const available = await this.deriveAvailableQuanta(
      tx,
      balance,
      type.unit,
      today,
    );
    this.assertSpendable(
      type.unit,
      type,
      available + amountQuanta,
      amountQuanta,
    );
    const decidedAt = task.decidedAt ?? new Date();
    const updated = await this.repo.updateLeaveRequest(tx, id, {
      status: "approved",
      updatedBy: actorId,
      decidedBy: actorId,
      decidedAt,
    });
    if (updated === undefined) throw leaveRequestNotFound();
    await this.repo.recomputeLeaveBalance(tx, key, yearStart, actorId);
    const onLeaveApplied = await this.applyOnLeaveEdge(
      tx,
      updated,
      today,
      actorId,
    );
    await this.outbox.append(tx, tenantId, {
      type: "leave.approved",
      payload: {
        tenant_id: tenantId,
        ...this.requestPayload(updated, period),
        taskId: task.id,
        assigneeEmployeeId: task.assigneeEmployeeId,
        actorId,
        decidedBy: actorId,
        onLeaveApplied,
      },
    });
    await this.audit.append(
      tx,
      tenantId,
      this.auditEntry(
        "leave.request.approved",
        "leaveRequest",
        id,
        { userId: actorId },
        input.meta ?? {},
        {
          newValues: {
            ...toLeaveRequestDto(updated, period),
            onLeaveApplied,
          },
        },
      ),
    );
    return { requestStatus: "approved", appliedAt: decidedAt.toISOString() };
  }

  private async applyLeaveApprovalTarget(
    tx: BusinessTx,
    input: WorkflowUpdateTargetExecution,
  ): Promise<Record<string, unknown>> {
    return this.applyLeaveApproval(tx, input);
  }

  /** Post-terminal domain hook. The built-in rejection branch carries no
   *  update-field node, so the registry hook applies the request rejection
   *  after the pinned `reject` node records terminal state — same tx. */
  private async applyLeaveTerminalHook(
    tx: BusinessTx,
    input: WorkflowPostTerminalExecution,
  ): Promise<void> {
    if (input.outcome === "approved") {
      await this.applyLeaveApproval(tx, input);
      return;
    }
    if (input.outcome !== "rejected") return;
    const actorId = input.decisionActorId ?? input.actor?.userId;
    const task = input.decisionTask ?? input.task;
    // `input.outcome` is the rejection authority, not the task's own
    // decision — an approved decision may route through a condition to
    // a `reject` terminal. The provenance only has to name a DECIDED
    // approval task.
    if (
      actorId === undefined ||
      task === undefined ||
      (task.status !== "approved" && task.status !== "rejected")
    ) {
      throw new Error(
        "leave.request rejection hook requires a decided approval actor/task",
      );
    }
    const tenantId = this.tenantId();
    const id = input.instance.subjectId;
    const request = await this.repo.findLeaveRequestById(tx, id, true);
    if (request === undefined) throw leaveRequestNotFound();
    const yearStart = await this.leaveYearStart(tx);
    const period = leavePeriodStart(yearStart, request.startDate);
    const key = {
      employeeId: request.employeeId,
      leaveTypeId: request.leaveTypeId,
      period,
    };
    const decidedAt = task.decidedAt ?? new Date();
    const updated = await this.repo.updateLeaveRequest(tx, id, {
      status: "rejected",
      updatedBy: actorId,
      decidedBy: actorId,
      decidedAt,
    });
    if (updated === undefined) throw leaveRequestNotFound();
    await this.repo.recomputeLeaveBalance(tx, key, yearStart, actorId);
    await this.outbox.append(tx, tenantId, {
      type: "leave.rejected",
      payload: {
        tenant_id: tenantId,
        ...this.requestPayload(updated, period),
        taskId: task.id,
        assigneeEmployeeId: task.assigneeEmployeeId,
        actorId,
        decidedBy: actorId,
      },
    });
    await this.audit.append(
      tx,
      tenantId,
      this.auditEntry(
        "leave.request.rejected",
        "leaveRequest",
        id,
        { userId: actorId },
        input.meta ?? {},
        { newValues: toLeaveRequestDto(updated, period) },
      ),
    );
  }

  private async decideLeg(
    tx: BusinessTx,
    args: {
      requestId: string;
      input: DecisionInput;
      actor: AuthPrincipal;
      meta: LeaveRequestMeta;
      idempotencyKey?: string | undefined;
      boundTask?: WorkflowTaskWithInstance | undefined;
    },
  ): Promise<LeaveResult<LeaveRequestDto>> {
    const { requestId: id, input, actor, meta, boundTask } = args;
    const opts = { idempotencyKey: args.idempotencyKey };
    {
      // Canonical write-spine lock order — employee → request →
      // balance → workflow → audit. The approve leg WRITES the
      // employee row (§8.4's onLeave edge) AFTER the balance lock, so
      // the row is taken up front like the submit/cancel legs — an
      // employee-first submit meeting a balance-first decide deadlocks.
      const peek = await this.repo.findLeaveRequestById(tx, id);
      if (peek === undefined) throw leaveRequestNotFound();
      await this.employees.findEmployeeByIdForNoKeyUpdate(tx, peek.employeeId);
      const request = await this.repo.findLeaveRequestById(tx, id, true);
      if (request === undefined) throw leaveRequestNotFound();
      // A keyed retry on an already-decided request: route it to the
      // bound task's replay BEFORE the state gate — a decided request
      // carries no pending task, so the gate would 409 a legitimate
      // replay. A key bound to ANOTHER request's task stays a foreign
      // reuse. The key alone is NOT the credential though — a client-
      // chosen value is guessable, so the replay answers only to the
      // ORIGINAL decider (task.decidedBy) or a §9.2-authorized reader;
      // anyone else gets the same 404 an absent row returns.
      if (request.status !== "submitted" && opts.idempotencyKey !== undefined) {
        const keyed = await this.workflowRepo.findWorkflowTaskByDecisionKey(
          tx,
          opts.idempotencyKey,
        );
        if (
          keyed !== undefined &&
          keyed.workflowInstanceId === request.workflowInstanceId &&
          (boundTask === undefined || keyed.id === boundTask.task.id)
        ) {
          const scope = await this.scope.resolve(tx, actor);
          const replayAuthorized =
            keyed.decidedBy === actor.userId ||
            (await this.requestReadable(tx, scope, request.employeeId));
          if (!replayAuthorized && boundTask === undefined) {
            throw leaveRequestNotFound();
          }
          // The task-bound contract is deliberately different: the key
          // never amplifies a foreign principal's authority, so an
          // unauthorized replay attempt falls through to the ordinary
          // decided-task gate below (`409 APPROVAL_TASK_STATE`). Only
          // the decider of record or a §9.2-authorized reader may trust
          // the core's replay-hit — the core itself stays vocabulary-free.
          if (replayAuthorized) {
            const replayed = await this.core.decide(tx, keyed.id, {
              decision: input.decision,
              comment: input.comment ?? null,
              idempotencyKey: opts.idempotencyKey,
              actor,
              meta,
            });
            if (replayed.replayed) {
              const fresh = await this.repo.findLeaveRequestById(tx, id);
              if (fresh === undefined) throw leaveRequestNotFound();
              const period =
                fresh.amount === null
                  ? null
                  : leavePeriodStart(
                      await this.leaveYearStart(tx),
                      fresh.startDate,
                    );
              return { item: toLeaveRequestDto(fresh, period) };
            }
          }
        }
      }
      // §9.2's decide posture — the status read answers only to eyes
      // authorized for THIS row: the read axes OR the approver (the
      // §7.3 paths on the pending task). Anyone else gets the same
      // 404 an absent row returns — the state error must never leak
      // the request's existence or current status. The TASK-bound
      // route skips this gate: the caller addresses a task, and the
      // core's §7.3 authority check IS the answer — unauthorized
      // decide answers `APPROVAL_NOT_ASSIGNED` verbatim (13 §1's
      // deny matrix), never the request-scoped 404.
      if (boundTask === undefined) {
        const scope = await this.scope.resolve(tx, actor);
        if (
          !(await this.requestReadable(tx, scope, request.employeeId)) &&
          !(await this.requestDecideable(tx, scope, request))
        ) {
          throw leaveRequestNotFound();
        }
      }
      // The task-bound route's own state gate — a decided task answers
      // `APPROVAL_TASK_STATE` (immutable history) BEFORE the request-
      // level check can mislabel it; parked-pool/assignee eyes pass
      // the disclosure gate above but never reach a second decision.
      if (boundTask !== undefined && boundTask.task.status !== "pending") {
        throw approvalTaskState(
          boundTask.task.status === "approved" ||
            boundTask.task.status === "rejected"
            ? "already-decided"
            : "not-pending",
        );
      }
      if (request.status !== "submitted") {
        throw leaveRequestStateInvalid("decide", request.status);
      }
      if (request.workflowInstanceId === null) {
        // A submitted request without an instance is drift the mint's
        // same-tx rule was written to forbid — never silently repair.
        throw new Error(
          `leave_requests row ${request.id} is 'submitted' without a workflow instance`,
        );
      }
      const taskList = await this.workflowRepo.listWorkflowTasksByInstance(
        tx,
        request.workflowInstanceId,
      );
      const task =
        boundTask === undefined
          ? taskList.find((t) => t.status === "pending")
          : taskList.find((t) => t.id === boundTask.task.id);
      if (task === undefined) {
        throw leaveRequestStateInvalid("decide", request.status);
      }
      // The ESS approvals decision route is approval-only. An operational
      // create-task id must never be reinterpreted as the instance's first
      // pending approval — completion is the separate platform verb.
      if (task.kind !== "approval") {
        throw approvalTaskState("not-pending");
      }
      const yearStart = await this.leaveYearStart(tx);
      const period = leavePeriodStart(yearStart, request.startDate);
      const key = {
        employeeId: request.employeeId,
        leaveTypeId: request.leaveTypeId,
        period,
      };
      // ONE lock order across the whole write spine — request →
      // balance → instance → audit. The balance row queues BEFORE
      // core.decide's instance/audit locks (cancelLeg takes them in
      // the same order; an inverted pair on a shared balance is a
      // deadlock the tx pays for).
      await this.repo.ensureLeaveBalance(tx, key, actor.userId);
      await this.core.decide(tx, task.id, {
        decision: input.decision,
        comment: input.comment ?? null,
        idempotencyKey: opts.idempotencyKey,
        actor,
        meta,
      });
      // The pinned graph's update-field/post-terminal hooks have already
      // applied the subject write, domain event, and audit inside this tx.
      // Replays and fresh decisions both answer the current row — the core's
      // replay flag only suppresses re-execution, never truth about state.
      const fresh = await this.repo.findLeaveRequestById(tx, id);
      if (fresh === undefined) throw leaveRequestNotFound();
      const freshPeriod =
        fresh.amount === null
          ? null
          : leavePeriodStart(await this.leaveYearStart(tx), fresh.startDate);
      return { item: toLeaveRequestDto(fresh, freshPeriod) };
    }
  }

  // ── GETs (§10.1 — the §9.2 read axes) ────────────────────────────

  async listRequests(
    q: ListRequestsQuery,
    actor: AuthPrincipal,
  ): Promise<Page<LeaveRequestDto>> {
    return this.repo.withTx(async (tx) => {
      await this.assertRequestReadable(tx, actor, q.employeeId);
      return this.listRequestsPage(tx, q);
    });
  }

  /** The page leg — shared by the admin read (after its scope gate)
   *  and the ESS own-requests surface (which IS the gate). */
  private async listRequestsPage(
    tx: BusinessTx,
    q: Omit<ListRequestsQuery, "employeeId"> & { employeeId: string },
  ): Promise<Page<LeaveRequestDto>> {
    const yearStart = await this.leaveYearStart(tx);
    let startDateFrom: string | undefined;
    let startDateBefore: string | undefined;
    if (q.period !== undefined) {
      this.assertPeriodAligned(yearStart, q.period);
      startDateFrom = q.period;
      startDateBefore = leavePeriodEnd(yearStart, q.period);
    }
    const limit = q.limit ?? 100;
    const rows = await this.repo.listLeaveRequestsPage(tx, {
      employeeId: q.employeeId,
      status: q.status,
      startDateFrom,
      startDateBefore,
      after: this.decodeLedgerCursor(q.cursor),
      limit: limit + 1,
    });
    const items = rows.slice(0, limit);
    return {
      items: items.map((r) =>
        toLeaveRequestDto(
          r,
          r.amount === null ? null : leavePeriodStart(yearStart, r.startDate),
        ),
      ),
      nextCursor:
        rows.length > limit && items.length > 0
          ? ledgerCursor(items[items.length - 1]!)
          : null,
    };
  }

  async getRequest(
    id: string,
    actor: AuthPrincipal,
  ): Promise<LeaveResult<LeaveRequestDto>> {
    return this.repo.withTx(async (tx) => {
      const request = await this.repo.findLeaveRequestById(tx, id);
      if (request === undefined) throw leaveRequestNotFound();
      // The read axes OR the approver — a pending task's §7.3 decide
      // set reads the subject detail it decides on (same axis §11
      // grants for the attachment).
      const scope = await this.scope.resolve(tx, actor);
      if (
        !(await this.requestReadable(tx, scope, request.employeeId)) &&
        !(await this.requestDecideable(tx, scope, request))
      ) {
        throw leaveRequestNotFound();
      }
      return { item: await this.requestDetail(tx, request) };
    });
  }

  /** §10.2's detail shape — the dto + the bound task's status +
   *  the attachment descriptor (the descriptor renders the file's
   *  pipeline state verbatim so "unavailable — quarantined" is the
   *  client's display choice, never a hidden denial). */
  private async requestDetail(
    tx: BusinessTx,
    request: LeaveRequestRow,
  ): Promise<LeaveRequestDto> {
    const period =
      request.amount === null
        ? null
        : leavePeriodStart(await this.leaveYearStart(tx), request.startDate);
    const dto = toLeaveRequestDto(request, period);
    if (request.workflowInstanceId !== null) {
      const task = (
        await this.workflowRepo.listWorkflowTasksByInstance(
          tx,
          request.workflowInstanceId,
        )
      )[0];
      if (task !== undefined) {
        dto.task = {
          id: task.id,
          status: task.status,
          assigneeEmployeeId: task.assigneeEmployeeId,
        };
      }
    }
    if (request.attachmentFileObjectId !== null) {
      const file = await this.documents.findFileObjectById(
        tx,
        request.attachmentFileObjectId,
      );
      if (file !== undefined) {
        dto.attachment = {
          fileObjectId: file.id,
          status: file.status,
          originalName: file.originalName,
        };
      }
    }
    return dto;
  }

  // ── P3-T7 — the ESS surface (leave.md §10.2, spec `13` §1) ────────
  //
  // The BFF rows' domain halves — `employeeId` binds server-side to
  // the caller's linked employee on every self axis (a foreign id is
  // unreachable by construction: 404, never 403 — the recorded
  // posture). `/approvals` decides task-bound; the inbox itself is
  // the core's `listDecideableTasks` (the binding's subject summary
  // above is its payload contribution). `/team/*` rides the
  // `team:read` subtree — the same bound `/bff/v1/team` answers,
  // never a re-derived manager graph.

  /** §10.2 row 1 — ONE entry per live ELIGIBLE type (`isLeaveEligibleAt`
   *  under the live policy window, the same grammar the submit gate
   *  enforces), zero-materialized rows included so every requestable
   *  type stays visible. `available` = `deriveAvailable*` — the exact
   *  number the §4.6 submit gate checks, never a parallel formula. */
  async listOwnBalances(
    q: { period?: string | undefined },
    actor: AuthPrincipal,
  ): Promise<{ items: EssLeaveBalanceEntry[] }> {
    return this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      if (scope.ownEmployeeId === undefined) throw employeeNotLinked();
      const employeeId = scope.ownEmployeeId;
      const today = await this.businessTodayFor(tx, employeeId);
      const yearStart = await this.leaveYearStart(tx);
      const period = q.period ?? leavePeriodStart(yearStart, today);
      if (q.period !== undefined) this.assertPeriodAligned(yearStart, q.period);
      const types = (await this.repo.listLeaveTypes(tx)).filter(
        (t) => t.active && t.deletedAt === null && t.purgedAt === null,
      );
      const policyByType = new Map(
        (
          await this.repo.listLeavePoliciesLiveAt(
            tx,
            types.map((t) => t.id),
            today,
          )
        ).map((p) => [p.leaveTypeId, p]),
      );
      const employment = await this.employees.findActiveEmployment(
        tx,
        employeeId,
      );
      const balances = await this.repo.listLeaveBalancesPage(tx, {
        employeeId,
        period,
        limit: 500,
      });
      const balancesByType = new Map(balances.map((b) => [b.leaveTypeId, b]));
      const available = await this.deriveAvailableBatch(
        tx,
        employeeId,
        balances,
        today,
      );
      return {
        items: this.essBalanceEntries({
          types,
          policyByType,
          employment,
          period,
          today,
          balancesByType,
          available,
        }),
      };
    });
  }

  /** §10.2's own-requests list — `employeeId` bound to the linked
   *  employee (no param reaches it; the self axis IS the gate). */
  async listOwnRequests(
    q: Omit<ListRequestsQuery, "employeeId">,
    actor: AuthPrincipal,
  ): Promise<Page<LeaveRequestDto>> {
    return this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      if (scope.ownEmployeeId === undefined) throw employeeNotLinked();
      return this.listRequestsPage(tx, {
        ...q,
        employeeId: scope.ownEmployeeId,
      });
    });
  }

  /** §10.2's own-request detail — own rows only; a foreign id 404s
   *  (the same don't-disclose answer an absent row returns). */
  async getOwnRequest(
    id: string,
    actor: AuthPrincipal,
  ): Promise<LeaveResult<LeaveRequestDto>> {
    return this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      const request = await this.repo.findLeaveRequestById(tx, id);
      if (request === undefined || request.employeeId !== scope.ownEmployeeId) {
        throw leaveRequestNotFound();
      }
      return { item: await this.requestDetail(tx, request) };
    });
  }

  /** §8.1's owner-editable draft edit — PATCH `/requests/{id}` on the
   *  ESS surface (the route shape §10.2's table doesn't name; the
   *  deferral note assigns it here). Drafts are working state: the
   *  editable set is the create-shape fields, `amount` never carries
   *  (F-LEAVE-2 freezes at submit) and `status` never flips — submit
   *  stays the transition. Gates mirror create's SHAPE checks only
   *  (unit/hours/halves/attachment provenance) — the claiming checks
   *  (overlap, schedule, balance, eligibility) re-run at submit, the
   *  moment they bind. */
  async updateDraftRequest(
    id: string,
    input: UpdateDraftRequestInput,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
  ): Promise<LeaveResult<LeaveRequestDto>> {
    const tenantId = this.tenantId();
    const result = await this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      const peek = await this.repo.findLeaveRequestById(tx, id);
      // Owner-only working state — the check lands BEFORE the type
      // resolution: a foreign id + an unknown `leaveTypeId` must not
      // answer a type error where a missing id answers a request
      // error (existence-disclosure).
      if (peek === undefined || peek.employeeId !== scope.ownEmployeeId) {
        throw leaveRequestNotFound();
      }
      // Canonical lock order — employee → type → request (the resolved
      // type may itself be the PATCH's target).
      await this.employees.findEmployeeByIdForNoKeyUpdate(tx, peek.employeeId);
      // Re-read under the employee lock's serialization — a concurrent
      // edit's `leaveTypeId` switch commits before our employee wait
      // ends; locking the peek's id would validate the wrong type row
      // and the merged write would silently restore it. Unlocked, but
      // every mutation funnels this lock.
      const fresh = await this.repo.findLeaveRequestById(tx, id);
      if (fresh === undefined) throw leaveRequestNotFound();
      const typeId = input.leaveTypeId ?? fresh.leaveTypeId;
      const type = await this.repo.findLeaveTypeByIdForNoKeyUpdate(tx, typeId);
      if (type === undefined) throw leaveNotFound("LeaveType");
      const request = await this.repo.findLeaveRequestById(tx, id, true);
      if (request === undefined) throw leaveRequestNotFound();
      if (request.employeeId !== scope.ownEmployeeId) {
        throw leaveRequestNotFound();
      }
      if (request.status !== "draft") {
        throw leaveRequestStateInvalid("update", request.status);
      }
      if (!type.active || type.deletedAt !== null || type.purgedAt !== null) {
        throw leaveInactiveReference("leaveTypeId");
      }
      if (input.unit !== undefined && input.unit !== type.unit) {
        throw leaveUnitMismatch();
      }
      // The merged result is what the shape checks read — a PATCH is
      // partial; validating the patch alone would let a stored +
      // patched pair form an illegal shape (e.g. hours dropped by a
      // type switch to day while stored startHalf stays).
      const merged = {
        startDate: input.startDate ?? request.startDate,
        endDate: input.endDate ?? request.endDate,
        startHalf: input.startHalf ?? request.startHalf,
        endHalf: input.endHalf ?? request.endHalf,
        // `hours: null` is the explicit clear — the hour→day type
        // switch needs it (a stored hours value can't ride a
        // day-unit merge); an hourly type then rejects the cleared
        // shape at the unit check below.
        hours:
          input.hours === null
            ? undefined
            : (input.hours ??
              (request.hours === null ? undefined : Number(request.hours))),
        reason: input.reason !== undefined ? input.reason : request.reason,
        attachmentFileObjectId:
          input.attachmentFileObjectId !== undefined
            ? input.attachmentFileObjectId
            : request.attachmentFileObjectId,
      };
      if (merged.endDate < merged.startDate) {
        throw validationFailed([
          {
            path: "endDate",
            message: "endDate must be on or after startDate",
          },
        ]);
      }
      const issues: { path: string; message: string }[] = [];
      if (type.unit === "hour") {
        if (merged.startHalf === true || merged.endHalf === true) {
          issues.push({
            path: "startHalf",
            message: "half flags are not valid on an hour-unit request",
          });
        }
        if (merged.endDate !== merged.startDate) {
          issues.push({
            path: "endDate",
            message:
              "hour-unit requests are single-date — multi-day bookings split into one request per date",
          });
        }
        if (merged.hours === undefined) {
          issues.push({
            path: "hours",
            message: "hours is required on an hour-unit request",
          });
        }
      } else if (merged.hours !== undefined) {
        issues.push({
          path: "hours",
          message: "hours must be absent on a day-unit request",
        });
      }
      if (issues.length > 0) throw validationFailed(issues);
      if (
        type.unit === "day" &&
        !type.allowHalfDay &&
        (merged.startHalf === true || merged.endHalf === true)
      ) {
        throw leaveHalfDayNotAllowed();
      }
      if (merged.hours !== undefined) {
        this.assertOnQuantum("hour", "hours", merged.hours);
      }
      // §11's provenance gate on a CHANGED ref only — the stored ref
      // keeps its own write's provenance (an admin-filed draft's
      // attachment must not 422 the owner's later edit; a ref the
      // patch swaps in must still name a caller-uploaded file).
      if (
        input.attachmentFileObjectId !== undefined &&
        input.attachmentFileObjectId !== null &&
        input.attachmentFileObjectId !== request.attachmentFileObjectId
      ) {
        const file = await this.documents.findFileObjectById(
          tx,
          input.attachmentFileObjectId,
        );
        if (file === undefined || file.uploadedBy !== actor.userId) {
          throw leaveInactiveReference("attachmentFileObjectId");
        }
      }
      const updated = await this.repo.updateLeaveRequest(tx, id, {
        leaveTypeId: typeId,
        updatedBy: actor.userId,
        startDate: merged.startDate,
        endDate: merged.endDate,
        startHalf: type.unit === "day" ? merged.startHalf : null,
        endHalf: type.unit === "day" ? merged.endHalf : null,
        unit: type.unit,
        hours:
          type.unit === "hour" && merged.hours !== undefined
            ? String(merged.hours)
            : null,
        reason: merged.reason ?? null,
        attachmentFileObjectId: merged.attachmentFileObjectId ?? null,
      });
      if (updated === undefined) throw leaveRequestNotFound();
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "leave.request.updated",
          "leaveRequest",
          id,
          actor,
          meta,
          {
            newValues: {
              ...toLeaveRequestDto(updated, null),
              changedFields: Object.keys(input).filter(
                (k) =>
                  (input as unknown as Record<string, unknown>)[k] !==
                  undefined,
              ),
            },
          },
        ),
      );
      return { item: toLeaveRequestDto(updated, null) };
    });
    return result;
  }

  /** §10.2's self-cancel — the owner axis only (the admin's
   *  `leave:write` cancel keeps its own route; a foreign id here is
   *  404 by construction). */
  async cancelOwnRequest(
    id: string,
    input: CancelRequestInput,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
  ): Promise<LeaveResult<LeaveRequestDto>> {
    const tenantId = this.tenantId();
    const result = await this.repo.withTx((tx) =>
      this.cancelRequestLeg(tx, { id, input, actor, meta, selfOnly: true }),
    );
    await this.outbox.drainPending(tenantId).catch(() => {});
    return result;
  }

  /** §10.2's `POST /leave/requests/{id}/submit` — the owner-editable
   *  draft's promote transition on the owner axis only (the same
   *  own-bound posture as the draft PATCH + self-cancel rows; a
   *  foreign id is a 404 by construction). Without it a saved draft
   *  is unsubmittable through the ESS surface. */
  async submitOwnRequest(
    id: string,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
  ): Promise<LeaveResult<LeaveRequestDto>> {
    const tenantId = this.tenantId();
    const result = await this.repo.withTx((tx) =>
      this.submitRequestLeg(tx, { id, actor, meta, selfOnly: true }),
    );
    await this.outbox.drainPending(tenantId).catch(() => {});
    return result;
  }

  /** §10.2's `POST /approvals/{id}/decision` — the task-bound decide.
   *  The id is the workflow TASK id (the inbox row's identifier); the
   *  seam asserts the leaveRequest subject binding — a foreign
   *  subject type or a missing task answers the same 404 the request
   *  surface returns. The REQUEST-level disclosure gate does not
   *  apply here — the caller addresses a task, so the core's §7.3
   *  authority check IS the answer: unauthorized decide →
   *  `APPROVAL_NOT_ASSIGNED`, decided task → `409 APPROVAL_TASK_STATE`
   *  (13 §1's deny matrix verbatim). */
  async decideApproval(
    taskId: string,
    input: DecisionInput,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
    opts: { idempotencyKey?: string } = {},
  ): Promise<LeaveResult<LeaveRequestDto>> {
    const tenantId = this.tenantId();
    const result = await this.repo.withTx(async (tx) => {
      const joined = await this.workflowRepo.findWorkflowTaskWithInstance(
        tx,
        taskId,
      );
      if (
        joined === undefined ||
        joined.instance.subjectType !== SUBJECT_TYPE_LEAVE_REQUEST
      ) {
        throw leaveRequestNotFound();
      }
      return this.decideLeg(tx, {
        requestId: joined.instance.subjectId,
        input,
        actor,
        meta,
        idempotencyKey: opts.idempotencyKey,
        boundTask: joined,
      });
    });
    await this.outbox.drainPending(tenantId).catch(() => {});
    return result;
  }

  /** The `team:read` bound's live directory set, paged to completion —
   *  the directory seam is keyset-paginated, so a single bounded call
   *  would silently drop every member past the first page on the
   *  calendar + balances surfaces (neither route has a next page to
   *  recover them with). */
  private async listVisibleDirectory(
    tx: BusinessTx,
    visible: "all" | Set<string>,
  ): Promise<DirectoryEntryRow[]> {
    const entries: DirectoryEntryRow[] = [];
    for (let cursor: string | undefined; ;) {
      const page = await this.employees.listDirectoryEntries(tx, {
        limit: 1000,
        ...(cursor === undefined ? {} : { cursor }),
        ...(visible === "all" ? {} : { ids: [...visible] }),
      });
      entries.push(...page);
      if (page.length < 1000) break;
      cursor = page[page.length - 1]!.employee.id;
    }
    return entries;
  }

  /** §10.2's `/team/calendar` — `approved` day+hour rows on the
   *  `team:read` subtree inside `[from, to]` (defaults: the caller's
   *  current leave-year window). `dates[]` enumerates the request's
   *  covered CALENDAR dates clipped to the window — presence is the
   *  fact, not chargeability (a weekend inside a Mon–Fri span is
   *  still "away"; the recorded ruling). */
  async listTeamCalendar(
    q: { from?: string | undefined; to?: string | undefined },
    actor: AuthPrincipal,
  ): Promise<{ items: EssTeamCalendarEntry[] }> {
    return this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      if (!scopeHoldsKey(scope, ["team:read"])) {
        throw permissionDenied(["team:read"]);
      }
      const today =
        scope.ownEmployeeId !== undefined
          ? await this.businessTodayFor(tx, scope.ownEmployeeId)
          : businessToday();
      const yearStart = await this.leaveYearStart(tx);
      const periodStart = leavePeriodStart(yearStart, today);
      const from = q.from ?? periodStart;
      const to = q.to ?? addIsoDays(leavePeriodEnd(yearStart, periodStart), -1);
      if (to < from) {
        throw validationFailed([
          { path: "to", message: "to must be on or after from" },
        ]);
      }
      if (isoDaysBetween(from, to) > 400) {
        throw validationFailed([
          {
            path: "to",
            message: "the window may span at most 400 days",
          },
        ]);
      }
      const visible = scopeVisibleIds(scope, ["team:read"]);
      const directory = await this.listVisibleDirectory(tx, visible);
      if (directory.length === 0) return { items: [] };
      const nameById = new Map(
        directory.map((e) => [e.employee.id, employeeDisplayName(e.employee)]),
      );
      const requests = await this.repo.listApprovedLeaveRequestsInRange(tx, {
        employeeIds: [...nameById.keys()],
        from,
        to,
      });
      const typeById = new Map(
        (
          await this.repo.listLeaveTypesByIds(tx, [
            ...new Set(requests.map((r) => r.leaveTypeId)),
          ])
        ).map((t) => [t.id, t]),
      );
      return {
        items: requests.map((r) => {
          const dates: string[] = [];
          eachIsoDate(
            r.startDate > from ? r.startDate : from,
            r.endDate < to ? r.endDate : to,
            (iso) => dates.push(iso),
          );
          const type = typeById.get(r.leaveTypeId);
          return {
            employeeId: r.employeeId,
            name: nameById.get(r.employeeId) ?? null,
            dates,
            leaveType: {
              code: type?.code ?? null,
              name: type?.name ?? null,
              color: type?.color ?? null,
            },
            unit: r.unit,
          };
        }),
      };
    });
  }

  /** §10.2's `/team/balances` — the subtree's balance rows in the
   *  self-response shape (eligible live types, zero-materialized
   *  included) + the employee identity on each entry. The set is the
   *  live directory ∩ the `team:read` bound — a separated or
   *  archived member's stale rows never surface on a presence view. */
  async listTeamBalances(
    q: { period?: string | undefined },
    actor: AuthPrincipal,
  ): Promise<{ items: EssTeamBalanceEntry[] }> {
    return this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      if (!scopeHoldsKey(scope, ["team:read"])) {
        throw permissionDenied(["team:read"]);
      }
      const today =
        scope.ownEmployeeId !== undefined
          ? await this.businessTodayFor(tx, scope.ownEmployeeId)
          : businessToday();
      const yearStart = await this.leaveYearStart(tx);
      const period = q.period ?? leavePeriodStart(yearStart, today);
      if (q.period !== undefined) this.assertPeriodAligned(yearStart, q.period);
      const visible = scopeVisibleIds(scope, ["team:read"]);
      const directory = await this.listVisibleDirectory(tx, visible);
      if (directory.length === 0) return { items: [] };
      const types = (await this.repo.listLeaveTypes(tx)).filter(
        (t) => t.active && t.deletedAt === null && t.purgedAt === null,
      );
      const policyByType = new Map(
        (
          await this.repo.listLeavePoliciesLiveAt(
            tx,
            types.map((t) => t.id),
            today,
          )
        ).map((p) => [p.leaveTypeId, p]),
      );
      const balanceRows = await this.repo.listLeaveBalancesByEmployees(tx, {
        employeeIds: directory.map((e) => e.employee.id),
        period,
      });
      const balancesByEmployee = new Map<string, LeaveBalanceRow[]>();
      for (const row of balanceRows) {
        const list = balancesByEmployee.get(row.employeeId) ?? [];
        list.push(row);
        balancesByEmployee.set(row.employeeId, list);
      }
      const items: EssTeamBalanceEntry[] = [];
      for (const entry of directory) {
        const employeeId = entry.employee.id;
        const employment = await this.employees.findActiveEmployment(
          tx,
          employeeId,
        );
        const balances = balancesByEmployee.get(employeeId) ?? [];
        const available = await this.deriveAvailableBatch(
          tx,
          employeeId,
          balances,
          today,
        );
        for (const balanceEntry of this.essBalanceEntries({
          types,
          policyByType,
          employment,
          period,
          today,
          balancesByType: new Map(balances.map((b) => [b.leaveTypeId, b])),
          available,
        })) {
          items.push({
            employeeId,
            name: employeeDisplayName(entry.employee),
            ...balanceEntry,
          });
        }
      }
      return { items };
    });
  }

  /** §10.2's entry builder — one row per live ELIGIBLE type; a
   *  missing balance row is a zero-materialized entry (the type stays
   *  requestable — "no row" is not "no balance"). */
  private essBalanceEntries(args: {
    types: LeaveTypeRow[];
    policyByType: Map<string, LeavePolicyRow>;
    employment:
      | {
          legalEntityId: string;
          startDate: string;
          employmentType: string | null;
        }
      | undefined;
    period: string;
    today: string;
    balancesByType: Map<string, LeaveBalanceRow>;
    available: Map<string, number>;
  }): EssLeaveBalanceEntry[] {
    const out: EssLeaveBalanceEntry[] = [];
    for (const type of args.types) {
      if (
        !isLeaveEligibleAt(
          args.policyByType.get(type.id),
          args.employment,
          args.today,
        )
      ) {
        continue;
      }
      const balance = args.balancesByType.get(type.id);
      out.push({
        type: {
          id: type.id,
          code: type.code,
          name: type.name,
          color: type.color,
          unit: type.unit,
          requiresAttachment: type.requiresAttachment,
          allowHalfDay: type.allowHalfDay,
        },
        period: args.period,
        entitled:
          balance === undefined ? 0 : Number.parseFloat(balance.entitled),
        adjusted:
          balance === undefined ? 0 : Number.parseFloat(balance.adjusted),
        taken: balance === undefined ? 0 : Number.parseFloat(balance.taken),
        pending: balance === undefined ? 0 : Number.parseFloat(balance.pending),
        available:
          balance === undefined ? 0 : (args.available.get(balance.id) ?? 0),
      });
    }
    return out;
  }

  // ── §11 — attachments ────────────────────────────────────────────

  /**
   * `POST /leave/requests/attachments` — the upload-engine mount: a
   * bare `scanning` FileObject (§11's "NOT an EmployeeDocument" — the
   * request carries the ref, the document list stays clean). The
   * staging seam runs detect → insert → the AV drive; the §5.1 doc
   * allowlist doesn't apply (no documentType exists to gate against —
   * the AV verdict + `attachment`-disposition serve are the safety
   * gates; recorded in leave.md §11).
   */
  async uploadAttachment(
    file: StoredUpload,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
  ): Promise<LeaveResult<FileObjectDto>> {
    const row = await this.documentService.stageImportFile(
      file,
      actor,
      meta,
      (tx, detected) =>
        this.documents.insertFileObject(tx, {
          storageKey: file.storageKey,
          bucket: file.bucket,
          originalName: file.originalname,
          mimeDeclared: file.mimetype === "" ? null : file.mimetype,
          mimeDetected: detected,
          sizeBytes: file.size,
          status: "scanning",
          uploadedBy: actor.userId,
          createdBy: actor.userId,
        }),
      // §11's "same MIME/size gates" — a request attachment is an
      // upload, not an import: §5.1's allowlist + mismatch gates apply.
      { enforceUploadGate: true },
    );
    return { item: toFileObjectDto(row) };
  }

  /**
   * `POST /leave/requests/:id/attachment/download` — the §11 serve:
   * issue-time `clean` enforced (quarantined → 403, scanning → the
   * fail-queued lazy rescan), the `leave.request.attachment-issued`
   * audit under the file-row lock. The descriptor's URL is the shared
   * `/files/:id/content` route — the fetch half's back-resolution
   * accepts the request ref (DocumentService extension).
   */
  async issueRequestAttachment(
    id: string,
    actor: AuthPrincipal,
    meta: LeaveRequestMeta,
  ): Promise<LeaveResult<{ url: string; expiresIn: number }>> {
    const tenantId = this.tenantId();
    const request = await this.repo.withTx(async (tx) => {
      const row = await this.repo.findLeaveRequestById(tx, id);
      if (row === undefined) throw leaveRequestNotFound();
      // §11's serve axes — the ledger read axes OR "the approver":
      // §7.3's decide paths read-only on the bound pending task (a
      // covering delegate or `leave:approve` decider needs the
      // attachment to decide — §11 names the axis).
      const scope = await this.scope.resolve(tx, actor);
      if (
        !(await this.requestReadable(tx, scope, row.employeeId)) &&
        !(await this.requestDecideable(tx, scope, row))
      ) {
        throw leaveRequestNotFound();
      }
      return row;
    });
    if (request.attachmentFileObjectId === null) {
      throw documentNotFound("LeaveRequest.attachment");
    }
    let file = await this.repo.withTx((tx) =>
      this.documents.findFileObjectById(tx, request.attachmentFileObjectId!),
    );
    if (file === undefined) throw documentNotFound("FileObject");
    if (file.status === "quarantined") throw documentQuarantined();
    if (file.status !== "clean") {
      file = await this.documentService.driveFileScan(file, actor, meta);
      if (file.status === "quarantined") throw documentQuarantined();
      if (file.status !== "clean") throw documentScanning();
    }
    return this.repo.withTx(async (tx) => {
      const fresh = await this.documents.findFileObjectById(
        tx,
        request.attachmentFileObjectId!,
        true,
      );
      if (fresh === undefined) throw documentNotFound("FileObject");
      if (fresh.status === "quarantined") throw documentQuarantined();
      if (fresh.status !== "clean") throw documentScanning();
      const token = await this.tokens.signFileToken(
        { sub: fresh.id, tid: tenantId },
        this.downloadTtlSeconds,
      );
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "leave.request.attachment-issued",
          "leaveRequest",
          request.id,
          actor,
          meta,
          {
            newValues: {
              fileObjectId: fresh.id,
              sizeBytes: fresh.sizeBytes,
              expiresIn: this.downloadTtlSeconds,
            },
          },
        ),
      );
      return {
        item: {
          url: `/files/${fresh.id}/content?token=${token}`,
          expiresIn: this.downloadTtlSeconds,
        },
      };
    });
  }
}

/** The `(created_at, id)` keyset cursor — the query's `cursorEpoch`
 *  carries `extract(epoch)`'s µs precision verbatim (a JS Date would
 *  truncate to ms and re-include the boundary row). */
function ledgerCursor(row: { cursorEpoch: string; id: string }): string {
  return `${row.cursorEpoch}~${row.id}`;
}

/** §10.2's `{employee: {id, name}}` — one display string: the
 *  preferred name over the legal first, then last (the directory's
 *  display convention — recorded for the inbox/team payloads). */
function employeeDisplayName(e: {
  firstName: string;
  preferredName: string | null;
  lastName: string;
}): string {
  return `${e.preferredName ?? e.firstName} ${e.lastName}`;
}

function addIsoDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function isoDaysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000,
  );
}

/** §10.2 row 1's entry — `type` is the live type's projection;
 *  amounts are the materialized row's decimals (`available` is the
 *  derived number the submit gate will re-check). */
export interface EssLeaveBalanceEntry {
  type: {
    id: string;
    code: string;
    name: string;
    color: string | null;
    unit: string;
    requiresAttachment: boolean;
    allowHalfDay: boolean;
  };
  period: string;
  entitled: number;
  adjusted: number;
  taken: number;
  pending: number;
  available: number;
}

/** §10.2's `/team/calendar` row — one entry per approved request;
 *  `dates[]` is the calendar coverage inside the window. */
export interface EssTeamCalendarEntry {
  employeeId: string;
  name: string | null;
  dates: string[];
  leaveType: { code: string | null; name: string | null; color: string | null };
  unit: string;
}

/** §10.2's `/team/balances` row — the self-response entry plus the
 *  employee identity the team view attributes it to. */
export interface EssTeamBalanceEntry extends EssLeaveBalanceEntry {
  employeeId: string;
  name: string | null;
}

export interface LeaveRequestDto {
  id: string;
  employeeId: string;
  leaveTypeId: string;
  startDate: string;
  endDate: string;
  startHalf: boolean | null;
  endHalf: boolean | null;
  unit: string;
  hours: number | null;
  /** F-LEAVE-2 — frozen at submit; NULL while draft. */
  amount: number | null;
  reason: string | null;
  status: string;
  /** §5.4's derived period (the leave-year containing startDate) —
   *  NULL while draft (the amount isn't charged yet). */
  period: string | null;
  attachmentFileObjectId: string | null;
  workflowInstanceId: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  /** §10.2's detail adds — the bound task + the file's descriptor. */
  task?:
    | {
        id: string;
        status: string;
        assigneeEmployeeId: string | null;
      }
    | undefined;
  attachment?:
    | {
        fileObjectId: string;
        status: string;
        originalName: string;
      }
    | undefined;
}

export interface FileObjectDto {
  id: string;
  originalName: string;
  mimeDetected: string | null;
  sizeBytes: number;
  status: string;
  createdAt: string;
}

function toFileObjectDto(row: FileObjectRow): FileObjectDto {
  return {
    id: row.id,
    originalName: row.originalName,
    mimeDetected: row.mimeDetected,
    sizeBytes: row.sizeBytes,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  };
}

function toLeaveRequestDto(
  row: LeaveRequestRow,
  period: string | null,
): LeaveRequestDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    leaveTypeId: row.leaveTypeId,
    startDate: row.startDate,
    endDate: row.endDate,
    startHalf: row.startHalf,
    endHalf: row.endHalf,
    unit: row.unit,
    hours: row.hours === null ? null : Number(row.hours),
    amount: row.amount === null ? null : Number(row.amount),
    reason: row.reason,
    status: row.status,
    period,
    attachmentFileObjectId: row.attachmentFileObjectId,
    workflowInstanceId: row.workflowInstanceId,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ── Row → DTO mapping ───────────────────────────────────────────────
//
// §10: every lifecycle DTO exposes the three state columns — the UI's
// views/status badges render straight off them. `createdBy` surfaces
// too — the hard-delete creator prong is user-visible. `codeNormalized`
// stays server-side (the generated column is storage, not contract).

export interface LeaveTypeDto {
  id: string;
  code: string;
  name: string;
  paid: boolean;
  color: string | null;
  requiresAttachment: boolean;
  allowHalfDay: boolean;
  allowNegativeBalance: boolean;
  unit: string;
  active: boolean;
  createdBy: string | null;
  deletedAt: string | null;
  purgedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** §3.3's stored grammar — validated shape on write, passed through
 *  verbatim on read. */
export interface LeavePolicyEligibility {
  legalEntityIds?: string[];
  minTenureDays?: number;
  employmentTypes?: string[];
}

export interface LeavePolicyDto {
  id: string;
  leaveTypeId: string;
  name: string;
  accrualRate: number | null;
  accrualFrequency: string;
  prorationRule: string;
  carryoverCap: number | null;
  carryoverExpiryMonths: number | null;
  eligibility: LeavePolicyEligibility | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  createdBy: string | null;
  deletedAt: string | null;
  purgedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function toLeaveTypeDto(row: LeaveTypeRow): LeaveTypeDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    paid: row.paid,
    color: row.color,
    requiresAttachment: row.requiresAttachment,
    allowHalfDay: row.allowHalfDay,
    allowNegativeBalance: row.allowNegativeBalance,
    unit: row.unit,
    active: row.active,
    createdBy: row.createdBy,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    purgedAt: row.purgedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ── P3-T3 ledger DTOs ─────────────────────────────────────────────
//
// numeric(10,2) reads back as driver strings — the wire carries real
// JSON numbers (the accrualRate precedent). `available` arrives as a
// derived decimal: §6.2's `entitled + adjusted − taken − pending −
// expiryUnposted`, computed on read, NEVER stored.

export interface LeaveEntitlementDto {
  id: string;
  employeeId: string;
  leaveTypeId: string;
  period: string;
  amount: number;
  carriedOver: number | null;
  sourcePolicyId: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface LeaveBalanceDto {
  id: string;
  employeeId: string;
  leaveTypeId: string;
  period: string;
  entitled: number;
  adjusted: number;
  taken: number;
  pending: number;
  available: number;
  createdAt: string;
  updatedAt: string;
}

export interface LeaveAdjustmentDto {
  id: string;
  employeeId: string;
  leaveTypeId: string;
  period: string;
  amount: number;
  reason: string;
  actorId: string | null;
  createdBy: string | null;
  createdAt: string;
}

function toLeaveEntitlementDto(row: LeaveEntitlementRow): LeaveEntitlementDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    leaveTypeId: row.leaveTypeId,
    period: row.period,
    amount: Number.parseFloat(row.amount),
    carriedOver:
      row.carriedOver === null ? null : Number.parseFloat(row.carriedOver),
    sourcePolicyId: row.sourcePolicyId,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

function toLeaveBalanceDto(
  row: LeaveBalanceRow,
  available: number,
): LeaveBalanceDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    leaveTypeId: row.leaveTypeId,
    period: row.period,
    entitled: Number.parseFloat(row.entitled),
    adjusted: Number.parseFloat(row.adjusted),
    taken: Number.parseFloat(row.taken),
    pending: Number.parseFloat(row.pending),
    available,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toLeaveAdjustmentDto(row: LeaveAdjustmentRow): LeaveAdjustmentDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    leaveTypeId: row.leaveTypeId,
    period: row.period,
    amount: Number.parseFloat(row.amount),
    reason: row.reason,
    actorId: row.actorId,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

function toLeavePolicyDto(row: LeavePolicyRow): LeavePolicyDto {
  return {
    id: row.id,
    leaveTypeId: row.leaveTypeId,
    name: row.name,
    // numeric columns read back as driver strings (the hoursPerWeek
    // precedent — the wire carries a real JSON number).
    accrualRate:
      row.accrualRate === null ? null : Number.parseFloat(row.accrualRate),
    accrualFrequency: row.accrualFrequency,
    prorationRule: row.prorationRule,
    carryoverCap:
      row.carryoverCap === null ? null : Number.parseFloat(row.carryoverCap),
    carryoverExpiryMonths: row.carryoverExpiryMonths,
    eligibility: (row.eligibility ?? null) as LeavePolicyEligibility | null,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    createdBy: row.createdBy,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    purgedAt: row.purgedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** The PATCH audit's `changedFields` — computed off the row diff so a
 *  no-op write reports no phantom change. */
function changedKeys(existing: LeaveTypeRow, row: LeaveTypeRow): string[] {
  const keys: (keyof LeaveTypeRow)[] = [
    "name",
    "paid",
    "color",
    "requiresAttachment",
    "allowHalfDay",
    "allowNegativeBalance",
    "unit",
    "active",
    "deletedAt",
    "purgedAt",
  ];
  return keys.filter((k) => {
    const a = existing[k];
    const b = row[k];
    const av = a instanceof Date ? a.getTime() : a;
    const bv = b instanceof Date ? b.getTime() : b;
    return av !== bv;
  });
}
