import { Inject, Injectable } from "@nestjs/common";

import {
  countScopeGroupMembers,
  countScopeGroupMembersByDepartment,
  countScopeGroupMembersByLocation,
  countUserRolesScopedToScopeGroup,
  deleteScopeGroup,
  deleteScopeGroupMember,
  findLiveScopeGroupByNormalized,
  findScopeGroupById,
  findScopeGroupMemberById,
  insertScopeGroup,
  insertScopeGroupMember,
  listScopeGroupMemberBounds,
  listScopeGroupMembers,
  listScopeGroups,
  updateScopeGroup,
  type BusinessTx,
  type InsertScopeGroupInput,
  type InsertScopeGroupMemberInput,
  type ScopeGroupMemberRow,
  type ScopeGroupRow,
  type UpdateScopeGroupPatch,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/**
 * Persistence seam for the named scope collections (`03` §3's
 * `scope_group_id`, employee-core §8). Same shape as
 * `CatalogRepository` — `platform/` + `shared/auth` never touch
 * `@myofficehrm/db-business` directly.
 */
@Injectable()
export class ScopeGroupRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  /** ONE tenant-scoped transaction — the caller's unit of work. */
  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.executor.withTenant(this.tenantId(), fn);
  }

  listScopeGroups(tx: BusinessTx) {
    return listScopeGroups(tx);
  }
  findScopeGroupById(tx: BusinessTx, id: string, forUpdate = false) {
    return findScopeGroupById(tx, id, forUpdate);
  }
  findLiveScopeGroupByNormalized(tx: BusinessTx, nameNormalized: string) {
    return findLiveScopeGroupByNormalized(tx, nameNormalized);
  }
  insertScopeGroup(tx: BusinessTx, input: InsertScopeGroupInput) {
    return insertScopeGroup(tx, this.tenantId(), input);
  }
  updateScopeGroup(tx: BusinessTx, id: string, patch: UpdateScopeGroupPatch) {
    return updateScopeGroup(tx, id, patch);
  }
  deleteScopeGroup(tx: BusinessTx, id: string) {
    return deleteScopeGroup(tx, id);
  }

  listScopeGroupMemberBounds(tx: BusinessTx, scopeGroupId: string) {
    return listScopeGroupMemberBounds(tx, scopeGroupId);
  }
  listScopeGroupMembers(tx: BusinessTx, scopeGroupId: string) {
    return listScopeGroupMembers(tx, scopeGroupId);
  }
  findScopeGroupMemberById(tx: BusinessTx, id: string) {
    return findScopeGroupMemberById(tx, id);
  }
  insertScopeGroupMember(tx: BusinessTx, input: InsertScopeGroupMemberInput) {
    return insertScopeGroupMember(tx, this.tenantId(), input);
  }
  deleteScopeGroupMember(tx: BusinessTx, id: string) {
    return deleteScopeGroupMember(tx, id);
  }

  countUserRolesScopedToScopeGroup(tx: BusinessTx, scopeGroupId: string) {
    return countUserRolesScopedToScopeGroup(tx, scopeGroupId);
  }
  countScopeGroupMembers(tx: BusinessTx, scopeGroupId: string) {
    return countScopeGroupMembers(tx, scopeGroupId);
  }
  countScopeGroupMembersByDepartment(tx: BusinessTx, departmentId: string) {
    return countScopeGroupMembersByDepartment(tx, departmentId);
  }
  countScopeGroupMembersByLocation(tx: BusinessTx, locationId: string) {
    return countScopeGroupMembersByLocation(tx, locationId);
  }
}

export {
  type ScopeGroupMemberRow,
  type ScopeGroupRow,
  type UpdateScopeGroupPatch,
};
