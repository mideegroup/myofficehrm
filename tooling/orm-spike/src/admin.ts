import pg from "pg";

import { config, tenantDbName, tenantUrl } from "./config.js";
import { LEDGER_DDL, MIGRATION_STEPS, seedSql } from "./tenant-ddl.js";

/** Admin helpers — provisioning, scratch catalog, pg_stat_activity. */

export function adminPool(): pg.Pool {
  return new pg.Pool({
    connectionString: config.adminUrl,
    max: 5,
    application_name: "orm-spike-admin",
  });
}

export async function databaseExists(
  pool: pg.Pool,
  name: string,
): Promise<boolean> {
  const r = await pool.query<{ exists: boolean }>(
    "SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = $1) AS exists",
    [name],
  );
  return r.rows[0]?.exists ?? false;
}

/** Terminate connections then DROP (scratch DBs only). */
export async function dropDatabase(pool: pg.Pool, name: string): Promise<void> {
  await pool.query(
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
    [name],
  );
  await pool.query(`DROP DATABASE IF EXISTS "${name}"`);
}

/**
 * The real provisioning path (spec 03 §11): clone a pre-migrated
 * template via CREATE DATABASE … WITH TEMPLATE.
 */
export async function cloneFromTemplate(
  pool: pg.Pool,
  dbName: string,
  template: string,
): Promise<void> {
  await pool.query(`CREATE DATABASE "${dbName}" WITH TEMPLATE "${template}"`);
}

export async function createEmptyDatabase(
  pool: pg.Pool,
  name: string,
): Promise<void> {
  await pool.query(`CREATE DATABASE "${name}"`);
}

