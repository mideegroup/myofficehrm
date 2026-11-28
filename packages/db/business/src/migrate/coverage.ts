import { readFileSync } from "node:fs";

import { COVERAGE_CONFIG_PATH, config } from "./config.js";
import { connect } from "./db.js";
import { inspectPosture, matchesTenantPredicate } from "./posture.js";

/**
 * Schema-policy coverage check — adr/0007 condition 4, spec 03 §11.
 *
 * Business schema: every table is tenant-scoped unless allowlisted →
 * must carry relrowsecurity + relforcerowsecurity + a policy that is
 * FOR ALL, bound to PUBLIC (covers app_runtime AND the FORCE-governed
 * owner), permissive, and whose USING + WITH CHECK expressions equal
 * the canonical tenant predicate (`matchesTenantPredicate` — structure
 * AND expression equality, never a substring match alone).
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
 *
 * The catalog/RLS introspection itself is shared with the drift audit
 * via `posture.ts` — one copy of the pg_class/pg_policy queries, never
 * a forked second version.
 */
export interface CoverageConfig {
  catalogTables: string[];
  businessRlsExemptions: { table: string; reason: string }[];
  /**
   * Per-table app_runtime privilege sets replacing the uniform DML
   * default — the per-table exception the T3 posture review anticipated
   * (P1-T7: append-only audit chains — UPDATE is the tamper vector the
   * hash chain exists to detect; a tail DELETE is the one it cannot
   * prove). Keyed `schema.table`; drift asserts app_runtime holds
   * exactly the listed privileges. `columns` enumerates the table's
   * legitimate COLUMN-level grants (pg_attribute.attacl —
   * `lifecycle_events.applied_at`, `compensation_records.effective_to`):
   * the baseline records them so any OTHER column grant on a protected
   * column is drift (review 2026-11-28 S2 — the relacl-only inspector
   * missed this surface in both directions).
   */
  grantExceptions: Record<
    string,
    { privileges: string[]; columns?: Record<string, string[]>; reason: string }
  >;
}

export function loadCoverageConfig(): CoverageConfig {
  const raw = JSON.parse(readFileSync(COVERAGE_CONFIG_PATH, "utf8")) as {
    catalogTables?: unknown;
    businessRlsExemptions?: unknown;
    grantExceptions?: unknown;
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
  const grantExceptions = raw.grantExceptions ?? {};
  if (
    typeof grantExceptions !== "object" ||
    grantExceptions === null ||
    Array.isArray(grantExceptions)
  ) {
    throw new Error(
      "policy-coverage.json: grantExceptions must be an object keyed " +
        "'schema.table'",
    );
  }
  for (const [table, e] of Object.entries(
    grantExceptions as Record<
      string,
      { privileges?: unknown; columns?: unknown; reason?: unknown }
    >,
  )) {
    if (
      !Array.isArray(e.privileges) ||
      !e.privileges.every((p) => typeof p === "string") ||
      typeof e.reason !== "string"
    ) {
      throw new Error(
        `policy-coverage.json: grantExceptions['${table}'] needs ` +
          `{ privileges: string[], reason }`,
      );
    }
    if (e.columns !== undefined) {
      if (
        typeof e.columns !== "object" ||
        e.columns === null ||
        Array.isArray(e.columns) ||
        !Object.values(e.columns).every(
          (ps) => Array.isArray(ps) && ps.every((p) => typeof p === "string"),
        )
      ) {
        throw new Error(
          `policy-coverage.json: grantExceptions['${table}'].columns ` +
            `must map column names to privilege string[]`,
        );
      }
    }
  }
  return {
    catalogTables: raw.catalogTables as string[],
    businessRlsExemptions: exemptions as { table: string; reason: string }[],
    grantExceptions: grantExceptions as CoverageConfig["grantExceptions"],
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
    const posture = await inspectPosture(client);
    const businessTables = posture.tables.filter(
      (t) => t.schema === "business",
    );
    const catalogTables = posture.tables.filter((t) => t.schema === "catalog");
    // Policy structure, not just expression text: FOR ALL command
    // (polcmd '*'), bound to PUBLIC (covers app_runtime AND the
    // FORCE-governed owner), permissive, and USING/WITH CHECK
    // expressions equal to the canonical tenant predicate.
    const polsByTable = new Map<string, typeof posture.policies>();
    for (const p of posture.policies) {
      const key = `${p.schema}.${p.table}`;
      polsByTable.set(key, [...(polsByTable.get(key) ?? []), p]);
    }

    const exempt = new Map(
      cfg.businessRlsExemptions.map((e) => [e.table, e.reason]),
    );
    console.log("business schema — tenant-scoped posture:");
    for (const t of businessTables) {
      const reason = exempt.get(t.table);
      if (reason !== undefined) {
        console.log(`  business.${t.table}: exempt (${reason})`);
        continue;
      }
      const tenantPolicy = (polsByTable.get(`business.${t.table}`) ?? []).find(
        (p) =>
          p.command === "*" &&
          p.public &&
          p.permissive &&
          matchesTenantPredicate(p.usingExpr) &&
          matchesTenantPredicate(p.checkExpr),
      );
      const pass = t.rls && t.force && tenantPolicy !== undefined;
      console.log(
        `  business.${t.table}: rls=${t.rls} force=${t.force} ` +
          `policy=${tenantPolicy === undefined ? "MISSING" : `${tenantPolicy.name} FOR ALL → PUBLIC`} → ${pass ? "PASS" : "FAIL"}`,
      );
      if (!pass) {
        failures.push(
          `business.${t.table}: rls=${t.rls} force=${t.force} ` +
            `tenant-policy=${tenantPolicy === undefined ? "missing" : "wrong shape"}`,
        );
      }
    }
    for (const e of cfg.businessRlsExemptions) {
      if (!businessTables.some((t) => t.table === e.table)) {
        console.log(
          `  warn: allowlist entry '${e.table}' matches no table — stale?`,
        );
      }
    }

    console.log("catalog schema — enumerated, platform-global (NO RLS):");
    for (const t of catalogTables) {
      const known = cfg.catalogTables.includes(t.table);
      const pols = polsByTable.get(`catalog.${t.table}`) ?? [];
      // Platform-global means NO RLS, NO FORCE, NO policy — a catalog
      // table that merely escapes the business check isn't enough.
      const pass = known && !t.rls && !t.force && pols.length === 0;
      console.log(
        `  catalog.${t.table}: ` +
          `${known ? "known" : "UNKNOWN — add to the enumerated list"}, ` +
          `rls=${t.rls} force=${t.force} policies=${pols.length} → ${pass ? "PASS" : "FAIL"}`,
      );
      if (!pass) {
        failures.push(
          `catalog.${t.table}: ${known ? "" : "not enumerated + "}` +
            `rls=${t.rls} force=${t.force} policies=${pols.length}`,
        );
      }
    }
    // The reverse direction too — an enumerated catalog table absent
    // from live posture is a dropped table; the enumeration exists to
    // name it.
    for (const name of cfg.catalogTables) {
      if (!catalogTables.some((t) => t.table === name)) {
        console.log(`  catalog.${name}: MISSING from live posture → FAIL`);
        failures.push(
          `catalog.${name}: enumerated but absent live — dropped table?`,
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
