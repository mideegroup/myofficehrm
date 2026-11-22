import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import pgMod from "pg";

import { appliedVersion, getTenantVersion, setTenantVersion } from "./admin.js";
import { SPIKE_DIR, tenantUrl } from "./config.js";
import { makeRegistry, type Candidate } from "./registry.js";
import { MIGRATION_STEPS } from "./tenant-ddl.js";

/**
 * Migration runner — mirrors roadmap §6 / spec 14 §3: numbered
 * expand-contract steps, keyed on Tenant.schemaVersion (scratch
 * catalog), applied per-tenant in a transaction, resumable by
 * construction, sequential fan-out (no version skipping).
 */

export interface DbMigrateResult {
  dbName: string;
  fromVersion: number;
  toVersion: number;
  ms: number;
  stepsApplied: number;
}

export interface FanOutResult {
  runner: string;
  totalMs: number;
  perDb: DbMigrateResult[];
  failures: { dbName: string; error: string }[];
}

const TARGET_VERSION = MIGRATION_STEPS.length;

async function migrateOneDb(
  client: {
    query<T = Record<string, unknown>>(
      sql: string,
      params?: unknown[],
    ): Promise<T[]>;
    withTransaction<T>(
      fn: (q: {
        exec(sql: string, params?: unknown[]): Promise<number>;
      }) => Promise<T>,
    ): Promise<T>;
  },
  dbName: string,
  crash?: { atTenantIndex: number; index: number },
): Promise<DbMigrateResult> {
  const t0 = performance.now();
  const rows = await client.query<{ version: number }>(
    "SELECT version FROM _spike_schema_migrations ORDER BY version",
  );
  let current = rows[rows.length - 1]?.version ?? 0;
  const fromVersion = current;
  let stepsApplied = 0;

  for (const step of MIGRATION_STEPS) {
    if (step.version <= current) continue;
    await client.withTransaction(async (q) => {
      for (const sql of step.statements) {
        await q.exec(sql);
        // Kill switch: die mid-transaction so the driver drops the
        // connection and Postgres rolls back — the honest simulation
        // of a runner process killed mid-fan-out.
        if (crash && crash.index === crash.atTenantIndex) {
          process.exit(3);
        }
      }
      await q.exec(
        "INSERT INTO _spike_schema_migrations (version, name) VALUES ($1, $2)",
        [step.version, step.name],
      );
    });
    current = step.version;
    stepsApplied++;
    await setTenantVersion(dbName, current);
  }

  return {
    dbName,
    fromVersion,
    toVersion: current,
    ms: performance.now() - t0,
    stepsApplied,
  };
}

/**
 * Sequential fan-out through the tenant registry — identical code path
 * for both ORM candidates (the runner is bespoke either way, roadmap
 * §4). `killAtTenant` (1-based) crashes mid-transaction on that DB.
 */
