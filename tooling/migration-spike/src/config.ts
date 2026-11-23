import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const SPIKE_DIR = join(here, "..");
export const MIGRATIONS_DIR = join(SPIKE_DIR, "migrations");
export const SCRATCH_DIR = join(SPIKE_DIR, ".scratch");

/** Minimal .env reader — no dependency; real values never committed. */
function loadDotenv(): void {
  const path = join(SPIKE_DIR, ".env");
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && m[1] && m[2] !== undefined && process.env[m[1]] === undefined) {
      // strip trailing ` # comment` — a `#` without preceding whitespace
      // is a legitimate value character (URL fragments, credentials)
      process.env[m[1]] = m[2].replace(/\s+#.*$/, "");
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
  /** Admin/superuser — bootstrap only, plus the invalid-evidence comparison. */
  adminUrl: required("SPIKE_ADMIN_URL"),
  /** Migration/owner role — the runner's only connection. */
  migrationUrl: required("SPIKE_MIGRATION_URL"),
  /** Runtime app role — NOSUPERUSER NOBYPASSRLS, DML only. */
  runtimeUrl: required("SPIKE_RUNTIME_URL"),
} as const;
