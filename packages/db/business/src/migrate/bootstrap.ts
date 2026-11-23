import type pg from "pg";

import { config, optional } from "./config.js";
import { connect, sqlString } from "./db.js";

/**
 * BOOTSTRAP — the infra/runbook step that precedes the first migration.
 *
 * Creates the two roles, the two schemas (both owned by app_migration)
 * and the migration ledger. Deliberately NOT a numbered migration: the
 * ledger cannot record the step that creates it. Runs as the admin/
 * superuser role — the only place superuser access is legitimate
 * (migration-runner.md §3).
 *
 * Ledger note: `catalog.schema_migrations` is created `SET ROLE
 * app_migration` so the migration role owns it outright — platform-owned
 * metadata, no grants to app_runtime. It is created BEFORE the
 * default-privileges safety net: the net auto-grants app_runtime full
 * DML on every table app_migration creates afterwards, so a ledger
 * created under it would silently hand the runtime role UPDATE/DELETE
 * on the migration record (Phase-0 review blocker B2). The explicit
 * REVOKE below heals databases bootstrapped before this ordering fix.
 *
 * Role passwords: bootstrap derives them from the MIGRATION_DATABASE_URL
 * / BUSINESS_DATABASE_URL password components when present — self-host
 * and compose need scram auth; trust-auth fixtures carry no password
 * and the roles stay passwordless (local/CI). The URL username must
 * match the expected role — a mismatch fails fast.
 */

/** Extract (user, password) from a postgres URL; null when unset. */
function urlCredential(
  envName: string,
  url: string | undefined,
): { user: string; password: string | null } | null {
  if (url === undefined) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`bootstrap: ${envName} is not a parseable URL`);
  }
  return {
    user: decodeURIComponent(u.username),
    password: u.password === "" ? null : decodeURIComponent(u.password),
  };
}

async function applyRolePassword(
  client: pg.Client,
  role: "app_migration" | "app_runtime",
  cred: { user: string; password: string | null },
  envName: string,
): Promise<void> {
  if (cred.user !== role) {
    throw new Error(
      `bootstrap: ${envName} user is '${cred.user}' — expected '${role}'. ` +
        `The URL identifies the role whose password bootstrap manages.`,
    );
  }
  if (cred.password === null) {
    console.log(
      `bootstrap: ${envName} carries no password — ${role} stays ` +
        `passwordless (trust-auth fixture; set one for password auth)`,
    );
    return;
  }
  await client.query(
    `ALTER ROLE ${role} WITH PASSWORD ${sqlString(cred.password)}`,
  );
  console.log(`bootstrap: ${role} password set from ${envName}`);
}

