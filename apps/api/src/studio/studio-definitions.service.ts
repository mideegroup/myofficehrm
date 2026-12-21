import { createHash, randomUUID } from "node:crypto";

import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import type { z } from "zod";

import {
  FORM_TARGETS,
  DASHBOARD_TARGETS,
  PERMITTED_THEME_TOKENS,
  SCHEMA_VERSIONS,
  SCHEME_NAMES,
  STUDIO_DEFINITION_KINDS,
  customFieldDefinitionSchema,
  dashboardWidgetSchema,
  definitionKeySchema,
  menuItemSchema,
  migrateDef,
  themeTokenValueSchemas,
  validateDashboardDefinition,
  validateMenuDefinition,
  type CustomFieldDefinition,
  type DashboardDefinition,
  type DashboardWidget,
  type DefKind,
  type MenuDefinition,
  type MenuItem,
} from "@myofficehrm/studio-schemas";

import {
  AuditWriter,
  type AuditEntryInput,
} from "../shared/audit/audit-writer.js";
import { permissionDenied } from "../shared/auth/errors.js";
import type { AuthPrincipal } from "../shared/auth/principal.js";
import type { BusinessTx } from "../shared/db/tenant-executor.js";
import { StudioRepository } from "../shared/studio/studio.repository.js";
import { type StudioValidationIssue } from "../shared/studio/studio.errors.js";
import { TenantContext } from "../shared/tenancy/tenant-context.js";
import {
  ReportAdminService,
  parseReportEntryMetadata,
} from "../shared/reporting/report-admin.service.js";
import { WorkflowAdminService } from "../shared/workflows/workflow-admin.service.js";
import { studioIdempotencyConflict } from "./studio.errors.js";
import {
  patchFormBody,
  zodIssuesToStudio,
  type PatchFormBody,
} from "./studio-forms.dto.js";
import {
  normalizeMenuMergeItems,
  routelessBuiltinMenuKeys,
} from "./studio-menu-merge.js";
import { StudioFormsService } from "./studio-forms.service.js";
import { StudioMenusService } from "./studio-menus.service.js";
import { menuNameKey, menuNameTaken } from "./studio-menus.service.js";

export type StudioRequestMeta = {
  ip?: string | undefined;
  userAgent?: string | undefined;
  requestId?: string | undefined;
};

type JsonObject = Record<string, unknown>;

type PortableTheme = {
  scheme: string;
  modeDefault: "light" | "dark" | "system";
  tokens: Record<string, string>;
};

export type ImportDefReport = {
  kind: DefKind;
  key: string;
  action:
    | "create-draft"
    | "replace-draft"
    | "import-to-workspace"
    | "create"
    | "merge";
  migrated: boolean;
  errors: StudioValidationIssue[];
  applied: boolean;
  version?: number;
};

export type ImportReport = {
  mode: "dry-run" | "apply";
  defs: ImportDefReport[];
};

const ROUTELESS_BUILTIN_MENU_KEYS = routelessBuiltinMenuKeys();
const KINDS: readonly DefKind[] = STUDIO_DEFINITION_KINDS;
const DRY_RUN_ROLLBACK = Symbol("studio-import-dry-run");

type DryRunRollback = { marker: typeof DRY_RUN_ROLLBACK; report: ImportReport };

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function issue(
  path: string,
  code: string,
  message: string,
): StudioValidationIssue {
  return { path, code, message };
}

/** Hydration identity for grammar validation — the portable content is
 *  checked against the canonical ROW schemas, which require tenant/row
 *  identity fields. This zero uuid never persists: hydration exists only so
 *  the one grammar in studio-schemas is the single source of truth. */
const HYDRATION_TENANT_ID = "00000000-0000-0000-0000-000000000000";

/** spec 03 §10 — a purged row is frozen entirely: no content write of any
 *  kind, and physical removal belongs exclusively to the gated hard-delete
 *  path. Import reports the block as a per-def lifecycle error so the bundle
 *  itself is never rejected. */
function frozenDraftReport(
  kind: DefKind,
  key: string,
  action: ImportDefReport["action"],
  migrated: boolean,
  base: string,
): ImportDefReport {
  return {
    kind,
    key,
    action,
    migrated,
    errors: [
      issue(
        `${base}.key`,
        "lifecycle-frozen",
        `a purged ${kind} draft occupies this key — purged rows are frozen; unpurge or hard-delete it through the lifecycle endpoints before importing`,
      ),
    ],
    applied: false,
  };
}

/** Import's replace-target selection. Versions come back version-asc, so a
 *  first-found pick grabs the OLDEST draft — a dead row shadows a live
 *  successor and the write lands on the wrong version (or reports frozen
 *  while a live draft sits further down the chain). Order matters:
 *  the LIVE draft wins; an ARCHIVED draft is still an editable row
 *  (§10 — visibility is orthogonal to the version machine, so the
 *  replacement lands in place and the row stays archived); a PURGED
 *  draft is frozen and is only ever the selected row when it is the
 *  chain's sole draft — the frozenDraftReport gate then rejects it and
 *  no replacement mints. A chain with no draft at all creates one. */
function selectImportDraft<
  T extends {
    status: string;
    deletedAt?: Date | null | undefined;
    purgedAt?: Date | null | undefined;
  },
>(versions: readonly T[]): T | undefined {
  const drafts = versions.filter((row) => row.status === "draft");
  return (
    drafts.find((row) => row.deletedAt === null && row.purgedAt === null) ??
    drafts.find((row) => row.purgedAt === null) ??
    drafts[0]
  );
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => stable(v)).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function fingerprint(mode: string, bundle: unknown): string {
  return createHash("sha256").update(stable({ mode, bundle })).digest("hex");
}

function zodIssues(
  error: z.ZodError,
  basePath: string,
): StudioValidationIssue[] {
  return error.issues.map((i) => {
    const path = [basePath, ...i.path.map(String)].filter(Boolean).join(".");
    const last = String(i.path[i.path.length - 1] ?? "");
    // Preserve documented grammar codes (condition-depth, condition-leaf,
    // axis-invalid…) the same way the direct write path does — the params
    // the canonical zod refinements carry — then fall back to the
    // path-final vocabulary for the registry-grammar failures.
    let code = zodIssuesToStudio([i])[0]?.code ?? "bad-value-type";
    if (code === "bad-value-type") {
      if (last === "icon") code = "icon-unknown";
      if (last === "routeId") code = "unknown-route";
      if (last === "componentId") code = "unknown-component";
      if (last === "requiredPermission") code = "permission-unknown";
      if (last === "requiredModule") code = "module-unknown";
    }
    return issue(path, code, i.message);
  });
}

// Reference-typed values (file/image/employee-ref/department-ref/
// location-ref) are tenant-local row ids — the same non-portable class as
// a theme's logoFileObjectId. A default carrying one is meaningless on the
// destination tenant and would import as a dangling reference, so export
// strips it (the field itself still round-trips; the default simply
// reverts to unset on the target, where an admin can re-pick a local row).
const TENANT_LOCAL_REFERENCE_TYPES = new Set([
  "file",
  "image",
  "employee-ref",
  "department-ref",
  "location-ref",
]);

function stripTenantLocalDefault<T>(value: T): T {
  if (!isObject(value) || !("default" in value)) return value;
  const clone = { ...value } as Record<string, unknown>;
  delete clone["default"];
  return clone as T;
}

