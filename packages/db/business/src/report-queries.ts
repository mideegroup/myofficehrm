import { and, asc, eq, isNotNull, sql, type SQL } from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { SYSTEM_PRINCIPAL_ID } from "./seed.js";
import {
  fileObjects,
  reportDefinitions,
  reportExecutions,
  scheduledJobs,
} from "./schema.js";

/**
 * workflow-reporting §§12–14 — the report execution query seam. This module
 * is the ONLY place report SQL is compiled. Logical report keys resolve
 * through closed code-owned physical maps; user payloads contribute values
 * only as bound parameters. Generated aliases are integer-derived compiler
t */

export type ReportQueryCondition =
  | { field: string; op: string; value?: unknown }
  | { all: readonly ReportQueryCondition[] }
  | { any: readonly ReportQueryCondition[] }
  | { not: ReportQueryCondition };

export interface ReportQueryColumnInput {
  key: string;
  type: string;
  customFieldKey?: string | undefined;
}
export interface ReportQueryInput {
  dataSource: "employee" | "leave-request" | "leave-balance";
  columns: readonly ReportQueryColumnInput[];
  filters?: ReportQueryCondition | undefined;
  sorting?: readonly { key: string; direction: "asc" | "desc" }[] | undefined;
  grouping?: readonly { key: string }[] | undefined;
  aggregations?:
    | readonly {
        op: "count" | "sum" | "avg" | "min" | "max";
        key?: string;
        as: string;
      }[]
    | undefined;
  /** Employee ids the caller's intersected scope grants reach; undefined = all. */
  visibleEmployeeIds?: readonly string[] | undefined;
  /** Logical key → wire type resolver supplied by the runtime validator. */
  columnTypes: Record<string, string>;
  cursor?: readonly unknown[] | undefined;
  limit: number;
  timeoutMs: number;
}

export type ReportRawRow = Record<string, unknown>;

type Physical = {
  type: string;
  expr: SQL;
  /** Reference id expression for registry reference projections. */
  refId?: SQL;
};
type SourcePhysical = {
  from: SQL;
  rootId: SQL;
  rootEmployeeId: SQL;
  live: SQL;
  columns: Readonly<Record<string, Physical>>;
};

const E = (type: string, expr: SQL, refId?: SQL): Physical => ({
  type,
  expr,
  ...(refId === undefined ? {} : { refId }),
});

const employeeColumns: Record<string, Physical> = {
  id: E("uuid", sql`r.id`),
  employeeNumber: E("string", sql`r.employee_number`),
  firstName: E("string", sql`r.first_name`),
  middleName: E("string", sql`r.middle_name`),
  lastName: E("string", sql`r.last_name`),
  preferredName: E("string", sql`r.preferred_name`),
  workEmail: E("string", sql`r.work_email`),
  personalEmail: E("string", sql`r.personal_email`),
  phone: E("string", sql`r.phone`),
  dateOfBirth: E("date", sql`r.date_of_birth`),
  status: E("string", sql`r.status`),
  jobTitle: E("string", sql`em.job_title`),
  employmentType: E("string", sql`em.employment_type`),
  employmentBasis: E("string", sql`em.employment_basis`),
  startDate: E("date", sql`em.start_date`),
  probationEndDate: E("date", sql`em.probation_end_date`),
  confirmationDate: E("date", sql`em.confirmation_date`),
  "legalEntity.code": E("string", sql`le.code`, sql`le.id`),
  "legalEntity.name": E("string", sql`le.name`, sql`le.id`),
  "legalEntity.currencyCode": E("string", sql`le.currency_code`, sql`le.id`),
  "department.code": E("string", sql`d.code`, sql`d.id`),
  "department.name": E("string", sql`d.name`, sql`d.id`),
  "position.code": E("string", sql`p.code`, sql`p.id`),
  "position.title": E("string", sql`p.title`, sql`p.id`),
  "location.code": E("string", sql`l.code`, sql`l.id`),
  "location.name": E("string", sql`l.name`, sql`l.id`),
  "manager.employeeNumber": E("string", sql`mgr.employee_number`, sql`mgr.id`),
  "manager.firstName": E("string", sql`mgr.first_name`, sql`mgr.id`),
  "manager.lastName": E("string", sql`mgr.last_name`, sql`mgr.id`),
  "workSchedule.name": E("string", sql`ws.name`, sql`ws.id`),
  "holidayCalendar.name": E("string", sql`hc.name`, sql`hc.id`),
  createdAt: E("date-time", sql`r.created_at`),
  updatedAt: E("date-time", sql`r.updated_at`),
};

function leaveEmployeeRefColumns(prefix: string): Record<string, Physical> {
  return {
    [`${prefix}.employeeNumber`]: E(
      "string",
      sql`emp.employee_number`,
      sql`emp.id`,
    ),
    [`${prefix}.firstName`]: E("string", sql`emp.first_name`, sql`emp.id`),
    [`${prefix}.lastName`]: E("string", sql`emp.last_name`, sql`emp.id`),
    [`${prefix}.status`]: E("string", sql`emp.status`, sql`emp.id`),
  };
}
function leaveTypeRefColumns(): Record<string, Physical> {
  return {
    "leaveType.code": E("string", sql`lt.code`, sql`lt.id`),
    "leaveType.name": E("string", sql`lt.name`, sql`lt.id`),
    "leaveType.unit": E("string", sql`lt.unit`, sql`lt.id`),
    "leaveType.paid": E("boolean", sql`lt.paid`, sql`lt.id`),
    "leaveType.active": E("boolean", sql`lt.active`, sql`lt.id`),
  };
}

