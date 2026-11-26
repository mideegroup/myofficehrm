import { Inject, Injectable } from "@nestjs/common";

import type { AuditEntryInput } from "../../shared/audit/audit-writer.js";
import { AuditWriter } from "../../shared/audit/audit-writer.js";
import { permissionDenied } from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import {
  HIERARCHY_LOCK_DEPARTMENTS,
  HIERARCHY_LOCK_LEGAL_ENTITIES,
  isUniqueViolation,
  OrgRepository,
  SEED_SYSADMIN_ROLE_KEY,
  type BusinessTx,
  type CostCenterRow,
  type DepartmentRow,
  type GradeRow,
  type HolidayCalendarRow,
  type HolidayRow,
  type LegalEntityRow,
  type LifecyclePatch,
  type ListOptions,
  type LocationRow,
  type PositionRow,
  type WorkScheduleRow,
} from "../../shared/org/org.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import {
  normalizeWeeklyPattern,
  patternHours,
  type CostCenterCreateInput,
  type CostCenterPatchInput,
  type DepartmentCreateInput,
  type DepartmentPatchInput,
  type GradeCreateInput,
  type GradePatchInput,
  type HolidayCalendarCreateInput,
  type HolidayCalendarPatchInput,
  type HolidayCreateInput,
  type HolidayPatchInput,
  type LegalEntityCreateInput,
  type LegalEntityPatchInput,
  type ListQuery,
  type LocationCreateInput,
  type LocationPatchInput,
  type OrgCollection,
  type PositionCreateInput,
  type PositionPatchInput,
  type WorkScheduleCreateInput,
  type WorkSchedulePatchInput,
} from "./org.dto.js";
import {
  orgAncestryMismatch,
  orgCycle,
  orgDuplicateCode,
  orgInactiveReference,
  orgInvalidTransition,
  orgNotFound,
  orgPurgeReasonRequired,
  orgReferenced,
} from "./org.errors.js";

/**
 * The org-structure write path (P2-T5, spec 03 §4 + employee-core
 * §§4.1–4.4, §8, §10) — the service carries the spec invariants the
 * schema cannot: ancestry acyclicity (walk the upward chain in the
 * SAME transaction, >25 hops rejects — §4.4's bound, applied to the
 * entity + department forests per §4.1/§4.2), entity-consistent
 * ancestry, retirement-over-deletion (referenced rows deactivate —
 * never hard-delete while referenced), and the `weeklyPattern` /
 * `hoursPerWeek` consistency warning.
 *
 * Every write composes one `repo.withTx()` transaction: invariant
 * reads, the state write, and the same-tx `AuditLog` row (employee-core
 * §11 — every state write audited; `AuditWriter` is the `07` §6
 * canonical seam).
 *
 * RLS does the tenant isolation — a cross-tenant id read is
 * row-invisible and surfaces `NOT_FOUND`, never a leak.
 */

/** §4.4's walk bound — "more than 25 hops rejects as probable data bug". */
const MAX_ANCESTOR_HOPS = 25;

export interface OrgRequestMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

export interface OrgResult<T> {
  item: T;
  /** §4.4/§4.3 flagged-but-allowed outcomes — consistency warnings a
   *  caller surfaces, never silent. Nested inside `data` (the canon
   *  envelope carries no sibling fields). */
  warnings?: string[];
}

interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

function paginate<Row extends { id: string }>(
  rows: Row[],
  limit: number,
): Page<Row> {
  const items = rows.slice(0, limit);
  return {
    items,
    nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
  };
}

function listOpts(
  q: ListQuery,
  extra?: Partial<ListOptions & { departmentId?: string; calendarId?: string }>,
): ListOptions & { departmentId?: string; calendarId?: string } {
  return {
    limit: (q.limit ?? 100) + 1, // fetch one past the page for nextCursor
    ...(q.cursor === undefined ? {} : { cursor: q.cursor }),
    ...(q.active === undefined ? {} : { active: q.active === "true" }),
    ...(q.view === undefined ? {} : { view: q.view }),
    ...extra,
  };
}

const page = (q: ListQuery) => q.limit ?? 100;

/** §10's lifecycle columns — the shape the transition engine reads and
 *  every org row carries. */
interface LifecycleRow {
  id: string;
  active: boolean;
  deletedAt: Date | null;
  purgedAt: Date | null;
  createdBy: string | null;
}

type LifecycleState = "active" | "inactive" | "archived" | "purged";

function stateOf(row: LifecycleRow): LifecycleState {
  if (row.purgedAt !== null) return "purged";
  if (row.deletedAt !== null) return "archived";
  return row.active ? "active" : "inactive";
}

/** §10 audits the transition distinctly — a PATCH that flips `active`
 *  is an activate/deactivate event, not a generic update. */
function updateAction(
  entityType: string,
  existing: { active: boolean },
  patch: { active?: boolean | undefined },
): string {
  if (patch.active !== undefined && patch.active !== existing.active) {
    return `org.${entityType}.${patch.active ? "activated" : "deactivated"}`;
  }
  return `org.${entityType}.updated`;
}