function validationIssuesFrom(
  error: unknown,
): StudioValidationIssue[] | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const response = error.getResponse();
  if (!isObject(response) || response["code"] !== "VALIDATION_FAILED") {
    return undefined;
  }
  const details = response["details"];
  if (!Array.isArray(details)) return [];
  return details.filter(isObject).map((detail) => ({
    path: String(detail["path"] ?? ""),
    code: String(detail["code"] ?? "bad-value-type"),
    message: String(detail["message"] ?? "invalid value"),
  }));
}

function importInvalid(details: StudioValidationIssue[]): never {
  throw new HttpException(
    {
      code: "STUDIO_IMPORT_INVALID",
      message: "Studio import bundle is malformed",
      details,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

function expectString(
  obj: JsonObject,
  key: string,
  path: string,
  errors: StudioValidationIssue[],
  opts: { nullable?: boolean; optional?: boolean } = {},
): string | null | undefined {
  const value = obj[key];
  if (value === undefined && opts.optional) return undefined;
  if (value === null && opts.nullable) return null;
  if (typeof value !== "string") {
    errors.push(issue(path, "bad-value-type", `${key} must be a string`));
    return undefined;
  }
  return value;
}

@Injectable()
export class StudioDefinitionsService {
  constructor(
    @Inject(StudioRepository) private readonly repo: StudioRepository,
    @Inject(StudioFormsService) private readonly forms: StudioFormsService,
    @Inject(StudioMenusService) private readonly menus: StudioMenusService,
    @Inject(AuditWriter) private readonly auditWriter: AuditWriter,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(WorkflowAdminService)
    private readonly workflows: WorkflowAdminService,
    @Inject(ReportAdminService)
    private readonly reports: ReportAdminService,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  private async audit(
    tx: BusinessTx,
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
    entry: Pick<
      AuditEntryInput,
      | "action"
      | "entityType"
      | "entityId"
      | "changedFields"
      | "previousValues"
      | "newValues"
    >,
  ) {
    await this.auditWriter.append(tx, this.tenantId(), {
      ...entry,
      actorId: actor.userId,
      actorType: "user",
      ...(meta.ip === undefined ? {} : { ip: meta.ip }),
      ...(meta.userAgent === undefined ? {} : { userAgent: meta.userAgent }),
      ...(meta.requestId === undefined ? {} : { requestId: meta.requestId }),
    });
  }

  async export(
    kinds: readonly DefKind[],
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
  ) {
    // Workflow rows ride the shared portable envelope, but they do not
    // inherit studio authority. The two §9 postures stay disjoint: exporting
    // workflow configuration through this generic bundle endpoint requires
    // the workflow read key in addition to the controller's studio:read.
    if (kinds.includes("workflow") && !actor.permissions.has("workflow:read")) {
      throw permissionDenied(["workflow:read"]);
    }
    if (kinds.includes("report") && !actor.permissions.has("report:read")) {
      throw permissionDenied(["report:read"]);
    }
    return this.repo.withTx(async (tx) => {
      const defs: JsonObject[] = [];
      const customRows = await this.repo.listCustomFieldDefinitions(tx);
      const customById = new Map(customRows.map((row) => [row.id, row]));

      if (kinds.includes("field")) {
        // Inactive atoms export too: a published form may still bind a
        // deactivated field, and the bundle must be self-consistent —
        // every binding key needs its atom present or the import can
        // never validate on the target tenant.
        for (const row of customRows) {
          defs.push({
            kind: "field",
            key: row.key,
            version: 1,
            schemaVersion: row.schemaVersion,
            publishedAt: row.createdAt.toISOString(),
            content: {
              target: row.target,
              type: row.type,
              label: row.label,
              helpText: row.helpText,
              fieldGroup: row.fieldGroup,
              config: TENANT_LOCAL_REFERENCE_TYPES.has(row.type)
                ? stripTenantLocalDefault(row.config)
                : row.config,
              active: row.active,
            },
          });
        }
      }

      if (kinds.includes("form")) {
        for (const definition of await this.repo.listPublishedFormDefinitions(
          tx,
        )) {
          const sections = await this.repo.listFormSections(tx, definition.id);
          const fields = await this.repo.listFormFieldsBySectionIds(
            tx,
            sections.map((section) => section.id),
          );
          defs.push({
            kind: "form",
            key: definition.key,
            version: definition.version,
            schemaVersion: definition.schemaVersion,
            publishedAt: definition.publishedAt?.toISOString() ?? null,
            content: {
              sections: sections.map((section) => ({
                key: section.key,
                title: section.title,
                position: section.position,
                collapsible: section.collapsible,
                visibility: section.visibility ?? undefined,
                fields: fields
                  .filter((field) => field.formSectionId === section.id)
                  .map((field) => ({
                    key: field.key,
                    position: field.position,
                    bindingKind: field.bindingKind,
                    bindingRef:
                      field.bindingKind === "custom"
                        ? ((field.customFieldDefinitionId
                            ? customById.get(field.customFieldDefinitionId)?.key
                            : undefined) ?? field.bindingRef)
                        : field.bindingRef,
                    overrides:
                      field.overrides !== null &&
                      field.bindingKind === "custom" &&
                      TENANT_LOCAL_REFERENCE_TYPES.has(
                        customById.get(field.customFieldDefinitionId ?? "")
                          ?.type ?? "",
                      )
                        ? stripTenantLocalDefault(field.overrides)
                        : (field.overrides ?? undefined),
                  })),
              })),
            },
          });
        }
      }

      if (kinds.includes("menu")) {
        for (const definition of await this.repo.listPublishedMenuDefinitions(
          tx,
        )) {
          const items = await this.repo.listMenuItems(tx, definition.id);
          const byId = new Map(items.map((item) => [item.id, item]));
          defs.push({
            kind: "menu",
            key: definition.key,
            name: definition.name,
            version: definition.version,
            schemaVersion: definition.schemaVersion,
            publishedAt: definition.publishedAt?.toISOString() ?? null,
            content: {
              items: items.map((item) => ({
                key: item.key,
                label: item.label,
                icon: item.icon,
                position: item.position,
                parentKey: item.parentItemId
                  ? byId.get(item.parentItemId)?.key
                  : null,
                routeId: item.routeId,
                badge: item.badge ?? undefined,
                requiredPermission: item.requiredPermission,
                requiredModule: item.requiredModule,
              })),
            },
          });
        }
      }

      if (kinds.includes("dashboard")) {
        for (const definition of await this.repo.listPublishedDashboardDefinitions(
          tx,
        )) {
          defs.push({
            kind: "dashboard",
            key: definition.key,
            version: definition.version,
            schemaVersion: definition.schemaVersion,
            publishedAt: definition.publishedAt?.toISOString() ?? null,
            content: {
              widgets: (
                await this.repo.listDashboardWidgets(tx, definition.id)
              ).map((widget) => ({
                key: widget.key,
                componentId: widget.componentId,
                position: widget.position,
                title: widget.title,
                dataConfig: widget.dataConfig ?? undefined,
                requiredPermission: widget.requiredPermission,
                requiredModule: widget.requiredModule,
              })),
            },
          });
        }
      }

      if (kinds.includes("theme")) {
        for (const definition of await this.repo.listPublishedThemeDefinitions(
          tx,
        )) {
          const tokens: Record<string, string> = {};
          for (const token of await this.repo.listThemeTokens(
            tx,
            definition.id,
          )) {
            if (token.token !== "logoFileObjectId")
              tokens[token.token] = token.value;
          }
          defs.push({
            kind: "theme",
            key: definition.key,
            version: definition.version,
            schemaVersion: definition.schemaVersion,
            publishedAt: definition.publishedAt?.toISOString() ?? null,
            content: {
              scheme: definition.scheme,
              modeDefault: definition.modeDefault,
              tokens,
            },
          });
        }
      }

      if (kinds.includes("workflow")) {
        defs.push(...(await this.workflows.exportEntries(tx)));
      }

      if (kinds.includes("report")) {
        defs.push(...(await this.reports.exportEntries(tx)));
      }

      const bundle = {
        formatVersion: 1,
        exportedAt: new Date().toISOString(),
        tenantId: this.tenantId(),
        defs,
      };
      // §13 — a definitions export is a config-data egress event and audits
      // once per export (never per def — the row count rides the payload).
      await this.audit(tx, actor, meta, {
        action: "studio.definitions.exported",
        entityType: "studioDefinition",
        changedFields: ["kinds"],
        previousValues: {},
        newValues: { kinds: [...kinds], count: defs.length },
      });
      return bundle;
    });
  }

  async import(
    body: unknown,
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
    idempotencyKey?: string,
  ): Promise<ImportReport> {
    if (!isObject(body)) {
      importInvalid([
        issue("body", "bad-value-type", "import body must be an object"),
      ]);
    }
    const mode = body["mode"];
    if (mode !== "dry-run" && mode !== "apply") {
      importInvalid([
        issue("mode", "bad-value-type", "mode must be dry-run or apply"),
      ]);
    }
    const bundle = body["bundle"];
    if (!isObject(bundle)) {
      importInvalid([
        issue("bundle", "bad-value-type", "bundle must be an object"),
      ]);
    }
    if (bundle["formatVersion"] !== 1) {
      importInvalid([
        issue(
          "bundle.formatVersion",
          "bad-value-type",
          "formatVersion must be the supported value 1",
        ),
      ]);
    }
    const shapeIssues: StudioValidationIssue[] = [];
    const bundleKeys = new Set(Object.keys(bundle));
    for (const key of ["formatVersion", "exportedAt", "tenantId", "defs"]) {
      if (!bundleKeys.has(key)) {
        shapeIssues.push(
          issue(`bundle.${key}`, "bad-value-type", `${key} is required`),
        );
      }
    }
    for (const key of bundleKeys) {
      if (!["formatVersion", "exportedAt", "tenantId", "defs"].includes(key)) {
        shapeIssues.push(
          issue(`bundle.${key}`, "bad-value-type", "unknown bundle field"),
        );
      }
    }
    if (typeof bundle["exportedAt"] !== "string") {
      shapeIssues.push(
        issue(
          "bundle.exportedAt",
          "bad-value-type",
          "exportedAt must be an ISO timestamp string",
        ),
      );
    }
    if (typeof bundle["tenantId"] !== "string") {
      shapeIssues.push(
        issue(
          "bundle.tenantId",
          "bad-value-type",
          "tenantId must be the exporting tenant id string",
        ),
      );
    }
    if (!Array.isArray(bundle["defs"])) {
      shapeIssues.push(
        issue("bundle.defs", "bad-value-type", "defs must be an array"),
      );
    }
    if (shapeIssues.length > 0) importInvalid(shapeIssues);
    const defs = bundle["defs"] as unknown[];
    // A bundle containing workflow entries is a workflow write even when it
    // arrives through the studio bundle route. Validate the envelope shape
    // first, then require the domain key before any mutation/receipt work.
    if (
      defs.some((entry) => isObject(entry) && entry["kind"] === "workflow") &&
      !actor.permissions.has("workflow:write")
    ) {
      throw permissionDenied(["workflow:write"]);
    }
    if (
      defs.some((entry) => isObject(entry) && entry["kind"] === "report") &&
      !actor.permissions.has("report:write")
    ) {
      throw permissionDenied(["report:write"]);
    }

    if (mode === "dry-run") {
      try {
        await this.repo.withTx(async (tx) => {
          const report = await this.executeImport(
            tx,
            defs,
            mode,
            actor,
            meta,
            false,
          );
          throw { marker: DRY_RUN_ROLLBACK, report } satisfies DryRunRollback;
        });
      } catch (error) {
        if (
          isObject(error) &&
          error["marker"] === DRY_RUN_ROLLBACK &&
          isObject(error["report"])
        ) {
          return error["report"] as unknown as ImportReport;
        }
        throw error;
      }
      throw new Error("dry-run import rollback did not return a report");
    }

    const fp = fingerprint(mode, bundle);
    return this.repo.withTx(async (tx) => {
      if (idempotencyKey !== undefined) {
        await this.repo.lockStudioImportNames(tx, [
          `import-key:${idempotencyKey}`,
        ]);
        const existing = await this.repo.findStudioImportOperation(
          tx,
          idempotencyKey,
        );
        if (existing !== undefined) {
          if (existing.idempotencyFingerprint !== fp) {
            throw studioIdempotencyConflict();
          }
          return existing.result as ImportReport;
        }
      }
      const report = await this.executeImport(
        tx,
        defs,
        mode,
        actor,
        meta,
        true,
      );
      if (idempotencyKey !== undefined) {
        await this.repo.insertStudioImportOperation(tx, {
          idempotencyKey,
          idempotencyFingerprint: fp,
          result: report,
          createdBy: actor.userId,
        });
      }
      return report;
    });
  }

  private async executeImport(
    tx: BusinessTx,
    defs: unknown[],
    mode: "dry-run" | "apply",
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
    audit: boolean,
  ): Promise<ImportReport> {
    const lockNames: string[] = [];
    for (const raw of defs) {
      if (
        isObject(raw) &&
        typeof raw["kind"] === "string" &&
        typeof raw["key"] === "string"
      ) {
        lockNames.push(`def:${String(raw["kind"])}:${String(raw["key"])}`);
        if (raw["kind"] === "menu" && typeof raw["name"] === "string")
          lockNames.push(`menu-name:${menuNameKey(raw["name"])}`);
      }
    }
    await this.repo.lockStudioImportNames(tx, lockNames);

    const reports: ImportDefReport[] = [];
    const seen = new Set<string>();
    const order = defs
      .map((_, index) => index)
      .sort((left, right) => {
        const kindOf = (index: number): string => {
          const raw = defs[index];
          return isObject(raw) && typeof raw["kind"] === "string"
            ? raw["kind"]
            : "";
        };
        const rank = (index: number): number =>
          kindOf(index) === "field" ? 0 : 1;
        return rank(left) - rank(right) || left - right;
      });
    for (const index of order) {
      const raw = defs[index];
      const base = `bundle.defs.${index}`;
      const parsed = this.parseEntry(raw, base);
      if ("errors" in parsed) {
        reports[index] = parsed.report;
        continue;
      }
      const identity = `${parsed.entry.kind}:${parsed.entry.key}`;
      if (seen.has(identity)) {
        reports[index] = {
          kind: parsed.entry.kind,
          key: parsed.entry.key,
          action: parsed.entry.kind === "field" ? "merge" : "create-draft",
          migrated: false,
          errors: [
            issue(
              `${base}.key`,
              "bad-value-type",
              "duplicate definition key in bundle",
            ),
          ],
          applied: false,
        };
        continue;
      }
      seen.add(identity);
      const applied = await this.applyEntry(
        tx,
        parsed.entry,
        base,
        actor,
        meta,
        audit,
      );
      reports[index] =
        mode === "dry-run" ? { ...applied, applied: false } : applied;
    }
    return { mode, defs: defs.map((_, index) => reports[index]!) };
  }

  private parseEntry(
    raw: unknown,
    base: string,
  ):
    | {
        entry: {
          kind: DefKind;
          key: string;
          version: number;
          schemaVersion: number;
          name?: string | undefined;
          description?: string | null | undefined;
          expectedRowversion?: number | undefined;
          content: unknown;
        };
      }
    | { errors: true; report: ImportDefReport } {
    const errors: StudioValidationIssue[] = [];
    const rawObj = isObject(raw) ? raw : {};
    if (!isObject(raw))
      errors.push(
        issue(base, "bad-value-type", "definition entry must be an object"),
      );
    const kindValue = rawObj["kind"];
    const keyValue = rawObj["key"];
    const versionValue = rawObj["version"];
    const schemaValue = rawObj["schemaVersion"];
    const kind =
      typeof kindValue === "string" && KINDS.includes(kindValue as DefKind)
        ? (kindValue as DefKind)
        : undefined;
    if (kind === undefined)
      errors.push(
        issue(`${base}.kind`, "bad-value-type", "unknown definition kind"),
      );
    const keyGrammarValid =
      typeof keyValue === "string" &&
      (kind === "field"
        ? /^[a-z][a-z0-9_]{0,63}$/.test(keyValue)
        : definitionKeySchema.safeParse(keyValue).success);
    if (!keyGrammarValid) {
      errors.push(
        issue(
          `${base}.key`,
          "bad-value-type",
          kind === "field"
            ? "field keys must use the custom-field key grammar"
            : "key must use the definition-key grammar",
        ),
      );
    }
    /* Form/dashboard composite keys are CLOSED target registries. Menu keys
     * are instead server-minted chain slugs: arbitrary valid slugs may
     * round-trip through a bundle, while 'main-nav' remains only the
     * resolve-target constant. Theme keys stay free-form (themes are named
     * entities); field atoms keep the underscore grammar. */
    const closedTargets =
      kind === "form"
        ? FORM_TARGETS
        : kind === "dashboard"
          ? DASHBOARD_TARGETS
          : undefined;
    if (
      keyGrammarValid &&
      closedTargets !== undefined &&
      !(closedTargets as readonly string[]).includes(keyValue as string)
    ) {
      errors.push(
        issue(
          `${base}.key`,
          "bad-value-type",
          `key must be a ${kind} target registry member — composite definition keys are closed`,
        ),
      );
    }
    if (!Number.isInteger(versionValue) || (versionValue as number) <= 0) {
      errors.push(
        issue(
          `${base}.version`,
          "bad-value-type",
          "version must be a positive integer",
        ),
      );
    }
    if (!Number.isInteger(schemaValue) || (schemaValue as number) < 0) {
      errors.push(
        issue(
          `${base}.schemaVersion`,
          "bad-value-type",
          "schemaVersion must be a non-negative integer",
        ),
      );
    }
    if (!isObject(rawObj["content"])) {
      errors.push(
        issue(`${base}.content`, "bad-value-type", "content must be an object"),
      );
    }
    // Report entries carry name/description as entry-level metadata (they
    // are row columns, never payload grammar) — validated and preserved by
    // the SAME parser the dedicated report import endpoint uses, so a
    // studio bundle round-trip no longer drops them onto key-as-name/null.
    const metadata =
      kind === "report" ? parseReportEntryMetadata(rawObj, base) : undefined;
    if (metadata !== undefined) errors.push(...metadata.issues);
    let menuName: string | undefined;
    if (kind === "menu" && rawObj["name"] !== undefined) {
      if (
        typeof rawObj["name"] !== "string" ||
        rawObj["name"].trim().length < 1 ||
        rawObj["name"].trim().length > 200
      ) {
        errors.push(
          issue(
            `${base}.name`,
            "bad-value-type",
            "menu name must be a non-empty trimmed string of at most 200 characters",
          ),
        );
      } else {
        menuName = rawObj["name"].trim();
      }
    }
    /* `02` §10.1 — a menu entry may carry the landing row's token (the
     * menus surface's import-apply precondition); optional per-surface
     * rollout, so portable bundles without it import unchanged. */
    let expectedRowversion: number | undefined;
    if (kind === "menu" && rawObj["expectedRowversion"] !== undefined) {
      const value = rawObj["expectedRowversion"];
      if (!Number.isInteger(value) || (value as number) <= 0) {
        errors.push(
          issue(
            `${base}.expectedRowversion`,
            "bad-value-type",
            "expectedRowversion must be a positive integer",
          ),
        );
      } else {
        expectedRowversion = value as number;
      }
    }
    const fallbackKind = kind ?? "form";
    const fallbackKey = typeof keyValue === "string" ? keyValue : "<invalid>";
    if (errors.length > 0) {
      return {
        errors: true,
        report: {
          kind: fallbackKind,
          key: fallbackKey,
          action: fallbackKind === "field" ? "merge" : "create-draft",
          migrated: false,
          errors,
          applied: false,
        },
      };
    }
    return {
      entry: {
        kind: kind as DefKind,
        key: keyValue as string,
        version: versionValue as number,
        schemaVersion: schemaValue as number,
        name: metadata?.name ?? menuName,
        description: metadata?.description,
        expectedRowversion,
        content: rawObj["content"],
      },
    };
  }

  private async applyEntry(
    tx: BusinessTx,
    entry: {
      kind: DefKind;
      key: string;
      version: number;
      schemaVersion: number;
      name?: string | undefined;
      description?: string | null | undefined;
      expectedRowversion?: number | undefined;
      content: unknown;
    },
    base: string,
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
    audit: boolean,
  ): Promise<ImportDefReport> {
    const current = SCHEMA_VERSIONS[entry.kind];
    let content = entry.content;
    const migrated = entry.schemaVersion < current;
    try {
      content = migrateDef(entry.kind, content, entry.schemaVersion);
      if (isObject(content) && "schemaVersion" in content) {
        const portable = { ...content };
        delete portable["schemaVersion"];
        content = portable;
      }
    } catch (error) {
      const code = isObject(error) ? error["code"] : undefined;
      const message =
        error instanceof Error ? error.message : "unsupported schema version";
      return {
        kind: entry.kind,
        key: entry.key,
        action: entry.kind === "field" ? "merge" : "create-draft",
        migrated: false,
        errors: [
          issue(
            `${base}.schemaVersion`,
            String(code ?? "SCHEMA_VERSION_UNSUPPORTED"),
            message,
          ),
        ],
        applied: false,
      };
    }

    if (entry.kind === "field") {
      return this.applyField(
        tx,
        entry,
        content,
        base,
        actor,
        meta,
        audit,
        migrated,
      );
    }
    if (entry.kind === "form") {
      return this.applyForm(
        tx,
        entry,
        content,
        base,
        actor,
        meta,
        audit,
        migrated,
      );
    }
    if (entry.kind === "menu") {
      return this.applyMenu(
        tx,
        entry,
        content,
        base,
        actor,
        meta,
        audit,
        migrated,
      );
    }
    if (entry.kind === "dashboard") {
      return this.applyDashboard(
        tx,
        entry,
        content,
        base,
        actor,
        meta,
        audit,
        migrated,
      );
    }
    if (entry.kind === "workflow") {
      return (await this.workflows.importEntry(
        tx,
        entry,
        base,
        actor,
        meta,
        audit,
      )) as ImportDefReport;
    }
    if (entry.kind === "report") {
      return (await this.reports.importEntry(
        tx,
        entry,
        base,
        actor,
        meta,
        audit,
      )) as ImportDefReport;
    }
    return this.applyTheme(
      tx,
      entry,
      content,
      base,
      actor,
      meta,
      audit,
      migrated,
    );
  }

  private fieldContent(
    raw: unknown,
    base: string,
    key: string,
  ): {
    value?: CustomFieldDefinition;
    errors: StudioValidationIssue[];
  } {
    const errors: StudioValidationIssue[] = [];
    if (!isObject(raw)) {
      errors.push(
        issue(base, "bad-value-type", "field content must be an object"),
      );
      return { errors };
    }
    /* Grammar-equivalence is structural, not copied: the portable content is
     * hydrated into the canonical row shape with synthesized identity and
     * validated by the same customFieldDefinitionSchema the write path runs —
     * label/helpText bounds, the closed fieldGroup enum, and the per-type
     * config grammar cannot diverge here. Identity fields are synthesized
     * AFTER the spread, so a bundle cannot smuggle row identity in; unknown
     * keys survive the spread and fail the strict object — the same
     * write-strict posture the DTOs enforce. */
    const now = new Date().toISOString();
    const hydrated = {
      ...raw,
      tenantId: HYDRATION_TENANT_ID,
      id: randomUUID(),
      key,
      helpText: raw["helpText"] ?? null,
      fieldGroup: raw["fieldGroup"] ?? null,
      config: raw["config"] ?? {},
      active: raw["active"] ?? true,
      schemaVersion: SCHEMA_VERSIONS.field,
      createdAt: now,
      updatedAt: now,
    };
    const parsed = customFieldDefinitionSchema.safeParse(hydrated);
    if (!parsed.success) return { errors: zodIssues(parsed.error, base) };
    return { errors, value: parsed.data };
  }

  private async applyField(
    tx: BusinessTx,
    entry: { kind: DefKind; key: string },
    raw: unknown,
    base: string,
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
    audit: boolean,
    migrated: boolean,
  ): Promise<ImportDefReport> {
    const parsed = this.fieldContent(raw, `${base}.content`, entry.key);
    if (parsed.errors.length > 0 || parsed.value === undefined) {
      return {
        kind: "field",
        key: entry.key,
        action: "merge",
        migrated,
        errors: parsed.errors,
        applied: false,
      };
    }
    const value = parsed.value;
    const existing = await this.repo.findCustomFieldDefinitionByKey(
      tx,
      value.target,
      entry.key,
    );
    if (existing !== undefined) {
      const same =
        existing.type === value.type &&
        existing.label === value.label &&
        (existing.helpText ?? null) === (value.helpText ?? null) &&
        (existing.fieldGroup ?? null) === (value.fieldGroup ?? null) &&
        stable(existing.config) === stable(value.config ?? {}) &&
        existing.active === value.active;
      if (!same) {
        return {
          kind: "field",
          key: entry.key,
          action: "merge",
          migrated,
          errors: [
            issue(
              `${base}.key`,
              "STUDIO_FIELD_KEY_IN_USE",
              "a colliding live custom-field key is tenant state and is never overwritten by import",
            ),
          ],
          applied: false,
        };
      }
      return {
        kind: "field",
        key: entry.key,
        action: "merge",
        migrated,
        errors: [],
        applied: false,
      };
    }
    const inserted = await this.repo.insertCustomFieldDefinition(tx, {
      key: entry.key,
      target: value.target,
      type: value.type,
      label: value.label,
      helpText: value.helpText ?? null,
      fieldGroup: value.fieldGroup ?? null,
      config: value.config ?? {},
      active: value.active ?? true,
      schemaVersion: SCHEMA_VERSIONS.field,
      createdBy: actor.userId,
    });
    if (audit) {
      await this.audit(tx, actor, meta, {
        action: "studio.definitions.imported",
        entityType: "customFieldDefinition",
        entityId: inserted.id,
        changedFields: ["key", "target", "type", "label", "config"],
        previousValues: {},
        newValues: { key: entry.key, target: value.target, type: value.type },
      });
    }
    return {
      kind: "field",
      key: entry.key,
      action: "create",
      migrated,
      errors: [],
      applied: true,
    };
  }

  private async applyForm(
    tx: BusinessTx,
    entry: { key: string },
    raw: unknown,
    base: string,
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
    audit: boolean,
    migrated: boolean,
  ): Promise<ImportDefReport> {
    const parsed = patchFormBody.safeParse(raw);
    let errors: StudioValidationIssue[] = [];
    let prepared:
      | Awaited<ReturnType<StudioFormsService["prepareValidatedTreeInTx"]>>
      | undefined;
    if (!parsed.success) {
      errors = zodIssues(parsed.error, `${base}.content`);
    } else {
      try {
        prepared = await this.forms.prepareValidatedTreeInTx(
          tx,
          entry.key,
          parsed.data as PatchFormBody,
          actor,
        );
      } catch (error) {
        const validation = validationIssuesFrom(error);
        if (validation === undefined) throw error;
        errors = validation.map((i) => ({
          ...i,
          path: `${base}.content.${i.path}`,
        }));
      }
    }
    const versions = await this.repo.listFormDefinitionsByKey(
      tx,
      entry.key,
      true,
    );
    const draft = selectImportDraft(versions);
    const action = draft === undefined ? "create-draft" : "replace-draft";
    if (errors.length > 0 || prepared === undefined) {
      return {
        kind: "form",
        key: entry.key,
        action,
        migrated,
        errors,
        applied: false,
      };
    }
    if (draft !== undefined && draft.purgedAt !== null) {
      return frozenDraftReport("form", entry.key, action, migrated, base);
    }
    /* Replacement is a content edit, never a physical delete (spec 03 §10 —
     * hard delete is the only physical-removal path and it is gated). The
     * parent row survives with its id, version, and visibility state; the
     * dependent child tree is replaced in place, exactly like the write
     * path's patch. Archived drafts take the edit (visibility is orthogonal
     * to the version machine); purged drafts are frozen and rejected above. */
    let definitionId: string;
    let version: number;
    if (draft !== undefined) {
      await this.repo.updateFormDefinition(tx, draft.id, {
        updatedBy: actor.userId,
        schemaVersion: SCHEMA_VERSIONS.form,
      });
      await this.repo.deleteFormSectionsForDefinition(tx, draft.id);
      definitionId = draft.id;
      version = draft.version;
    } else {
      version = Math.max(0, ...versions.map((row) => row.version)) + 1;
      const definition = await this.repo.insertFormDefinition(tx, {
        key: entry.key,
        version,
        status: "draft",
        schemaVersion: SCHEMA_VERSIONS.form,
        createdBy: actor.userId,
      });
      definitionId = definition.id;
    }
    for (const section of prepared.sections) {
      await this.repo.insertFormSection(tx, {
        id: section.id,
        formDefinitionId: definitionId,
        key: section.key,
        title: section.title,
        position: section.position,
        collapsible: section.collapsible,
        visibility: section.visibility,
        schemaVersion: SCHEMA_VERSIONS.form,
        createdBy: actor.userId,
      });
    }
    for (const field of prepared.fields) {
      await this.repo.insertFormField(tx, {
        id: field.id,
        formSectionId: field.formSectionId,
        key: field.key,
        position: field.position,
        bindingKind: field.bindingKind,
        bindingRef: field.bindingRef,
        customFieldDefinitionId: field.customFieldDefinitionId,
        overrides: field.overrides,
        schemaVersion: SCHEMA_VERSIONS.form,
        createdBy: actor.userId,
      });
    }
    if (audit) {
      await this.audit(tx, actor, meta, {
        action: "studio.definitions.imported",
        entityType: "formDefinition",
        entityId: definitionId,
        changedFields: ["key", "version", "status"],
        previousValues:
          draft === undefined ? {} : { draftVersion: draft.version },
        newValues: { key: entry.key, version, status: "draft" },
      });
    }
    return {
      kind: "form",
      key: entry.key,
      action,
      migrated,
      errors: [],
      applied: true,
      version,
    };
  }

  private menuContent(
    raw: unknown,
    base: string,
    permissionKeys: readonly string[],
  ) {
    const errors: StudioValidationIssue[] = [];
    const obj = isObject(raw) ? raw : {};
    if (!Array.isArray(obj["items"])) {
      errors.push(
        issue(`${base}.items`, "bad-value-type", "items must be an array"),
      );
      return { errors };
    }
    /* Grammar-equivalence is structural: every item is hydrated into the
     * canonical menuItemSchema row shape (scalar bounds, icon/route/module
     * enums, badge grammar) and cross-item semantics (duplicates, parent
     * resolution, cycles, depth, installed permissions) run through the
     * canonical validateMenuDefinition — no parallel hand-rolled grammar
     * exists to diverge. `parentKey` is the portable key reference; it is
     * resolved to the synthesized per-key id BEFORE hydration, and an
     * unresolvable reference becomes a dangling id the canonical validator
     * reports as unknown-parent. The synthesized ids are also the inserted
     * row ids, so parent linkage is correct by construction. */
    const rawItems = obj["items"] as unknown[];
    const now = new Date().toISOString();
    const definitionId = randomUUID();
    const keyIds = new Map<string, string>();
    for (const rawItem of rawItems) {
      if (
        isObject(rawItem) &&
        typeof rawItem["key"] === "string" &&
        !keyIds.has(rawItem["key"])
      ) {
        keyIds.set(rawItem["key"], randomUUID());
      }
    }
    /* Import must apply the same display-only merge normalization as the
     * builder write path. In particular, an omitted route/gate on a builtin
     * override means "inherit the code-owned value", so the persisted rows
     * are canonical for both surfaces; an explicit conflicting value is a
     * per-item validation error instead of a publish-time surprise. Only
     * key-grammar-valid object rows participate — malformed rows are reported
     * by the canonical grammar below without duplicate merge noise. */
    const mergeCandidates: Array<{
      index: number;
      item: Record<string, unknown> & { key: string };
    }> = [];
    for (const [index, rawItem] of rawItems.entries()) {
      if (
        isObject(rawItem) &&
        typeof rawItem["key"] === "string" &&
        /^[a-z][a-z0-9-]{0,63}$/.test(rawItem["key"])
      ) {
        mergeCandidates.push({
          index,
          item: { ...rawItem, key: rawItem["key"] },
        });
      }
    }
    const normalizedMerge = normalizeMenuMergeItems(
      mergeCandidates.map((candidate) => candidate.item),
      (normalizedIndex) =>
        `${base}.items.${mergeCandidates[normalizedIndex]?.index ?? normalizedIndex}`,
    );
    errors.push(...normalizedMerge.issues);
    const normalizedByIndex = new Map<number, unknown>();
    for (const [normalizedIndex, candidate] of mergeCandidates.entries()) {
      normalizedByIndex.set(
        candidate.index,
        normalizedMerge.items[normalizedIndex],
      );
    }
    const items: MenuItem[] = [];
    const flaggedPaths = new Set<string>();
    for (const [index, rawItem] of rawItems.entries()) {
      const path = `${base}.items.${index}`;
      if (!isObject(rawItem)) {
        errors.push(issue(path, "bad-value-type", "item must be an object"));
        continue;
      }
      const parentKey = rawItem["parentKey"];
      if (
        parentKey !== undefined &&
        parentKey !== null &&
        typeof parentKey !== "string"
      ) {
        errors.push(
          issue(
            `${path}.parentKey`,
            "bad-value-type",
            "parentKey must name an item key in the same menu",
          ),
        );
      }
      const normalizedItem = normalizedByIndex.get(index);
      const rest = {
        ...(isObject(normalizedItem) ? normalizedItem : rawItem),
      };
      delete rest["parentKey"];
      /* icon is the one portable field whose row column is nullable while
       * the canonical grammar is optional-not-nullable — null and absent
       * carry the same meaning (no icon), so null normalizes to absent
       * rather than failing the enum. */
      if (rest["icon"] === null) delete rest["icon"];
      const parentItemId =
        typeof parentKey === "string"
          ? (keyIds.get(parentKey) ?? randomUUID())
          : null;
      const key = rawItem["key"];
      const hydrated = {
        ...rest,
        tenantId: HYDRATION_TENANT_ID,
        id: keyIds.get(key as string) ?? randomUUID(),
        menuDefinitionId: definitionId,
        parentItemId,
        schemaVersion: SCHEMA_VERSIONS.menu,
        createdAt: now,
        updatedAt: now,
      };
      const parsed = menuItemSchema.safeParse(hydrated);
      if (!parsed.success) {
        const zod = zodIssues(parsed.error, path);
        for (const zodIssue of zod) flaggedPaths.add(zodIssue.path);
        errors.push(...zod);
        continue;
      }
      if (
        parsed.data.routeId == null &&
        !ROUTELESS_BUILTIN_MENU_KEYS.has(parsed.data.key)
      ) {
        errors.push(
          issue(
            `${path}.routeId`,
            "bad-value-type",
            "routeId may be null only on a display override of a route-less builtin item",
          ),
        );
      } else {
        items.push(parsed.data);
      }
    }
    /* Installed-permission membership is runtime tenant state, not static
     * grammar — it runs as an indexed overlay on the RAW item so an invalid
     * sibling field (which excludes the item from cross-validation) can
     * never mask it. Paths already zod-flagged (a format-invalid key) are
     * skipped, keeping the report free of duplicates. */
    for (const [index, rawItem] of rawItems.entries()) {
      if (!isObject(rawItem)) continue;
      const permission = rawItem["requiredPermission"];
      const path = `${base}.items.${index}.requiredPermission`;
      if (
        typeof permission === "string" &&
        !permissionKeys.includes(permission) &&
        !flaggedPaths.has(path)
      ) {
        errors.push(
          issue(path, "permission-unknown", "permission key is not installed"),
        );
      }
    }
    if (items.length > 0) {
      const cross = validateMenuDefinition({
        definition: { id: definitionId } as MenuDefinition,
        items,
      });
      for (const crossIssue of cross) {
        errors.push(
          issue(
            [base, ...crossIssue.path.map(String)].join("."),
            crossIssue.code,
            crossIssue.message,
          ),
        );
      }
    }
    return { errors, value: { items } };
  }

  private async applyMenu(
    tx: BusinessTx,
    entry: {
      key: string;
      name?: string | undefined;
      expectedRowversion?: number | undefined;
    },
    raw: unknown,
    base: string,
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
    audit: boolean,
    migrated: boolean,
  ): Promise<ImportDefReport> {
    const permissions = await this.repo.listPermissionKeys(tx);
    const parsed = this.menuContent(raw, `${base}.content`, permissions);
    const rows = await this.repo.listMenuDefinitionsByKey(tx, entry.key, true);
    const canonical = rows.find((row) => !row.isWorkspace);
    const action = canonical === undefined ? "create-draft" : "replace-draft";
    const chainName = entry.name ?? "Main navigation";
    if (parsed.errors.length > 0 || parsed.value === undefined) {
      return {
        kind: "menu",
        key: entry.key,
        action,
        migrated,
        errors: parsed.errors,
        applied: false,
      };
    }
    /* §7.1's uniqueness domain: the folded name across every
     * non-hard-deleted canonical row. Importing under another artifact's
     * name is a per-def repairable error, never a bundle rejection. */
    if (
      menuNameTaken(
        await this.repo.listMenuDefinitions(tx),
        chainName,
        entry.key,
      )
    ) {
      return {
        kind: "menu",
        key: entry.key,
        action,
        migrated,
        errors: [
          issue(
            `${base}.name`,
            "name-in-use",
            "menu name is already held by another menu artifact in this tenant",
          ),
        ],
        applied: false,
      };
    }
    if (canonical !== undefined && canonical.purgedAt !== null) {
      return frozenDraftReport("menu", entry.key, action, migrated, base);
    }
    /* Convert the hydrated row form back to the portable key-referenced
     * input the artifact lifecycle consumes — the menus service revalidates
     * through the same canonical grammar, so this is representation-only. */
    const items = parsed.value.items;
    const keyById = new Map(items.map((item) => [item.id, item.key]));
    const content = {
      items: items.map((item) => ({
        key: item.key,
        label: item.label,
        icon: item.icon ?? undefined,
        position: item.position,
        parentKey:
          item.parentItemId == null
            ? null
            : (keyById.get(item.parentItemId) ?? null),
        routeId: item.routeId ?? null,
        badge: (item.badge ?? null) as never,
        requiredPermission: item.requiredPermission ?? null,
        requiredModule: item.requiredModule ?? null,
      })),
    };
    /* §8.3 + §7.5 — import routes through the artifact's lifecycle: an
     * existing workspace takes the content (owner only — a non-owner's
     * import of a locked artifact rejects the REQUEST with
     * STUDIO_ARTIFACT_LOCKED); no workspace → checked out from canonical;
     * never-published → the draft canonical updates directly. */
    const applied = await this.menus.applyImport(
      tx,
      {
        key: entry.key,
        name: chainName,
        content,
        expectedRowversion: entry.expectedRowversion,
      },
      actor,
    );
    if (audit) {
      await this.audit(tx, actor, meta, {
        action: "studio.definitions.imported",
        entityType: "menuDefinition",
        entityId: applied.definitionId,
        changedFields: ["key", "version", "status"],
        previousValues:
          canonical === undefined
            ? {}
            : { canonicalVersion: canonical.version },
        newValues: {
          key: entry.key,
          version: applied.version,
          status: "draft",
        },
      });
    }
    return {
      kind: "menu",
      key: entry.key,
      /* The report mirrors the truthful landing — a never-published
       * artifact's draft canonical ("replace-draft") vs an editing copy
       * checked out of or written into the workspace ("import-to-
       * workspace"). The pre-computed approximation only serves the
       * rejected-error paths above, where nothing landed. */
      action: applied.action,
      migrated,
      errors: [],
      applied: true,
      version: applied.version,
    };
  }

  private dashboardContent(
    raw: unknown,
    base: string,
    permissionKeys: readonly string[],
  ) {
    const errors: StudioValidationIssue[] = [];
    const obj = isObject(raw) ? raw : {};
    if (!Array.isArray(obj["widgets"])) {
      errors.push(
        issue(`${base}.widgets`, "bad-value-type", "widgets must be an array"),
      );
      return { errors };
    }
    /* Grammar-equivalence is structural: every widget is hydrated into the
     * canonical dashboardWidgetSchema row shape — key grammar, title bounds,
     * the grid-position refinement, the closed requiredModule enum, the
     * component registry membership, and the per-component propSchema
     * superRefine all come from the one grammar. Cross-widget semantics run
     * through the canonical validateDashboardDefinition. */
    const rawWidgets = obj["widgets"] as unknown[];
    const now = new Date().toISOString();
    const definitionId = randomUUID();
    const widgets: DashboardWidget[] = [];
    const flaggedPaths = new Set<string>();
    for (const [index, rawWidget] of rawWidgets.entries()) {
      const path = `${base}.widgets.${index}`;
      if (!isObject(rawWidget)) {
        errors.push(issue(path, "bad-value-type", "widget must be an object"));
        continue;
      }
      const hydrated = {
        ...rawWidget,
        tenantId: HYDRATION_TENANT_ID,
        id: randomUUID(),
        dashboardDefinitionId: definitionId,
        schemaVersion: SCHEMA_VERSIONS.dashboard,
        createdAt: now,
        updatedAt: now,
      };
      const parsed = dashboardWidgetSchema.safeParse(hydrated);
      if (!parsed.success) {
        const zod = zodIssues(parsed.error, path);
        for (const zodIssue of zod) flaggedPaths.add(zodIssue.path);
        errors.push(...zod);
        continue;
      }
      widgets.push(parsed.data);
    }
    /* Installed-permission membership is runtime tenant state, not static
     * grammar — the same indexed overlay posture as menu items. */
    for (const [index, rawWidget] of rawWidgets.entries()) {
      if (!isObject(rawWidget)) continue;
      const permission = rawWidget["requiredPermission"];
      const path = `${base}.widgets.${index}.requiredPermission`;
      if (
        typeof permission === "string" &&
        !permissionKeys.includes(permission) &&
        !flaggedPaths.has(path)
      ) {
        errors.push(
          issue(path, "permission-unknown", "permission key is not installed"),
        );
      }
    }
    if (widgets.length > 0) {
      const cross = validateDashboardDefinition({
        definition: { id: definitionId } as DashboardDefinition,
        widgets,
      });
      for (const crossIssue of cross) {
        errors.push(
          issue(
            [base, ...crossIssue.path.map(String)].join("."),
            crossIssue.code,
            crossIssue.message,
          ),
        );
      }
    }
    return { errors, value: { widgets } };
  }

  private async applyDashboard(
    tx: BusinessTx,
    entry: { key: string },
    raw: unknown,
    base: string,
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
    audit: boolean,
    migrated: boolean,
  ): Promise<ImportDefReport> {
    const parsed = this.dashboardContent(
      raw,
      `${base}.content`,
      await this.repo.listPermissionKeys(tx),
    );
    const versions = await this.repo.listDashboardDefinitionsByKey(
      tx,
      entry.key,
      true,
    );
    const draft = selectImportDraft(versions);
    const action = draft === undefined ? "create-draft" : "replace-draft";
    if (parsed.errors.length > 0 || parsed.value === undefined) {
      return {
        kind: "dashboard",
        key: entry.key,
        action,
        migrated,
        errors: parsed.errors,
        applied: false,
      };
    }
    if (draft !== undefined && draft.purgedAt !== null) {
      return frozenDraftReport("dashboard", entry.key, action, migrated, base);
    }
    /* Replacement is a content edit, never a physical delete (spec 03 §10) —
     * the parent row survives; widgets are replaced in place. */
    let definitionId: string;
    let version: number;
    if (draft !== undefined) {
      await this.repo.updateDashboardDefinition(tx, draft.id, {
        updatedBy: actor.userId,
        schemaVersion: SCHEMA_VERSIONS.dashboard,
      });
      await this.repo.deleteDashboardWidgetsForDefinition(tx, draft.id);
      definitionId = draft.id;
      version = draft.version;
    } else {
      version = Math.max(0, ...versions.map((row) => row.version)) + 1;
      const definition = await this.repo.insertDashboardDefinition(tx, {
        key: entry.key,
        version,
        status: "draft",
        schemaVersion: SCHEMA_VERSIONS.dashboard,
        createdBy: actor.userId,
      });
      definitionId = definition.id;
    }
    for (const widget of parsed.value.widgets) {
      await this.repo.insertDashboardWidget(tx, {
        dashboardDefinitionId: definitionId,
        key: widget.key,
        componentId: widget.componentId,
        position: widget.position,
        title: widget.title ?? null,
        dataConfig: widget.dataConfig ?? {},
        requiredPermission: widget.requiredPermission ?? null,
        requiredModule: widget.requiredModule ?? null,
        schemaVersion: SCHEMA_VERSIONS.dashboard,
        createdBy: actor.userId,
      });
    }
    if (audit) {
      await this.audit(tx, actor, meta, {
        action: "studio.definitions.imported",
        entityType: "dashboardDefinition",
        entityId: definitionId,
        changedFields: ["key", "version", "status"],
        previousValues:
          draft === undefined ? {} : { draftVersion: draft.version },
        newValues: { key: entry.key, version, status: "draft" },
      });
    }
    return {
      kind: "dashboard",
      key: entry.key,
      action,
      migrated,
      errors: [],
      applied: true,
      version,
    };
  }

  private themeContent(raw: unknown, base: string) {
    const errors: StudioValidationIssue[] = [];
    const obj = isObject(raw) ? raw : {};
    const scheme = expectString(obj, "scheme", `${base}.scheme`, errors);
    const modeDefault = expectString(
      obj,
      "modeDefault",
      `${base}.modeDefault`,
      errors,
    );
    if (
      scheme !== undefined &&
      !(SCHEME_NAMES as readonly string[]).includes(scheme!)
    ) {
      errors.push(
        issue(
          `${base}.scheme`,
          "scheme-unknown",
          "scheme is not in the theme colourmap",
        ),
      );
    }
    if (
      modeDefault !== undefined &&
      !["light", "dark", "system"].includes(modeDefault!)
    ) {
      errors.push(
        issue(
          `${base}.modeDefault`,
          "bad-value-type",
          "modeDefault must be light, dark, or system",
        ),
      );
    }
    const rawTokens = obj["tokens"];
    if (!isObject(rawTokens)) {
      errors.push(
        issue(`${base}.tokens`, "bad-value-type", "tokens must be an object"),
      );
      return { errors };
    }
    const tokens: Record<string, string> = {};
    for (const [token, value] of Object.entries(rawTokens)) {
      const path = `${base}.tokens.${token}`;
      if (!(PERMITTED_THEME_TOKENS as readonly string[]).includes(token)) {
        errors.push(
          issue(
            path,
            "token-unknown",
            "token is not in the permitted override list",
          ),
        );
        continue;
      }
      if (token === "logoFileObjectId") {
        errors.push(
          issue(
            path,
            "token-not-permitted",
            "logoFileObjectId is tenant-local file state and is not portable in import bundles",
          ),
        );
        continue;
      }
      if (typeof value !== "string" || value.trim() === "") {
        errors.push(
          issue(
            path,
            "bad-value-type",
            "token value must be a non-empty string",
          ),
        );
        continue;
      }
      const tokenSchema =
        themeTokenValueSchemas[token as keyof typeof themeTokenValueSchemas];
      if (!tokenSchema.safeParse(value).success) {
        errors.push(
          issue(path, "bad-value-type", `value does not conform to ${token}`),
        );
        continue;
      }
      tokens[token] = value;
    }
    if (scheme === undefined || modeDefault === undefined) return { errors };
    return {
      errors,
      value: {
        scheme: scheme!,
        modeDefault: modeDefault as PortableTheme["modeDefault"],
        tokens,
      } satisfies PortableTheme,
    };
  }

  private async applyTheme(
    tx: BusinessTx,
    entry: { key: string },
    raw: unknown,
    base: string,
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
    audit: boolean,
    migrated: boolean,
  ): Promise<ImportDefReport> {
    const parsed = this.themeContent(raw, `${base}.content`);
    const versions = await this.repo.listThemeDefinitionsByKey(
      tx,
      entry.key,
      true,
    );
    const draft = selectImportDraft(versions);
    const action = draft === undefined ? "create-draft" : "replace-draft";
    if (parsed.errors.length > 0 || parsed.value === undefined) {
      return {
        kind: "theme",
        key: entry.key,
        action,
        migrated,
        errors: parsed.errors,
        applied: false,
      };
    }
    if (draft !== undefined && draft.purgedAt !== null) {
      return frozenDraftReport("theme", entry.key, action, migrated, base);
    }
    /* Replacement is a content edit, never a physical delete (spec 03 §10) —
     * the parent row survives; scheme/modeDefault ride the parent row and
     * are updated in place, tokens are replaced in place. */
    let definitionId: string;
    let version: number;
    if (draft !== undefined) {
      await this.repo.updateThemeDefinition(tx, draft.id, {
        updatedBy: actor.userId,
        schemaVersion: SCHEMA_VERSIONS.theme,
        scheme: parsed.value.scheme,
        modeDefault: parsed.value.modeDefault,
      });
      await this.repo.deleteThemeTokensForDefinition(tx, draft.id);
      definitionId = draft.id;
      version = draft.version;
    } else {
      version = Math.max(0, ...versions.map((row) => row.version)) + 1;
      const definition = await this.repo.insertThemeDefinition(tx, {
        key: entry.key,
        version,
        status: "draft",
        schemaVersion: SCHEMA_VERSIONS.theme,
        scheme: parsed.value.scheme,
        modeDefault: parsed.value.modeDefault,
        createdBy: actor.userId,
      });
      definitionId = definition.id;
    }
    for (const [token, value] of Object.entries(parsed.value.tokens)) {
      await this.repo.insertThemeToken(tx, {
        themeDefinitionId: definitionId,
        token,
        value,
        schemaVersion: SCHEMA_VERSIONS.theme,
        createdBy: actor.userId,
      });
    }
    if (audit) {
      await this.audit(tx, actor, meta, {
        action: "studio.definitions.imported",
        entityType: "themeDefinition",
        entityId: definitionId,
        changedFields: ["key", "version", "status"],
        previousValues:
          draft === undefined ? {} : { draftVersion: draft.version },
        newValues: { key: entry.key, version, status: "draft" },
      });
    }
    return {
      kind: "theme",
      key: entry.key,
      action,
      migrated,
      errors: [],
      applied: true,
      version,
    };
  }
}
