import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import {
  AvUnavailableError,
  type AvScanner,
  type ScanVerdict,
  type StorageProvider,
  type StorageRef,
} from "@myofficehrm/sdk";

import type { AuditEntryInput } from "../../shared/audit/audit-writer.js";
import { AuditWriter } from "../../shared/audit/audit-writer.js";
import { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";
import { permissionDenied } from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import {
  ScopeResolver,
  scopeCovers,
  scopeCoversAny,
  scopeGroupDownload,
  scopeGroupRead,
  type EmployeeScope,
} from "../../shared/auth/scope-resolver.js";
import type { Env } from "../../shared/config/env.schema.js";
import { AV_SCANNER } from "../../shared/documents/av-scanner.js";
import {
  DocumentRepository,
  documentTypeDef,
  type DocumentWithFile,
  type EmployeeDocumentRow,
  type FileObjectRow,
} from "../../shared/documents/document.repository.js";
import { FileObjectReferenceRegistry } from "../../shared/documents/file-object-references.js";
import {
  detectMime,
  evaluateUploadGate,
  parseAllowedMime,
} from "../../shared/documents/mime.js";
import { STORAGE_PROVIDER } from "../../shared/documents/storage-provider.js";
import type { StoredUpload } from "../../shared/documents/upload-storage.engine.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import { LeaveRepository } from "../../shared/leave/leave.repository.js";
import { REPORT_ARTIFACT_TTL_MS } from "../../shared/reporting/report.service.js";
import { ReportRepository } from "../../shared/reporting/report.repository.js";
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
  SEED_SYSADMIN_ROLE_KEY,
} from "../../shared/org/org.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import type {
  DocumentPatchBody,
  ListQuery,
  UploadFields,
} from "./document.dto.js";
import {
  documentIdempotencyConflict,
  documentInactiveReference,
  documentInvalidTransition,
  documentMimeMismatch,
  documentNotFound,
  documentPurgeReasonRequired,
  documentQuarantined,
  documentReferenced,
  documentScanning,
  documentTooLarge,
  documentTypeNotAllowed,
  documentTypeNotSubmittable,
  fileTokenInvalid,
} from "./document.errors.js";
import { employeeNotLinked } from "../employee/employee.errors.js";

/**
 * The documents surface (P2-T7 — spec `03` §5/§8/§9/§10 + employee-
 * core §5 + `07` §5/§8 + `02` §2). The service owns every spec
 * invariant the schema cannot:
 *
 *  • **The pipeline** (`uploaded → scanning → clean | quarantined`):
 *    the multer engine streams bytes under a GENERATED `storageKey`
 *    before this code runs; detection sniffs the stored object
 *    (`mimeDetected` — the client's `mimeDeclared` is untrusted input);
 *    the §5.1 gates (allowlist + detected-governs mismatch + size)
 *    reject BEFORE a row exists — a rejected upload leaves no rows and
 *    no bytes. A passing upload lands FileObject(`scanning`) +
 *    EmployeeDocument + `document.uploaded` audit in ONE tx, then the
 *    AV scan runs post-commit and writes the verdict in a second tx.
 *
 *  • **The fail-queued posture** (`07` §5's mandatory AV, recorded):
 *    an unreachable/ERRORing scanner throws `AvUnavailableError` →
 *    the FileObject STAYS `scanning` — never `clean`, never served.
 *    Issuance re-drives the scan lazily; a file only escapes the queue
 *    on a real verdict.
 *
 *  • **The clean-only gate** (`03` §8 — THE defect this card exists to
 *    prevent): bytes serve ONLY from `status='clean'`, checked at BOTH
 *    halves of the signed path — mint (issuance refuses quarantined
 *    403 / scanning 409) AND fetch (the token does not resurrect a
 *    no-longer-clean file). Visibility rides first: an archived/purged
 *    EmployeeDocument never issues and never serves.
 *
 *  • **Download audit** (`03` §9 / `07` §5): `documents:download`
 *    issuance writes `document.download.issued` — the audit lands at
 *    MINT, so replay inside the short TTL is by design. Sensitive-doc
 *    reads by non-owners audit too (§8.2).
 *
 *  • **Visibility lifecycle** (`03` §10 two-layer): EmployeeDocument
 *    rides the shared engine's DOMAIN profile — archive/purge/restore
 *    write `deletedAt`/`purgedAt` only, never the FileObject's pipeline
 *    `status` (domain truth a visibility transition cannot fabricate).
 *    Hard delete retires doc → file row → bytes (in that order).
 *
 *  • **`originalName`** — display-only everywhere: never a path
 *    segment, never a log field, never an audit payload member; the
 *    one transport place it may appear is the download's
 *    `Content-Disposition`, sanitized (`filename.ts`).
 */

export interface FileObjectDto {
  id: string;
  originalName: string;
  mimeDeclared: string | null;
  mimeDetected: string | null;
  sizeBytes: number;
  status: string;
  createdAt: string;
}

export interface EmployeeDocumentDto {
  id: string;
  employeeId: string;
  fileObjectId: string;
  documentType: string;
  issuingCountry: string | null;
  expiryDate: string | null;
  sensitive: boolean;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  deletedAt: string | null;
  purgedAt: string | null;
}

/** The read shape — the document row plus its FileObject's pipeline
 *  half (the `file` block is what the §5.2 "doc list shows blocked"
 *  rule renders). */
