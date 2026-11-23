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
 * metadata, no grants to app_runtime.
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
        "default privileges safety net — every table app_migration later creates auto-grants DML to app_runtime",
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
    console.log(
      "bootstrap: ledger catalog.schema_migrations (created as app_migration — owner-only, no runtime grants)",
    );
    await client.query("SET ROLE app_migration");
    await client.query(`CREATE TABLE IF NOT EXISTS catalog.schema_migrations (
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
      )`);
    await client.query("RESET ROLE");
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