const SOURCES: Record<ReportQueryInput["dataSource"], SourcePhysical> = {
  employee: {
    from: sql`
      FROM business.employees r
      LEFT JOIN business.employments em
        ON em.tenant_id = r.tenant_id AND em.employee_id = r.id AND em.status = 'active'
      LEFT JOIN business.legal_entities le
        ON le.tenant_id = r.tenant_id AND le.id = r.legal_entity_id
      LEFT JOIN business.departments d
        ON d.tenant_id = r.tenant_id AND d.id = r.department_id
      LEFT JOIN business.positions p
        ON p.tenant_id = r.tenant_id AND p.id = r.position_id
      LEFT JOIN business.locations l
        ON l.tenant_id = r.tenant_id AND l.id = r.location_id
      LEFT JOIN business.employees mgr
        ON mgr.tenant_id = r.tenant_id AND mgr.id = r.manager_id
      LEFT JOIN business.work_schedules ws
        ON ws.tenant_id = r.tenant_id AND ws.id = r.work_schedule_id
      LEFT JOIN business.holiday_calendars hc
        ON hc.tenant_id = r.tenant_id AND hc.id = r.holiday_calendar_id`,
    rootId: sql`r.id`,
    rootEmployeeId: sql`r.id`,
    live: sql`r.deleted_at IS NULL AND r.purged_at IS NULL`,
    columns: employeeColumns,
  },
  "leave-request": {
    from: sql`
      FROM business.leave_requests r
      JOIN business.employees emp
        ON emp.tenant_id = r.tenant_id AND emp.id = r.employee_id
      JOIN business.leave_types lt
        ON lt.tenant_id = r.tenant_id AND lt.id = r.leave_type_id`,
    rootId: sql`r.id`,
    rootEmployeeId: sql`r.employee_id`,
    live: sql`r.deleted_at IS NULL AND r.purged_at IS NULL`,
    columns: {
      id: E("uuid", sql`r.id`),
      ...leaveEmployeeRefColumns("employee"),
      ...leaveTypeRefColumns(),
      startDate: E("date", sql`r.start_date`),
      endDate: E("date", sql`r.end_date`),
      startHalf: E("boolean", sql`r.start_half`),
      endHalf: E("boolean", sql`r.end_half`),
      unit: E("string", sql`r.unit`),
      hours: E("number", sql`r.hours`),
      amount: E("number", sql`r.amount`),
      status: E("string", sql`r.status`),
      reason: E("string", sql`r.reason`),
      hasAttachment: E(
        "boolean",
        sql`(r.attachment_file_object_id IS NOT NULL)`,
      ),
      decidedAt: E("date-time", sql`r.decided_at`),
      createdAt: E("date-time", sql`r.created_at`),
      updatedAt: E("date-time", sql`r.updated_at`),
    },
  },
  "leave-balance": {
    from: sql`
      FROM business.leave_balances r
      JOIN business.employees emp
        ON emp.tenant_id = r.tenant_id AND emp.id = r.employee_id
      JOIN business.leave_types lt
        ON lt.tenant_id = r.tenant_id AND lt.id = r.leave_type_id`,
    rootId: sql`r.id`,
    rootEmployeeId: sql`r.employee_id`,
    live: sql`r.deleted_at IS NULL AND r.purged_at IS NULL`,
    columns: {
      id: E("uuid", sql`r.id`),
      ...leaveEmployeeRefColumns("employee"),
      ...leaveTypeRefColumns(),
      period: E("date", sql`r.period`),
      entitled: E("number", sql`r.entitled`),
      taken: E("number", sql`r.taken`),
      pending: E("number", sql`r.pending`),
      adjusted: E("number", sql`r.adjusted`),
      available: E(
        "number",
        sql`(r.entitled + r.adjusted - r.taken - r.pending)`,
      ),
      createdAt: E("date-time", sql`r.created_at`),
      updatedAt: E("date-time", sql`r.updated_at`),
    },
  },
};
export class ReportQueryCompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReportQueryCompileError";
  }
}
function customPhysical(key: string, type: string): Physical {
  const raw = sql`(r.custom_fields ->> ${key})`;
  if (type === "number") return E(type, sql`(${raw})::numeric`);
  if (type === "boolean") return E(type, sql`(${raw})::boolean`);
  if (type === "date") return E(type, sql`(${raw})::date`);
  if (type === "date-time") return E(type, sql`(${raw})::timestamptz`);
  if (type === "money") return E(type, sql`(r.custom_fields -> ${key})`);
  return E(type, raw);
}
function physicalFor(
  source: SourcePhysical,
  dataSource: string,
  key: string,
  types: Record<string, string>,
): Physical {
  if (key.startsWith("customFields.")) {
    if (dataSource !== "employee")
      throw new ReportQueryCompileError(
        `custom field column '${key}' is not supported by ${dataSource}`,
      );
    return customPhysical(key.slice(13), types[key] ?? "string");
  }
  const physical = source.columns[key];
  if (physical === undefined)
    throw new ReportQueryCompileError(`unknown report column '${key}'`);
  return physical;
}
function moneyParts(expr: SQL) {
  return {
    amount: sql`((${expr}) ->> 'amountMinor')::numeric`,
    currency: sql`((${expr}) ->> 'currencyCode')`,
  };
}
function literalIn(values: readonly unknown[]): SQL {
  return sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );
}
function compileLeaf(
  source: SourcePhysical,
  dataSource: string,
  types: Record<string, string>,
  leaf: { field: string; op: string; value?: unknown },
): SQL {
  const physical = physicalFor(source, dataSource, leaf.field, types);
  const expr = physical.expr;
  const value = leaf.value;
  if (leaf.op === "isNull") return sql`(${expr}) IS NULL`;
  if (leaf.op === "isNotNull") return sql`(${expr}) IS NOT NULL`;
  if (physical.type === "money") {
    const { amount, currency } = moneyParts(expr);
    const one = (entry: unknown): SQL => {
      const m = entry as { amountMinor?: unknown; currencyCode?: unknown };
      return sql`(${amount} = ${m.amountMinor} AND ${currency} = ${m.currencyCode})`;
    };
    if (leaf.op === "eq") return one(value);
    if (leaf.op === "ne")
      return sql`((${expr}) IS NOT NULL AND NOT (${one(value)}))`;
    if (leaf.op === "in" || leaf.op === "notIn") {
      const values = Array.isArray(value) ? value : [];
      if (values.length === 0) return leaf.op === "in" ? sql`FALSE` : sql`TRUE`;
      const any = sql.join(
        values.map((entry) => sql`(${one(entry)})`),
        sql` OR `,
      );
      return leaf.op === "in"
        ? sql`(${any})`
        : sql`((${expr}) IS NOT NULL AND NOT (${any}))`;
    }
    throw new ReportQueryCompileError(
      `operator ${leaf.op} is not valid for money`,
    );
  }
  // Null semantics must match the shared predicate algebra's Boolean
  // runtime: SQL `=`/`<>`/`IN` yield UNKNOWN when null decides the
  // result, and WHERE (or a wrapping NOT) silently drops those rows —
  // `preferredName eq null` would return nobody, `notIn [x, null]`
  // would drop everyone. Equality compiles as IS [NOT] DISTINCT FROM;
  // membership is a per-value null-safe disjunction (leaves are bounded
  // at 12, so the expansion stays small); range/string leaves are
  // pinned false-for-null so logical negation composes correctly.
  if (leaf.op === "eq") return sql`${expr} IS NOT DISTINCT FROM ${value}`;
  if (leaf.op === "ne") return sql`${expr} IS DISTINCT FROM ${value}`;
  if (leaf.op === "lt")
    return sql`(${expr}) IS NOT NULL AND ${expr} < ${value}`;
  if (leaf.op === "lte")
    return sql`(${expr}) IS NOT NULL AND ${expr} <= ${value}`;
  if (leaf.op === "gt")
    return sql`(${expr}) IS NOT NULL AND ${expr} > ${value}`;
  if (leaf.op === "gte")
    return sql`(${expr}) IS NOT NULL AND ${expr} >= ${value}`;
  if (leaf.op === "in" || leaf.op === "notIn") {
    const values = Array.isArray(value) ? value : [];
    if (values.length === 0) return leaf.op === "in" ? sql`FALSE` : sql`TRUE`;
    const any = sql.join(
      values.map((entry) => sql`(${expr} IS NOT DISTINCT FROM ${entry})`),
      sql` OR `,
    );
    return leaf.op === "in" ? sql`(${any})` : sql`NOT (${any})`;
  }
  if (leaf.op === "contains")
    return sql`(${expr}) IS NOT NULL AND position(${value} in (${expr})::text) > 0`;
  if (leaf.op === "startsWith")
    return sql`(${expr}) IS NOT NULL AND left((${expr})::text, length(${value})) = ${value}`;
  throw new ReportQueryCompileError(
    `unsupported report filter operator '${leaf.op}'`,
  );
}