export interface DocumentDto extends EmployeeDocumentDto {
  file: FileObjectDto;
}

export interface IssuedDownloadDto {
  /** The relative signed URL — `GET` it within `expiresIn` seconds. */
  url: string;
  expiresIn: number;
}

export interface DocumentRequestMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

const iso = (d: Date | null | undefined): string | null =>
  d === null || d === undefined ? null : d.toISOString();

function fileDto(row: FileObjectRow): FileObjectDto {
  return {
    id: row.id,
    originalName: row.originalName,
    mimeDeclared: row.mimeDeclared,
    mimeDetected: row.mimeDetected,
    sizeBytes: row.sizeBytes,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  };
}

function docDto(row: EmployeeDocumentRow): EmployeeDocumentDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    fileObjectId: row.fileObjectId,
    documentType: row.documentType,
    issuingCountry: row.issuingCountry,
    expiryDate: row.expiryDate,
    sensitive: row.sensitive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    createdBy: row.createdBy,
    deletedAt: iso(row.deletedAt),
    purgedAt: iso(row.purgedAt),
  };
}

function documentDto(joined: DocumentWithFile): DocumentDto {
  return { ...docDto(joined.document), file: fileDto(joined.file) };
}

@Injectable()
export class DocumentService {
  private readonly logger = new Logger(DocumentService.name);
  private readonly maxBytes: number;
  private readonly allowedMime: Set<string>;
  private readonly downloadTtlSeconds: number;

