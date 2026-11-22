import { spawn } from "node:child_process";
import { cpus, totalmem, platform, release } from "node:os";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import {
  adminPool,
  appliedVersionList,
  countConnections,
  resetEmptyClones,
  resetPristineDbs,
  setTenantVersion,
} from "./admin.js";
import { config, RESULTS_DIR, SPIKE_DIR, tenantUrl } from "./config.js";
import {
  runFanOut,
  runMigrateDeployFanOut,
  runPrismaCli,
  verifyConverged,
  verifyDeployConverged,
} from "./migrate.js";
import {
  DrizzleTenantClient,
  makeRegistry,
  type Candidate,
} from "./registry.js";

/**
 * The five spike metrics (roadmap §4), with the methodology rules:
 * warmup excluded, ≥3 reps per suite, alternating candidate order,
 * cold vs warm latency separated, median + spread reported.
 */

const REPS = 3;

export interface MetricReport {
  host: Record<string, unknown>;
  suites: Record<string, unknown>;
}

export function hostInfo(): Record<string, unknown> {
  const c = cpus();
  return {
    platform: `${platform()} ${release()}`,
    cpu: c[0]?.model ?? "unknown",
    cores: c.length,
    totalMemGiB: Math.round((totalmem() / 2 ** 30) * 10) / 10,
    node: process.version,
    note: "scratch Postgres instance, defaults except port + max_connections",
  };
}

function median(xs: number[]): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2
    ? (s[mid] as number)
    : ((s[mid - 1] as number) + (s[mid as number] as number)) / 2;
}

function percentile(xs: number[], p: number): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1);
  return s[idx] as number;
}

function summarize(xs: number[]) {
  return {
    n: xs.length,
    median: round(median(xs)),
    p95: round(percentile(xs, 95)),
    min: round(Math.min(...xs)),
    max: round(Math.max(...xs)),
  };
}

function round(x: number): number {
  return Math.round(x * 100) / 100;
}

/** Alternate candidate order per rep: A,B / B,A / A,B … */
function repOrder(rep: number): Candidate[] {
  return rep % 2 === 1 ? ["prisma", "drizzle"] : ["drizzle", "prisma"];
}

function tryGc(): void {
  const g = (globalThis as { gc?: () => void }).gc;
  if (g) g();
}

// ── 1. Footprint: RSS + open connections at 10 / 50 / 200 ─────────────

interface FootprintSample {
  n: number;
  rssDeltaMB: number;
  heapDeltaMB: number;
  rssPerTenantMB: number;
  conns: number;
  connsPerTenant: number;
  releaseMs: number;
}

export async function benchFootprint(
  tenantDbs: string[],
): Promise<Record<string, FootprintSample[]>> {
  const admin = adminPool();
  const levels = [10, 50, 200];
  const out: Record<string, FootprintSample[]> = {
    prisma: [],
    drizzle: [],
  };
  try {
    for (let rep = 1; rep <= REPS; rep++) {
      for (const candidate of repOrder(rep)) {
        for (const n of levels) {
          const dbs = tenantDbs.slice(0, n);
          tryGc();
          const rss0 = process.memoryUsage().rss;
          const heap0 = process.memoryUsage().heapUsed;
          const conns0 = await countConnections(admin, dbs);

          const registry = makeRegistry(candidate);
          for (const db of dbs) {
            const client = await registry.getClient(db);
            await client.employees.listWithFieldGroup(
              "hr_admin",
              "compensation",
            );
          }
          const rss1 = process.memoryUsage().rss;
          const heap1 = process.memoryUsage().heapUsed;
          const conns1 = await countConnections(admin, dbs);

          const tClose = performance.now();
          await registry.closeAll();
          const releaseMs = performance.now() - tClose;

          out[candidate]!.push({
            n,
            rssDeltaMB: round((rss1 - rss0) / 2 ** 20),
            heapDeltaMB: round((heap1 - heap0) / 2 ** 20),
            rssPerTenantMB: round((rss1 - rss0) / 2 ** 20 / n),
            conns: conns1 - conns0,
            connsPerTenant: round((conns1 - conns0) / n),
            releaseMs: round(releaseMs),
          });
        }
      }
    }
  } finally {
    await admin.end();
  }
  return out;
}