/** §14.2 defense in depth — the grammar validates the payload, the
 *  governor re-asserts on the COMPILED shape: depth ≤ 3, leaves ≤ 12.
 *  Counting here (not in the payload validator) is deliberate: a small-
 *  looking definition can compile expensive, and the ceiling is on the
 *  compiled query's structure. */
function filterShape(
  node: ReportQueryCondition,
  depth: number,
): { maxDepth: number; leaves: number } {
  if ("field" in node) return { maxDepth: depth, leaves: 1 };
  if ("not" in node) return filterShape(node.not, depth + 1);
  const children = ("all" in node ? node.all : node.any).map((child) =>
    filterShape(child, depth + 1),
  );
  return {
    maxDepth: Math.max(depth, ...children.map((c) => c.maxDepth)),
    leaves: children.reduce((sum, c) => sum + c.leaves, 0),
  };
}

function compileCondition(
  source: SourcePhysical,
  dataSource: string,
  types: Record<string, string>,
  node: ReportQueryCondition,
): SQL {
  if ("field" in node) return compileLeaf(source, dataSource, types, node);
  if ("not" in node)
    return sql`NOT (${compileCondition(source, dataSource, types, node.not)})`;
  const children = ("all" in node ? node.all : node.any).map((child) =>
    compileCondition(source, dataSource, types, child),
  );
  if (children.length === 0) return sql`TRUE`;
  return sql`(${sql.join(
    children.map((child) => sql`(${child})`),
    "all" in node ? sql` AND ` : sql` OR `,
  )})`;
}
const alias = (name: string) => sql.identifier(name);
const orderExpr = (expr: SQL, direction: "asc" | "desc") =>
  direction === "asc"
    ? sql`${expr} ASC NULLS LAST`
    : sql`${expr} DESC NULLS LAST`;