  constructor(
    @Inject(DocumentRepository) private readonly repo: DocumentRepository,
    @Inject(FileObjectReferenceRegistry)
    private readonly fileReferences: FileObjectReferenceRegistry,
    @Inject(EmployeeRepository)
    private readonly employeeRepo: EmployeeRepository,
    /** P3-T5 §11 — the `/files/:id/content` token's second back-
     *  resolution: a live leave_request still referencing the file. */
    @Inject(LeaveRepository)
    private readonly leaveRepo: LeaveRepository,
    /** P5-T8 §15.1 — the `/files/:id/content` token's third back-
     *  resolution: a completed, unexpired report execution still linked
     *  to the artifact file. */
    @Inject(ReportRepository)
    private readonly reportRepo: ReportRepository,
    @Inject(ScopeResolver) private readonly scope: ScopeResolver,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(ConfigService) config: ConfigService<Env, true>,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    @Inject(AV_SCANNER) private readonly scanner: AvScanner,
  ) {
    this.maxBytes = config.get("FILE_MAX_BYTES", { infer: true });
    this.allowedMime = parseAllowedMime(
      config.get("FILE_ALLOWED_MIME", { infer: true }),
    );
    this.downloadTtlSeconds = config.get("FILE_DOWNLOAD_TTL_SECONDS", {
      infer: true,
    });
  }

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  private auditEntry(
    action: string,
    entityType: string,
    entityId: string,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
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

  private visibilityEnv(): VisibilityEnv {
    return {
      audit: this.audit,
      tenantId: this.tenantId(),
      withTx: (fn) => this.repo.withTx(fn),
      auditEntry: (a, t, e, actor, meta, extra) =>
        this.auditEntry(a, t, e, actor, meta, extra),
    };
  }

  // ── Upload → scan (the pipeline half) ────────────────────────────

  /**
   * `POST /employees/:id/documents` — the multer engine already
   * streamed the bytes under a generated key when this runs. Order:
   *   1. size re-assert (busboy truncates at the cap first — belt).
   *   2. `detectMime` over the STORED bytes — the sniff governs.
   *   3. §5.1 gates (allowlist + mismatch) — a reject deletes the
   *      object and throws; NO row is ever written for a bad upload.
   *   4. ONE tx: live-employee check + FileObject(`scanning`,
   *      mimeDetected) + EmployeeDocument + `document.uploaded`.
   *   5. The AV scan drives post-commit → verdict write + audit.
   */
  async upload(
    employeeId: string | "self",
    fields: UploadFields,
    file: StoredUpload,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
    opts: { idempotencyKey?: string } = {},
  ) {
    const ref: StorageRef = { bucket: file.bucket, key: file.storageKey };
    const drop = async (): Promise<void> => {
      await this.storage.delete(ref).catch((error: unknown) => {
        this.logger.warn(
          `orphaned upload object (storageKey ${ref.key.slice(0, 8)}…): ` +
            `${error instanceof Error ? error.message : String(error)}`,
        );
      });
    };

    if (file.size > this.maxBytes) {
      await drop();
      throw documentTooLarge(this.maxBytes);
    }

    let detected: string;
    try {
      detected = await detectMime(this.storage, ref);
    } catch (error) {
      await drop();
      throw error;
    }

    const gate = evaluateUploadGate(
      file.mimetype === "" ? null : file.mimetype,
      detected,
      this.allowedMime,
    );
    if (!gate.ok) {
      await drop();
      if (gate.reason === "mismatch") {
        throw documentMimeMismatch({
          declared: gate.declared,
          detected: gate.detected,
        });
      }
      throw documentTypeNotAllowed({
        declared: gate.declared,
        detected: gate.detected,
      });
    }

    const tenantId = this.tenantId();
    let joined: DocumentWithFile;
    // The resolved target escapes the tx for the replay catch — under
    // `"self"` it isn't the parameter.
    let targetEmployeeId: string | undefined;
    try {
      joined = await this.repo.withTx(async (tx) => {
        // P2-T8 — `documents:write` must cover THIS row: a bounded
        // grant (scope_*) writes only inside its bound. §10's self
        // axis (the `"self"` target): the row IS the actor's linked
        // employee, derived HERE in the write tx so the link check
        // and the write are one snapshot — the §8.3 self cell's
        // `write:submittable` (the submittable-type check already ran
        // in {@link uploadOwn}), `sensitive` forced off below so the
        // self column never writes a row it can't read back.
        const scope = await this.scope.resolve(tx, actor);
        const self = employeeId === "self";
        const targetId = self ? scope.ownEmployeeId : employeeId;
        if (targetId === undefined) throw employeeNotLinked();
        targetEmployeeId = targetId;
        const employee = await this.employeeRepo.findEmployeeById(
          tx,
          targetId,
          true,
        );
        if (employee === undefined) throw documentNotFound("Employee");
        // Re-verify the §2.1 link UNDER the row lock — an unlink
        // landing between `scope.resolve` and the lock must not let a
        // former owner upload (the locked read sees the latest
        // committed userId; the check serializes against the unlink).
        if (self && employee.userId !== actor.userId) {
          throw employeeNotLinked();
        }
        if (!self && !scopeCovers(scope, targetId, "documents:write")) {
          throw documentNotFound("Employee");
        }
        if (employee.deletedAt !== null || employee.purgedAt !== null) {
          throw documentInactiveReference("employeeId");
        }
        const fileRow = await this.repo.insertFileObject(tx, {
          storageKey: ref.key,
          bucket: ref.bucket,
          originalName: file.originalname,
          mimeDeclared: file.mimetype === "" ? null : file.mimetype,
          mimeDetected: detected,
          sizeBytes: file.size,
          status: "scanning",
          uploadedBy: actor.userId,
          createdBy: actor.userId,
        });
        const doc = await this.repo.insertEmployeeDocument(tx, {
          employeeId: targetId,
          fileObjectId: fileRow.id,
          documentType: fields.documentType,
          issuingCountry: fields.issuingCountry ?? null,
          expiryDate: fields.expiryDate ?? null,
          sensitive: self ? false : (fields.sensitive ?? false),
          createdBy: actor.userId,
          idempotencyKey: opts.idempotencyKey ?? null,
        });
        await this.audit.append(
          tx,
          tenantId,
          this.auditEntry(
            "document.uploaded",
            "employeeDocument",
            doc.id,
            actor,
            meta,
            {
              newValues: {
                employeeId: targetId,
                fileObjectId: fileRow.id,
                documentType: doc.documentType,
                sensitive: doc.sensitive,
                sizeBytes: fileRow.sizeBytes,
                mimeDetected: fileRow.mimeDetected,
              },
            },
          ),
        );
        return { document: doc, file: fileRow };
      });
    } catch (error) {
      await drop();
      // §13 §5's idempotency replay — the double-submit's insert hit
      // the partial unique; answer the FIRST mint's document (its own
      // FileObject — this attempt's bytes were just dropped) instead
      // of a 409: the request already succeeded, the retry is the same
      // upload. The replay writes no audit row — the original
      // `document.uploaded` entry is the one true event.
      if (opts.idempotencyKey !== undefined && isUniqueViolation(error)) {
        const replayed = await this.repo.withTx(async (tx) => {
          const doc = await this.repo.findEmployeeDocumentByIdempotencyKey(
            tx,
            opts.idempotencyKey!,
          );
          if (doc === undefined) return undefined;
          const f = await this.repo.findFileObjectById(tx, doc.fileObjectId);
          return f === undefined
            ? undefined
            : ({ document: doc, file: f } satisfies DocumentWithFile);
        });
        // The unique just proved the key is CLAIMED — by a live row
        // for a different employee (keys are client-supplied; a buggy
        // or shared generator collides across employees), or only by
        // a tombstone the live-filter excluded. Either way the replay
        // can never answer THIS upload: 409 the consumed key — never
        // return another employee's document, never a dead row.
        if (
          replayed === undefined ||
          replayed.document.employeeId !== targetEmployeeId
        ) {
          throw documentIdempotencyConflict();
        }
        // §8.3 — a self replay must honor the read gate at REPLAY
        // time: an own doc since flipped `sensitive` is withheld from
        // the self column (`read:non-sensitive`), same posture as
        // `get`'s group-miss — the mint already succeeded, the
        // metadata is what stays withheld.
        if (employeeId === "self" && replayed.document.sensitive) {
          throw permissionDenied(["documents:read"]);
        }
        const scanned = await this.driveScan(replayed.file, actor, meta);
        return {
          item: documentDto({ document: replayed.document, file: scanned }),
        };
      }
      throw error;
    }

    const scanned = await this.driveScan(joined.file, actor, meta);
    return { item: documentDto({ document: joined.document, file: scanned }) };
  }

  // ── §10's ESS surface (P2-T11 — `/bff/v1/documents` delegates) ───

  /**
   * `POST /bff/v1/documents` — §5.2's self half: the row is the
   *  actor's own linked employee, the type must be
   *  `employeeSubmittable` (HR-issued `contract`/`policy` are never
   *  self-created — a hard 422, the recorded ESS gate), `sensitive`
   *  stays off (a self upload must always read back under
   *  `read:non-sensitive`). The pipeline half — §5.1 gates, generated
   *  key, FileObject + doc + audit in one tx, post-commit AV drive —
   *  is {@link upload}'s unchanged.
   */
  async uploadOwn(
    fields: Omit<UploadFields, "sensitive">,
    file: StoredUpload,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
    idempotencyKey?: string,
  ) {
    const ref: StorageRef = { bucket: file.bucket, key: file.storageKey };
    if (!documentTypeDef(fields.documentType).employeeSubmittable) {
      // The engine stored the bytes before the service gates — same
      // drop-on-reject ownership as {@link upload}.
      await this.storage.delete(ref).catch(() => {});
      throw documentTypeNotSubmittable(fields.documentType);
    }
    // The `"self"` target resolves the linked employee INSIDE the
    // write tx — one authoritative scope snapshot for the gate + the
    // row, no advisory pre-resolve.
    return this.upload(
      "self",
      { ...fields, sensitive: false },
      file,
      actor,
      meta,
      idempotencyKey === undefined ? {} : { idempotencyKey },
    );
  }

  /**
   * `GET /bff/v1/documents` — the §8.3 self column: the caller's own
   *  non-sensitive documents, the sensitivity filter applied IN the
   *  query by {@link list}'s self branch (never a post-filter — a
   *  withheld row must not eat the page budget).
   */
  async listOwn(
    q: Pick<ListQuery, "cursor" | "limit" | "documentType">,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
  ) {
    return this.list("self", q, actor, meta);
  }

  /**
   * `GET /bff/v1/documents/{id}/content` — the ESS issuance mode:
   *  the row must be the caller's OWN document (`13` §1) — covering
   *  `documents:download` grants never mint on this surface — and
   *  `download:non-sensitive` still applies (own sensitive → 403).
   *  The ownership check runs at the pre-check AND under the mint
   *  lock, so a mid-flight re-assignment can't mint against stale
   *  state either.
   */
  async issueDownloadOwn(
    id: string,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
  ) {
    return this.issueDownload(id, actor, meta, { self: true });
  }

  /**
   * P3-T5 §11 — the lazy rescan as a public seam: the leave
   * attachment issuance drives the same fail-queued pipeline
   * (`scanning` FileObjects re-drive at serve attempt; clean/
   * quarantined pass through). Thin wrapper over {@link driveScan} —
   * same audit rows (`document.file.*`), same posture.
   */
  async driveFileScan(
    file: FileObjectRow,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
  ): Promise<FileObjectRow> {
    return this.driveScan(file, actor, meta);
  }

  /**
   * The scan half — streams the stored object to the AV port, then
   * writes the verdict + audit row in one tx. `AvUnavailableError` is
   * the recorded fail-queued posture: the row STAYS `scanning`, the
   * bytes never serve, and the next issuance attempt re-drives.
   */
  private async driveScan(
    file: FileObjectRow,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
  ): Promise<FileObjectRow> {
    if (file.status === "clean" || file.status === "quarantined") {
      return file;
    }
    let verdict: ScanVerdict;
    // `get` resolves on an OPEN descriptor — the scanner contract
    // consumes the stream but nothing guarantees it does on a refusal
    // (`UnavailableAvScanner` throws unread, a mid-stream engine error
    // abandons it). Hold the ref and destroy on settle so the queued/
    // errored paths never leak an fd per attempt.
    const stream = await this.storage.get({
      bucket: file.bucket,
      key: file.storageKey,
    });
    try {
      verdict = await this.scanner.scan({ stream });
    } catch (error) {
      if (error instanceof AvUnavailableError) {
        this.logger.warn(
          `AV unavailable — FileObject stays 'scanning' ` +
            `(fail-queued; bytes never serve): ${error.message}`,
        );
        return file;
      }
      throw error;
    } finally {
      stream.destroy();
    }
    const status = verdict.status === "clean" ? "clean" : "quarantined";
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const updated = await this.repo.updateFileObject(tx, file.id, {
        status,
        updatedBy: actor.userId,
        // 07 §8's 30-day purge clock starts at the VERDICT (the file_objects quarantine timestamp —
        // never created_at: a 60-day-old file quarantined today hasn't
        // aged at all).
        ...(status === "quarantined" ? { quarantinedAt: new Date() } : {}),
      });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          status === "clean"
            ? "document.file.scanned"
            : "document.file.quarantined",
          "fileObject",
          file.id,
          actor,
          meta,
          {
            newValues: {
              status,
              mimeDetected: file.mimeDetected,
              ...(verdict.status === "infected"
                ? { signature: verdict.signature }
                : {}),
            },
          },
        ),
      );
      return updated ?? file;
    });
  }

  /**
   * P2-T9 §7.1 — the import's staging path: the same detect → FileObject
   * (`scanning`) → AV drive pipeline as {@link upload}, minus the
   * EmployeeDocument row and the §5.1 MIME allowlist (import files are
   * never rendered — the CSV parser is the format gate, the AV scan is
   * the safety gate). The bytes are already stored under `file`'s
   * generated key when this runs.
   */
  async stageImportFile(
    file: StoredUpload,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
    insert: (tx: BusinessTx, detected: string) => Promise<FileObjectRow>,
    opts: { enforceUploadGate?: boolean } = {},
  ): Promise<FileObjectRow> {
    const ref: StorageRef = { bucket: file.bucket, key: file.storageKey };
    const drop = () => this.storage.delete(ref).catch(() => {});
    // `enforceUploadGate` mounts §5.1's upload gates (size +
    // allowlist + declared/detected mismatch) on the shared stage —
    // the CSV-import bypass keeps its "parser is the format gate"
    // posture, but a user-facing attachment is an upload and takes
    // the upload gates.
    if (opts.enforceUploadGate === true && file.size > this.maxBytes) {
      await drop();
      throw documentTooLarge(this.maxBytes);
    }
    let detected: string;
    try {
      detected = await detectMime(this.storage, ref);
    } catch (error) {
      await drop();
      throw error;
    }
    if (opts.enforceUploadGate === true) {
      const gate = evaluateUploadGate(
        file.mimetype === "" ? null : file.mimetype,
        detected,
        this.allowedMime,
      );
      if (!gate.ok) {
        await drop();
        if (gate.reason === "mismatch") {
          throw documentMimeMismatch({
            declared: gate.declared,
            detected: gate.detected,
          });
        }
        throw documentTypeNotAllowed({
          declared: gate.declared,
          detected: gate.detected,
        });
      }
    }
    let row: FileObjectRow;
    try {
      row = await this.repo.withTx((tx) => insert(tx, detected));
    } catch (error) {
      await this.storage.delete(ref).catch(() => {});
      throw error;
    }
    return this.driveScan(row, actor, meta);
  }

  /**
   * The validate job's re-drive seam: a FileObject still `scanning` at
   * validate time gets the scan driven again (the recorded fail-queued
   * posture — `AvUnavailableError` leaves the row queued, never served).
   * Terminal statuses return untouched.
   */
  async ensureFileScanned(
    fileObjectId: string,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
  ): Promise<FileObjectRow | undefined> {
    const file = await this.repo.withTx((tx) =>
      this.repo.findFileObjectById(tx, fileObjectId, true),
    );
    if (file === undefined) return undefined;
    return this.driveScan(file, actor, meta);
  }

  // ── Reads ────────────────────────────────────────────────────────

  /** §10 — the Purged view is `system-administrator`-only. */
  private viewGate(q: ListQuery, actor: AuthPrincipal): void {
    if (q.view === "purged" && !actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
      throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
    }
  }

  // ── P2-T8 row-scope + `documents` group gates ────────────────────
  //
  // The sub-resource rides the same shared gate set as §6: the PARENT
  // employee row must sit in the caller's resolved set (404 posture),
  // then `documents:read`/`documents:download` must cover THAT row —
  // or the §8.3 self column applies on the actor's own record
  // (`read:non-sensitive`/`download:non-sensitive`: sensitive-class
  // rows are withheld from the self axis). A group miss on a readable
  // row is PERMISSION_DENIED (the notes precedent — the resource is
  // group-gated, not field-gated).

  private static readonly READ_KEYS = ["employee:read", "team:read"];

  /** The parent employee row is in the caller's readable set. */
  private assertRowReadable(scope: EmployeeScope, employeeId: string): void {
    if (
      !scopeCoversAny(scope, employeeId, DocumentService.READ_KEYS) &&
      employeeId !== scope.ownEmployeeId
    ) {
      throw documentNotFound("Employee");
    }
  }

  /** `documents:read` covering the row, or the §8.3 self column
   *  (non-sensitive only). Returns "self" when the self column carried
   *  the access — the caller filters sensitive rows out. */
  private assertDocumentsRead(
    scope: EmployeeScope,
    employeeId: string,
  ): "holder" | "self" {
    if (scopeCovers(scope, employeeId, "documents:read")) return "holder";
    if (scopeGroupRead(scope, "documents", employeeId, { sensitive: false })) {
      return "self";
    }
    throw permissionDenied(["documents:read"]);
  }

  async list(
    employeeId: string | "self",
    q: ListQuery,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
  ) {
    this.viewGate(q, actor);
    const tenantId = this.tenantId();
    const rows = await this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      // `"self"` — §10's own-documents list: the caller's linked
      // employee resolved in THIS tx (one authoritative snapshot;
      // `assertDocumentsRead` below still lands the self branch, so
      // `excludeSensitive` applies in the query).
      const targetId = employeeId === "self" ? scope.ownEmployeeId : employeeId;
      if (targetId === undefined) throw employeeNotLinked();
      const employee = await this.employeeRepo.findEmployeeById(tx, targetId);
      if (employee === undefined) throw documentNotFound("Employee");
      this.assertRowReadable(scope, targetId);
      const via = this.assertDocumentsRead(scope, targetId);
      const result = await this.repo.listEmployeeDocuments(tx, targetId, {
        limit: (q.limit ?? 100) + 1,
        ...(q.cursor === undefined ? {} : { cursor: q.cursor }),
        ...(q.view === undefined ? {} : { view: q.view }),
        ...(q.documentType === undefined
          ? {}
          : { documentType: q.documentType }),
        // §8.3 self column — `read:non-sensitive` withholds the
        // sensitive-class rows IN THE QUERY: filtering after the
        // limit+1 lookahead lets a withheld row consume the page
        // budget and strand the next-page cursor.
        ...(via === "self" ? { excludeSensitive: true } : {}),
      });
      // §8.2 — sensitive-doc reads by non-owners audit. The exposure
      // is the row set leaving; one entry carries the sensitive ids
      // (only rows the actor doesn't own count).
      const nonOwn = result
        .slice(0, q.limit ?? 100)
        .filter(
          (r) =>
            r.document.sensitive &&
            r.document.employeeId !== scope.ownEmployeeId,
        )
        .map((r) => r.document.id);
      if (nonOwn.length > 0) {
        await this.audit.append(
          tx,
          tenantId,
          this.auditEntry(
            "document.sensitive.read",
            "employeeDocument",
            nonOwn[0]!,
            actor,
            meta,
            { newValues: { view: q.view ?? "list", ids: nonOwn } },
          ),
        );
      }
      return result;
    });
    const limit = q.limit ?? 100;
    const items = rows.slice(0, limit);
    return {
      items: items.map(documentDto),
      nextCursor:
        rows.length > limit ? (items.at(-1)?.document.id ?? null) : null,
    };
  }

  async get(id: string, actor: AuthPrincipal, meta: DocumentRequestMeta) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const joined = await this.repo.findEmployeeDocumentWithFile(tx, id);
      if (joined === undefined) {
        throw documentNotFound("EmployeeDocument");
      }
      const scope = await this.scope.resolve(tx, actor);
      this.assertRowReadable(scope, joined.document.employeeId);
      // The group gate evaluates against the doc's own sensitivity —
      // a self reading their OWN sensitive doc fails the
      // `read:non-sensitive` qualifier (group-miss → PERMISSION_DENIED,
      // the sub-resource precedent).
      if (
        !scopeGroupRead(scope, "documents", joined.document.employeeId, {
          sensitive: joined.document.sensitive,
        })
      ) {
        throw permissionDenied(["documents:read"]);
      }
      // §8.2 — a sensitive doc read by a non-owner is an audited fact.
      if (
        joined.document.sensitive &&
        joined.document.employeeId !== scope.ownEmployeeId
      ) {
        await this.audit.append(
          tx,
          tenantId,
          this.auditEntry(
            "document.sensitive.read",
            "employeeDocument",
            id,
            actor,
            meta,
            { newValues: { employeeId: joined.document.employeeId } },
          ),
        );
      }
      return documentDto(joined);
    });
  }

  async update(
    id: string,
    patch: DocumentPatchBody,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findEmployeeDocumentById(tx, id, true);
      if (existing === undefined) throw documentNotFound("EmployeeDocument");
      // P2-T8 — a bounded `documents:write` covers only its rows.
      const scope = await this.scope.resolve(tx, actor);
      if (!scopeCovers(scope, existing.employeeId, "documents:write")) {
        throw documentNotFound("EmployeeDocument");
      }
      if (existing.purgedAt !== null) {
        throw documentInvalidTransition("EmployeeDocument", "update", "purged");
      }
      const changed = Object.fromEntries(
        Object.entries(patch).filter(
          ([k, v]) =>
            v !== undefined && existing[k as keyof typeof existing] !== v,
        ),
      );
      const row = await this.repo.updateEmployeeDocument(tx, id, {
        ...patch,
        updatedBy: actor.userId,
      });
      if (row === undefined) throw documentNotFound("EmployeeDocument");
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "document.updated",
          "employeeDocument",
          id,
          actor,
          meta,
          {
            changedFields: Object.keys(changed),
            newValues: changed,
          },
        ),
      );
      const file = await this.repo.findFileObjectById(tx, row.fileObjectId);
      return { item: documentDto({ document: row, file: file! }) };
    });
  }

  // ── Download (the §9 signed path — audit lands at MINT) ──────────

  /**
   * Issuance — gate order is the recorded ruling (`03` §8's clean-only
   * + §10's visibility):
   *   1. VISIBILITY first — an archived/purged EmployeeDocument is a
   *      404 on this surface, whatever the FileObject says.
   *   2. `quarantined` → 403 (the bytes exist but may never leave).
   *   3. `uploaded`/`scanning` → the fail-queued lazy rescan: drive
   *      the pipeline NOW; only a `clean` verdict issues.
   *   4. The mint tx re-validates BOTH gates under FOR UPDATE — the
   *      audit row (`document.download.issued`) and the token are the
   *      same atomic fact.
   */
  async issueDownload(
    id: string,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
    opts: { self?: boolean } = {},
  ) {
    const tenantId = this.tenantId();
    const joined = await this.repo.withTx((tx) =>
      this.repo.findEmployeeDocumentWithFile(tx, id),
    );
    if (
      joined === undefined ||
      joined.document.deletedAt !== null ||
      joined.document.purgedAt !== null
    ) {
      throw documentNotFound("EmployeeDocument");
    }
    // P2-T8 — `documents:download` covering the doc's row, or the §8.3
    // self column (`download:non-sensitive` — a self never issues a
    // sensitive download). The row gate runs FIRST: a download grant
    // never substitutes for row visibility — a caller `get` 404s
    // must not mint a signed URL for the same document (the §8.2
    // group-keys-never-grant-row-visibility rule applies to
    // `documents:download` exactly as it does to `documents:read`).
    // Group-miss on a readable row → 403.
    await this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      // §10's ESS issuance mode — own documents ONLY (`13` §1): a
      // covering `documents:download` grant never mints on the
      // self surface. Don't-disclose: a foreign id 404s before the
      // group gates evaluate.
      if (
        opts.self === true &&
        joined.document.employeeId !== scope.ownEmployeeId
      ) {
        throw documentNotFound("EmployeeDocument");
      }
      this.assertRowReadable(scope, joined.document.employeeId);
      if (
        !scopeGroupDownload(scope, joined.document.employeeId, {
          sensitive: joined.document.sensitive,
        })
      ) {
        throw permissionDenied(["documents:download"]);
      }
    });
    if (joined.file.status === "quarantined") {
      throw documentQuarantined();
    }
    let file = joined.file;
    if (file.status !== "clean") {
      file = await this.driveScan(file, actor, meta);
      if (file.status === "quarantined") throw documentQuarantined();
      if (file.status !== "clean") throw documentScanning();
    }

    return this.repo.withTx(async (tx) => {
      // Re-read under lock — nothing between the rescan and the mint
      // may relax either gate (a re-scan verdict, an archive write).
      // Lock order is canonical DOC → file: hardDelete tears down in
      // that order (the RESTRICT FKs demand it), so a file-first lock
      // here would deadlock an overlapping removal — one of the two
      // would have to abort. The doc's locked row is also the mint's
      // file reference: `doc.fileObjectId` at mint, not the id the
      // unlocked pre-check read.
      const doc = await this.repo.findEmployeeDocumentById(tx, id, true);
      if (
        doc === undefined ||
        doc.deletedAt !== null ||
        doc.purgedAt !== null
      ) {
        throw documentNotFound("EmployeeDocument");
      }
      // Re-authorize under the doc row lock — the pre-check authorized
      // a row the PATCH path may have since flipped (`sensitive` —
      // self-service issuances are `download:non-sensitive` — and row
      // visibility itself). The mint's grant must reflect the doc's
      // state at mint, not at the earlier read.
      const scope = await this.scope.resolve(tx, actor);
      if (opts.self === true && doc.employeeId !== scope.ownEmployeeId) {
        throw documentNotFound("EmployeeDocument");
      }
      this.assertRowReadable(scope, doc.employeeId);
      if (
        !scopeGroupDownload(scope, doc.employeeId, {
          sensitive: doc.sensitive,
        })
      ) {
        throw permissionDenied(["documents:download"]);
      }
      const fresh = await this.repo.findFileObjectById(
        tx,
        doc.fileObjectId,
        true,
      );
      if (fresh === undefined) throw documentNotFound("FileObject");
      if (fresh.status === "quarantined") throw documentQuarantined();
      if (fresh.status !== "clean") throw documentScanning();
      const token = await this.tokens.signFileToken(
        { sub: fresh.id, tid: tenantId },
        this.downloadTtlSeconds,
      );
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "document.download.issued",
          "employeeDocument",
          doc.id,
          actor,
          meta,
          {
            newValues: {
              fileObjectId: fresh.id,
              employeeId: doc.employeeId,
              sensitive: doc.sensitive,
              sizeBytes: fresh.sizeBytes,
              expiresIn: this.downloadTtlSeconds,
            },
          },
        ),
      );
      return {
        item: {
          url: `/files/${fresh.id}/content?token=${token}`,
          expiresIn: this.downloadTtlSeconds,
        } satisfies IssuedDownloadDto,
      };
    });
  }

  /**
   * The fetch half — `@Public`, bound by the token alone: verify →
   * tenant match → BOTH gates again (the token doesn't resurrect a
   * file that left `clean`, nor one whose document left the live
   * layer). No audit here — the mint was the audited fact.
   */
  async fetchContent(fileObjectId: string, token: string) {
    let claims;
    try {
      claims = await this.tokens.verifyFileToken(token);
    } catch {
      throw fileTokenInvalid();
    }
    if (claims.sub !== fileObjectId || claims.tid !== this.tenantId()) {
      throw fileTokenInvalid();
    }
    const resolved = await this.repo.withTx(async (tx) => {
      const file = await this.repo.findFileObjectById(tx, fileObjectId);
      if (file === undefined) throw documentNotFound("FileObject");
      if (file.status === "quarantined") throw documentQuarantined();
      if (file.status !== "clean") throw fileTokenInvalid();
      const doc = await this.repo.findEmployeeDocumentByFile(tx, fileObjectId);
      if (
        doc === undefined ||
        doc.deletedAt !== null ||
        doc.purgedAt !== null
      ) {
        // P3-T5 §11 — the request-attachment holder: a live
        // leave_request still referencing this FileObject is the
        // token's second legal back-resolution (the doc list stays a
        // separate store point).
        const request = await this.leaveRepo.findLeaveRequestByAttachment(
          tx,
          fileObjectId,
        );
        if (request === undefined) {
          // P5-T8 §15.1 — the report-artifact holder: a completed,
          // unexpired execution still linked to this file is the token's
          // third legal back-resolution. Expiry is re-evaluated at serve
          // time — a token never resurrects an artifact whose 7-day
          // window closed, even before the purge sweep retires the row.
          const execution = await this.reportRepo.findExecutionByFileObject(
            tx,
            fileObjectId,
          );
          if (
            execution === undefined ||
            execution.status !== "completed" ||
            execution.completedAt === null ||
            execution.completedAt.getTime() + REPORT_ARTIFACT_TTL_MS <=
              Date.now()
          ) {
            throw fileTokenInvalid();
          }
        }
      }
      const stream = await this.storage.get({
        bucket: file.bucket,
        key: file.storageKey,
      });
      return { file, stream };
    });
    return resolved;
  }

  // ── §10 visibility transitions (domain profile — `status` is never
  //    touched; the pipeline state is not the visibility layer's) ────

  private documentOps(): VisibilityDescriptor<
    EmployeeDocumentRow,
    EmployeeDocumentDto
  > {
    return {
      entity: "EmployeeDocument",
      entityType: "employeeDocument",
      auditPrefix: "document",
      domainOwnedStatus: true,
      hardDeletePermission: "documents:hard-delete",
      find: (tx, id) => this.repo.findEmployeeDocumentById(tx, id, true),
      write: (tx, id, patch) =>
        this.repo.updateEmployeeDocumentVisibility(tx, id, patch),
      // Doc → file row, in that order — the RESTRICT FKs demand it.
      // The BYTES retire post-commit in `hardDelete` (storage is not
      // transactional; an orphaned object is the honest edge, never a
      // served one — the row is gone).
      hardDelete: async (tx, id) => {
        const doc = await this.repo.findEmployeeDocumentById(tx, id);
        if (doc === undefined) return;
        await this.repo.deleteEmployeeDocument(tx, id);
        await this.repo.deleteFileObject(tx, doc.fileObjectId);
      },
      // EmployeeDocument has no inbound references of its own — but
      // qualification `attachment_file_object_id`s RESTRICT its
      // FileObject (which hard delete retires next). Count them as
      // references ON THE DOC: the gate must answer 409 DOCUMENT_
      // REFERENCED, not let the file delete roll back on a raw 23503.
      references: async (tx, id) => {
        const doc = await this.repo.findEmployeeDocumentById(tx, id);
        if (doc === undefined) return [];
        const references: { entity: string; count: number }[] = [];
        /* Serialize the hard-delete gate with theme publication on the
         * FileObject row itself. Theme publish validates its logo under the
         * same FOR UPDATE read, so one side always observes the other's
         * committed outcome instead of racing an unlocked validation read. */
        await this.repo.findFileObjectById(tx, doc.fileObjectId, true);
        const qualifications =
          await this.repo.countEmployeeQualificationsByFileObject(
            tx,
            doc.fileObjectId,
          );
        if (qualifications > 0) {
          references.push({
            entity: "employeeQualification",
            count: qualifications,
          });
        }
        references.push(
          ...(await this.fileReferences.references(tx, doc.fileObjectId)),
        );
        return references;
      },
      toDto: (r) => docDto(r),
      errors: {
        notFound: documentNotFound,
        invalidTransition: documentInvalidTransition,
        purgeReasonRequired: documentPurgeReasonRequired,
        referenced: documentReferenced,
      },
    };
  }

  async archive(id: string, actor: AuthPrincipal, meta: DocumentRequestMeta) {
    return visibilityArchive(
      this.visibilityEnv(),
      this.documentOps(),
      id,
      actor,
      meta,
    );
  }

  async purge(
    id: string,
    reason: string,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
  ) {
    return visibilityPurge(
      this.visibilityEnv(),
      this.documentOps(),
      id,
      reason,
      actor,
      meta,
    );
  }

  async restore(id: string, actor: AuthPrincipal, meta: DocumentRequestMeta) {
    const r = await visibilityRestoreRows(
      this.visibilityEnv(),
      this.documentOps(),
      [id],
      undefined,
      actor,
      meta,
    );
    return { item: r.items[0]! };
  }

  /** Bulk restore on the domain profile — `{ids}` only, no status
   *  prompt (the pipeline `status` isn't the doc's to restore). */
  async restoreBulk(
    ids: string[],
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
  ) {
    return visibilityRestoreRows(
      this.visibilityEnv(),
      this.documentOps(),
      ids,
      undefined,
      actor,
      meta,
    );
  }

  async unpurge(id: string, actor: AuthPrincipal, meta: DocumentRequestMeta) {
    return visibilityUnpurge(
      this.visibilityEnv(),
      this.documentOps(),
      id,
      actor,
      meta,
    );
  }

  async hardDelete(
    id: string,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
  ) {
    // Resolve the byte ref BEFORE the delete — post-commit cleanup
    // needs the storage locator the row is about to lose. If the
    // engine throws (denied/referenced/not-found) nothing was removed.
    const ref = await this.repo.withTx(async (tx) => {
      const doc = await this.repo.findEmployeeDocumentById(tx, id);
      if (doc === undefined) return undefined;
      const file = await this.repo.findFileObjectById(tx, doc.fileObjectId);
      return file === undefined
        ? undefined
        : { bucket: file.bucket, key: file.storageKey };
    });
    const result = await visibilityHardDelete(
      this.visibilityEnv(),
      this.documentOps(),
      id,
      actor,
      meta,
    );
    if (ref !== undefined) {
      await this.storage.delete(ref).catch((error: unknown) => {
        this.logger.warn(
          `hard-deleted document's bytes remain orphaned ` +
            `(storageKey ${ref.key.slice(0, 8)}…): ` +
            `${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
    return result;
  }
}
