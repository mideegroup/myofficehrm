import {
  and,
  asc,
  count,
  eq,
  gt,
  isNotNull,
  isNull,
  sql,
  type SQL,
} from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import type { OrgView } from "./org-queries.js";
import type { DocumentType } from "./document-types.js";
import { employeeDocuments, fileObjects, outboxEvents } from "./schema.js";

/**
 * FileObject/EmployeeDocument query functions (spec 03 §8/§5 +
 * employee-core §5, P2-T7) — the `org-queries`/`employee-queries`
 * seam: the ONLY place drizzle operators are composed for the two
 * document tables. Repositories orchestrate them inside
 * `withTenant()`; every read/write is already RLS-scoped.
 *
 * `employee_documents` reads honor §10's lifecycle views via
 * `opts.view` — the visibility layer is identical on domain entities
 * (`deleted_at`/`purged_at`); the pipeline `status` lives on
 * `file_objects` and is never written by a visibility transition.
 */
export type FileObjectRow = typeof fileObjects.$inferSelect;
export type EmployeeDocumentRow = typeof employeeDocuments.$inferSelect;

export type FileObjectStatus =
  "uploaded" | "scanning" | "clean" | "quarantined";

function where(...clauses: (SQL | undefined)[]): SQL | undefined {
  const present = clauses.filter((c): c is SQL => c !== undefined);
  if (present.length === 0) return undefined;
  return and(...present);
}

function lifecycleFilter(view: OrgView | undefined): SQL | undefined {
  const v = view ?? "list";
  if (v === "archived") {
    return and(
      isNotNull(employeeDocuments.deletedAt),
      isNull(employeeDocuments.purgedAt),
    );
  }
  if (v === "purged") {
    return and(
      isNotNull(employeeDocuments.deletedAt),
      isNotNull(employeeDocuments.purgedAt),
    );
  }
  return isNull(employeeDocuments.deletedAt);
}

// ── FileObjects ────────────────────────────────────────────────────