async function withDb<T>(
  dbName: string,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const pool = new pg.Pool({
    connectionString: tenantUrl(dbName),
    max: 2,
    application_name: "orm-spike-setup",
  });
  try {
    const client = await pool.connect();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

export async function applyLedgerAndSteps(
  dbName: string,
  upToVersion = MIGRATION_STEPS.length,
): Promise<void> {
  await withDb(dbName, async (c) => {
    await c.query(LEDGER_DDL);
    const r = await c.query<{ v: number | null }>(
      "SELECT max(version) AS v FROM _spike_schema_migrations",
    );
    const current = r.rows[0]?.v ?? 0;
    for (const step of MIGRATION_STEPS) {
      if (step.version <= current || step.version > upToVersion) continue;
      await c.query("BEGIN");
      try {
        for (const sql of step.statements) await c.query(sql);
        await c.query(
          "INSERT INTO _spike_schema_migrations (version, name) VALUES ($1, $2)",
          [step.version, step.name],
        );
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK");
        throw e;
      }
    }
  });
}

/** Scratch catalog — mirrors spec 03 §11 Tenant.schemaVersion keying. */
export async function initCatalog(pool: pg.Pool): Promise<void> {
  if (!(await databaseExists(pool, config.catalogDb))) {
    await createEmptyDatabase(pool, config.catalogDb);
  }
  await withDb(config.catalogDb, async (c) => {
    await c.query(`CREATE TABLE IF NOT EXISTS tenant (
      id             text PRIMARY KEY,
      db_name        text UNIQUE NOT NULL,
      schema_version integer NOT NULL DEFAULT 0
    )`);
  });
}

async function catalogClient(): Promise<{
  client: pg.PoolClient;
  pool: pg.Pool;
}> {
  const pool = new pg.Pool({
    connectionString: tenantUrl(config.catalogDb),
    max: 2,
    application_name: "orm-spike-catalog",
  });
  const client = await pool.connect();
  return { client, pool };
}

export async function upsertTenant(
  id: string,
  dbName: string,
  schemaVersion: number,
): Promise<void> {
  const { client, pool } = await catalogClient();
  try {
    await client.query(
      `INSERT INTO tenant (id, db_name, schema_version)
       VALUES ($1, $2, $3)
       ON CONFLICT (id) DO UPDATE SET
         db_name = EXCLUDED.db_name,
         schema_version = EXCLUDED.schema_version`,
      [id, dbName, schemaVersion],
    );
  } finally {
    client.release();
    await pool.end();
  }
}

export async function getTenantVersion(dbName: string): Promise<number> {
  const { client, pool } = await catalogClient();
  try {
    const r = await client.query<{ schema_version: number }>(
      "SELECT schema_version FROM tenant WHERE db_name = $1",
      [dbName],
    );
    return r.rows[0]?.schema_version ?? 0;
  } finally {
    client.release();
    await pool.end();
  }
}

export async function setTenantVersion(
  dbName: string,
  version: number,
): Promise<void> {
  const { client, pool } = await catalogClient();
  try {
    await client.query(
      "UPDATE tenant SET schema_version = $2 WHERE db_name = $1",
      [dbName, version],
    );
  } finally {
    client.release();
    await pool.end();
  }
}

/** Connections open against a set of DBs, from pg_stat_activity. */
export async function countConnections(
  pool: pg.Pool,
  dbNames: string[],
): Promise<number> {
  const r = await pool.query<{ count: string }>(
    "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = ANY($1::text[])",
    [dbNames],
  );
  return Number(r.rows[0]?.count ?? 0);
}

export async function appliedVersion(dbName: string): Promise<number> {
  return withDb(dbName, async (c) => {
    const r = await c.query<{ v: number | null }>(
      "SELECT max(version) AS v FROM _spike_schema_migrations",
    );
    return r.rows[0]?.v ?? 0;
  });
}

export async function appliedVersionList(dbName: string): Promise<number[]> {
  return withDb(dbName, async (c) => {
    const r = await c.query<{ version: number }>(
      "SELECT version FROM _spike_schema_migrations ORDER BY version",
    );
    return r.rows.map((x) => x.version);
  });
}

/**
 * Build the two template DBs (empty = ledger only; tenant = migrated +
 * seeded). Idempotent: existing templates are dropped and rebuilt.
 */
export async function buildTemplates(pool: pg.Pool): Promise<void> {
  for (const t of [config.emptyTemplate, config.tenantTemplate]) {
    await dropDatabase(pool, t);
    await createEmptyDatabase(pool, t);
  }
  await applyLedgerAndSteps(config.emptyTemplate, 0);
  await applyLedgerAndSteps(config.tenantTemplate);
  await withDb(config.tenantTemplate, async (c) => {
    for (const sql of seedSql()) await c.query(sql);
  });
  for (const t of [config.emptyTemplate, config.tenantTemplate]) {
    await pool.query(`ALTER DATABASE "${t}" WITH is_template true`);
  }
}

/**
 * Clone N tenant DBs from the migrated template and stamp each clone's
 * rows with its db name as tenant_id — makes cross-tenant bleed
 * detectable in the exhaustion suite.
 */
export async function provisionTenants(
  pool: pg.Pool,
  count: number,
  prefix = config.tenantPrefix,
): Promise<string[]> {
  const names: string[] = [];
  for (let i = 1; i <= count; i++) {
    const db = tenantDbName(i, prefix);
    await dropDatabase(pool, db);
    await cloneFromTemplate(pool, db, config.tenantTemplate);
    names.push(db);
    await upsertTenant(`t-${String(i).padStart(3, "0")}`, db, 5);
    if (i % 25 === 0) process.stdout.write(`  …${i}/${count} cloned\n`);
  }
  // Stamp tenant ids (batched, sequential — keeps the server happy).
  for (const db of names) {
    await withDb(db, async (c) => {
      await c.query("UPDATE employees SET tenant_id = $1", [db]);
      await c.query("UPDATE departments SET tenant_id = $1", [db]);
      await c.query("UPDATE field_group_grants SET tenant_id = $1", [db]);
    });
  }
  return names;
}

/**
 * Re-create N PRISTINE DBs (plain CREATE DATABASE — nothing inside) for
 * the `migrate deploy` candidate. Deploy refuses (P3005) on any DB that
 * already contains tables — including the bespoke runner's ledger — so
 * its natural starting state is a truly empty database; its own
 * `_prisma_migrations` ledger is created by the tool itself.
 */
export async function resetPristineDbs(
  pool: pg.Pool,
  prefix: string,
  count: number,
): Promise<string[]> {
  const names: string[] = [];
  for (let i = 1; i <= count; i++) {
    const db = `${prefix}${String(i).padStart(3, "0")}`;
    await dropDatabase(pool, db);
    await createEmptyDatabase(pool, db);
    await upsertTenant(`${prefix}${i}`, db, 0);
    names.push(db);
  }
  return names;
}

/** Re-create N empty-schema DBs (per migration-benchmark rep). */
export async function resetEmptyClones(
  pool: pg.Pool,
  prefix: string,
  count: number,
): Promise<string[]> {
  const names: string[] = [];
  for (let i = 1; i <= count; i++) {
    const db = `${prefix}${String(i).padStart(3, "0")}`;
    await dropDatabase(pool, db);
    await cloneFromTemplate(pool, db, config.emptyTemplate);
    await upsertTenant(`${prefix}${i}`, db, 0);
    names.push(db);
  }
  return names;
}

export async function listSpikeDatabases(pool: pg.Pool): Promise<string[]> {
  const r = await pool.query<{ datname: string }>(
    "SELECT datname FROM pg_database WHERE datname LIKE 'spike\\_%' ORDER BY datname",
  );
  return r.rows.map((x) => x.datname);
}
