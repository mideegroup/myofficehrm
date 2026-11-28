import { getTableName } from "drizzle-orm";

import { config } from "./config.js";
import { loadCoverageConfig, type CoverageConfig } from "./coverage.js";
import { connect } from "./db.js";
import {
  inspectPosture,
  matchesTenantPredicate,
  type Posture,
} from "./posture.js";
import * as businessSchema from "../schema.js";

/**
 * Posture drift audit — adr/0007 condition 5, spec 14 §6. The nightly
 * `pg_policies` audit's runnable skeleton: diffs LIVE database posture
 * against the reviewed `policy-coverage.json` baseline — policies
 * (name/table/command/roles/expressions), `relrowsecurity` +
 * `relforcerowsecurity` per table, role attributes, and table- AND
 * column-level grants — and reports every deviation as a structured
 * DriftItem.
 *
 * What it catches that CI's `coverage` gate cannot: drift BETWEEN
 * builds — a hand-added policy, a manual GRANT, an ALTER ROLE …
 * BYPASSRLS, a dropped policy, a REVOKE that silently breaks
 * app_runtime. The Phase-0 review's exact failure mode (the default-
 * privileges net handing app_runtime DML on the owner-only
 * `schema_migrations` ledger — B2) is a first-class check here.
 *
 * Drift NEVER surfaces silently: `drift()` returns the structured
 * report; `assertDrift()` prints every item and throws (non-zero CLI
 * exit). The scheduler + alerting sink + ops ownership are P1-T11 —
 * this is the seam they wrap: any cron/scheduled job that runs
 * `pnpm -F @myofficehrm/db-business migrate drift` gets a zero/non-zero
 * verdict plus a machine-readable report. Runs as app_migration — the
 * catalogs it reads are visible to any login, but the owner URL keeps
 * it inside the runner's env-only credential set (cond 3).
 */

const RUNTIME_ROLE = "app_runtime";
const MIGRATION_ROLE = "app_migration";
/** The default-privileges grant set — app_runtime gets DML, nothing more. */
const EXPECTED_DML = new Set(["DELETE", "INSERT", "SELECT", "UPDATE"]);
/** bootstrap creates everything owner-only under app_migration. */
const EXPECTED_OWNER = MIGRATION_ROLE;

export type DriftKind =
  | "policy-missing" // canonical tenant policy absent on a covered table
  | "policy-unexpected" // a policy where none belongs (catalog/exempt, or extra)
  | "policy-shape" // the tenant policy deviates — renamed/recreated/edited
  | "rls-flags" // relrowsecurity/relforcerowsecurity ≠ expected
  | "table-missing" // an expected table absent from live posture — dropped
  | "table-unknown" // catalog table missing from the baseline enumeration
  | "table-owner" // relowner ≠ app_migration — a hand-created table
  | "role-missing" // app_migration/app_runtime dropped
  | "role-attrs" // rolsuper/rolbypassrls flipped (cond 2)
  | "grant-missing" // app_runtime DML revoked or incomplete
  | "grant-unexpected"; // any other non-owner grant — manual grants

export interface DriftItem {
  kind: DriftKind;
  /** e.g. `business.users`, `catalog.schema_migrations`, `role:app_runtime` */
  object: string;
  detail: string;
}

export interface DriftReport {
  ok: boolean;
  checkedAt: string;
  drifts: DriftItem[];
}

const canonicalPolicyName = (table: string): string =>
  `${table}_tenant_isolation`;

/**
 * The business tables the app expects to exist — every `src/schema.ts`
 * export except the `business` pgSchema handle itself is a table
 * (exclude it by identity — drizzle's per-table literal types don't
 * widen to a shared guard-friendly shape).
 */
type BusinessTableExport = Exclude<
  (typeof businessSchema)[keyof typeof businessSchema],
  typeof businessSchema.business
>;

function expectedBusinessTables(): string[] {
  return Object.values(businessSchema)
    .filter((v): v is BusinessTableExport => v !== businessSchema.business)
    .map((t) => getTableName(t))
    .sort();
}

