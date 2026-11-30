import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import colourMap from "@myofficehrm/theme/colourmap.json";

import {
  customFieldDefinitionSchema,
  dashboardDefinitionSchema,
  dashboardWidgetSchema,
  formDefinitionSchema,
  formFieldSchema,
  formSectionSchema,
  layoutSchema,
  menuDefinitionSchema,
  menuItemSchema,
  themeDefinitionSchema,
  themeTokenSchema,
} from "./definitions.js";
import { validateFormDefinition } from "./form-validator.js";
import { validateMenuDefinition } from "./menu-validator.js";
import {
  DEFAULT_EMPLOYEE_FORM,
  DASHBOARD_TARGETS,
  FIELD_BINDINGS,
  FORM_TARGETS,
  ICON_SET,
  LAYOUTS,
  MENU_TARGETS,
  NAV_ROUTE_REGISTRY,
  PERMITTED_THEME_TOKENS,
  SCHEME_NAMES,
  WIDGET_REGISTRY,
} from "./registries.js";

const tenantId = "123e4567-e89b-42d3-a456-426614174001";
const id = "123e4567-e89b-42d3-a456-426614174002";
const sectionId = "123e4567-e89b-42d3-a456-426614174003";
const fieldId = "123e4567-e89b-42d3-a456-426614174004";
const customId = "123e4567-e89b-42d3-a456-426614174005";
const now = "2026-01-31T00:00:00Z";
const audit = { createdAt: now, updatedAt: now };

const customField = {
  tenantId,
  id: customId,
  key: "allergies",
  target: "employee",
  type: "text",
  label: "Allergies",
  helpText: null,
  fieldGroup: "identity",
  config: {
    maxLength: 200,
    access: { read: "admin", write: "admin" },
  },
  active: true,
  schemaVersion: 1,
  ...audit,
} as const;

const formDefinition = {
  tenantId,
  id,
  key: "employee",
  version: 1,
  status: "draft",
  schemaVersion: 1,
  ...audit,
} as const;
const formSection = {
  tenantId,
  id: sectionId,
  formDefinitionId: id,
  key: "personal",
  title: "Personal",
  position: 1,
  collapsible: false,
  visibility: null,
  schemaVersion: 1,
  ...audit,
} as const;
const builtinField = {
  tenantId,
  id: fieldId,
  formSectionId: sectionId,
  key: "first-name",
  position: 1,
  bindingKind: "builtin",
  bindingRef: "firstName",
  overrides: { label: "First name", required: true },
  schemaVersion: 1,
  ...audit,
} as const;