@Injectable()
export class OrgService {
  constructor(
    @Inject(OrgRepository) private readonly repo: OrgRepository,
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
    meta: OrgRequestMeta,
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
   * §10 — lifecycle state columns move through the transition endpoints
   * only. A purged row is frozen entirely; an archived row still takes
   * field edits (history corrections) but its `active` flag can only
   * move back via restore.
   */
  private guardPatchable(
    entity: string,
    existing: LifecycleRow,
    patch: { active?: boolean | undefined },
  ): void {
    if (existing.purgedAt !== null) {
      throw orgInvalidTransition(entity, "update", "purged");
    }
    if (patch.active !== undefined && existing.deletedAt !== null) {
      throw orgInvalidTransition(entity, "set active", "archived");
    }
  }

  /**
   * §10 — the Purged view is `system-administrator`-only, and this is a
   * ROLE gate (not a permission key): checked on every list read.
   * `list`/`archived` ride `org:read` at the route.
   */
  private viewGate(q: ListQuery, actor: AuthPrincipal): void {
    if (q.view === "purged" && !actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
      throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
    }
  }

  // ── Reads (picker surface — employee-core §10) ────────────────────

  async listLegalEntities(q: ListQuery, actor: AuthPrincipal) {
    this.viewGate(q, actor);
    const rows = await this.repo.withTx((tx) =>
      this.repo.listLegalEntities(tx, listOpts(q)),
    );
    const p = paginate(rows, page(q));
    return { ...p, items: p.items.map(toLegalEntityDto) };
  }

  async getLegalEntity(id: string) {
    const row = await this.repo.withTx((tx) =>
      this.repo.findLegalEntityById(tx, id),
    );
    if (row === undefined) throw orgNotFound("LegalEntity");
    return toLegalEntityDto(row);
  }

  async listDepartments(q: ListQuery, actor: AuthPrincipal) {
    this.viewGate(q, actor);
    const rows = await this.repo.withTx((tx) =>
      this.repo.listDepartments(tx, listOpts(q)),
    );
    const p = paginate(rows, page(q));
    return { ...p, items: p.items.map(toDepartmentDto) };
  }

  async getDepartment(id: string) {
    const row = await this.repo.withTx((tx) =>
      this.repo.findDepartmentById(tx, id),
    );
    if (row === undefined) throw orgNotFound("Department");
    return toDepartmentDto(row);
  }

  /**
   * The dept forest the picker + e2e consume (§4.2): every live row in
   * one read, assembled root-down with the materialized `path` picker
   * shape ("Executive Office / Engineering / Platform").
   */
  async departmentTree(q: ListQuery): Promise<DepartmentTreeNode[]> {
    const rows = await this.repo.withTx(async (tx) => {
      // Read EVERY matching row — the endpoint returns no cursor, so a
      // capped read would silently drop departments and orphan subtrees
      // whose truncated parent never arrives. Keyset-paginate until the
      // (hard-forced live — this is a picker surface; archived/purged
      // rows are not valid assignment targets, §10) view is exhausted.
      const all: DepartmentRow[] = [];
      const filter = {
        limit: 500,
        ...(q.active === undefined ? {} : { active: q.active === "true" }),
      };
      let cursor: string | undefined;
      for (;;) {
        const pageRows = await this.repo.listDepartments(tx, {
          ...filter,
          ...(cursor === undefined ? {} : { cursor }),
        });
        all.push(...pageRows);
        if (pageRows.length < filter.limit) return all;
        cursor = pageRows.at(-1)!.id;
      }
    });
    const byParent = new Map<string | null, DepartmentRow[]>();
    for (const row of rows) {
      const key = row.parentDepartmentId;
      const list = byParent.get(key) ?? [];
      list.push(row);
      byParent.set(key, list);
    }
    const build = (
      parentId: string | null,
      prefix: string,
    ): DepartmentTreeNode[] =>
      (byParent.get(parentId) ?? [])
        .sort((a, b) =>
          (a.codeNormalized ?? a.code).localeCompare(
            b.codeNormalized ?? b.code,
          ),
        )
        .map((row) => {
          const path = prefix === "" ? row.name : `${prefix} / ${row.name}`;
          return {
            ...toDepartmentDto(row),
            path,
            children: build(row.id, path),
          };
        });
    // §10: a live child of an archived/purged parent stays in the List
    // view but its ancestor isn't fetched — the dangling parent key
    // holds it; surface those subtrees as roots rather than dropping
    // them silently. (Cycles can't exist — the write guard walks up.)
    const rowIds = new Set(rows.map((r) => r.id));
    const danglingParents = [...byParent.keys()].filter(
      (k): k is string => k !== null && !rowIds.has(k),
    );
    return [
      ...build(null, ""),
      ...danglingParents.flatMap((pid) => build(pid, "")),
    ];
  }

  async listGrades(q: ListQuery, actor: AuthPrincipal) {
    this.viewGate(q, actor);
    const rows = await this.repo.withTx((tx) =>
      this.repo.listGrades(tx, listOpts(q)),
    );
    const p = paginate(rows, page(q));
    return { ...p, items: p.items.map(toGradeDto) };
  }

  async getGrade(id: string) {
    const row = await this.repo.withTx((tx) => this.repo.findGradeById(tx, id));
    if (row === undefined) throw orgNotFound("Grade");
    return toGradeDto(row);
  }

  async listPositions(q: ListQuery, actor: AuthPrincipal) {
    this.viewGate(q, actor);
    const rows = await this.repo.withTx((tx) =>
      this.repo.listPositions(
        tx,
        listOpts(q, {
          ...(q.departmentId === undefined
            ? {}
            : { departmentId: q.departmentId }),
        }),
      ),
    );
    const p = paginate(rows, page(q));
    return { ...p, items: p.items.map(toPositionDto) };
  }

  async getPosition(id: string) {
    const row = await this.repo.withTx((tx) =>
      this.repo.findPositionById(tx, id),
    );
    if (row === undefined) throw orgNotFound("Position");
    return toPositionDto(row);
  }

  async listCostCenters(q: ListQuery, actor: AuthPrincipal) {
    this.viewGate(q, actor);
    const rows = await this.repo.withTx((tx) =>
      this.repo.listCostCenters(tx, listOpts(q)),
    );
    const p = paginate(rows, page(q));
    return { ...p, items: p.items.map(toCostCenterDto) };
  }

  async getCostCenter(id: string) {
    const row = await this.repo.withTx((tx) =>
      this.repo.findCostCenterById(tx, id),
    );
    if (row === undefined) throw orgNotFound("CostCenter");
    return toCostCenterDto(row);
  }

  async listLocations(q: ListQuery, actor: AuthPrincipal) {
    this.viewGate(q, actor);
    const rows = await this.repo.withTx((tx) =>
      this.repo.listLocations(tx, listOpts(q)),
    );
    const p = paginate(rows, page(q));
    return { ...p, items: p.items.map(toLocationDto) };
  }

  async getLocation(id: string) {
    const row = await this.repo.withTx((tx) =>
      this.repo.findLocationById(tx, id),
    );
    if (row === undefined) throw orgNotFound("Location");
    return toLocationDto(row);
  }

  async listWorkSchedules(q: ListQuery, actor: AuthPrincipal) {
    this.viewGate(q, actor);
    const rows = await this.repo.withTx((tx) =>
      this.repo.listWorkSchedules(tx, listOpts(q)),
    );
    const p = paginate(rows, page(q));
    return { ...p, items: p.items.map(toWorkScheduleDto) };
  }

  async getWorkSchedule(id: string) {
    const row = await this.repo.withTx((tx) =>
      this.repo.findWorkScheduleById(tx, id),
    );
    if (row === undefined) throw orgNotFound("WorkSchedule");
    return toWorkScheduleDto(row);
  }

  async listHolidayCalendars(q: ListQuery, actor: AuthPrincipal) {
    this.viewGate(q, actor);
    const rows = await this.repo.withTx((tx) =>
      this.repo.listHolidayCalendars(tx, listOpts(q)),
    );
    const p = paginate(rows, page(q));
    return { ...p, items: p.items.map(toHolidayCalendarDto) };
  }

  async getHolidayCalendar(id: string) {
    const row = await this.repo.withTx((tx) =>
      this.repo.findHolidayCalendarById(tx, id),
    );
    if (row === undefined) throw orgNotFound("HolidayCalendar");
    return toHolidayCalendarDto(row);
  }

  async listHolidays(q: ListQuery, actor: AuthPrincipal) {
    this.viewGate(q, actor);
    const rows = await this.repo.withTx((tx) =>
      this.repo.listHolidays(
        tx,
        listOpts(q, {
          ...(q.calendarId === undefined ? {} : { calendarId: q.calendarId }),
        }),
      ),
    );
    const p = paginate(rows, page(q));
    return { ...p, items: p.items.map(toHolidayDto) };
  }

  async getHoliday(id: string) {
    const row = await this.repo.withTx((tx) =>
      this.repo.findHolidayById(tx, id),
    );
    if (row === undefined) throw orgNotFound("Holiday");
    return toHolidayDto(row);
  }

  /**
   * §10 code-reservation — checked BEFORE the write: a holder in ANY
   * lifecycle state reserves the normalized code, and the copy names an
   * invisible holder's state per §10's "in use by an archived record"
   * rule. Runs pre-write because a post-23505 lookup on the same tx
   * would hit `25P02` (an aborted tx ignores further commands); the
   * unique constraint still backstops a check→write race, surfaced by
   * the plain copy in the residual catch.
   */
  private async assertCodeFree<Row extends LifecycleRow>(
    tx: BusinessTx,
    entity: string,
    code: string,
    findByCode: (tx: BusinessTx, code: string) => Promise<Row | undefined>,
    excludeId?: string,
  ): Promise<void> {
    const holder = await findByCode(tx, code);
    if (holder === undefined || holder.id === excludeId?.toLowerCase()) {
      return;
    }
    const holderState =
      holder.purgedAt != null
        ? "purged"
        : holder.deletedAt != null
          ? "archived"
          : undefined;
    throw orgDuplicateCode(entity, code, holderState);
  }

  // ── Legal entities — §4.1 (forest + acyclic ancestry) ─────────────

  async createLegalEntity(
    input: LegalEntityCreateInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<LegalEntityDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      if (input.parentEntityId != null) {
        await this.requireActiveLegalEntity(tx, input.parentEntityId);
        await this.walkLegalEntityAncestors(tx, input.parentEntityId, null);
      }
      await this.assertCodeFree(tx, "LegalEntity", input.code, (t, c) =>
        this.repo.findLegalEntityByCode(t, c),
      );
      const row = await this.repo
        .insertLegalEntity(tx, { ...input, createdBy: actor.userId })
        .catch((e: unknown) => {
          if (isUniqueViolation(e)) {
            throw orgDuplicateCode("LegalEntity", input.code);
          }
          throw e;
        });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "org.legalEntity.created",
          "legalEntity",
          row.id,
          actor,
          meta,
          { newValues: toLegalEntityDto(row) },
        ),
      );
      return { item: toLegalEntityDto(row) };
    });
  }

  async updateLegalEntity(
    id: string,
    patch: LegalEntityPatchInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<LegalEntityDto>> {
    const tenantId = this.tenantId();
    const reparent = patch.parentEntityId != null;
    return this.repo.withTx(async (tx) => {
      // Lock ORDER kills the concurrent-move deadlock: the forest lock
      // BEFORE this row's FOR UPDATE. A reparent's UPDATE also takes a
      // key-share lock on the new parent (FK enforcement) — holding our
      // row lock while another tx holds that parent's and waits on the
      // forest is a guaranteed abort. The walk's own lock call stays
      // (idempotent; covers the create path).
      if (reparent) {
        await this.repo.acquireHierarchyLock(tx, HIERARCHY_LOCK_LEGAL_ENTITIES);
      }
      const existing = await this.repo.findLegalEntityById(tx, id, true);
      if (existing === undefined) throw orgNotFound("LegalEntity");
      this.guardPatchable("LegalEntity", existing, patch);

      if (patch.parentEntityId !== undefined) {
        if (patch.parentEntityId === null) {
          // Clearing the parent is always legal — a root needs no checks.
        } else {
          if (patch.parentEntityId.toLowerCase() === id.toLowerCase()) {
            throw orgCycle("LegalEntity");
          }
          await this.requireActiveLegalEntity(tx, patch.parentEntityId);
          await this.walkLegalEntityAncestors(tx, patch.parentEntityId, id);
        }
      }

      if (patch.code !== undefined) {
        await this.assertCodeFree(
          tx,
          "LegalEntity",
          patch.code,
          (t, c) => this.repo.findLegalEntityByCode(t, c),
          id,
        );
      }
      const row = await this.repo
        .updateLegalEntity(tx, id, patch)
        .catch((e: unknown) => {
          if (isUniqueViolation(e) && patch.code !== undefined) {
            throw orgDuplicateCode("LegalEntity", patch.code);
          }
          throw e;
        });
      if (row === undefined) throw orgNotFound("LegalEntity");

      const warnings = await this.referencedWarnings(tx, "legalEntity", id);
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          updateAction("legalEntity", existing, patch),
          "legalEntity",
          id,
          actor,
          meta,
          {
            changedFields: changedKeys(existing, row),
            previousValues: pick(existing, changedKeys(existing, row)),
            newValues: pick(row, changedKeys(existing, row)),
          },
        ),
      );
      return {
        item: toLegalEntityDto(row),
        ...(patch.active === false && warnings.length > 0 ? { warnings } : {}),
      };
    });
  }

  /**
   * §4.1 — walk the upward `parentEntityId` chain in-tx. Reaching the
   * row being written closes a cycle; revisiting a node or exceeding
   * 25 hops is a cycle/data-bug reject (§4.4's bound).
   */
  private async walkLegalEntityAncestors(
    tx: BusinessTx,
    parentId: string,
    selfId: string | null,
  ): Promise<void> {
    // Same concurrency story as the department forest — serialize the
    // check+write unit per (tenant, entity-forest) so concurrent
    // reparents can't both validate a stale graph and commit a cycle.
    await this.repo.acquireHierarchyLock(tx, HIERARCHY_LOCK_LEGAL_ENTITIES);
    const self = selfId?.toLowerCase();
    const seen = new Set<string>();
    let cursor: string | null = parentId.toLowerCase();
    while (cursor !== null) {
      if (cursor === self || seen.has(cursor)) {
        throw orgCycle("LegalEntity");
      }
      seen.add(cursor);
      if (seen.size > MAX_ANCESTOR_HOPS) throw orgCycle("LegalEntity");
      const row = await this.repo.findLegalEntityById(tx, cursor);
      if (row === undefined) throw orgNotFound("LegalEntity");
      cursor = row.parentEntityId;
    }
  }

  private async requireActiveLegalEntity(
    tx: BusinessTx,
    id: string,
  ): Promise<void> {
    const row = await this.repo.findLegalEntityById(tx, id);
    if (row === undefined) throw orgNotFound("LegalEntity");
    if (!row.active) throw orgInactiveReference("legalEntityId");
  }

  // ── Departments — §4.2 (forest + acyclic + entity-consistent) ─────

  async createDepartment(
    input: DepartmentCreateInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<DepartmentDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      await this.checkDepartmentPlacement(tx, {
        parentId: input.parentDepartmentId ?? null,
        legalEntityId: input.legalEntityId ?? null,
      });
      await this.assertCodeFree(tx, "Department", input.code, (t, c) =>
        this.repo.findDepartmentByCode(t, c),
      );
      const row = await this.repo
        .insertDepartment(tx, { ...input, createdBy: actor.userId })
        .catch((e: unknown) => {
          if (isUniqueViolation(e)) {
            throw orgDuplicateCode("Department", input.code);
          }
          throw e;
        });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "org.department.created",
          "department",
          row.id,
          actor,
          meta,
          { newValues: toDepartmentDto(row) },
        ),
      );
      return { item: toDepartmentDto(row) };
    });
  }

  async updateDepartment(
    id: string,
    patch: DepartmentPatchInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<DepartmentDto>> {
    const tenantId = this.tenantId();
    const placementTouched =
      patch.parentDepartmentId !== undefined ||
      patch.legalEntityId !== undefined;
    return this.repo.withTx(async (tx) => {
      // Same lock-order rule as legal entities: the forest lock BEFORE
      // this row's FOR UPDATE — the reparent UPDATE's key-share on the
      // new parent must never wait while we hold a row lock another
      // placement tx is queueing behind the forest for.
      if (placementTouched) {
        await this.repo.acquireHierarchyLock(tx, HIERARCHY_LOCK_DEPARTMENTS);
      }
      const existing = await this.repo.findDepartmentById(tx, id, true);
      if (existing === undefined) throw orgNotFound("Department");
      this.guardPatchable("Department", existing, patch);

      if (placementTouched) {
        await this.checkDepartmentPlacement(tx, {
          deptId: id,
          parentId:
            patch.parentDepartmentId !== undefined
              ? patch.parentDepartmentId
              : existing.parentDepartmentId,
          legalEntityId:
            patch.legalEntityId !== undefined
              ? patch.legalEntityId
              : existing.legalEntityId,
        });
      }

      if (patch.code !== undefined) {
        await this.assertCodeFree(
          tx,
          "Department",
          patch.code,
          (t, c) => this.repo.findDepartmentByCode(t, c),
          id,
        );
      }
      const row = await this.repo
        .updateDepartment(tx, id, patch)
        .catch((e: unknown) => {
          if (isUniqueViolation(e) && patch.code !== undefined) {
            throw orgDuplicateCode("Department", patch.code);
          }
          throw e;
        });
      if (row === undefined) throw orgNotFound("Department");

      const warnings = await this.referencedWarnings(tx, "department", id);
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          updateAction("department", existing, patch),
          "department",
          id,
          actor,
          meta,
          {
            changedFields: changedKeys(existing, row),
            previousValues: pick(existing, changedKeys(existing, row)),
            newValues: pick(row, changedKeys(existing, row)),
          },
        ),
      );
      return {
        item: toDepartmentDto(row),
        ...(patch.active === false && warnings.length > 0 ? { warnings } : {}),
      };
    });
  }

  private async departmentReferences(
    tx: BusinessTx,
    id: string,
  ): Promise<{ entity: string; count: number }[]> {
    const refs: { entity: string; count: number }[] = [];
    const children = await this.repo.countDepartmentChildren(tx, id);
    if (children > 0) refs.push({ entity: "department", count: children });
    const positions = await this.repo.countPositionsByDepartment(tx, id);
    if (positions > 0) refs.push({ entity: "position", count: positions });
    const scopes = await this.repo.countUserRolesScopedToDepartment(tx, id);
    if (scopes > 0) refs.push({ entity: "userRole", count: scopes });
    return refs;
  }

  private async legalEntityReferences(
    tx: BusinessTx,
    id: string,
  ): Promise<{ entity: string; count: number }[]> {
    const refs: { entity: string; count: number }[] = [];
    const children = await this.repo.countLegalEntityChildren(tx, id);
    if (children > 0) refs.push({ entity: "legalEntity", count: children });
    const depts = await this.repo.countDepartmentsByLegalEntity(tx, id);
    if (depts > 0) refs.push({ entity: "department", count: depts });
    const centers = await this.repo.countCostCentersByLegalEntity(tx, id);
    if (centers > 0) refs.push({ entity: "costCenter", count: centers });
    return refs;
  }

  // ── §10 lifecycle transitions ─────────────────────────────────────
  //
  // The four-state model (Active/Inactive/Archived/Purged) is one
  // engine across all nine entities — the per-collection descriptor
  // carries only what differs: repo calls, reference map, DTO. Every
  // transition lands the state write + its audit row in ONE tx.
  //
  //   archive     Active|Inactive → Archived   (org:archive)
  //   purge       Archived → Purged            (org:purge + reason)
  //   restore     Archived → deleted_at=null   (org:restore; single
  //               sets active=true, bulk applies the prompted status)
  //   unpurge     Purged → Archived            (system-administrator)
  //   hardDelete  row → gone                   (zero refs + creator /
  //               org:hard-delete / system-administrator)

  private lifecycleOps(collection: OrgCollection): {
    entity: string;
    entityType: string;
    find: (tx: BusinessTx, id: string) => Promise<LifecycleRow | undefined>;
    write: (
      tx: BusinessTx,
      id: string,
      patch: LifecyclePatch & { active?: boolean | undefined },
    ) => Promise<LifecycleRow | undefined>;
    hardDelete: (tx: BusinessTx, id: string) => Promise<void>;
    references: (
      tx: BusinessTx,
      id: string,
    ) => Promise<{ entity: string; count: number }[]>;
    toDto: (row: LifecycleRow) => LifecycleDto;
  } {
    switch (collection) {
      case "legal-entities":
        return {
          entity: "LegalEntity",
          entityType: "legalEntity",
          find: (tx, id) => this.repo.findLegalEntityById(tx, id, true),
          write: (tx, id, patch) => this.repo.updateLegalEntity(tx, id, patch),
          hardDelete: (tx, id) => this.repo.hardDeleteLegalEntity(tx, id),
          references: (tx, id) => this.legalEntityReferences(tx, id),
          toDto: (r) => toLegalEntityDto(r as LegalEntityRow),
        };
      case "departments":
        return {
          entity: "Department",
          entityType: "department",
          find: (tx, id) => this.repo.findDepartmentById(tx, id, true),
          write: (tx, id, patch) => this.repo.updateDepartment(tx, id, patch),
          hardDelete: (tx, id) => this.repo.hardDeleteDepartment(tx, id),
          references: (tx, id) => this.departmentReferences(tx, id),
          toDto: (r) => toDepartmentDto(r as DepartmentRow),
        };
      case "positions":
        return {
          entity: "Position",
          entityType: "position",
          find: (tx, id) => this.repo.findPositionById(tx, id, true),
          write: (tx, id, patch) => this.repo.updatePosition(tx, id, patch),
          hardDelete: (tx, id) => this.repo.hardDeletePosition(tx, id),
          // TODO(P2-T6): wire employee refs — Employee/Employment
          // inbound references must count in the hard-delete gate.
          references: async () => [], // Employee lands P2-T6 — no inbound yet
          toDto: (r) => toPositionDto(r as PositionRow),
        };
      case "grades":
        return {
          entity: "Grade",
          entityType: "grade",
          find: (tx, id) => this.repo.findGradeById(tx, id, true),
          write: (tx, id, patch) => this.repo.updateGrade(tx, id, patch),
          hardDelete: (tx, id) => this.repo.hardDeleteGrade(tx, id),
          references: async (tx, id) => {
            const n = await this.repo.countPositionsByGrade(tx, id);
            return n > 0 ? [{ entity: "position", count: n }] : [];
          },
          toDto: (r) => toGradeDto(r as GradeRow),
        };
      case "cost-centers":
        return {
          entity: "CostCenter",
          entityType: "costCenter",
          find: (tx, id) => this.repo.findCostCenterById(tx, id, true),
          write: (tx, id, patch) => this.repo.updateCostCenter(tx, id, patch),
          hardDelete: (tx, id) => this.repo.hardDeleteCostCenter(tx, id),
          // TODO(P2-T6): wire employee refs — Employee/Employment
          // inbound references must count in the hard-delete gate.
          references: async () => [], // Employee/budget refs land later
          toDto: (r) => toCostCenterDto(r as CostCenterRow),
        };
      case "locations":
        return {
          entity: "Location",
          entityType: "location",
          find: (tx, id) => this.repo.findLocationById(tx, id, true),
          write: (tx, id, patch) => this.repo.updateLocation(tx, id, patch),
          hardDelete: (tx, id) => this.repo.hardDeleteLocation(tx, id),
          references: async (tx, id) => {
            const n = await this.repo.countUserRolesScopedToLocation(tx, id);
            return n > 0 ? [{ entity: "userRole", count: n }] : [];
          },
          toDto: (r) => toLocationDto(r as LocationRow),
        };
      case "work-schedules":
        return {
          entity: "WorkSchedule",
          entityType: "workSchedule",
          find: (tx, id) => this.repo.findWorkScheduleById(tx, id, true),
          write: (tx, id, patch) => this.repo.updateWorkSchedule(tx, id, patch),
          hardDelete: (tx, id) => this.repo.hardDeleteWorkSchedule(tx, id),
          // TODO(P2-T6): wire employee refs — Employee/Employment
          // inbound references must count in the hard-delete gate.
          references: async () => [], // assignment refs land later
          toDto: (r) => toWorkScheduleDto(r as WorkScheduleRow),
        };
      case "holiday-calendars":
        return {
          entity: "HolidayCalendar",
          entityType: "holidayCalendar",
          find: (tx, id) => this.repo.findHolidayCalendarById(tx, id, true),
          write: (tx, id, patch) =>
            this.repo.updateHolidayCalendar(tx, id, patch),
          hardDelete: (tx, id) => this.repo.hardDeleteHolidayCalendar(tx, id),
          references: async (tx, id) => {
            const n = await this.repo.countHolidaysByCalendar(tx, id);
            return n > 0 ? [{ entity: "holiday", count: n }] : [];
          },
          toDto: (r) => toHolidayCalendarDto(r as HolidayCalendarRow),
        };
      case "holidays":
        return {
          entity: "Holiday",
          entityType: "holiday",
          find: (tx, id) => this.repo.findHolidayById(tx, id, true),
          write: (tx, id, patch) => this.repo.updateHoliday(tx, id, patch),
          hardDelete: (tx, id) => this.repo.hardDeleteHoliday(tx, id),
          references: async () => [], // leaf row — nothing references it
          toDto: (r) => toHolidayDto(r as HolidayRow),
        };
    }
  }

  /** Active|Inactive → Archived: `deleted_at` + `active=false` in one
   *  write (§10 — Archived is always inactive). Referenced rows archive
   *  fine — references stay valid as history. */
  async archive(
    collection: OrgCollection,
    id: string,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<LifecycleDto>> {
    const ops = this.lifecycleOps(collection);
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const existing = await ops.find(tx, id);
      if (existing === undefined) throw orgNotFound(ops.entity);
      if (existing.deletedAt !== null || existing.purgedAt !== null) {
        throw orgInvalidTransition(ops.entity, "archive", stateOf(existing));
      }
      const row = await ops.write(tx, id, {
        deletedAt: new Date(),
        active: false,
      });
      if (row === undefined) throw orgNotFound(ops.entity);
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          `org.${ops.entityType}.archived`,
          ops.entityType,
          id,
          actor,
          meta,
          {
            changedFields: ["active", "deletedAt"],
            newValues: { active: false, deletedAt: row.deletedAt },
          },
        ),
      );
      return { item: ops.toDto(row) };
    });
  }

  /** Archived → Purged: UI-state marker only — retention still sweeps
   *  on `deleted_at`. The REASON is §10-mandatory and rides the audit
   *  payload, never a column. */
  async purge(
    collection: OrgCollection,
    id: string,
    reason: string,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<LifecycleDto>> {
    const ops = this.lifecycleOps(collection);
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const existing = await ops.find(tx, id);
      if (existing === undefined) throw orgNotFound(ops.entity);
      if (existing.deletedAt === null || existing.purgedAt !== null) {
        throw orgInvalidTransition(ops.entity, "purge", stateOf(existing));
      }
      const trimmed = reason.trim();
      if (trimmed === "") throw orgPurgeReasonRequired(ops.entity);
      const row = await ops.write(tx, id, { purgedAt: new Date() });
      if (row === undefined) throw orgNotFound(ops.entity);
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          `org.${ops.entityType}.purged`,
          ops.entityType,
          id,
          actor,
          meta,
          {
            changedFields: ["purgedAt"],
            newValues: { purgedAt: row.purgedAt, reason: trimmed },
          },
        ),
      );
      return { item: ops.toDto(row) };
    });
  }

  /** Archived → cleared `deleted_at`; single restore always lands
   *  Active (§10: the UI returns to List view on it). */
  async restore(
    collection: OrgCollection,
    id: string,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<LifecycleDto>> {
    return this.restoreRows(collection, [id], true, actor, meta).then((r) => ({
      item: r.items[0]!,
    }));
  }

  /** Bulk restore — the UI's prompted target status lands on `active`;
   *  every row must be Archived (all-or-nothing in one tx). */
  async restoreBulk(
    collection: OrgCollection,
    ids: string[],
    active: boolean,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<{ items: LifecycleDto[] }> {
    const r = await this.restoreRows(collection, ids, active, actor, meta);
    return { items: r.items };
  }

  private async restoreRows(
    collection: OrgCollection,
    ids: string[],
    active: boolean,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<{ item: LifecycleDto; items: LifecycleDto[] }> {
    const ops = this.lifecycleOps(collection);
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      // Two phases keep lock acquisition monotone: phase 1 takes every
      // row lock in sorted order (consistent across overlapping bulks);
      // phase 2 writes + audits — the only remaining lock taken is the
      // tenant audit chain's, and it's only ever held by a tx that
      // needs nothing else. Interleaving row-locks and audit-lock in
      // one loop was a real deadlock shape (row held vs audit held).
      const targets: LifecycleRow[] = [];
      const seen = new Set<string>();
      for (const id of [...ids].sort()) {
        const existing = await ops.find(tx, id);
        if (existing === undefined) throw orgNotFound(ops.entity);
        if (existing.deletedAt === null || existing.purgedAt !== null) {
          throw orgInvalidTransition(ops.entity, "restore", stateOf(existing));
        }
        // A repeated id would pass the state check twice (phase 2 hasn't
        // written yet) and produce two writes + two audit events for one
        // transition — a bulk request is a set, not a list.
        if (seen.has(existing.id)) {
          throw orgInvalidTransition(
            ops.entity,
            "restore",
            "already queued in this request",
          );
        }
        seen.add(existing.id);
        targets.push(existing);
      }
      const items: LifecycleDto[] = [];
      for (const existing of targets) {
        const row = await ops.write(tx, existing.id, {
          deletedAt: null,
          active,
        });
        if (row === undefined) throw orgNotFound(ops.entity);
        await this.audit.append(
          tx,
          tenantId,
          this.auditEntry(
            `org.${ops.entityType}.restored`,
            ops.entityType,
            existing.id,
            actor,
            meta,
            {
              changedFields: ["active", "deletedAt"],
              newValues: { active, deletedAt: null },
            },
          ),
        );
        items.push(ops.toDto(row));
      }
      return { item: items[0]!, items };
    });
  }

  /** Purged → Archived ONLY (§10: purged → active directly is not
   *  supported) — system-administrator role gate. */
  async unpurge(
    collection: OrgCollection,
    id: string,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<LifecycleDto>> {
    if (!actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
      throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
    }
    const ops = this.lifecycleOps(collection);
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const existing = await ops.find(tx, id);
      if (existing === undefined) throw orgNotFound(ops.entity);
      if (existing.purgedAt === null) {
        throw orgInvalidTransition(ops.entity, "unpurge", stateOf(existing));
      }
      const row = await ops.write(tx, id, { purgedAt: null });
      if (row === undefined) throw orgNotFound(ops.entity);
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          `org.${ops.entityType}.unpurged`,
          ops.entityType,
          id,
          actor,
          meta,
          { changedFields: ["purgedAt"], newValues: { purgedAt: null } },
        ),
      );
      return { item: ops.toDto(row) };
    });
  }

  /**
   * §10 hard delete — the ONLY physical-removal path, gated on BOTH:
   *   1. privilege — the record's creator, an `org:hard-delete` holder,
   *      or the system-administrator role (checked FIRST: a denied
   *      actor learns nothing about the reference graph); AND
   *   2. zero references — a referenced row must be archived, never
   *      removed (the RESTRICT FKs backstop a missed check).
   */
  async hardDelete(
    collection: OrgCollection,
    id: string,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<{ id: string; deleted: true }>> {
    const ops = this.lifecycleOps(collection);
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const existing = await ops.find(tx, id);
      if (existing === undefined) throw orgNotFound(ops.entity);
      const privileged =
        existing.createdBy === actor.userId ||
        actor.permissions.has("org:hard-delete") ||
        actor.roles.has(SEED_SYSADMIN_ROLE_KEY);
      if (!privileged) {
        throw permissionDenied([
          "org:hard-delete",
          `role:${SEED_SYSADMIN_ROLE_KEY}`,
        ]);
      }
      const refs = await ops.references(tx, id);
      if (refs.length > 0) throw orgReferenced(ops.entity, refs);
      await ops.hardDelete(tx, id);
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          `org.${ops.entityType}.hardDeleted`,
          ops.entityType,
          id,
          actor,
          meta,
          { previousValues: ops.toDto(existing) },
        ),
      );
      return { item: { id, deleted: true } };
    });
  }

  /**
   * §4.2's two invariants, checked together against the proposed
   * (parent, legalEntityId) placement — one consistent in-tx snapshot:
   *
   * 1. Acyclic: walk the ancestor chain from the proposed parent;
   *    reaching the written row closes a cycle (self-assignment is the
   *    trivial case); >25 hops rejects per §4.4.
   * 2. Entity-consistent ancestry: when `legalEntityId` is set, every
   *    ancestor MUST carry the same value (a null ancestor breaks it).
   *    The closure the rule implies: descendants with a set entity need
   *    their ancestor — this row — to carry it, so a reparent/
   *    re-entity that would leave a descendant straddling rejects too.
   *
   * The direct parent is also a §4.3 write target: it must exist, be
   * live, and be active (new writes to inactive entities reject).
   */
  private async checkDepartmentPlacement(
    tx: BusinessTx,
    opts: {
      deptId?: string;
      parentId: string | null;
      legalEntityId: string | null;
    },
  ): Promise<void> {
    // Serialize placement writes per (tenant, dept-forest): under Read
    // Committed two concurrent reparents could each validate the OLD
    // graph and both commit a cycle — the advisory lock orders every
    // check+write unit so the second sees the first's result.
    await this.repo.acquireHierarchyLock(tx, HIERARCHY_LOCK_DEPARTMENTS);
    // Caller-supplied ids may arrive in any case; PG canonicalizes uuid
    // spellings, so the JS-side string compares must too.
    const selfId = opts.deptId?.toLowerCase();
    const ancestors: { id: string; legalEntityId: string | null }[] = [];
    if (opts.parentId !== null) {
      const seen = new Set<string>();
      let cursor: string | null = opts.parentId.toLowerCase();
      while (cursor !== null) {
        if (cursor === selfId || seen.has(cursor)) {
          throw orgCycle("Department");
        }
        seen.add(cursor);
        if (seen.size > MAX_ANCESTOR_HOPS) throw orgCycle("Department");
        const row = await this.repo.findDepartmentById(tx, cursor);
        if (row === undefined) {
          if (ancestors.length === 0) throw orgNotFound("Department");
          throw orgAncestryMismatch(
            `ancestor ${cursor} is not a live department`,
          );
        }
        if (ancestors.length === 0 && !row.active) {
          throw orgInactiveReference("parentDepartmentId");
        }
        ancestors.push(row);
        cursor = row.parentDepartmentId;
      }
    }

    if (opts.legalEntityId !== null) {
      const entity = await this.repo.findLegalEntityById(
        tx,
        opts.legalEntityId,
      );
      if (entity === undefined) throw orgNotFound("LegalEntity");
      if (!entity.active) throw orgInactiveReference("legalEntityId");
      for (const ancestor of ancestors) {
        if (ancestor.legalEntityId !== opts.legalEntityId) {
          throw orgAncestryMismatch(
            `ancestor ${ancestor.id} carries legalEntityId ` +
              `${ancestor.legalEntityId ?? "null"} ≠ ${opts.legalEntityId}`,
          );
        }
      }
    }

    // Descendant closure — only the written row's entity change can
    // break a descendant's own invariant (see §4.2: the descendant's
    // ancestors — this row included — must carry the descendant's id).
    if (opts.deptId !== undefined) {
      const entity = opts.legalEntityId;
      const descendants = await this.collectDescendants(tx, opts.deptId);
      for (const d of descendants) {
        if (d.legalEntityId === null) continue;
        if (entity === null || d.legalEntityId !== entity) {
          throw orgAncestryMismatch(
            `descendant ${d.id} carries legalEntityId ` +
              `${d.legalEntityId} — this row must carry the same`,
          );
        }
      }
      if (entity === null) return;
      // A descendant whose entity matches this row also needs every
      // ancestor on this row's chain to carry it — already asserted
      // above (every ancestor must equal `entity` when it is set).
    }
  }

  /** Descendants of `deptId` in EVERY lifecycle state, breadth-first —
   *  archived/purged children still carry `legalEntityId` and can be
   *  restored, so the closure check must see them. The visited set +
   *  restored, so the closure check must see them. The visited set
   *  keeps a corrupted (cyclic) graph from looping this walk forever —
   *  a revisit rejects like the ancestor walk does. */
  private async collectDescendants(
    tx: BusinessTx,
    deptId: string,
  ): Promise<DepartmentRow[]> {
    const out: DepartmentRow[] = [];
    const seen = new Set<string>([deptId]);
    const queue: string[] = [deptId];
    while (queue.length > 0) {
      const parentId = queue.shift()!;
      const children = await this.repo.listDepartmentChildren(tx, parentId);
      for (const child of children) {
        if (seen.has(child.id)) throw orgCycle("Department");
        seen.add(child.id);
        out.push(child);
        queue.push(child.id);
      }
    }
    return out;
  }

  // ── Grades ────────────────────────────────────────────────────────

  async createGrade(
    input: GradeCreateInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<GradeDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.insertGrade(tx, {
        ...input,
        createdBy: actor.userId,
      });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry("org.grade.created", "grade", row.id, actor, meta, {
          newValues: toGradeDto(row),
        }),
      );
      return { item: toGradeDto(row) };
    });
  }

  async updateGrade(
    id: string,
    patch: GradePatchInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<GradeDto>> {
    return this.simpleUpdate({
      entity: "grade",
      entityType: "grade",
      id,
      patch,
      find: (tx) => this.repo.findGradeById(tx, id, true),
      update: (tx) => this.repo.updateGrade(tx, id, patch),
      toDto: toGradeDto,
      references: async (tx) => {
        const positions = await this.repo.countPositionsByGrade(tx, id);
        return positions > 0 ? [{ entity: "position", count: positions }] : [];
      },
      actor,
      meta,
    });
  }

  // ── Positions ─────────────────────────────────────────────────────

  async createPosition(
    input: PositionCreateInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<PositionDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      await this.checkPositionReferences(tx, input);
      const row = await this.repo.insertPosition(tx, {
        ...input,
        createdBy: actor.userId,
      });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "org.position.created",
          "position",
          row.id,
          actor,
          meta,
          { newValues: toPositionDto(row) },
        ),
      );
      return { item: toPositionDto(row) };
    });
  }

  async updatePosition(
    id: string,
    patch: PositionPatchInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<PositionDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findPositionById(tx, id, true);
      if (existing === undefined) throw orgNotFound("Position");
      this.guardPatchable("Position", existing, patch);
      if (patch.departmentId !== undefined || patch.gradeId !== undefined) {
        await this.checkPositionReferences(tx, {
          departmentId:
            patch.departmentId !== undefined
              ? patch.departmentId
              : existing.departmentId,
          gradeId:
            patch.gradeId !== undefined ? patch.gradeId : existing.gradeId,
        });
      }
      const row = await this.repo.updatePosition(tx, id, patch);
      if (row === undefined) throw orgNotFound("Position");
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          updateAction("position", existing, patch),
          "position",
          id,
          actor,
          meta,
          {
            changedFields: changedKeys(existing, row),
            previousValues: pick(existing, changedKeys(existing, row)),
            newValues: pick(row, changedKeys(existing, row)),
          },
        ),
      );
      return { item: toPositionDto(row) };
    });
  }

  private async checkPositionReferences(
    tx: BusinessTx,
    refs: {
      departmentId?: string | null | undefined;
      gradeId?: string | null | undefined;
    },
  ): Promise<void> {
    if (refs.departmentId != null) {
      const dept = await this.repo.findDepartmentById(tx, refs.departmentId);
      if (dept === undefined) throw orgNotFound("Department");
      if (!dept.active) throw orgInactiveReference("departmentId");
    }
    if (refs.gradeId != null) {
      const grade = await this.repo.findGradeById(tx, refs.gradeId);
      if (grade === undefined) throw orgNotFound("Grade");
      if (!grade.active) throw orgInactiveReference("gradeId");
    }
  }

  // ── Cost centers ──────────────────────────────────────────────────

  async createCostCenter(
    input: CostCenterCreateInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<CostCenterDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      if (input.legalEntityId != null) {
        await this.requireActiveLegalEntity(tx, input.legalEntityId);
      }
      await this.assertCodeFree(tx, "CostCenter", input.code, (t, c) =>
        this.repo.findCostCenterByCode(t, c),
      );
      const row = await this.repo
        .insertCostCenter(tx, { ...input, createdBy: actor.userId })
        .catch((e: unknown) => {
          if (isUniqueViolation(e)) {
            throw orgDuplicateCode("CostCenter", input.code);
          }
          throw e;
        });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "org.costCenter.created",
          "costCenter",
          row.id,
          actor,
          meta,
          { newValues: toCostCenterDto(row) },
        ),
      );
      return { item: toCostCenterDto(row) };
    });
  }

  async updateCostCenter(
    id: string,
    patch: CostCenterPatchInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<CostCenterDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findCostCenterById(tx, id, true);
      if (existing === undefined) throw orgNotFound("CostCenter");
      this.guardPatchable("CostCenter", existing, patch);
      if (patch.legalEntityId != null) {
        await this.requireActiveLegalEntity(tx, patch.legalEntityId);
      }
      if (patch.code !== undefined) {
        await this.assertCodeFree(
          tx,
          "CostCenter",
          patch.code,
          (t, c) => this.repo.findCostCenterByCode(t, c),
          id,
        );
      }
      const row = await this.repo
        .updateCostCenter(tx, id, patch)
        .catch((e: unknown) => {
          if (isUniqueViolation(e) && patch.code !== undefined) {
            throw orgDuplicateCode("CostCenter", patch.code);
          }
          throw e;
        });
      if (row === undefined) throw orgNotFound("CostCenter");
      const warnings = await this.referencedWarnings(tx, "costCenter", id);
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          updateAction("costCenter", existing, patch),
          "costCenter",
          id,
          actor,
          meta,
          {
            changedFields: changedKeys(existing, row),
            previousValues: pick(existing, changedKeys(existing, row)),
            newValues: pick(row, changedKeys(existing, row)),
          },
        ),
      );
      return {
        item: toCostCenterDto(row),
        ...(patch.active === false && warnings.length > 0 ? { warnings } : {}),
      };
    });
  }

  // ── Locations ─────────────────────────────────────────────────────

  async createLocation(
    input: LocationCreateInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<LocationDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      await this.assertCodeFree(tx, "Location", input.code, (t, c) =>
        this.repo.findLocationByCode(t, c),
      );
      const row = await this.repo
        .insertLocation(tx, { ...input, createdBy: actor.userId })
        .catch((e: unknown) => {
          if (isUniqueViolation(e)) {
            throw orgDuplicateCode("Location", input.code);
          }
          throw e;
        });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "org.location.created",
          "location",
          row.id,
          actor,
          meta,
          { newValues: toLocationDto(row) },
        ),
      );
      return { item: toLocationDto(row) };
    });
  }

  async updateLocation(
    id: string,
    patch: LocationPatchInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<LocationDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findLocationById(tx, id, true);
      if (existing === undefined) throw orgNotFound("Location");
      this.guardPatchable("Location", existing, patch);
      if (patch.code !== undefined) {
        await this.assertCodeFree(
          tx,
          "Location",
          patch.code,
          (t, c) => this.repo.findLocationByCode(t, c),
          id,
        );
      }
      const row = await this.repo
        .updateLocation(tx, id, patch)
        .catch((e: unknown) => {
          if (isUniqueViolation(e) && patch.code !== undefined) {
            throw orgDuplicateCode("Location", patch.code);
          }
          throw e;
        });
      if (row === undefined) throw orgNotFound("Location");
      const warnings = await this.referencedWarnings(tx, "location", id);
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          updateAction("location", existing, patch),
          "location",
          id,
          actor,
          meta,
          {
            changedFields: changedKeys(existing, row),
            previousValues: pick(existing, changedKeys(existing, row)),
            newValues: pick(row, changedKeys(existing, row)),
          },
        ),
      );
      return {
        item: toLocationDto(row),
        ...(patch.active === false && warnings.length > 0 ? { warnings } : {}),
      };
    });
  }

  // ── Work schedules — §4.4 pattern validation + consistency warning ──

  async createWorkSchedule(
    input: WorkScheduleCreateInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<WorkScheduleDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const pattern = normalizeWeeklyPattern(input.weeklyPattern);
      const warnings = this.hoursWarnings(pattern, input.hoursPerWeek);
      const row = await this.repo.insertWorkSchedule(tx, {
        name: input.name,
        weeklyPattern: pattern,
        hoursPerWeek: input.hoursPerWeek.toFixed(2),
        timezone: input.timezone,
        ...(input.active === undefined ? {} : { active: input.active }),
        createdBy: actor.userId,
      });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "org.workSchedule.created",
          "workSchedule",
          row.id,
          actor,
          meta,
          { newValues: toWorkScheduleDto(row) },
        ),
      );
      return {
        item: toWorkScheduleDto(row),
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    });
  }

  async updateWorkSchedule(
    id: string,
    patch: WorkSchedulePatchInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<WorkScheduleDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findWorkScheduleById(tx, id, true);
      if (existing === undefined) throw orgNotFound("WorkSchedule");
      this.guardPatchable("WorkSchedule", existing, patch);
      const pattern =
        patch.weeklyPattern === undefined
          ? undefined
          : normalizeWeeklyPattern(patch.weeklyPattern);
      const row = await this.repo.updateWorkSchedule(tx, id, {
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(pattern === undefined ? {} : { weeklyPattern: pattern }),
        ...(patch.hoursPerWeek === undefined
          ? {}
          : { hoursPerWeek: patch.hoursPerWeek.toFixed(2) }),
        ...(patch.timezone === undefined ? {} : { timezone: patch.timezone }),
        ...(patch.active === undefined ? {} : { active: patch.active }),
      });
      if (row === undefined) throw orgNotFound("WorkSchedule");
      const declared =
        patch.hoursPerWeek ?? Number.parseFloat(row.hoursPerWeek);
      const effectivePattern =
        pattern ?? (row.weeklyPattern as Record<string, number>);
      const warnings = this.hoursWarnings(effectivePattern, declared);
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          updateAction("workSchedule", existing, patch),
          "workSchedule",
          id,
          actor,
          meta,
          {
            changedFields: changedKeys(existing, row),
            previousValues: pick(existing, changedKeys(existing, row)),
            newValues: pick(row, changedKeys(existing, row)),
          },
        ),
      );
      return {
        item: toWorkScheduleDto(row),
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    });
  }

  /** §4.4 — "SHOULD equal the pattern sum": warning, never a reject. */
  private hoursWarnings(
    pattern: Record<string, number>,
    hoursPerWeek: number,
  ): string[] {
    const sum = patternHours(pattern);
    return Math.abs(sum - hoursPerWeek) > 0.004
      ? [
          `hoursPerWeek ${hoursPerWeek} differs from the weeklyPattern ` +
            `sum ${sum} — a consistency warning, not a violation`,
        ]
      : [];
  }

  // ── Holiday calendars + holidays ──────────────────────────────────

  async createHolidayCalendar(
    input: HolidayCalendarCreateInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<HolidayCalendarDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.insertHolidayCalendar(tx, {
        ...input,
        createdBy: actor.userId,
      });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "org.holidayCalendar.created",
          "holidayCalendar",
          row.id,
          actor,
          meta,
          { newValues: toHolidayCalendarDto(row) },
        ),
      );
      return { item: toHolidayCalendarDto(row) };
    });
  }

  async updateHolidayCalendar(
    id: string,
    patch: HolidayCalendarPatchInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<HolidayCalendarDto>> {
    return this.simpleUpdate({
      entity: "holidayCalendar",
      entityType: "holidayCalendar",
      id,
      patch,
      find: (tx) => this.repo.findHolidayCalendarById(tx, id, true),
      update: (tx) => this.repo.updateHolidayCalendar(tx, id, patch),
      toDto: toHolidayCalendarDto,
      references: async (tx) => {
        const holidays = await this.repo.countHolidaysByCalendar(tx, id);
        return holidays > 0 ? [{ entity: "holiday", count: holidays }] : [];
      },
      actor,
      meta,
    });
  }

  async createHoliday(
    input: HolidayCreateInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<HolidayDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const calendar = await this.repo.findHolidayCalendarById(
        tx,
        input.calendarId,
      );
      if (calendar === undefined) throw orgNotFound("HolidayCalendar");
      if (!calendar.active) throw orgInactiveReference("calendarId");
      const row = await this.repo.insertHoliday(tx, {
        ...input,
        createdBy: actor.userId,
      });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry("org.holiday.created", "holiday", row.id, actor, meta, {
          newValues: toHolidayDto(row),
        }),
      );
      return { item: toHolidayDto(row) };
    });
  }

  async updateHoliday(
    id: string,
    patch: HolidayPatchInput,
    actor: AuthPrincipal,
    meta: OrgRequestMeta,
  ): Promise<OrgResult<HolidayDto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findHolidayById(tx, id, true);
      if (existing === undefined) throw orgNotFound("Holiday");
      this.guardPatchable("Holiday", existing, patch);
      const row = await this.repo.updateHoliday(tx, id, patch);
      if (row === undefined) throw orgNotFound("Holiday");
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          updateAction("holiday", existing, patch),
          "holiday",
          id,
          actor,
          meta,
          {
            changedFields: changedKeys(existing, row),
            previousValues: pick(existing, changedKeys(existing, row)),
            newValues: pick(row, changedKeys(existing, row)),
          },
        ),
      );
      return { item: toHolidayDto(row) };
    });
  }

  // ── Shared update path (single-FK entities) ───────────────────────

  private async simpleUpdate<Row extends LifecycleRow, Dto>(opts: {
    entity: string;
    entityType: string;
    id: string;
    patch: { active?: boolean | undefined };
    find: (tx: BusinessTx) => Promise<Row | undefined>;
    update: (tx: BusinessTx) => Promise<Row | undefined>;
    toDto: (row: Row) => Dto;
    references: (
      tx: BusinessTx,
    ) => Promise<{ entity: string; count: number }[]>;
    actor: AuthPrincipal;
    meta: OrgRequestMeta;
  }): Promise<OrgResult<Dto>> {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const existing = await opts.find(tx);
      if (existing === undefined) throw orgNotFound(opts.entity);
      this.guardPatchable(opts.entity, existing, opts.patch);
      const row = await opts.update(tx);
      if (row === undefined) throw orgNotFound(opts.entity);
      const warnings =
        opts.patch.active === false
          ? (await opts.references(tx)).map(
              (r) =>
                `${opts.entity} is still referenced by ${r.count} ` +
                `${r.entity}${r.count === 1 ? "" : "s"} — the reference ` +
                `stays valid history; new writes to it reject`,
            )
          : [];
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          updateAction(opts.entityType, existing, opts.patch),
          opts.entityType,
          opts.id,
          opts.actor,
          opts.meta,
          {
            changedFields: changedKeys(existing, row),
            previousValues: pick(existing, changedKeys(existing, row)),
            newValues: pick(row, changedKeys(existing, row)),
          },
        ),
      );
      return {
        item: opts.toDto(row),
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    });
  }

  /** §4.3's "allowed but flagged" — deactivating a still-referenced
   *  entity returns the reference list as warnings. */
  private async referencedWarnings(
    tx: BusinessTx,
    entity: string,
    id: string,
  ): Promise<string[]> {
    let refs: { entity: string; count: number }[] = [];
    if (entity === "legalEntity") {
      refs = await this.legalEntityReferences(tx, id);
    } else if (entity === "department") {
      refs = await this.departmentReferences(tx, id);
    } else if (entity === "location") {
      const scopes = await this.repo.countUserRolesScopedToLocation(tx, id);
      refs = scopes > 0 ? [{ entity: "userRole", count: scopes }] : [];
    }
    return refs.map(
      (r) =>
        `${entity} is still referenced by ${r.count} ${r.entity}` +
        `${r.count === 1 ? "" : "s"} — the reference stays valid ` +
        `history; new writes to it reject`,
    );
  }
}

