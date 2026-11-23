import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { COMPAT_DIR, config } from "./config.js";
import { connect, tx } from "./db.js";
import { dropTenantFixtures, seedTenantFixture } from "./fixtures.js";

/**
 * N/N−1 compat replay — spec 08 §3 / 14 §3, migration-runner.md §7. The
 * decided direction: OLD application code against the EXPANDED new
 * schema — during a rolling deploy the expanded schema lands first and
 * the still-running vN−1 code keeps working.
 *
 * `compat/` holds the vN−1 query surface as plain `.sql` files, replayed
 * in name order as app_runtime inside one transaction with tenant
 * context set — the same shape repository code gets from `withTenant()`.
 * Convention: when a contract-affecting expand lands, the query shapes
 * the previous release ran are added here; a replay failure means the
 * expand breaks old code — the defect expand-contract exists to catch.
 *
 * The initial file set is the Phase-1 identity surface (the first
 * release's own query shapes) — it becomes the N−1 baseline when the
 * first expand ships.
 */
export function scanCompatQueries(dir = COMPAT_DIR): {
  file: string;
  sql: string;
}[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((file) => ({ file, sql: readFileSync(join(dir, file), "utf8") }));
}

export async function compat(): Promise<void> {
  const queries = scanCompatQueries();
  if (queries.length === 0) {
    throw new Error(`no compat fixtures found in ${COMPAT_DIR}`);
  }
  const slug = "chk-compat";
  const runtime = await connect(config.runtimeUrl);
  let tenantId: string;
  try {
    const fixture = await seedTenantFixture(runtime, slug, "Compat Fixture");
    tenantId = fixture.id;
    console.log(
      `replaying the vN−1 query surface against the current schema ` +
        `(tenant=${slug}, ${queries.length} file(s))…`,
    );
    await tx(runtime, async () => {
      await runtime.query(
        "SELECT set_config('app.current_tenant_id', $1::text, true)",
        [tenantId],
      );
      for (const q of queries) {
        await runtime.query(q.sql);
        console.log(`  replayed ${q.file} ✓`);
      }
      // Probe rows the fixture writes are cleaned up with the tenant —
      // teardown below removes the whole fixture.
    });
    console.log(
      "compat: vN−1 query set replayed on the current schema — PASS " +
        "(expand-contract held: old code survives new schema)",
    );
  } finally {
    await runtime.end();
    // A replay that threw above still owes teardown — drop by slug,
    // same shape as isolation(): the fixture must not survive a
    // genuinely-failing compat run and muddy the failure signal.
    const admin = await connect(config.adminUrl);
    try {
      await dropTenantFixtures(admin, [slug]);
      console.log("teardown: compat fixture tenant removed");
    } finally {
      await admin.end();
    }
  }
}
