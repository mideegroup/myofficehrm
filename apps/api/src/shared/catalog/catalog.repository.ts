import { Inject, Injectable } from "@nestjs/common";

import {
  countEmployeeQualificationsByType,
  countEmployeeSkillsBySkill,
  countQualificationTypeAliases,
  countSkillAliases,
  deleteQualificationType,
  deleteSkill,
  findArchivedMergedQualificationTypeByNormalized,
  findArchivedMergedSkillByNormalized,
  findLiveQualificationTypeByNormalized,
  findLiveSkillByNormalized,
  findQualificationTypeById,
  findSkillById,
  insertQualificationType,
  insertSkill,
  listQualificationTypes,
  listSkills,
  repointEmployeeQualifications,
  repointEmployeeSkills,
  repointQualificationTypeAliases,
  repointSkillAliases,
  updateQualificationType,
  updateSkill,
  type BusinessTx,
  type InsertQualificationTypeInput,
  type InsertSkillInput,
  type QualificationTypeRow,
  type SkillRow,
  type UpdateQualificationTypePatch,
  type UpdateSkillPatch,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/**
 * Persistence seam for the §6 tenant catalogs (P2-T8 retrofit) —
 * `skills` + `qualification_types`. Two CONCRETE catalogs, never a
 * polymorphic table; the reuse-on-write helper
 * (`catalog-resolve.ts`) parameterizes them through {@link CatalogOps}
 * so the write-path logic is written once. Same shape as
 * `EmployeeRepository` — `hrm/` never touches `@myofficehrm/db-business`.
 */
@Injectable()
export class CatalogRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  /** ONE tenant-scoped transaction — the service's unit of work. */
  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.executor.withTenant(this.tenantId(), fn);
  }

  // ── Skills ────────────────────────────────────────────────────────

  listSkills(tx: BusinessTx) {
    return listSkills(tx);
  }
  findSkillById(tx: BusinessTx, id: string, forUpdate = false) {
    return findSkillById(tx, id, forUpdate);
  }
  findLiveSkillByNormalized(tx: BusinessTx, nameNormalized: string) {
    return findLiveSkillByNormalized(tx, nameNormalized);
  }
  findArchivedMergedSkillByNormalized(tx: BusinessTx, nameNormalized: string) {
    return findArchivedMergedSkillByNormalized(tx, nameNormalized);
  }
  insertSkill(tx: BusinessTx, input: InsertSkillInput) {
    return insertSkill(tx, this.tenantId(), input);
  }
  updateSkill(tx: BusinessTx, id: string, patch: UpdateSkillPatch) {
    return updateSkill(tx, id, patch);
  }
  deleteSkill(tx: BusinessTx, id: string) {
    return deleteSkill(tx, id);
  }
  countEmployeeSkillsBySkill(tx: BusinessTx, skillId: string) {
    return countEmployeeSkillsBySkill(tx, skillId);
  }
  repointEmployeeSkills(
    tx: BusinessTx,
    fromId: string,
    toId: string,
    actorId?: string,
  ) {
    return repointEmployeeSkills(tx, fromId, toId, actorId);
  }
  repointSkillAliases(
    tx: BusinessTx,
    fromId: string,
    toId: string,
    actorId?: string,
  ) {
    return repointSkillAliases(tx, fromId, toId, actorId);
  }
  countSkillAliases(tx: BusinessTx, skillId: string) {
    return countSkillAliases(tx, skillId);
  }

  // ── Qualification types ───────────────────────────────────────────

  listQualificationTypes(tx: BusinessTx) {
    return listQualificationTypes(tx);
  }
  findQualificationTypeById(tx: BusinessTx, id: string, forUpdate = false) {
    return findQualificationTypeById(tx, id, forUpdate);
  }
  findLiveQualificationTypeByNormalized(
    tx: BusinessTx,
    nameNormalized: string,
  ) {
    return findLiveQualificationTypeByNormalized(tx, nameNormalized);
  }
  findArchivedMergedQualificationTypeByNormalized(
    tx: BusinessTx,
    nameNormalized: string,
  ) {
    return findArchivedMergedQualificationTypeByNormalized(tx, nameNormalized);
  }
  insertQualificationType(tx: BusinessTx, input: InsertQualificationTypeInput) {
    return insertQualificationType(tx, this.tenantId(), input);
  }
  updateQualificationType(
    tx: BusinessTx,
    id: string,
    patch: UpdateQualificationTypePatch,
  ) {
    return updateQualificationType(tx, id, patch);
  }
  deleteQualificationType(tx: BusinessTx, id: string) {
    return deleteQualificationType(tx, id);
  }
  countEmployeeQualificationsByType(tx: BusinessTx, typeId: string) {
    return countEmployeeQualificationsByType(tx, typeId);
  }
  repointEmployeeQualifications(
    tx: BusinessTx,
    fromId: string,
    toId: string,
    actorId?: string,
  ) {
    return repointEmployeeQualifications(tx, fromId, toId, actorId);
  }
  repointQualificationTypeAliases(
    tx: BusinessTx,
    fromId: string,
    toId: string,
    actorId?: string,
  ) {
    return repointQualificationTypeAliases(tx, fromId, toId, actorId);
  }
  countQualificationTypeAliases(tx: BusinessTx, typeId: string) {
    return countQualificationTypeAliases(tx, typeId);
  }
}

export {
  type QualificationTypeRow,
  type SkillRow,
  type UpdateQualificationTypePatch,
  type UpdateSkillPatch,
};
