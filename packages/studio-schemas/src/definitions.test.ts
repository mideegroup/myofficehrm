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
  type CustomFieldDefinition,
} from "./definitions.js";
import { validateDashboardDefinition } from "./dashboard-validator.js";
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
    expect(
      formDefinitionSchema.safeParse({
        ...formDefinition,
        createdBy: "00000000-0000-0000-0000-000000000001",
      }).success,
    ).toBe(true);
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

  it("rejects archived custom fields and mismatched binding ids", () => {
    const customBoundField = {
      ...builtinField,
      bindingKind: "custom",
      bindingRef: "allergies",
      customFieldDefinitionId: customId,
      overrides: {},
    };
    const validate = (
      definitions: readonly CustomFieldDefinition[],
      field: unknown = customBoundField,
    ) =>
      validateFormDefinition({
        definition: formDefinitionSchema.parse(formDefinition),
        sections: [formSectionSchema.parse(formSection)],
        fields: [formFieldSchema.parse(field)],
        customFieldDefinitions: definitions,
      }).map((entry) => entry.code);

    expect(validate([customFieldDefinitionSchema.parse(customField)])).toEqual(
      [],
    );
    expect(
      validate([
        customFieldDefinitionSchema.parse({
          ...customField,
          deletedAt: now,
        }),
      ]),
    ).toContain("binding-unavailable");
    expect(
      validate([
        customFieldDefinitionSchema.parse({
          ...customField,
          purgedAt: now,
        }),
      ]),
    ).toContain("binding-unavailable");
    expect(
      validate([customFieldDefinitionSchema.parse(customField)], {
        ...customBoundField,
        customFieldDefinitionId: "123e4567-e89b-42d3-a456-426614174020",
      }),
    ).toContain("binding-mismatch");
  });

  it("rejects inherited object member names as registry bindings", () => {
    expect(
      validateFormDefinition({
        definition: formDefinitionSchema.parse(formDefinition),
        sections: [formSectionSchema.parse(formSection)],
        fields: [
          {
            ...formFieldSchema.parse(builtinField),
            bindingRef: "constructor",
          },
        ],
      }).map((entry) => entry.code),
    ).toContain("unknown-registry-member");
  });

  it("validates condition literal types against the referenced field", () => {
    const numberCustom = customFieldDefinitionSchema.parse({
      ...customField,
      key: "budget",
      type: "number",
      config: {},
    });
    const budgetField = {
      ...builtinField,
      key: "budget",
      bindingKind: "custom",
      bindingRef: "budget",
      customFieldDefinitionId: customId,
      overrides: {},
    };
    const dependent = {
      ...builtinField,
      id: "123e4567-e89b-42d3-a456-426614174006",
      key: "last-name",
      position: 2,
    };
    const validateWith = (visibility: unknown) =>
      validateFormDefinition({
        definition: formDefinitionSchema.parse(formDefinition),
        sections: [formSectionSchema.parse(formSection)],
        fields: [
          formFieldSchema.parse(budgetField),
          formFieldSchema.parse({ ...dependent, overrides: { visibility } }),
        ],
        customFieldDefinitions: [numberCustom],
      }).map((entry) => entry.code);

    expect(validateWith({ field: "budget", op: "gt", value: 100 })).toEqual([]);
    expect(validateWith({ field: "budget", op: "gt", value: "100" })).toContain(
      "bad-value-type",
    );
    expect(validateWith({ field: "budget", op: "eq", value: "100" })).toContain(
      "bad-value-type",
    );
    expect(validateWith({ field: "budget", op: "eq", value: null })).toEqual(
      [],
    );
    expect(
      validateWith({ field: "budget", op: "in", value: [1, "two"] }),
    ).toContain("bad-value-type");
    expect(validateWith({ field: "budget", op: "in", value: [1, 2] })).toEqual(
      [],
    );
  });

  it("validates form defaults against configured value rules", () => {
    const selectCustom = customFieldDefinitionSchema.parse({
      ...customField,
      key: "employment_type",
      type: "select",
      config: {
        options: [{ key: "permanent", label: "Permanent" }],
      },
    });
    const selectField = {
      ...builtinField,
      bindingKind: "custom",
      bindingRef: "employment_type",
      customFieldDefinitionId: customId,
    };
    const validateDefault = (value: unknown, configType = selectCustom) =>
      validateFormDefinition({
        definition: formDefinitionSchema.parse(formDefinition),
        sections: [formSectionSchema.parse(formSection)],
        fields: [
          formFieldSchema.parse({
            ...selectField,
            bindingRef: configType.key,
            overrides: { default: value },
          }),
        ],
        customFieldDefinitions: [configType],
      }).map((entry) => entry.code);

    expect(validateDefault("permanent")).toEqual([]);
    expect(validateDefault("contract")).toContain("option-unknown");

    const integerCustom = customFieldDefinitionSchema.parse({
      ...customField,
      key: "headcount",
      type: "number",
      config: { integer: true },
    });
    expect(validateDefault(1.5, integerCustom)).toContain("bad-value-type");
    expect(validateDefault(2, integerCustom)).toEqual([]);

    const currencyCustom = customFieldDefinitionSchema.parse({
      ...customField,
      key: "salary",
      type: "currency",
      config: { currencyCode: "LKR" },
    });
    expect(
      validateDefault(
        { amountMinor: "100", currencyCode: "USD" },
        currencyCustom,
      ),
    ).toContain("bad-value-type");
    expect(
      validateDefault(
        { amountMinor: "100", currencyCode: "LKR" },
        currencyCustom,
      ),
    ).toEqual([]);

    const shortTextCustom = customFieldDefinitionSchema.parse({
      ...customField,
      key: "nickname",
      type: "text",
      config: { maxLength: 5 },
    });
    expect(validateDefault("abcde", shortTextCustom)).toEqual([]);
    expect(validateDefault("abcdef", shortTextCustom)).toContain(
      "bad-value-type",
    );
    expect(
      validateFormDefinition({
        definition: formDefinitionSchema.parse(formDefinition),
        sections: [formSectionSchema.parse(formSection)],
        fields: [
          formFieldSchema.parse({
            ...selectField,
            bindingRef: "nickname",
            overrides: { default: "abcdef" },
          }),
        ],
        customFieldDefinitions: [shortTextCustom],
      })
        .filter((entry) => entry.code === "bad-value-type")
        .map((entry) => entry.message),
    ).toEqual([expect.stringContaining("exceeds 5")]);
  });

  it("round-trips menu rows and refuses free paths or external URLs", () => {
    const menuDefinition = {
      ...formDefinition,
      key: "main-nav",
      name: "Main navigation",
      isWorkspace: false,
      baseVersion: null,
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

  it("enforces the canonical/workspace shape split on menu rows", () => {
    const canonical = {
      ...formDefinition,
      key: "main-nav",
      name: "Main navigation",
      isWorkspace: false,
      baseVersion: null,
    };
    expect(menuDefinitionSchema.safeParse(canonical).success).toBe(true);
    /* Canonical rows must carry a name. */
    expect(
      menuDefinitionSchema.safeParse({ ...canonical, name: null }).success,
    ).toBe(false);

    const workspace = {
      ...canonical,
      name: null,
      status: "draft",
      isWorkspace: true,
      baseVersion: 1,
    };
    expect(menuDefinitionSchema.safeParse(workspace).success).toBe(true);
    /* Workspace rows carry no name, no live lifecycle status, and never
     * lose the checkout baseVersion. */
    expect(
      menuDefinitionSchema.safeParse({ ...workspace, name: "Named" }).success,
    ).toBe(false);
    expect(
      menuDefinitionSchema.safeParse({ ...workspace, baseVersion: null })
        .success,
    ).toBe(false);
    expect(
      menuDefinitionSchema.safeParse({ ...workspace, status: "published" })
        .success,
    ).toBe(false);
    expect(
      menuDefinitionSchema.safeParse({ ...workspace, status: "suspended" })
        .success,
    ).toBe(false);
  });

  it("validates menu parent references, cycles, and depth 2", () => {
    const menuDefinition = menuDefinitionSchema.parse({
      ...formDefinition,
      key: "main-nav",
      name: "Main navigation",
      isWorkspace: false,
      baseVersion: null,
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

  it("validates requiredPermission against an injected permission catalog", () => {
    const menuDefinition = menuDefinitionSchema.parse({
      ...formDefinition,
      key: "main-nav",
      name: "Main navigation",
      isWorkspace: false,
      baseVersion: null,
    });
    const item = menuItemSchema.parse({
      tenantId,
      id: "123e4567-e89b-42d3-a456-426614174010",
      menuDefinitionId: id,
      key: "leave",
      label: "Leave",
      position: 1,
      routeId: "leave",
      requiredPermission: "leave:write",
      schemaVersion: 1,
      ...audit,
    });
    expect(
      validateMenuDefinition({
        definition: menuDefinition,
        items: [item],
      }),
    ).toEqual([]);
    expect(
      validateMenuDefinition({
        definition: menuDefinition,
        items: [item],
        knownPermissions: ["leave:write"],
      }),
    ).toEqual([]);
    expect(
      validateMenuDefinition({
        definition: menuDefinition,
        items: [item],
        knownPermissions: ["employee:read"],
      }).map((entry) => entry.code),
    ).toEqual(["permission-unknown"]);

    const dashboardDefinition = dashboardDefinitionSchema.parse({
      ...formDefinition,
      key: "home",
    });
    const widget = dashboardWidgetSchema.parse({
      tenantId,
      id: fieldId,
      dashboardDefinitionId: id,
      key: "stats",
      componentId: "employee-stats",
      position: { x: 0, y: 0, w: 4, h: 2 },
      requiredPermission: "invented:permission",
      schemaVersion: 1,
      ...audit,
    });
    expect(
      validateDashboardDefinition({
        definition: dashboardDefinition,
        widgets: [widget],
        knownPermissions: ["employee:read"],
      }).map((entry) => entry.code),
    ).toEqual(["permission-unknown"]);
    expect(
      validateDashboardDefinition({
        definition: dashboardDefinition,
        widgets: [widget],
        knownPermissions: ["invented:permission"],
      }),
    ).toEqual([]);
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
    expect(
      dashboardWidgetSchema.safeParse({
        ...widget,
        componentId: "constructor",
        dataConfig: null,
      }).success,
    ).toBe(false);
    expect(() =>
      dashboardWidgetSchema.safeParse({
        ...widget,
        componentId: "constructor",
        dataConfig: {},
      }),
    ).not.toThrow();
    expect(
      dashboardWidgetSchema.safeParse({
        ...widget,
        componentId: "constructor",
        dataConfig: {},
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
      ["employees", "/employees"],
      ["profile", "/profile"],
      ["studio-fields", "/studio/fields"],
      ["studio-forms", "/studio/forms"],
      ["studio-menus", "/studio/menus"],
      ["studio-dashboards", "/studio/dashboards"],
      ["studio-themes", "/studio/themes"],
      ["studio-layout", "/studio/layout"],
      ["studio-definitions", "/studio/definitions"],
      ["leave", "/leave"],
      ["leave-new", "/leave/new"],
      ["approvals", "/approvals"],
      ["team", "/team"],
      ["notifications", "/notifications"],
      ["admin-workflows", "/admin/workflows"],
      ["admin-reports", "/admin/reports"],
      ["admin-leave", "/admin/leave"],
      ["admin-lookup-data", "/admin/lookup-data"],
      ["admin-record-locks", "/admin/record-locks"],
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
