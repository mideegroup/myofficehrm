import { Inject, Injectable } from "@nestjs/common";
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
import {
  permissionDenied,
  validationFailed,
} from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import {
  ScopeResolver,
  scopeCovers,
  scopeCoversAny,
} from "../../shared/auth/scope-resolver.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import {
  addLeaveMonths,
  amountToQuanta,
  availableQuanta,
  expiryUnpostedQuanta,
  isLeavePeriodStart,
  isUniqueViolation,
  leavePeriodStart,
  LeaveRepository,
  type LeaveAdjustmentRow,
  type LeaveBalanceRow,
  type LeaveEntitlementRow,
  type LeavePolicyRow,
  type LeaveTypeRow,
  parseLeaveYearStart,
  quantaToAmount,
  quantizeAmount,
  SEED_LEAVE_YEAR_START_KEY,
  SEED_SYSADMIN_ROLE_KEY,
} from "../../shared/leave/leave.repository.js";
import { OutboxService } from "../../shared/outbox/outbox.service.js";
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
import { employeeInactiveReference } from "../employee/employee.errors.js";

import {
  businessDate,
  type LeavePolicyCreateInput,
  type LeavePolicyPatchInput,
  type LeaveTypeCreateInput,
  type LeaveTypePatchInput,
  type ListAdjustmentsQuery,
  type ListBalancesQuery,
  type ListEntitlementsQuery,
  type ListPoliciesQuery,
  type ListTypesQuery,
  type PostAdjustmentInput,
  type PostEntitlementInput,
} from "./leave.dto.js";
import {
  leaveIdempotencyConflict,
  leaveInactiveReference,
  leaveInsufficientBalance,
  leaveInvalidTransition,
  leaveNotFound,
  leavePolicyOverlap,
  leavePurgeReasonRequired,
  leaveReferenced,
  leaveTypeCodeInUse,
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

interface Page<T> {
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
export class LeaveService {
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
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  private auditEntry(
    action: string,
    entityType: string,
    entityId: string,
    actor: AuthPrincipal,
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
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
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

      const row = await this.repo.updateLeaveType(tx, id, patch);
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

      if (predecessor !== undefined) {
        await this.repo.updateLeavePolicyEffectiveTo(
          tx,
          predecessor.id,
          input.effectiveFrom,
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

      const row = await this.repo.updateLeavePolicyEffectiveTo(tx, id, newTo);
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
   *  around the boundary. */
  private async businessTodayFor(
    tx: BusinessTx,
    employeeId: string,
  ): Promise<string> {
    const zones = await this.employees.findEmployeeTimezone(tx, employeeId);
    return todayIn(
      resolveBusinessZone(zones?.workSchedule, zones?.legalEntity),
      new Date(),
    );
  }

  /** §4.1's `leave.yearStart` TenantSetting (`MM-DD`) — the canon
   *  `'01-01'` default on absent/malformed values. */
  private async leaveYearStart(tx: BusinessTx): Promise<string> {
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
        await this.repo.recomputeLeaveBalance(tx, key, yearStart);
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
        await this.repo.recomputeLeaveBalance(tx, key, yearStart);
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
