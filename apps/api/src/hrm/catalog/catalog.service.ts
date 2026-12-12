import { Inject, Injectable } from "@nestjs/common";

import type { AuditEntryInput } from "../../shared/audit/audit-writer.js";
import { AuditWriter } from "../../shared/audit/audit-writer.js";
import { permissionDenied } from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import {
  qualificationTypeCandidate,
  rankCatalogSuggestions,
  skillCandidate,
  type CatalogSuggestion,
} from "../../shared/catalog/catalog-match.js";
import {
  CatalogRepository,
  type QualificationTypeRow,
  type SkillRow,
  type UpdateQualificationTypePatch,
  type UpdateSkillPatch,
} from "../../shared/catalog/catalog.repository.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";
import { isUniqueViolation } from "../../shared/org/org.repository.js";
import {
  visibilityArchive,
  visibilityHardDelete,
  visibilityPurge,
  visibilityRestoreRows,
  visibilityUnpurge,
  type VisibilityDescriptor,
  type VisibilityEnv,
} from "../../shared/lifecycle/visibility-ops.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import type { PurgeBody } from "./catalog.dto.js";
import {
  catalogInvalidTransition,
  catalogMergeTargetInvalid,
  catalogNotFound,
  catalogPurgeReasonRequired,
  catalogReferenced,
} from "./catalog.errors.js";

/**
 * The §6 tenant-catalog surface (P2-T8 retrofit) — `skills` +
 * `qualification-types` admin + picker surface:
 *
 *   GET …?q=   — the suggestion endpoint (auto-populate + did-you-mean
 *     + archived-merged redirect, ranked per the catalog pattern;
 *     `canCreateNew` drives the UI's "add anyway"). Read gate is an
 *     OR — `*:read` (the catalog keys) OR `employee:write` (the picker
 *     consumer's key — a caller writing an employee's rows needs
 *     suggestions without holding catalog admin keys).
 *   POST …/:id/merge {toId} — repoint refs → tombstone → archive, one
 *     tx (the order is load-bearing: RESTRICT fails loudly on any
 *     other). Merge-into-archived is FORBIDDEN — the redirect pointer
 *     resolves one hop, never a chain. Skills dedupe collisions in-tx;
 *     qualifications are collision-free by design.
 *   POST …/:id/promote|demote — `is_default` is suggestion visibility
 *     ONLY; flipping it touches nothing else.
 *   Lifecycle — §10's reference profile on dedicated `skills:*` /
 *     `qualification-types:*` keys; archive is reference-gated
 *     (merge-first), not history-preserving.
 */
