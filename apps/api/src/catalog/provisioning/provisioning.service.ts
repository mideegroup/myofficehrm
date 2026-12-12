import { timingSafeEqual } from "node:crypto";

import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  acquireProvisioningLock,
  activateTenant,
  claimProvisioningJob,
  countNonDeletedTenants,
  countUnfinishedProvisioningSteps,
  ensureProvisioningLedger,
  findEntitlementByTenant,
  insertEntitlement,
  insertTenant,
  isUniqueViolation,
  listProvisioningJobs,
  markProvisioningJobDone,
  markProvisioningJobFailed,
  PROVISIONING_STEPS,
  selectProvisioningJob,
  selectTenantBySlug,
  selectTenantForProvisioning,
  upsertIdentityStub,
  type PlatformExecutor,
  type PlatformTx,
  type ProvisioningStep,
  type TenantProvisioningRow,
} from "@myofficehrm/db-catalog";

import { normalizeEmail } from "../../shared/auth/password-policy.js";
import type { Env } from "../../shared/config/env.schema.js";
import { TenantSeedRepository } from "../../shared/provisioning/tenant-seed.repository.js";
import { PlatformAuditWriter } from "../audit/platform-audit-writer.js";
import { EntitlementService } from "../entitlement/entitlement.service.js";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";
import {
  provisioningConflict,
  provisioningSetupClosed,
  provisioningSetupForbidden,
} from "./errors.js";
import { WELCOME_MAILER, type WelcomeMailer } from "./welcome.js";

/**
 * Reclaim policy (spec 03 §2 ProvisioningJob, P1-T5 card):
 *  - a `running` row whose `updated_at` is older than
 *    RUNNING_STALE_AFTER_MS is reclaimable — the owner's process is
 *    presumed dead (kill between claim-commit and outcome-write);
 *  - a fresh `running` row belongs to a live runner — followers poll it
 *    up to LIVE_CLAIM_WAIT_MS, then report in-progress honestly;
 *  - `attempts` counts CLAIMS (not failures); at MAX_STEP_ATTEMPTS the
 *    row is marked `failed` and the tenant stays non-`active` — operator
 *    intervention (fix the cause, then retry) is the documented recovery.
 */
const RUNNING_STALE_AFTER_MS = 30_000;
const MAX_STEP_ATTEMPTS = 10;
const LIVE_CLAIM_WAIT_MS = 15_000;
const CLAIM_POLL_MS = 100;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export interface ProvisionInput {
  slug: string;
  name: string;
  adminEmail: string;
  adminDisplayName: string;
  region?: string | undefined;
  planCode?: string | undefined;
  /** `x-setup-token` presentation — the operator-gate credential. */
  setupToken?: string | undefined;
}

export interface ProvisionStepTrace {
  step: ProvisioningStep;
  status: string;
  attempts: number;
  error: string | null;
}

export interface ProvisionResult {
  outcome: "active" | "in-progress" | "failed";
  tenantId: string;
  slug: string;
  status: string;
  steps: ProvisionStepTrace[];
  /**
   * Live raw invite for the seeded admin — present only while the admin
   * is still `invited`. THE delivery seam until a real mailer exists:
   * treat as a credential (response-only, never logged, never stored).
   */
  inviteToken?: string | undefined;
  inviteExpiresAt?: Date | undefined;
  failedStep?: ProvisioningStep | undefined;
  error?: string | undefined;
}

/** Per-run scratch — what a step execution leaves for later steps/finalize. */
interface RunState {
  inviteToken?: string | undefined;
  inviteExpiresAt?: Date | undefined;
  error?: string | undefined;
}

export interface ProvisionOptions {
  /**
   * Verification seam mirroring the migration runner's `--kill-at`
   * (P1-T1): the run throws `ProvisioningKillSignal` as the named step
   * begins — post-claim for ledger steps, leaving the honest `running`
   * row a real kill produces. Specs only; never reachable over HTTP.
   */
  killAt?: ProvisioningStep;
}

