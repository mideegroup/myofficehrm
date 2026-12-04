import { describe, expect, it } from "vitest";

import type { CustomFieldDefinition } from "./definitions.js";
import type { ReportDefinitionContent } from "./report-definitions.js";
import {
  REPORT_DATA_SOURCE_REGISTRY,
  type ReportDataSourceRegistration,
} from "./report-registry.js";
import {
  REPORT_UNRESOLVED_COLUMN_MARKER,
  revalidateReportDefinitionForRuntime,
  validateReportDefinitionForPublish,
  type ReportValidationRegistry,
} from "./report-validator.js";

const now = "2026-01-31T00:00:00Z";
const tenantId = "123e4567-e89b-42d3-a456-426614174001";
function customField(
  key: string,
  type: CustomFieldDefinition["type"],
  config: unknown = {},
): CustomFieldDefinition {
  return {
    tenantId,
    id: `123e4567-e89b-42d3-a456-42661417${String(key.length).padStart(2, "0")}`,
    key,
    target: "employee",
    type,
    label: key,
    fieldGroup: null,
    config,
    active: true,
    schemaVersion: 1,
    createdAt: now,
    updatedAt: now,
  };
}
const salary = customField("salary", "currency");
const registry: ReportValidationRegistry = {
  dataSources: REPORT_DATA_SOURCE_REGISTRY,
  permissionKeys: [
    "employee:read",
    "leave:read",
    "report:execute",
    "hr:reports",
  ],
  customFieldDefinitions: [salary],
};
function content(
  overrides: Record<string, unknown> = {},
): ReportDefinitionContent {
  return {
    dataSource: "employee",
    definition: {
      columns: [
        { key: "employeeNumber", label: "Employee #" },
        { key: "department.name", label: "Department" },
      ],
      filters: { field: "status", op: "eq", value: "active" },
      sorting: [{ key: "lastName", direction: "asc" }],
      grouping: [{ key: "department.name" }],
      aggregations: [{ op: "count", as: "employees" }],
      permissions: ["hr:reports"],
      outputFormats: ["table", "csv"],
      ...overrides,
    } as never,
  };
}
function codes(
  input: unknown,
  reg: ReportValidationRegistry = registry,
): string[] {
  return validateReportDefinitionForPublish(input, reg).issues.map(
    (entry) => entry.code,
  );
}

