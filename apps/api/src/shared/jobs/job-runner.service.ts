import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type { TenantId } from "@myofficehrm/types";
import type { BusinessTx, ScheduledJobRow } from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from "../tenancy/tenant-directory.js";
import { JobRepository } from "./job.repository.js";

/**
 * The tenant-scoped job runner (P2-T9, adr/0007 cond 11 + spec 03 §8) —
 * the FIRST background-job surface, so this contract is what every
 * later consumer (retention, notifications, premium modules) rides:
 *
 *   claim      — per-tenant `FOR UPDATE SKIP LOCKED` on due pending rows
 *                → `running` + `locked_at`, committed in its own tx (a
 *                second api replica skips in-flight rows, never
 *                double-runs). The claim tx NEVER spans the handler.
 *   context    — `TenantContext.run({tenantId, source:"job"})` wraps the
 *                whole per-job run; the job's `payload.tenant_id` is
 *                its only tenant pointer and must equal the row's
 *                `tenant_id` (mismatch → `failed`, never run — a
 *                tampered payload can't redirect context).
 *   heartbeat  — long handlers call `ctx.heartbeat()` to touch
 *                `locked_at`; a `running` row stale past
 *                `JOBS_STALE_SECONDS` is reclaimed to `pending`
 *                (`attempts+1`, "runner lost the claim").
 *   retry      — a handler throw attempts+1 with exponential backoff
 *                (30 s·2ⁿ capped 30 min); at `JOBS_MAX_ATTEMPTS` the row
 *                lands `failed` with `last_error` — the §11 finding
 *                channel, never silent.
 *   recurrence — `payload.intervalSeconds` reschedules `run_at` after
 *                each successful run (`cron_expr` stays the spec's
 *                declarative record — a wall-clock cron parser lands
 *                when a consumer needs it).
 *
 * The loop itself is an in-process interval driver: `tick()` enumerates
 * `listActiveTenants()` (a suspended/deleting tenant's jobs wait out
 * the state), per tenant ensures the sweep rows exist (idempotent —
 * tenants provisioned after boot acquire sweeps without a provisioning
 * touch), reclaims stale claims, claims due work, then runs each job
 * inside a fresh per-job `withTenant()` tx.
 */

export interface JobRunContext {
  /** A fresh short tenant tx per call — bookkeeping reads/writes. The
   *  runner NEVER holds a tx open across the handler: an idle tx would
   *  pin a pool connection for the handler's lifetime, and any row
   *  lock it held (e.g. a FOR UPDATE read on the job row) would
   *  deadlock every fenced write — heartbeat included — which runs on
   *  a different connection. */
  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T>;
  job: ScheduledJobRow;
  tenantId: TenantId;
  /** Touch `locked_at` in a side tx, fenced on the claim's generation
   *  — the stay-alive signal the stale reclaimer reads. A lost fence
   *  (the row was reclaimed/re-claimed) no-ops. */
  heartbeat(): Promise<void>;
}

/** `{type → handler}` — sweeps and import register onto the one
 *  contract; a claimed job of an unregistered type retries to `failed`
 *  rather than silently dropping. */
export type JobHandler = (ctx: JobRunContext) => Promise<void>;

/** Runs once when a job burns through JOBS_MAX_ATTEMPTS — the
 *  domain-side cleanup hook (e.g. a terminally-failed import job
 *  flips its still-active import_jobs row to `failed`, or the
 *  single-active index would wedge the tenant's imports forever). */
export type JobExhaustedHook = (
  job: ScheduledJobRow,
  reason: string,
) => Promise<void>;

/** The tenant-work registry the runner ensures per active tenant —
 *  each sweep's type + cadence. Consumers REGISTER the handler for the
 *  same type; the runner only guarantees the row exists. */