export interface SkillDto {
  id: string;
  name: string;
  category: string | null;
  isDefault: boolean;
  mergedSkillId: string | null;
  active: boolean;
  deletedAt: string | null;
  purgedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface QualificationTypeDto {
  id: string;
  name: string;
  isDefault: boolean;
  mergedTypeId: string | null;
  active: boolean;
  deletedAt: string | null;
  purgedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface CatalogSuggestionDto {
  items: CatalogSuggestion[];
  canCreateNew: boolean;
}

export interface CatalogRequestMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

const toSkillDto = (r: SkillRow): SkillDto => ({
  id: r.id,
  name: r.name,
  category: r.category,
  isDefault: r.isDefault,
  mergedSkillId: r.mergedSkillId,
  active: r.active,
  deletedAt: r.deletedAt?.toISOString() ?? null,
  purgedAt: r.purgedAt?.toISOString() ?? null,
  createdBy: r.createdBy,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});
const toQualificationTypeDto = (
  r: QualificationTypeRow,
): QualificationTypeDto => ({
  id: r.id,
  name: r.name,
  isDefault: r.isDefault,
  mergedTypeId: r.mergedTypeId,
  active: r.active,
  deletedAt: r.deletedAt?.toISOString() ?? null,
  purgedAt: r.purgedAt?.toISOString() ?? null,
  createdBy: r.createdBy,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

@Injectable()
export class CatalogService {
  constructor(
    @Inject(CatalogRepository) private readonly repo: CatalogRepository,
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
    meta: CatalogRequestMeta,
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

  /** The suggestion-endpoint OR-gate: catalog read key OR the picker
   *  consumer's employee write key. */
  private assertSuggestRead(actor: AuthPrincipal, readKey: string): void {
    if (
      !actor.permissions.has(readKey) &&
      !actor.permissions.has("employee:write")
    ) {
      throw permissionDenied([readKey]);
    }
  }

  // ── Skills ────────────────────────────────────────────────────────

  async suggestSkills(
    q: string | undefined,
    actor: AuthPrincipal,
  ): Promise<CatalogSuggestionDto> {
    this.assertSuggestRead(actor, "skills:read");
    return this.repo.withTx(async (tx) => {
      const rows = (await this.repo.listSkills(tx)).map(skillCandidate);
      const { suggestions, canCreateNew } = rankCatalogSuggestions(
        q ?? "",
        rows,
      );
      return { items: suggestions, canCreateNew };
    });
  }

  async getSkill(id: string, actor: AuthPrincipal) {
    this.assertSuggestRead(actor, "skills:read");
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.findSkillById(tx, id);
      if (row === undefined) throw catalogNotFound("Skill");
      return { item: toSkillDto(row) };
    });
  }

  async mergeSkill(
    id: string,
    toId: string,
    actor: AuthPrincipal,
    meta: CatalogRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const [from, to] = await Promise.all([
        this.repo.findSkillById(tx, id, true),
        this.repo.findSkillById(tx, toId, true),
      ]);
      if (from === undefined || to === undefined) {
        throw catalogNotFound("Skill");
      }
      if (from.id === to.id) throw catalogMergeTargetInvalid("Skill", "self");
      if (from.deletedAt !== null) {
        throw catalogInvalidTransition("Skill", "merge", "archived");
      }
      if (to.deletedAt !== null) {
        // Merge-into-archived FORBIDDEN — purged rows land here too
        // (purge implies archived); the pointer resolves one hop only.
        throw catalogMergeTargetInvalid("Skill", "archived");
      }
      // Fixed order — repoint (with in-tx dedupe) → repoint inbound
      // aliases → tombstone → archive. Rows that merged INTO the source
      // must point at the new target BEFORE the source archives: a
      // pointer left on an archived intermediate strands — the one-hop
      // redirect rejects it and the name silently re-creates.
      const repointed = await this.repo.repointEmployeeSkills(
        tx,
        from.id,
        to.id,
        actor.userId,
      );
      const aliasesRepointed = await this.repo.repointSkillAliases(
        tx,
        from.id,
        to.id,
        actor.userId,
      );
      const row = await this.repo.updateSkill(tx, from.id, {
        mergedSkillId: to.id,
        deletedAt: new Date(),
        deletedBy: actor.userId,
        active: false,
        updatedBy: actor.userId,
      });
      if (row === undefined) throw catalogNotFound("Skill");
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry("skill.merged", "skill", from.id, actor, meta, {
          newValues: {
            from: from.id,
            to: to.id,
            rows_repointed: repointed.repointed + repointed.deduped,
            aliases_repointed: aliasesRepointed,
          },
        }),
      );
      return { item: toSkillDto(row) };
    });
  }

  async promoteSkill(
    id: string,
    actor: AuthPrincipal,
    meta: CatalogRequestMeta,
  ) {
    return this.setSkillDefault(id, true, actor, meta);
  }

  async demoteSkill(
    id: string,
    actor: AuthPrincipal,
    meta: CatalogRequestMeta,
  ) {
    return this.setSkillDefault(id, false, actor, meta);
  }

