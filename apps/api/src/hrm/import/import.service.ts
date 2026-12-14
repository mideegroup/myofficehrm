import { Inject, Injectable, Logger } from "@nestjs/common";
import type { Readable } from "node:stream";

import { HttpException } from "@nestjs/common";
import type { SessionId, TenantId, UserId } from "@myofficehrm/types";
import type { StorageProvider } from "@myofficehrm/sdk";

import { AuditWriter } from "../../shared/audit/audit-writer.js";
import type { AuditEntryInput } from "../../shared/audit/audit-writer.js";
import { AuthRepository } from "../../shared/auth/auth.repository.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";
import { DocumentRepository } from "../../shared/documents/document.repository.js";
import type { FileObjectRow } from "../../shared/documents/document.repository.js";
import { STORAGE_PROVIDER } from "../../shared/documents/storage-provider.js";
import type { StoredUpload } from "../../shared/documents/upload-storage.engine.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import type { AddressBody } from "../../shared/employee/employee.repository.js";
import { JobRepository } from "../../shared/jobs/job.repository.js";
import type {
  ImportJobRow,
  ScheduledJobRow,
} from "../../shared/jobs/job.repository.js";
import type { JobRunContext } from "../../shared/jobs/job-runner.service.js";
import {
  OrgRepository,
  isUniqueViolation,
} from "../../shared/org/org.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { DocumentService } from "../documents/document.service.js";
import type { DocumentRequestMeta } from "../documents/document.service.js";
import { EmployeeService } from "../employee/employee.service.js";
import type { EmployeeRequestMeta } from "../employee/employee.service.js";
import type { HireBody } from "../employee/employee.dto.js";
import {
  coerceBool,
  coerceDate,
  coerceEmail,
  fieldForHeader,
  IDENTITY_FIELDS,
  IMPORT_FIELDS,
  parseCsv,
  type CsvFile,
  type ImportField,
} from "./csv.js";
import {
  importActiveExists,
  importInvalid,
  importInvalidState,
} from "./import.errors.js";
import {
  importJobDto,
  type ImportSummary,
  type StageFields,
} from "./import.dto.js";

/**
 * The §7 CSV employee import (P2-T9) — the import_jobs lifecycle:
 *
 *   staged      — `POST /imports/employees` wrote the FileObject +
 *                 job row + an `import.validate` scheduled job in ONE
 *                 tx; the AV scan drives post-commit (§7.1's clean
 *                 gate — bytes never parse before a clean verdict).
 *   validating  — the validate handler parses (UTF-8/RFC-4180), maps
 *                 headers onto the §7.2 registry, gates identity
 *                 columns on `identity:write`, resolves every row's
 *                 anchors + org refs, and stores the DRY-RUN report in
 *                 `summary` — zero employee writes.
 *   importing   — the actor's `POST :id/confirm` flips the status and
 *                 enqueues `import.execute`: per-row atomic commits
 *                 through EmployeeService (a row's error is a
 *                 `rowErrors` entry, never a rollback — `failed` is
 *                 file/infra-level only).
 *   done/failed — terminal; the §7.4 partial unique frees the next
 *                 stage.
 *
 * The job handlers do NOT ride `ctx.tx` for domain work — the runner's
 * claim tx stays a read-only bookkeeping tx while each row commits in
 * its own `withTx` (per-row atomicity §7.4; a FOR UPDATE lock on the
 * import_jobs row inside ctx.tx would deadlock the row-level writes).
 */
@Injectable()
export class ImportService {
  private readonly log = new Logger(ImportService.name);

