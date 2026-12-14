import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";

import {
  executeReportQuery,
  hasSqlState,
  ReportQueryCompileError,
  type BusinessTx,
  type ReportDefinitionRow,
  type ReportExecutionRow,
  type ReportQueryCondition,
  SYSTEM_PRINCIPAL_ID,
} from "@myofficehrm/db-business";
import type { StorageProvider } from "@myofficehrm/sdk";
import {
  REPORT_DATA_SOURCE_REGISTRY,
  revalidateReportDefinitionForRuntime,
  resolveReportColumns,
  type ReportColumnRegistration,
  type ReportDefinitionContent,
} from "@myofficehrm/studio-schemas";
import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { AuditWriter } from "../audit/audit-writer.js";
import { AuthTokenService } from "../auth/auth.tokens.js";
import type { Env } from "../config/env.schema.js";
import { AuthRepository } from "../auth/auth.repository.js";
import type { AuthPrincipal } from "../auth/principal.js";
import { isInteractiveUser } from "../auth/rows.js";
import {
  ScopeResolver,
  scopeCovers,
  scopeGroupRead,
  scopeHoldsKey,
  scopeVisibleIds,
  type EmployeeScope,
} from "../auth/scope-resolver.js";
import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { STORAGE_PROVIDER } from "../documents/storage-provider.js";
import { DocumentRepository } from "../documents/document.repository.js";
import { JobRepository } from "../jobs/job.repository.js";
import { OutboxService } from "../outbox/outbox.service.js";
import { StudioRepository } from "../studio/studio.repository.js";
import { TenantContext } from "../tenancy/tenant-context.js";
import {
  reportDefinitionInvalid,
  reportFieldGroupDenied,
  reportGovernorLimit,
  reportGovernorTimeout,
  reportNoReadableColumns,
  reportNotFound,
  reportOutputFormatDisabled,
  reportPermissionDenied,
} from "./report.errors.js";
import { ReportRepository } from "./report.repository.js";

type ResolvedColumn = ReportColumnRegistration & { rowDependent?: boolean };
type EffectiveColumn = {
  key: string;
  label: string;
  type: string;
  customFieldKey?: string;
  fieldGroup?: string;
  rowDependent?: boolean;
  /** Set when the row-dependence comes from a BOUNDED permission-key
   *  grant: the row mapper evaluates scopeCovers per row and renders
   *  covered values, redacting only uncovered ones. Self/manager axes
   *  carry no key — they stay fully redacted (never per-row evaluable). */
  rowScopeKey?: string;
};

export interface ReportTableResponse {
  columns: { key: string; label: string; type: string }[];
  rows: { id: string; cells: Record<string, unknown> }[];
  nextCursor?: string;
  governor: { rowLimit: number; timedOut: false };
  executionId: string;
}

interface PreparedReport {
  definition: ReportDefinitionRow;
  content: ReportDefinitionContent;
  effective: EffectiveColumn[];
  visible: Set<string> | undefined;
  columnTypes: Record<string, string>;
  resolved: Map<string, ResolvedColumn>;
  scope: EmployeeScope;
  renderedGroups: string[];
  renderedGroupColumns: string[];
}

export const INTERACTIVE_PAGE_CAP = 500;
export const INTERACTIVE_TIMEOUT_MS = 5000;
export const CSV_BATCH_ROWS = 500;
export const CSV_MAX_ROWS = 50_000;
export const CSV_MAX_BYTES = 10 * 1024 * 1024;
export const CSV_BATCH_TIMEOUT_MS = 10_000;
export const REPORT_ARTIFACT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const REPORT_EXPORT_JOB = "report.export";
export const REPORT_PURGE_JOB = "report.artifact-purge";
const ARTIFACT_BUCKET = "report-artifacts";

// Mirrors studio-engine.service.ts's ADMIN_ROLES — the config-engine
// §9.2 `admin` access axis is role-based and flat; both readers must
// agree on the role set verbatim.
const ADMIN_ROLES = new Set(["tenant-admin", "system-administrator"]);

/** Terminal export failures — user/configuration/governor errors that
 *  mark the execution `failed` and do NOT consume job retry attempts
 *  (§14.3). Anything else propagates to the runner's backoff. */
export class ReportExportTerminalError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ReportExportTerminalError";
  }
}
class ReportExportCancelledError extends Error {}

