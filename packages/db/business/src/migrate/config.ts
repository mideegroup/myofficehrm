import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const PACKAGE_DIR = join(here, "..", "..");
export const MIGRATIONS_DIR = join(PACKAGE_DIR, "migrations");
export const COMPAT_DIR = join(PACKAGE_DIR, "compat");
export const COVERAGE_CONFIG_PATH = join(
  MIGRATIONS_DIR,
  "policy-coverage.json",
);
export const REPO_ROOT = join(PACKAGE_DIR, "..", "..");

/**
 * Minimal .env reader — no dependency; real values never committed. The
 * runner consumes the repo-root `.env` (the same file docker compose
 * interpolates); environment variables always win. Absent the file —
 * the production image, CI — env is simply the process environment:
 * connection strings are env-only by design (adr/0007 cond 3).
 */
function loadDotenv(): void {
  const path = join(REPO_ROOT, ".env");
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

/**
 * Connection strings (env-only — never config files, never wired into
 * the api runtime env, adr/0007 cond 3):
 *
 *   MIGRATION_ADMIN_URL     superuser — bootstrap only, plus the
 *                           admin leg of the isolation check. The ONLY
 *                           legitimate superuser connection (runner §3).
 *   MIGRATION_DATABASE_URL  the app_migration owner role — apply/status/
 *                           coverage; the runner's only DDL connection.
 *   BUSINESS_DATABASE_URL   the app_runtime role — the same credential
 *                           the api will use; isolation + N/N−1 checks
 *                           run through it so they exercise the
 *                           production runtime role (adr/0007 cond 9).
 *
 * Bootstrap also DERIVES role passwords from the migration/runtime URLs
 * when they carry one (self-host needs password auth; trust-auth
 * fixtures carry none and stay passwordless).
 */
export function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    throw new Error(
      `Missing ${name}. Copy .env.example to .env and point it at a Postgres ` +
        `instance (see README + .env.example for the URL set).`,
    );
  }
  return v;
}

export function optional(name: string): string | undefined {
  return process.env[name] || undefined;
}

export const config = {
  get adminUrl(): string {
    return required("MIGRATION_ADMIN_URL");
  },
  get migrationUrl(): string {
    return required("MIGRATION_DATABASE_URL");
  },
  get runtimeUrl(): string {
    return required("BUSINESS_DATABASE_URL");
  },
} as const;
