/**
 * Throwaway tenant schema — DDL shared by the template DB and the
 * migration-runner benchmark.
 *
 * The schema is intentionally minimal (spec 03-flavoured, not real):
 * departments, employees, employee_notes, field_group_grants, a version
 * ledger, and a directory view. Versioned steps v1..v5 model an
 * expand-contract fan-out (roadmap §6, spec 14 §3): every step only ADDS.
 */

export interface MigrationStep {
  version: number;
  name: string;
  statements: string[];
}

export const LEDGER_DDL = `
  CREATE TABLE IF NOT EXISTS _spike_schema_migrations (
    version    integer      PRIMARY KEY,
    name       text         NOT NULL,
    applied_at timestamptz  NOT NULL DEFAULT now()
  )
`;

export const MIGRATION_STEPS: MigrationStep[] = [
  {
    version: 1,
    name: "departments_and_employees",
    statements: [
      `CREATE TABLE departments (
         id        text PRIMARY KEY,
         tenant_id text NOT NULL,
         name      text NOT NULL
       )`,
      `CREATE TABLE employees (
         id            text PRIMARY KEY,
         tenant_id     text NOT NULL,
         first_name    text NOT NULL,
         last_name     text NOT NULL,
         email         text NOT NULL,
         department_id text REFERENCES departments(id)
       )`,
    ],
  },
  {
    version: 2,
    name: "field_group_grants",
    statements: [
      `CREATE TABLE field_group_grants (
         id          text    PRIMARY KEY,
         tenant_id   text    NOT NULL,
         role_name   text    NOT NULL,
         field_group text    NOT NULL,
         can_read    boolean NOT NULL,
         can_write   boolean NOT NULL
       )`,
    ],
  },
  {
    version: 3,
    name: "employee_indexes",
    statements: [
      `CREATE INDEX employees_tenant_idx ON employees (tenant_id)`,
      `CREATE INDEX employees_department_idx ON employees (department_id)`,
      `CREATE INDEX field_group_grants_role_idx
         ON field_group_grants (tenant_id, role_name, field_group)`,
    ],
  },
  {
    version: 4,
    name: "employee_notes",
    statements: [
      `CREATE TABLE employee_notes (
         id          text PRIMARY KEY,
         tenant_id   text NOT NULL,
         employee_id text NOT NULL REFERENCES employees(id),
         body        text NOT NULL
       )`,
    ],
  },
  {
    version: 5,
    name: "employee_directory_view",
    statements: [
      `CREATE VIEW v_employee_directory AS
         SELECT e.id, e.tenant_id, e.first_name, e.last_name, e.email,
                d.name AS department_name
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id`,
    ],
  },
];

/** Row-count seed for the template tenant DB (cloned into every tenant). */
export const SEED_DEPARTMENTS = 5;
export const SEED_EMPLOYEES = 200;

export function seedSql(): string[] {
  const stmts: string[] = [];
  for (let d = 1; d <= SEED_DEPARTMENTS; d++) {
    stmts.push(
      `INSERT INTO departments (id, tenant_id, name)
       VALUES ('dep-${d}', 'seed', 'Department ${d}')`,
    );
  }
  for (let e = 1; e <= SEED_EMPLOYEES; e++) {
    const dep = (e % SEED_DEPARTMENTS) + 1;
    stmts.push(
      `INSERT INTO employees (id, tenant_id, first_name, last_name, email, department_id)
       VALUES ('emp-${e}', 'seed', 'First${e}', 'Last${e}',
               'employee${e}@example.invalid', 'dep-${dep}')`,
    );
  }
  for (const [i, grant] of [
    ["hr_admin", "compensation", true, true],
    ["hr_admin", "identity", true, true],
    ["manager", "compensation", false, false],
    ["manager", "identity", true, false],
    ["employee", "identity", true, false],
  ].entries()) {
    stmts.push(
      `INSERT INTO field_group_grants
         (id, tenant_id, role_name, field_group, can_read, can_write)
       VALUES ('fg-${i}', 'seed', '${grant[0]}', '${grant[1]}',
               ${grant[2]}, ${grant[3]})`,
    );
  }
  return stmts;
}
