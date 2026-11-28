import { Inject, Injectable } from "@nestjs/common";

import {
  type AuditEntryInput,
  AuditWriter,
} from "../../shared/audit/audit-writer.js";
import {
  permissionDenied,
  validationFailed,
} from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";
import {
  isUniqueViolation,
  LeaveRepository,
  type LeavePolicyRow,
  type LeaveTypeRow,
  SEED_SYSADMIN_ROLE_KEY,
} from "../../shared/leave/leave.repository.js";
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

import {
  businessDate,
  type LeavePolicyCreateInput,
  type LeavePolicyPatchInput,
  type LeaveTypeCreateInput,
  type LeaveTypePatchInput,
  type ListPoliciesQuery,
  type ListTypesQuery,
} from "./leave.dto.js";
import {
  leaveInactiveReference,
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