function keysetAfter(
  expr: SQL,
  value: unknown,
  direction: "asc" | "desc",
): SQL {
  const cmp =
    direction === "asc" ? sql`${expr} > ${value}` : sql`${expr} < ${value}`;
  // Rows strictly after the cursor value under `<dir> NULLS LAST`:
  // `cmp` covers the non-null strict ordering; the second disjunct
  // admits NULL exprs (they sort last) exactly when the cursor value
  // is non-null — a null-vs-null key position is EQUALITY, which the
  // next key's arm tiebreaks. The null test is written as
  // `NOT (expr IS NOT DISTINCT FROM value)` rather than `value IS NOT
  // NULL` on purpose: a bare parameter in `IS NOT NULL` carries no
  // type context, PostgreSQL cannot infer it (42P18), and drizzle
  // parameterizes each interpolation site separately. Every cursor
  // parameter here sits inside a comparison against the typed
  // expression instead — inference always has an operand.
  return sql`((${cmp}) OR ((${expr}) IS NULL AND NOT ((${expr}) IS NOT DISTINCT FROM (${value}))))`;
}
function keysetPredicate(
  keys: readonly { expr: SQL; direction: "asc" | "desc" }[],
  values: readonly unknown[],
): SQL | undefined {
  if (values.length < keys.length) return undefined;
  const arms: SQL[] = [];
  for (let i = 0; i < keys.length; i += 1) {
    const parts: SQL[] = [];
    for (let j = 0; j < i; j += 1)
      parts.push(sql`${keys[j]!.expr} IS NOT DISTINCT FROM ${values[j]}`);
    parts.push(keysetAfter(keys[i]!.expr, values[i], keys[i]!.direction));
    arms.push(
      sql.join(
        parts.map((part) => sql`(${part})`),
        sql` AND `,
      ),
    );
  }
  return arms.length === 0
    ? undefined
    : sql`(${sql.join(
        arms.map((arm) => sql`(${arm})`),
        sql` OR `,
      )})`;
}
function aggregateSql(expr: SQL, op: string): SQL {
  if (op === "count") return sql`count(${expr})`;
  if (op === "sum") return sql`sum(${expr})`;
  if (op === "avg") return sql`avg(${expr})`;
  if (op === "min") return sql`min(${expr})`;
  return sql`max(${expr})`;
}

/** Compile + execute one governed report page/batch. The caller chooses
 *  `limit` (`cap+1` for overflow detection); this function never streams
 *  unbounded rows and never writes. */
