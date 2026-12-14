import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { getTableColumns, getTableName, isTable } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import * as drizzleSchema from "../schema.js";
import { MIGRATIONS_DIR } from "./config.js";

/**
 * adr/0009's structural migration gate — the uniform ownership/audit
 * tail and referential actor integrity are schema invariants, so the
 * CREATE migrations themselves are asserted here (no database needed).
 * The live-DB behavioral counterparts (CHECK matrix, FK rejection,
 * grant denial, teardown) live in `checks.test.ts`.
 */

const TAIL = [
  "rowversion",
  "created_by",
  "created_at",
  "updated_by",
  "updated_at",
  "deleted_by",
  "deleted_at",
] as const;
const EXEMPT = new Set(["iso_countries", "iso_subdivisions"]);
const STRUCTURAL_KEYWORDS = new Set([
  "primary",
  "constraint",
  "unique",
  "foreign",
  "check",
]);

interface CreateTableSql {
  file: string;
  table: string;
  body: string;
}

function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{4}_business_.*\.sql$/.test(f))
    .sort();
}

function createTables(): CreateTableSql[] {
  const out: CreateTableSql[] = [];
  for (const file of migrationFiles()) {
    const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
    for (const match of sql.matchAll(
      /CREATE TABLE business\.([a-z_][a-z0-9_]*) \(\n([\s\S]*?)\n\);/g,
    )) {
      out.push({ file, table: match[1]!, body: match[2]! });
    }
  }
  return out;
}

/** Strip `--` trailing comments before splitting. CREATE-table bodies do
 *  not carry `--` inside string literals in this migration set; the
 *  reshape's generated columns otherwise risk comment-swallowed commas. */
function withoutLineComments(sql: string): string {
  return sql
    .split("\n")
    .map((line) => line.split("--")[0])
    .join("\n");
}

function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  let quoted = false;
  const clean = withoutLineComments(body);
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!;
    if (ch === "'") {
      // PostgreSQL quotes a literal apostrophe by doubling it — consume
      // the pair without toggling twice.
      if (quoted && clean[i + 1] === "'") {
        current += ch + clean[i + 1];
        i += 1;
        continue;
      }
      quoted = !quoted;
    } else if (!quoted) {
      if (ch === "(") depth += 1;
      if (ch === ")") depth -= 1;
      if (ch === "," && depth === 0) {
        parts.push(current);
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim() !== "") parts.push(current);
  return parts;
}

function columnNames(body: string): string[] {
  const cols: string[] = [];
  for (const part of splitTopLevel(body)) {
    const trimmed = part.trim();
    const match = trimmed.match(/^(?:([a-z_][a-z0-9_]*)|"([^"]+)")\s+/);
    const name = match?.[1] ?? match?.[2];
    if (name !== undefined && !STRUCTURAL_KEYWORDS.has(name)) cols.push(name);
  }
  return cols;
}

function normalized(body: string): string {
  return body.replace(/\s+/g, " ");
}

const tables = createTables().filter((t) => !EXEMPT.has(t.table));
const allBusinessSql = migrationFiles()
  .map((f) => readFileSync(join(MIGRATIONS_DIR, f), "utf8"))
  .join("\n");

