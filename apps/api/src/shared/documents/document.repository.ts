import { Inject, Injectable } from "@nestjs/common";

import {
  countEmployeeDocumentsByEmployee,
  countEmployeeQualificationsByFileObject,
  countPublishedThemeLogoReferences,
  deleteEmployeeDocument,
  deleteFileObject,
  findEmployeeDocumentByFile,
  findEmployeeDocumentById,
  findEmployeeDocumentByIdempotencyKey,
  findEmployeeDocumentWithFile,
  findFileObjectById,
  insertEmployeeDocument,
  insertFileObject,
  listDocumentExpiringEmissions,
  listEmployeeDocuments,
  listExpiringDocuments,
  listLiveDocumentsForFile,
  listQuarantinedFileObjects,
  purgeDocumentData,
  updateEmployeeDocument,
  updateEmployeeDocumentVisibility,
  updateFileObject,
  type BusinessTx,
  type DocumentListOptions,
  type EmployeeDocumentVisibilityPatch,
  type InsertEmployeeDocumentInput,
  type InsertFileObjectInput,
  type UpdateEmployeeDocumentPatch,
  type UpdateFileObjectPatch,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/**
 * Persistence seam for the documents surface (P2-T7, spec 03 §8/§5 +
 * employee-core §5) — the `shared/` half of the split, same shape as
 * `EmployeeRepository`: `hrm/` cannot import `@myofficehrm/
 * db-business`, so query orchestration sits beside the executor while
 * `hrm/documents/` carries policy — the type/size/MIME gates, the
 * scan state machine, the §10 visibility descriptor, DTO mapping.
 *
 * Every method is tx-parameterized and the service composes through
 * {@link withTx} — an upload's writes (FileObject + EmployeeDocument +
 * audit) are ONE atomic unit, same posture as the §3.2 four-write
 * spine.
 */
@Injectable()
export class DocumentRepository {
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

  // ── FileObjects ──────────────────────────────────────────────────

  findFileObjectById(tx: BusinessTx, id: string, forUpdate = false) {
    return findFileObjectById(tx, id, forUpdate);
  }
  insertFileObject(tx: BusinessTx, input: InsertFileObjectInput) {
    return insertFileObject(tx, this.tenantId(), input);
  }
  updateFileObject(tx: BusinessTx, id: string, patch: UpdateFileObjectPatch) {
    return updateFileObject(tx, id, patch);
  }
  deleteFileObject(tx: BusinessTx, id: string) {
    return deleteFileObject(tx, id);
  }
  listLiveDocumentsForFile(tx: BusinessTx, fileObjectId: string) {
    return listLiveDocumentsForFile(tx, fileObjectId);
  }

  // ── P2-T9 sweep work sets ──────────────────────────────────────────

  /** §5.2 — live documents whose expiry lands inside a notice window. */
  listExpiringDocuments(tx: BusinessTx, fromDate: string, toDate: string) {
    return listExpiringDocuments(tx, fromDate, toDate);
  }
  /** `document.expiring` dedupe — prior emissions' documentId+leadDays
   *  so a document fires once per lead day, never twice per window. */
  listDocumentExpiringEmissions(tx: BusinessTx, documentIds: string[]) {
    return listDocumentExpiringEmissions(tx, documentIds);
  }
  /** `07` §8 — quarantined FileObjects past the 30-day retention. */
  listQuarantinedFileObjects(tx: BusinessTx, quarantinedBefore: Date) {
    return listQuarantinedFileObjects(tx, quarantinedBefore);
  }

  // ── EmployeeDocuments ────────────────────────────────────────────

  findEmployeeDocumentById(tx: BusinessTx, id: string, forUpdate = false) {
    return findEmployeeDocumentById(tx, id, forUpdate);
  }
  /** Doc + its FileObject in one read — the serve-gate/DTO shape. */
  findEmployeeDocumentWithFile(tx: BusinessTx, id: string, forUpdate = false) {
    return findEmployeeDocumentWithFile(tx, id, forUpdate);
  }
  /** FileObject → its owning doc (the signed-fetch back-resolution). */
  findEmployeeDocumentByFile(tx: BusinessTx, fileObjectId: string) {
    return findEmployeeDocumentByFile(tx, fileObjectId);
  }
  /** `13` §5's idempotency replay — the first mint under this key. */
  findEmployeeDocumentByIdempotencyKey(tx: BusinessTx, idempotencyKey: string) {
    return findEmployeeDocumentByIdempotencyKey(tx, idempotencyKey);
  }
  listEmployeeDocuments(
    tx: BusinessTx,
    employeeId: string,
    opts: DocumentListOptions,
  ) {
    return listEmployeeDocuments(tx, employeeId, opts);
  }
  insertEmployeeDocument(tx: BusinessTx, input: InsertEmployeeDocumentInput) {
    return insertEmployeeDocument(tx, this.tenantId(), input);
  }
  updateEmployeeDocument(
    tx: BusinessTx,
    id: string,
    patch: UpdateEmployeeDocumentPatch,
  ) {
    return updateEmployeeDocument(tx, id, patch);
  }
  updateEmployeeDocumentVisibility(
    tx: BusinessTx,
    id: string,
    patch: EmployeeDocumentVisibilityPatch,
  ) {
    return updateEmployeeDocumentVisibility(tx, id, patch);
  }
  deleteEmployeeDocument(tx: BusinessTx, id: string) {
    return deleteEmployeeDocument(tx, id);
  }

  /** Inbound anchors on an Employee (the §10 hard-delete reference
   *  count — documents RESTRICT their employee's removal). */
  countEmployeeDocumentsByEmployee(tx: BusinessTx, employeeId: string) {
    return countEmployeeDocumentsByEmployee(tx, employeeId);
  }

  /** Inbound anchors on a FileObject — qualification attachments
   *  RESTRICT the file's removal (the doc hard-delete gate counts
   *  them as references on the owning document). */
  countEmployeeQualificationsByFileObject(
    tx: BusinessTx,
    fileObjectId: string,
  ) {
    return countEmployeeQualificationsByFileObject(tx, fileObjectId);
  }
  countPublishedThemeLogoReferences(tx: BusinessTx, fileObjectId: string) {
    return countPublishedThemeLogoReferences(tx, fileObjectId);
  }

  // ── Fixture seams (specs only — never wired to a route) ──────────

  /** Hard-deletes the tenant's document rows — DB-spec teardown only. */
  purgeDocumentData(tx: BusinessTx) {
    return purgeDocumentData(tx);
  }
}

/** The `documentType` vocabulary + row types — re-exported so `hrm/`
 *  consumes them through this seam (the element matrix bars domain
 *  buckets from `@myofficehrm/db-business`). */
export {
  DOCUMENT_TYPES,
  DOCUMENT_TYPE_KEYS,
  documentTypeDef,
  isDocumentType,
} from "@myofficehrm/db-business";
export type {
  DocumentListOptions,
  DocumentType,
  DocumentWithFile,
  EmployeeDocumentRow,
  FileObjectRow,
  FileObjectStatus,
  InsertEmployeeDocumentInput,
  UpdateEmployeeDocumentPatch,
} from "@myofficehrm/db-business";
