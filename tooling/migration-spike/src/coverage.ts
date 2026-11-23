import { config } from "./config.js";
import { connect } from "./db.js";

/**
 * Schema-policy coverage check — adr/0007 condition 4, spec 03 §11.
 *
 * Business schema: every table is tenant-scoped unless allowlisted →
 * must carry relrowsecurity + relforcerowsecurity + a policy whose
 * expression references tenant_id and app.current_tenant_id.
 *
 * Catalog schema: enumerated by an explicit known-table list — a new
 * catalog table missing from the list fails the build (platform tables
 * are named deliberately, never inferred from column absence).
 *
 * The exemption mechanism for the business schema is this allowlist —
 * in the spike it is a code constant; the productized check keeps it in
 * a reviewed config file alongside the migration set so adding an
 * exemption is a visible, reviewable change.
 */
const RLS_EXEMPTIONS: { table: string; reason: string }[] = [
  // { table: "some_reference_data", reason: "platform-global lookup set" },
];

const KNOWN_CATALOG_TABLES = ["schema_migrations", "tenants"];

export async function coverage(): Promise<boolean> {
  const client = await connect(config.migrationUrl);
  try {
    let ok = true;

    const businessTables = await client.query<{
      relname: string;
      rls: boolean;
      force: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS force
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'business' AND c.relkind = 'r'
        ORDER BY c.relname`,
    );
    const policies = await client.query<{
      tablename: string;
      expr: string;
    }>(
      `SELECT c.relname AS tablename,
              coalesce(pg_get_expr(p.polqual, p.polrelid), '') || ' ' ||
              coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') AS expr
         FROM pg_policy p
         JOIN pg_class c ON c.oid = p.polrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'business'`,
    );
    const exprByTable = new Map<string, string[]>();
    for (const p of policies.rows) {
      exprByTable.set(p.tablename, [
        ...(exprByTable.get(p.tablename) ?? []),
        p.expr,
      ]);
    }

    const exempt = new Set(RLS_EXEMPTIONS.map((e) => e.table));
    console.log("business schema — tenant-scoped posture:");
    for (const t of businessTables.rows) {
      if (exempt.has(t.relname)) {
        console.log(`  business.${t.relname}: exempt (allowlisted)`);
        continue;
      }
      const hasPolicy = (exprByTable.get(t.relname) ?? []).some(
        (e) => e.includes("tenant_id") && e.includes("app.current_tenant_id"),
      );
      const pass = t.rls && t.force && hasPolicy;
      if (!pass) ok = false;
      console.log(
        `  business.${t.relname}: rls=${t.rls} force=${t.force} ` +
          `policy=${hasPolicy ? "tenant-context" : "MISSING"} → ${pass ? "PASS" : "FAIL"}`,
      );
    }
    for (const e of RLS_EXEMPTIONS) {
      if (!businessTables.rows.some((t) => t.relname === e.table)) {
        console.log(
          `  warn: allowlist entry '${e.table}' matches no table — stale?`,
        );
      }
    }

    console.log("catalog schema — explicit enumeration:");
    const catalogTables = await client.query<{ relname: string }>(
      `SELECT c.relname
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'catalog' AND c.relkind = 'r'
        ORDER BY c.relname`,
    );
    for (const t of catalogTables.rows) {
      const known = KNOWN_CATALOG_TABLES.includes(t.relname);
      if (!known) ok = false;
      console.log(
        `  catalog.${t.relname}: ${known ? "known platform table" : "UNKNOWN — add to the enumerated list"} → ${known ? "PASS" : "FAIL"}`,
      );
    }

    console.log(
      ok
        ? "coverage: PASS"
        : "coverage: FAIL — a new tenant-scoped table without RLS+FORCE+policy breaks the build (adr/0007 cond 4)",
    );
    return ok;
  } finally {
    await client.end();
  }
}

/**
 * Demo failure — creates a business table WITHOUT a policy as
 * app_migration (the mistake the check exists to catch), runs the check
 * (expect FAIL), then drops the rogue table.
 */
export async function coverageRogue(): Promise<void> {
  const client = await connect(config.migrationUrl);
  try {
    console.log(
      "creating business.no_policy_demo WITHOUT RLS — simulating a merge that forgot the posture…",
    );
    await client.query(
      `CREATE TABLE IF NOT EXISTS business.no_policy_demo (
         tenant_id uuid NOT NULL,
         id        uuid NOT NULL,
         PRIMARY KEY (tenant_id, id)
       )`,
    );
  } finally {
    await client.end();
  }
  const ok = await coverage();
  const cleanup = await connect(config.migrationUrl);
  try {
    await cleanup.query("DROP TABLE IF EXISTS business.no_policy_demo");
    console.log("rogue table dropped");
  } finally {
    await cleanup.end();
  }
  if (ok) {
    throw new Error(
      "coverage PASSED with an unprotected business table — the check itself is broken",
    );
  }
  console.log(
    "demo: check failed as designed — re-run `pnpm spike coverage` to confirm pass",
  );
}