// ── Row → DTO mapping (strips internal artifacts incl. codeNormalized) ─
//
// §10: every lifecycle DTO exposes the three state columns — the UI's
// views/status badges render straight off them. `createdBy` surfaces
// too — the hard-delete creator prong is user-visible.

export interface LifecycleDto {
  active: boolean;
  createdBy: string | null;
  deletedAt: string | null;
  purgedAt: string | null;
}

export interface LegalEntityDto extends LifecycleDto {
  id: string;
  name: string;
  code: string;
  businessRegistrationNumber: string | null;
  taxNumber: string | null;
  logoFileObjectId: string | null;
  country: string;
  currencyCode: string;
  timezone: string;
  parentEntityId: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface DepartmentDto extends LifecycleDto {
  id: string;
  legalEntityId: string | null;
  name: string;
  code: string;
  parentDepartmentId: string | null;
  managerId: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface DepartmentTreeNode extends DepartmentDto {
  path: string;
  children: DepartmentTreeNode[];
}
export interface GradeDto extends LifecycleDto {
  id: string;
  name: string;
  rank: number;
}
export interface PositionDto extends LifecycleDto {
  id: string;
  title: string;
  code: string;
  departmentId: string | null;
  gradeId: string | null;
}
export interface CostCenterDto extends LifecycleDto {
  id: string;
  code: string;
  name: string;
  legalEntityId: string | null;
}
export interface LocationDto extends LifecycleDto {
  id: string;
  name: string;
  code: string;
  country: string;
  timezone: string;
  address: string | null;
}
export interface WorkScheduleDto extends LifecycleDto {
  id: string;
  name: string;
  weeklyPattern: unknown;
  hoursPerWeek: number;
  timezone: string;
}
export interface HolidayCalendarDto extends LifecycleDto {
  id: string;
  name: string;
  country: string;
  region: string | null;
}
export interface HolidayDto extends LifecycleDto {
  id: string;
  calendarId: string;
  date: string;
  name: string;
  type: string;
}

const iso = (d: Date | null): string | null => d?.toISOString() ?? null;

function lifecycleDto(row: LifecycleRow): LifecycleDto {
  return {
    active: row.active,
    createdBy: row.createdBy,
    deletedAt: iso(row.deletedAt),
    purgedAt: iso(row.purgedAt),
  };
}

function toLegalEntityDto(row: LegalEntityRow): LegalEntityDto {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    businessRegistrationNumber: row.businessRegistrationNumber,
    taxNumber: row.taxNumber,
    logoFileObjectId: row.logoFileObjectId,
    country: row.country,
    currencyCode: row.currencyCode,
    timezone: row.timezone,
    parentEntityId: row.parentEntityId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...lifecycleDto(row),
  };
}

function toDepartmentDto(row: DepartmentRow): DepartmentDto {
  return {
    id: row.id,
    legalEntityId: row.legalEntityId,
    name: row.name,
    code: row.code,
    parentDepartmentId: row.parentDepartmentId,
    managerId: row.managerId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...lifecycleDto(row),
  };
}

function toGradeDto(row: GradeRow): GradeDto {
  return {
    id: row.id,
    name: row.name,
    rank: row.rank,
    ...lifecycleDto(row),
  };
}

function toPositionDto(row: PositionRow): PositionDto {
  return {
    id: row.id,
    title: row.title,
    code: row.code,
    departmentId: row.departmentId,
    gradeId: row.gradeId,
    ...lifecycleDto(row),
  };
}

function toCostCenterDto(row: CostCenterRow): CostCenterDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    legalEntityId: row.legalEntityId,
    ...lifecycleDto(row),
  };
}

