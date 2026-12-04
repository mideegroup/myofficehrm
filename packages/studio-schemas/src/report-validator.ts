import type { CustomFieldDefinition } from "./definitions.js";
import { currencyValueSchema } from "./field-types.js";
import {
  reportDefinitionContentSchema,
  type ReportConditionNode,
  type ReportDefinitionContent,
} from "./report-definitions.js";
import type {
  ReportColumnRegistration,
  ReportDataSourceRegistration,
  ReportValueType,
} from "./report-registry.js";
import {
  analyzeWorkflowCondition,
  validateWorkflowConditionLiteral,
  type WorkflowCondition,
  type WorkflowFactDefinition,
} from "./workflow-conditions.js";

export type ReportValidationIssue = {
  readonly code: string;
  readonly message: string;
  readonly path: readonly (string | number)[];
  readonly degradation?: "unresolved-column" | "non-executable-data-source";
};
export type ReportValidationRegistry = {
  readonly dataSources: readonly ReportDataSourceRegistration[];
  readonly permissionKeys: readonly string[];
  readonly customFieldDefinitions: readonly CustomFieldDefinition[];
};
export type ReportColumnResolution =
  | {
      readonly key: string;
      readonly status: "resolved";
      readonly column: ReportColumnRegistration;
    }
  | {
      readonly key: string;
      readonly status: "unresolved";
      readonly degradation: "unresolved-column";
      readonly marker: typeof REPORT_UNRESOLVED_COLUMN_MARKER;
      readonly omittable: true;
    };

/** §11.3 degradation vocabulary. Column loss is visible and omittable;
 *  data-source loss renders the report non-executable. They are deliberately
 *  different classes. */
export const REPORT_UNRESOLVED_COLUMN_MARKER =
  "REPORT_UNRESOLVED_COLUMN" as const;
export const REPORT_DEGRADATION_CLASSES = {
  unresolvedColumn: "unresolved-column",
  nonExecutableDataSource: "non-executable-data-source",
} as const;

const CUSTOM_PREFIX = "customFields.";
const CUSTOM_LIMIT = 8;
const FILTER_DEPTH_LIMIT = 3;
const FILTER_LEAF_LIMIT = 12;
const IN_LIST_LIMIT = 100;

type Resolved = ReportColumnRegistration & {
  readonly customField?: CustomFieldDefinition;
};

