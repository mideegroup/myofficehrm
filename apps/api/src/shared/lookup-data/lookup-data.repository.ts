import { Inject, Injectable } from "@nestjs/common";

import {
  countActiveLookupDataValues,
  countLookupDataValues,
  findLookupDataListByCode,
  findLookupDataListById,
  findLookupDataListByIdempotencyKey,
  findLookupDataListByNormalizedCode,
  findLookupDataValueById,
  findLookupDataValueByIdempotencyKey,
  findLookupDataValueByNormalizedLabel,
  findLookupDataValueWithListById,
  findLookupDataValuesWithListsByIds,
  findUserById,
  insertLookupDataList,
  insertLookupDataValue,
  isUniqueViolation,
  listActiveLookupDataValuesInPositionRangeForUpdate,
  listLookupDataLists,
  listLookupDataModules,
  listLookupDataValues,
  listSelectableLookupDataValues,
  lockLookupDataNamespaces,
  lookupDataLifecycleState,
  normalizeCatalogName,
  updateLookupDataListRecord,
  updateLookupDataValueRecord,
  type BusinessTx,
  type InsertLookupDataListInput,
  type InsertLookupDataValueInput,
  type LookupDataLifecycleState,
  type LookupDataListListQuery,
  type LookupDataListRow,
  type LookupDataValueListQuery,
  type LookupDataValueRow,
  type LookupDataValueWithList,
  type RowversionPrecondition,
  type UpdateLookupDataListPatch,
  type UpdateLookupDataValuePatch,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/**
 * Persistence seam for D27 Lookup Data. `platform/lookup-data` owns the
 * administration surface while `shared/lookup-data` owns validation and
 * resolution; neither crosses the `@myofficehrm/db-business` boundary
 * outside `shared/` (AGENTS.md).
 */
@Injectable()
export class LookupDataRepository {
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

  lifecycleState(row: { active: boolean; deletedAt: Date | null }) {
    return lookupDataLifecycleState(row);
  }

  /** The tenant-catalog normalization rule mirrored app-side. */
  normalizeCatalogName(value: string) {
    return normalizeCatalogName(value);
  }

  listLists(tx: BusinessTx, query: LookupDataListListQuery) {
    return listLookupDataLists(tx, query);
  }
  listModules(tx: BusinessTx) {
    return listLookupDataModules(tx);
  }
  listValues(tx: BusinessTx, query: LookupDataValueListQuery) {
    return listLookupDataValues(tx, query);
  }
  countValues(
    tx: BusinessTx,
    query: {
      listId: string;
      state?: LookupDataLifecycleState | undefined;
      search?: string | undefined;
    },
  ) {
    return countLookupDataValues(tx, query);
  }
  countActiveValues(tx: BusinessTx, listId: string) {
    return countActiveLookupDataValues(tx, listId);
  }
  listActiveValuesInPositionRangeForUpdate(
    tx: BusinessTx,
    listId: string,
    range: { min?: number | undefined; max?: number | undefined },
  ) {
    return listActiveLookupDataValuesInPositionRangeForUpdate(
      tx,
      listId,
      range,
    );
  }
  listSelectableValues(tx: BusinessTx, listId: string) {
    return listSelectableLookupDataValues(tx, listId);
  }

  findListById(tx: BusinessTx, id: string, forUpdate = false) {
    return findLookupDataListById(tx, id, forUpdate);
  }
  findListByCode(tx: BusinessTx, code: string, forUpdate = false) {
    return findLookupDataListByCode(tx, code, forUpdate);
  }
  findListByNormalizedCode(tx: BusinessTx, codeNormalized: string) {
    return findLookupDataListByNormalizedCode(tx, codeNormalized);
  }
  findListByIdempotencyKey(tx: BusinessTx, key: string) {
    return findLookupDataListByIdempotencyKey(tx, key);
  }

  findValueById(tx: BusinessTx, id: string, forUpdate = false) {
    return findLookupDataValueById(tx, id, forUpdate);
  }
  findValueByNormalizedLabel(
    tx: BusinessTx,
    listId: string,
    labelNormalized: string,
  ) {
    return findLookupDataValueByNormalizedLabel(tx, listId, labelNormalized);
  }
  findValueByIdempotencyKey(tx: BusinessTx, key: string) {
    return findLookupDataValueByIdempotencyKey(tx, key);
  }
  findValueWithListById(tx: BusinessTx, id: string) {
    return findLookupDataValueWithListById(tx, id);
  }
  findValuesWithListsByIds(tx: BusinessTx, ids: readonly string[]) {
    return findLookupDataValuesWithListsByIds(tx, ids);
  }

  lockNamespaces(tx: BusinessTx, names: readonly string[]) {
    return lockLookupDataNamespaces(tx, this.tenantId(), names);
  }

  insertList(tx: BusinessTx, input: InsertLookupDataListInput) {
    return insertLookupDataList(tx, this.tenantId(), input);
  }
  insertValue(tx: BusinessTx, input: InsertLookupDataValueInput) {
    return insertLookupDataValue(tx, this.tenantId(), input);
  }

  updateListRecord(
    tx: BusinessTx,
    id: string,
    patch: UpdateLookupDataListPatch,
    write: RowversionPrecondition & { actorId: string },
  ) {
    return updateLookupDataListRecord(tx, id, patch, write);
  }
  updateValueRecord(
    tx: BusinessTx,
    id: string,
    patch: UpdateLookupDataValuePatch,
    write: RowversionPrecondition & { actorId: string },
  ) {
    return updateLookupDataValueRecord(tx, id, patch, write);
  }

  /** Display-name resolution for §10.1's `updatedBy` projection. */
  findUserById(tx: BusinessTx, userId: string) {
    return findUserById(tx, userId);
  }
}

export {
  isUniqueViolation,
  lookupDataLifecycleState,
  type InsertLookupDataListInput,
  type InsertLookupDataValueInput,
  type LookupDataLifecycleState,
  type LookupDataListRow,
  type LookupDataValueRow,
  type LookupDataValueWithList,
  type UpdateLookupDataListPatch,
  type UpdateLookupDataValuePatch,
};
