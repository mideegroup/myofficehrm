import { Inject, Injectable } from "@nestjs/common";

import { ScopeGroupRepository } from "../../shared/access/scope-group.repository.js";
import type { AuditEntryInput } from "../../shared/audit/audit-writer.js";
import { AuditWriter } from "../../shared/audit/audit-writer.js";
import { permissionDenied } from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import { normalizeCatalogName } from "../../shared/catalog/catalog-match.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";
import {
  visibilityArchive,
  visibilityHardDelete,
  visibilityPurge,
  visibilityRestoreRows,
  visibilityUnpurge,
  type VisibilityDescriptor,
  type VisibilityEnv,
} from "../../shared/lifecycle/visibility-ops.js";
import {
  isUniqueViolation,
  OrgRepository,
  SEED_SYSADMIN_ROLE_KEY,
} from "../../shared/org/org.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import type {
  MemberAddBody,
  PurgeBody,
  ScopeGroupCreateBody,
  ScopeGroupListQuery,
  ScopeGroupPatchBody,
} from "./scope-group.dto.js";
import {
  scopeGroupInvalidTransition,
  scopeGroupMemberInvalid,
  scopeGroupNameInUse,
  scopeGroupNotFound,
  scopeGroupPurgeReasonRequired,
  scopeGroupReferenced,
} from "./scope-group.errors.js";

/**
 * The named scope-collection surface (`03` §3's `scope_group_id`,
 * employee-core §8 — P2-T8 scope-groups extension): a `user_roles`
 * binding carries `scope_group_id` → the group's member bounds
 * instead of repeating single-valued scope columns — assign once,
 * maintain centrally.
 *
 *   CRUD — create/rename/description on `scope-groups:write`; the
 *     live `name_normalized` unique is both pre-checked and
 *     `23505`-translated (a raced create can never 500).
 *   Members — ONE bound per row (department XOR location); add
 *     validates §10's write-side reference rule (the org node must
 *     be live+active); dedupe is idempotent (re-adding a bound
 *     returns the existing member row).
 *   Lifecycle — §10 reference profile via `lifecycleOps`; ARCHIVE is
 *     gated on zero `user_roles` bindings ONLY (`archiveReferences` —
 *     member rows are the group's own content and block hard-delete
 *     only, via `references:` + RESTRICT backstop).
 *
 * Membership is NEVER materialized — the resolver expands group →
 * member bounds → employee sets live per request, so org + member
 * changes propagate to every bound grant with zero `user_roles`
 * writes.
 */

export interface ScopeGroupMemberDto {
  id: string;
  departmentId: string | null;
  locationId: string | null;
  createdAt: string;
}

