import { describe, expect, it } from "vitest";

import { getTableColumns, getTableName } from "drizzle-orm";

import * as businessSchema from "./schema.js";
import {
  ERASURE_BUSINESS_ENTRIES,
  ERASURE_CATALOG_ENTRIES,
  ERASURE_MANIFEST,
} from "./erasure-manifest.js";
import { loadCoverageConfig } from "./migrate/coverage.js";

/**
 * The manifest coverage test (P2-T14): the enumerated-posture rule
 * made executable. A business-schema table missing from
 * `ERASURE_MANIFEST` is a FAILURE, not a silence — the same contract
 * `policy-coverage.json` holds for RLS. Phase-3 cards registering a
 * new `employeeId`-keyed table must land a manifest entry in the same
 * change or this test goes red.
 *
 * Runs without a database — the registry is static configuration.
 */

type BusinessTableExport = Exclude<
  (typeof businessSchema)[keyof typeof businessSchema],
  typeof businessSchema.business
>;

function schemaTables(): Map<string, BusinessTableExport> {
  const map = new Map<string, BusinessTableExport>();
  for (const v of Object.values(businessSchema)) {
    if (v === businessSchema.business) continue;
    map.set(getTableName(v as BusinessTableExport), v as BusinessTableExport);
  }
  return map;
}

function columnNames(table: BusinessTableExport): Set<string> {
  return new Set(Object.values(getTableColumns(table)).map((c) => c.name));
}