function driftTable(
  t: Posture["tables"][number],
  cfg: {
    catalogTables: string[];
    exempt: Set<string>;
    grantExceptions: CoverageConfig["grantExceptions"];
  },
  drifts: DriftItem[],
  posture: Posture,
): void {
  const obj = `${t.schema}.${t.table}`;
  const isLedger = t.schema === "catalog" && t.table === "schema_migrations";
  // Baseline expectation: business tables are tenant-scoped unless
  // allowlisted; catalog tables are platform-global. Exempt business
  // tables take the catalog expectation (no RLS) — an exemption
  // waives posture, it does not change ownership/grant rules.
  const expectsRls = t.schema === "business" && !cfg.exempt.has(t.table);

  if (t.owner !== EXPECTED_OWNER) {
    drifts.push({
      kind: "table-owner",
      object: obj,
      detail: `owner=${t.owner} — expected ${EXPECTED_OWNER} (a hand-created table is drift)`,
    });
  }
  if (t.schema === "catalog" && !cfg.catalogTables.includes(t.table)) {
    drifts.push({
      kind: "table-unknown",
      object: obj,
      detail: "not enumerated in policy-coverage.json catalogTables",
    });
  }

  // RLS + FORCE flags per baseline expectation.
  if (expectsRls && !(t.rls && t.force)) {
    drifts.push({
      kind: "rls-flags",
      object: obj,
      detail: `relrowsecurity=${t.rls} relforcerowsecurity=${t.force} — expected both true`,
    });
  }
  if (!expectsRls && (t.rls || t.force)) {
    drifts.push({
      kind: "rls-flags",
      object: obj,
      detail: `relrowsecurity=${t.rls} relforcerowsecurity=${t.force} — expected both false (platform-global)`,
    });
  }

  // Policies: covered business tables carry exactly the canonical
  // tenant policy; everywhere else a policy is drift.
  const pols = posture.policies.filter(
    (p) => p.schema === t.schema && p.table === t.table,
  );
  if (expectsRls) {
    const canonical = pols.find((p) => p.name === canonicalPolicyName(t.table));
    if (pols.length === 0) {
      drifts.push({
        kind: "policy-missing",
        object: obj,
        detail: `no policy — expected ${canonicalPolicyName(t.table)} FOR ALL → PUBLIC`,
      });
    } else if (canonical === undefined) {
      drifts.push({
        kind: "policy-shape",
        object: obj,
        detail:
          `expected policy '${canonicalPolicyName(t.table)}', found ` +
          `${pols.map((p) => `'${p.name}'`).join(", ")} — a renamed/recreated policy is drift`,
      });
    } else {
      const problems: string[] = [];
      if (canonical.command !== "*") {
        problems.push(`command '${canonical.command}' (expected FOR ALL '*')`);
      }
      if (!canonical.public) problems.push("not bound to PUBLIC");
      if (!canonical.permissive) problems.push("restrictive");
      for (const [label, expr] of [
        ["USING", canonical.usingExpr],
        ["WITH CHECK", canonical.checkExpr],
      ] as const) {
        if (!matchesTenantPredicate(expr)) {
          problems.push(
            `${label} '${expr}' differs from the canonical tenant predicate`,
          );
        }
      }
      if (problems.length > 0) {
        drifts.push({
          kind: "policy-shape",
          object: obj,
          detail: `${canonical.name}: ${problems.join("; ")}`,
        });
      }
      for (const p of pols) {
        if (p !== canonical) {
          drifts.push({
            kind: "policy-unexpected",
            object: obj,
            detail: `extra policy '${p.name}' (command '${p.command}') — policies are migration-owned`,
          });
        }
      }
    }
  } else {
    for (const p of pols) {
      drifts.push({
        kind: "policy-unexpected",
        object: obj,
        detail: `policy '${p.name}' on a platform-global table — catalog/exempt tables carry none`,
      });
    }
  }

  // Grants: app_runtime holds exactly the expected privilege set on
  // every non-ledger table — the uniform DML baseline, or the table's
  // reviewed grantExceptions set (P1-T7: append-only audit chains drop
  // UPDATE/DELETE deliberately — UPDATE is the tamper vector the chain
  // exists to detect, a tail DELETE is the one it cannot prove). The
  // ledger stays owner-only; no other grantee anywhere. aclexplode
  // already excludes owner-self entries.
  const grants = posture.grants.filter(
    (g) => g.schema === t.schema && g.table === t.table,
  );
  const exception = cfg.grantExceptions[obj];
  const expectedPrivileges = new Set(
    (exception?.privileges ?? [...EXPECTED_DML]).map((p) => p.toUpperCase()),
  );
  // Column grants (attacl — the relacl-blind surface, review
  // 2026-11-28 S2): the baseline ENUMERATES the legitimate set under
  // grantExceptions[table].columns; every other column grant on the
  // table — and every grantee except app_runtime on an enumerated one —
  // is drift. A column privilege the baseline expects but the live DB
  // lacks is a silent break the same way a revoked table grant is.
  const columnGrants = posture.columnGrants.filter(
    (g) => g.schema === t.schema && g.table === t.table,
  );
  const expectedColumns = exception?.columns ?? {};
  for (const [column, privs] of Object.entries(expectedColumns)) {
    for (const priv of privs) {
      if (
        !columnGrants.some(
          (g) =>
            g.column === column &&
            g.grantee === RUNTIME_ROLE &&
            g.privilege === priv.toUpperCase(),
        )
      ) {
        drifts.push({
          kind: "grant-missing",
          object: `${obj}.${column}`,
          detail: `${RUNTIME_ROLE} lacks ${priv.toUpperCase()} on the column — a revoked column grant breaks the recorded seam`,
        });
      }
    }
  }
  for (const g of columnGrants) {
    const expected = expectedColumns[g.column] ?? [];
    if (
      g.grantee !== RUNTIME_ROLE ||
      !expected.some((p) => p.toUpperCase() === g.privilege) ||
      g.grantable
    ) {
      drifts.push({
        kind: "grant-unexpected",
        object: `${obj}.${g.column}`,
        detail: `${g.grantee} holds column-level ${g.privilege}${g.grantable ? " WITH GRANT OPTION" : ""} — column grants are migration-owned`,
      });
    }
  }
  if (isLedger) {
    for (const g of grants) {
      drifts.push({
        kind: "grant-unexpected",
        object: obj,
        detail:
          `${g.grantee} holds ${g.privilege}${g.grantable ? " WITH GRANT OPTION" : ""} ` +
          `— the migration ledger is owner-only (Phase-0 review B2)`,
      });
    }
  } else {
    for (const priv of expectedPrivileges) {
      if (
        !grants.some((g) => g.grantee === RUNTIME_ROLE && g.privilege === priv)
      ) {
        drifts.push({
          kind: "grant-missing",
          object: obj,
          detail: `${RUNTIME_ROLE} lacks ${priv} — a manual REVOKE breaks the app silently`,
        });
      }
    }
    for (const g of grants) {
      if (
        g.grantee !== RUNTIME_ROLE ||
        !expectedPrivileges.has(g.privilege) ||
        g.grantable
      ) {
        drifts.push({
          kind: "grant-unexpected",
          object: obj,
          detail: `${g.grantee} holds ${g.privilege}${g.grantable ? " WITH GRANT OPTION" : ""} — grants are migration-owned`,
        });
      }
    }
  }
}