export async function executeReportQuery(
  tx: BusinessTx,
  input: ReportQueryInput,
): Promise<ReportRawRow[]> {
  if (input.columns.length > 24)
    throw new ReportQueryCompileError("compiled report exceeds 24 columns");
  if ((input.sorting?.length ?? 0) > 3)
    throw new ReportQueryCompileError("compiled report exceeds 3 sort keys");
  if ((input.grouping?.length ?? 0) > 2)
    throw new ReportQueryCompileError("compiled report exceeds 2 group keys");
  if ((input.aggregations?.length ?? 0) > 5)
    throw new ReportQueryCompileError("compiled report exceeds 5 aggregates");
  if (input.columns.filter((c) => c.key.startsWith("customFields.")).length > 8)
    throw new ReportQueryCompileError(
      "compiled report exceeds 8 custom-field columns",
    );
  if (input.filters !== undefined) {
    const shape = filterShape(input.filters, 1);
    if (shape.maxDepth > 3)
      throw new ReportQueryCompileError(
        "compiled report filter exceeds depth 3",
      );
    if (shape.leaves > 12)
      throw new ReportQueryCompileError(
        "compiled report filter exceeds 12 leaves",
      );
  }
  const source = SOURCES[input.dataSource];
  const types = input.columnTypes;
  const whereParts: SQL[] = [sql`(${source.live})`];
  if (input.visibleEmployeeIds !== undefined) {
    whereParts.push(
      input.visibleEmployeeIds.length === 0
        ? sql`FALSE`
        : sql`${source.rootEmployeeId} IN (${literalIn(input.visibleEmployeeIds)})`,
    );
  }
  if (input.filters !== undefined)
    whereParts.push(
      compileCondition(source, input.dataSource, types, input.filters),
    );
  const grouped =
    (input.grouping?.length ?? 0) > 0 || (input.aggregations?.length ?? 0) > 0;
  const selectParts: SQL[] = [];
  const groupParts: SQL[] = [];
  const sortKeys: { expr: SQL; direction: "asc" | "desc" }[] = [];
  if (!grouped) {
    input.columns.forEach((column, i) => {
      const physical = physicalFor(source, input.dataSource, column.key, types);
      selectParts.push(sql`${physical.expr} AS ${alias(`c${i}`)}`);
      if (physical.refId !== undefined)
        selectParts.push(sql`${physical.refId} AS ${alias(`c${i}__ref`)}`);
    });
    selectParts.push(
      sql`${source.rootId} AS ${alias("__id")}`,
      sql`${source.rootEmployeeId} AS ${alias("__employee_id")}`,
    );
    (input.sorting ?? []).forEach((sort, i) => {
      const physical = physicalFor(source, input.dataSource, sort.key, types);
      sortKeys.push({ expr: physical.expr, direction: sort.direction });
      selectParts.push(sql`${physical.expr} AS ${alias(`s${i}`)}`);
    });
    sortKeys.push({ expr: source.rootId, direction: "asc" });
  } else {
    const groups = input.grouping ?? [];
    groups.forEach((group, i) => {
      const physical = physicalFor(source, input.dataSource, group.key, types);
      // GROUP BY positional ordinals, not the expressions: a custom-field
      // extraction binds its key as a parameter at each emission site,
      // and PostgreSQL's expression matching treats `->> $1` and `->> $2`
      // as different expressions even when both parameters hold the same
      // key — the grouped query would reject before rendering a row.
      groupParts.push(sql.raw(String(i + 1)));
      selectParts.push(sql`${physical.expr} AS ${alias(`g${i}`)}`);
    });
    (input.aggregations ?? []).forEach((aggregation, i) => {
      let expr: SQL = sql`*`;
      let type = "number";
      if (!(aggregation.op === "count" && aggregation.key === undefined)) {
        const physical = physicalFor(
          source,
          input.dataSource,
          aggregation.key!,
          types,
        );
        type = physical.type;
        expr = physical.expr;
      }
      if (type === "money" && aggregation.op !== "count") {
        const { amount, currency } = moneyParts(expr);
        // D18 money is integer minor units — a raw avg() can carry a
        // fractional minor unit ("1.5000…"), which is not representable.
        // The defined rounding rule is PostgreSQL's numeric round():
        // half away from zero to whole minor units, applied in exact
        // numeric arithmetic inside the aggregate itself.
        const aggregate =
          aggregation.op === "avg"
            ? sql`round(avg(${amount}))`
            : aggregateSql(amount, aggregation.op);
        selectParts.push(
          sql`${aggregate} AS ${alias(`a${i}`)}`,
          sql`max(${currency}) AS ${alias(`a${i}__currency`)}`,
        );
      } else if (aggregation.op === "count" && aggregation.key === undefined) {
        selectParts.push(sql`count(*) AS ${alias(`a${i}`)}`);
      } else {
        selectParts.push(
          sql`${aggregateSql(expr, aggregation.op)} AS ${alias(`a${i}`)}`,
        );
      }
    });
    selectParts.push(
      sql`min(${source.rootId}::text) AS ${alias("__id")}`,
      sql`NULL::uuid AS ${alias("__employee_id")}`,
    );
    // Grouped-mode sort keys reference the inner query's OUTPUT ALIASES:
    // the keyset predicate and ordering apply in the outer query over
    // the aggregated rows — never in the inner WHERE, which PostgreSQL
    // evaluates before aggregation (a `min(...)` tiebreaker there is a
    // hard error, so grouped reports failed from page two onward).
    groups.forEach((_group, i) => {
      sortKeys.push({
        expr: sql`${sql.identifier(`g${i}`)}`,
        direction: "asc",
      });
    });
    sortKeys.push({ expr: sql`${sql.identifier("__id")}`, direction: "asc" });
  }
  if (!grouped && input.cursor !== undefined) {
    const predicate = keysetPredicate(sortKeys, input.cursor);
    if (predicate !== undefined) whereParts.push(predicate);
  }
  const whereSql = sql.join(
    whereParts.map((part) => sql`(${part})`),
    sql` AND `,
  );
  const selectSql = sql.join(selectParts, sql`, `);
  const orderSql = sql.join(
    sortKeys.map((key) => orderExpr(key.expr, key.direction)),
    sql`, `,
  );
  const groupSql =
    groupParts.length > 0
      ? sql` GROUP BY ${sql.join(groupParts, sql`, `)}`
      : sql``;
  const inner = sql`SELECT ${selectSql} ${source.from} WHERE ${whereSql}${groupSql}`;
  const query = grouped
    ? (() => {
        const cursorPredicate =
          input.cursor !== undefined
            ? keysetPredicate(sortKeys, input.cursor)
            : undefined;
        const outerWhere =
          cursorPredicate !== undefined
            ? sql` WHERE ${cursorPredicate}`
            : sql``;
        return sql`SELECT * FROM (${inner}) AS grouped_rows${outerWhere} ORDER BY ${orderSql} LIMIT ${input.limit}`;
      })()
    : sql`${inner} ORDER BY ${orderSql} LIMIT ${input.limit}`;
  await tx.execute(
    sql`SELECT set_config('statement_timeout', ${String(input.timeoutMs)}, true)`,
  );
  const result = await tx.execute<ReportRawRow>(query);
  return result.rows;
}

