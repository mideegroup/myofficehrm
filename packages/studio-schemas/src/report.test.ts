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

describe("PR #99 review regressions", () => {
  it("rejects scalar and missing membership operands through the shared shape grammar", () => {
    expect(
      codes(
        content({
          filters: { field: "status", op: "in", value: "active" },
        }),
      ),
    ).toContain("bad-value-type");
    expect(
      codes(
        content({
          filters: { field: "status", op: "notIn", value: "active" },
        }),
      ),
    ).toContain("bad-value-type");
    expect(
      codes(content({ filters: { field: "status", op: "in" } })).length,
    ).toBeGreaterThan(0);
    // Array operands remain the valid shape.
    expect(
      codes(
        content({
          filters: { field: "status", op: "in", value: ["active"] },
        }),
      ),
    ).toEqual([]);
  });

  it("resolves keyed count columns and rejects unknown or row-dependent keys", () => {
    expect(
      codes(
        content({
          aggregations: [
            { op: "count", key: "nonexistentColumn", as: "total" },
          ],
        }),
      ),
    ).toContain("unknown-column");
    // count is exempt from per-type capability lists: firstName carries no
    // aggregate entries yet a keyed count on it is valid.
    expect(
      codes(
        content({
          aggregations: [{ op: "count", key: "firstName", as: "total" }],
        }),
      ),
    ).toEqual([]);
    const rowDependentField = customField("private_note", "text", {
      access: { read: "self", write: "self" },
    });
    expect(
      codes(
        content({
          columns: [
            { key: "customFields.private_note", label: "Private note" },
          ],
          aggregations: [
            { op: "count", key: "customFields.private_note", as: "total" },
          ],
        }),
        { ...registry, customFieldDefinitions: [rowDependentField] },
      ),
    ).toContain("aggregation-not-permitted");
  });

  it("never trusts the mutable currency setting as single-currency proof", () => {
    const configuredSalary = customField("salary", "currency", {
      currencyCode: "USD",
    });
    const configuredRegistry = {
      ...registry,
      customFieldDefinitions: [configuredSalary],
    };
    const report = content({
      columns: [{ key: "customFields.salary", label: "Salary" }],
      aggregations: [{ op: "sum", key: "customFields.salary", as: "payroll" }],
      filters: undefined,
    });
    expect(codes(report, configuredRegistry)).toContain(
      "mixed-currency-aggregate",
    );
  });

  it("pins currencies through same-currency disjunctions and narrowing conjunctions", () => {
    const moneyColumn = { key: "customFields.salary", label: "Salary" };
    const aggregate = [
      { op: "sum", key: "customFields.salary", as: "payroll" },
    ];
    const lkr = (amountMinor: string) => ({ amountMinor, currencyCode: "LKR" });
    const usd = (amountMinor: string) => ({ amountMinor, currencyCode: "USD" });
    const salaryEq = (value: unknown) => ({
      field: "customFields.salary",
      op: "eq",
      value,
    });

    // any[eq LKR, eq LKR] — every branch constrained, union is one currency.
    const sameCurrencyAny = content({
      columns: [moneyColumn],
      aggregations: aggregate,
      filters: { any: [salaryEq(lkr("100000")), salaryEq(lkr("200000"))] },
    });
    expect(codes(sameCurrencyAny)).not.toContain("mixed-currency-aggregate");

    // any[eq LKR, eq USD] — union spans two currencies, still a hard reject.
    const mixedCurrencyAny = content({
      columns: [moneyColumn],
      aggregations: aggregate,
      filters: { any: [salaryEq(lkr("100000")), salaryEq(usd("200000"))] },
    });
    expect(codes(mixedCurrencyAny)).toContain("mixed-currency-aggregate");

    // any[eq LKR, status-eq] — a branch that constrains nothing about the
    // money column voids the pin even though the other branch pins LKR.
    const unconstrainedBranch = content({
      columns: [moneyColumn],
      aggregations: aggregate,
      filters: {
        any: [
          salaryEq(lkr("100000")),
          { field: "status", op: "eq", value: "active" },
        ],
      },
    });
    expect(codes(unconstrainedBranch)).toContain("mixed-currency-aggregate");

    // all[in [LKR,USD], eq LKR] — the conjunction narrows the two-currency
    // membership list to exactly one currency.
    const narrowingAll = content({
      columns: [moneyColumn],
      aggregations: aggregate,
      filters: {
        all: [
          {
            field: "customFields.salary",
            op: "in",
            value: [lkr("100000"), usd("100000")],
          },
          salaryEq(lkr("50000")),
        ],
      },
    });
    expect(codes(narrowingAll)).not.toContain("mixed-currency-aggregate");
  });

  it("rejects range and substring operators on money columns", () => {
    const moneyColumn = { key: "customFields.salary", label: "Salary" };
    const rangeFilter = content({
      columns: [moneyColumn],
      aggregations: [{ op: "sum", key: "customFields.salary", as: "payroll" }],
      filters: {
        field: "customFields.salary",
        op: "lt",
        value: { amountMinor: "100000", currencyCode: "LKR" },
      },
    });
    expect(codes(rangeFilter).length).toBeGreaterThan(0);
  });

  it("accepts null-check operators without a value key and rejects supplied operands", () => {
    // §12.2 null checks carry no operand — the leaf grammar must neither
    // require the `value` key nor reject its absence; both directions were
    // unusable while the schema treated z.unknown() as a required key.
    expect(
      codes(
        content({ filters: { field: "customFields.salary", op: "isNull" } }),
      ),
    ).toEqual([]);
    expect(
      codes(
        content({
          filters: { field: "customFields.salary", op: "isNotNull" },
        }),
      ),
    ).toEqual([]);
    expect(
      codes(content({ filters: { field: "status", op: "isNull" } })),
    ).toEqual([]);
    // An explicitly supplied operand on a null check remains a hard reject.
    expect(
      codes(
        content({
          filters: { field: "customFields.salary", op: "isNull", value: null },
        }),
      ),
    ).toContain("bad-operator");
    // Non-null operators still require a literal — absence is not tolerated.
    expect(
      codes(content({ filters: { field: "status", op: "eq" } })).length,
    ).toBeGreaterThan(0);
  });
});