// ── 2. p95 latency through registry-resolved clients ──────────────────

interface LatencySample {
  cold: ReturnType<typeof summarize>;
  warm: ReturnType<typeof summarize>;
}

export async function benchLatency(
  tenantDbs: string[],
): Promise<Record<string, LatencySample[]>> {
  const dbs = tenantDbs.slice(0, 50);
  const out: Record<string, LatencySample[]> = { prisma: [], drizzle: [] };
  for (let rep = 1; rep <= REPS; rep++) {
    for (const candidate of repOrder(rep)) {
      const registry = makeRegistry(candidate);
      const cold: number[] = [];
      const warm: number[] = [];
      try {
        // Cold: first call per tenant includes client init + pool connect.
        for (const db of dbs) {
          const client = await registry.getClient(db);
          const t0 = performance.now();
          await client.employees.listWithFieldGroup("hr_admin", "compensation");
          cold.push(performance.now() - t0);
        }
        // Warm: steady-state passes over all tenants, shuffled order.
        for (let pass = 0; pass < 8; pass++) {
          const order = [...dbs].sort(() => Math.random() - 0.5);
          for (const db of order) {
            const client = await registry.getClient(db);
            const t0 = performance.now();
            await client.employees.listWithFieldGroup(
              "hr_admin",
              "compensation",
            );
            warm.push(performance.now() - t0);
          }
        }
      } finally {
        await registry.closeAll();
      }
      out[candidate]!.push({ cold: summarize(cold), warm: summarize(warm) });
    }
  }
  return out;
}

// ── 3. Migration apply time — fan-out at N=10 / N=50 ──────────────────

export interface MigrateSample {
  runner: string;
  n: number;
  totalMs: number;
  perDbMedianMs: number;
  perDbMeanMs: number;
  failures: number;
}

export async function benchMigrate(
  only?: ("drizzle" | "prisma" | "deploy")[],
): Promise<MigrateSample[]> {
  const admin = adminPool();
  const samples: MigrateSample[] = [];
  const runnerOrder: string[][] = [
    ["drizzle", "prisma", "deploy"],
    ["prisma", "deploy", "drizzle"],
    ["deploy", "drizzle", "prisma"],
  ];
  try {
    for (let rep = 0; rep < REPS; rep++) {
      for (const n of [10, 50]) {
        for (const which of (runnerOrder[rep] ?? []).filter(
          (w) => !only || only.includes(w as "drizzle" | "prisma" | "deploy"),
        )) {
          // `migrate deploy` needs PRISTINE DBs — it refuses (P3005) on
          // any non-empty database, including the runner's ledger table.
          const dbs =
            which === "deploy"
              ? await resetPristineDbs(admin, config.migratePrefix, n)
              : await resetEmptyClones(admin, config.migratePrefix, n);
          const r =
            which === "deploy"
              ? await runMigrateDeployFanOut(dbs)
              : await runFanOut(which as Candidate, dbs);
          const times = r.perDb.map((x) => x.ms);
          samples.push({
            runner: r.runner,
            n,
            totalMs: round(r.totalMs),
            perDbMedianMs: round(median(times)),
            perDbMeanMs: round(
              times.reduce((a, b) => a + b, 0) / Math.max(1, times.length),
            ),
            failures: r.failures.length,
          });
        }
      }
    }
  } finally {
    await admin.end();
  }
  return samples;
}

// ── 4. Resume correctness — kill mid-fan-out, resume, converge ─────────

export interface ResumeSample {
  runner: string;
  killedAtDb: string;
  convergedAfterResume: boolean;
  extraStep: string;
  partialState: string;
}

/** Spawn a child that dies mid-transaction on tenant #killAt. */
function spawnKillableWorker(
  candidate: Candidate,
  dbs: string[],
  killAt: number,
): Promise<{ code: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--import",
        "tsx",
        "src/spike.ts",
        "worker:migrate",
        candidate,
        String(killAt),
        ...dbs,
      ],
      { cwd: SPIKE_DIR, stdio: ["ignore", "pipe", "pipe"] },
    );
    let err = "";
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0 || code === 3) resolve({ code });
      else reject(new Error(`worker exited ${code}: ${err.slice(-500)}`));
    });
  });
}