function encodeCursor(values: readonly unknown[]): string {
  return Buffer.from(JSON.stringify(values), "utf8").toString("base64url");
}
function decodeCursor(cursor: string | undefined): unknown[] | undefined {
  if (cursor === undefined) return undefined;
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    return Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
function canonical(value: unknown, type: string, refId?: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (type === "money") {
    const money = value as { amountMinor?: unknown; currencyCode?: unknown };
    return {
      amountMinor: String(money.amountMinor ?? "0"),
      currencyCode: String(money.currencyCode ?? ""),
    };
  }
  if (value instanceof Date) {
    return type === "date"
      ? value.toISOString().slice(0, 10)
      : value.toISOString();
  }
  if (refId !== undefined && refId !== null) {
    return { id: String(refId), displayName: String(value) };
  }
  if (typeof value === "bigint") return value.toString();
  return value;
}
function collectLeafKeys(
  node: ReportQueryCondition | undefined,
  out = new Set<string>(),
): Set<string> {
  if (node === undefined) return out;
  if ("field" in node) out.add(node.field);
  else if ("not" in node) collectLeafKeys(node.not, out);
  else {
    for (const child of "all" in node ? node.all : node.any) {
      collectLeafKeys(child, out);
    }
  }
  return out;
}

// ── §15.3 CSV serialization ─────────────────────────────────────────

/** Type-aware scalar serialization — canonical machine text; objects
 *  (money/reference) and arrays are JSON text; absent is empty. */
function csvScalar(value: unknown, type: string): string {
  if (value === null || value === undefined) return "";
  if (type === "boolean")
    return value === true || value === "t" ? "true" : "false";
  if (type === "number") {
    if (typeof value === "number") return String(value);
    if (typeof value === "bigint") return value.toString();
    return String(value); // pg numerics arrive as canonical strings
  }
  if (type === "date" || type === "date-time") {
    if (value instanceof Date) {
      return type === "date"
        ? value.toISOString().slice(0, 10)
        : value.toISOString();
    }
    return String(value);
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
/** Formula-injection defense — §15.3: TEXT cells whose rendered text
 *  begins (after trimming leading whitespace) with an operator character
 *  are `'`-prefixed. Typed numeric/boolean cells are exempt: their
 *  serializer cannot emit operator-leading text. */
function csvFormulaGuard(text: string, type: string): string {
  if (type !== "string" && type !== "uuid") return text;
  // Whitespace-then-operator (spreadsheet apps evaluate `  =1+1` as a
  // formula) is decided on the TRIMMED text; a leading tab/CR itself
  // (the spec's verbatim evasion family) is decided on the ORIGINAL first
  // character — trimming would eat the evidence.
  const trimmed = text.trimStart();
  const tFirst = trimmed.charCodeAt(0);
  const oFirst = text.charCodeAt(0);
  const operatorLeading =
    tFirst === 61 || tFirst === 43 || tFirst === 45 || tFirst === 64;
  const tabCrLeading = oFirst === 9 || oFirst === 13;
  if (operatorLeading || tabCrLeading) return `'${text}`;
  return text;
}
function csvQuote(text: string): string {
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}
export function csvCellText(value: unknown, type: string): string {
  return csvQuote(csvFormulaGuard(csvScalar(value, type), type));
}

@Injectable()
export class ReportService {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(ScopeResolver) private readonly scopeResolver: ScopeResolver,
    @Inject(StudioRepository) private readonly studio: StudioRepository,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(AuthRepository) private readonly auth: AuthRepository,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(JobRepository) private readonly jobs: JobRepository,
    @Inject(ReportRepository) private readonly reports: ReportRepository,
    @Inject(DocumentRepository) private readonly docs: DocumentRepository,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
    @Inject(ConfigService)
    private readonly config: ConfigService<Env, true>,
  ) {}

  private tenantId() {
    return this.context.require().tenantId;
  }

  /** The §13.2 intersection, computed per permission key and then
   *  intersected ACROSS keys. `scopeVisibleIds` alone is a union over keys;
   *  using it directly here would be the widening defect this boundary exists
   *  to prevent. */
  private visibleForKeys(
    scope: EmployeeScope,
    keys: readonly string[],
  ): Set<string> | undefined {
    let effective: Set<string> | undefined;
    for (const key of keys) {
      const visible = scopeVisibleIds(scope, [key]);
      if (visible === "all") continue;
      if (effective === undefined) effective = new Set(visible);
      else {
        for (const id of [...effective])
          if (!visible.has(id)) effective.delete(id);
      }
    }
    return effective;
  }

  /** A grouped column renders only when the group's read key covers EVERY
   *  row the report can touch — per-row scoped grants count, but an
   *  unbounded report with only bounded group coverage omits the column
   *  rather than leaking the uncovered tail. */
  private groupVisible(
    scope: EmployeeScope,
    group: string,
    rows: Set<string> | undefined,
  ): boolean {
    const key = `${group}:read`;
    if (scopeVisibleIds(scope, [key]) === "all") return true;
    if (rows === undefined) return false;
    for (const employeeId of rows) {
      if (!scopeGroupRead(scope, group as never, employeeId)) return false;
    }
    return true;
  }

  private structuralKeys(content: ReportDefinitionContent): Set<string> {
    const d = content.definition;
    const keys = collectLeafKeys(d.filters as ReportQueryCondition | undefined);
    for (const entry of d.sorting ?? []) keys.add(entry.key);
    for (const entry of d.grouping ?? []) keys.add(entry.key);
    for (const entry of d.aggregations ?? []) {
      if (entry.key !== undefined) keys.add(entry.key);
    }
    return keys;
  }

  /** THE born-filtered compile pass — §13.2/§13.3 in one place, consumed
   *  identically by the interactive table path AND the CSV export job.
   *  The returned effective column list is the single truth both surfaces
   *  render; the CSV serializer never recomputes it. */
  private async prepareExecution(
    tx: BusinessTx,
    principal: AuthPrincipal,
    definitionId: string,
    action: "execute" | "export",
  ): Promise<PreparedReport> {
    const definition = await this.reports.findDefinition(tx, definitionId);
    if (definition === undefined || definition.status !== "published") {
      throw reportNotFound();
    }
    // The row stores `dataSource` as its own indexed column and
    // `definition` as the §12.2 payload only — the runtime validator
    // speaks the portable `{ dataSource, definition }` envelope, so the
    // validation input is ASSEMBLED from the row's two fields. Validating
    // the raw payload against the envelope schema rejects every honestly
    // stored report (the review finding the envelope-shaped fixtures
    // concealed).
    const content = {
      dataSource: definition.dataSource,
      definition: definition.definition,
    } as ReportDefinitionContent;
    const [permissionKeys, customFieldDefinitions] = await Promise.all([
      this.studio.listPermissionKeys(tx),
      this.studio.listCustomFieldDefinitions(tx),
    ]);
    const validation = revalidateReportDefinitionForRuntime(content, {
      dataSources: REPORT_DATA_SOURCE_REGISTRY,
      permissionKeys,
      customFieldDefinitions: customFieldDefinitions as never,
    });
    if (!validation.executable) {
      throw reportDefinitionInvalid(validation.issues);
    }
    const source = REPORT_DATA_SOURCE_REGISTRY.find(
      (entry) => entry.key === content.dataSource,
    );
    if (source === undefined) throw reportDefinitionInvalid(validation.issues);
    const scope = await this.scopeResolver.resolve(tx, principal);
    // §13.1: `report:export` is ADDITIONALLY required for CSV — export
    // is bulk exfiltration on top of execution, never a substitute for
    // the execute key. The export path therefore demands both, and the
    // execution-time reauthorization in the worker repeats the same
    // pair (the caller-narrowing hole the review found).
    const required = [
      source.rootRowAccess.permission,
      ...(content.definition.permissions ?? []),
      "report:execute",
      ...(action === "export" ? ["report:export"] : []),
    ];
    const missing = required.filter((key) => !scopeHoldsKey(scope, [key]));
    if (missing.length > 0) throw reportPermissionDenied(missing);
    // §12.2 outputFormats is part of the published query contract: a
    // definition that never declared the format does not execute in it.
    // The declare-nothing default is impossible — the grammar requires a
    // non-empty subset — so absence here is always an honest rejection.
    const declaredFormats = content.definition.outputFormats;
    const neededFormat = action === "export" ? "csv" : "table";
    if (!declaredFormats.includes(neededFormat)) {
      throw reportOutputFormatDisabled(neededFormat);
    }
    const visible = this.visibleForKeys(scope, required);

    // Structural enforcement resolves against the FULL source map — a
    // restricted key in a filter/sort/group/aggregate must deny even when
    // it never appears in the output columns (the adversarial-matrix
    // finding: output-only resolution silently skipped use-based denial).
    const resolved = new Map<string, ResolvedColumn>(
      resolveReportColumns(source, {
        dataSources: REPORT_DATA_SOURCE_REGISTRY,
        permissionKeys,
        customFieldDefinitions: customFieldDefinitions as never,
      }) as ReadonlyMap<string, ResolvedColumn>,
    );
    // config-engine §9.2's custom-field access axis is part of the
    // permission boundary, not a display hint: an `admin` axis fails
    // closed for non-admin callers, a `permission:<key>` axis reads
    // unbounded-hold → flat, bounded-hold → row-dependent (per-subject
    // scopeCovers in the studio engine — display-only here), no-hold →
    // unreadable entirely. Self/manager stay row-dependent as before.
    const customAxisClass = (
      key: string,
    ):
      | {
          cls: "normal" | "rowDependent" | "restricted";
          scopeKey?: string;
        }
      | undefined => {
      if (!key.startsWith("customFields.")) return undefined;
      const fieldKey = key.slice(13);
      const def = (
        customFieldDefinitions as readonly Record<string, unknown>[]
      ).find((entry) => entry["key"] === fieldKey);
      const config =
        typeof def?.["config"] === "object" && def["config"] !== null
          ? (def["config"] as Record<string, unknown>)
          : {};
      const access =
        typeof config["access"] === "object" && config["access"] !== null
          ? (config["access"] as Record<string, unknown>)
          : {};
      const axis =
        typeof access["read"] === "string" ? access["read"] : "admin";
      if (axis === "self" || axis === "manager") return { cls: "rowDependent" };
      if (axis === "admin") {
        return [...principal.roles].some((role) => ADMIN_ROLES.has(role))
          ? { cls: "normal" }
          : { cls: "restricted" };
      }
      if (axis.startsWith("permission:")) {
        const permissionKey = axis.slice("permission:".length);
        const unbounded = scope.grants.some(
          (grant) =>
            grant.keys.has(permissionKey) &&
            permissionKey !== "team:read" &&
            grant.employees === "all",
        );
        if (unbounded) return { cls: "normal" };
        // A BOUNDED grant is row-dependent — but per-ROW, not per-column:
        // the key rides along so the row mapper can evaluate scopeCovers
        // against each row's subject employee and render covered values.
        return scopeHoldsKey(scope, [permissionKey])
          ? { cls: "rowDependent", scopeKey: permissionKey }
          : { cls: "restricted" };
      }
      return { cls: "restricted" };
    };
    const axisClasses = new Map<
      string,
      {
        cls: "normal" | "rowDependent" | "restricted";
        scopeKey?: string;
      }
    >();
    for (const key of resolved.keys()) {
      const axisClass = customAxisClass(key);
      if (axisClass !== undefined) axisClasses.set(key, axisClass);
    }

    // Use-based denial precedes render-only omission: a restricted key in a
    // filter/sort/group/aggregate must never silently widen or side-channel.
    for (const key of this.structuralKeys(content)) {
      const column = resolved.get(key);
      if (column?.rowDependent === true) throw reportFieldGroupDenied(key);
      const axisClass = axisClasses.get(key)?.cls;
      if (axisClass === "restricted" || axisClass === "rowDependent") {
        throw reportFieldGroupDenied(key);
      }
      if (
        column?.fieldGroup !== undefined &&
        !this.groupVisible(scope, column.fieldGroup, visible)
      ) {
        throw reportFieldGroupDenied(key);
      }
    }
    const effective: EffectiveColumn[] = [];
    for (const requested of content.definition.columns) {
      const column = resolved.get(requested.key);
      if (column === undefined) continue; // unresolved-column marker: omitted, never widened
      if (axisClasses.get(requested.key)?.cls === "restricted") continue;
      if (
        column.fieldGroup !== undefined &&
        !this.groupVisible(scope, column.fieldGroup, visible)
      ) {
        continue;
      }
      const axisEntry = axisClasses.get(requested.key);
      const axisRowDependent = axisEntry?.cls === "rowDependent";
      effective.push({
        key: column.key,
        label: column.label,
        type: column.type,
        ...(column.key.startsWith("customFields.")
          ? { customFieldKey: column.key.slice(13) }
          : {}),
        ...(column.fieldGroup !== undefined
          ? { fieldGroup: column.fieldGroup }
          : {}),
        ...(column.rowDependent === true || axisRowDependent
          ? { rowDependent: true }
          : {}),
        ...(axisRowDependent && axisEntry?.scopeKey !== undefined
          ? { rowScopeKey: axisEntry.scopeKey }
          : {}),
      });
    }
    if (effective.length === 0) throw reportNoReadableColumns();
    const columnTypes: Record<string, string> = {};
    for (const column of resolved.values())
      columnTypes[column.key] = column.type;
    const groupedCols = effective.filter((c) => c.fieldGroup !== undefined);
    return {
      definition,
      content,
      effective,
      visible,
      columnTypes,
      resolved,
      scope,
      renderedGroups: [
        ...new Set(groupedCols.map((c) => c.fieldGroup!)),
      ].sort(),
      renderedGroupColumns: groupedCols.map((c) => c.key).sort(),
    };
  }

  private queryInput(
    prepared: PreparedReport,
    cursor: readonly unknown[] | undefined,
    limit: number,
    timeoutMs: number,
  ) {
    const { content } = prepared;
    return {
      dataSource: content.dataSource as
        "employee" | "leave-request" | "leave-balance",
      columns: prepared.effective.map((column) => ({
        key: column.key,
        type: column.type,
        customFieldKey: column.customFieldKey,
      })),
      filters: content.definition.filters as ReportQueryCondition | undefined,
      sorting: content.definition.sorting,
      grouping: content.definition.grouping,
      aggregations: content.definition.aggregations?.map((a) => ({
        ...a,
        ...(a.key === undefined ? {} : { key: a.key }),
      })) as never,
      visibleEmployeeIds:
        prepared.visible === undefined ? undefined : [...prepared.visible],
      columnTypes: prepared.columnTypes,
      cursor,
      limit,
      timeoutMs,
    };
  }

  /** The ONE row-mapping implementation table + CSV share (§15.3: "the
   *  CSV row set, ordering, effective columns, redactions, grouping and
   *  aggregates are exactly the table execution's semantics"). Returns
   *  the response column descriptors plus canonical typed cells. */
  private mapRows(
    prepared: PreparedReport,
    raw: Record<string, unknown>[],
  ): {
    columns: { key: string; label: string; type: string }[];
    rows: { id: string; cells: Record<string, unknown> }[];
  } {
    const { content, effective, resolved } = prepared;
    const grouped =
      (content.definition.grouping?.length ?? 0) > 0 ||
      (content.definition.aggregations?.length ?? 0) > 0;
    if (!grouped) {
      return {
        columns: effective.map(({ key, label, type }) => ({
          key,
          label,
          type,
        })),
        rows: raw.map((row) => {
          const cells: Record<string, unknown> = {};
          effective.forEach((column, i) => {
            let value = canonical(row[`c${i}`], column.type, row[`c${i}__ref`]);
            if (column.rowDependent === true) {
              // Bounded permission-key axes are per-ROW evaluable: the
              // grant covers a subset of employees, and covered rows
              // must render their values — blanking every row was the
              // review finding. Self/manager axes carry no key: cells
              // render absent for every row (the non-oracle posture —
              // never distinguish restricted from empty).
              const covered =
                column.rowScopeKey !== undefined &&
                row.__employee_id !== undefined &&
                row.__employee_id !== null &&
                scopeCovers(
                  prepared.scope,
                  String(row.__employee_id),
                  column.rowScopeKey,
                );
              if (!covered) value = null;
            }
            cells[column.key] = value;
          });
          return { id: String(row.__id), cells };
        }),
      };
    }
    const groups = content.definition.grouping ?? [];
    const aggregations = content.definition.aggregations ?? [];
    return {
      columns: [
        ...groups.map((group) => {
          const c = resolved.get(group.key);
          return {
            key: group.key,
            label: c?.label ?? group.key,
            type: c?.type ?? "string",
          };
        }),
        ...aggregations.map((agg) => ({
          key: agg.as,
          label: agg.as,
          // count is ALWAYS numeric — even a count OF a boolean/money
          // column. Typing it as the underlying field type makes the CSV
          // scalar writer emit `false` for a numeric count (the review's
          // boolean-count finding).
          type:
            agg.op !== "count" && agg.key !== undefined
              ? (resolved.get(agg.key)?.type ?? "number")
              : "number",
        })),
      ],
      rows: raw.map((row) => {
        const cells: Record<string, unknown> = {};
        groups.forEach((group, i) => {
          cells[group.key] = canonical(
            row[`g${i}`],
            resolved.get(group.key)?.type ?? "string",
          );
        });
        aggregations.forEach((agg, i) => {
          const type =
            agg.key !== undefined ? resolved.get(agg.key)?.type : "number";
          cells[agg.as] =
            type === "money" && agg.op !== "count"
              ? {
                  amountMinor: String(row[`a${i}`] ?? "0"),
                  currencyCode: String(row[`a${i}__currency`] ?? ""),
                }
              : canonical(row[`a${i}`], "number");
        });
        return { id: String(row.__id), cells };
      }),
    };
  }

  private cursorFor(
    prepared: PreparedReport,
    last: Record<string, unknown>,
  ): string {
    const { content } = prepared;
    const grouped =
      (content.definition.grouping?.length ?? 0) > 0 ||
      (content.definition.aggregations?.length ?? 0) > 0;
    const values: unknown[] = [];
    if (!grouped) {
      for (let i = 0; i < (content.definition.sorting ?? []).length; i += 1) {
        values.push(canonical(last[`s${i}`], "string"));
      }
    } else {
      for (let i = 0; i < (content.definition.grouping ?? []).length; i += 1) {
        values.push(canonical(last[`g${i}`], "string"));
      }
    }
    values.push(String(last.__id));
    return encodeCursor(values);
  }

  /** §13.3's grouped-read audit — ONE row per execution naming report,
   *  execution, source, groups + column keys, NEVER row values. */
  private async auditGroupedRead(
    tx: BusinessTx,
    tenantId: string,
    prepared: PreparedReport,
    executionId: string,
    actorId: string | null,
  ): Promise<void> {
    if (prepared.renderedGroups.length === 0) return;
    await this.audit.append(tx, tenantId, {
      action: "report.execution.grouped-read",
      ...(actorId !== null && actorId !== "" ? { actorId } : {}),
      actorType:
        actorId !== null && actorId !== ""
          ? ("user" as const)
          : ("system_job" as const),
      entityType: "reportDefinition",
      entityId: prepared.definition.id,
      newValues: {
        executionId,
        dataSource: prepared.content.dataSource,
        fieldGroups: prepared.renderedGroups,
        columnKeys: prepared.renderedGroupColumns,
      },
    });
  }

  /** Interactive table execution — synchronous, keyset-paginated, 5s
   *  transaction-local timeout, no persisted execution row. */
  async executeTable(
    principal: AuthPrincipal,
    definitionId: string,
    opts?: { pageSize?: number; cursor?: string },
  ): Promise<ReportTableResponse> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const prepared = await this.prepareExecution(
        tx,
        principal,
        definitionId,
        "execute",
      );
      const pageSize = Math.min(
        opts?.pageSize ?? INTERACTIVE_PAGE_CAP,
        INTERACTIVE_PAGE_CAP,
      );
      if (pageSize < 1) {
        throw reportGovernorLimit("report page size must be positive");
      }
      let raw: Awaited<ReturnType<typeof executeReportQuery>>;
      try {
        raw = await executeReportQuery(
          tx,
          this.queryInput(
            prepared,
            decodeCursor(opts?.cursor),
            pageSize + 1,
            INTERACTIVE_TIMEOUT_MS,
          ),
        );
      } catch (error) {
        // §14.2 honest failure: the compile-time structural re-assertion
        // and the transaction-local statement timeout surface as the
        // governor codes, never an opaque 500. (The timeout error aborts
        // the transaction — nothing further runs on it.)
        if (error instanceof ReportQueryCompileError)
          throw reportGovernorLimit(error.message);
        if (hasSqlState(error, "57014"))
          throw reportGovernorTimeout(
            "report page exceeded the 5 second interactive statement timeout",
          );
        throw error;
      }
      const page = raw.slice(0, pageSize);
      const mapped = this.mapRows(prepared, page);
      const executionId = randomUUID();
      let nextCursor: string | undefined;
      if (raw.length > pageSize && page.length > 0) {
        nextCursor = this.cursorFor(prepared, page[page.length - 1]!);
      }
      await this.auditGroupedRead(
        tx,
        tenantId,
        prepared,
        executionId,
        principal.userId,
      );
      return {
        columns: mapped.columns,
        rows: mapped.rows,
        ...(nextCursor !== undefined ? { nextCursor } : {}),
        governor: { rowLimit: INTERACTIVE_PAGE_CAP, timedOut: false },
        executionId,
      };
    });
  }

  // ── Async CSV export lifecycle (§14.1/§14.3) ──────────────────────

  /** Mint the execution + its job atomically. The export is authorized
   *  at request time (fail fast — never queue a doomed export) AND
   *  re-authorized at execution time against the requester's LIVE grant
   *  set. First-mint replay: an existing row under the idempotency key
   *  is returned as-is, whatever its status. */
  async requestExport(
    principal: AuthPrincipal,
    definitionId: string,
    idempotencyKey?: string,
  ): Promise<ReportExecutionRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      if (idempotencyKey !== undefined) {
        const existing = await this.reports.findExecutionByIdempotencyKey(
          tx,
          idempotencyKey,
        );
        if (existing !== undefined) return existing;
      }
      // Serialize against subject erasure: a mint interleaving with the
      // erasure commit could escape the cancellation sweep yet evaluate a
      // pre-commit queue state, stranding the FIFO head (see
      // acquireReportExportQueueLock). Admission, claiming, and erasure
      // share the one tenant-scoped lock.
      await this.reports.acquireExportQueueLock(tx, tenantId);
      // Authorize BEFORE minting — a caller who can never execute this
      // report gets 403 now, not a failed execution row later.
      await this.prepareExecution(tx, principal, definitionId, "export");
      const definition = await this.reports.findDefinition(tx, definitionId);
      const execution = await this.reports.insertExecution(tx, {
        reportDefinitionId: definitionId,
        reportVersion: definition!.version,
        requestedBy: principal.userId,
        idempotencyKey,
        createdBy: principal.userId,
      });
      await this.jobs.insertScheduledJob(tx, {
        type: REPORT_EXPORT_JOB,
        payload: { tenant_id: tenantId, executionId: execution.id },
      });
      await this.outbox.append(tx, tenantId, {
        type: "report.execution.requested",
        payload: {
          tenantId,
          executionId: execution.id,
          reportDefinitionId: definitionId,
          actorId: principal.userId,
        },
      });
      return execution;
    });
  }

  /** §14.3 — explicit cancellation. Atomic status-guarded UPDATE: a
   *  terminal execution never flips back; a running one is observed by
   *  the worker between batches. */
  async cancelExecution(
    principal: AuthPrincipal,
    executionId: string,
  ): Promise<ReportExecutionRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const execution = await this.reports.findExecution(tx, executionId, true);
      if (execution === undefined) throw reportNotFound();
      if (!principal.permissions.has("report:export")) {
        throw reportPermissionDenied(["report:export"]);
      }
      const at = new Date();
      const cancelled = await this.reports.cancelExecution(
        tx,
        executionId,
        at,
        principal.userId,
      );
      if (cancelled !== undefined) {
        await this.reports.rependNextQueuedExportJob(tx);
        await this.outbox.append(tx, tenantId, {
          type: "report.execution.cancelled",
          payload: {
            tenantId,
            executionId,
            actorId: principal.userId,
          },
        });
        return cancelled;
      }
      return execution; // already terminal — idempotent no-op
    });
  }

  async getExecution(
    principal: AuthPrincipal,
    executionId: string,
  ): Promise<ReportExecutionRow> {
    void principal;
    return this.executor.withTenant(this.tenantId(), async (tx) => {
      const execution = await this.reports.findExecution(tx, executionId);
      if (execution === undefined) throw reportNotFound();
      return execution;
    });
  }

  /** The `report.export` consumer. 1:1 execution↔job binding: this job is
   *  the execution's only worker, so a `running` row on entry means a
   *  crashed attempt — generation restarts from scratch (artifact write
   *  is atomic at the end; in-memory partial state simply vanishes).
   *  Terminal failures (permission/governor/definition) mark the
   *  execution `failed` and complete the job WITHOUT consuming retries;
   *  unexpected errors propagate to the runner's backoff. */
  async runExportExecution(
    ctx: {
      withTx: <T>(fn: (tx: BusinessTx) => Promise<T>) => Promise<T>;
      heartbeat: () => Promise<void>;
    },
    executionId: string,
  ): Promise<void> {
    const tenantId = this.tenantId();
    try {
      await this.runExportExecutionInner(ctx, executionId, tenantId);
    } catch (error) {
      if (error instanceof ReportExportCancelledError) return;
      if (error instanceof ReportExportTerminalError) {
        await this.failExecutionTerminal(tenantId, executionId, error);
        return;
      }
      if (error instanceof ReportQueryCompileError) {
        await this.failExecutionTerminal(
          tenantId,
          executionId,
          new ReportExportTerminalError("REPORT_GOVERNOR_LIMIT", error.message),
        );
        return;
      }
      if (hasSqlState(error, "57014")) {
        await this.failExecutionTerminal(
          tenantId,
          executionId,
          new ReportExportTerminalError(
            "REPORT_GOVERNOR_TIMEOUT",
            "report query exceeded the batch statement timeout",
          ),
        );
        return;
      }
      throw error; // transient/infra — the runner's backoff owns retry
    }
  }

  private async failExecutionTerminal(
    tenantId: string,
    executionId: string,
    error: ReportExportTerminalError,
  ): Promise<void> {
    await this.executor.withTenant(tenantId, async (tx) => {
      const failed = await this.reports.failExecution(tx, executionId, {
        code: error.code,
        message: error.message,
        at: new Date(),
      });
      await this.reports.rependNextQueuedExportJob(tx);
      if (failed !== undefined) {
        await this.outbox.append(tx, tenantId, {
          type: "report.export.failed",
          payload: {
            tenantId,
            executionId,
            errorCode: error.code,
          },
        });
        await this.audit.append(tx, tenantId, {
          action: "report.execution.failed",
          actorType: "system_job",
          entityType: "reportExecution",
          entityId: executionId,
          newValues: { errorCode: error.code },
        });
      }
    });
  }

  private async runExportExecutionInner(
    ctx: {
      withTx: <T>(fn: (tx: BusinessTx) => Promise<T>) => Promise<T>;
      heartbeat: () => Promise<void>;
    },
    executionId: string,
    tenantId: string,
  ): Promise<void> {
    // Phase 1 — claim. Status-guarded UPDATE, never select-then-write:
    // the partial one-running unique is the race backstop, and a
    // cancellation committed first makes the claim affect zero rows.
    const claimed = await ctx.withTx(async (tx) => {
      // Lock ORDER is the deadlock boundary: erasure holds the tenant
      // queue lock and then cancels (row-locks) every non-terminal
      // execution. If this transaction first row-locked the execution
      // with FOR UPDATE and then waited for the queue lock, the two
      // transactions would form an AB-BA cycle PostgreSQL breaks by
      // aborting one of them — possibly the erasure, leaving the
      // subject unerased. The queue lock therefore comes FIRST, before
      // any locking read; erasure's ordering is already lock-then-rows.
      await this.reports.acquireExportQueueLock(tx, tenantId);
      const execution = await this.reports.findExecution(tx, executionId, true);
      if (execution === undefined) return "missing" as const;
      if (
        execution.status === "completed" ||
        execution.status === "failed" ||
        execution.status === "cancelled"
      ) {
        return "terminal" as const;
      }
      if (execution.status === "running") return execution; // crash-restart of OUR execution
      return (
        (await this.reports.claimExecution(
          tx,
          executionId,
          new Date(),
          tenantId,
        )) ?? "race-lost"
      );
    });
    if (claimed === "missing" || claimed === "terminal") return;
    if (claimed === "race-lost") {
      // Cancelled (or otherwise transitioned) between read and claim —
      // nothing to do; the job completes.
      return;
    }
    await ctx.heartbeat();

    // Phase 2 — reconstruct the requester's principal at EXECUTION time
    // and run the born-filtered compile pass against live grants.
    const prepared = await ctx.withTx(async (tx) => {
      const loaded = await this.auth.loadPrincipalForUser(
        claimed.requestedBy ?? "",
      );
      if (loaded === undefined || !isInteractiveUser(loaded.user)) {
        throw new ReportExportTerminalError(
          "PERMISSION_DENIED",
          "the requesting user is no longer active",
        );
      }
      const principal: AuthPrincipal = {
        userId: loaded.user.id as never,
        accountId: loaded.user.platformUserId ?? "",
        tenantSessionId: randomUUID() as never,
        platformSessionId: randomUUID(),
        tenantId: tenantId as never,
        user: {
          email: loaded.user.email ?? "",
          displayName: loaded.user.displayName,
          status: loaded.user.status,
          emailVerified: true,
          mfaEnabled: false,
          passwordChangeRequired: false,
        },
        permissions: new Set(loaded.permissions),
        roles: new Set(loaded.roles),
        scope: { grants: loaded.grants },
      };
      try {
        return await this.prepareExecution(
          tx,
          principal,
          claimed.reportDefinitionId,
          "export",
        );
      } catch (error) {
        // Canon HttpExceptions from the permission/validation pass become
        // terminal export failures — never job-retryable.
        if (error instanceof Error && "getStatus" in error) {
          const response = (
            error as { getResponse?: () => unknown }
          ).getResponse?.() as { code?: string; message?: string } | undefined;
          throw new ReportExportTerminalError(
            response?.code ?? "PERMISSION_DENIED",
            response?.message ?? error.message,
          );
        }
        throw error;
      }
    });

    // Phase 3 — governed batch generation. Bytes buffer in memory: the
    // 10 MiB cap bounds the buffer, one running export per tenant bounds
    // concurrency, and buffering makes "partial artifacts are discarded"
    // structural — storage sees bytes only after the whole generation
    // succeeds.
    const csv = await this.generateCsv(ctx, prepared, executionId);

    // Phase 4 — artifact write + completion. Bytes first, then the row
    // commit: a crash between them leaves inert orphaned bytes, never a
    // tracked-but-missing object.
    const storageKey = randomUUID();
    await this.storage.put({
      bucket: ARTIFACT_BUCKET,
      key: storageKey,
      stream: Readable.from([csv.buffer]),
    });
    try {
      await ctx.withTx(async (tx) => {
        const file = await this.docs.insertFileObject(tx, {
          storageKey,
          bucket: ARTIFACT_BUCKET,
          originalName: `${prepared.definition.key}-v${prepared.definition.version}.csv`,
          mimeDeclared: "text/csv",
          mimeDetected: "text/csv",
          sizeBytes: csv.byteLength,
          status: "clean", // generated data — clean by construction, no AV state
          uploadedBy: claimed.requestedBy,
          createdBy: SYSTEM_PRINCIPAL_ID,
        });
        const completed = await this.reports.completeExecution(
          tx,
          executionId,
          {
            rowCount: csv.rowCount,
            byteSize: csv.byteLength,
            fileObjectId: file.id,
            at: new Date(),
          },
        );
        if (completed === undefined) {
          // Cancelled (or erased) while bytes were uploading — the throw
          // rolls the file row back with the transaction, so nothing in
          // the database ever links the uploaded object.
          throw new ReportExportCancelledError();
        }
        await this.reports.rependNextQueuedExportJob(tx);
        await this.auditGroupedRead(
          tx,
          tenantId,
          prepared,
          executionId,
          claimed.requestedBy,
        );
        await this.outbox.append(tx, tenantId, {
          type: "report.export.completed",
          payload: {
            tenantId,
            executionId,
            reportDefinitionId: prepared.definition.id,
            rowCount: csv.rowCount,
            byteSize: csv.byteLength,
          },
        });
        await this.audit.append(tx, tenantId, {
          action: "report.execution.completed",
          ...(claimed.requestedBy !== null
            ? { actorId: claimed.requestedBy }
            : {}),
          actorType: "user",
          entityType: "reportExecution",
          entityId: executionId,
          newValues: { rowCount: csv.rowCount, byteSize: csv.byteLength },
        });
      });
    } catch (error) {
      if (error instanceof ReportExportCancelledError) {
        // Cancellation landed mid-publication: the file row rolled back
        // with the transaction, so the uploaded bytes would sit in
        // storage with no database link — unreachable by erasure AND by
        // the expiry sweep (sensitive-data-retention finding). Delete
        // them now; a best-effort failure leaves inert unguessable-key
        // orphans exactly as a crash between upload and commit does.
        await this.storage
          .delete({ bucket: ARTIFACT_BUCKET, key: storageKey })
          .catch(() => undefined);
      }
      throw error;
    }
  }

  /** The governed generation loop — §14.2's CSV row: batches of 500 with
   *  LIMIT cap+1 overflow detection, 10s transaction-local timeout per
   *  batch, 50k row / 10 MiB hard caps, cancellation observed BETWEEN
   *  batches. Any cap breach throws terminal — never silent truncation. */
  private async generateCsv(
    ctx: {
      withTx: <T>(fn: (tx: BusinessTx) => Promise<T>) => Promise<T>;
      heartbeat: () => Promise<void>;
    },
    prepared: PreparedReport,
    executionId: string,
  ): Promise<{ buffer: Buffer; rowCount: number; byteLength: number }> {
    const mapped0 = this.mapRows(prepared, []);
    const header =
      mapped0.columns.map((c) => csvQuote(c.label)).join(",") + "\r\n";
    const parts: string[] = [header];
    let byteLength = Buffer.byteLength(header, "utf8");
    if (byteLength > CSV_MAX_BYTES) {
      throw new ReportExportTerminalError(
        "REPORT_GOVERNOR_LIMIT",
        "CSV header alone exceeds the 10 MiB artifact cap",
      );
    }
    let rowCount = 0;
    let cursor: readonly unknown[] | undefined;
    let more = true;
    while (more) {
      // Cancellation is observed BETWEEN batches — never mid-statement.
      const status = await ctx.withTx(
        async (tx) =>
          (await this.reports.findExecution(tx, executionId))?.status,
      );
      if (status !== "running") throw new ReportExportCancelledError();
      const raw = await ctx.withTx((tx) =>
        executeReportQuery(
          tx,
          this.queryInput(
            prepared,
            cursor,
            CSV_BATCH_ROWS + 1,
            CSV_BATCH_TIMEOUT_MS,
          ),
        ),
      );
      const overflow = raw.length > CSV_BATCH_ROWS;
      const batch = raw.slice(0, CSV_BATCH_ROWS);
      if (batch.length === 0) break;
      const mapped = this.mapRows(prepared, batch);
      for (const row of mapped.rows) {
        if (rowCount + 1 > CSV_MAX_ROWS) {
          throw new ReportExportTerminalError(
            "REPORT_GOVERNOR_LIMIT",
            `CSV row cap ${CSV_MAX_ROWS} exceeded — narrower filters are the remedy, never silent truncation`,
          );
        }
        const line =
          mapped0.columns
            .map((c) => csvCellText(row.cells[c.key], c.type))
            .join(",") + "\r\n";
        const lineBytes = Buffer.byteLength(line, "utf8");
        if (byteLength + lineBytes > CSV_MAX_BYTES) {
          throw new ReportExportTerminalError(
            "REPORT_GOVERNOR_LIMIT",
            "CSV byte cap 10 MiB exceeded — narrower filters are the remedy, never silent truncation",
          );
        }
        parts.push(line);
        byteLength += lineBytes;
        rowCount += 1;
      }
      await ctx.heartbeat();
      if (!overflow) {
        more = false;
      } else {
        cursor = decodeCursor(
          this.cursorFor(prepared, batch[batch.length - 1]!),
        );
      }
    }
    return {
      buffer: Buffer.from(parts.join(""), "utf8"),
      rowCount,
      byteLength,
    };
  }

  /** Job-exhaustion hook — repeated infrastructure failure can't leave
   *  the execution 'running' forever; it fails terminally so the tenant's
   *  one-running slot frees and the queue advances. */
  async failExecutionForExhaustedJob(
    tenantId: string,
    executionId: string,
    reason: string,
  ): Promise<void> {
    await this.failExecutionTerminal(
      tenantId,
      executionId,
      new ReportExportTerminalError(
        "REPORT_EXPORT_EXHAUSTED",
        `export job exhausted retries: ${reason.slice(0, 500)}`,
      ),
    );
  }

  /** `report.artifact-purge` — the daily sweep. Expired artifacts lose
   *  bytes + file row + execution linkage; execution metadata stays. */
  async purgeExpiredArtifacts(tenantId: string): Promise<number> {
    const cutoff = new Date(Date.now() - REPORT_ARTIFACT_TTL_MS);
    const due = await this.executor.withTenant(tenantId, (tx) =>
      this.reports.listExpiredArtifacts(tx, cutoff),
    );
    let purged = 0;
    for (const { execution, file } of due) {
      try {
        await this.storage.delete({
          bucket: file.bucket,
          key: file.storageKey,
        });
      } catch {
        // Byte-delete failure must not strand the row-level purge of OTHER
        // artifacts; this one retries next sweep because its row survives.
        continue;
      }
      await this.executor.withTenant(tenantId, async (tx) => {
        await this.reports.clearArtifact(tx, execution.id, new Date());
        await this.reports.deleteArtifactFile(tx, file.id);
        await this.audit.append(tx, tenantId, {
          action: "report.artifact-purged",
          actorType: "system_job",
          entityType: "reportExecution",
          entityId: execution.id,
          newValues: { fileObjectId: file.id },
        });
      });
      purged += 1;
    }
    return purged;
  }

  /** Signed-download authorization — §14.1: artifacts are private; the
   *  download path authorizes the requester or a `report:export` holder,
   *  and an expired artifact is gone (404, not a leak). Returns the row
   *  set the controller needs to issue/stream. */
  async authorizeDownload(
    principal: AuthPrincipal,
    executionId: string,
  ): Promise<{
    execution: ReportExecutionRow;
    file: {
      id: string;
      bucket: string;
      storageKey: string;
      originalName: string;
    };
  }> {
    return this.executor.withTenant(this.tenantId(), async (tx) => {
      const execution = await this.reports.findExecution(tx, executionId);
      if (execution === undefined) throw reportNotFound();
      const isRequester = execution.requestedBy === principal.userId;
      if (!isRequester && !principal.permissions.has("report:export")) {
        throw reportPermissionDenied(["report:export"]);
      }
      if (
        execution.status !== "completed" ||
        execution.fileObjectId === null ||
        execution.completedAt === null ||
        execution.completedAt.getTime() + REPORT_ARTIFACT_TTL_MS <= Date.now()
      ) {
        throw reportNotFound();
      }
      const file = await this.docs.findFileObjectById(
        tx,
        execution.fileObjectId,
      );
      if (file === undefined) throw reportNotFound();
      await this.audit.append(tx, this.tenantId(), {
        action: "report.execution.downloaded",
        actorId: principal.userId,
        actorType: "user",
        entityType: "reportExecution",
        entityId: executionId,
      });
      await this.outbox.append(tx, this.tenantId(), {
        type: "report.execution.downloaded",
        payload: {
          tenantId: this.tenantId(),
          executionId,
          actorId: principal.userId,
        },
      });
      return {
        execution,
        file: {
          id: file.id,
          bucket: file.bucket,
          storageKey: file.storageKey,
          originalName: file.originalName,
        },
      };
    });
  }

  /** §15.1 — the download HALF of the 202 flow: authorize (requester or
   *  report:export — T7's posture, audited there), then mint the short-TTL
   *  file token the public /files/:id/content pass-through verifies. The
   *  signed URL exists because the artifact carries scoped data; the path
   *  itself is unguessable AND unauthorized without the token. */
  async issueDownload(
    principal: AuthPrincipal,
    executionId: string,
  ): Promise<{ url: string; expiresIn: number }> {
    const { file } = await this.authorizeDownload(principal, executionId);
    const ttl = this.config.get("FILE_DOWNLOAD_TTL_SECONDS", { infer: true });
    const token = await this.tokens.signFileToken(
      { sub: file.id, tid: this.tenantId() },
      ttl,
    );
    return {
      url: `/files/${file.id}/content?token=${token}`,
      expiresIn: ttl,
    };
  }
}
