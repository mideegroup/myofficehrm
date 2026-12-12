import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type { StorageProvider } from "@myofficehrm/sdk";

import { AuditWriter } from "../../shared/audit/audit-writer.js";
import type { AuditEntryInput } from "../../shared/audit/audit-writer.js";
import {
  DocumentRepository,
  SYSTEM_PRINCIPAL_ID,
} from "../../shared/documents/document.repository.js";
import { STORAGE_PROVIDER } from "../../shared/documents/storage-provider.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import { JobRepository } from "../../shared/jobs/job.repository.js";
import {
  JobRunnerService,
  type JobRunContext,
} from "../../shared/jobs/job-runner.service.js";
import { PostureAuditService } from "../../shared/jobs/posture-audit.service.js";
import { OutboxService } from "../../shared/outbox/outbox.service.js";
import { WebhookService } from "../../shared/webhooks/webhook.service.js";
import {
  ReportService,
  REPORT_EXPORT_JOB,
  REPORT_PURGE_JOB,
} from "../../shared/reporting/report.service.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { WorkflowCoreService } from "../../shared/workflows/workflow-core.service.js";
import { ConsistencyService } from "../consistency/consistency.service.js";
import { EmployeeService } from "../employee/employee.service.js";
import {
  ImportService,
  JOB_IMPORT_EXECUTE,
  JOB_IMPORT_VALIDATE,
} from "../import/import.service.js";

/**
 * The sweep + import consumers (P2-T9) — every recorded job type binds
 * onto the one `{type → handler}` contract here; the runner owns
 * claim/heartbeat/retry, these own the work:
 *
 *   lifecycle.apply-pending  §3.3 — due pending events apply through
 *                            planEvent (never a parallel write path);
 *                            a per-event failure lands last_error +
 *                            retries the ROW (applied ones left the
 *                            due set — retry is naturally incremental).
 *   document.expiring        §5.2/`06` §4 — emits `document.expiring`
 *                            outbox events inside the configured lead
 *                            windows, once per (document, leadDays) —
 *                            the emission dedup is the outbox table
 *                            itself. The sweep EMITS only; §4's
 *                            notification surface consumes later.
 *   file.quarantine-purge    `07` §8 — quarantined storage OBJECTS
 *                            past 30 days hard-delete (idempotent
 *                            provider delete); the ROW survives —
 *                            `quarantined_at` NULL is the durable
 *                            done-marker (status stays 'quarantined'
 *                            for audit; the candidate query excludes
 *                            NULL).
 *   consistency.check        §11 + P3-T6 — TWO assertion lanes on the
 *                            one consumer: the schema posture audit
 *                            (PostureAuditService) and the domain
 *                            drift scans (leave.md §6.4 + employee-core
 *                            §11, ConsistencyService). Findings land on
 *                            `consistency_findings` (the S3 queryable
 *                            surface) AND throw → `last_error` + the
 *                            retry/failed channel — never silent,
 *                            never repairing.
 *   outbox.drain             The crash-recovery net the card names:
 *                            rows committed between the commit-time
 *                            drain and a crash ride this periodic
 *                            catch-up (60 s cadence).
 *   import.validate /        §7 — the CSV pipeline (see ImportService).
 *   import.execute
 */
@Injectable()
export class JobConsumersService implements OnModuleInit {
  private readonly log = new Logger(JobConsumersService.name);

  constructor(
    @Inject(JobRunnerService) private readonly runner: JobRunnerService,
    @Inject(JobRepository) private readonly jobRepo: JobRepository,
    @Inject(EmployeeRepository)
    private readonly employeeRepo: EmployeeRepository,
    @Inject(DocumentRepository)
    private readonly docRepo: DocumentRepository,
    @Inject(EmployeeService) private readonly employees: EmployeeService,
    @Inject(ImportService) private readonly imports: ImportService,
    @Inject(PostureAuditService)
    private readonly posture: PostureAuditService,
    @Inject(ConsistencyService)
    private readonly consistency: ConsistencyService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(WorkflowCoreService)
    private readonly workflowCore: WorkflowCoreService,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(ReportService) private readonly reports: ReportService,
    @Inject(WebhookService) private readonly webhooks: WebhookService,
  ) {}