export const SWEEP_DEFS: readonly { type: string; intervalSeconds: number }[] =
  [
    // §3.3 — pending lifecycle events apply at their effective date.
    { type: "lifecycle.apply-pending", intervalSeconds: 900 },
    // §5.2 — document.expiring emission inside the notice windows.
    { type: "document.expiring", intervalSeconds: 86_400 },
    // 07 §8 — quarantined storage objects hard-purge after 30 days.
    { type: "file.quarantine-purge", intervalSeconds: 86_400 },
    // §11 — the drift/posture audit as a scheduled consumer.
    { type: "consistency.check", intervalSeconds: 86_400 },
    // leave.md §13 — the four daily leave sweeps (P3-T6): §4.2
    // delta-posting, §4.4 rollover, §4.5 expiry residue, §8.4 presence
    // convergence — all daily cadence, per-item tx granularity.
    { type: "leave.accrual", intervalSeconds: 86_400 },
    { type: "leave.carryover", intervalSeconds: 86_400 },
    { type: "leave.carryover-expiry", intervalSeconds: 86_400 },
    { type: "leave.presence", intervalSeconds: 86_400 },
    // workflow-reporting §7 — temporary conversion-window converger.
    // Five-minute cadence; removable once W4 (zero legacy NULL pins) is clean.
    { type: "workflow.legacy-backfill", intervalSeconds: 300 },
    // workflow-reporting §18 — the SLA reminder/timeout/escalation sweep;
    // fifteen-minute cadence is the spec table's verbatim row.
    { type: "workflow.sla", intervalSeconds: 900 },
    // workflow-reporting §14.1 — generated CSV artifacts expire at 7
    // days; the daily sweep deletes bytes + file row + linkage while
    // execution metadata stays.
    { type: "report.artifact-purge", intervalSeconds: 86_400 },
    // workflow-reporting §18 — signed webhook transmission at the one-minute cadence.
    { type: "webhook.deliver", intervalSeconds: 60 },
    // The crash-recovery net the task names: rows committed between
    // commit-time drain and a crash ride the periodic catch-up.
    { type: "outbox.drain", intervalSeconds: 60 },
    // adr/0008 — the derived catalog membership index rebuilt from the
    // tenant's authoritative principals (catalog/accounts registers it).
    { type: "membership.reconcile", intervalSeconds: 3_600 },
  ];

const MIN_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 30 * 60_000;