describe("adr/0009 principal + audit-tail migration structure", () => {
  it("finds the tenant-scoped business CREATE TABLE set", () => {
    // 75 tenant-scoped tables after PR-C (PR-B had 77; password_history +
    // mfa_recovery_codes moved to the catalog Account); the exact count is intentionally
    // not hard-coded — future migrations must extend the same gate, not
    // edit it away. The floor catches a parser regression that silently
    // matches nothing.
    expect(tables.length).toBeGreaterThanOrEqual(75);
    expect(tables.some((t) => t.table === "users")).toBe(true);
  });

  it.each(tables.map((t) => [t.table, t] as const))(
    "%s carries the canonical audit tail in physical order",
    (_name, table) => {
      const cols = columnNames(table.body);
      const start = cols.indexOf("rowversion");
      expect(start, `${table.file}: rowversion missing`).toBeGreaterThanOrEqual(
        0,
      );
      expect(cols.slice(start, start + TAIL.length)).toEqual([...TAIL]);
    },
  );

  it.each(tables.map((t) => [t.table, t] as const))(
    "%s declares composite actor FKs on every tail actor column",
    (_name, table) => {
      const body = normalized(table.body);
      const expectedAction = table.table === "users" ? "NO ACTION" : "RESTRICT";
      for (const col of ["created_by", "updated_by", "deleted_by"] as const) {
        const pattern = new RegExp(
          `FOREIGN KEY \\(tenant_id, ${col}\\) REFERENCES business\\.users ` +
            `\\(tenant_id, id\\) ON DELETE ${expectedAction}`,
          "i",
        );
        expect(
          pattern.test(body),
          `${table.file}: ${col} must FK to business.users ON DELETE ${expectedAction}`,
        ).toBe(true);
      }
    },
  );

  it("declares composite FKs on every named domain actor column", () => {
    const expectations: Record<string, string[]> = {
      audit_logs: ["actor_id"],
      compensation_records: ["actor_id"],
      lifecycle_events: ["actor_id"],
      terminations: ["actor_id"],
      import_jobs: ["actor_id"],
      delegations: ["actor_id"],
      leave_adjustments: ["actor_id"],
      leave_requests: ["decided_by"],
      workflow_tasks: ["decided_by", "completed_by"],
      employee_notes: ["author_id"],
      workflow_instances: ["requested_by"],
      report_executions: ["requested_by"],
      form_definitions: ["published_by"],
      menu_definitions: ["published_by"],
      dashboard_definitions: ["published_by"],
      theme_definitions: ["published_by"],
      workflow_versions: ["published_by"],
      report_definitions: ["published_by"],
      file_objects: ["uploaded_by"],
      user_tokens: ["invited_by"],
      authentication_events: ["user_id"],
      employees: ["user_id"],
    };
    const byName = new Map(tables.map((t) => [t.table, t]));
    for (const [table, cols] of Object.entries(expectations)) {
      const create = byName.get(table);
      expect(create, `${table}: CREATE TABLE missing`).toBeDefined();
      const body = normalized(create!.body);
      for (const col of cols) {
        const pattern = new RegExp(
          `FOREIGN KEY \\(tenant_id, ${col}\\) REFERENCES business\\.users ` +
            `\\(tenant_id, id\\) ON DELETE RESTRICT`,
          "i",
        );
        expect(
          pattern.test(body),
          `${table}.${col}: missing composite RESTRICT actor FK`,
        ).toBe(true);
      }
    }
  });

  it("reshapes users into credential-free tenant security principals (adr/0008)", () => {
    const create = tables.find((t) => t.table === "users");
    expect(create).toBeDefined();
    const body = normalized(create!.body);
    for (const fragment of [
      "user_type text NOT NULL DEFAULT 'user'",
      "platform_user_id uuid",
      "is_visible boolean NOT NULL DEFAULT true",
      "email text",
      "normalized_email text",
      "last_access_at timestamptz",
      "CONSTRAINT users_user_type_check CHECK (user_type IN ('user', 'api_user', 'system_job', 'support'))",
      "CONSTRAINT users_status_check CHECK (status IN ('invited', 'active', 'disabled', 'revoked'))",
      "CONSTRAINT users_nonhuman_account_check CHECK (user_type NOT IN ('api_user', 'system_job') OR platform_user_id IS NULL)",
      "CONSTRAINT users_system_job_visibility_check CHECK (user_type <> 'system_job' OR NOT is_visible)",
      "CONSTRAINT users_invited_shape_check CHECK (status <> 'invited' OR (user_type = 'user' AND platform_user_id IS NULL AND email IS NOT NULL))",
      "CONSTRAINT users_active_account_check CHECK (status <> 'active' OR user_type NOT IN ('user', 'support') OR platform_user_id IS NOT NULL)",
      "CONSTRAINT users_tenant_id_id_user_type_key UNIQUE (tenant_id, id, user_type)",
    ]) {
      expect(body).toContain(fragment);
    }
    expect(body).not.toContain("last_login_at");
    // adr/0008: credentials belong to the catalog Account — the
    // principal carries none of the retired credential bookkeeping.
    for (const column of [
      "password_hash",
      "mfa_enabled",
      "totp_secret",
      "failed_login_attempts",
      "locked_until",
      "last_password_change_at",
      "email_verified_at",
    ]) {
      expect(columnNames(create!.body)).not.toContain(column);
    }
    const file = readFileSync(
      join(MIGRATIONS_DIR, "0018_business_users.sql"),
      "utf8",
    ).replace(/\s+/g, " ");
    expect(file).toContain(
      "CREATE UNIQUE INDEX users_tenant_platform_user_key ON business.users (tenant_id, platform_user_id) WHERE platform_user_id IS NOT NULL",
    );
    expect(file).toContain(
      "CREATE UNIQUE INDEX users_tenant_normalized_email_live_key ON business.users (tenant_id, normalized_email) WHERE status <> 'revoked' AND normalized_email IS NOT NULL",
    );
    expect(file).toContain(
      "GRANT SELECT, INSERT, UPDATE ON business.users TO app_runtime",
    );
    expect(file).toContain("REVOKE DELETE ON business.users FROM app_runtime");
    expect(file).not.toContain(
      "GRANT SELECT, INSERT, UPDATE, DELETE ON business.users",
    );
  });

  it("declares user_roles.scope_type explicitly with the all/self/scoped shape and dedupe arbiter", () => {
    const create = tables.find((t) => t.table === "user_roles");
    expect(create).toBeDefined();
    const body = normalized(create!.body);
    expect(body).toContain("scope_type text NOT NULL DEFAULT 'all'");
    expect(body).toContain(
      "CONSTRAINT user_roles_scope_type_check CHECK (scope_type IN ('all', 'self', 'scoped'))",
    );
    expect(body).toMatch(
      /CONSTRAINT user_roles_scope_shape_check CHECK \( \(scope_type IN \('all', 'self'\) AND scope_department_id IS NULL AND scope_location_id IS NULL AND scope_manager_id IS NULL AND scope_group_id IS NULL\) OR \(scope_type = 'scoped' AND \(scope_department_id IS NOT NULL OR scope_location_id IS NOT NULL OR scope_manager_id IS NOT NULL OR scope_group_id IS NOT NULL\)\) \)/i,
    );
    expect(body).toContain(
      "CONSTRAINT user_roles_tenant_id_user_id_role_id_scope_key UNIQUE NULLS NOT DISTINCT ( tenant_id, user_id, role_id, scope_type, scope_department_id, scope_location_id, scope_manager_id, scope_group_id )",
    );
  });

  it("DB-enforces api_keys.user_id as an api_user principal through the generated type column", () => {
    const create = tables.find((t) => t.table === "api_keys");
    expect(create).toBeDefined();
    const body = normalized(create!.body);
    expect(body).toContain("user_id uuid NOT NULL");
    expect(body).toContain(
      "principal_type text GENERATED ALWAYS AS ('api_user') STORED",
    );
    expect(body).toMatch(
      /FOREIGN KEY \(tenant_id, user_id, principal_type\) REFERENCES business\.users \(tenant_id, id, user_type\) ON DELETE RESTRICT/i,
    );
    expect(body).not.toMatch(/\bscopes\s+jsonb\b/i);
  });

  it("drizzle mirrors every CREATE TABLE's physical column order", () => {
    const drizzleByName = new Map<string, string[]>();
    for (const value of Object.values(drizzleSchema)) {
      if (!isTable(value)) continue;
      drizzleByName.set(
        getTableName(value),
        Object.values(getTableColumns(value)).map((column) => column.name),
      );
    }
    for (const table of createTables()) {
      expect(
        drizzleByName.get(table.table),
        `${table.file}: schema.ts column order for ${table.table}`,
      ).toEqual(columnNames(table.body));
    }
    expect(drizzleByName.size).toBe(createTables().length);
  });

  it("0088 conversion is self-guaranteed and stamps the constant system principal", () => {
    const file = readFileSync(
      join(MIGRATIONS_DIR, "0088_business_workflow_leave_builtin.sql"),
      "utf8",
    ).replace(/\s+/g, " ");
    const system = "00000000-0000-0000-0000-000000000001";
    expect(file).toContain("INSERT INTO business.users");
    expect(file).toContain(`(tenant, '${system}', 'system_job', NULL, false`);
    expect(file).toContain(`'leave.request', 'leaveRequest', '${system}')`);
    expect(file).toContain(`'published', now(), '${system}', '${system}')`);
    expect(
      file.match(new RegExp(`updated_by = '${system}'`, "g")),
    ).toHaveLength(3);
    expect(file).not.toContain(
      "published_by, created_by) VALUES (tenant, definition_id, 1, 1, 'published', now(), NULL, NULL)",
    );
  });

  it("keeps actor columns free of extra indexes", () => {
    const actorCols = [
      "created_by",
      "updated_by",
      "deleted_by",
      "actor_id",
      "decided_by",
      "completed_by",
      "author_id",
      "requested_by",
      "published_by",
      "uploaded_by",
      "invited_by",
    ];
    for (const match of allBusinessSql.matchAll(
      /CREATE(?: UNIQUE)? INDEX[\s\S]*?;/g,
    )) {
      const indexSql = match[0].toLowerCase();
      for (const col of actorCols) {
        expect(indexSql.includes(col)).toBe(false);
      }
    }
  });

  it("declares the deferred user_roles scope FKs in their referent CREATE migrations", () => {
    const file = (name: string) =>
      readFileSync(join(MIGRATIONS_DIR, name), "utf8").replace(/\s+/g, " ");
    expect(file("0032_business_departments.sql")).toMatch(
      /ALTER TABLE business\.user_roles ADD CONSTRAINT user_roles_scope_department_fkey FOREIGN KEY \(tenant_id, scope_department_id\) REFERENCES business\.departments \(tenant_id, id\) ON DELETE RESTRICT/i,
    );
    expect(file("0036_business_locations.sql")).toMatch(
      /ALTER TABLE business\.user_roles ADD CONSTRAINT user_roles_scope_location_fkey FOREIGN KEY \(tenant_id, scope_location_id\) REFERENCES business\.locations \(tenant_id, id\) ON DELETE RESTRICT/i,
    );
    expect(file("0040_business_employees.sql")).toMatch(
      /ALTER TABLE business\.user_roles ADD CONSTRAINT user_roles_scope_manager_fkey FOREIGN KEY \(tenant_id, scope_manager_id\) REFERENCES business\.employees \(tenant_id, id\) ON DELETE RESTRICT/i,
    );
    expect(file("0054_business_scope_groups.sql")).toMatch(
      /ALTER TABLE business\.user_roles ADD CONSTRAINT user_roles_tenant_scope_group_fkey FOREIGN KEY \(tenant_id, scope_group_id\) REFERENCES business\.scope_groups \(tenant_id, id\) ON DELETE RESTRICT/i,
    );
  });
});