export async function benchResume(): Promise<ResumeSample[]> {
  return [...(await benchResumeRunners()), ...(await benchResumeDeploy())];
}

/** Bespoke-runner candidates: child process dies mid-transaction. */
export async function benchResumeRunners(): Promise<ResumeSample[]> {
  const admin = adminPool();
  const out: ResumeSample[] = [];
  try {
    for (const [i, candidate] of (["drizzle", "prisma"] as const).entries()) {
      const dbs = await resetEmptyClones(
        admin,
        config.resumePrefix,
        config.resumeCount,
      );
      const killAt = Math.floor(dbs.length / 2) + (i === 0 ? 0 : 3);
      // Phase A: child crashes mid-transaction on tenant #killAt.
      await spawnKillableWorker(candidate, dbs, killAt);
      const crashedDb = dbs[killAt - 1] as string;
      const partialVersions = await appliedVersionList(crashedDb);
      // Phase B: same runner resumes; must converge, no partial-apply.
      const r = await runFanOut(candidate, dbs);
      const v = await verifyConverged(dbs);
      out.push({
        runner: `${candidate}-runner`,
        killedAtDb: crashedDb,
        convergedAfterResume: v.ok && r.failures.length === 0,
        partialState: `${crashedDb} ledger at kill: [${partialVersions.join(",")}]`,
        extraStep: "none — resume is the same runner invocation",
      });
    }
  } finally {
    await admin.end();
  }
  return out;
}

/** `migrate deploy`: kill the per-tenant shell-out mid-run. */
export async function benchResumeDeploy(): Promise<ResumeSample[]> {
  const admin = adminPool();
  const out: ResumeSample[] = [];
  try {
    // Pristine DBs — deploy will not touch a non-empty database (P3005).
    const dbs = await resetPristineDbs(
      admin,
      config.resumePrefix,
      config.resumeCount,
    );
    const killAt = Math.floor(dbs.length / 2);
    const killed = await runDeployWithKill(dbs, killAt);
    const mid = await verifyDeployConverged(dbs.slice(0, killAt - 1));
    const resume = await runMigrateDeployFanOut(dbs.slice(killAt - 1));
    const v = await verifyDeployConverged(dbs);
    out.push({
      runner: "prisma-migrate-deploy",
      killedAtDb: dbs[killAt - 1] as string,
      convergedAfterResume: v.ok && mid.ok && resume.failures.length === 0,
      partialState: killed.partial,
      extraStep: killed.extraStep,
    });
  } finally {
    await admin.end();
  }
  return out;
}

async function runDeployWithKill(
  dbs: string[],
  killAt: number,
): Promise<{ partial: string; extraStep: string }> {
  for (const [i, db] of dbs.entries()) {
    if (i + 1 !== killAt) {
      const r = await runPrismaCli(["migrate", "deploy"], db);
      if (r.code !== 0) {
        return {
          partial: `deploy failed early on ${db}: ${r.output.slice(-200)}`,
          extraStep: "n/a",
        };
      }
      await setTenantVersion(db, 5);
      continue;
    }
    // Kill this deploy mid-flight, then observe + recover.
    const killed = await spawnDeployAndKill(db);
    const status = await runPrismaCli(["migrate", "status"], db);
    const failed = /failed/i.test(status.output);
    let extra = "none";
    if (failed) {
      const names = [
        ...status.output.matchAll(/`(\d+_[a-z_]+)` migration/gi),
      ].map((m) => m[1]);
      for (const name of names) {
        if (!name) continue;
        const rr = await runPrismaCli(
          ["migrate", "resolve", "--rolled-back", name],
          db,
        );
        if (rr.code !== 0) extra = `resolve failed: ${rr.output.slice(-200)}`;
        else extra = `migrate resolve --rolled-back ${name}`;
      }
    }
    return {
      partial:
        `killed mid-deploy on ${db} (exit ${killed.code}); ` +
        (failed
          ? "ledger showed a FAILED migration — required `migrate resolve`"
          : "no failed migration recorded — resume re-ran pending steps"),
      extraStep: extra,
    };
  }
  return { partial: "kill not reached", extraStep: "n/a" };
}