export class ProvisioningKillSignal extends Error {
  constructor(readonly step: ProvisioningStep) {
    super(`provisioning killed at step boundary: ${step}`);
    this.name = "ProvisioningKillSignal";
  }
}

export interface SetupAccessDecisionInput {
  setupTokenConfigured: boolean;
  presentedTokenValid: boolean;
  fixedTenantConfigured: boolean;
  /**
   * A non-deleted tenant exists (ANY status — `provisioning` counts)
   * that this request does not converge on: the count excludes the
   * request's own slug, so resuming the tenant you started stays
   * allowed while a different slug is a "new tenant" — and that's what
   * the first-run window closes against.
   */
  otherTenantExists: boolean;
}

/**
 * The setup-wizard guard (spec 14 §1–2 — the wizard IS the provisioning
 * flow, and a permanently-open unauthenticated provisioner is a defect):
 *  - `PROVISIONING_SETUP_TOKEN` unset → first-run-only mode: open until
 *    a tenant exists that the request can't converge on — the window
 *    shuts when the first provisioning job is BORN (`provisioning`
 *    counts), not when it reaches `active`. A concurrent different-slug
 *    provision can't slip through the window.
 *  - token set → operator mode: a valid `x-setup-token` is always
 *    required and may provision beyond the first tenant; a
 *    fixed-tenant deployment still closes to any non-converging slug
 *    (its one tenant is the deployment's identity).
 */
export function decideSetupAccess(
  d: SetupAccessDecisionInput,
): "allow" | "closed" | "forbidden" {
  if (d.setupTokenConfigured && !d.presentedTokenValid) return "forbidden";
  if (
    d.otherTenantExists &&
    (d.fixedTenantConfigured || !d.setupTokenConfigured)
  ) {
    return "closed";
  }
  return "allow";
}

function tokenMatches(
  expected: string,
  presented: string | undefined,
): boolean {
  if (presented === undefined) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(presented);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The tenant provisioner (P1-T5) — the first module spanning BOTH
 * executors, homed in `catalog/` because the matrix leaves no other
 * legal seat: the job ledger + orchestrator + catalog-side steps run on
 * the platform executor (constructed only here); the business-side
 * `seed` step is delegated to `shared/`'s TenantSeedRepository (the
 * `withTenant()` edge), the T4-AuthRepository pattern. Orchestration in
 * the owning bucket, the cross-DB seam in `shared/`.
 *
 * Concurrency model: `catalog.provisioning_jobs` is the transaction for
 * everything outside the tenant INSERT (spec 14 §2). Steps are claimed
 * pending|failed|stale-running → running via a compare-and-set UPDATE on
 * the UNIQUE (tenant_id, step) row; only the claimer executes; followers
 * wait on the ledger and converge on the winner's outcome. The gate and
 * the tenant INSERT itself serialize on `pg_advisory_xact_lock` — the
 * count-check pre-flight is UX; the lock is the correctness layer that
 * makes "exactly one tenant is born" a theorem, not a timing hope.
 */
@Injectable()
export class ProvisioningService {
  private readonly logger = new Logger(ProvisioningService.name);

  constructor(
    @Inject(PLATFORM_EXECUTOR) private readonly platform: PlatformExecutor,
    @Inject(TenantSeedRepository) private readonly seed: TenantSeedRepository,
    @Inject(WELCOME_MAILER) private readonly welcomeMailer: WelcomeMailer,
    @Inject(ConfigService) private readonly config: ConfigService<Env, true>,
    @Inject(EntitlementService)
    private readonly entitlement: EntitlementService,
    @Inject(PlatformAuditWriter)
    private readonly audit: PlatformAuditWriter,
  ) {}

  /** Setup-wizard discovery — whether provisioning is open + how to call. */
  async setupStatus(): Promise<{
    provisioned: boolean;
    setupTokenRequired: boolean;
  }> {
    const token = this.config.get("PROVISIONING_SETUP_TOKEN", {
      infer: true,
    });
    // Any tenant (a mid-flight `provisioning` one included) means the
    // wizard already ran — first-run discovery is over.
    const exists = await this.platform.run((db) => countNonDeletedTenants(db));
    return {
      provisioned: exists > 0,
      setupTokenRequired: token !== undefined,
    };
  }

