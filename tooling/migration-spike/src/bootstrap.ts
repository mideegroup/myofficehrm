import { config } from "./config.js";
import { connect } from "./db.js";

/**
 * BOOTSTRAP — the infra/runbook step that precedes the first migration.
 *
 * Creates the two roles, the two schemas (both owned by app_migration)
 * and the migration ledger. Deliberately NOT a numbered migration: the
 * ledger cannot record the step that creates it. Runs as the admin/
 * superuser role — the only place superuser access is legitimate.
 *
 * Ledger note: `catalog.schema_migrations` is created `SET ROLE
 * app_migration` so the migration role owns it outright — platform-owned
 * metadata, no grants to app_runtime. It is created BEFORE the
 * default-privileges safety net: the net auto-grants app_runtime full
 * DML on every table app_migration creates afterwards, so a ledger
 * created under it would silently hand the runtime role UPDATE/DELETE
 * on the migration record (Phase-0 review blocker). The explicit REVOKE
 * below heals databases bootstrapped before this ordering fix.
 */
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
         END $$`,
      ],
      [
        "role app_runtime (NOSUPERUSER NOBYPASSRLS — adr/0007 cond 2)",
        `DO $$ BEGIN
           IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_runtime') THEN
             CREATE ROLE app_runtime LOGIN NOSUPERUSER NOBYPASSRLS;
           END IF;
         END $$`,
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
  const client = await connect(config.adminUrl);
  try {
    console.log("dropping schemas + roles (scratch reset)…");
    await client.query("DROP SCHEMA IF EXISTS catalog CASCADE");
    await client.query("DROP SCHEMA IF EXISTS business CASCADE");
    await client.query("DROP ROLE IF EXISTS app_runtime");
    await client.query("DROP ROLE IF EXISTS app_migration");
    console.log("reset done — run `pnpm spike bootstrap` next");
  } finally {
    await client.end();
  }
}
