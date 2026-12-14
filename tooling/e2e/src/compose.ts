import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { COMPOSE_PROJECT } from "./e2e-env.js";

const execFileAsync = promisify(execFile);

// Anchored to THIS package — playwright runs with tooling/e2e as cwd,
// so relative compose paths would break. The env file ships inside the
// package; the compose file is the repo root's canonical install.
const PACKAGE_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const COMPOSE_FILE = path.join(PACKAGE_DIR, "..", "..", "docker-compose.yml");
const COMPOSE_OVERRIDE = path.join(PACKAGE_DIR, "compose.override.yml");
const COMPOSE_ENV_FILE = path.join(PACKAGE_DIR, "compose.env");

/**
 * `docker compose -p e2e` invocations — the same project name, compose
 * files (canonical + lane override), and env file the CI lane uses, so
 * a local `docker compose up` run and the harness agree on the fixture.
 */
export async function composeExec(
  service: string,
  args: string[],
): Promise<string> {
  const { stdout } = await execFileAsync(
    "docker",
    [
      "compose",
      "-p",
      COMPOSE_PROJECT,
      "-f",
      COMPOSE_FILE,
      "-f",
      COMPOSE_OVERRIDE,
      "--env-file",
      COMPOSE_ENV_FILE,
      "exec",
      "-T",
      service,
      ...args,
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  return stdout;
}

/** Restart one lane service through the same compose binding. The auth
 *  rate limiter is deliberately process-memory (single-instance phase
 *  posture), so this — not SQL — is the honest bucket reset seam. */
export async function composeRestart(service: string): Promise<void> {
  await execFileAsync(
    "docker",
    [
      "compose",
      "-p",
      COMPOSE_PROJECT,
      "-f",
      COMPOSE_FILE,
      "-f",
      COMPOSE_OVERRIDE,
      "--env-file",
      COMPOSE_ENV_FILE,
      "restart",
      service,
    ],
    { maxBuffer: 1024 * 1024 },
  );
}

/**
 * The scripted provisioning path (P1-T5 — the same seam operators use):
 * `node dist/provision.js` inside the api container boots the real
 * module graph against the lane env. Output is the ProvisionResult
 * JSON; exit 0 = `active`.
 */
export async function provisionTenant(input: {
  slug: string;
  name: string;
  adminEmail: string;
  adminDisplayName: string;
  setupToken: string;
}): Promise<{
  outcome: string;
  tenantId: string;
  slug: string;
  inviteToken?: string;
}> {
  const stdout = await composeExec("api", [
    "node",
    "dist/provision.js",
    "--slug",
    input.slug,
    "--name",
    input.name,
    "--email",
    input.adminEmail,
    "--display-name",
    input.adminDisplayName,
    "--setup-token",
    input.setupToken,
  ]);
  return parseCliJson(stdout, "provision");
}

/** The CLI logs at warn+ to stdout around the pretty-printed result —
 *  the top-level `{` at column 0 is unambiguous (nested braces are
 *  indented; log lines never start with a brace). */
function parseCliJson<T>(stdout: string, label: string): T {
  const start = stdout.search(/^\{/m);
  if (start < 0) {
    throw new Error(`${label} produced no JSON result:\n${stdout}`);
  }
  return JSON.parse(stdout.slice(start)) as T;
}

/**
 * Headless tenant-invite issuance — the same `dist/invite.js` operator
 * seam a Noop-mailer install uses. adr/0008 invitations must already
 * belong to an invited principal, so planting a bare user_tokens row is
 * no longer a usable fixture; this creates/reuses the principal through
 * the real graph and returns the raw token (a fixture credential).
 */
export async function inviteUser(input: {
  tenantSlug: string;
  email: string;
  displayName: string;
}): Promise<{ userId: string; token: string; expiresAt: string }> {
  const stdout = await composeExec("api", [
    "node",
    "dist/invite.js",
    "invite",
    "--tenant",
    input.tenantSlug,
    "--email",
    input.email,
    "--display-name",
    input.displayName,
  ]);
  return parseCliJson(stdout, "invite");
}

/** Mints the catalog Account password-reset token through the real
 *  operator seam (adr/0008 — reset tokens no longer live in
 *  business.user_tokens). */
export async function resetPasswordToken(input: {
  email: string;
}): Promise<{ accountId: string; token: string; expiresAt: string }> {
  const stdout = await composeExec("api", [
    "node",
    "dist/invite.js",
    "reset",
    "--email",
    input.email,
  ]);
  return parseCliJson(stdout, "password reset");
}

/**
 * A fixture SQL statement via the postgres superuser — RLS does not
 * constrain fixtures (superusers bypass policies; the lane's psql is
 * not the app role). Used only where no honest CLI/API seam exists
 * (role grants and catalog-state reset); credential issuance itself
 * goes through `dist/invite.js` above.
 *
 * `psql` is a TAGGED TEMPLATE: every interpolated `${value}` is emitted
 * as an escaped SQL string literal (single-quote doubling), so callers
 * can never smuggle unescaped input into the statement — today's values
 * are pinned constants, and the shape stays safe when a non-constant
 * lands. SQL structure/keywords belong in the template literal itself.
 */
export async function psql(
  strings: TemplateStringsArray,
  ...values: string[]
): Promise<string> {
  const sql = strings.reduce(
    (out, chunk, i) =>
      out +
      chunk +
      (i < values.length ? `'${values[i]!.replaceAll("'", "''")}'` : ""),
    "",
  );
  return (
    await composeExec("postgres", [
      "psql",
      "-U",
      "postgres",
      "-d",
      "e2e",
      "-v",
      "ON_ERROR_STOP=1",
      "-tA",
      "-c",
      sql,
    ])
  ).trim();
}