describe("definition grammars", () => {
  it("round-trips the custom-field atom grammar", () => {
    expect(customFieldDefinitionSchema.parse(customField)).toEqual(customField);
  });

  it("validates custom-field config against its exact type grammar", () => {
    expect(
      customFieldDefinitionSchema.safeParse({
        ...customField,
        config: { maxLength: 200, executable: "alert(1)" },
      }).success,
    ).toBe(false);
    expect(
      customFieldDefinitionSchema.safeParse({
        ...customField,
        type: "select",
        config: { maxLength: 200 },
      }).success,
    ).toBe(false);
  });

  it("keeps custom field access closed and monotone", () => {
    expect(
      customFieldDefinitionSchema.safeParse({
        ...customField,
        config: { access: { read: "admin", write: "self" } },
      }).success,
    ).toBe(false);
    expect(
      customFieldDefinitionSchema.safeParse({
        ...customField,
        config: {
          access: {
            read: "permission:employee:read",
            write: "permission:employee:read",
            extra: true,
          },
        },
      }).success,
    ).toBe(false);
  });

  it("round-trips form parent, section, and field rows", () => {
    expect(formDefinitionSchema.parse(formDefinition)).toEqual(formDefinition);
    expect(formSectionSchema.parse(formSection)).toEqual(formSection);
    expect(formFieldSchema.parse(builtinField)).toEqual(builtinField);
  });

  it("requires customFieldDefinitionId exactly for custom bindings", () => {
    expect(
      formFieldSchema.safeParse({
        ...builtinField,
        bindingKind: "custom",
        bindingRef: "allergies",
        customFieldDefinitionId: customId,
      }).success,
    ).toBe(true);
    expect(
      formFieldSchema.safeParse({
        ...builtinField,
        bindingKind: "custom",
        bindingRef: "allergies",
      }).success,
    ).toBe(false);
    expect(
      formFieldSchema.safeParse({
        ...builtinField,
        customFieldDefinitionId: customId,
      }).success,
    ).toBe(false);
  });

  it("rejects display-only elements and conditional required in form overrides", () => {
    expect(
      formFieldSchema.safeParse({ ...builtinField, bindingKind: "display" })
        .success,
    ).toBe(false);
    expect(
      formFieldSchema.safeParse({
        ...builtinField,
        overrides: { required: { field: "first-name", op: "notEmpty" } },
      }).success,
    ).toBe(false);
    expect(
      formFieldSchema.safeParse({
        ...builtinField,
        overrides: { label: "x", component: "script" },
      }).success,
    ).toBe(false);
  });

  it("validates form context: registry refs, sibling conditions, constraints, and cycles", () => {
    const dependent = {
      ...builtinField,
      id: "123e4567-e89b-42d3-a456-426614174006",
      key: "last-name",
      position: 2,
      overrides: { visibility: { field: "first-name", op: "notEmpty" } },
    };
    expect(
      validateFormDefinition({
        definition: formDefinitionSchema.parse(formDefinition),
        sections: [formSectionSchema.parse(formSection)],
        fields: [
          formFieldSchema.parse(builtinField),
          formFieldSchema.parse(dependent),
        ],
      }),
    ).toEqual([]);

    const badVisibility = {
      ...dependent,
      overrides: {
        visibility: { field: "manager-department", op: "notEmpty" },
      },
    };
    expect(
      validateFormDefinition({
        definition: formDefinitionSchema.parse(formDefinition),
        sections: [formSectionSchema.parse(formSection)],
        fields: [
          formFieldSchema.parse(builtinField),
          formFieldSchema.parse(badVisibility),
        ],
      }).map((entry) => entry.code),
    ).toContain("unknown-condition-field");

    const badOperator = {
      ...dependent,
      overrides: { visibility: { field: "first-name", op: "lt", value: 5 } },
    };
    expect(
      validateFormDefinition({
        definition: formDefinitionSchema.parse(formDefinition),
        sections: [formSectionSchema.parse(formSection)],
        fields: [
          formFieldSchema.parse(builtinField),
          formFieldSchema.parse(badOperator),
        ],
      }).map((entry) => entry.code),
    ).toContain("bad-operator");

    const cyclicA = {
      ...builtinField,
      overrides: { visibility: { field: "last-name", op: "notEmpty" } },
    };
    const cyclicB = {
      ...dependent,
      overrides: { visibility: { field: "first-name", op: "notEmpty" } },
    };
    expect(
      validateFormDefinition({
        definition: formDefinitionSchema.parse(formDefinition),
        sections: [formSectionSchema.parse(formSection)],
        fields: [
          formFieldSchema.parse(cyclicA),
          formFieldSchema.parse(cyclicB),
        ],
      }).map((entry) => entry.code),
    ).toContain("condition-cycle");

    expect(
      validateFormDefinition({
        definition: formDefinitionSchema.parse(formDefinition),
        sections: [formSectionSchema.parse(formSection)],
        fields: [
          {
            ...formFieldSchema.parse(builtinField),
            bindingRef: "inventedColumn",
          },
        ],
      }).map((entry) => entry.code),
    ).toContain("unknown-registry-member");

    expect(
      validateFormDefinition({
        definition: formDefinitionSchema.parse(formDefinition),
        sections: [
          {
            ...formSectionSchema.parse(formSection),
            visibility: { field: "outside-field", op: "notEmpty" },
          },
        ],
        fields: [formFieldSchema.parse(builtinField)],
      }).map((entry) => entry.code),
    ).toContain("unknown-condition-field");
    expect(
      validateFormDefinition({
        definition: formDefinitionSchema.parse(formDefinition),
        sections: [formSectionSchema.parse(formSection)],
        fields: [
          {
            ...formFieldSchema.parse(builtinField),
            overrides: { default: 42 },
          },
        ],
      }).map((entry) => entry.code),
    ).toContain("bad-value-type");
    expect(
      validateFormDefinition({
        definition: formDefinitionSchema.parse(formDefinition),
        sections: [formSectionSchema.parse(formSection)],
        fields: [
          {
            ...formFieldSchema.parse(builtinField),
            bindingRef: "managerId",
            overrides: { readOnly: false },
          },
        ],
      }).map((entry) => entry.code),
    ).toContain("override-loosens");
  });

  it("round-trips menu rows and refuses free paths or external URLs", () => {
    const menuDefinition = {
      ...formDefinition,
      key: "main-nav",
    };
    const item = {
      tenantId,
      id: fieldId,
      menuDefinitionId: id,
      key: "leave",
      label: "Leave",
      icon: "CalendarDays",
      position: 1,
      parentItemId: null,
      routeId: "leave",
      badge: { kind: "count", source: "unreadNotifications" },
      requiredPermission: null,
      requiredModule: "leave",
      schemaVersion: 1,
      ...audit,
    };
    expect(menuDefinitionSchema.parse(menuDefinition)).toEqual(menuDefinition);
    expect(menuItemSchema.parse(item)).toEqual(item);
    expect(
      menuItemSchema.safeParse({ ...item, routeId: "https://evil.example" })
        .success,
    ).toBe(false);
    expect(
      menuItemSchema.safeParse({
        ...item,
        badge: { kind: "count", source: "sql" },
      }).success,
    ).toBe(false);
  });

  it("validates menu parent references, cycles, and depth 2", () => {
    const menuDefinition = menuDefinitionSchema.parse({
      ...formDefinition,
      key: "main-nav",
    });
    const root = menuItemSchema.parse({
      tenantId,
      id: "123e4567-e89b-42d3-a456-426614174010",
      menuDefinitionId: id,
      key: "group",
      label: "Group",
      position: 1,
      routeId: "leave",
      schemaVersion: 1,
      ...audit,
    });
    const child = menuItemSchema.parse({
      ...root,
      id: "123e4567-e89b-42d3-a456-426614174011",
      key: "child",
      parentItemId: root.id,
    });
    const grandchild = menuItemSchema.parse({
      ...root,
      id: "123e4567-e89b-42d3-a456-426614174012",
      key: "grandchild",
      parentItemId: child.id,
    });
    expect(
      validateMenuDefinition({
        definition: menuDefinition,
        items: [root, child],
      }),
    ).toEqual([]);
    expect(
      validateMenuDefinition({
        definition: menuDefinition,
        items: [root, child, grandchild],
      }).map((entry) => entry.code),
    ).toContain("menu-depth");
  });

  it("round-trips dashboard rows and validates component dataConfig closedly", () => {
    const dashboardDefinition = { ...formDefinition, key: "home" };
    const widget = {
      tenantId,
      id: fieldId,
      dashboardDefinitionId: id,
      key: "stats",
      componentId: "employee-stats",
      position: { x: 0, y: 0, w: 4, h: 2 },
      title: "Employees",
      dataConfig: {},
      requiredPermission: null,
      requiredModule: null,
      schemaVersion: 1,
      ...audit,
    };
    expect(dashboardDefinitionSchema.parse(dashboardDefinition)).toEqual(
      dashboardDefinition,
    );
    expect(dashboardWidgetSchema.parse(widget)).toEqual(widget);
    expect(
      dashboardWidgetSchema.safeParse({
        ...widget,
        dataConfig: { table: "employees" },
      }).success,
    ).toBe(false);
    expect(
      dashboardWidgetSchema.safeParse({
        ...widget,
        dataConfig: { query: "select * from employees" },
      }).success,
    ).toBe(false);
    expect(
      dashboardWidgetSchema.safeParse({
        ...widget,
        position: { x: 10, y: 0, w: 3, h: 1 },
      }).success,
    ).toBe(false);
    expect(
      dashboardWidgetSchema.safeParse({
        ...widget,
        componentId: "custom-react-component",
      }).success,
    ).toBe(false);
  });

  it("round-trips theme definitions and permitted token values", () => {
    const themeDefinition = {
      ...formDefinition,
      key: "tenant-brand",
      scheme: "teal",
      modeDefault: "system",
    };
    const token = {
      tenantId,
      id: fieldId,
      themeDefinitionId: id,
      token: "radius",
      value: "8px",
      schemaVersion: 1,
      ...audit,
    };
    expect(themeDefinitionSchema.parse(themeDefinition)).toEqual(
      themeDefinition,
    );
    expect(themeTokenSchema.parse(token)).toEqual(token);
    expect(
      themeTokenSchema.safeParse({ ...token, token: "primary" }).success,
    ).toBe(false);
    expect(
      themeTokenSchema.safeParse({
        ...token,
        token: "logoFileObjectId",
        value: "8px",
      }).success,
    ).toBe(false);
    expect(
      themeDefinitionSchema.safeParse({
        ...themeDefinition,
        scheme: "invented",
      }).success,
    ).toBe(false);
  });

  it("keeps layout as a selection grammar with exactly §2.7's four shells", () => {
    expect(LAYOUTS).toEqual([
      "left-sidebar",
      "compact-sidebar",
      "top-nav",
      "hybrid",
    ]);
    for (const layout of LAYOUTS)
      expect(layoutSchema.safeParse(layout).success).toBe(true);
    expect(layoutSchema.safeParse("custom-layout").success).toBe(false);
  });
});

