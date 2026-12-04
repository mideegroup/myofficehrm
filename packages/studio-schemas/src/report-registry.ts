import type { FieldGroup } from "./primitives.js";

export const REPORT_DATA_SOURCE_KEYS = [
  "employee",
  "leave-request",
  "leave-balance",
] as const;
export type ReportDataSourceKey = (typeof REPORT_DATA_SOURCE_KEYS)[number];
export const REPORT_VALUE_TYPES = [
  "string",
  "number",
  "boolean",
  "date",
  "date-time",
  "uuid",
  "money",
  "string-list",
  "file-reference",
  "reference",
] as const;
export type ReportValueType = (typeof REPORT_VALUE_TYPES)[number];
export const REPORT_COLUMN_AGGREGATE_OPS = [
  "sum",
  "avg",
  "min",
  "max",
] as const;
export type ReportColumnAggregateOp =
  (typeof REPORT_COLUMN_AGGREGATE_OPS)[number];

export type ReportColumnCapabilities = {
  readonly filter: boolean;
  readonly sort: boolean;
  readonly group: boolean;
  /** `count` is always valid and deliberately is not listed here. */
  readonly aggregates: readonly ReportColumnAggregateOp[];
};
export type ReportReferenceProjection = {
  readonly entity:
    | "employee"
    | "legal-entity"
    | "department"
    | "position"
    | "location"
    | "work-schedule"
    | "holiday-calendar"
    | "leave-type";
  readonly path: string;
  readonly projection: string;
};
export type ReportColumnRegistration = {
  readonly key: string;
  readonly label: string;
  readonly type: ReportValueType;
  readonly nullable?: boolean;
  readonly capabilities: ReportColumnCapabilities;
  readonly fieldGroup?: FieldGroup;
  readonly reference?: ReportReferenceProjection;
  readonly money?: { readonly currencyCode?: string };
};
export type ReportDataSourceRegistration = {
  readonly key: ReportDataSourceKey;
  readonly rootReadContract: string;
  readonly rootRowAccess: {
    readonly rootEntity: "employees" | "leave-requests" | "leave-balances";
    readonly permission: "employee:read" | "leave:read";
    readonly scopeBounded: true;
  };
  readonly customFields:
    | { readonly supported: true; readonly target: "employee" }
    | { readonly supported: false };
  readonly columns: readonly ReportColumnRegistration[];
};

const NUM = ["sum", "avg", "min", "max"] as const;
const ORD = ["min", "max"] as const;
type ColOpts = Partial<
  Pick<
    ReportColumnRegistration,
    "nullable" | "fieldGroup" | "reference" | "money"
  >
> & {
  filter?: boolean;
  sort?: boolean;
  group?: boolean;
  aggregates?: readonly ReportColumnAggregateOp[];
};
function col(
  key: string,
  label: string,
  type: ReportValueType,
  o: ColOpts = {},
): ReportColumnRegistration {
  return {
    key,
    label,
    type,
    ...(o.nullable === true ? { nullable: true } : {}),
    capabilities: {
      filter: o.filter ?? true,
      sort: o.sort ?? true,
      group: o.group ?? true,
      aggregates: o.aggregates ?? [],
    },
    ...(o.fieldGroup !== undefined ? { fieldGroup: o.fieldGroup } : {}),
    ...(o.reference !== undefined ? { reference: o.reference } : {}),
    ...(o.money !== undefined ? { money: o.money } : {}),
  };
}
function id(label: string): ReportColumnRegistration {
  return col("id", label, "uuid", { sort: false, group: false });
}
function ref(
  key: string,
  label: string,
  entity: ReportReferenceProjection["entity"],
  path: string,
  projection: string,
  type: ReportValueType = "string",
): ReportColumnRegistration {
  return col(key, label, type, {
    nullable: true,
    reference: { entity, path, projection },
  });
}
function refs(
  prefix: "employee" | "leaveType",
): readonly ReportColumnRegistration[] {
  if (prefix === "employee")
    return [
      ref(
        "employee.employeeNumber",
        "Employee #",
        "employee",
        "employee",
        "employeeNumber",
      ),
      ref(
        "employee.firstName",
        "Employee first name",
        "employee",
        "employee",
        "firstName",
      ),
      ref(
        "employee.lastName",
        "Employee last name",
        "employee",
        "employee",
        "lastName",
      ),
      ref(
        "employee.status",
        "Employee status",
        "employee",
        "employee",
        "status",
      ),
    ];
  return [
    ref("leaveType.code", "Leave type code", "leave-type", "leaveType", "code"),
    ref("leaveType.name", "Leave type", "leave-type", "leaveType", "name"),
    ref("leaveType.unit", "Leave type unit", "leave-type", "leaveType", "unit"),
    ref(
      "leaveType.paid",
      "Paid leave type",
      "leave-type",
      "leaveType",
      "paid",
      "boolean",
    ),
    ref(
      "leaveType.active",
      "Leave type active",
      "leave-type",
      "leaveType",
      "active",
      "boolean",
    ),
  ];
}