  /**
   * The setup gate. Called twice per provision: once unlocked (the UX
   * pre-check — a clean error before paying serialization), then again
   * inside the advisory-locked insert transaction (`tx`), where the
   * recount is what actually decides.
   */
  private async assertSetupAllowed(
    input: ProvisionInput,
    tx?: PlatformTx,
  ): Promise<void> {
    const configured = this.config.get("PROVISIONING_SETUP_TOKEN", {
      infer: true,
    });
    const otherTenantExists =
      tx === undefined
        ? await this.platform.run((db) =>
            countNonDeletedTenants(db, input.slug),
          )
        : await countNonDeletedTenants(tx, input.slug);
    const decision = decideSetupAccess({
      setupTokenConfigured: configured !== undefined,
      presentedTokenValid:
        configured !== undefined && tokenMatches(configured, input.setupToken),
      fixedTenantConfigured:
        this.config.get("TENANT_FIXED_ID", { infer: true }) !== undefined,
      // Excluding the request's own slug is what keeps resume/converge
      // legal after the window shuts — the count only reports tenants
      // this call would CREATE beside.
      otherTenantExists: otherTenantExists > 0,
    });
    if (decision === "forbidden") throw provisioningSetupForbidden();
    if (decision === "closed") throw provisioningSetupClosed();
  }