export async function runFanOut(
  candidate: Candidate,
  dbNames: string[],
  opts: { killAtTenant?: number; poolMax?: number } = {},
): Promise<FanOutResult> {
  const registry = makeRegistry(candidate, { poolMax: opts.poolMax ?? 5 });
  const perDb: DbMigrateResult[] = [];
  const failures: FanOutResult["failures"] = [];
  const t0 = performance.now();
  try {
    for (const [i, dbName] of dbNames.entries()) {
      try {
        const client = await registry.getClient(dbName);
        const crash =
          opts.killAtTenant !== undefined
            ? { atTenantIndex: opts.killAtTenant, index: i + 1 }
            : undefined;
        perDb.push(await migrateOneDb(client, dbName, crash));
      } catch (e) {
        failures.push({
          dbName,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
  } finally {
    await registry.closeAll();
  }
  return {
    runner: `${candidate}-runner`,
    totalMs: performance.now() - t0,
    perDb,
    failures,
  };
}

// ── prisma migrate deploy (CLI shell-out per DB — roadmap §4's path) ──

function prismaCli(): string {
  return process.platform === "win32" ? "prisma.cmd" : "prisma";
}

export function runPrismaCli(
  args: string[],
  dbName: string,
): Promise<{ code: number; ms: number; output: string }> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const child = spawn(
      prismaCli(),
      [...args, "--schema", "prisma/schema.prisma"],
      {
        cwd: SPIKE_DIR,
        env: {
          ...process.env,
          SPIKE_DEPLOY_URL: tenantUrl(dbName),
        },
        shell: process.platform === "win32",
      },
    );
    let output = "";
    child.stdout.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr.on("data", (d: Buffer) => (output += d.toString()));
    child.on("error", reject);
    child.on("close", (code) =>
      resolve({ code: code ?? -1, ms: performance.now() - t0, output }),
    );
  });
}

/** `migrate deploy` per tenant DB, sequentially — the documented path. */
export async function runMigrateDeployFanOut(
  dbNames: string[],
): Promise<FanOutResult> {
  const perDb: DbMigrateResult[] = [];
  const failures: FanOutResult["failures"] = [];
  const t0 = performance.now();
  for (const dbName of dbNames) {
    const r = await runPrismaCli(["migrate", "deploy"], dbName);
    if (r.code === 0) {
      perDb.push({
        dbName,
        fromVersion: await getTenantVersion(dbName),
        toVersion: TARGET_VERSION,
        ms: r.ms,
        stepsApplied: TARGET_VERSION - (await getTenantVersion(dbName)),
      });
      await setTenantVersion(dbName, TARGET_VERSION);
    } else {
      failures.push({ dbName, error: r.output.slice(-400) });
    }
  }
  return {
    runner: "prisma-migrate-deploy",
    totalMs: performance.now() - t0,
    perDb,
    failures,
  };
}

/** Convergence check: every DB at target, ledger contiguous 1..target. */
export async function verifyConverged(
  dbNames: string[],
): Promise<{ ok: boolean; detail: string[] }> {
  const detail: string[] = [];
  let ok = true;
  for (const dbName of dbNames) {
    const v = await appliedVersion(dbName);
    const cv = await getTenantVersion(dbName);
    if (v !== TARGET_VERSION || cv !== TARGET_VERSION) {
      ok = false;
      detail.push(`${dbName}: ledger=${v} catalog=${cv}`);
    }
  }
  return { ok, detail };
}

/**
 * Convergence check for the `migrate deploy` path — Prisma keeps its own
 * `_prisma_migrations` ledger (the `_spike_schema_migrations` table is
 * the bespoke runner's, so it stays empty here). Success = all step
 * migrations applied, none failed.
 */
export async function verifyDeployConverged(
  dbNames: string[],
): Promise<{ ok: boolean; detail: string[] }> {
  const detail: string[] = [];
  let ok = true;
  for (const dbName of dbNames) {
    const c = new pgMod.Client({ connectionString: tenantUrl(dbName) });
    await c.connect();
    try {
      const hasLedger = await c.query<{ ok: boolean }>(
        "SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS ok",
      );
      if (!hasLedger.rows[0]?.ok) {
        ok = false;
        detail.push(`${dbName}: no _prisma_migrations ledger`);
        continue;
      }
      const r = await c.query<{ finished: string; failed: string }>(
        `SELECT
           count(*) FILTER (WHERE finished_at IS NOT NULL)::int AS finished,
           count(*) FILTER (WHERE finished_at IS NULL)::int    AS failed
         FROM _prisma_migrations`,
      );
      const finished = Number(r.rows[0]?.finished ?? 0);
      const failed = Number(r.rows[0]?.failed ?? 0);
      const cv = await getTenantVersion(dbName);
      if (
        finished !== TARGET_VERSION ||
        failed !== 0 ||
        cv !== TARGET_VERSION
      ) {
        ok = false;
        detail.push(
          `${dbName}: applied=${finished} failed=${failed} catalog=${cv}`,
        );
      }
    } finally {
      await c.end();
    }
  }
  return { ok, detail };
}
