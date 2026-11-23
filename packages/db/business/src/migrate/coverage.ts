import { readFileSync } from "node:fs";

import { COVERAGE_CONFIG_PATH, config } from "./config.js";
import { connect } from "./db.js";

/**
 * Schema-policy coverage check — adr/0007 condition 4, spec 03 §11.
 *
 * Business schema: every table is tenant-scoped unless allowlisted →
 * must carry relrowsecurity + relforcerowsecurity + a policy that is
 * FOR ALL, bound to PUBLIC (covers app_runtime AND the FORCE-governed
 * owner), permissive, and references tenant_id + app.current_tenant_id
 * in both USING and WITH CHECK — structure AND expression, not a
 * substring match alone.
 *
 * Catalog schema: enumerated by an explicit known-table list — a new
 * catalog table missing from the list fails the build (platform tables
 * are named deliberately, never inferred from column absence). Catalog
 * tables must also be RLS-free: no relrowsecurity, no FORCE, no
 * policies — platform-global is asserted, not merely the absence of a
 * business check.
 *
 * Both lists live in `migrations/policy-coverage.json` — the reviewed
 * allowlist config beside the migration set. Adding an exemption or a
 * catalog table without updating it is a visible, reviewable change.
 */
interface CoverageConfig {
  catalogTables: string[];
  businessRlsExemptions: { table: string; reason: string }[];
}

export function loadCoverageConfig(): CoverageConfig {
  const raw = JSON.parse(readFileSync(COVERAGE_CONFIG_PATH, "utf8")) as {
    catalogTables?: unknown;
    businessRlsExemptions?: unknown;
  };
  if (!Array.isArray(raw.catalogTables)) {
    throw new Error("policy-coverage.json: catalogTables must be an array");
  }
  const exemptions = raw.businessRlsExemptions ?? [];
  if (!Array.isArray(exemptions)) {
    throw new Error(
      "policy-coverage.json: businessRlsExemptions must be an array",
    );
  }
  for (const e of exemptions as { table?: unknown; reason?: unknown }[]) {
    if (typeof e.table !== "string" || typeof e.reason !== "string") {
      throw new Error(
        "policy-coverage.json: every exemption needs { table, reason }",
      );
    }
  }
  return {
    catalogTables: raw.catalogTables as string[],
    businessRlsExemptions: exemptions as { table: string; reason: string }[],
  };
}

export interface CoverageResult {
  ok: boolean;
  failures: string[];
}

export async function coverage(): Promise<CoverageResult> {
  const cfg = loadCoverageConfig();
  const client = await connect(config.migrationUrl);
  const failures: string[] = [];
  try {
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
    // Policy structure, not just expression text: FOR ALL command
    // (polcmd '*'), bound to PUBLIC (polroles {0} — every role incl.
    // app_runtime AND the FORCE-governed owner), permissive, and an
    // expression that references the tenant column + the context GUC.
    const policies = await client.query<{
      tablename: string;
      polname: string;
      polcmd: string;
      permissive: boolean;
      public: boolean;
      using_expr: string;
      check_expr: string;
    }>(
      `SELECT c.relname AS tablename, p.polname, p.polcmd,
              p.polpermissive AS permissive,
              (p.polroles = '{0}'::oid[]) AS public,
              coalesce(pg_get_expr(p.polqual, p.polrelid), '') AS using_expr,
              coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') AS check_expr
         FROM pg_policy p
         JOIN pg_class c ON c.oid = p.polrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('business', 'catalog')`,
    );
    const polsByTable = new Map<string, typeof policies.rows>();
    for (const p of policies.rows) {
      polsByTable.set(p.tablename, [
        ...(polsByTable.get(p.tablename) ?? []),
        p,
      ]);
    }

    const exempt = new Map(
      cfg.businessRlsExemptions.map((e) => [e.table, e.reason]),
    );
    console.log("business schema — tenant-scoped posture:");
    for (const t of businessTables.rows) {
      const reason = exempt.get(t.relname);
      if (reason !== undefined) {
        console.log(`  business.${t.relname}: exempt (${reason})`);
        continue;
      }
      const tenantPolicy = (polsByTable.get(t.relname) ?? []).find(
        (p) =>
          p.polcmd === "*" &&
          p.public &&
          p.permissive &&
          p.using_expr.includes("tenant_id") &&
          p.using_expr.includes("app.current_tenant_id") &&
          p.check_expr.includes("tenant_id") &&
          p.check_expr.includes("app.current_tenant_id"),
      );
      const pass = t.rls && t.force && tenantPolicy !== undefined;
      console.log(
        `  business.${t.relname}: rls=${t.rls} force=${t.force} ` +
          `policy=${tenantPolicy === undefined ? "MISSING" : `${tenantPolicy.polname} FOR ALL → PUBLIC`} → ${pass ? "PASS" : "FAIL"}`,
      );
      if (!pass) {
        failures.push(
          `business.${t.relname}: rls=${t.rls} force=${t.force} ` +
            `tenant-policy=${tenantPolicy === undefined ? "missing" : "wrong shape"}`,
        );
      }
    }
    for (const e of cfg.businessRlsExemptions) {
      if (!businessTables.rows.some((t) => t.relname === e.table)) {
        console.log(
          `  warn: allowlist entry '${e.table}' matches no table — stale?`,
        );
      }
    }

    console.log("catalog schema — enumerated, platform-global (NO RLS):");
    const catalogTables = await client.query<{
      relname: string;
      rls: boolean;
      force: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS force
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'catalog' AND c.relkind = 'r'
        ORDER BY c.relname`,
    );
    for (const t of catalogTables.rows) {
      const known = cfg.catalogTables.includes(t.relname);
      const pols = polsByTable.get(t.relname) ?? [];
      // Platform-global means NO RLS, NO FORCE, NO policy — a catalog
      // table that merely escapes the business check isn't enough.
      const pass = known && !t.rls && !t.force && pols.length === 0;
      console.log(
        `  catalog.${t.relname}: ` +
          `${known ? "known" : "UNKNOWN — add to the enumerated list"}, ` +
          `rls=${t.rls} force=${t.force} policies=${pols.length} → ${pass ? "PASS" : "FAIL"}`,
      );
      if (!pass) {
        failures.push(
          `catalog.${t.relname}: ${known ? "" : "not enumerated + "}` +
            `rls=${t.rls} force=${t.force} policies=${pols.length}`,
        );
      }
    }

    console.log(
      failures.length === 0
        ? "coverage: PASS"
        : "coverage: FAIL — a new tenant-scoped table without RLS+FORCE+policy breaks the build (adr/0007 cond 4)",
    );
    return { ok: failures.length === 0, failures };
  } finally {
    await client.end();
  }
}

/** CLI/test surface — throws a summary error when coverage fails. */
export async function assertCoverage(): Promise<void> {
  const r = await coverage();
  if (!r.ok) {
    throw new Error(`coverage FAIL:\n  ${r.failures.join("\n  ")}`);
  }
}