  /**
   * Provision (or converge) the tenant described by `input`. Same-slug
   * re-invocation is the RESUME path: the run re-enters the ledger where
   * the dead/earlier call left off and converges to `active` without
   * duplicate effects.
   */
  async provision(
    input: ProvisionInput,
    options?: ProvisionOptions,
  ): Promise<ProvisionResult> {
    // UX pre-check — a clean error before paying the serialization cost.
    await this.assertSetupAllowed(input);

    // The correctness layer: gate decision and tenant birth share ONE
    // transaction behind the advisory lock. A second racer blocks on
    // `pg_advisory_xact_lock`, re-counts after the winner's tx commits,
    // sees the first `provisioning` row as "other", and closes —
    // exactly one tenant is ever born in first-run mode. Xact-scoped:
    // the lock releases at commit/rollback, never leaks to the pool.
    let tenant: TenantProvisioningRow;
    try {
      tenant = await this.platform.transaction(async (tx) => {
        await acquireProvisioningLock(tx);
        await this.assertSetupAllowed(input, tx);
        return await this.resolveOrCreateTenant(tx, input, options);
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      tenant = await this.resolveUniqueViolationWinner(input);
    }
    // A tenant predating this card (or recovered from a partial import)
    // gains its ledger idempotently — never resets executed rows.
    await this.platform.run((db) => ensureProvisioningLedger(db, tenant.id));

    const state: RunState = {};
    const run = await this.runSteps(tenant, input, state, options);

    const trace = await this.platform.run((db) =>
      listProvisioningJobs(db, tenant.id),
    );
    const current =
      (await this.platform.run((db) =>
        selectTenantForProvisioning(db, tenant.id),
      )) ?? tenant;
    const steps = traceToSteps(trace);

    if (!run.completed) {
      const result: ProvisionResult = {
        outcome: run.failed ? "failed" : "in-progress",
        tenantId: tenant.id,
        slug: tenant.slug,
        status: current.status,
        steps,
      };
      if (run.failed) {
        result.failedStep = run.failedStep;
        result.error = run.error;
      }
      return result;
    }

    // Finalize: the still-`invited` admin needs a live raw for the
    // response — a resumed run has none in hand (the last run's raw is
    // unrecoverable by design), so re-issue (revoke+mint → one pending).
    let inviteToken = state.inviteToken;
    let inviteExpiresAt = state.inviteExpiresAt;
    const admin = await this.seed.findAdminUser(tenant.id);
    if (admin?.status === "invited" && inviteToken === undefined) {
      const issued = await this.seed.issueAdminInvite(tenant.id, admin.id);
      inviteToken = issued.raw;
      inviteExpiresAt = issued.expiresAt;
    }

    const result: ProvisionResult = {
      outcome: "active",
      tenantId: tenant.id,
      slug: tenant.slug,
      status: current.status,
      steps,
    };
    if (inviteToken !== undefined) {
      result.inviteToken = inviteToken;
      result.inviteExpiresAt = inviteExpiresAt;
    }
    return result;
  }

  // ── step 1: insertTenant ───────────────────────────────────────────

  /**
   * Resolve-or-create INSIDE the advisory-locked gate transaction — the
   * caller's `tx` holds the birth mutex, so the gate recount and this
   * insert are one atomic unit. The partial `tenants_slug_key` index
   * stays the backstop for writers outside the lock (fixtures, manual
   * ops): their 23505 aborts this tx and the caller resolves the winner.
   * Fixed deployments pin `id` to `TENANT_FIXED_ID` (resolution must see
   * the row — spec 14 §2) and reject a slug the pinned row doesn't own.
   */
  private async resolveOrCreateTenant(
    tx: PlatformTx,
    input: ProvisionInput,
    options?: ProvisionOptions,
  ): Promise<TenantProvisioningRow> {
    const fixedId = this.config.get("TENANT_FIXED_ID", { infer: true });

    if (fixedId !== undefined) {
      const existing = await selectTenantForProvisioning(tx, fixedId);
      if (existing !== undefined) {
        if (existing.slug !== input.slug) {
          throw provisioningConflict(
            `TENANT_FIXED_ID resolves slug '${existing.slug}', not '${input.slug}'`,
          );
        }
        return existing;
      }
    } else {
      const bySlug = await selectTenantBySlug(tx, input.slug);
      if (bySlug !== undefined) {
        const existing = await selectTenantForProvisioning(tx, bySlug.id);
        if (existing !== undefined) return existing;
      }
    }

    if (options?.killAt === "insertTenant") {
      throw new ProvisioningKillSignal("insertTenant");
    }

    // The insertTenant step IS this transaction — its ledger row is
    // born `done` so "tenant exists ⇒ insertTenant done" is atomic.
    const id = await insertTenant(tx, {
      ...(fixedId === undefined ? {} : { id: fixedId }),
      slug: input.slug,
      name: input.name,
      status: "provisioning",
      ...(input.region === undefined ? {} : { region: input.region }),
      ...(input.planCode === undefined ? {} : { planCode: input.planCode }),
    });
    // A tenant's birth is THE platform-domain fact — hash-chained in
    // the same commit that creates it (spec 14 §6: no silent operator
    // access; a tenant that appears without an audit row is proof a
    // write happened outside the audited path).
    await this.audit.append(tx, {
      action: "tenant.created",
      actorType: "system",
      entityType: "tenant",
      entityId: id,
      newValues: {
        slug: input.slug,
        name: input.name,
        status: "provisioning",
        ...(input.region === undefined ? {} : { region: input.region }),
        ...(input.planCode === undefined ? {} : { planCode: input.planCode }),
      },
    });
    await ensureProvisioningLedger(tx, id);
    const row = await selectTenantForProvisioning(tx, id);
    if (row === undefined) {
      throw new Error("tenant row vanished inside its create transaction");
    }
    return row;
  }

  /**
   * A 23505 escaped the locked gate transaction — only possible when the
   * conflicting row came from a writer outside the lock (provision
   * callers serialize on it). Resolve the winner by slug and converge;
   * a PK collision on a pinned id with a different slug fails honestly.
   */
  private async resolveUniqueViolationWinner(
    input: ProvisionInput,
  ): Promise<TenantProvisioningRow> {
    const winner = await this.platform.run((db) =>
      selectTenantBySlug(db, input.slug),
    );
    const row =
      winner === undefined
        ? undefined
        : await this.platform.run((db) =>
            selectTenantForProvisioning(db, winner.id),
          );
    if (row === undefined || row.slug !== input.slug) {
      throw provisioningConflict(
        `tenant id collision — a different tenant already owns the pinned id`,
      );
    }
    return row;
  }

  // ── steps 2..6: the ledger-driven runner ───────────────────────────

  /**
   * Iterate the canon order (spec 14 §2) minus `insertTenant` (born
   * done). Any runner — the original caller, a same-slug loser, an
   * operator retry — enters mid-ledger and converges; the claim is the
   * serialization, never the caller's identity.
   */
  private async runSteps(
    tenant: TenantProvisioningRow,
    input: ProvisionInput,
    state: RunState,
    options?: ProvisionOptions,
  ): Promise<{
    completed: boolean;
    failed?: boolean | undefined;
    failedStep?: ProvisioningStep | undefined;
    error?: string | undefined;
  }> {
    for (const step of PROVISIONING_STEPS.slice(1)) {
      const outcome = await this.runStep(tenant, step, input, state, options);
      if (outcome === "done") continue;
      return {
        completed: false,
        failed: outcome === "failed",
        ...(outcome === "failed"
          ? { failedStep: step, error: state.error }
          : {}),
      };
    }
    return { completed: true };
  }

  private async runStep(
    tenant: TenantProvisioningRow,
    step: ProvisioningStep,
    input: ProvisionInput,
    state: RunState,
    options?: ProvisionOptions,
  ): Promise<"done" | "failed" | "in-progress"> {
    const deadline = Date.now() + LIVE_CLAIM_WAIT_MS;

    for (;;) {
      const row = await this.platform.run((db) =>
        selectProvisioningJob(db, tenant.id, step),
      );
      if (row === undefined) {
        state.error = `ledger row missing for step ${step}`;
        return "failed";
      }
      if (row.status === "done") return "done";
      if (row.attempts >= MAX_STEP_ATTEMPTS) {
        if (row.status !== "failed") {
          await this.platform.run((db) =>
            markProvisioningJobFailed(
              db,
              tenant.id,
              step,
              "attempts cap reached — operator intervention required",
            ),
          );
        }
        state.error = "attempts cap reached";
        return "failed";
      }

      const claimed = await this.platform.run((db) =>
        claimProvisioningJob(
          db,
          tenant.id,
          step,
          new Date(Date.now() - RUNNING_STALE_AFTER_MS),
          MAX_STEP_ATTEMPTS,
        ),
      );
      if (claimed !== undefined) break; // we own the claim → execute below

      // Unclaimable = a live owner holds a fresh `running` row (a `failed`
      // or `pending` row is always claimable — a NEW provision() call is
      // the operator's retry path after fixing the cause).
      if (Date.now() >= deadline) return "in-progress";
      await sleep(CLAIM_POLL_MS);
    }

    if (options?.killAt === step) throw new ProvisioningKillSignal(step);

    try {
      await this.executeStep(tenant, step, input, state);
      await this.platform.run((db) =>
        markProvisioningJobDone(db, tenant.id, step),
      );
      return "done";
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.platform.run((db) =>
        markProvisioningJobFailed(db, tenant.id, step, message),
      );
      state.error = message;
      return "failed";
    }
  }

  /**
   * Step bodies — each idempotent or resumable: a killed step's re-run
   * is a no-op or a resume, never a duplicated effect.
   */
  private async executeStep(
    tenant: TenantProvisioningRow,
    step: ProvisioningStep,
    input: ProvisionInput,
    state: RunState,
  ): Promise<void> {
    switch (step) {
      case "seed": {
        // The business half — one `withTenant()` tx via the shared seam.
        const seeded = await this.seed.seedTenant(tenant.id, {
          email: input.adminEmail,
          normalizedEmail: normalizeEmail(input.adminEmail),
          displayName: input.adminDisplayName,
        });
        state.inviteToken = seeded.inviteToken;
        state.inviteExpiresAt = seeded.inviteExpiresAt;
        return;
      }
      case "registerStub": {
        // The stub is DERIVED from business rows (spec 00 F7 —
        // rebuildable; a reconcile job owns backfill later). It records
        // the seeded admin (role-bound lookup, not the call's input, so
        // a drifted retry input can't fork the identity).
        const admin = await this.seed.findAdminUser(tenant.id);
        if (admin === undefined) {
          throw new Error("registerStub: seeded admin user not found");
        }
        if (admin.normalizedEmail === null) {
          throw new Error("registerStub: seeded admin has no invite email");
        }
        const normalizedEmail = admin.normalizedEmail;
        await this.platform.run((db) =>
          upsertIdentityStub(db, {
            normalizedEmail,
            tenantId: tenant.id,
            userId: admin.id,
          }),
        );
        return;
      }
      case "entitlement": {
        // The catalog row (the SaaS source — written verbatim from the
        // tenant's plan; features stay resolved-flags-empty) + the first
        // TenantSetting snapshot — the P1-T6 resolver fans the source by
        // topology into the business DB here (adr/0005).
        await this.platform.transaction(async (tx) => {
          if ((await findEntitlementByTenant(tx, tenant.id)) === undefined) {
            await insertEntitlement(tx, {
              tenantId: tenant.id,
              planCode: tenant.planCode,
            });
            // The entitlement row's birth is part of the same audited
            // provisioning narrative (spec 14 §6).
            await this.audit.append(tx, {
              action: "entitlement.created",
              actorType: "system",
              entityType: "tenant",
              entityId: tenant.id,
              newValues: { planCode: tenant.planCode },
            });
          }
        });
        await this.entitlement.refreshSnapshot(tenant.id);
        return;
      }
      case "welcome": {
        // The notification side effect — behind the WELCOME_MAILER port,
        // never inlined (Noop in Phase 1; a real mailer lands via DI).
        const admin = await this.seed.findAdminUser(tenant.id);
        if (admin === undefined) {
          throw new Error("welcome: seeded admin user not found");
        }
        if (admin.email === null) {
          throw new Error("welcome: seeded admin has no contact email");
        }
        await this.welcomeMailer.sendWelcome({
          tenantId: tenant.id,
          tenantSlug: tenant.slug,
          to: admin.email,
          displayName: admin.displayName,
        });
        return;
      }
      case "activate": {
        // Guard: `active` only when every sibling step is `done` —
        // checked inside the same transaction that flips the status, so
        // a failed side effect can never leave a half-active tenant.
        await this.platform.transaction(async (tx) => {
          const unfinished = await countUnfinishedProvisioningSteps(
            tx,
            tenant.id,
            "activate",
          );
          if (unfinished > 0) {
            throw new Error(
              `activate refused: ${unfinished} prior step(s) not done`,
            );
          }
          const activated = await activateTenant(tx, tenant.id);
          if (activated === undefined) {
            const current = await selectTenantForProvisioning(tx, tenant.id);
            if (current?.status !== "active") {
              throw new Error(
                `activate refused: tenant status is '${current?.status ?? "missing"}'`,
              );
            }
            // already active — the step's idempotent no-op.
          } else {
            // The status flip is a tenant-lifecycle fact — chained in
            // the same commit it lands in.
            await this.audit.append(tx, {
              action: "tenant.activated",
              actorType: "system",
              entityType: "tenant",
              entityId: tenant.id,
              changedFields: ["status"],
              previousValues: { status: "provisioning" },
              newValues: { status: "active" },
            });
          }
        });
        return;
      }
      default:
        throw new Error(`unknown provisioning step: ${String(step)}`);
    }
  }
}

/** Ledger rows → canon-ordered trace for the response/evidence block. */
function traceToSteps(
  rows: {
    step: string;
    status: string;
    attempts: number;
    error: string | null;
  }[],
): ProvisionStepTrace[] {
  const order = new Map(PROVISIONING_STEPS.map((s, i) => [s, i] as const));
  return rows
    .slice()
    .sort(
      (a, b) =>
        (order.get(a.step as ProvisioningStep) ?? 99) -
        (order.get(b.step as ProvisioningStep) ?? 99),
    )
    .map((r) => ({
      step: r.step as ProvisioningStep,
      status: r.status,
      attempts: r.attempts,
      error: r.error,
    }));
}