describe("report definition payload validation", () => {
  it("accepts the §12.2 example family against the employee source", () => {
    const result = validateReportDefinitionForPublish(content(), registry);
    expect(result).toEqual({ valid: true, issues: [] });
  });

  it("rejects unknown sources, columns, operators, permissions, and duplicates with mapped paths", () => {
    const unknownSource = validateReportDefinitionForPublish(content({}), {
      ...registry,
      dataSources: REPORT_DATA_SOURCE_REGISTRY.filter(
        (entry) => entry.key !== "employee",
      ),
    });
    expect(unknownSource.issues[0]).toMatchObject({
      code: "unknown-data-source",
      path: ["dataSource"],
    });

    const malformed = content({
      columns: [
        { key: "not-a-column", label: "Missing" },
        { key: "not-a-column", label: "Missing again" },
      ],
      permissions: ["missing:permission"],
    });
    const issueList = validateReportDefinitionForPublish(
      malformed,
      registry,
    ).issues;
    expect(
      issueList.some(
        (entry) =>
          entry.code === "unknown-column" &&
          entry.path.join(".") === "definition.columns.0.key",
      ),
    ).toBe(true);
    expect(issueList.some((entry) => entry.code === "duplicate-column")).toBe(
      true,
    );
    expect(
      codes(
        content({
          filters: { field: "status", op: "bad-op", value: "active" },
        }),
      ),
    ).toContain("bad-operator");
    expect(
      issueList.some(
        (entry) =>
          entry.code === "unknown-permission" &&
          entry.path.join(".") === "definition.permissions.0",
      ),
    ).toBe(true);
  });

  it("enforces depth, leaf, in-list, custom-field, and column-count bounds", () => {
    const nested = {
      all: [
        {
          all: [
            {
              all: [{ all: [{ field: "status", op: "eq", value: "active" }] }],
            },
          ],
        },
      ],
    };
    expect(codes(content({ filters: nested }))).toContain("depth-limit");
    const manyLeaves = {
      all: Array.from({ length: 13 }, () => ({
        field: "status",
        op: "eq",
        value: "active",
      })),
    };
    expect(codes(content({ filters: manyLeaves }))).toContain("leaf-limit");
    expect(
      codes(
        content({
          filters: {
            field: "status",
            op: "in",
            value: Array.from({ length: 101 }, (_, i) => `s${i}`),
          },
        }),
      ),
    ).toContain("in-list-limit");

    const customKeys = Array.from({ length: 9 }, (_, i) => `cf_${i}`);
    const manyCustom = customKeys.map((key) => customField(key, "text"));
    const customColumns = customKeys.map((key) => ({
      key: `customFields.${key}`,
      label: key,
    }));
    expect(
      codes(content({ columns: customColumns }), {
        ...registry,
        customFieldDefinitions: manyCustom,
      }),
    ).toContain("custom-field-limit");

    const tooMany = Array.from({ length: 25 }, (_, i) => ({
      key: i % 2 === 0 ? "firstName" : "lastName",
      label: `c${i}`,
    }));
    expect(codes(content({ columns: tooMany }))).toContain("too_big");
  });

  it("rejects unpinned mixed-currency money aggregation and accepts an equality currency pin", () => {
    const aggregate = [
      { op: "sum", key: "customFields.salary", as: "payroll" },
    ];
    const moneyColumn = { key: "customFields.salary", label: "Salary" };
    const unpinned = content({
      columns: [moneyColumn],
      aggregations: aggregate,
      filters: undefined,
    });
    expect(codes(unpinned)).toContain("mixed-currency-aggregate");
    const pinnedByFilter = content({
      columns: [moneyColumn],
      aggregations: aggregate,
      filters: {
        field: "customFields.salary",
        op: "eq",
        value: { amountMinor: "100000", currencyCode: "LKR" },
      },
    });
    expect(codes(pinnedByFilter)).not.toContain("mixed-currency-aggregate");
    const malformedMoney = content({
      columns: [moneyColumn],
      aggregations: aggregate,
      filters: {
        field: "customFields.salary",
        op: "eq",
        value: { amountMinor: 100000.5, currencyCode: "LKR" },
      },
    });
    expect(codes(malformedMoney)).toContain("bad-value-type");
  });

  it("rejects non-V1 output formats and disallowed capability use", () => {
    expect(codes(content({ outputFormats: ["pdf"] }))).toContain(
      "unsupported-output-format",
    );
    expect(
      codes(content({ sorting: [{ key: "id", direction: "asc" }] })),
    ).toContain("column-not-sortable");
    expect(
      codes(
        content({ aggregations: [{ op: "sum", key: "firstName", as: "bad" }] }),
      ),
    ).toContain("aggregation-not-permitted");
  });

  it("uses exactly the three code-owned sources and never team:read", () => {
    expect(REPORT_DATA_SOURCE_REGISTRY.map((entry) => entry.key)).toEqual([
      "employee",
      "leave-request",
      "leave-balance",
    ]);
    for (const source of REPORT_DATA_SOURCE_REGISTRY) {
      expect(source.rootRowAccess.permission).not.toBe("team:read");
      expect(source.rootRowAccess.scopeBounded).toBe(true);
      expect(source.columns.every((column) => column.label.length <= 200)).toBe(
        true,
      );
    }
    expect(REPORT_DATA_SOURCE_REGISTRY[0]?.customFields).toEqual({
      supported: true,
      target: "employee",
    });
    expect(REPORT_DATA_SOURCE_REGISTRY[1]?.rootRowAccess.permission).toBe(
      "leave:read",
    );
  });
});

describe("registry-shrink runtime revalidation", () => {
  function shrunkenEmployee(
    columnsToKeep: readonly string[],
  ): readonly ReportDataSourceRegistration[] {
    return REPORT_DATA_SOURCE_REGISTRY.map((source) =>
      source.key === "employee"
        ? {
            ...source,
            columns: source.columns.filter((column) =>
              columnsToKeep.includes(column.key),
            ),
          }
        : source,
    );
  }

  it("marks an unknown output column visible and omittable", () => {
    const runtimeRegistry = {
      ...registry,
      dataSources: shrunkenEmployee(["employeeNumber"]),
    };
    const result = revalidateReportDefinitionForRuntime(
      content(),
      runtimeRegistry,
    );
    const missing = result.columnResolutions.find(
      (entry) => entry.key === "department.name",
    );
    expect(missing).toMatchObject({
      status: "unresolved",
      degradation: "unresolved-column",
      marker: REPORT_UNRESOLVED_COLUMN_MARKER,
      omittable: true,
    });
    expect(
      result.issues.some((entry) => entry.degradation === "unresolved-column"),
    ).toBe(true);
  });

  it("makes an unknown data source non-executable, a distinct degradation class", () => {
    const result = revalidateReportDefinitionForRuntime(content(), {
      ...registry,
      dataSources: REPORT_DATA_SOURCE_REGISTRY.filter(
        (entry) => entry.key !== "employee",
      ),
    });
    expect(result.executable).toBe(false);
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "unknown-data-source",
        degradation: "non-executable-data-source",
      }),
    );
  });
});
