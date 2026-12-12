import { Inject, Injectable } from "@nestjs/common";

import {
  acquireReportExportQueueLock,
  cancelReportExecution,
  claimReportExecution,
  clearReportExecutionArtifact,
  completeReportExecution,
  countReportExecutionsByDefinitionIds,
  deleteReportArtifactFile,
  deleteReportDefinition,
  executeReportQuery,
  failReportExecution,
  findReportDefinitionById,
  findReportDefinitionByIdempotencyKey,
  findReportDefinitionByKey,
  findReportExecutionByFileObject,
  findReportExecutionById,
  findReportExecutionByIdempotencyKey,
  insertReportDefinition,
  insertReportExecution,
  listExpiredReportArtifacts,
  listQueuedReportExecutions,
  listReportDefinitions,
  listReportDefinitionsByKey,
  rependNextQueuedReportExportJob,
  updateReportDefinition,
  type BusinessTx,
  type ReportQueryInput,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

@Injectable()
export class ReportRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}
  private tenantId() {
    return this.context.require().tenantId;
  }
  withTx<T>(fn: (tx: BusinessTx) => Promise<T>) {
    return this.executor.withTenant(this.tenantId(), fn);
  }
  withTenantTx<T>(tenantId: string, fn: (tx: BusinessTx) => Promise<T>) {
    return this.executor.withTenant(tenantId, fn);
  }
  executeQuery(tx: BusinessTx, input: ReportQueryInput) {
    return executeReportQuery(tx, input);
  }
  findDefinition(tx: BusinessTx, id: string, forUpdate = false) {
    return findReportDefinitionById(tx, id, forUpdate);
  }
  insertExecution(
    tx: BusinessTx,
    input: Parameters<typeof insertReportExecution>[2],
  ) {
    return insertReportExecution(tx, this.tenantId(), input);
  }
  findExecution(tx: BusinessTx, id: string, forUpdate = false) {
    return findReportExecutionById(tx, id, forUpdate);
  }
  findExecutionByIdempotencyKey(tx: BusinessTx, key: string) {
    return findReportExecutionByIdempotencyKey(tx, key);
  }
  listQueuedExecutions(tx: BusinessTx, limit?: number) {
    return listQueuedReportExecutions(tx, limit);
  }
  acquireExportQueueLock(tx: BusinessTx, tenantId: string) {
    return acquireReportExportQueueLock(tx, tenantId);
  }
  claimExecution(tx: BusinessTx, id: string, at: Date, tenantId: string) {
    return claimReportExecution(tx, id, at, tenantId);
  }
  rependNextQueuedExportJob(tx: BusinessTx) {
    return rependNextQueuedReportExportJob(tx);
  }
  cancelExecution(tx: BusinessTx, id: string, at: Date, actorId?: string) {
    return cancelReportExecution(tx, id, at, actorId);
  }
  completeExecution(
    tx: BusinessTx,
    id: string,
    patch: Parameters<typeof completeReportExecution>[2],
  ) {
    return completeReportExecution(tx, id, patch);
  }
  failExecution(
    tx: BusinessTx,
    id: string,
    patch: Parameters<typeof failReportExecution>[2],
  ) {
    return failReportExecution(tx, id, patch);
  }
  listExpiredArtifacts(tx: BusinessTx, before: Date) {
    return listExpiredReportArtifacts(tx, before);
  }
  clearArtifact(tx: BusinessTx, id: string, at: Date) {
    return clearReportExecutionArtifact(tx, id, at);
  }
  deleteArtifactFile(tx: BusinessTx, fileObjectId: string) {
    return deleteReportArtifactFile(tx, fileObjectId);
  }
  insertDefinition(
    tx: BusinessTx,
    input: Parameters<typeof insertReportDefinition>[2],
  ) {
    return insertReportDefinition(tx, this.tenantId(), input);
  }
  listDefinitions(tx: BusinessTx) {
    return listReportDefinitions(tx);
  }
  listDefinitionsByKey(tx: BusinessTx, key: string, forUpdate = false) {
    return listReportDefinitionsByKey(tx, key, forUpdate);
  }
  findDefinitionByKey(tx: BusinessTx, key: string, forUpdate = false) {
    return findReportDefinitionByKey(tx, key, forUpdate);
  }
  findDefinitionByIdempotencyKey(tx: BusinessTx, key: string) {
    return findReportDefinitionByIdempotencyKey(tx, key);
  }
  updateDefinition(
    tx: BusinessTx,
    id: string,
    patch: Parameters<typeof updateReportDefinition>[2],
    expectedStatus?: string,
  ) {
    return updateReportDefinition(tx, id, patch, expectedStatus);
  }
  deleteDefinition(tx: BusinessTx, id: string) {
    return deleteReportDefinition(tx, id);
  }
  countExecutionsByDefinitionIds(tx: BusinessTx, ids: readonly string[]) {
    return countReportExecutionsByDefinitionIds(tx, ids);
  }
  findExecutionByFileObject(tx: BusinessTx, fileObjectId: string) {
    return findReportExecutionByFileObject(tx, fileObjectId);
  }
}