// ── ReportExecution persistence ─────────────────────────────────────
export type ReportExecutionRow = typeof reportExecutions.$inferSelect;
export type ReportDefinitionRow = typeof reportDefinitions.$inferSelect;
export async function insertReportExecution(
  tx: BusinessTx,
  tenantId: string,
  input: {
    reportDefinitionId: string;
    reportVersion: number;
    requestedBy: string;
    idempotencyKey?: string | undefined;
    createdBy?: string | undefined;
  },
): Promise<ReportExecutionRow> {
  const rows = await tx
    .insert(reportExecutions)
    .values({
      tenantId,
      reportDefinitionId: input.reportDefinitionId,
      reportVersion: input.reportVersion,
      requestedBy: input.requestedBy,
      idempotencyKey: input.idempotencyKey ?? null,
      createdBy: input.createdBy ?? input.requestedBy,
    })
    .returning();
  return rows[0]!;
}
export async function findReportDefinitionById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<ReportDefinitionRow | undefined> {
  const q = tx
    .select()
    .from(reportDefinitions)
    .where(eq(reportDefinitions.id, id))
    .limit(1)
    .$dynamic();
  return (await (forUpdate ? q.for("update") : q))[0];
}
export async function findReportExecutionById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<ReportExecutionRow | undefined> {
  const q = tx
    .select()
    .from(reportExecutions)
    .where(eq(reportExecutions.id, id))
    .limit(1)
    .$dynamic();
  return (await (forUpdate ? q.for("update") : q))[0];
}
export async function findReportExecutionByIdempotencyKey(
  tx: BusinessTx,
  key: string,
): Promise<ReportExecutionRow | undefined> {
  return (
    await tx
      .select()
      .from(reportExecutions)
      .where(eq(reportExecutions.idempotencyKey, key))
      .limit(1)
  )[0];
}
export async function listQueuedReportExecutions(
  tx: BusinessTx,
  limit = 10,
): Promise<ReportExecutionRow[]> {
  return tx
    .select()
    .from(reportExecutions)
    .where(eq(reportExecutions.status, "queued"))
    .orderBy(asc(reportExecutions.createdAt), asc(reportExecutions.id))
    .limit(limit);
}
/** §14.1/§14.2 — the one-running + FIFO claim, atomically in the
 *  UPDATE's WHERE: the row must be queued, no other execution in the
 *  tenant may be running (RLS scopes the subquery to the tenant), and no
 *  EARLIER execution may still be queued — excess exports queue FIFO by
 *  (createdAt,id), never jump. The partial unique `(tenant_id) WHERE
 *  status='running'` stays the race backstop for two simultaneous
 *  claims; this guard keeps the COMMON busy case from ever hitting it,
 *  so a blocked export's job completes cleanly (no retry attempts
 *  burned) and the terminal-transition chain re-pends it. A zero-row
 *  claim therefore means one of: cancelled in the race, the slot is
 *  busy, or an earlier execution goes first — all three are
 *  complete-the-job-cleanly outcomes, and the chain guarantees
 *  re-triggering. */
/** Tenant-scoped serialization of the export queue against subject
 *  erasure. Erasure cancels every non-terminal execution in one
 *  transaction; an export minted or claimed while that transaction is
 *  still uncommitted can evaluate a pre-commit state in which the old
 *  running export still occupies the slot, then complete its job
 *  cleanly — stranding the queued FIFO head behind a finished job.
 *  Admission (mint), claiming, and erasure all take this two-int
 *  `pg_advisory_xact_lock` (same discipline as `acquireHierarchyLock`/
 *  `acquireDelegationLock`), so no mint or claim can interleave with
 *  the erasure commit boundary: every claim evaluates the post-erasure
 *  truth, and every mint lands strictly before or after it. */