function issue(
  code: string,
  message: string,
  path: readonly (string | number)[],
  degradation?: ReportValidationIssue["degradation"],
): ReportValidationIssue {
  return {
    code,
    message,
    path,
    ...(degradation !== undefined ? { degradation } : {}),
  };
}
type ZodIssueLike = {
  code?: string | undefined;
  path?: readonly (string | number | symbol)[] | undefined;
  message?: string | undefined;
  params?: unknown;
  errors?: readonly (readonly ZodIssueLike[])[] | undefined;
};
function flattenZodIssues(issues: readonly ZodIssueLike[]): ZodIssueLike[] {
  const flattened: ZodIssueLike[] = [];
  for (const issueLike of issues) {
    if (
      issueLike.code === "invalid_union" &&
      issueLike.errors !== undefined &&
      issueLike.errors.length > 0
    ) {
      for (const branch of issueLike.errors)
        flattened.push(...flattenZodIssues(branch));
    } else flattened.push(issueLike);
  }
  return flattened;
}
function zodIssues(raw: unknown): ReportValidationIssue[] {
  const parsed = reportDefinitionContentSchema.safeParse(raw);
  if (parsed.success) return [];
  return flattenZodIssues(parsed.error.issues as ZodIssueLike[]).map(
    (issueLike) => {
      const path = (issueLike.path ?? []).filter(
        (part): part is string | number =>
          typeof part === "string" || typeof part === "number",
      );
      const params = issueLike.params;
      let code = issueLike.code ?? "bad-value-type";
      if (typeof params === "object" && params !== null && "code" in params) {
        const paramCode = (params as { code?: unknown }).code;
        if (typeof paramCode === "string") code = paramCode;
      } else if (path.includes("outputFormats"))
        code = "unsupported-output-format";
      else if (path.includes("op")) code = "bad-operator";
      return {
        code,
        message: issueLike.message ?? "invalid report definition",
        path,
      };
    },
  );
}
function workflowShape(node: ReportConditionNode): WorkflowCondition {
  if ("field" in node)
    return {
      path: node.field,
      op: node.op as never,
      value: node.value as never,
    };
  if ("all" in node) return { all: node.all.map(workflowShape) };
  if ("any" in node) return { any: node.any.map(workflowShape) };
  return { not: workflowShape(node.not) };
}
function leaves(
  node: ReportConditionNode,
  path: readonly (string | number)[] = [],
): readonly {
  node: Extract<ReportConditionNode, { field: string }>;
  path: readonly (string | number)[];
}[] {
  if ("field" in node) return [{ node, path }];
  if ("all" in node)
    return node.all.flatMap((child, i) => leaves(child, [...path, "all", i]));
  if ("any" in node)
    return node.any.flatMap((child, i) => leaves(child, [...path, "any", i]));
  return leaves(node.not, [...path, "not"]);
}
function workflowFactType(
  type: ReportValueType,
): WorkflowFactDefinition["type"] | undefined {
  if (type === "string") return "string";
  if (type === "number") return "number";
  if (type === "boolean") return "boolean";
  if (type === "date") return "date";
  if (type === "date-time") return "date-time";
  if (type === "uuid") return "uuid";
  return undefined;
}
function validMoneyLiteral(op: string, value: unknown): boolean {
  if (op === "isNull" || op === "isNotNull") return value === null;
  if (op === "in" || op === "notIn") {
    return (
      Array.isArray(value) &&
      value.length <= IN_LIST_LIMIT &&
      value.every((entry) => currencyValueSchema.safeParse(entry).success)
    );
  }
  if (!["eq", "ne", "lt", "lte", "gt", "gte"].includes(op)) return false;
  return currencyValueSchema.safeParse(value).success;
}
function customColumn(definition: CustomFieldDefinition): Resolved {
  const config =
    typeof definition.config === "object" && definition.config !== null
      ? (definition.config as Record<string, unknown>)
      : {};
  const access =
    typeof config.access === "object" && config.access !== null
      ? (config.access as Record<string, unknown>)
      : {};
  const rowDependent = access.read === "self" || access.read === "manager";
  const typeMap: Record<string, ReportValueType> = {
    text: "string",
    textarea: "string",
    email: "string",
    phone: "string",
    url: "string",
    select: "string",
    radio: "string",
    number: "number",
    currency: "money",
    date: "date",
    "date-time": "date-time",
    boolean: "boolean",
    "multi-select": "string-list",
    file: "file-reference",
    image: "file-reference",
    "employee-ref": "reference",
    "department-ref": "reference",
    "location-ref": "reference",
  };
  const type = typeMap[definition.type] ?? "string";
  const scalar =
    type === "string" ||
    type === "number" ||
    type === "boolean" ||
    type === "date" ||
    type === "date-time" ||
    type === "money";
  const numeric = type === "number" || type === "money";
  const ordered = numeric || type === "date" || type === "date-time";
  const usable = scalar && !rowDependent;
  return {
    key: `${CUSTOM_PREFIX}${definition.key}`,
    label: definition.label,
    type,
    capabilities: {
      filter: usable,
      sort: usable,
      group: usable,
      aggregates: usable
        ? numeric
          ? ["sum", "avg", "min", "max"]
          : ordered
            ? ["min", "max"]
            : []
        : [],
    },
    ...(definition.fieldGroup !== null
      ? { fieldGroup: definition.fieldGroup }
      : {}),
    ...(type === "money"
      ? {
          money:
            typeof config.currencyCode === "string"
              ? { currencyCode: config.currencyCode }
              : {},
        }
      : {}),
    customField: definition,
  };
}
function resolveColumns(
  source: ReportDataSourceRegistration,
  registry: ReportValidationRegistry,
): ReadonlyMap<string, Resolved> {
  const columns = new Map<string, Resolved>(
    source.columns.map((column) => [column.key, column]),
  );
  if (source.customFields.supported) {
    for (const definition of registry.customFieldDefinitions) {
      if (
        definition.target === source.customFields.target &&
        definition.active
      ) {
        columns.set(
          `${CUSTOM_PREFIX}${definition.key}`,
          customColumn(definition),
        );
      }
    }
  }
  return columns;
}
function mandatoryCurrencies(
  node: ReportConditionNode | undefined,
  key: string,
): Set<string> {
  const out = new Set<string>();
  if (!node) return out;
  if ("field" in node) {
    if (node.field === key && (node.op === "eq" || node.op === "in")) {
      const values =
        node.op === "in" && Array.isArray(node.value)
          ? node.value
          : [node.value];
      for (const value of values) {
        const parsed = currencyValueSchema.safeParse(value);
        if (parsed.success) out.add(parsed.data.currencyCode);
      }
    }
    return out;
  }
  if ("all" in node)
    for (const child of node.all)
      for (const currency of mandatoryCurrencies(child, key)) out.add(currency);
  return out;
}

