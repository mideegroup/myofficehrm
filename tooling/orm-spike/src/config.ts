import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const SPIKE_DIR = join(here, "..");
export const SCRATCH_DIR = join(SPIKE_DIR, ".scratch");
export const RESULTS_DIR = join(SPIKE_DIR, "results");

/** Minimal .env reader — no dependency; real values never committed. */
function loadDotenv(): void {
  const path = join(SPIKE_DIR, ".env");
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && m[1] && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2];
    }
  }
}

loadDotenv();

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    throw new Error(
      `Missing ${name}. Copy .env.example to .env and point it at a scratch Postgres (see README).`,
    );
  }
  return v;
}

export const config = {
  /** Admin connection (provisioning DDL + scratch catalog). */
  adminUrl: required("SPIKE_ADMIN_URL"),
  /** Base URL tenant DBS hang off: `${tenantUrlBase}/${dbName}`. */
  tenantUrlBase: required("SPIKE_TENANT_URL_BASE").replace(/\/+$/, ""),
  /** Tenant DB set for footprint/latency/exhaustion. */
  tenantPrefix: "spike_t_",
  /** DB set for the migration fan-out benchmark (re-created per rep). */
  migratePrefix: "spike_m_",
  /** DB set for the kill/resume benchmark. */
  resumePrefix: "spike_r_",
  catalogDb: "spike_catalog",
  emptyTemplate: "spike_tpl_empty",
  tenantTemplate: "spike_tpl_tenant",
  tenantCount: 200,
  migrateCount: 50,
  resumeCount: 30,
} as const;

export function tenantUrl(dbName: string): string {
  return `${config.tenantUrlBase}/${dbName}`;
}

export function tenantDbName(
  i: number,
  prefix: string = config.tenantPrefix,
): string {
  return `${prefix}${String(i).padStart(3, "0")}`;
}
