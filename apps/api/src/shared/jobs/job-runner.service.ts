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
  /** The job's own tenant transaction — EVERY handler data access goes
   *  through it (cond 11). */
  tx: BusinessTx;
  job: ScheduledJobRow;
  tenantId: TenantId;
  /** Touch `locked_at` in a side tx — the stay-alive signal the stale
   *  reclaimer reads. */
  heartbeat(): Promise<void>;
}

/** `{type → handler}` — sweeps and import register onto the one
 *  contract; a claimed job of an unregistered type retries to `failed`
 *  rather than silently dropping. */
export type JobHandler = (ctx: JobRunContext) => Promise<void>;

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
    // The crash-recovery net the task names: rows committed between
    // commit-time drain and a crash ride the periodic catch-up.
    { type: "outbox.drain", intervalSeconds: 60 },
  ];

const MIN_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 30 * 60_000;

@Injectable()
export class JobRunnerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly log = new Logger(JobRunnerService.name);
  private readonly handlers = new Map<string, JobHandler>();
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;

  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(TENANT_DIRECTORY) private readonly directory: TenantDirectory,
    @Inject(JobRepository) private readonly jobRepo: JobRepository,
    private readonly config: ConfigService,
  ) {}

  registerHandler(type: string, handler: JobHandler): void {
    if (this.handlers.has(type)) {
      throw new Error(`job handler for '${type}' registered twice`);
    }
    this.handlers.set(type, handler);
  }

  onApplicationBootstrap(): void {
    if (!this.config.get<boolean>("JOBS_RUNNER_ENABLED", true)) return;
    const interval = this.config.get<number>("JOBS_POLL_INTERVAL_MS", 15000);
    this.timer = setInterval(() => {
      void this.tick().catch((err: unknown) => {
        this.log.error(`job tick failed: ${String(err)}`);
      });
    }, interval);
    this.timer.unref();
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
    const handler = this.handlers.get(job.type);
    const maxAttempts = this.config.get<number>("JOBS_MAX_ATTEMPTS", 5);
    try {
      if (handler === undefined) {
        throw new Error(`no handler registered for job type '${job.type}'`);
      }
      await this.context.run({ tenantId, source: "job" }, async () => {
        await this.executor.withTenant(tenantId, async (tx) => {
          const fresh = await this.jobRepo.findScheduledJobById(
            tx,
            job.id,
            true,
          );
          if (fresh === undefined || fresh.status !== "running") return;
          const heartbeat = async (): Promise<void> => {
            await this.executor.withTenant(tenantId, (hb) =>
              this.jobRepo.touchJobHeartbeat(hb, job.id, new Date()),
            );
          };
          await handler({ tx, job: fresh, tenantId, heartbeat });
          const interval = this.payloadInterval(fresh);
          if (interval === null) {
            await this.jobRepo.completeJob(tx, job.id, new Date());
          } else {
            await this.jobRepo.rescheduleJob(
              tx,
              job.id,
              new Date(Date.now() + interval * 1000),
              new Date(),
            );
          }
        });
      });
    } catch (err) {
      const exhausted = job.attempts + 1 >= maxAttempts;
      const nextRunAt = exhausted
        ? null
        : new Date(Date.now() + backoffMs(job.attempts));
      await this.executor.withTenant(tenantId, (tx) =>
        this.jobRepo.failJobAttempt(
          tx,
          job.id,
          err instanceof Error ? err.message : String(err),
          nextRunAt,
        ),
      );
      if (exhausted) {
        this.log.error(
          `job ${job.id} (${job.type}) exhausted ${maxAttempts} attempts — failed`,
        );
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