function validateInternal(
  raw: unknown,
  registry: ReportValidationRegistry,
  runtime: boolean,
) {
  const issues = zodIssues(raw);
  if (issues.length > 0)
    return {
      issues,
      executable: false,
      columnResolutions: [] as ReportColumnResolution[],
    };
  const content = raw as ReportDefinitionContent;
  const definition = content.definition;
  const source = registry.dataSources.find(
    (entry) => entry.key === content.dataSource,
  );
  const columns = source
    ? resolveColumns(source, registry)
    : new Map<string, Resolved>();
  const columnResolutions: ReportColumnResolution[] = [];

  if (!source) {
    issues.push(
      issue(
        "unknown-data-source",
        `unknown report data source '${content.dataSource}'`,
        ["dataSource"],
        runtime
          ? REPORT_DEGRADATION_CLASSES.nonExecutableDataSource
          : undefined,
      ),
    );
  }

  const seen = new Set<string>();
  let customCount = 0;
  definition.columns.forEach((column, index) => {
    if (seen.has(column.key))
      issues.push(
        issue("duplicate-column", `duplicate report column '${column.key}'`, [
          "definition",
          "columns",
          index,
          "key",
        ]),
      );
    seen.add(column.key);
    if (column.key.startsWith(CUSTOM_PREFIX)) customCount += 1;
    const resolved = columns.get(column.key);
    if (resolved)
      columnResolutions.push({
        key: column.key,
        status: "resolved",
        column: resolved,
      });
    else {
      issues.push(
        issue(
          "unknown-column",
          `unknown report column '${column.key}'`,
          ["definition", "columns", index, "key"],
          runtime ? REPORT_DEGRADATION_CLASSES.unresolvedColumn : undefined,
        ),
      );
      columnResolutions.push({
        key: column.key,
        status: "unresolved",
        degradation: "unresolved-column",
        marker: REPORT_UNRESOLVED_COLUMN_MARKER,
        omittable: true,
      });
    }
  });
  if (customCount > CUSTOM_LIMIT)
    issues.push(
      issue(
        "custom-field-limit",
        `at most ${CUSTOM_LIMIT} custom field columns are permitted`,
        ["definition", "columns"],
      ),
    );

  const validateReference = (
    key: string,
    capability: "filter" | "sort" | "group",
    path: readonly (string | number)[],
  ): Resolved | undefined => {
    const column = columns.get(key);
    if (!column) {
      // Non-output references cannot be silently omitted without changing the
      // result set; runtime drift therefore remains a hard validation issue.
      issues.push(
        issue("unknown-column", `unknown report column '${key}'`, path),
      );
      return undefined;
    }
    if (!column.capabilities[capability])
      issues.push(
        issue(
          `column-not-${capability === "filter" ? "filterable" : capability === "sort" ? "sortable" : "groupable"}`,
          `column '${key}' is not ${capability}able`,
          path,
        ),
      );
    return column;
  };

  if (definition.filters) {
    const analysis = analyzeWorkflowCondition(
      workflowShape(definition.filters),
    );
    if (analysis.depth > FILTER_DEPTH_LIMIT)
      issues.push(
        issue("depth-limit", `filter depth ${analysis.depth} exceeds 3`, [
          "definition",
          "filters",
        ]),
      );
    if (analysis.leaves > FILTER_LEAF_LIMIT)
      issues.push(
        issue("leaf-limit", `filter leaf count ${analysis.leaves} exceeds 12`, [
          "definition",
          "filters",
        ]),
      );
    for (const leaf of leaves(definition.filters, ["definition", "filters"])) {
      const column = validateReference(leaf.node.field, "filter", [
        ...leaf.path,
        "field",
      ]);
      if (!column) continue;
      if (
        Array.isArray(leaf.node.value) &&
        (leaf.node.op === "in" || leaf.node.op === "notIn") &&
        leaf.node.value.length > IN_LIST_LIMIT
      ) {
        issues.push(
          issue(
            "in-list-limit",
            "in-list literals are limited to 100 entries",
            [...leaf.path, "value"],
          ),
        );
      }
      let failures: readonly { code: string; message: string }[] = [];
      if (column.type === "money") {
        if (!validMoneyLiteral(leaf.node.op, leaf.node.value))
          failures = [
            {
              code: "bad-value-type",
              message:
                "money literals use lossless {amountMinor,currencyCode} values",
            },
          ];
      } else {
        const factType = workflowFactType(column.type);
        if (factType) {
          const failure = validateWorkflowConditionLiteral(
            { type: factType },
            {
              path: leaf.node.field,
              op: leaf.node.op as never,
              value: leaf.node.value as never,
            },
          );
          failures = failure === undefined ? [] : [failure];
        }
      }
      for (const failure of failures)
        issues.push(
          issue(failure.code, failure.message, [...leaf.path, "value"]),
        );
    }
  }

  definition.sorting?.forEach((sort, i) =>
    validateReference(sort.key, "sort", ["definition", "sorting", i, "key"]),
  );
  definition.grouping?.forEach((group, i) =>
    validateReference(group.key, "group", ["definition", "grouping", i, "key"]),
  );

  definition.aggregations?.forEach((aggregation, i) => {
    if (aggregation.op === "count") return;
    if (!aggregation.key) {
      issues.push(
        issue(
          "aggregation-key-required",
          `${aggregation.op} requires a column key`,
          ["definition", "aggregations", i, "key"],
        ),
      );
      return;
    }
    const column = columns.get(aggregation.key);
    if (!column) {
      issues.push(
        issue("unknown-column", `unknown report column '${aggregation.key}'`, [
          "definition",
          "aggregations",
          i,
          "key",
        ]),
      );
      return;
    }
    if (
      !(column.capabilities.aggregates as readonly string[]).includes(
        aggregation.op,
      )
    ) {
      issues.push(
        issue(
          "aggregation-not-permitted",
          `${aggregation.op} is not valid for ${column.type} column '${aggregation.key}'`,
          ["definition", "aggregations", i, "op"],
        ),
      );
      return;
    }
    if (column.type === "money") {
      const pinned = column.money?.currencyCode;
      const grouped =
        definition.grouping?.some((group) => group.key === aggregation.key) ===
        true;
      const currencies = mandatoryCurrencies(
        definition.filters,
        aggregation.key,
      );
      if (!pinned && !grouped && currencies.size !== 1) {
        issues.push(
          issue(
            "mixed-currency-aggregate",
            "money aggregation requires a pinned currency, grouping by the money column, or an equality/in filter to exactly one currency",
            ["definition", "aggregations", i],
          ),
        );
      }
    }
  });

  const permissions = new Set(registry.permissionKeys);
  definition.permissions?.forEach((permission, i) => {
    if (!permissions.has(permission))
      issues.push(
        issue(
          "unknown-permission",
          `permission '${permission}' does not exist`,
          ["definition", "permissions", i],
        ),
      );
  });

  return { issues, executable: source !== undefined, columnResolutions };
}