function spawnDeployAndKill(
  db: string,
): Promise<{ code: number; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.platform === "win32" ? "prisma.cmd" : "prisma",
      ["migrate", "deploy", "--schema", "prisma/schema.prisma"],
      {
        cwd: SPIKE_DIR,
        env: { ...process.env, SPIKE_DEPLOY_URL: tenantUrl(db) },
        shell: process.platform === "win32",
      },
    );
    let output = "";
    child.stdout.on("data", (d: Buffer) => (output += d.toString()));
    child.stderr.on("data", (d: Buffer) => (output += d.toString()));
    // ~800ms lands inside the deploy run on this host (CLI startup ≈1s,
    // five small migrations apply right after) — mid-flight, whether or
    // not it bisects a single statement. Either landing is honest data.
    setTimeout(() => child.kill(), 800);
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? -1, output }));
  });
}

// ── 5. Pool exhaustion — queueing under cap, no bleed ─────────────────

export interface ExhaustionSample {
  candidate: Candidate;
  poolMax: number;
  concurrentCalls: number;
  allResolved: boolean;
  maxInflightQueries: number;
  maxOpenConns: number;
  maxWaiting: number;
  p95Ms: number;
  bleedErrors: number;
}

export async function benchExhaustion(
  tenantDbs: string[],
): Promise<ExhaustionSample[]> {
  const admin = adminPool();
  const out: ExhaustionSample[] = [];
  try {
    for (let rep = 1; rep <= REPS; rep++) {
      for (const candidate of repOrder(rep)) {
        const poolMax = 2;
        // (a) single-tenant burst: 40 concurrent calls through a cap of 2.
        const db = tenantDbs[0] as string;
        const registry = makeRegistry(candidate, { poolMax });
        const client = await registry.getClient(db);
        const connSamples: number[] = [];
        const waitSamples: number[] = [];
        const sampler = setInterval(async () => {
          connSamples.push(await countConnections(admin, [db]));
          if (client instanceof DrizzleTenantClient) {
            waitSamples.push(client.poolStats().waitingCount);
          }
        }, 10);
        const lat: number[] = [];
        const results = await Promise.all(
          Array.from({ length: 40 }, async () => {
            const s = performance.now();
            const rows = await client.employees.listWithFieldGroup(
              "hr_admin",
              "compensation",
            );
            lat.push(performance.now() - s);
            return rows;
          }),
        );
        clearInterval(sampler);
        const allResolved =
          results.every((r) => r.length === 50) &&
          results.every((r) => r[0]?.tenantId === db);
        const bleedErrors = results.filter(
          (r) => r[0] && r[0].tenantId !== db,
        ).length;

        // (b) cross-tenant fan: 10 tenants × 8 concurrent — bleed check.
        const many = tenantDbs.slice(0, 10);
        const bleed = await Promise.all(
          many.flatMap((tenant) =>
            Array.from({ length: 8 }, async () => {
              const c = await registry.getClient(tenant);
              const rows = await c.employees.listWithFieldGroup(
                "hr_admin",
                "compensation",
              );
              return rows.every((r) => r.tenantId === tenant);
            }),
          ),
        );
        await registry.closeAll();

        out.push({
          candidate,
          poolMax,
          concurrentCalls: 40,
          allResolved: allResolved && bleed.every(Boolean),
          maxInflightQueries: client.inflight.max,
          maxOpenConns: Math.max(0, ...connSamples),
          maxWaiting: Math.max(0, ...waitSamples),
          p95Ms: round(percentile(lat, 95)),
          bleedErrors: bleedErrors + bleed.filter((x) => !x).length,
        });
      }
    }
  } finally {
    await admin.end();
  }
  return out;
}

// ── report writer ─────────────────────────────────────────────────────

export function writeReport(report: MetricReport): string {
  mkdirSync(RESULTS_DIR, { recursive: true });
  const file = join(
    RESULTS_DIR,
    `spike-${new Date().toISOString().replace(/[:.]/g, "-")}.json`,
  );
  writeFileSync(file, JSON.stringify(report, null, 2));
  return file;
}