  constructor(
    @Inject(JobRepository) private readonly jobRepo: JobRepository,
    @Inject(EmployeeRepository)
    private readonly employeeRepo: EmployeeRepository,
    @Inject(DocumentRepository)
    private readonly docRepo: DocumentRepository,
    @Inject(OrgRepository) private readonly orgRepo: OrgRepository,
    @Inject(AuthRepository) private readonly authRepo: AuthRepository,
    @Inject(EmployeeService) private readonly employees: EmployeeService,
    @Inject(DocumentService) private readonly documents: DocumentService,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  private auditEntry(
    action: string,
    entityType: string,
    entityId: string,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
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

  // ── Request surface ────────────────────────────────────────────────

  /**
   * `POST /imports/employees` — the multer engine already stored the
   * bytes under a generated key. The FileObject + job row + validate
   * scheduled job + stage audit commit in ONE tx inside the document
   * pipeline's staging seam; the scan then drives post-commit.
   */
  async stage(
    file: StoredUpload,
    fields: StageFields,
    actor: AuthPrincipal,
    meta: DocumentRequestMeta,
  ) {
    const tenantId = this.tenantId();
    if (file.size > IMPORT_MAX_BYTES) {
      await this.storage
        .delete({ bucket: file.bucket, key: file.storageKey })
        .catch(() => {});
      throw importInvalid(
        `file is ${file.size} bytes — the §7.4 cap is ${IMPORT_MAX_BYTES}`,
      );
    }
    const mapping = parseStageMapping(fields);
    let created: { job: ImportJobRow; file: FileObjectRow } | undefined;
    const scanned = await this.documents.stageImportFile(
      file,
      actor,
      meta,
      async (tx, detected) => {
        const active = await this.jobRepo.findActiveImportJob(tx);
        if (active !== undefined) throw importActiveExists(active.id);
        const fileRow = await this.docRepo.insertFileObject(tx, {
          storageKey: file.storageKey,
          bucket: file.bucket,
          originalName: file.originalname,
          mimeDeclared: file.mimetype === "" ? null : file.mimetype,
          mimeDetected: detected,
          sizeBytes: file.size,
          status: "scanning",
          uploadedBy: actor.userId,
          createdBy: actor.userId,
        });
        let job: ImportJobRow;
        try {
          job = await this.jobRepo.insertImportJob(tx, {
            fileObjectId: fileRow.id,
            mapping: mapping as unknown as Record<string, unknown>,
            actorId: actor.userId,
            createdBy: actor.userId,
          });
        } catch (error) {
          // §7.4's floor — a concurrent stage raced the friendly check.
          if (isUniqueViolation(error)) throw importActiveExists("concurrent");
          throw error;
        }
        await this.jobRepo.insertScheduledJob(tx, {
          type: JOB_IMPORT_VALIDATE,
          runAt: new Date(),
          payload: { tenant_id: tenantId, importJobId: job.id },
        });
        await this.audit.append(
          tx,
          tenantId,
          this.auditEntry("import.staged", "importJob", job.id, actor, meta, {
            newValues: {
              fileObjectId: fileRow.id,
              sizeBytes: file.size,
              mapping,
            },
          }),
        );
        created = { job, file: fileRow };
        return fileRow;
      },
    );
    if (created === undefined) throw new Error("stage produced no rows");
    return { item: importJobDto(created.job, scanned) };
  }

  async list() {
    const rows = await this.jobRepo.withTx((tx) =>
      this.jobRepo.listImportJobs(tx, 100),
    );
    return { items: rows.map((j) => importJobDto(j)) };
  }

  async get(id: string) {
    const [job, file] = await this.jobRepo.withTx(async (tx) => {
      const j = await this.jobRepo.findImportJobById(tx, id);
      if (j === undefined) return [undefined, undefined] as const;
      const f = await this.docRepo.findFileObjectById(tx, j.fileObjectId);
      return [j, f] as const;
    });
    if (job === undefined) throw importInvalidState("read", "missing");
    return { item: importJobDto(job, file) };
  }

  /**
   * `POST /imports/employees/:id/confirm` — the dry-run must exist
   * first (`validating` carries the full preview); the flip +
   * `import.execute` enqueue + audit commit atomically.
   */
  async confirm(id: string, actor: AuthPrincipal, meta: EmployeeRequestMeta) {
    const tenantId = this.tenantId();
    const job = await this.jobRepo.withTx(async (tx) => {
      const j = await this.jobRepo.findImportJobById(tx, id, true);
      if (j === undefined) throw importInvalidState("confirm", "missing");
      if (j.status !== "validating") {
        throw importInvalidState("confirm", j.status);
      }
      const updated = await this.jobRepo.updateImportJob(tx, id, {
        updatedBy: actor.userId,
        status: "importing",
      });
      await this.jobRepo.insertScheduledJob(tx, {
        type: JOB_IMPORT_EXECUTE,
        runAt: new Date(),
        payload: { tenant_id: tenantId, importJobId: id },
      });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry("import.confirmed", "importJob", id, actor, meta),
      );
      return updated ?? j;
    });
    return { item: importJobDto(job) };
  }

  // ── Job handlers (the {type → handler} contract) ───────────────────

  /**
   * `import.validate` — §7.1's AV gate then the dry run: parse →
   * columns → identity gate → per-row resolution → `summary` +
   * `validating`. File-level rejects land `failed` (terminal — the
   * partial unique frees the slot); row-level rejects are the report.
   * A still-`scanning` file THROWS (job retry — the AV backlog is the
   * recorded fail-queued posture, never a parse of unscanned bytes).
   */
  async validateJob(ctx: JobRunContext): Promise<void> {
    const tenantId = this.tenantId();
    const importJobId = String(
      (ctx.job.payload as Record<string, unknown> | null)?.["importJobId"] ??
        "",
    );
    const peek = await ctx.withTx((tx) =>
      this.jobRepo.findImportJobById(tx, importJobId),
    );
    if (peek === undefined || peek.status !== "staged") return;

    const meta: EmployeeRequestMeta = {};
    const actor = await this.jobRepo.withTx((tx) =>
      this.importActor(tx, peek.actorId),
    );

    // §7.1's gate — the lazy re-drive for a fail-queued scan; then the
    // status decides. The scan verdict commits in its own tx (the
    // upload precedent), independent of the job row's bookkeeping.
    const file = await this.documents.ensureFileScanned(
      peek.fileObjectId,
      actor,
      meta,
    );
    if (file === undefined) {
      await this.failImport(importJobId, "file-object-missing", actor, meta);
      return;
    }
    if (file.status === "quarantined") {
      await this.failImport(
        importJobId,
        "the file failed the malware scan (quarantined)",
        actor,
        meta,
      );
      return;
    }
    if (file.status !== "clean") {
      // Still queued after the re-drive — retry per the job contract.
      throw new Error(
        `import ${importJobId}: FileObject still '${file.status}' — the AV scan hasn't landed`,
      );
    }

    const bytes = await this.readFileBytes(file);
    const parsed = parseCsv(bytes, { maxRows: IMPORT_MAX_ROWS });
    const stageMapping = peek.mapping as StoredMapping;
    const columns = this.resolveColumns(parsed.headers, stageMapping, actor);

    await this.jobRepo.withTx(async (tx) => {
      const job = await this.jobRepo.findImportJobById(tx, importJobId, true);
      if (job === undefined || job.status !== "staged") return;
      const summary: ImportSummary = {
        rowsTotal: parsed.rows.length,
        rowsInserted: 0,
        rowsUpdated: 0,
        rowsSkipped: 0,
        rowErrors: [],
        warnings: columns.warnings,
      };
      if (parsed.fileErrors.length > 0 || columns.fileError !== undefined) {
        for (const e of parsed.fileErrors) {
          summary.rowErrors.push({ row: 0, code: e.code, message: e.message });
        }
        if (columns.fileError !== undefined) {
          summary.rowErrors.push({
            row: 0,
            code: columns.fileError.code,
            message: columns.fileError.message,
          });
        }
        await this.jobRepo.updateImportJob(tx, job.id, {
          updatedBy: actor.userId,
          status: "failed",
          summary: summary as unknown as Record<string, unknown>,
        });
        await this.audit.append(
          tx,
          tenantId,
          this.auditEntry("import.failed", "importJob", job.id, actor, meta, {
            newValues: { reason: summary.rowErrors[0]?.message },
          }),
        );
        return;
      }
      if (parsed.rows.length > IMPORT_MAX_ROWS) {
        summary.rowErrors.push({
          row: 0,
          code: "too-many-rows",
          message: `file carries ${parsed.rows.length} data rows — the §7.4 cap is ${IMPORT_MAX_ROWS}`,
        });
        await this.jobRepo.updateImportJob(tx, job.id, {
          updatedBy: actor.userId,
          status: "failed",
          summary: summary as unknown as Record<string, unknown>,
        });
        return;
      }
      const plans = await this.resolveRows(
        tx,
        parsed,
        columns.columns,
        stageMapping.sendInvite === true,
      );
      summary.preview = plans.map((p) => ({
        row: p.row,
        action: p.action,
        ...(p.employeeId === undefined ? {} : { employeeId: p.employeeId }),
        ...(p.anchor === undefined ? {} : { anchor: p.anchor }),
      }));
      summary.rowErrors = plans.flatMap((p) => p.errors);
      summary.rowsSkipped = plans.filter(
        (p) => p.action === "skip" || p.action === "error",
      ).length;
      await this.jobRepo.updateImportJob(tx, job.id, {
        updatedBy: actor.userId,
        status: "validating",
        summary: summary as unknown as Record<string, unknown>,
      });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry("import.validated", "importJob", job.id, actor, meta, {
          newValues: {
            rowsTotal: summary.rowsTotal,
            rowErrors: summary.rowErrors.length,
          },
        }),
      );
    });
  }