function toLocationDto(row: LocationRow): LocationDto {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    country: row.country,
    timezone: row.timezone,
    address: row.address,
    ...lifecycleDto(row),
  };
}

function toWorkScheduleDto(row: WorkScheduleRow): WorkScheduleDto {
  return {
    id: row.id,
    name: row.name,
    weeklyPattern: row.weeklyPattern,
    hoursPerWeek: Number.parseFloat(row.hoursPerWeek),
    timezone: row.timezone,
    ...lifecycleDto(row),
  };
}

function toHolidayCalendarDto(row: HolidayCalendarRow): HolidayCalendarDto {
  return {
    id: row.id,
    name: row.name,
    country: row.country,
    region: row.region,
    ...lifecycleDto(row),
  };
}

function toHolidayDto(row: HolidayRow): HolidayDto {
  return {
    id: row.id,
    calendarId: row.calendarId,
    date: row.date,
    name: row.name,
    type: row.type,
    ...lifecycleDto(row),
  };
}

function changedKeys(before: object, after: object): string[] {
  const b = before as Record<string, unknown>;
  const a = after as Record<string, unknown>;
  const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
  return [...keys].filter(
    (k) =>
      k !== "codeNormalized" &&
      k !== "updatedAt" &&
      JSON.stringify(b[k]) !== JSON.stringify(a[k]),
  );
}

function pick(row: object, keys: string[]): Record<string, unknown> {
  const r = row as Record<string, unknown>;
  return Object.fromEntries(keys.map((k) => [k, r[k]]));
}