@Injectable()
export class JobRunnerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly log = new Logger(JobRunnerService.name);
  private readonly handlers = new Map<
    string,
    { handler: JobHandler; onExhausted?: JobExhaustedHook }
  >();
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;

  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(TENANT_DIRECTORY) private readonly directory: TenantDirectory,
    @Inject(JobRepository) private readonly jobRepo: JobRepository,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  registerHandler(
    type: string,
    handler: JobHandler,
    opts?: { onExhausted?: JobExhaustedHook },
  ): void {
    if (this.handlers.has(type)) {
      throw new Error(`job handler for '${type}' registered twice`);
    }
    this.handlers.set(type, { handler, ...opts });
  }

  onApplicationBootstrap(): void {
    // Accept the raw string too — env "false" must always mean off,
    // including boot paths that skip validateEnv and hand ConfigService
    // the unparsed process.env value.
    const enabled = this.config.get<boolean | string>(
      "JOBS_RUNNER_ENABLED",
      true,
    );
    if (enabled === false || enabled === "false") return;
    const interval = this.config.get<number>("JOBS_POLL_INTERVAL_MS", 15000);
    this.timer = setInterval(() => {
      void this.tick().catch((err: unknown) => {
        this.log.error(`job tick failed: ${String(err)}`);
      });
    }, interval);
    this.timer.unref();
    // Boot is otherwise silent — the line is what an operator checking
    // "is the scheduler on?" sees in api logs.
    this.log.log(`job runner enabled (interval=${interval}ms)`);
  }

  onApplicationShutdown(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
  }

  /** One full pass — the interval driver calls it; specs drive it
   *  directly (JOBS_RUNNER_ENABLED=false) for deterministic claims. */
  async tick(): Promise<void> {
    if (this.ticking) return; // serialized — never overlapping ticks
    this.ticking = true;
    try {
      const tenants = await this.directory.listActiveTenants();
      for (const tenant of tenants) {
        await this.tickTenant(tenant.id).catch((err: unknown) => {
          this.log.error(
            `job tick for tenant ${tenant.slug} failed: ${String(err)}`,
          );
        });
      }
    } finally {
      this.ticking = false;
    }
  }

  /** One tenant's pass — reclaim + ensure + claim + run. Public: the
   *  interval driver fans out per tenant, and DB-gated specs drive a
   *  single tenant's queue deterministically. */
  async tickTenant(tenantId: TenantId): Promise<void> {
    // Re-verify 'active' per tenant — `tick`'s list is a snapshot taken
    // before earlier tenants were processed; a tenant tombstoned
    // mid-tick (scoped erasure's committed `deleting`) must not get
    // reclaim/ensure/claim writes recreating rows the erase just
    // deleted. Cheap catalog read per tick-tenant, same port the list
    // came through.
    const tenant = await this.directory.findTenantById(tenantId);
    if (tenant === undefined || tenant.status !== "active") return;
    const staleBefore = new Date(
      Date.now() - this.config.get<number>("JOBS_STALE_SECONDS", 600) * 1000,
    );
    const batch = this.config.get<number>("JOBS_CLAIM_BATCH", 25);
    const claimed = await this.context.run(
      { tenantId, source: "job" },
      async () => {
        await this.executor.withTenant(tenantId, async (tx) => {
          await this.jobRepo.reclaimStaleJobs(tx, staleBefore);
          for (const def of SWEEP_DEFS) {
            await this.jobRepo.ensureSweepJob(
              tx,
              def.type,
              { tenant_id: tenantId, intervalSeconds: def.intervalSeconds },
              new Date(),
            );
          }
        });
        return this.executor.withTenant(tenantId, (tx) =>
          this.jobRepo.claimDueJobs(tx, new Date(), batch),
        );
      },
    );
    for (const job of claimed) {
      await this.runJob(job).catch((err: unknown) => {
        this.log.error(
          `job ${job.id} (${job.type}) run failed: ${String(err)}`,
        );
      });
    }
  }

  private async runJob(job: ScheduledJobRow): Promise<void> {
    const tenantId = job.tenantId as TenantId;
    const payloadTenant = (job.payload as Record<string, unknown> | null)
      ?.tenant_id;
    if (payloadTenant !== tenantId) {
      // Cond-11 refusal — never run a job whose only tenant pointer
      // disagrees with its row. `failed` at once: retries can't heal
      // a malformed payload.
      await this.executor.withTenant(tenantId, (tx) =>
        this.jobRepo.failJobAttempt(
          tx,
          job.id,
          `payload tenant_id '${String(payloadTenant)}' ≠ row tenant_id — refusing to run (adr/0007 cond 11)`,
          null,
        ),
      );
      return;
    }
    const entry = this.handlers.get(job.type);
    const maxAttempts = this.config.get<number>("JOBS_MAX_ATTEMPTS", 5);
    // The claim's ownership generation — the `locked_at` this run last
    // wrote. Heartbeats advance it; a stale-reclaim or a competing
    // claim revokes it (every fenced write then no-ops).
    let generation: Date | null = job.lockedAt;
    try {
      if (entry === undefined) {
        throw new Error(`no handler registered for job type '${job.type}'`);
      }
      await this.context.run({ tenantId, source: "job" }, async () => {
        // The claim committed at claim time — this run owns the row
        // only while `locked_at` still reads OUR generation. One short
        // lock-free read confirms it; the handler itself runs with NO
        // tx held open (an open tx would pin a connection for the
        // handler's lifetime, and a FOR UPDATE on the job row would
        // deadlock the heartbeat's fenced write on its own
        // connection).
        const fresh = await this.executor.withTenant(tenantId, (tx) =>
          this.jobRepo.findScheduledJobById(tx, job.id),
        );
        if (fresh === undefined || fresh.status !== "running") return;
        generation = fresh.lockedAt;
        const heartbeat = async (): Promise<void> => {
          const at = new Date();
          const touched = await this.executor.withTenant(tenantId, (hb) =>
            this.jobRepo.touchJobHeartbeat(hb, job.id, at, generation),
          );
          if (touched) generation = at;
        };
        const withTx = <T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> =>
          this.executor.withTenant(tenantId, fn);
        await entry.handler({ withTx, job: fresh, tenantId, heartbeat });
        const interval = this.payloadInterval(fresh);
        await this.executor.withTenant(tenantId, (tx) =>
          interval === null
            ? this.jobRepo.completeJob(tx, job.id, new Date(), generation)
            : this.jobRepo.rescheduleJob(
                tx,
                job.id,
                new Date(Date.now() + interval * 1000),
                new Date(),
                generation,
              ),
        );
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const exhausted = job.attempts + 1 >= maxAttempts;
      const nextRunAt = exhausted
        ? null
        : new Date(Date.now() + backoffMs(job.attempts));
      await this.executor.withTenant(tenantId, (tx) =>
        this.jobRepo.failJobAttempt(tx, job.id, reason, nextRunAt, generation),
      );
      if (exhausted) {
        this.log.error(
          `job ${job.id} (${job.type}) exhausted ${maxAttempts} attempts — failed`,
        );
        await entry?.onExhausted?.(job, reason).catch((hookErr: unknown) => {
          this.log.error(
            `job ${job.id} (${job.type}) exhaustion hook failed: ${String(hookErr)}`,
          );
        });
      }
    }
  }

  private payloadInterval(job: ScheduledJobRow): number | null {
    const v = (job.payload as Record<string, unknown> | null)?.intervalSeconds;
    return typeof v === "number" && v > 0 ? v : null;
  }
}

function backoffMs(attempts: number): number {
  return Math.min(MIN_BACKOFF_MS * 2 ** attempts, MAX_BACKOFF_MS);
}
