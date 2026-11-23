import pg from "pg";

/**
 * One connection per command. SQL `RAISE NOTICE` output from migrations
 * (data-migration steps report per-tenant counts) is surfaced to the
 * console.
 */
export async function connect(url: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  // Migration files are UTF-8; a locale-derived client encoding (WIN1252
  // on this machine) can't encode every codepoint in them.
  await client.query("SET client_encoding = 'UTF8'");
  client.on("notice", (n) => console.log(`  notice: ${n.message}`));
  return client;
}

/**
 * BEGIN/COMMIT/ROLLBACK around fn — the unit of atomicity every
 * migration step and every tenant-context block uses.
 */
export async function tx<T>(
  client: pg.Client,
  fn: () => Promise<T>,
): Promise<T> {
  await client.query("BEGIN");
  try {
    const result = await fn();
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  }
}

/** Quote a value as a SQL string literal (standard_conforming_strings). */
export function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}