describe("registry inventories", () => {
  it("ships exactly the target registries", () => {
    expect(FORM_TARGETS).toEqual(["employee"]);
    expect(MENU_TARGETS).toEqual(["main-nav"]);
    expect(DASHBOARD_TARGETS).toEqual(["home"]);
    expect(PERMITTED_THEME_TOKENS).toEqual([
      "radius",
      "fontFamily",
      "baseSize",
      "headingScale",
      "sidebarWidth",
      "contentWidth",
      "logoFileObjectId",
    ]);
  });

  it("ships exactly the nine widget ids with closed prop schemas", () => {
    expect(Object.keys(WIDGET_REGISTRY).sort()).toEqual([
      "announcement-list",
      "attendance-summary",
      "birthday-list",
      "chart",
      "employee-stats",
      "employee-table",
      "leave-calendar",
      "pending-approvals",
      "quick-actions",
    ]);
    for (const widget of Object.values(WIDGET_REGISTRY)) {
      expect(widget.propSchema.safeParse({}).success).toBe(true);
      expect(widget.propSchema.safeParse({ table: "employees" }).success).toBe(
        false,
      );
      expect(widget.defaultSize.w).toBeGreaterThanOrEqual(1);
      expect(widget.defaultSize.w).toBeLessThanOrEqual(12);
      expect(widget.defaultSize.h).toBeGreaterThanOrEqual(1);
      expect(widget.defaultSize.h).toBeLessThanOrEqual(8);
    }
  });

  it("mirrors only the linkable authenticated app routes", () => {
    expect(
      NAV_ROUTE_REGISTRY.map((route) => [route.routeId, route.path]),
    ).toEqual([
      ["dashboard", "/"],
      ["leave", "/leave"],
      ["leave-new", "/leave/new"],
      ["approvals", "/approvals"],
      ["team", "/team"],
      ["notifications", "/notifications"],
      ["admin-leave", "/admin/leave"],
    ]);
    expect(NAV_ROUTE_REGISTRY.some((route) => route.path.includes(":"))).toBe(
      false,
    );
    expect(
      NAV_ROUTE_REGISTRY.some((route) => (route.path as string) === "/login"),
    ).toBe(false);
  });

  it("derives SCHEME_NAMES from packages/theme colourmap with no copied drift", () => {
    expect(SCHEME_NAMES).toEqual(Object.keys(colourMap));
    expect(SCHEME_NAMES).toContain("default");
    expect(SCHEME_NAMES).toContain("graphite");
  });

  it("ships the bounded lucide icon vocabulary used by the chrome", () => {
    expect(ICON_SET).toContain("LayoutDashboard");
    expect(ICON_SET).toContain("CalendarDays");
    expect(ICON_SET).not.toContain("javascript");
  });

  it("resolves every canonical default-form binding ref against FIELD_BINDINGS", () => {
    for (const section of DEFAULT_EMPLOYEE_FORM.sections) {
      for (const field of section.fields) {
        expect(FIELD_BINDINGS.employee[field.bindingRef]).toBeDefined();
      }
    }
  });

  it("resolves binding columns against the real employee schema tables", () => {
    const schema = readFileSync(
      new URL("../../db/business/src/schema.ts", import.meta.url),
      "utf8",
    );
    const tableBlock = (name: string): string => {
      const start = schema.indexOf(`export const ${name}`);
      const end = schema.indexOf(
        String.fromCharCode(10) + "export const ",
        start + 1,
      );
      return schema.slice(start, end);
    };
    const blocks = {
      employees: tableBlock("employees"),
      employments: tableBlock("employments"),
      addresses: tableBlock("addresses"),
    };
    for (const binding of Object.values(FIELD_BINDINGS.employee)) {
      const parts = binding.column.split(".");
      const property = parts.at(-1) ?? binding.column;
      const block =
        parts[0] === "employments"
          ? blocks.employments
          : parts[0] === "addresses"
            ? blocks.addresses
            : blocks.employees;
      expect(block).toContain(`${property}:`);
    }
  });

  it("keeps system-mirror employee bindings non-writable and identity fields grouped", () => {
    expect(FIELD_BINDINGS.employee.managerId.writable).toBe(false);
    expect(FIELD_BINDINGS.employee.departmentId.writable).toBe(false);
    expect(FIELD_BINDINGS.employee.workScheduleId.writable).toBe(false);
    expect(FIELD_BINDINGS.employee.holidayCalendarId.writable).toBe(false);
    expect(FIELD_BINDINGS.employee.personalEmail.group).toBe("identity");
    expect(FIELD_BINDINGS.employee.dateOfBirth.group).toBe("identity");
    expect(FIELD_BINDINGS.employee.addressLine1.group).toBe("identity");
  });
});
