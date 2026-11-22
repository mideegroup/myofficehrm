import { boolean, index, pgTable, text } from "drizzle-orm/pg-core";

/**
 * Drizzle-side schema for the spike tenant tables — mirrors
 * tenant-ddl.ts / prisma/schema.prisma one-to-one.
 */

export const departments = pgTable("departments", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  name: text("name").notNull(),
});

export const employees = pgTable(
  "employees",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    email: text("email").notNull(),
    departmentId: text("department_id").references(() => departments.id),
  },
  (t) => [
    index("employees_tenant_idx").on(t.tenantId),
    index("employees_department_idx").on(t.departmentId),
  ],
);

export const employeeNotes = pgTable("employee_notes", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  employeeId: text("employee_id")
    .notNull()
    .references(() => employees.id),
  body: text("body").notNull(),
});

export const fieldGroupGrants = pgTable(
  "field_group_grants",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    roleName: text("role_name").notNull(),
    fieldGroup: text("field_group").notNull(),
    canRead: boolean("can_read").notNull(),
    canWrite: boolean("can_write").notNull(),
  },
  (t) => [
    index("field_group_grants_role_idx").on(
      t.tenantId,
      t.roleName,
      t.fieldGroup,
    ),
  ],
);