  /**
   * `import.execute` — per-row atomic commits (§7.4): each decided row
   * is its own `hire()`/`applyImportUpdate()` tx; a row's error lands
   * in `rowErrors` and the run continues — `done` is still the outcome.
   * `failed` is for what the file can't survive: the bytes, the scan
   * state, the actor's `employee:import` grant.
   */
  async executeJob(ctx: JobRunContext): Promise<void> {
    const tenantId = this.tenantId();
    const importJobId = String(
      (ctx.job.payload as Record<string, unknown> | null)?.["importJobId"] ??
        "",
    );
    const peek = await ctx.withTx((tx) =>
      this.jobRepo.findImportJobById(tx, importJobId),
    );
    if (peek === undefined || peek.status !== "importing") return;

    const meta: EmployeeRequestMeta = {};
    const actor = await this.jobRepo.withTx((tx) =>
      this.importActor(tx, peek.actorId),
    );
    if (!actor.permissions.has("employee:import")) {
      await this.failImport(
        importJobId,
        "the actor's employee:import grant was revoked between stage and execute",
        actor,
        meta,
      );
      return;
    }

    const file = await this.jobRepo.withTx((tx) =>
      this.docRepo.findFileObjectById(tx, peek.fileObjectId),
    );
    if (file === undefined || file.status !== "clean") {
      await this.failImport(
        importJobId,
        `the file left 'clean' (${file?.status ?? "missing"}) between validate and execute`,
        actor,
        meta,
      );
      return;
    }

    const bytes = await this.readFileBytes(file);
    const parsed = parseCsv(bytes, { maxRows: IMPORT_MAX_ROWS });
    const stageMapping = peek.mapping as StoredMapping;
    const columns = this.resolveColumns(parsed.headers, stageMapping, actor);

    const plans = await this.jobRepo.withTx(async (tx) => {
      if (parsed.fileErrors.length > 0 || columns.fileError !== undefined) {
        return null; // file broke between validate and execute — fail below
      }
      return this.resolveRows(
        tx,
        parsed,
        columns.columns,
        stageMapping.sendInvite === true,
      );
    });

    const summary: ImportSummary = {
      rowsTotal: parsed.rows.length,
      rowsInserted: 0,
      rowsUpdated: 0,
      rowsSkipped: 0,
      rowErrors: [],
      warnings: columns.warnings,
      ...(((peek.summary ?? {}) as ImportSummary).preview === undefined
        ? {}
        : { preview: (peek.summary as ImportSummary).preview }),
    };
    if (plans === null) {
      summary.rowErrors = parsed.fileErrors.map((e) => ({
        row: 0,
        code: e.code,
        message: e.message,
      }));
      if (columns.fileError !== undefined) {
        summary.rowErrors.push({
          row: 0,
          code: columns.fileError.code,
          message: columns.fileError.message,
        });
      }
      await this.failImport(
        importJobId,
        summary.rowErrors[0]!.message,
        actor,
        meta,
        summary,
      );
      return;
    }

    // Per-row apply — each row its own tx (§7.4). `heartbeat` keeps the
    // claim alive over a long file.
    let sinceHeartbeat = 0;
    for (const plan of plans) {
      summary.rowErrors.push(...plan.errors);
      if (plan.action === "error" || plan.action === "skip") {
        summary.rowsSkipped += 1;
        continue;
      }
      try {
        if (plan.action === "insert" && plan.hire !== undefined) {
          await this.employees.hire(plan.hire, actor, meta, {
            sendInvite: plan.sendInvite,
            ...(plan.address === undefined
              ? {}
              : {
                  // Insert rows always create the 'home' row — resolveRows
                  // guarantees line1, the rest defaults empty.
                  homeAddress: {
                    line1: plan.address.line1 ?? "",
                    line2: plan.address.line2 ?? null,
                    city: plan.address.city ?? null,
                    state: plan.address.state ?? null,
                    postalCode: plan.address.postalCode ?? null,
                    country: plan.address.country ?? null,
                  },
                }),
          });
          summary.rowsInserted += 1;
        } else if (plan.action === "update" && plan.employeeId !== undefined) {
          const applied = await this.employees.applyImportUpdate(
            plan.employeeId,
            {
              person: plan.person ?? {},
              employment: plan.employment ?? {},
              ...(plan.address === undefined ? {} : { address: plan.address }),
              ...(plan.employmentPeriodId === undefined
                ? {}
                : { employmentPeriodId: plan.employmentPeriodId }),
              importJobId,
            },
            actor,
            meta,
          );
          if (applied.changed) {
            summary.rowsUpdated += 1;
          } else {
            summary.rowsSkipped += 1;
          }
        }
      } catch (error) {
        summary.rowsSkipped += 1;
        summary.rowErrors.push({
          row: plan.row,
          code: errorCode(error),
          message: error instanceof Error ? error.message : String(error),
        });
      }
      sinceHeartbeat += 1;
      if (sinceHeartbeat >= 50) {
        sinceHeartbeat = 0;
        await ctx.heartbeat().catch(() => {});
      }
    }

    await this.jobRepo.withTx(async (tx) => {
      const job = await this.jobRepo.findImportJobById(tx, importJobId, true);
      if (job === undefined || job.status !== "importing") return;
      await this.jobRepo.updateImportJob(tx, job.id, {
        updatedBy: actor.userId,
        status: "done",
        summary: summary as unknown as Record<string, unknown>,
      });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry("import.completed", "importJob", job.id, actor, meta, {
          newValues: {
            rowsInserted: summary.rowsInserted,
            rowsUpdated: summary.rowsUpdated,
            rowsSkipped: summary.rowsSkipped,
            rowErrors: summary.rowErrors.length,
          },
        }),
      );
    });
    this.log.log(
      `import ${importJobId} done — ${summary.rowsInserted} inserted, ` +
        `${summary.rowsUpdated} updated, ${summary.rowsSkipped} skipped`,
    );
  }

  // ── Actor + file plumbing ──────────────────────────────────────────

  /** The import runs AS the staging actor — the principal the request
   *  guard would have built, re-derived live (a grant revoked between
   *  stage and execute binds at execute time). */
  private async importActor(
    tx: BusinessTx,
    actorId: string,
  ): Promise<AuthPrincipal> {
    const loaded = await this.authRepo.principalForUserTx(tx, actorId);
    return {
      userId: actorId as UserId,
      accountId: SYSTEM_SESSION_ID,
      tenantSessionId: SYSTEM_SESSION_ID as SessionId,
      platformSessionId: SYSTEM_SESSION_ID,
      tenantId: this.tenantId() as TenantId,
      user: {
        email: "",
        displayName: "employee import",
        status: "active",
        emailVerified: false,
        mfaEnabled: false,
        passwordChangeRequired: false,
      },
      permissions: loaded?.permissions ?? new Set<string>(),
      roles: loaded?.roles ?? new Set<string>(),
      scope: { grants: loaded?.grants ?? [] },
    };
  }

  private async failImport(
    importJobId: string,
    reason: string,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
    summary?: ImportSummary,
  ): Promise<void> {
    const tenantId = this.tenantId();
    await this.jobRepo.withTx(async (tx) => {
      const job = await this.jobRepo.findImportJobById(tx, importJobId, true);
      if (job === undefined) return;
      const next: ImportSummary = summary ??
        (job.summary as ImportSummary | null | undefined) ?? {
          rowsTotal: 0,
          rowsInserted: 0,
          rowsUpdated: 0,
          rowsSkipped: 0,
          rowErrors: [],
        };
      if (!next.rowErrors.some((e) => e.message === reason)) {
        next.rowErrors.push({ row: 0, code: "import-failed", message: reason });
      }
      await this.jobRepo.updateImportJob(tx, job.id, {
        updatedBy: actor.userId,
        status: "failed",
        summary: next as unknown as Record<string, unknown>,
      });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry("import.failed", "importJob", job.id, actor, meta, {
          newValues: { reason },
        }),
      );
    });
  }

  /**
   * The runner's exhaustion hook — a scheduled job that burned through
   * JOBS_MAX_ATTEMPTS leaves its import row still `staged`/`validating`/
   * `importing`, and the single-active partial unique would then wedge
   * the tenant's imports forever. Flips a still-active import to
   * `failed` with the terminal error as the reason.
   */
  async failImportForExhaustedJob(
    job: ScheduledJobRow,
    reason: string,
  ): Promise<void> {
    const importJobId = String(
      (job.payload as Record<string, unknown> | null)?.["importJobId"] ?? "",
    );
    if (importJobId === "") return;
    const meta: EmployeeRequestMeta = {};
    await this.jobRepo.withTx(async (tx) => {
      const row = await this.jobRepo.findImportJobById(tx, importJobId);
      if (
        row === undefined ||
        (row.status !== "staged" &&
          row.status !== "validating" &&
          row.status !== "importing")
      ) {
        return;
      }
      const actor = await this.importActor(tx, row.actorId);
      await this.jobRepo.updateImportJob(tx, row.id, {
        updatedBy: actor.userId,
        status: "failed",
      });
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry("import.failed", "importJob", row.id, actor, meta, {
          newValues: {
            reason: `the ${job.type} worker exhausted its retries: ${reason}`,
          },
        }),
      );
    });
  }

  private async readFileBytes(file: FileObjectRow): Promise<Buffer> {
    const stream: Readable = await this.storage.get({
      bucket: file.bucket,
      key: file.storageKey,
    });
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      }
      return Buffer.concat(chunks);
    } finally {
      stream.destroy();
    }
  }

  // ── §7.2 columns + §7.3 row resolution ─────────────────────────────

  /**
   * Header → registry binding: the confirmed `mapping.columns` binding
   * wins per header (`"ignore"` marks a deliberate drop); unbound
   * headers auto-map by §7.2 normalization; still-unknown headers warn
   * `column-ignored` — never an error. §7.2's sensitive columns exist
   * nowhere in the registry by design. Identity-group bindings gate on
   * the actor's `identity:write` — the file rejects at `validating`.
   */
  private resolveColumns(
    headers: string[],
    mapping: StoredMapping,
    actor: AuthPrincipal,
  ): {
    columns: (ImportField | null)[];
    warnings: { field?: string; code: string; message: string }[];
    fileError?: { code: string; message: string };
  } {
    const warnings: { field?: string; code: string; message: string }[] = [];
    const bound = mapping.columns ?? {};
    const columns: (ImportField | null)[] = headers.map((header) => {
      const confirmed = bound[header];
      if (confirmed === "ignore") return null;
      if (typeof confirmed === "string") {
        const field = (IMPORT_FIELDS as readonly string[]).includes(confirmed)
          ? (confirmed as ImportField)
          : undefined;
        if (field !== undefined) return field;
      }
      const field = fieldForHeader(header);
      if (field === undefined && header.trim() !== "") {
        warnings.push({
          field: header,
          code: "column-ignored",
          message: `column '${header}' is not in the §7.2 registry — ignored`,
        });
      }
      return field ?? null;
    });
    const touchesIdentity = columns.some(
      (f) => f !== null && IDENTITY_FIELDS.has(f),
    );
    if (touchesIdentity && !actor.permissions.has("identity:write")) {
      return {
        columns,
        warnings,
        fileError: {
          code: "identity-write-required",
          message:
            "the file binds identity-group columns (personalEmail, " +
            "dateOfBirth, address.*) — §7.2 imports them only under " +
            "identity:write",
        },
      };
    }
    return { columns, warnings };
  }

  /**
   * §7.3's per-row plan: coerce → required → anchors (normalized
   * employeeNumber first, workEmail second; both-present-must-agree)
   * → in-file collision → org refs (code-then-name, live rows only —
   * never auto-created) → update-vs-insert. Anchors match LIVE
   * employees only — a tombstoned anchor doesn't claim the row.
   */
  private async resolveRows(
    tx: BusinessTx,
    parsed: CsvFile,
    columns: (ImportField | null)[],
    sendInviteDefault: boolean,
  ): Promise<RowPlan[]> {
    const seenAnchors = new Map<string, number>(); // anchor key → first row
    const plans: RowPlan[] = [];
    for (const raw of parsed.rows) {
      const plan: RowPlan = {
        row: raw.line,
        action: "error",
        sendInvite: sendInviteDefault,
        errors: [],
      };
      plans.push(plan);
      if (raw.arityError) {
        plan.errors.push({
          row: raw.line,
          code: "column-count",
          message: "the row's cell count differs from the header's",
        });
        continue;
      }
      const values = new Map<ImportField, string>();
      for (let i = 0; i < columns.length; i++) {
        const field = columns[i];
        if (field === null || field === undefined) continue;
        const cell = raw.cells[i] ?? "";
        if (cell.trim() === "") continue; // §7.3 — empty cell never clears
        if (!values.has(field)) values.set(field, cell.trim());
      }
      const cell = (f: ImportField): string | undefined => values.get(f);
      const err = (code: string, message: string, field?: string): void => {
        plan.errors.push({
          row: raw.line,
          code,
          message,
          ...(field === undefined ? {} : { field }),
        });
      };

      for (const f of ["firstName", "lastName"] as const) {
        if (cell(f) === undefined) {
          err("required-empty", `required column '${f}' is empty`, f);
        }
      }

      // Strict cell formats — §7.2's "never silent" coercion.
      const dates = new Map<ImportField, string>();
      for (const f of ["dateOfBirth", "startDate"] as const) {
        const v = cell(f);
        if (v === undefined) continue;
        const d = coerceDate(v);
        if (!d.ok) {
          // Cell values never reach rowErrors — a summary row is
          // visible to any employee:import holder, and identity-group
          // cells are restricted-read (never echo the raw value).
          err("invalid-date", `'${f}' is not an ISO YYYY-MM-DD date`, f);
        } else {
          dates.set(f, d.value);
        }
      }
      const emails = new Map<ImportField, string>();
      for (const f of ["workEmail", "personalEmail"] as const) {
        const v = cell(f);
        if (v === undefined) continue;
        const e = coerceEmail(v);
        if (!e.ok) {
          err("invalid-email", `'${f}' is not an email address`, f);
        } else {
          emails.set(f, e.value);
        }
      }
      let sendInvite = sendInviteDefault;
      {
        const v = cell("sendInvite");
        if (v !== undefined) {
          const b = coerceBool(v);
          if (!b.ok) {
            err(
              "invalid-boolean",
              `'sendInvite' is not in the boolean vocabulary (true/yes/1 — false/no/0)`,
              "sendInvite",
            );
          } else {
            sendInvite = b.value; // the row's column wins over the flag
          }
        }
      }

      // ── Anchors: employeeNumber (normalized) → workEmail ──
      const empNum = cell("employeeNumber");
      const workEmail = emails.get("workEmail") ?? cell("workEmail");
      let byNumber: string | undefined;
      let byEmail: string | undefined;
      // The employment the number anchor resolved to — the update
      // branch compares a supplied startDate against THIS period
      // (any status — a future hire's date must compare or reject,
      // never silently drop) and fences employment-field writes on
      // it still being the ACTIVE period (a rehired employee's old
      // number names a DEAD period, never the current one).
      let numberEmployment:
        { id: string; startDate: string; status: string } | undefined;
      if (empNum !== undefined) {
        const emp = await this.employeeRepo.findEmploymentByEmployeeNumber(
          tx,
          empNum,
        );
        numberEmployment = emp === undefined ? undefined : emp;
        if (emp !== undefined) {
          const holder = await this.employeeRepo.findEmployeeById(
            tx,
            emp.employeeId,
          );
          if (holder !== undefined && isLive(holder)) {
            byNumber = holder.id;
          }
        }
      }
      if (workEmail !== undefined) {
        // work_email isn't unique — a shared mailbox must reject the
        // anchor, never silently pick a row to mutate.
        const holders = await this.employeeRepo.listEmployeesByWorkEmail(
          tx,
          workEmail,
        );
        if (holders.length > 1) {
          err(
            "ambiguous-ref",
            "'workEmail' matches more than one live employee — anchor on employeeNumber",
            "workEmail",
          );
        } else if (holders[0] !== undefined) {
          byEmail = holders[0].id;
        }
      }
      if (
        byNumber !== undefined &&
        byEmail !== undefined &&
        byNumber !== byEmail
      ) {
        err(
          "conflicting-keys",
          "employeeNumber and workEmail resolve to different employees",
        );
      }
      if (
        byEmail !== undefined &&
        byNumber === undefined &&
        empNum !== undefined
      ) {
        // The email anchor matched but the number cell resolves to NO
        // live employee — an update row can't silently renumber (the
        // reserved old number would release to another hire).
        // Numbers bind at hire only.
        err(
          "conflicting-keys",
          "'employeeNumber' resolves to no live employee — import updates never renumber",
          "employeeNumber",
        );
      }
      const matched = byNumber ?? byEmail;
      const anchor = byNumber !== undefined ? "employeeNumber" : "workEmail";
      if (
        matched === undefined &&
        empNum === undefined &&
        workEmail === undefined
      ) {
        err(
          "anchor-missing",
          "a row needs at least one anchor (employeeNumber or workEmail)",
        );
      }

      // ── In-file collision — the first claim wins ──
      const anchorKeys = [
        ...(empNum !== undefined ? [`n:${numberNorm(empNum)}`] : []),
        ...(workEmail !== undefined
          ? [`e:${workEmail.trim().toLowerCase()}`]
          : []),
      ];
      for (const key of anchorKeys) {
        const first = seenAnchors.get(key);
        if (first === undefined) {
          seenAnchors.set(key, raw.line);
        } else {
          err(
            "duplicate-in-file",
            `the ${key.startsWith("n:") ? "employeeNumber" : "workEmail"} ` +
              `anchor already claimed by row ${first} — the first claim wins`,
          );
        }
      }

      // ── Org refs — normalized code, then exact live name ──
      const orgField = async (
        f: ImportField,
        resolve: () => Promise<{ id: string; ambiguous?: boolean } | undefined>,
      ): Promise<string | undefined> => {
        const v = cell(f);
        if (v === undefined) return undefined;
        const hit = await resolve();
        if (hit === undefined) {
          err(
            "unresolvable-ref",
            `'${f}' resolves to no live row (code-then-name; never auto-created)`,
            f,
          );
          return undefined;
        }
        if (hit.ambiguous === true) {
          err("ambiguous-ref", `'${f}' names more than one live row`, f);
          return undefined;
        }
        return hit.id;
      };
      const legalEntityId = await orgField("legalEntity", async () => {
        const v = cell("legalEntity")!;
        const byCode = await this.orgRepo.findLegalEntityByCode(tx, v);
        if (byCode !== undefined && isLiveOrg(byCode)) return { id: byCode.id };
        const byName = await this.orgRepo.listLegalEntitiesByName(tx, v);
        return pick(byName);
      });
      const departmentId = await orgField("department", async () => {
        const v = cell("department")!;
        const byCode = await this.orgRepo.findDepartmentByCode(tx, v);
        if (byCode !== undefined && isLiveOrg(byCode)) return { id: byCode.id };
        const byName = await this.orgRepo.listDepartmentsByName(tx, v);
        return pick(byName);
      });
      const positionId = await orgField("position", async () => {
        const v = cell("position")!;
        const byCode = await this.orgRepo.listPositionsByCode(tx, v);
        if (byCode.length === 1) return { id: byCode[0]!.id };
        if (byCode.length > 1) return { id: byCode[0]!.id, ambiguous: true };
        const byTitle = await this.orgRepo.listPositionsByTitle(tx, v);
        return pick(byTitle);
      });
      const gradeId = await orgField("grade", async () => {
        const v = cell("grade")!;
        const byName = await this.orgRepo.findGradeByName(tx, v);
        return byName === undefined ? undefined : { id: byName.id };
      });
      const costCenterId = await orgField("costCenter", async () => {
        const v = cell("costCenter")!;
        const byCode = await this.orgRepo.findCostCenterByCode(tx, v);
        if (byCode !== undefined && isLiveOrg(byCode)) return { id: byCode.id };
        const byName = await this.orgRepo.listCostCentersByName(tx, v);
        return pick(byName);
      });
      const locationId = await orgField("location", async () => {
        const v = cell("location")!;
        const byCode = await this.orgRepo.findLocationByCode(tx, v);
        if (byCode !== undefined && isLiveOrg(byCode)) return { id: byCode.id };
        const byName = await this.orgRepo.listLocationsByName(tx, v);
        return pick(byName);
      });
      const workScheduleId = await orgField("workSchedule", async () => {
        const v = cell("workSchedule")!;
        const byName = await this.orgRepo.findWorkScheduleByName(tx, v);
        return byName === undefined ? undefined : { id: byName.id };
      });
      const holidayCalendarId = await orgField("holidayCalendar", async () => {
        const v = cell("holidayCalendar")!;
        const byName = await this.orgRepo.findHolidayCalendarByName(tx, v);
        return byName === undefined ? undefined : { id: byName.id };
      });

      // ── manager — employeeNumber or workEmail of a LIVE employee ──
      let managerId: string | undefined;
      {
        // `managerResolved` marks "the error was already reported" —
        // a local flag, NOT `plan.errors.length`, so a missing manager
        // still reports alongside an unrelated earlier error (the
        // preview must surface every row problem in one pass).
        let managerResolved = false;
        const v = cell("manager");
        if (v !== undefined) {
          let holder: string | undefined;
          const emp = await this.employeeRepo.findEmploymentByEmployeeNumber(
            tx,
            v,
          );
          if (emp !== undefined) {
            const e = await this.employeeRepo.findEmployeeById(
              tx,
              emp.employeeId,
            );
            if (e !== undefined && isLive(e)) holder = e.id;
          }
          if (holder === undefined) {
            const es = await this.employeeRepo.listEmployeesByWorkEmail(tx, v);
            if (es.length > 1) {
              err(
                "ambiguous-ref",
                "'manager' matches more than one live employee — use the manager's employeeNumber",
                "manager",
              );
              managerResolved = true; // reported — don't double-error
            } else if (es[0] !== undefined) {
              holder = es[0].id;
            }
          }
          if (holder === undefined) {
            if (!managerResolved) {
              err(
                "unresolvable-ref",
                "'manager' resolves to no live employee (the column " +
                  "names an existing row — an in-file manager must already exist)",
                "manager",
              );
            }
          } else {
            managerId = holder;
          }
        }
      }

      // ── Address group → the 'home' row. A PARTIAL patch — absent
      //  cells stay absent so they merge onto the existing address
      //  instead of nulling its fields (empty cell never clears). ──
      const addressParts: Partial<AddressBody> = {};
      for (const [k, v] of Object.entries({
        line1: cell("address.line1"),
        line2: cell("address.line2"),
        city: cell("address.city"),
        state: cell("address.state"),
        postalCode: cell("address.postalCode"),
        country: cell("address.country"),
      })) {
        if (v !== undefined) {
          (addressParts as Record<string, string>)[k] = v;
        }
      }
      const hasAddress = Object.keys(addressParts).length > 0;

      if (plan.errors.length > 0) {
        plan.action = "error";
        continue;
      }

      if (matched !== undefined) {
        // ── UPDATE — absent keys only (empty never clears) ──
        plan.action = "update";
        plan.employeeId = matched;
        plan.anchor = anchor;
        // The period the number anchored — the write tx re-verifies
        // it's still the active one before touching employment fields
        // (a rehire landing between validate and execute must not
        // redirect the patch onto the new period).
        if (byNumber !== undefined && numberEmployment !== undefined)
          plan.employmentPeriodId = numberEmployment.id;

        // A number anchor names ONE employment period — a rehired
        // employee's old number resolves to the DEAD period, never
        // the active one. Employment fields only ever patch the active
        // period, so a stale anchor + employment cells is a row error;
        // a person-only row still updates (re-imported person data
        // stays valid regardless of which period's number carried it).
        const stalePeriod =
          byNumber !== undefined && numberEmployment?.status !== "active";
        const carriesEmployment = (
          [
            "employmentType",
            "employmentBasis",
            "jobTitle",
            "legalEntity",
            "department",
            "position",
            "grade",
            "costCenter",
            "location",
            "manager",
          ] as const
        ).some((f) => cell(f) !== undefined);
        if (stalePeriod && carriesEmployment) {
          err(
            "stale-period",
            "'employeeNumber' anchors a non-active employment — " +
              "employment fields can only update the active period",
            "employeeNumber",
          );
        }

        // Anchors + lifecycle dates identify and gate — they are
        // NEVER rewritten by an update row: a renumber releases the
        // old reserved number to another hire, and a startDate rewrite
        // corrupts history without a status recalc. A cell equal to
        // the recorded value is a no-op; a differing cell is a row
        // error (never silent).
        if (dates.get("startDate") !== undefined) {
          // Compare against the period the row anchors: a number-
          // anchored row names its employment directly (any status —
          // findActiveEmployment alone would drop a FUTURE hire's
          // period and silently swallow the date); an email-anchored
          // row resolves the applicable period (active, else the
          // latest — a future hire has exactly one).
          const period =
            byNumber !== undefined
              ? numberEmployment
              : (
                  await this.employeeRepo.listEmploymentsByEmployee(tx, matched)
                ).reduce<{ startDate: string } | undefined>(
                  (best, e) =>
                    e.status === "active"
                      ? e
                      : best === undefined || e.startDate > best.startDate
                        ? e
                        : best,
                  undefined,
                );
          if (period === undefined) {
            err(
              "unsupported-on-update",
              "'startDate' can't be validated — the employee has no " +
                "employment period to compare against",
              "startDate",
            );
          } else if (dates.get("startDate") !== period.startDate) {
            err(
              "unsupported-on-update",
              "'startDate' differs from the recorded hire date — " +
                "import updates never rewrite employment dates",
              "startDate",
            );
          }
        }
        // line1 binds only on CREATE — an update row patching other
        // address fields onto an existing 'home' row doesn't need it.
        // P4-T11 validates the EFFECTIVE merged row: absent cells keep
        // the stored complete values; a patch that would leave any of
        // the four hardened fields empty, or carry a non-ISO country/
        // subdivision code, rejects in the dry run.
        if (hasAddress) {
          const home = (
            await this.employeeRepo.listAddressesByEmployee(tx, matched)
          ).find((a) => a.type === "home");
          if (addressParts.line1 === undefined && home === undefined) {
            err(
              "required-empty",
              "address.line1 is required when any address.* column carries a value",
              "address.line1",
            );
          }
          const effective = {
            city: addressParts.city ?? home?.city ?? null,
            state: addressParts.state ?? home?.state ?? null,
            postalCode: addressParts.postalCode ?? home?.postalCode ?? null,
            country: addressParts.country ?? home?.country ?? null,
          };
          const missing = (
            ["city", "state", "postalCode", "country"] as const
          ).filter((field) => {
            const value = effective[field];
            return typeof value !== "string" || value.trim().length === 0;
          });
          for (const field of missing) {
            err(
              "required-empty",
              `address.${field} is required on the effective address row`,
              `address.${field}`,
            );
          }
          if (missing.length === 0) {
            const country = effective.country!.trim().toUpperCase();
            const state = effective.state!.trim().toUpperCase();
            if (
              (await this.employeeRepo.findIsoCountryByAlpha2(tx, country)) ===
              undefined
            ) {
              err(
                "invalid-catalog-value",
                "address.country must be an ISO-3166-1 alpha-2 code",
                "address.country",
              );
            } else if (
              (await this.employeeRepo.hasIsoSubdivisions(tx, country)) &&
              (await this.employeeRepo.findIsoSubdivisionByCode(
                tx,
                country,
                state,
              )) === undefined
            ) {
              err(
                "invalid-catalog-value",
                "address.state must be an ISO-3166-2 code for the selected country",
                "address.state",
              );
            }
          }
        }
        if (plan.errors.length > 0) {
          plan.action = "error";
          continue;
        }
        plan.person = pruneUndefined({
          firstName: cell("firstName"),
          middleName: cell("middleName"),
          lastName: cell("lastName"),
          preferredName: cell("preferredName"),
          workEmail: emails.get("workEmail") ?? cell("workEmail"),
          phone: cell("phone"),
          personalEmail: emails.get("personalEmail") ?? cell("personalEmail"),
          dateOfBirth: dates.get("dateOfBirth"),
          workScheduleId,
          holidayCalendarId,
        });
        plan.employment = pruneUndefined({
          employmentType: cell("employmentType"),
          employmentBasis: cell("employmentBasis"),
          jobTitle: cell("jobTitle"),
          legalEntityId,
          departmentId,
          positionId,
          gradeId,
          costCenterId,
          locationId,
          managerId,
        });
        if (hasAddress) plan.address = addressParts;
        const nothing =
          Object.keys(plan.person).length === 0 &&
          Object.keys(plan.employment).length === 0 &&
          plan.address === undefined;
        if (nothing) plan.action = "skip";
        continue;
      }

      // ── INSERT — startDate + legalEntity bind here (insert-only) ──
      if (
        dates.get("startDate") === undefined &&
        cell("startDate") === undefined
      ) {
        err(
          "required-empty",
          "'startDate' is required on insert rows",
          "startDate",
        );
      }
      if (legalEntityId === undefined && cell("legalEntity") === undefined) {
        err(
          "required-empty",
          "'legalEntity' is required on insert rows",
          "legalEntity",
        );
      }
      // employments.employee_number is NOT NULL and there is no
      // allocation rule — an insert previewed without one would only
      // fail at execute, so the dry run reports it.
      if (empNum === undefined) {
        err(
          "required-empty",
          "'employeeNumber' is required on insert rows",
          "employeeNumber",
        );
      }
      if (hasAddress) {
        if (addressParts.line1 === undefined) {
          err(
            "required-empty",
            "address.line1 is required when any address.* column carries a value",
            "address.line1",
          );
        }
        for (const field of [
          "city",
          "state",
          "postalCode",
          "country",
        ] as const) {
          const value = addressParts[field];
          if (typeof value !== "string" || value.trim().length === 0) {
            err(
              "required-empty",
              `address.${field} is required on insert rows carrying address.* values`,
              `address.${field}`,
            );
          }
        }
        if (
          typeof addressParts.country === "string" &&
          addressParts.country.trim().length > 0 &&
          typeof addressParts.state === "string" &&
          addressParts.state.trim().length > 0
        ) {
          const country = addressParts.country.trim().toUpperCase();
          const state = addressParts.state.trim().toUpperCase();
          if (
            (await this.employeeRepo.findIsoCountryByAlpha2(tx, country)) ===
            undefined
          ) {
            err(
              "invalid-catalog-value",
              "address.country must be an ISO-3166-1 alpha-2 code",
              "address.country",
            );
          } else if (
            (await this.employeeRepo.hasIsoSubdivisions(tx, country)) &&
            (await this.employeeRepo.findIsoSubdivisionByCode(
              tx,
              country,
              state,
            )) === undefined
          ) {
            err(
              "invalid-catalog-value",
              "address.state must be an ISO-3166-2 code for the selected country",
              "address.state",
            );
          }
        }
      }
      if (plan.errors.length > 0) continue;
      plan.action = "insert";
      plan.anchor = anchor;
      plan.sendInvite = sendInvite;
      plan.hire = pruneUndefined({
        firstName: cell("firstName")!,
        lastName: cell("lastName")!,
        middleName: cell("middleName"),
        preferredName: cell("preferredName"),
        workEmail: emails.get("workEmail") ?? cell("workEmail"),
        phone: cell("phone"),
        personalEmail: emails.get("personalEmail") ?? cell("personalEmail"),
        dateOfBirth: dates.get("dateOfBirth"),
        employeeNumber: empNum,
        legalEntityId: legalEntityId!,
        startDate: dates.get("startDate")!,
        jobTitle: cell("jobTitle"),
        employmentType: cell("employmentType"),
        employmentBasis: cell("employmentBasis"),
        departmentId,
        positionId,
        gradeId,
        costCenterId,
        locationId,
        managerId,
        workScheduleId,
        holidayCalendarId,
      }) as HireBody;
      if (hasAddress) plan.address = addressParts;
      if (sendInvite && plan.hire.workEmail === undefined) {
        plan.errors.push({
          row: raw.line,
          field: "sendInvite",
          code: "invite-needs-email",
          message:
            "sendInvite needs a workEmail — the invite targets an account",
        });
        plan.action = "error";
      }
    }
    return plans;
  }
}