export async function acquireReportExportQueueLock(
  tx: BusinessTx,
  tenantId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(
          hashtext(${tenantId}),
          hashtext('report-export-queue'))`,
  );
}

export async function claimReportExecution(
  tx: BusinessTx,
  id: string,
  at: Date,
  tenantId: string,
): Promise<ReportExecutionRow | undefined> {
  await acquireReportExportQueueLock(tx, tenantId);
  return (
    await tx
      .update(reportExecutions)
      .set({
        rowversion: sql`${reportExecutions.rowversion} + 1`,
        status: "running",
        startedAt: at,
        updatedBy: SYSTEM_PRINCIPAL_ID,
        updatedAt: at,
      })
      .where(
        and(
          eq(reportExecutions.id, id),
          eq(reportExecutions.status, "queued"),
          sql`NOT EXISTS (
            SELECT 1 FROM business.report_executions r
             WHERE r.status = 'running'
          )`,
          sql`NOT EXISTS (
            SELECT 1 FROM business.report_executions q
             WHERE q.status = 'queued'
               AND (q.created_at, q.id) < (${reportExecutions.createdAt}, ${reportExecutions.id})
          )`,
        ),
      )
      .returning()
  )[0];
}

/** §14.1 — the FIFO chain: when an execution reaches a terminal state
 *  the tenant's running slot frees, and the earliest still-queued
 *  execution's job must fire. Re-pends that one job (status='pending',
 *  run_at=now, locked_at cleared). Clearing `locked_at` is deliberate:
 *  if the job is mid-run in the narrow race window (it fired while the
 *  slot was busy and is about to complete cleanly), the runner's
 *  generation-fenced completion write no-ops and the re-pend survives —
 *  the same revocation posture as the stale reclaimer. Attempts and
 *  last_error are KEPT: they are truthful history of real
 *  infrastructure failures, and a blocked clean completion never
 *  increments them. No-op when nothing is queued. */
export async function rependNextQueuedReportExportJob(
  tx: BusinessTx,
): Promise<void> {
  const next = await tx
    .select({ id: reportExecutions.id })
    .from(reportExecutions)
    .where(eq(reportExecutions.status, "queued"))
    .orderBy(asc(reportExecutions.createdAt), asc(reportExecutions.id))
    .limit(1);
  if (next[0] === undefined) return;
  await tx
    .update(scheduledJobs)
    .set({
      rowversion: sql`${scheduledJobs.rowversion} + 1`,
      status: "pending",
      runAt: new Date(),
      lockedAt: null,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(scheduledJobs.type, "report.export"),
        sql`${scheduledJobs.payload}->>'executionId' = ${next[0].id}`,
      ),
    );
}
export async function cancelReportExecution(
  tx: BusinessTx,
  id: string,
  at: Date,
  actorId?: string,
): Promise<ReportExecutionRow | undefined> {
  return (
    await tx
      .update(reportExecutions)
      .set({
        rowversion: sql`${reportExecutions.rowversion} + 1`,
        status: "cancelled",
        completedAt: at,
        ...(actorId === undefined ? {} : { updatedBy: actorId }),
        updatedAt: at,
      })
      .where(
        and(
          eq(reportExecutions.id, id),
          sql`${reportExecutions.status} IN ('queued','running')`,
        ),
      )
      .returning()
  )[0];
}
export async function completeReportExecution(
  tx: BusinessTx,
  id: string,
  patch: { rowCount: number; byteSize: number; fileObjectId: string; at: Date },
): Promise<ReportExecutionRow | undefined> {
  return (
    await tx
      .update(reportExecutions)
      .set({
        rowversion: sql`${reportExecutions.rowversion} + 1`,
        status: "completed",
        rowCount: patch.rowCount,
        byteSize: patch.byteSize,
        fileObjectId: patch.fileObjectId,
        completedAt: patch.at,
        updatedAt: patch.at,
        errorCode: null,
        errorMessage: null,
        updatedBy: SYSTEM_PRINCIPAL_ID,
      })
      .where(
        and(
          eq(reportExecutions.id, id),
          eq(reportExecutions.status, "running"),
        ),
      )
      .returning()
  )[0];
}
export async function failReportExecution(
  tx: BusinessTx,
  id: string,
  patch: { code: string; message: string; at: Date },
): Promise<ReportExecutionRow | undefined> {
  return (
    await tx
      .update(reportExecutions)
      .set({
        rowversion: sql`${reportExecutions.rowversion} + 1`,
        status: "failed",
        errorCode: patch.code,
        errorMessage: patch.message.slice(0, 1000),
        completedAt: patch.at,
        updatedBy: SYSTEM_PRINCIPAL_ID,
        updatedAt: patch.at,
      })
      .where(
        and(
          eq(reportExecutions.id, id),
          // queued too: job exhaustion can burn out before the first
          // claim (infrastructure errors pre-claim) — a still-queued
          // execution must fail honestly, never strand.
          sql`${reportExecutions.status} IN ('queued','running')`,
        ),
      )
      .returning()
  )[0];
}
export async function listExpiredReportArtifacts(
  tx: BusinessTx,
  expiredBefore: Date,
): Promise<
  { execution: ReportExecutionRow; file: typeof fileObjects.$inferSelect }[]
> {
  return tx
    .select({ execution: reportExecutions, file: fileObjects })
    .from(reportExecutions)
    .innerJoin(
      fileObjects,
      and(
        eq(fileObjects.tenantId, reportExecutions.tenantId),
        eq(fileObjects.id, reportExecutions.fileObjectId),
      ),
    )
    .where(
      and(
        eq(reportExecutions.status, "completed"),
        isNotNull(reportExecutions.fileObjectId),
        sql`${reportExecutions.completedAt} < ${expiredBefore}`,
      ),
    )
    .orderBy(asc(reportExecutions.completedAt), asc(reportExecutions.id));
}
export async function clearReportExecutionArtifact(
  tx: BusinessTx,
  id: string,
  at: Date,
): Promise<void> {
  await tx
    .update(reportExecutions)
    .set({
      rowversion: sql`${reportExecutions.rowversion} + 1`,
      fileObjectId: null,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: at,
    })
    .where(eq(reportExecutions.id, id));
}
export async function deleteReportArtifactFile(
  tx: BusinessTx,
  fileObjectId: string,
): Promise<void> {
  await tx.delete(fileObjects).where(eq(fileObjects.id, fileObjectId));
}
export async function listReportExecutionsWithArtifacts(
  tx: BusinessTx,
): Promise<ReportExecutionRow[]> {
  return tx
    .select()
    .from(reportExecutions)
    .where(isNotNull(reportExecutions.fileObjectId));
}

/** Test/seam insert for published definitions — the P5-T8 admin surface
 *  owns the lifecycle writes; execution needs published rows. */
export async function insertReportDefinition(
  tx: BusinessTx,
  tenantId: string,
  input: {
    key: string;
    version: number;
    schemaVersion?: number;
    status?: string;
    name: string;
    description?: string | null;
    dataSource: string;
    definition: unknown;
    publishedAt?: Date | null;
    publishedBy?: string | null;
    idempotencyKey?: string | null;
    idempotencyFingerprint?: string | null;
    createdBy?: string | null;
    deletedAt?: Date | null;
  },
): Promise<ReportDefinitionRow> {
  const rows = await tx
    .insert(reportDefinitions)
    .values({
      tenantId,
      key: input.key,
      version: input.version,
      schemaVersion: input.schemaVersion ?? 1,
      status: input.status ?? "published",
      name: input.name,
      description: input.description ?? null,
      dataSource: input.dataSource,
      definition: input.definition,
      publishedAt:
        input.publishedAt === undefined ? new Date() : input.publishedAt,
      publishedBy: input.publishedBy ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      idempotencyFingerprint: input.idempotencyFingerprint ?? null,
      createdBy: input.createdBy ?? null,
      deletedAt: input.deletedAt ?? null,
    })
    .returning();
  return rows[0]!;
}

// ── ReportDefinition lifecycle seams (§11/§15 — P5-T8) ─────────────

/** Every version row of every key family, key-then-version ordered — the
 *  admin list groups families in memory exactly like the workflow list. */
export async function listReportDefinitions(
  tx: BusinessTx,
): Promise<ReportDefinitionRow[]> {
  return tx
    .select()
    .from(reportDefinitions)
    .orderBy(asc(reportDefinitions.key), asc(reportDefinitions.version));
}

/** The version chain of ONE key family — the parentless logical
 *  definition is the family, so every lifecycle verb resolves the row
 *  the route addressed and then operates on these siblings. */
export async function listReportDefinitionsByKey(
  tx: BusinessTx,
  key: string,
  forUpdate = false,
): Promise<ReportDefinitionRow[]> {
  const q = tx
    .select()
    .from(reportDefinitions)
    .where(eq(reportDefinitions.key, key))
    .orderBy(asc(reportDefinitions.version))
    .$dynamic();
  return forUpdate ? q.for("update") : q;
}

/** Collision detection for create/import — any one row occupying the key
 *  across ALL visibility states (`key_normalized` is forever-reserved;
 *  valid keys are already lowercase by the grammar, so key equality is
 *  normalized equality). */
export async function findReportDefinitionByKey(
  tx: BusinessTx,
  key: string,
  forUpdate = false,
): Promise<ReportDefinitionRow | undefined> {
  const q = tx
    .select()
    .from(reportDefinitions)
    .where(eq(reportDefinitions.key, key))
    .limit(1)
    .$dynamic();
  return (await (forUpdate ? q.for("update") : q))[0];
}

/** First-mint replay lookup — the draft version row is the receipt
 *  carrier (the workflow_versions idempotency precedent). */
export async function findReportDefinitionByIdempotencyKey(
  tx: BusinessTx,
  key: string,
): Promise<ReportDefinitionRow | undefined> {
  return (
    await tx
      .select()
      .from(reportDefinitions)
      .where(eq(reportDefinitions.idempotencyKey, key))
      .limit(1)
  )[0];
}

export type ReportDefinitionPatch = {
  status?: string;
  name?: string;
  description?: string | null;
  dataSource?: string;
  definition?: unknown;
  schemaVersion?: number;
  publishedAt?: Date | null;
  publishedBy?: string | null;
  idempotencyKey?: string | null;
  idempotencyFingerprint?: string | null;
  deletedAt?: Date | null;
  purgedAt?: Date | null;
  deletedBy?: string | null;
  updatedBy?: string | null;
};

/** Lifecycle write with an optional optimistic status guard — publish/
 *  unpublish pass the expected prior status so a raced lifecycle write
 *  affects zero rows instead of flipping a state it never read. */
export async function updateReportDefinition(
  tx: BusinessTx,
  id: string,
  patch: ReportDefinitionPatch,
  expectedStatus?: string,
): Promise<ReportDefinitionRow | undefined> {
  const rows = await tx
    .update(reportDefinitions)
    .set({
      ...patch,
      rowversion: sql`${reportDefinitions.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(reportDefinitions.id, id),
        ...(expectedStatus === undefined
          ? []
          : [eq(reportDefinitions.status, expectedStatus)]),
      ),
    )
    .returning();
  return rows[0];
}