describe("erasure manifest (adr/0007 cond 12)", () => {
  it("covers every business-schema table — a missing entry fails", () => {
    const schema = schemaTables();
    const registered = new Set(ERASURE_BUSINESS_ENTRIES.map((e) => e.table));
    const missing = [...schema.keys()].filter((t) => !registered.has(t));
    expect(
      missing,
      `business tables with no erasure disposition: ${missing.join(", ")}`,
    ).toEqual([]);
    const stale = [...registered].filter((t) => !schema.has(t));
    expect(
      stale,
      `manifest entries naming non-schema tables: ${stale.join(", ")}`,
    ).toEqual([]);
    expect(registered.size).toBe(ERASURE_BUSINESS_ENTRIES.length);
  });

  it("covers every catalog table the coverage config enumerates", () => {
    const { catalogTables } = loadCoverageConfig();
    const registered = new Set(ERASURE_CATALOG_ENTRIES.map((e) => e.table));
    const missing = catalogTables.filter((t) => !registered.has(t));
    expect(
      missing,
      `catalog tables with no erasure disposition: ${missing.join(", ")}`,
    ).toEqual([]);
    // catalog tables never enter the business list either.
    const business = new Set(ERASURE_BUSINESS_ENTRIES.map((e) => e.table));
    expect(catalogTables.filter((t) => business.has(t))).toEqual([]);
  });

  it("Account erasure (adr/0008): every account child precedes platform_users and is a delete; the Account itself tombstones", () => {
    const order = ERASURE_CATALOG_ENTRIES.map((e) => e.table);
    const accountRules = ERASURE_CATALOG_ENTRIES.flatMap((e) =>
      (e.subject ?? [])
        .filter((r) => r.scope === "account")
        .map((r) => ({ table: e.table, rule: r })),
    );
    const accountTables = accountRules.map((r) => r.table);
    for (const child of [
      "tenant_memberships",
      "user_identities",
      "platform_sessions",
      "account_emails",
      "account_tokens",
      "account_password_history",
      "mfa_recovery_codes",
      "platform_operator_grants",
    ]) {
      const rule = accountRules.find((r) => r.table === child)?.rule;
      expect(rule, `${child}: account-scope rule`).toBeDefined();
      expect(rule!.mode).toBe("delete");
      expect(order.indexOf(child)).toBeLessThan(
        order.indexOf("platform_users"),
      );
    }
    expect(
      accountRules.find((r) => r.table === "platform_users")?.rule.mode,
    ).toBe("anonymize");
    expect(
      accountRules.find((r) => r.table === "account_auth_events")?.rule.via
        .kind,
    ).toBe("account_auth_identity");
    // The global chain + platform key material are never touched.
    expect(accountTables).not.toContain("platform_audit_logs");
    expect(accountTables).not.toContain("platform_deks");
    // Accounts belong to people, not tenants (14 §2).
    expect(
      ERASURE_CATALOG_ENTRIES.find((e) => e.table === "platform_users")?.tenant,
    ).toBe("exempt");
  });

  it("subject:user erasure removes the principal's membership index row", () => {
    const memberships = ERASURE_CATALOG_ENTRIES.find(
      (e) => e.table === "tenant_memberships",
    );
    expect(memberships?.tenant).toBe("delete");
    expect(
      memberships?.subject?.some(
        (r) => r.scope === "user" && r.via.kind === "membership",
      ),
    ).toBe(true);
    // The retired per-tenant credential tables are gone from the manifest.
    const business = ERASURE_BUSINESS_ENTRIES.map((e) => e.table);
    for (const gone of [
      "password_history",
      "mfa_recovery_codes",
      "password_policies",
    ]) {
      expect(business).not.toContain(gone);
    }
    expect(Object.keys(ERASURE_MANIFEST.encryptedColumns)).not.toContain(
      "users.totp_secret",
    );
  });

  it("exempt dispositions carry a reason", () => {
    for (const e of [...ERASURE_BUSINESS_ENTRIES, ...ERASURE_CATALOG_ENTRIES]) {
      if (e.tenant === "exempt") {
        expect(e.reason, `${e.table}: exempt needs a reason`).toBeTruthy();
      }
    }
  });

  it("selfNull + subjectRelease + via.column name real columns", () => {
    const schema = schemaTables();
    for (const e of ERASURE_BUSINESS_ENTRIES) {
      const table = schema.get(e.table);
      expect(table, `${e.table}: schema table`).toBeDefined();
      const cols = columnNames(table!);
      for (const col of e.selfNull ?? []) {
        expect(cols.has(col), `${e.table}.${col} (selfNull)`).toBe(true);
      }
      for (const rule of e.subject ?? []) {
        if (rule.via.kind === "column") {
          expect(
            cols.has(rule.via.column),
            `${e.table}.${rule.via.column} (subject via)`,
          ).toBe(true);
        }
        // `column` rules must hit the subject id they reference.
        if (rule.via.kind === "column" && rule.scope === "employee") {
          expect(
            rule.via.column === "employee_id" || cols.has(rule.via.column),
          ).toBe(true);
        }
      }
    }
    for (const rel of ERASURE_MANIFEST.subjectRelease) {
      const table = schema.get(rel.table);
      expect(table, `subjectRelease ${rel.table}`).toBeDefined();
      expect(
        columnNames(table!).has(rel.column),
        `subjectRelease ${rel.table}.${rel.column}`,
      ).toBe(true);
    }
  });

  it("releases every inbound employee authority pointer on workflow tasks", () => {
    const released = ERASURE_MANIFEST.subjectRelease
      .filter(
        (rel) => rel.scope === "employee" && rel.table === "workflow_tasks",
      )
      .map((rel) => rel.column);
    expect(released).toEqual(
      expect.arrayContaining([
        "assignee_employee_id",
        "escalated_to_employee_id",
      ]),
    );
  });

  it("encryptedColumns name the EncryptedField union's business set", () => {
    for (const qualified of Object.keys(ERASURE_MANIFEST.encryptedColumns)) {
      const [table, column] = qualified.split(".");
      const t = schemaTables().get(table!);
      expect(t, `encryptedColumns ${table}`).toBeDefined();
      expect(
        columnNames(t!).has(column!),
        `encryptedColumns ${qualified}`,
      ).toBe(true);
    }
  });

  it("FK-order invariants the delete walk relies on", () => {
    const order = ERASURE_BUSINESS_ENTRIES.map((e) => e.table);
    const pos = (t: string) => order.indexOf(t);
    // Referenced entities die after their referents (RESTRICT set).
    for (const [dependent, referent] of [
      ["employments", "employees"],
      ["employees", "users"],
      ["employee_documents", "file_objects"],
      ["employee_documents", "employees"],
      ["employee_qualifications", "file_objects"],
      ["employee_skills", "skills"],
      ["employee_qualifications", "qualification_types"],
      ["terminations", "employments"],
      ["scope_group_members", "scope_groups"],
      ["user_roles", "scope_groups"],
      ["user_roles", "users"],
      ["import_jobs", "file_objects"],
      ["positions", "departments"],
      ["positions", "grades"],
      ["departments", "legal_entities"],
      ["cost_centers", "legal_entities"],
      ["holidays", "holiday_calendars"],
      ["addresses", "employees"],
      ["tax_identifiers", "employees"],
      ["bank_accounts", "employees"],
      ["compensation_records", "employees"],
      ["sessions", "users"],
      ["user_tokens", "users"],
      ["api_keys", "users"],
      // P3-T1 — the leave/workflow/notification set: children precede
      // their referents. workflow_tasks→instances is CASCADE but the
      // pair ordering holds anyway (the walk deletes tasks before the
      // instance mass-delete); leave_requests must precede the
      // workflow_instances they RESTRICT AND the file_objects their
      // attachments RESTRICT.
      ["workflow_tasks", "workflow_instances"],
      ["workflow_transitions", "workflow_nodes"],
      ["workflow_transitions", "workflow_versions"],
      ["workflow_nodes", "workflow_versions"],
      ["workflow_versions", "workflow_definitions"],
      ["workflow_instances", "workflow_definitions"],
      ["leave_requests", "workflow_instances"],
      ["leave_requests", "leave_types"],
      ["leave_requests", "employees"],
      ["leave_requests", "file_objects"],
      ["leave_adjustments", "employees"],
      ["leave_adjustments", "leave_types"],
      ["leave_entitlements", "employees"],
      ["leave_entitlements", "leave_types"],
      ["leave_entitlements", "leave_policies"],
      ["leave_balances", "employees"],
      ["leave_balances", "leave_types"],
      ["leave_policies", "leave_types"],
      ["notifications", "users"],
      ["notification_preferences", "users"],
      // P4-T1 — the studio config set (config-engine §15): children
      // precede their parent version rows (CASCADE — the ordering is
      // belt-and-braces, same as workflow_tasks→instances), and
      // form_fields MUST precede custom_field_definitions because the
      // RESTRICT composite FK gates the def's delete on zero
      // references.
      ["form_fields", "form_sections"],
      ["form_fields", "custom_field_definitions"],
      ["form_sections", "form_definitions"],
      ["menu_items", "menu_definitions"],
      ["dashboard_widgets", "dashboard_definitions"],
      ["theme_tokens", "theme_definitions"],
    ] as const) {
      expect(
        pos(dependent),
        `${dependent} must precede ${referent}`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        pos(referent),
        `${referent} must be registered`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        pos(dependent) < pos(referent),
        `${dependent} (pos ${pos(dependent)}) must precede ${referent} (pos ${pos(referent)})`,
      ).toBe(true);
    }
    // selfNull tables list the self-FK columns the walk NULLs first.
    const selfNull = new Map(
      ERASURE_BUSINESS_ENTRIES.filter((e) => e.selfNull !== undefined).map(
        (e) => [e.table, e.selfNull],
      ),
    );
    expect(selfNull.get("employees")).toContain("manager_id");
    expect(selfNull.get("departments")).toContain("parent_department_id");
    expect(selfNull.get("legal_entities")).toContain("parent_entity_id");
    // users self-references are deliberately absent too: adr/0009 uses
    // NO ACTION there precisely so owner-tier teardown deletes the whole
    // principal set in one statement rather than pre-nulling actor tails.
    expect(selfNull.has("users")).toBe(false);
    // users is the referent of every actor FK — every other business
    // table's rows must be gone before the principal delete runs.
    expect(pos("users")).toBe(
      Math.max(
        ...ERASURE_BUSINESS_ENTRIES.filter((e) => e.tenant === "delete").map(
          (e) => pos(e.table),
        ),
      ),
    );
    // supersedes_id is deliberately absent: the compensation_records CHECK
    // ((reason='correction') = (supersedes_id IS NOT NULL)) rejects
    // the NULL — the NO ACTION self-FK passes on a whole-set delete.
    expect(selfNull.has("compensation_records")).toBe(false);
  });
});