export async function findFileObjectById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<FileObjectRow | undefined> {
  const q = tx
    .select()
    .from(fileObjects)
    .where(eq(fileObjects.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export interface InsertFileObjectInput {
  storageKey: string;
  bucket: string;
  originalName: string;
  mimeDeclared?: string | null | undefined;
  mimeDetected?: string | null | undefined;
  sizeBytes: number;
  status?: FileObjectStatus | undefined;
  uploadedBy?: string | null | undefined;

  createdBy?: string | null | undefined;
}

export async function insertFileObject(
  tx: BusinessTx,
  tenantId: string,
  input: InsertFileObjectInput,
): Promise<FileObjectRow> {
  const rows = await tx
    .insert(fileObjects)
    .values({
      tenantId,
      storageKey: input.storageKey,
      bucket: input.bucket,
      originalName: input.originalName,
      mimeDeclared: input.mimeDeclared ?? null,
      mimeDetected: input.mimeDetected ?? null,
      sizeBytes: input.sizeBytes,
      status: input.status ?? "uploaded",
      uploadedBy: input.uploadedBy ?? null,
      createdBy: input.createdBy ?? input.uploadedBy ?? null,
    })
    .returning();
  return rows[0]!;
}

export interface UpdateFileObjectPatch {
  mimeDetected?: string | null | undefined;
  status?: FileObjectStatus | undefined;
  quarantinedAt?: Date | null | undefined;

  updatedBy?: string | null | undefined;
}

export async function updateFileObject(
  tx: BusinessTx,
  id: string,
  patch: UpdateFileObjectPatch,
): Promise<FileObjectRow | undefined> {
  const rows = await tx
    .update(fileObjects)
    .set({
      ...patch,
      rowversion: sql`${fileObjects.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(fileObjects.id, id))
    .returning();
  return rows[0];
}

export async function deleteFileObject(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(fileObjects).where(eq(fileObjects.id, id));
}

// ── EmployeeDocuments ──────────────────────────────────────────────

export async function findEmployeeDocumentById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<EmployeeDocumentRow | undefined> {
  const q = tx
    .select()
    .from(employeeDocuments)
    .where(eq(employeeDocuments.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** The joined read shape — the document row carries the visibility
 *  half, its FileObject the pipeline half; every document read
 *  surface needs both (the serve gate reads `status`, the DTO reads
 *  `originalName`/`mimeDetected`/`sizeBytes`). */
export interface DocumentWithFile {
  document: EmployeeDocumentRow;
  file: FileObjectRow;
}

/** The composite join — both legs carry (tenant_id, id) PKs; RLS
 *  scopes the tenant leg, the id leg pins the 1:1 binding. */
const FILE_JOIN = and(
  eq(fileObjects.tenantId, employeeDocuments.tenantId),
  eq(fileObjects.id, employeeDocuments.fileObjectId),
);

export async function findEmployeeDocumentWithFile(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<DocumentWithFile | undefined> {
  const q = tx
    .select({ document: employeeDocuments, file: fileObjects })
    .from(employeeDocuments)
    .innerJoin(fileObjects, FILE_JOIN)
    .where(eq(employeeDocuments.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** The FileObject's owning document — the file-content route resolves
 *  the token's file id back to its (possibly archived) document so a
 *  signed URL dies with the visibility layer it was issued under. */
export async function findEmployeeDocumentByFile(
  tx: BusinessTx,
  fileObjectId: string,
): Promise<EmployeeDocumentRow | undefined> {
  const rows = await tx
    .select()
    .from(employeeDocuments)
    .where(eq(employeeDocuments.fileObjectId, fileObjectId))
    .limit(1);
  return rows[0];
}

export interface DocumentListOptions {
  cursor?: string | undefined;
  limit: number;
  /** §10's visibility view — defaults to "list". */
  view?: OrgView | undefined;
  documentType?: DocumentType | undefined;
  /** §8.3's self column — withhold sensitive rows IN the query. A
   *  post-limit filter would let a withheld row consume the lookahead
   *  and strand the next-page cursor. */
  excludeSensitive?: boolean | undefined;
}

export async function listEmployeeDocuments(
  tx: BusinessTx,
  employeeId: string,
  opts: DocumentListOptions,
): Promise<DocumentWithFile[]> {
  return tx
    .select({ document: employeeDocuments, file: fileObjects })
    .from(employeeDocuments)
    .innerJoin(fileObjects, FILE_JOIN)
    .where(
      where(
        eq(employeeDocuments.employeeId, employeeId),
        lifecycleFilter(opts.view),
        opts.documentType === undefined
          ? undefined
          : eq(employeeDocuments.documentType, opts.documentType),
        opts.excludeSensitive === true
          ? eq(employeeDocuments.sensitive, false)
          : undefined,
        opts.cursor === undefined
          ? undefined
          : gt(employeeDocuments.id, opts.cursor),
      ),
    )
    .orderBy(asc(employeeDocuments.id))
    .limit(opts.limit);
}

/** The live (non-archived, non-purged) doc set over an arbitrary
 *  employee — the fixture/visibility seams' variant of the list. */
export async function listLiveDocumentsForFile(
  tx: BusinessTx,
  fileObjectId: string,
): Promise<EmployeeDocumentRow[]> {
  return tx
    .select()
    .from(employeeDocuments)
    .where(
      and(
        eq(employeeDocuments.fileObjectId, fileObjectId),
        isNull(employeeDocuments.deletedAt),
      ),
    );
}

export interface InsertEmployeeDocumentInput {
  employeeId: string;
  fileObjectId: string;
  documentType: DocumentType;
  issuingCountry?: string | null | undefined;
  expiryDate?: string | null | undefined;
  sensitive?: boolean | undefined;
  createdBy?: string | null | undefined;
  /** `13` §5's Idempotency-Key — NULL when the request carried none;
   *  the partial unique index dedupes key-bearing creates. */
  idempotencyKey?: string | null | undefined;
}

export async function insertEmployeeDocument(
  tx: BusinessTx,
  tenantId: string,
  input: InsertEmployeeDocumentInput,
): Promise<EmployeeDocumentRow> {
  const rows = await tx
    .insert(employeeDocuments)
    .values({
      tenantId,
      employeeId: input.employeeId,
      fileObjectId: input.fileObjectId,
      documentType: input.documentType,
      issuingCountry: input.issuingCountry ?? null,
      expiryDate: input.expiryDate ?? null,
      sensitive: input.sensitive ?? false,
      createdBy: input.createdBy ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
    })
    .returning();
  return rows[0]!;
}

/** The idempotency replay lookup (P2-T11, `13` §5) — a double-
 *  submitted upload re-reads its first mint by key instead of
 *  creating a sibling. LIVE rows only: a key a tombstoned mint still
 *  claims (the unique doesn't release it) must never answer the
 *  replay — the service surfaces the consumed-key conflict instead. */
export async function findEmployeeDocumentByIdempotencyKey(
  tx: BusinessTx,
  idempotencyKey: string,
): Promise<EmployeeDocumentRow | undefined> {
  const rows = await tx
    .select()
    .from(employeeDocuments)
    .where(
      and(
        eq(employeeDocuments.idempotencyKey, idempotencyKey),
        isNull(employeeDocuments.deletedAt),
        isNull(employeeDocuments.purgedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

export interface UpdateEmployeeDocumentPatch {
  documentType?: DocumentType | undefined;
  issuingCountry?: string | null | undefined;
  expiryDate?: string | null | undefined;
  sensitive?: boolean | undefined;
  updatedAt?: Date | undefined;

  updatedBy?: string | null | undefined;
}

export async function updateEmployeeDocument(
  tx: BusinessTx,
  id: string,
  patch: UpdateEmployeeDocumentPatch,
): Promise<EmployeeDocumentRow | undefined> {
  const rows = await tx
    .update(employeeDocuments)
    .set({
      ...patch,
      rowversion: sql`${employeeDocuments.rowversion} + 1`,
      updatedAt: patch.updatedAt ?? new Date(),
    })
    .where(eq(employeeDocuments.id, id))
    .returning();
  return rows[0];
}

export interface EmployeeDocumentVisibilityPatch {
  deletedAt?: Date | null | undefined;
  purgedAt?: Date | null | undefined;
  deletedBy?: string | null | undefined;
  updatedBy?: string | null | undefined;
}

export async function updateEmployeeDocumentVisibility(
  tx: BusinessTx,
  id: string,
  patch: EmployeeDocumentVisibilityPatch,
): Promise<EmployeeDocumentRow | undefined> {
  const rows = await tx
    .update(employeeDocuments)
    .set({
      ...patch,
      rowversion: sql`${employeeDocuments.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(employeeDocuments.id, id))
    .returning();
  return rows[0];
}

export async function deleteEmployeeDocument(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(employeeDocuments).where(eq(employeeDocuments.id, id));
}

// ── Reference counts (§10 gates) ───────────────────────────────────

/** Inbound anchors on an Employee — documents RESTRICT its hard
 *  delete, same posture as employments/lifecycle_events. */
export async function countEmployeeDocumentsByEmployee(
  tx: BusinessTx,
  employeeId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(employeeDocuments)
    .where(eq(employeeDocuments.employeeId, employeeId));
  return rows[0]!.n;
}

// ── Fixture seam (integration specs only) ─────────────────────────

/** Deletes what app_runtime lawfully CAN of the CURRENT TENANT's
 *  document rows — spec teardown only (mirrors `purgeEmployeeData`). */
export async function purgeDocumentData(tx: BusinessTx): Promise<void> {
  await tx.delete(employeeDocuments);
  await tx.delete(fileObjects);
}

// ── P2-T9 sweep work sets ────────────────────────────────────────────

/** §5.2 — the `document.expiring` sweep's work set: live documents whose
 *  `expiryDate` lands inside a notice window [`earliest`, `latest`]
 *  (the handler supplies each configured lead day's window — documents
 *  expiring within the longest lead only get scanned once per sweep).
 *  `employee_qualifications.expiry_date` joins the sweep's scope at the
 *  handler level (spec: "expiring document" covers both surfaces). */
export async function listExpiringDocuments(
  tx: BusinessTx,
  fromDate: string,
  toDate: string,
): Promise<EmployeeDocumentRow[]> {
  return tx
    .select()
    .from(employeeDocuments)
    .where(
      and(
        isNull(employeeDocuments.deletedAt),
        isNull(employeeDocuments.purgedAt),
        isNotNull(employeeDocuments.expiryDate),
        sql`${employeeDocuments.expiryDate} >= ${fromDate}`,
        sql`${employeeDocuments.expiryDate} <= ${toDate}`,
      ),
    )
    .orderBy(asc(employeeDocuments.expiryDate));
}

/** Dedupe lookup for `document.expiring` emission — the outbox payload
 *  carries `documentId` + `leadDays`; a document re-enters a later
 *  sweep's longer window after its shorter-lead emit without re-firing
 *  (once per document per lead day — the emission is the notification
 *  trigger, re-emitting would double-notify). */
export async function listDocumentExpiringEmissions(
  tx: BusinessTx,
  documentIds: string[],
): Promise<{ documentId: string; leadDays: number }[]> {
  if (documentIds.length === 0) return [];
  const rows = await tx
    .select({ payload: outboxEvents.payload })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.type, "document.expiring"),
        sql`${outboxEvents.payload} ->> 'documentId' IN (${sql.join(
          documentIds.map((id) => sql`${id}`),
          sql`, `,
        )})`,
      ),
    );
  return rows.map((r) => {
    const p = r.payload as { documentId?: string; leadDays?: number };
    return {
      documentId: p.documentId ?? "",
      leadDays: p.leadDays ?? 0,
    };
  });
}

/** `07` §8 — quarantined FileObjects past the 30-day retention window.
 *  The ROW survives the purge for audit; this lists the OBJECTS whose
 *  storage bytes are due to hard-delete. */
export async function listQuarantinedFileObjects(
  tx: BusinessTx,
  quarantinedBefore: Date,
): Promise<FileObjectRow[]> {
  return tx
    .select()
    .from(fileObjects)
    .where(
      and(
        eq(fileObjects.status, "quarantined"),
        isNotNull(fileObjects.quarantinedAt),
        sql`${fileObjects.quarantinedAt} < ${quarantinedBefore}`,
      ),
    )
    .orderBy(asc(fileObjects.quarantinedAt));
}