  onModuleInit(): void {
    this.runner.registerHandler("lifecycle.apply-pending", (ctx) =>
      this.applyPendingLifecycle(ctx),
    );
    this.runner.registerHandler("document.expiring", (ctx) =>
      this.emitExpiringDocuments(ctx),
    );
    this.runner.registerHandler("file.quarantine-purge", (ctx) =>
      this.purgeQuarantinedFiles(ctx),
    );
    this.runner.registerHandler("consistency.check", (ctx) =>
      this.consistencyCheck(ctx),
    );
    this.runner.registerHandler("workflow.legacy-backfill", (ctx) =>
      this.workflowLegacyBackfill(ctx),
    );
    this.runner.registerHandler("workflow.sla", (ctx) => this.workflowSla(ctx));
    this.runner.registerHandler("outbox.drain", (ctx) => this.drainOutbox(ctx));
    this.runner.registerHandler("webhook.deliver", (ctx) =>
      this.webhooks.deliverDue(ctx),
    );
    this.runner.registerHandler(
      JOB_IMPORT_VALIDATE,
      (ctx) => this.imports.validateJob(ctx),
      {
        // A terminally-failed worker still leaves its import active —
        // the single-active index would wedge the tenant's imports
        // forever, so exhaustion flips the domain row too.
        onExhausted: (job, reason) =>
          this.imports.failImportForExhaustedJob(job, reason),
      },
    );
    this.runner.registerHandler(
      JOB_IMPORT_EXECUTE,
      (ctx) => this.imports.executeJob(ctx),
      {
        onExhausted: (job, reason) =>
          this.imports.failImportForExhaustedJob(job, reason),
      },
    );
    // workflow-reporting §14.3 — one job per queued execution (payload-
    // bound). Exhaustion means repeated infrastructure failure: the
    // execution can't strand 'running' forever, so it fails terminally.
    this.runner.registerHandler(
      REPORT_EXPORT_JOB,
      (ctx) =>
        this.reports.runExportExecution(
          ctx,
          String(
            (ctx.job.payload as { executionId?: unknown }).executionId ?? "",
          ),
        ),
      {
        onExhausted: (job, reason) =>
          this.reports.failExecutionForExhaustedJob(
            job.tenantId,
            String(
              (job.payload as { executionId?: unknown }).executionId ?? "",
            ),
            reason,
          ),
      },
    );
    this.runner.registerHandler(REPORT_PURGE_JOB, (ctx) =>
      this.purgeReportArtifacts(ctx),
    );
  }

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  /** §3.3 — pending events apply through the EXISTING planEvent/apply
   *  machinery inside EmployeeService; the sweep only orders + marks. */
  private async applyPendingLifecycle(ctx: JobRunContext): Promise<void> {
    const result = await this.employees.applyPendingLifecycleEvents({});
    if (result.failed > 0) {
      // The retry reruns the still-due events (applied ones left the
      // set) — last_error carries the digest, per §11's finding channel.
      throw new Error(
        `lifecycle.apply-pending: ${result.failed} event(s) failed ` +
          `(${result.errors
            .map((e) => `${e.eventId.slice(0, 8)}: ${e.error}`)
            .join("; ")
            .slice(0, 2000)})`,
      );
    }
    void ctx;
  }

  /**
   * §5.2/`06` §4 — `document.expiring` emission. For each configured
   * lead day L a live document (or credential) expiring within L days
   * emits once — dedup is `(payload.documentId, payload.leadDays)`
   * existence in the outbox table itself (rows persist post-dispatch,
   * so the table IS the durable emit-set). A document that enters a
   * shorter window after a longer-lead emit fires again at THAT lead —
   * "once per document per window".
   */
  private async emitExpiringDocuments(ctx: JobRunContext): Promise<void> {
    const tenantId = this.tenantId();
    const leadDays = parseLeadDays(
      this.config.get<string>("JOBS_DOC_EXPIRING_LEAD_DAYS"),
    );
    const today = todayIso();
    for (const lead of leadDays) {
      const latest = addDays(today, lead);
      await this.jobRepo.withTx(async (tx) => {
        const docs = await this.docRepo.listExpiringDocuments(
          tx,
          today,
          latest,
        );
        const quals = await this.employeeRepo.listExpiringQualifications(
          tx,
          today,
          latest,
        );
        const ids = [...docs.map((d) => d.id), ...quals.map((q) => q.id)];
        const emitted = new Set(
          (await this.docRepo.listDocumentExpiringEmissions(tx, ids)).map(
            (e) => `${e.documentId}:${e.leadDays}`,
          ),
        );
        for (const doc of docs) {
          if (emitted.has(`${doc.id}:${lead}`)) continue;
          await this.outbox.append(tx, tenantId, {
            type: "document.expiring",
            payload: {
              tenant_id: tenantId,
              kind: "document",
              documentId: doc.id,
              employeeId: doc.employeeId,
              expiryDate: doc.expiryDate,
              leadDays: lead,
            },
          });
        }
        for (const qual of quals) {
          if (emitted.has(`${qual.id}:${lead}`)) continue;
          await this.outbox.append(tx, tenantId, {
            type: "document.expiring",
            payload: {
              tenant_id: tenantId,
              kind: "qualification",
              documentId: qual.id,
              employeeId: qual.employeeId,
              expiryDate: qual.expiryDate,
              leadDays: lead,
            },
          });
        }
      });
    }
    void ctx;
  }