/** Zero-reference hard delete — the §10 gate counted every inbound
 *  execution reference before this runs. */
export async function deleteReportDefinition(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(reportDefinitions).where(eq(reportDefinitions.id, id));
}

/** The §10 zero-reference gate: report executions RESTRICT their pinned
 *  definition row, so ANY execution referencing ANY row of the family
 *  freezes the whole logical definition against hard delete. */
export async function countReportExecutionsByDefinitionIds(
  tx: BusinessTx,
  definitionIds: readonly string[],
): Promise<number> {
  if (definitionIds.length === 0) return 0;
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(reportExecutions)
    .where(
      sql`${reportExecutions.reportDefinitionId} IN (${sql.join(
        definitionIds.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
  return rows[0]?.count ?? 0;
}

/** The signed-fetch back-resolution — a FileObject minted as a report
 *  artifact is legal content exactly while its execution is completed,
 *  unexpired, and still linked (the purge sweep/erasure sever the link). */
export async function findReportExecutionByFileObject(
  tx: BusinessTx,
  fileObjectId: string,
): Promise<ReportExecutionRow | undefined> {
  return (
    await tx
      .select()
      .from(reportExecutions)
      .where(eq(reportExecutions.fileObjectId, fileObjectId))
      .limit(1)
  )[0];
}
