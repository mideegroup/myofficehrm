import pg from "pg";

/**
 * The runtime pool registry (adr/0010): one URL-keyed pool per configured
 * cluster/database URL — never per tenant.
 *
 * Pools are keyed by connection URL: the canonical deployment points
 * `CATALOG_DATABASE_URL` and `BUSINESS_DATABASE_URL` at the same physical
 * database as the same `app_runtime` role, so both executors share ONE
 * `pg.Pool`. Split physical databases and future additional placement
 * clusters stay optional topology — each configured URL gets one pool,
 * still never per-tenant (adr/0007).
 *
 * The raw pool never leaves the construction seams: `getRuntimePool` is
 * importable only here (`shared/` executor construction) and in
 * `catalog/` (platform-executor construction). Every other bucket —
 * and the api composition root — is barred from importing it by the
 * `no-restricted-imports` symbol bans in `tooling/eslint/
 * api-boundaries.mjs` (the AGENTS.md "symbol-export gap" follow-up).
 */
const pools = new Map<string, pg.Pool>();

export function getRuntimePool(connectionString: string): pg.Pool {
  let pool = pools.get(connectionString);
  if (pool === undefined) {
    pool = new pg.Pool({
      connectionString,
      application_name: "myofficehrm-api",
    });
    pools.set(connectionString, pool);
  }
  return pool;
}

/**
 * Ends every pool the registry created — the application-shutdown path
 * (`RuntimePoolLifecycle`). Test code may call it directly to release
 * connections between suites.
 */
export async function closeRuntimePools(): Promise<void> {
  const pending = [...pools.values()].map((pool) => pool.end());
  pools.clear();
  await Promise.all(pending);
}