export async function bootstrap(): Promise<void> {
  const client = await connect(config.adminUrl);
  try {
    const steps: [string, string][] = [
      [
        "role app_migration (owner class — runs migrations, never runtime)",
        `DO $$ BEGIN
           IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_migration') THEN
             -- explicit NOSUPERUSER NOBYPASSRLS is load-bearing, not a
             -- default: it is what forces per-tenant iteration in data
             -- migrations (migration-runner.md D8).
             CREATE ROLE app_migration LOGIN NOSUPERUSER NOBYPASSRLS;
           END IF;
         END $$;
         -- heals a pre-existing role created with the wrong attributes —
         -- NOSUPERUSER NOBYPASSRLS is the asserted posture either way
         ALTER ROLE app_migration NOSUPERUSER NOBYPASSRLS`,
      ],
      [
        "role app_runtime (NOSUPERUSER NOBYPASSRLS — adr/0007 cond 2)",
        `DO $$ BEGIN
           IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_runtime') THEN
             CREATE ROLE app_runtime LOGIN NOSUPERUSER NOBYPASSRLS;
           END IF;
         END $$;
         ALTER ROLE app_runtime NOSUPERUSER NOBYPASSRLS`,
      ],
      [
        "schema catalog (owner app_migration)",
        "CREATE SCHEMA IF NOT EXISTS catalog AUTHORIZATION app_migration",
      ],
      [
        "schema business (owner app_migration)",
        "CREATE SCHEMA IF NOT EXISTS business AUTHORIZATION app_migration",
      ],
      [
        "schema usage → app_runtime",
        `GRANT USAGE ON SCHEMA catalog TO app_runtime;
         GRANT USAGE ON SCHEMA business TO app_runtime`,
      ],
      [
        "ledger catalog.schema_migrations (as app_migration, BEFORE the default-privileges net — owner-only)",
        `SET ROLE app_migration;
         CREATE TABLE IF NOT EXISTS catalog.schema_migrations (
           version       integer     NOT NULL,
           attempt       integer     NOT NULL,
           name          text        NOT NULL,
           target_schema text        NOT NULL CHECK (target_schema IN ('catalog', 'business')),
           checksum      text        NOT NULL,
           status        text        NOT NULL CHECK (status IN ('applied', 'failed')),
           error         text,
           duration_ms   numeric,
           applied_at    timestamptz NOT NULL DEFAULT now(),
           PRIMARY KEY (version, attempt)
         );
         RESET ROLE;
         -- heals pre-fix databases where the net already granted runtime DML
         REVOKE ALL ON catalog.schema_migrations FROM app_runtime`,
      ],
      [
        "default privileges safety net — every table app_migration later creates auto-grants DML to app_runtime (the ledger predates the net and stays owner-only)",
        `ALTER DEFAULT PRIVILEGES FOR ROLE app_migration IN SCHEMA catalog
           GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
         ALTER DEFAULT PRIVILEGES FOR ROLE app_migration IN SCHEMA business
           GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime`,
      ],
    ];
    for (const [label, sql] of steps) {
      console.log(`bootstrap: ${label}`);
      await client.query(sql);
    }

    // Role credentials — derived from the connection URLs when they
    // carry passwords (self-host/compose scram auth). Trust-auth
    // fixtures carry none and the roles stay passwordless.
    const migrationCred = urlCredential(
      "MIGRATION_DATABASE_URL",
      optional("MIGRATION_DATABASE_URL"),
    );
    const runtimeCred = urlCredential(
      "BUSINESS_DATABASE_URL",
      optional("BUSINESS_DATABASE_URL"),
    );
    if (migrationCred) {
      await applyRolePassword(
        client,
        "app_migration",
        migrationCred,
        "MIGRATION_DATABASE_URL",
      );
    }
    if (runtimeCred) {
      await applyRolePassword(
        client,
        "app_runtime",
        runtimeCred,
        "BUSINESS_DATABASE_URL",
      );
    }

    // Post-bootstrap assertions — the role flags and ledger ACL are
    // verified, not trusted. A role pre-created with the wrong flags, or
    // a ledger reachable by app_runtime, fails the run.
    const roles = await client.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>(
      `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles
        WHERE rolname IN ('app_migration', 'app_runtime') ORDER BY rolname`,
    );
    for (const r of roles.rows) {
      if (r.rolsuper || r.rolbypassrls) {
        throw new Error(
          `bootstrap FAIL: ${r.rolname} has rolsuper=${r.rolsuper} ` +
            `rolbypassrls=${r.rolbypassrls} — both app roles must be ` +
            `NOSUPERUSER NOBYPASSRLS (adr/0007 cond 2)`,
        );
      }
      console.log(`assert: ${r.rolname} rolsuper=false rolbypassrls=false ✓`);
    }

    const acl = await client.query<{
      sel: boolean;
      ins: boolean;
      upd: boolean;
      del: boolean;
    }>(
      `SELECT has_table_privilege('app_runtime', 'catalog.schema_migrations', 'SELECT') AS sel,
              has_table_privilege('app_runtime', 'catalog.schema_migrations', 'INSERT') AS ins,
              has_table_privilege('app_runtime', 'catalog.schema_migrations', 'UPDATE') AS upd,
              has_table_privilege('app_runtime', 'catalog.schema_migrations', 'DELETE') AS del`,
    );
    const p = acl.rows[0];
    if (p === undefined || p.sel || p.ins || p.upd || p.del) {
      throw new Error(
        `bootstrap FAIL: app_runtime privileges on catalog.schema_migrations ` +
          `— SELECT=${p?.sel} INSERT=${p?.ins} UPDATE=${p?.upd} DELETE=${p?.del}; ` +
          `the ledger is owner-only (no runtime grants)`,
      );
    }
    console.log(
      "assert: app_runtime has NO privileges on catalog.schema_migrations (owner-only ledger) ✓",
    );
    console.log("bootstrap complete — migrations may now run as app_migration");
  } finally {
    await client.end();
  }
}

/** Scratch reset — drops everything bootstrap/apply created. */
export async function reset(): Promise<void> {
  if (optional("MIGRATION_RESET_OK") !== "1") {
    throw new Error(
      "reset drops the catalog + business schemas and both app roles — " +
        "set MIGRATION_RESET_OK=1 to confirm (scratch/dev databases only)",
    );
  }
  const client = await connect(config.adminUrl);
  try {
    console.log("dropping schemas + roles (scratch reset)…");
    await client.query("DROP SCHEMA IF EXISTS catalog CASCADE");
    await client.query("DROP SCHEMA IF EXISTS business CASCADE");
    await client.query("DROP ROLE IF EXISTS app_runtime");
    await client.query("DROP ROLE IF EXISTS app_migration");
    console.log("reset done — run `migrate bootstrap` next");
  } finally {
    await client.end();
  }
}