// ── Module constants + helpers ───────────────────────────────────────

export const JOB_IMPORT_VALIDATE = "import.validate";
export const JOB_IMPORT_EXECUTE = "import.execute";

const IMPORT_MAX_BYTES = 10 * 1024 * 1024; // §7.4 — stage re-assert
const IMPORT_MAX_ROWS = 5000; // §7.4 — validating rejects over-cap files

/** The job-side principal has no session — a zero uuid satisfies the
 *  AuthPrincipal shape (audit reads actorId, never sessionId). */
const SYSTEM_SESSION_ID = "00000000-0000-0000-0000-000000000000";

interface StoredMapping {
  sendInvite?: boolean;
  columns?: Record<string, string>;
}

interface RowPlan {
  row: number;
  action: "insert" | "update" | "skip" | "error";
  employeeId?: string;
  anchor?: string;
  /** The employment period the employeeNumber anchored — the write tx
   *  re-verifies it against the active period before applying
   *  employment-field patches (stale-period fence). */
  employmentPeriodId?: string;
  sendInvite: boolean;
  hire?: HireBody;
  person?: Record<string, unknown>;
  employment?: Record<string, unknown>;
  address?: Partial<AddressBody>;
  errors: { row: number; field?: string; code: string; message: string }[];
}

const numberNorm = (n: string): string => n.trim().toUpperCase();