  private async setSkillDefault(
    id: string,
    isDefault: boolean,
    actor: AuthPrincipal,
    meta: CatalogRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findSkillById(tx, id, true);
      if (existing === undefined) throw catalogNotFound("Skill");
      if (existing.deletedAt !== null) {
        throw catalogInvalidTransition(
          "Skill",
          isDefault ? "promote" : "demote",
          "archived",
        );
      }
      const row = await this.repo.updateSkill(tx, id, {
        isDefault,
        updatedBy: actor.userId,
      });
      if (row === undefined) throw catalogNotFound("Skill");
      if (row.isDefault !== existing.isDefault) {
        await this.audit.append(
          tx,
          tenantId,
          this.auditEntry(
            isDefault ? "skill.promoted" : "skill.demoted",
            "skill",
            id,
            actor,
            meta,
            { changedFields: ["isDefault"], newValues: { isDefault } },
          ),
        );
      }
      return { item: toSkillDto(row) };
    });
  }

  // ── Qualification types ───────────────────────────────────────────

  async suggestQualificationTypes(
    q: string | undefined,
    actor: AuthPrincipal,
  ): Promise<CatalogSuggestionDto> {
    this.assertSuggestRead(actor, "qualification-types:read");
    return this.repo.withTx(async (tx) => {
      const rows = (await this.repo.listQualificationTypes(tx)).map(
        qualificationTypeCandidate,
      );
      const { suggestions, canCreateNew } = rankCatalogSuggestions(
        q ?? "",
        rows,
      );
      return { items: suggestions, canCreateNew };
    });
  }

  async getQualificationType(id: string, actor: AuthPrincipal) {
    this.assertSuggestRead(actor, "qualification-types:read");
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.findQualificationTypeById(tx, id);
      if (row === undefined) throw catalogNotFound("QualificationType");
      return { item: toQualificationTypeDto(row) };
    });
  }

  async mergeQualificationType(
    id: string,
    toId: string,
    actor: AuthPrincipal,
    meta: CatalogRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const [from, to] = await Promise.all([
        this.repo.findQualificationTypeById(tx, id, true),
        this.repo.findQualificationTypeById(tx, toId, true),
      ]);
      if (from === undefined || to === undefined) {
        throw catalogNotFound("QualificationType");
      }
      if (from.id === to.id) {
        throw catalogMergeTargetInvalid("QualificationType", "self");
      }
      if (from.deletedAt !== null) {
        throw catalogInvalidTransition(
          "QualificationType",
          "merge",
          "archived",
        );
      }
      if (to.deletedAt !== null) {
        throw catalogMergeTargetInvalid("QualificationType", "archived");
      }
      // Collision-free repoint (no dedupe unique — two same-type quals
      // legitimately coexist) → inbound-alias repoint → tombstone →
      // archive, one tx. The alias repoint is the same merge-chain rule
      // as skills: tombstones aimed at the source must follow it to the
      // new target or their one-hop redirect strands.
      const repointed = await this.repo.repointEmployeeQualifications(
        tx,
        from.id,
        to.id,
        actor.userId,
      );
      const aliasesRepointed = await this.repo.repointQualificationTypeAliases(
        tx,
        from.id,
        to.id,
        actor.userId,
      );
      const row = await this.repo.updateQualificationType(tx, from.id, {
        mergedTypeId: to.id,
        deletedAt: new Date(),
        deletedBy: actor.userId,
        active: false,
        updatedBy: actor.userId,
      });
      if (row === undefined) throw catalogNotFound("QualificationType");
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "qualification-type.merged",
          "qualificationType",
          from.id,
          actor,
          meta,
          {
            newValues: {
              from: from.id,
              to: to.id,
              rows_repointed: repointed,
              aliases_repointed: aliasesRepointed,
            },
          },
        ),
      );
      return { item: toQualificationTypeDto(row) };
    });
  }

  async promoteQualificationType(
    id: string,
    actor: AuthPrincipal,
    meta: CatalogRequestMeta,
  ) {
    return this.setQualificationTypeDefault(id, true, actor, meta);
  }

  async demoteQualificationType(
    id: string,
    actor: AuthPrincipal,
    meta: CatalogRequestMeta,
  ) {
    return this.setQualificationTypeDefault(id, false, actor, meta);
  }

  private async setQualificationTypeDefault(
    id: string,
    isDefault: boolean,
    actor: AuthPrincipal,
    meta: CatalogRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findQualificationTypeById(tx, id, true);
      if (existing === undefined) throw catalogNotFound("QualificationType");
      if (existing.deletedAt !== null) {
        throw catalogInvalidTransition(
          "QualificationType",
          isDefault ? "promote" : "demote",
          "archived",
        );
      }
      const row = await this.repo.updateQualificationType(tx, id, {
        isDefault,
        updatedBy: actor.userId,
      });
      if (row === undefined) throw catalogNotFound("QualificationType");
      if (row.isDefault !== existing.isDefault) {
        await this.audit.append(
          tx,
          tenantId,
          this.auditEntry(
            isDefault
              ? "qualification-type.promoted"
              : "qualification-type.demoted",
            "qualificationType",
            id,
            actor,
            meta,
            { changedFields: ["isDefault"], newValues: { isDefault } },
          ),
        );
      }
      return { item: toQualificationTypeDto(row) };
    });
  }

  // ── §10 lifecycle — reference profile, archive reference-gated ────

  private visibilityEnv(): VisibilityEnv {
    return {
      audit: this.audit,
      tenantId: this.tenantId(),
      withTx: (fn) => this.repo.withTx(fn),
      auditEntry: (a, t, e, actor, meta, extra) =>
        this.auditEntry(a, t, e, actor, meta, extra),
    };
  }

  /**
   * The catalog restore rule: `UNIQUE (tenant, name_normalized) WHERE
   * deleted_at IS NULL` is live-only, so restoring a row whose name a
   * NEW live row has re-claimed fires the partial unique — surfaced
   * here as the domain 409 (never a raw 23505).
   */
  private writeTranslatingReclaim<Row, Patch extends object>(
    entity: string,
    update: (
      tx: BusinessTx,
      id: string,
      patch: Patch,
    ) => Promise<Row | undefined>,
  ) {
    return (tx: BusinessTx, id: string, patch: Patch) =>
      update(tx, id, patch).catch((error: unknown) => {
        if (isUniqueViolation(error)) {
          throw catalogInvalidTransition(
            entity,
            "restore",
            "its name has been re-claimed by a live row",
          );
        }
        throw error;
      });
  }

  private skillOps(): VisibilityDescriptor<SkillRow, SkillDto> {
    return {
      entity: "Skill",
      entityType: "skill",
      auditPrefix: "skill",
      domainOwnedStatus: false,
      hardDeletePermission: "skills:hard-delete",
      archiveRequiresZeroReferences: true,
      // Declared for the restore audit — `write` below is what clears
      // the pointer on `deletedAt === null`; the field name is the
      // audit-visible fact of the removed redirect.
      restoreClearFields: ["mergedSkillId"],
      find: (tx, id) => this.repo.findSkillById(tx, id, true),
      write: this.writeTranslatingReclaim(
        "Skill",
        (tx, id, patch: UpdateSkillPatch) =>
          this.repo.updateSkill(tx, id, {
            ...patch,
            // Restore revives a tombstone as LIVE — and a live row
            // never carries a merge pointer (`merged_*_id` IS the
            // alias marker): leaving it would let the revived row
            // count as its own inbound alias (blocking archive and
            // hard-delete) and self-reference on a reverse merge.
            // The engine sends `deletedAt: null` on restore alone —
            // purge and unpurge never reach this branch.
            ...(patch.deletedAt === null ? { mergedSkillId: null } : {}),
          }),
      ),
      hardDelete: async (tx, id) => {
        await this.repo.deleteSkill(tx, id);
      },
      // Inbound merge aliases are references too — an aliased merge
      // TARGET must merge-first (the merge repoints its tombstones) or
      // every alias strands on an archived/deleted intermediate: the
      // one-hop redirect rejects it and the name silently re-creates.
      references: async (tx, id) => {
        const [employeeRefs, aliasRefs] = await Promise.all([
          this.repo.countEmployeeSkillsBySkill(tx, id),
          this.repo.countSkillAliases(tx, id),
        ]);
        return [
          ...(employeeRefs > 0
            ? [{ entity: "employeeSkill", count: employeeRefs }]
            : []),
          ...(aliasRefs > 0
            ? [{ entity: "skillAlias", count: aliasRefs }]
            : []),
        ];
      },
      toDto: toSkillDto,
      errors: {
        notFound: catalogNotFound,
        invalidTransition: catalogInvalidTransition,
        purgeReasonRequired: catalogPurgeReasonRequired,
        referenced: catalogReferenced,
      },
    };
  }

  private qualificationTypeOps(): VisibilityDescriptor<
    QualificationTypeRow,
    QualificationTypeDto
  > {
    return {
      entity: "QualificationType",
      entityType: "qualificationType",
      auditPrefix: "qualification-type",
      domainOwnedStatus: false,
      hardDeletePermission: "qualification-types:hard-delete",
      archiveRequiresZeroReferences: true,
      restoreClearFields: ["mergedTypeId"],
      find: (tx, id) => this.repo.findQualificationTypeById(tx, id, true),
      write: this.writeTranslatingReclaim(
        "QualificationType",
        (tx, id, patch: UpdateQualificationTypePatch) =>
          this.repo.updateQualificationType(tx, id, {
            ...patch,
            // Same rule as skills — restore revives a live row; a live
            // row never carries a merge pointer (see skillOps.write).
            ...(patch.deletedAt === null ? { mergedTypeId: null } : {}),
          }),
      ),
      hardDelete: async (tx, id) => {
        await this.repo.deleteQualificationType(tx, id);
      },
      references: async (tx, id) => {
        const [employeeRefs, aliasRefs] = await Promise.all([
          this.repo.countEmployeeQualificationsByType(tx, id),
          this.repo.countQualificationTypeAliases(tx, id),
        ]);
        return [
          ...(employeeRefs > 0
            ? [{ entity: "employeeQualification", count: employeeRefs }]
            : []),
          ...(aliasRefs > 0
            ? [{ entity: "qualificationTypeAlias", count: aliasRefs }]
            : []),
        ];
      },
      toDto: toQualificationTypeDto,
      errors: {
        notFound: catalogNotFound,
        invalidTransition: catalogInvalidTransition,
        purgeReasonRequired: catalogPurgeReasonRequired,
        referenced: catalogReferenced,
      },
    };
  }

  // ── Lifecycle verbs (catalog: "skills" | "qualification-types") ───

  async archive(
    catalog: "skills" | "qualification-types",
    id: string,
    actor: AuthPrincipal,
    meta: CatalogRequestMeta,
  ) {
    const env = this.visibilityEnv();
    return catalog === "skills"
      ? visibilityArchive(env, this.skillOps(), id, actor, meta)
      : visibilityArchive(env, this.qualificationTypeOps(), id, actor, meta);
  }

  async restore(
    catalog: "skills" | "qualification-types",
    id: string,
    actor: AuthPrincipal,
    meta: CatalogRequestMeta,
  ) {
    const env = this.visibilityEnv();
    const r =
      catalog === "skills"
        ? await visibilityRestoreRows(
            env,
            this.skillOps(),
            [id],
            true,
            actor,
            meta,
          )
        : await visibilityRestoreRows(
            env,
            this.qualificationTypeOps(),
            [id],
            true,
            actor,
            meta,
          );
    return { item: r.items[0]! };
  }

  async purge(
    catalog: "skills" | "qualification-types",
    id: string,
    body: PurgeBody,
    actor: AuthPrincipal,
    meta: CatalogRequestMeta,
  ) {
    const env = this.visibilityEnv();
    return catalog === "skills"
      ? visibilityPurge(env, this.skillOps(), id, body.reason, actor, meta)
      : visibilityPurge(
          env,
          this.qualificationTypeOps(),
          id,
          body.reason,
          actor,
          meta,
        );
  }

  async unpurge(
    catalog: "skills" | "qualification-types",
    id: string,
    actor: AuthPrincipal,
    meta: CatalogRequestMeta,
  ) {
    const env = this.visibilityEnv();
    return catalog === "skills"
      ? visibilityUnpurge(env, this.skillOps(), id, actor, meta)
      : visibilityUnpurge(env, this.qualificationTypeOps(), id, actor, meta);
  }

  async hardDelete(
    catalog: "skills" | "qualification-types",
    id: string,
    actor: AuthPrincipal,
    meta: CatalogRequestMeta,
  ) {
    const env = this.visibilityEnv();
    return catalog === "skills"
      ? visibilityHardDelete(env, this.skillOps(), id, actor, meta)
      : visibilityHardDelete(env, this.qualificationTypeOps(), id, actor, meta);
  }
}