const employeeOrgColumns = [
  col("jobTitle", "Job title", "string", { nullable: true }),
  col("employmentType", "Employment type", "string", { nullable: true }),
  col("employmentBasis", "Employment basis", "string", { nullable: true }),
  col("startDate", "Employment start date", "date", {
    nullable: true,
    aggregates: ORD,
  }),
  col("probationEndDate", "Probation end date", "date", {
    nullable: true,
    aggregates: ORD,
  }),
  col("confirmationDate", "Confirmation date", "date", {
    nullable: true,
    aggregates: ORD,
  }),
  ref(
    "legalEntity.code",
    "Legal entity code",
    "legal-entity",
    "legalEntity",
    "code",
  ),
  ref(
    "legalEntity.name",
    "Legal entity",
    "legal-entity",
    "legalEntity",
    "name",
  ),
  ref(
    "legalEntity.currencyCode",
    "Legal entity currency",
    "legal-entity",
    "legalEntity",
    "currencyCode",
  ),
  ref("department.code", "Department code", "department", "department", "code"),
  ref("department.name", "Department", "department", "department", "name"),
  ref("position.code", "Position code", "position", "position", "code"),
  ref("position.title", "Position", "position", "position", "title"),
  ref("location.code", "Location code", "location", "location", "code"),
  ref("location.name", "Location", "location", "location", "name"),
  ref(
    "manager.employeeNumber",
    "Manager employee #",
    "employee",
    "manager",
    "employeeNumber",
  ),
  ref(
    "manager.firstName",
    "Manager first name",
    "employee",
    "manager",
    "firstName",
  ),
  ref(
    "manager.lastName",
    "Manager last name",
    "employee",
    "manager",
    "lastName",
  ),
  ref(
    "workSchedule.name",
    "Work schedule",
    "work-schedule",
    "workSchedule",
    "name",
  ),
  ref(
    "holidayCalendar.name",
    "Holiday calendar",
    "holiday-calendar",
    "holidayCalendar",
    "name",
  ),
] as const;

/** workflow-reporting §12.1 — exactly the initial code-owned read contracts.
 *  `team:read` is deliberately absent everywhere: it is not a report row-read
 *  path. Widening this registry is a code amendment with tests, never tenant
 *  configuration. */
export const REPORT_DATA_SOURCE_REGISTRY: readonly ReportDataSourceRegistration[] =
  [
    {
      key: "employee",
      rootReadContract:
        "employee profile + live org reference projections + custom_fields",
      rootRowAccess: {
        rootEntity: "employees",
        permission: "employee:read",
        scopeBounded: true,
      },
      customFields: { supported: true, target: "employee" },
      columns: [
        id("Employee ID"),
        col("employeeNumber", "Employee #", "string", { nullable: true }),
        col("firstName", "First name", "string"),
        col("middleName", "Middle name", "string", { nullable: true }),
        col("lastName", "Last name", "string"),
        col("preferredName", "Preferred name", "string", { nullable: true }),
        col("workEmail", "Work email", "string", { nullable: true }),
        col("personalEmail", "Personal email", "string", {
          nullable: true,
          fieldGroup: "identity",
        }),
        col("phone", "Phone", "string", { nullable: true }),
        col("dateOfBirth", "Date of birth", "date", {
          nullable: true,
          fieldGroup: "identity",
          aggregates: ORD,
        }),
        col("status", "Employee status", "string"),
        ...employeeOrgColumns,
        col("createdAt", "Created at", "date-time", { aggregates: ORD }),
        col("updatedAt", "Updated at", "date-time", { aggregates: ORD }),
      ],
    },
    {
      key: "leave-request",
      rootReadContract: "leave request + employee/type/type-status projections",
      rootRowAccess: {
        rootEntity: "leave-requests",
        permission: "leave:read",
        scopeBounded: true,
      },
      customFields: { supported: false },
      columns: [
        id("Leave request ID"),
        ...refs("employee"),
        ...refs("leaveType"),
        col("startDate", "Start date", "date", { aggregates: ORD }),
        col("endDate", "End date", "date", { aggregates: ORD }),
        col("startHalf", "Start half-day", "boolean", { nullable: true }),
        col("endHalf", "End half-day", "boolean", { nullable: true }),
        col("unit", "Unit", "string"),
        col("hours", "Hours", "number", { nullable: true, aggregates: NUM }),
        col("amount", "Amount", "number", { nullable: true, aggregates: NUM }),
        col("status", "Request status", "string"),
        col("reason", "Reason", "string", { nullable: true, group: false }),
        col("hasAttachment", "Has attachment", "boolean"),
        col("decidedAt", "Decided at", "date-time", {
          nullable: true,
          aggregates: ORD,
        }),
        col("createdAt", "Created at", "date-time", { aggregates: ORD }),
        col("updatedAt", "Updated at", "date-time", { aggregates: ORD }),
      ],
    },
    {
      key: "leave-balance",
      rootReadContract: "leave balance + employee/type projections",
      rootRowAccess: {
        rootEntity: "leave-balances",
        permission: "leave:read",
        scopeBounded: true,
      },
      customFields: { supported: false },
      columns: [
        id("Leave balance ID"),
        ...refs("employee"),
        ...refs("leaveType"),
        col("period", "Period", "date", { aggregates: ORD }),
        col("entitled", "Entitled", "number", { aggregates: NUM }),
        col("taken", "Taken", "number", { aggregates: NUM }),
        col("pending", "Pending", "number", { aggregates: NUM }),
        col("adjusted", "Adjusted", "number", { aggregates: NUM }),
        col("available", "Available", "number", { aggregates: NUM }),
        col("createdAt", "Created at", "date-time", { aggregates: ORD }),
        col("updatedAt", "Updated at", "date-time", { aggregates: ORD }),
      ],
    },
  ];

export function reportDataSource(
  key: string,
  registry: readonly ReportDataSourceRegistration[] = REPORT_DATA_SOURCE_REGISTRY,
): ReportDataSourceRegistration | undefined {
  return registry.find((entry) => entry.key === key);
}