function pruneUndefined<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== "") out[k] = v;
  }
  return out as T;
}

/** A LIVE employee claims an anchor — tombstoned rows don't. */
function isLive(e: { deletedAt: Date | null; purgedAt: Date | null }): boolean {
  return e.deletedAt === null && e.purgedAt === null;
}

/** The name finders already filter live; code finders don't — an
 *  archived row's code resolves (reservation check) but isn't an
 *  assignment target. */
function isLiveOrg(r: {
  deletedAt: Date | null;
  purgedAt: Date | null;
}): boolean {
  return r.deletedAt === null && r.purgedAt === null;
}

/** Cardinality pick on the name finders' live matches. */
function pick<T extends { id: string }>(
  rows: T[],
): { id: string; ambiguous?: boolean } | undefined {
  if (rows.length === 0) return undefined;
  if (rows.length > 1) return { id: rows[0]!.id, ambiguous: true };
  return { id: rows[0]!.id };
}

/** A row-write failure's code — HttpExceptions carry the canon
 *  envelope; anything else is the generic write error. */
function errorCode(error: unknown): string {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    if (
      typeof body === "object" &&
      body !== null &&
      typeof (body as { code?: unknown }).code === "string"
    ) {
      return (body as { code: string }).code;
    }
    return "write-rejected";
  }
  return "write-failed";
}

/** Stage-time multipart fields → the stored `mapping` JSONB — the
 *  confirmed binding (`columns`) + the job-level sendInvite flag. */
function parseStageMapping(fields: StageFields): StoredMapping {
  const sendInvite = fields.sendInvite === "true";
  if (fields.mapping === undefined || fields.mapping.trim() === "") {
    return { sendInvite, columns: {} };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fields.mapping);
  } catch {
    throw importInvalid("the `mapping` field is not valid JSON");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw importInvalid("the `mapping` field must be a JSON object");
  }
  const columns: Record<string, string> = {};
  for (const [header, target] of Object.entries(
    raw as Record<string, unknown>,
  )) {
    if (typeof target !== "string") {
      throw importInvalid(
        `mapping['${header}'] must be a registry field or 'ignore'`,
      );
    }
    if (
      target !== "ignore" &&
      !(IMPORT_FIELDS as readonly string[]).includes(target)
    ) {
      throw importInvalid(
        `mapping['${header}'] → '${target}' is not a §7.2 registry field`,
      );
    }
    columns[header] = target;
  }
  return { sendInvite, columns };
}