/** Publish/import validation: malformed or unknown members are hard rejects.
 *  `permissions` are existence-validated only — they narrow execution and can
 *  never grant report keys, row visibility, field groups, or scope. */
export function validateReportDefinitionForPublish(
  content: unknown,
  registry: ReportValidationRegistry,
): {
  readonly valid: boolean;
  readonly issues: readonly ReportValidationIssue[];
} {
  const result = validateInternal(content, registry, false);
  return { valid: result.issues.length === 0, issues: result.issues };
}

/** Runtime registry-shrink revalidation contract for T7. Unknown output
 *  columns are visible unresolved markers and omittable; unknown data source
 *  makes the whole report non-executable. Non-output references are never
 *  silently dropped because doing so would widen or reorder the result set. */
export function revalidateReportDefinitionForRuntime(
  content: unknown,
  registry: ReportValidationRegistry,
): {
  readonly executable: boolean;
  readonly issues: readonly ReportValidationIssue[];
  readonly columnResolutions: readonly ReportColumnResolution[];
} {
  const result = validateInternal(content, registry, true);
  return {
    executable:
      result.executable &&
      !result.issues.some(
        (entry) =>
          entry.degradation !== REPORT_DEGRADATION_CLASSES.unresolvedColumn,
      ),
    issues: result.issues,
    columnResolutions: result.columnResolutions,
  };
}