/**
 * The pure half of the audit — posture snapshot × coverage baseline →
 * DriftItem[]. Exported for the P2-T9 consistency-check consumer: the
 * api's scheduled job inspects under app_runtime (world-readable
 * catalogs) and runs this same diff, so the job's finding surface is
 * identical to the CLI's (`last_error` carries the report).
 */
export function diffPosture(
  posture: Posture,
  cfg: CoverageConfig,
): DriftItem[] {
  const drifts: DriftItem[] = [];
  const ctx = {
    catalogTables: cfg.catalogTables,
    exempt: new Set(cfg.businessRlsExemptions.map((e) => e.table)),
    grantExceptions: cfg.grantExceptions,
  };
  for (const t of posture.tables) {
    driftTable(t, ctx, drifts, posture);
  }
  // The reverse direction too — live→baseline alone cannot see a
  // DROPPED table: it produces zero live rows to diff. Catalog
  // expectation = the baseline's catalogTables enumeration (it
  // exists precisely to name every platform table). Business has no
  // baseline enumeration by design — a NEW business table is
  // legitimate until it lacks posture — so the expected set there
  // derives from src/schema.ts, the app's own table list (the
  // enumeration source P1-T11 formalizes if a fuller baseline is
  // wanted). A dropped table is the most damaging drift class.
  const live = new Set(posture.tables.map((t) => `${t.schema}.${t.table}`));
  for (const name of cfg.catalogTables) {
    if (!live.has(`catalog.${name}`)) {
      drifts.push({
        kind: "table-missing",
        object: `catalog.${name}`,
        detail:
          "enumerated in policy-coverage.json but absent from live " +
          "posture — dropped outside a migration",
      });
    }
  }
  for (const name of expectedBusinessTables()) {
    if (!live.has(`business.${name}`)) {
      drifts.push({
        kind: "table-missing",
        object: `business.${name}`,
        detail:
          "in src/schema.ts (the app table set) but absent from live " +
          "posture — dropped outside a migration",
      });
    }
  }
  for (const role of [MIGRATION_ROLE, RUNTIME_ROLE]) {
    const r = posture.roles.find((x) => x.name === role);
    if (r === undefined) {
      drifts.push({
        kind: "role-missing",
        object: `role:${role}`,
        detail: "role absent — bootstrap posture broken",
      });
    } else if (r.super || r.bypassRls) {
      drifts.push({
        kind: "role-attrs",
        object: `role:${role}`,
        detail:
          `rolsuper=${r.super} rolbypassrls=${r.bypassRls} — both app roles ` +
          `must be NOSUPERUSER NOBYPASSRLS (adr/0007 cond 2)`,
      });
    }
  }
  return drifts;
}

export async function drift(): Promise<DriftReport> {
  const cfg = loadCoverageConfig();
  const client = await connect(config.migrationUrl);
  try {
    const posture = await inspectPosture(client);
    const drifts = diffPosture(posture, cfg);
    return {
      ok: drifts.length === 0,
      checkedAt: new Date().toISOString(),
      drifts,
    };
  } finally {
    await client.end();
  }
}

/**
 * CLI surface — prints the structured report, throws on drift
 * (non-zero exit). The report itself is the machine-readable payload
 * the P1-T11 scheduler/alert sink consumes.
 */
export async function assertDrift(): Promise<void> {
  const r = await drift();
  if (r.drifts.length === 0) {
    console.log(
      `drift: PASS — live posture matches the policy-coverage.json baseline (${r.checkedAt})`,
    );
    return;
  }
  console.log(
    `drift: FAIL — ${r.drifts.length} drift item(s) vs baseline (${r.checkedAt}):`,
  );
  for (const d of r.drifts) {
    console.log(`  [${d.kind}] ${d.object}: ${d.detail}`);
  }
  throw new Error(
    `drift audit FAIL — ${r.drifts.length} drift item(s) reported above ` +
      `(adr/0007 cond 5)`,
  );
}