  /**
   * `07` §8 — 30-day quarantine purge: the OBJECT hard-deletes first
   * (provider delete is idempotent — a crash between delete and the
   * marker write re-deletes harmlessly next sweep), then `quarantinedAt`
   * NULL marks the durable done-state so the row never re-lists. The
   * status stays 'quarantined' — audit-visible truth ("the ROW
   * survives for audit").
   */
  private async purgeQuarantinedFiles(ctx: JobRunContext): Promise<void> {
    const tenantId = this.tenantId();
    const cutoff = new Date(Date.now() - QUARANTINE_RETENTION_MS);
    const files = await this.jobRepo.withTx((tx) =>
      this.docRepo.listQuarantinedFileObjects(tx, cutoff),
    );
    const failures: string[] = [];
    let purged = 0;
    for (const file of files) {
      try {
        await this.storage.delete({
          bucket: file.bucket,
          key: file.storageKey,
        });
        await this.jobRepo.withTx(async (tx) => {
          await this.docRepo.updateFileObject(tx, file.id, {
            quarantinedAt: null,
            updatedBy: SYSTEM_PRINCIPAL_ID,
          });
          await this.audit.append(
            tx,
            tenantId,
            sweepAuditEntry("file.quarantine-purged", "fileObject", file.id, {
              newValues: {
                bucket: file.bucket,
                originalName: file.originalName,
                quarantinedAt: file.quarantinedAt?.toISOString() ?? null,
              },
            }),
          );
        });
        purged += 1;
      } catch (error) {
        failures.push(
          `${file.id.slice(0, 8)}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      await ctx.heartbeat().catch(() => {});
    }
    if (failures.length > 0) {
      throw new Error(
        `file.quarantine-purge: ${failures.length} object(s) failed ` +
          `(${failures.join("; ").slice(0, 2000)})`,
      );
    }
    if (purged > 0) {
      this.log.log(`file.quarantine-purge: ${purged} object(s) hard-deleted`);
    }
  }

  /** §11 + P3-T6 — the drift/posture audit plus the domain assertions
   *  (leave.md §6.4 + employee-core §11) on the ONE consumer. Both
   *  lanes throw → `last_error` + retry/failed; the domain lane also
   *  journals `consistency_findings` (the S3 surface — queryable via
   *  `GET /consistency/findings`) inside its own tx BEFORE the throw,
   *  so a failing check still lands its findings on the surface.
   *  Warning-grade rows surface without throwing (§11's own grade).
   *  Nothing here repairs — sweeps fix, the checker reports. */
  private async consistencyCheck(ctx: JobRunContext): Promise<void> {
    const errors: string[] = [];
    const report = await this.posture.audit();
    if (!report.ok) {
      errors.push(
        `posture: ${report.drifts.length} drift finding(s) — ` +
          report.drifts
            .map((d) => `${d.kind}:${d.object} (${d.detail})`)
            .join("; "),
      );
    }
    const scan = await this.consistency.runScan();
    if (scan.warnings.length > 0) {
      this.log.warn(
        `consistency.check: ${scan.warnings.length} warning finding(s) — ` +
          scan.warnings
            .map((f) => `${f.kind} ${JSON.stringify(f.detail)}`)
            .join("; ")
            .slice(0, 3000),
      );
    }
    if (scan.drift.length > 0) {
      errors.push(
        `domain: ${scan.drift.length} drift finding(s) — ` +
          scan.drift
            .map((f) => `${f.kind} ${JSON.stringify(f.detail)}`)
            .join("; "),
      );
    }
    if (scan.errors.length > 0) {
      errors.push(
        `domain: ${scan.errors.length} error finding(s) — ` +
          scan.errors
            .map((f) => `${f.kind} ${JSON.stringify(f.detail)}`)
            .join("; "),
      );
    }
    if (errors.length > 0) {
      throw new Error(`consistency.check: ${errors.join("; ").slice(0, 3000)}`);
    }
    this.log.log(
      `consistency.check: posture + domain assertions clean at ${report.checkedAt}`,
    );
    void ctx;
  }

  /** workflow-reporting §8.3 — the SLA sweep. Claims one small
   *  tenant-scoped batch through the due+pending partial indexes, then
   *  processes each task in its OWN transaction so one poisoned pinned
   *  graph cannot roll back the reminders/timeouts that already
   *  committed. Per-task failures aggregate into the job throw — the
   *  runner's heartbeat/retry/exhaustion lane surfaces them in
   *  `last_error`, never silently. */
  private async workflowSla(ctx: JobRunContext): Promise<void> {
    const batchSize = this.config.get<number>("WORKFLOW_SLA_BATCH", 25);
    // Head-of-line poison must not starve healthy work: rows that FAIL in
    // this run are excluded from the next claim inside the same sweep, so
    // the scan walks past them to reachable candidates. They are NOT
    // stamped or suppressed — every sweep retries them (the never-silent
    // posture) and the run still throws into last_error below. The scan
    // itself is bounded: at most SCAN_BATCHES batches of batchSize
    // candidate attempts per run, and the healthy-work budget stays the
    // one small batch the spec's "small tenant-scoped batches" posture
    // names — extra batches exist only to bypass failures, never to
    // drain a healthy backlog faster.
    const maxScanBatches = 10;
    const failedIds = new Set<string>();
    const failures: string[] = [];
    let fired = 0;
    let scanned = 0;
    let progress = 0;
    for (let batch = 0; batch < maxScanBatches; batch += 1) {
      const claimed = await this.workflowCore.withTx((tx) =>
        this.workflowCore.listDueSlaTasks(tx, new Date(), batchSize, [
          ...failedIds,
        ]),
      );
      if (claimed.length === 0) break;
      for (const candidate of claimed) {
        scanned += 1;
        try {
          const result = await this.workflowCore.withTx((tx) =>
            this.workflowCore.processSlaTask(tx, candidate.id, new Date()),
          );
          if (result.reminded || result.timedOut) fired += 1;
          progress += 1;
        } catch (error) {
          failedIds.add(candidate.id);
          failures.push(
            `${candidate.id.slice(0, 8)}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }
      await ctx.heartbeat();
      // The healthy budget is consumed — later due work rides the next
      // sweep; only failure-bypass scanning would justify continuing.
      if (progress >= batchSize) break;
    }
    if (scanned > 0) {
      this.log.log(
        `workflow.sla: scanned ${scanned}, fired ${fired}, failed ${failures.length}`,
      );
    }
    if (failures.length > 0) {
      throw new Error(
        `workflow.sla: ${failures.length} task(s) failed (${failures
          .join("; ")
          .slice(0, 2000)})`,
      );
    }
  }

  /** workflow-reporting §7/§18 — the bounded conversion-window job. It is
   *  deliberately write-only on NULL pins: no task re-mint, no decision
   *  replay, no notification emission. A clean run's zero-count log plus
   *  the workflow consistency assertions are the W4 evidence; the job and
   *  legacy reader are removable once that lane stays clean. */
  private async workflowLegacyBackfill(ctx: JobRunContext): Promise<void> {
    const result = await this.workflowCore.withTx((tx) =>
      this.workflowCore.backfillLegacyRows(tx),
    );
    if (
      result.instancesPinned > 0 ||
      result.tasksPinned > 0 ||
      result.remainingInstances > 0 ||
      result.remainingTasks > 0
    ) {
      this.log.log(
        `workflow.legacy-backfill: pinned ${result.instancesPinned} instance(s), ` +
          `${result.tasksPinned} task(s); remaining instance/task batches: ` +
          `${result.remainingInstances}/${result.remainingTasks}`,
      );
    } else {
      this.log.log("workflow.legacy-backfill: W4 clean — no legacy NULL pins");
    }
    void ctx;
  }

  /** The crash-recovery net — rows committed between the commit-time
   *  drain and a crash dispatch here. */
  private async drainOutbox(ctx: JobRunContext): Promise<void> {
    const result = await this.outbox.drainPending(this.tenantId());
    if (result.failed > 0) {
      this.log.warn(
        `outbox.drain: ${result.failed} event(s) failed dispatch ` +
          `(they keep pending state — the row retries per its own attempts)`,
      );
    }
    void ctx;
  }

  /** workflow-reporting §14.1 — the daily artifact-expiry sweep. Byte
   *  deletion is idempotent; the execution row keeps metadata only. */
  private async purgeReportArtifacts(ctx: JobRunContext): Promise<void> {
    const tenantId = this.tenantId();
    await this.reports.purgeExpiredArtifacts(tenantId);
    await ctx.heartbeat().catch(() => {});
  }
}

// ── Module helpers ───────────────────────────────────────────────────

const QUARANTINE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // `07` §8 — 30 days

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** `JOBS_DOC_EXPIRING_LEAD_DAYS` — the §5.2 "configured lead times":
 *  a comma list of day counts, descending (`"30,14,7"` default). */
function parseLeadDays(raw: string | undefined): number[] {
  const parsed = (raw ?? "30,14,7")
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
  const unique = [...new Set(parsed)].sort((a, b) => b - a);
  return unique.length > 0 ? unique : [30];
}

/** The sweeps' audit actor — system-authored (actorType 'system_job'; the
 *  imported rows keep THEIR actor — only sweep bookkeeping lands here). */
function sweepAuditEntry(
  action: string,
  entityType: string,
  entityId: string,
  extra?: Partial<AuditEntryInput>,
): AuditEntryInput {
  return {
    action,
    actorType: "system_job",
    entityType,
    entityId,
    ...extra,
  };
}