export interface ScopeGroupDto {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  deletedAt: string | null;
  purgedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScopeGroupRequestMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

type Row = {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  deletedAt: Date | null;
  purgedAt: Date | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
};

const toDto = (r: Row): ScopeGroupDto => ({
  id: r.id,
  name: r.name,
  description: r.description,
  active: r.active,
  deletedAt: r.deletedAt?.toISOString() ?? null,
  purgedAt: r.purgedAt?.toISOString() ?? null,
  createdBy: r.createdBy,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

const toMemberDto = (r: {
  id: string;
  departmentId: string | null;
  locationId: string | null;
  createdAt: Date;
}): ScopeGroupMemberDto => ({
  id: r.id,
  departmentId: r.departmentId,
  locationId: r.locationId,
  createdAt: r.createdAt.toISOString(),
});

@Injectable()
export class ScopeGroupService {
  constructor(
    @Inject(ScopeGroupRepository)
    private readonly repo: ScopeGroupRepository,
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
    meta: ScopeGroupRequestMeta,
    extra?: Partial<AuditEntryInput>,
  ): AuditEntryInput {
    return {
      action,
      actorType: "user",
      actorId: actor.userId,
      entityType,
      entityId,
      ...extra,
      ...meta,
    };
  }

  // ── Reads ─────────────────────────────────────────────────────────

  async list(q: ScopeGroupListQuery, actor: AuthPrincipal) {
    // §10 — the Purged view is a `system-administrator` ROLE gate.
    if (q.view === "purged" && !actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
      throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
    }
    const rows = await this.repo.withTx((tx) => this.repo.listScopeGroups(tx));
    const view = q.view ?? "list";
    const filtered = rows.filter((r) =>
      view === "list"
        ? r.deletedAt === null
        : view === "archived"
          ? r.deletedAt !== null && r.purgedAt === null
          : r.purgedAt !== null,
    );
    const limit = q.limit ?? 100;
    const start =
      q.cursor === undefined
        ? 0
        : filtered.findIndex((r) => r.id === q.cursor) + 1;
    const page = filtered.slice(start < 0 ? 0 : start, start + limit);
    return {
      items: page.map(toDto),
      nextCursor:
        filtered.length > start + limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async get(id: string) {
    const row = await this.repo.withTx(async (tx) => {
      const found = await this.repo.findScopeGroupById(tx, id);
      if (found === undefined) throw scopeGroupNotFound("ScopeGroup");
      const members = await this.repo.listScopeGroupMembers(tx, id);
      return { row: found, members };
    });
    return {
      item: toDto(row.row),
      members: row.members.map(toMemberDto),
    };
  }

  // ── Writes ────────────────────────────────────────────────────────

  async create(
    input: ScopeGroupCreateBody,
    actor: AuthPrincipal,
    meta: ScopeGroupRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findLiveScopeGroupByNormalized(
        tx,
        normalizeCatalogName(input.name),
      );
      if (existing !== undefined) throw scopeGroupNameInUse("ScopeGroup");
      const row = await this.repo
        .insertScopeGroup(tx, {
          name: input.name,
          description: input.description ?? null,
          createdBy: actor.userId,
        })
        .catch((error: unknown) => {
          // A raced same-name create fired the live unique — the
          // pre-check window is real; surface the domain 409, not 23505.
          if (isUniqueViolation(error)) {
            throw scopeGroupNameInUse("ScopeGroup");
          }
          throw error;
        });
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "scope-group.created",
          "scopeGroup",
          row.id,
          actor,
          meta,
          { newValues: { name: row.name } },
        ),
      );
      return { item: toDto(row) };
    });
  }

  /** PATCH — fields only; lifecycle columns move via the transition
   *  endpoints (purged rows are frozen entirely; archived rows take
   *  field edits but `active` only moves via restore). */
  async update(
    id: string,
    input: ScopeGroupPatchBody,
    actor: AuthPrincipal,
    meta: ScopeGroupRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findScopeGroupById(tx, id, true);
      if (existing === undefined) throw scopeGroupNotFound("ScopeGroup");
      if (existing.purgedAt !== null) {
        throw scopeGroupInvalidTransition("ScopeGroup", "update", "purged");
      }
      if (input.active !== undefined && existing.deletedAt !== null) {
        throw scopeGroupInvalidTransition(
          "ScopeGroup",
          "set active",
          "archived",
        );
      }
      if (input.name !== undefined) {
        const clash = await this.repo.findLiveScopeGroupByNormalized(
          tx,
          normalizeCatalogName(input.name),
        );
        if (clash !== undefined && clash.id !== id) {
          throw scopeGroupNameInUse("ScopeGroup");
        }
      }
      const row = await this.repo
        .updateScopeGroup(tx, id, {
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.description === undefined
            ? {}
            : { description: input.description }),
          ...(input.active === undefined ? {} : { active: input.active }),
          updatedBy: actor.userId,
        })
        .catch((error: unknown) => {
          if (isUniqueViolation(error)) {
            throw scopeGroupNameInUse("ScopeGroup");
          }
          throw error;
        });
      if (row === undefined) throw scopeGroupNotFound("ScopeGroup");
      const action =
        input.active !== undefined && input.active !== existing.active
          ? `scope-group.${input.active ? "activated" : "deactivated"}`
          : "scope-group.updated";
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(action, "scopeGroup", id, actor, meta, {
          changedFields: Object.keys(input),
          newValues: {
            ...(input.name === undefined ? {} : { name: row.name }),
            ...(input.description === undefined
              ? {}
              : { description: row.description }),
            ...(input.active === undefined ? {} : { active: row.active }),
          },
        }),
      );
      return { item: toDto(row) };
    });
  }

  // ── Members ───────────────────────────────────────────────────────

  /** Add ONE bound (department XOR location — the DTO refine). §10's
   *  write-side reference rule: the bound must name a live+active org
   *  node; re-adding an existing bound returns the same member row
   *  (idempotent add — the partial uniques make dupes impossible). */
  async addMember(
    groupId: string,
    input: MemberAddBody,
    actor: AuthPrincipal,
    meta: ScopeGroupRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const group = await this.repo.findScopeGroupById(tx, groupId, true);
      if (group === undefined || group.deletedAt !== null) {
        throw group === undefined || group.purgedAt !== null
          ? scopeGroupNotFound("ScopeGroup")
          : scopeGroupInvalidTransition("ScopeGroup", "add member", "archived");
      }
      let boundLabel: string;
      if (input.departmentId !== undefined) {
        const dept = await this.org.findDepartmentById(tx, input.departmentId);
        if (dept === undefined || dept.deletedAt !== null || !dept.active) {
          throw scopeGroupMemberInvalid("ScopeGroup", "department");
        }
        boundLabel = `department:${dept.id}`;
      } else {
        const loc = await this.org.findLocationById(tx, input.locationId!);
        if (loc === undefined || loc.deletedAt !== null || !loc.active) {
          throw scopeGroupMemberInvalid("ScopeGroup", "location");
        }
        boundLabel = `location:${loc.id}`;
      }
      const member = await this.repo.insertScopeGroupMember(tx, {
        scopeGroupId: groupId,
        createdBy: actor.userId,
        ...(input.departmentId === undefined
          ? { locationId: input.locationId }
          : { departmentId: input.departmentId }),
      });
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "scope-group.member.added",
          "scopeGroup",
          groupId,
          actor,
          meta,
          { newValues: { memberId: member.id, bound: boundLabel } },
        ),
      );
      return { item: toMemberDto(member) };
    });
  }

  async removeMember(
    groupId: string,
    memberId: string,
    actor: AuthPrincipal,
    meta: ScopeGroupRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const group = await this.repo.findScopeGroupById(tx, groupId);
      if (group === undefined) throw scopeGroupNotFound("ScopeGroup");
      const member = await this.repo.findScopeGroupMemberById(tx, memberId);
      if (member === undefined || member.scopeGroupId !== groupId) {
        throw scopeGroupNotFound("ScopeGroupMember");
      }
      await this.repo.deleteScopeGroupMember(tx, memberId);
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "scope-group.member.removed",
          "scopeGroup",
          groupId,
          actor,
          meta,
          {
            previousValues: {
              memberId,
              bound: member.departmentId ?? member.locationId,
            },
          },
        ),
      );
      return { removed: true };
    });
  }

  // ── §10 lifecycle — reference profile, archive = user_roles-gated ─

  private visibilityEnv(): VisibilityEnv {
    return {
      audit: this.audit,
      tenantId: this.tenantId(),
      withTx: (fn) => this.repo.withTx(fn),
      auditEntry: (a, t, e, actor, meta, extra) =>
        this.auditEntry(a, t, e, actor, meta, extra),
    };
  }

  /** Restoring a group whose name a NEW live row re-claimed fires the
   *  live partial unique — the domain 409, never a raw 23505 (the
   *  catalog restore rule, same shape). */
  private ops(): VisibilityDescriptor<Row, ScopeGroupDto> {
    return {
      entity: "ScopeGroup",
      entityType: "scopeGroup",
      auditPrefix: "scope-group",
      domainOwnedStatus: false,
      hardDeletePermission: "scope-groups:hard-delete",
      archiveRequiresZeroReferences: true,
      find: (tx, id) => this.repo.findScopeGroupById(tx, id, true),
      write: (tx: BusinessTx, id, patch) =>
        this.repo.updateScopeGroup(tx, id, patch).catch((error: unknown) => {
          if (isUniqueViolation(error)) {
            throw scopeGroupInvalidTransition(
              "ScopeGroup",
              "restore",
              "its name has been re-claimed by a live row",
            );
          }
          throw error;
        }),
      hardDelete: async (tx, id) => {
        await this.repo.deleteScopeGroup(tx, id);
      },
      // Hard-delete gate: live grants AND the group's own member rows
      // (RESTRICT backstops both; the report names what holds it).
      references: async (tx, id) => {
        const refs: { entity: string; count: number }[] = [];
        const n = await this.repo.countUserRolesScopedToScopeGroup(tx, id);
        if (n > 0) refs.push({ entity: "userRole", count: n });
        const m = await this.repo.countScopeGroupMembers(tx, id);
        if (m > 0) refs.push({ entity: "scopeGroupMember", count: m });
        return refs;
      },
      // Archive gate: only a live grant binding blocks — members are
      // the group's own content (archived groups keep their shape for
      // restore).
      archiveReferences: async (tx, id) => {
        const n = await this.repo.countUserRolesScopedToScopeGroup(tx, id);
        return n > 0 ? [{ entity: "userRole", count: n }] : [];
      },
      toDto,
      errors: {
        notFound: scopeGroupNotFound,
        invalidTransition: scopeGroupInvalidTransition,
        purgeReasonRequired: scopeGroupPurgeReasonRequired,
        referenced: scopeGroupReferenced,
      },
    };
  }

  async archive(id: string, actor: AuthPrincipal, meta: ScopeGroupRequestMeta) {
    return visibilityArchive(this.visibilityEnv(), this.ops(), id, actor, meta);
  }

  async restore(id: string, actor: AuthPrincipal, meta: ScopeGroupRequestMeta) {
    const r = await visibilityRestoreRows(
      this.visibilityEnv(),
      this.ops(),
      [id],
      true,
      actor,
      meta,
    );
    return { item: r.items[0]! };
  }

  async purge(
    id: string,
    body: PurgeBody,
    actor: AuthPrincipal,
    meta: ScopeGroupRequestMeta,
  ) {
    return visibilityPurge(
      this.visibilityEnv(),
      this.ops(),
      id,
      body.reason,
      actor,
      meta,
    );
  }

  async unpurge(id: string, actor: AuthPrincipal, meta: ScopeGroupRequestMeta) {
    return visibilityUnpurge(this.visibilityEnv(), this.ops(), id, actor, meta);
  }

  async hardDelete(
    id: string,
    actor: AuthPrincipal,
    meta: ScopeGroupRequestMeta,
  ) {
    return visibilityHardDelete(
      this.visibilityEnv(),
      this.ops(),
      id,
      actor,
      meta,
    );
  }
}
