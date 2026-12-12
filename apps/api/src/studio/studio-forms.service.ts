import { randomUUID } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";

import {
  accessAxisIsSubset,
  customFieldDefinitionSchema,
  DEFAULT_FIELD_ACCESS,
  fieldAccessSchema,
  FIELD_BINDINGS,
  formDefinitionSchema,
  formFieldSchema,
  formSectionSchema,
  migrateDef,
  SCHEMA_VERSIONS,
  validateFormDefinition,
  type CustomFieldDefinition,
  type FormDefinition,
  type FormField,
  type FormSection,
} from "@myofficehrm/studio-schemas";

import {
  AuditWriter,
  type AuditEntryInput,
} from "../shared/audit/audit-writer.js";
import { permissionDenied } from "../shared/auth/errors.js";
import {
  isUniqueViolation,
  SEED_SYSADMIN_ROLE_KEY,
} from "../shared/org/org.repository.js";
import type { BusinessTx } from "../shared/db/tenant-executor.js";
import { TenantContext } from "../shared/tenancy/tenant-context.js";
import {
  studioSchemaVersionUnsupported,
  studioValidationFailed,
  type StudioValidationIssue,
} from "../shared/studio/studio.errors.js";
import { StudioRepository } from "../shared/studio/studio.repository.js";
import { StudioEngineService } from "../shared/studio/studio-engine.service.js";
import {
  studioDefNotFound,
  studioDefStateInvalid,
  studioIdempotencyConflict,
  studioPublishConflict,
} from "./studio.errors.js";
import type {
  CreateFormBody,
  FormFieldInput,
  FormSectionInput,
  ListFormsQuery,
  PatchFormBody,
} from "./studio-forms.dto.js";
import { zodIssuesToStudio } from "./studio-forms.dto.js";

export type Actor = {
  userId: string;
  roles?: ReadonlySet<string> | undefined;
  permissions?: ReadonlySet<string> | undefined;
};
export type StudioRequestMeta = {
  ip?: string | undefined;
  userAgent?: string | undefined;
  requestId?: string | undefined;
};

type FormRow = NonNullable<
  Awaited<ReturnType<StudioRepository["findFormDefinitionById"]>>
>;
type FormSectionRow = Awaited<
  ReturnType<StudioRepository["listFormSections"]>
>[number];
type FormFieldRow = Awaited<
  ReturnType<StudioRepository["listFormFieldsBySectionIds"]>
>[number];
type RepoTx = Parameters<Parameters<StudioRepository["withTx"]>[0]>[0];

type CandidateField = FormFieldInput & {
  rowId?: string | undefined;
  customFieldDefinitionId?: string | null | undefined;
};
type CandidateSection = Omit<FormSectionInput, "fields"> & {
  rowId?: string | undefined;
  fields: CandidateField[];
};
type CandidateTree = { sections: CandidateSection[] };

export type PreparedTree = {
  sections: FormSection[];
  fields: FormField[];
};

const DOCUMENTED_GRAMMAR_CODES = new Set([
  "unknown-component",
  "unknown-route",
  "unknown-binding",
  "unknown-field",
  "option-unknown",
  "condition-cycle",
  "depth-limit",
  "leaf-limit",
  "bad-operator",
  "bad-value-type",
  "icon-unknown",
  "scheme-unknown",
  "layout-unknown",
  "token-unknown",
  "token-not-permitted",
  "axis-unknown",
  "permission-unknown",
  "module-unknown",
  "hidden-field",
  "read-only-field",
  "unbound-field",
  "group-denied",
]);

export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function iso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value.toISOString() : value;
}

function accessOf(config: unknown) {
  if (typeof config !== "object" || config === null || !("access" in config)) {
    return undefined;
  }
  const parsed = fieldAccessSchema.safeParse(
    (config as { access?: unknown }).access,
  );
  return parsed.success ? parsed.data : undefined;
}

function visibilityState(row: {
  purgedAt: Date | null;
  deletedAt: Date | null;
}): "live" | "archived" | "purged" {
  if (row.purgedAt !== null) return "purged";
  if (row.deletedAt !== null) return "archived";
  return "live";
}

function mapValidatorIssue(issue: {
  path: readonly (string | number)[];
  code: string;
  message: string;
}): StudioValidationIssue {
  let code = issue.code;
  if (code === "unknown-registry-member") {
    code = issue.message.startsWith("unknown builtin")
      ? "unknown-binding"
      : "unknown-field";
  } else if (code === "binding-unavailable") {
    code = "unbound-field";
  } else if (code === "binding-not-writable") {
    code = "read-only-field";
  } else if (code === "unknown-condition-field") {
    code = "unknown-field";
  } else if (code === "axis-invalid") {
    code = "axis-unknown";
  } else if (!DOCUMENTED_GRAMMAR_CODES.has(code)) {
    code = "bad-value-type";
  }
  return { path: issue.path.join("."), code, message: issue.message };
}

@Injectable()
export class StudioFormsService {
  constructor(
    @Inject(StudioRepository) private readonly repo: StudioRepository,
    @Inject(StudioEngineService) private readonly engine: StudioEngineService,
    @Inject(AuditWriter) private readonly auditWriter: AuditWriter,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  private async audit(
    tx: RepoTx,
    actor: Actor,
    meta: StudioRequestMeta,
    entry: {
      action: string;
      entityId: string;
      changedFields?: string[];
      oldValues?: Record<string, unknown>;
      newValues?: Record<string, unknown>;
    },
  ) {
    const input: AuditEntryInput = {
      action: entry.action,
      actorId: actor.userId,
      actorType: "user",
      entityType: "formDefinition",
      entityId: entry.entityId,
      changedFields: entry.changedFields ?? [],
      ...(entry.oldValues === undefined
        ? {}
        : { previousValues: entry.oldValues }),
      ...(entry.newValues === undefined ? {} : { newValues: entry.newValues }),
      ...(meta.ip === undefined ? {} : { ip: meta.ip }),
      ...(meta.userAgent === undefined ? {} : { userAgent: meta.userAgent }),
      ...(meta.requestId === undefined ? {} : { requestId: meta.requestId }),
    };
    await this.auditWriter.append(tx, this.tenantId(), input);
  }

  private invalidate(key: string): void {
    this.engine.invalidateDefinition(this.tenantId(), "form", key);
  }

  private summary(row: FormRow) {
    return {
      id: row.id,
      key: row.key,
      version: row.version,
      status: row.status,
      schemaVersion: row.schemaVersion,
      visibility: visibilityState(row),
      publishedAt: iso(row.publishedAt),
      publishedBy: row.publishedBy,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
      createdBy: row.createdBy,
      deletedAt: iso(row.deletedAt),
      purgedAt: iso(row.purgedAt),
    };
  }

  private treeDto(sections: FormSectionRow[], fields: FormFieldRow[]) {
    return sections.map((section) => ({
      id: section.id,
      key: section.key,
      title: section.title,
      position: section.position,
      collapsible: section.collapsible,
      visibility: section.visibility ?? null,
      schemaVersion: section.schemaVersion,
      fields: fields
        .filter((field) => field.formSectionId === section.id)
        .sort((a, b) => a.position - b.position || a.key.localeCompare(b.key))
        .map((field) => ({
          id: field.id,
          key: field.key,
          position: field.position,
          bindingKind: field.bindingKind,
          bindingRef: field.bindingRef,
          customFieldDefinitionId: field.customFieldDefinitionId,
          overrides: field.overrides ?? {},
          schemaVersion: field.schemaVersion,
        })),
    }));
  }

  private detail(
    row: FormRow,
    sections: FormSectionRow[],
    fields: FormFieldRow[],
  ) {
    return {
      ...this.summary(row),
      sections: this.treeDto(sections, fields),
    };
  }

  private async loadTree(tx: RepoTx, formDefinitionId: string) {
    const sections = await this.repo.listFormSections(tx, formDefinitionId);
    const fields = await this.repo.listFormFieldsBySectionIds(
      tx,
      sections.map((section) => section.id),
    );
    return { sections, fields };
  }

  /** §8.1 — publish normalizes the whole stored tree to current, not just
   *  the parent version marker. Ordinary current rows no-op in the query. */
  /* §8.1 write-side rejection for CONTENT rows: sections/fields carry their
   * own version markers, and stamping a newer-than-current row with the
   * current version would relabel content this binary never migrated. */
  private assertTreeSchemaVersionsSupported(
    sections: FormSectionRow[],
    fields: FormFieldRow[],
  ): void {
    for (const row of [...sections, ...fields]) {
      if (row.schemaVersion > SCHEMA_VERSIONS.form) {
        throw studioSchemaVersionUnsupported("form", row.schemaVersion);
      }
    }
  }

  private async normalizeTreeSchemaVersion(
    tx: RepoTx,
    sections: FormSectionRow[],
    fields: FormFieldRow[],
    actor: Actor,
  ): Promise<void> {
    this.assertTreeSchemaVersionsSupported(sections, fields);
    for (const section of sections) {
      await this.repo.updateFormSectionSchemaVersion(
        tx,
        section.id,
        SCHEMA_VERSIONS.form,
        actor.userId,
      );
    }
    for (const field of fields) {
      await this.repo.updateFormFieldSchemaVersion(
        tx,
        field.id,
        SCHEMA_VERSIONS.form,
        actor.userId,
      );
    }
  }

  private candidateTreeFromRows(
    sections: FormSectionRow[],
    fields: FormFieldRow[],
  ): CandidateTree {
    return {
      sections: sections.map((section) => ({
        rowId: section.id,
        key: section.key,
        title: section.title,
        position: section.position,
        collapsible: section.collapsible,
        visibility: section.visibility as FormSectionInput["visibility"],
        fields: fields
          .filter((field) => field.formSectionId === section.id)
          .sort((a, b) => a.position - b.position || a.key.localeCompare(b.key))
          .map((field) => ({
            rowId: field.id,
            key: field.key,
            position: field.position,
            bindingKind: field.bindingKind as CandidateField["bindingKind"],
            bindingRef: field.bindingRef,
            customFieldDefinitionId: field.customFieldDefinitionId,
            overrides: field.overrides as CandidateField["overrides"],
          })),
      })),
    };
  }

  private validationDefinition(row: {
    id: string;
    key: string;
    version: number;
    status: string;
    schemaVersion: number;
    publishedAt: Date | null;
    publishedBy: string | null;
    createdAt: Date;
    updatedAt: Date;
    createdBy: string | null;
    deletedAt: Date | null;
    purgedAt: Date | null;
  }): FormDefinition {
    return {
      tenantId: this.tenantId(),
      id: row.id,
      key: row.key as FormDefinition["key"],
      version: row.version,
      status: row.status as FormDefinition["status"],
      schemaVersion: SCHEMA_VERSIONS.form,
      publishedAt: iso(row.publishedAt),
      publishedBy: row.publishedBy,
      createdAt: iso(row.createdAt) ?? new Date(0).toISOString(),
      updatedAt: iso(row.updatedAt) ?? new Date(0).toISOString(),
      ...(row.createdBy === null ? {} : { createdBy: row.createdBy }),
      deletedAt: iso(row.deletedAt),
      purgedAt: iso(row.purgedAt),
    };
  }

  private tightenOnlyIssues(
    tree: CandidateTree,
    customDefinitions: Map<string, CustomFieldDefinition>,
  ): StudioValidationIssue[] {
    const issues: StudioValidationIssue[] = [];
    const target = "employee";
    const builtin = FIELD_BINDINGS[target];
    for (const [sectionIndex, section] of tree.sections.entries()) {
      for (const [fieldIndex, field] of section.fields.entries()) {
        const prefix = `sections.${sectionIndex}.fields.${fieldIndex}.overrides`;
        const overrides = field.overrides;
        if (overrides === undefined) continue;
        if (overrides.required === false) {
          issues.push({
            path: `${prefix}.required`,
            code: "bad-value-type",
            message: "required overrides may only tighten on",
          });
        }
        if (overrides.validation?.required === false) {
          issues.push({
            path: `${prefix}.validation.required`,
            code: "bad-value-type",
            message: "required validation overrides may only tighten on",
          });
        }
        if (overrides.readOnly === false) {
          const bindingWritable =
            field.bindingKind === "builtin"
              ? ((builtin as Record<string, { writable?: boolean }>)[
                  field.bindingRef
                ]?.writable ?? true)
              : true;
          issues.push({
            path: `${prefix}.readOnly`,
            code: bindingWritable ? "bad-value-type" : "read-only-field",
            message: "readOnly overrides may only tighten on",
          });
        }
        if (overrides.access !== undefined && field.bindingKind === "custom") {
          const custom = customDefinitions.get(field.bindingRef);
          if (custom !== undefined) {
            const base = accessOf(custom.config) ?? DEFAULT_FIELD_ACCESS;
            if (
              !accessAxisIsSubset(overrides.access.read, base.read) ||
              !accessAxisIsSubset(overrides.access.write, base.write)
            ) {
              issues.push({
                path: `${prefix}.access`,
                code: "axis-unknown",
                message:
                  "access overrides may only narrow the bound field's access",
              });
            }
          }
        }
      }
    }
    return issues;
  }

  private async prepareTree(
    tx: RepoTx,
    row: FormRow,
    tree: CandidateTree,
    options: { lockCustomBindings?: boolean } = {},
  ): Promise<PreparedTree> {
    if (row.schemaVersion > SCHEMA_VERSIONS.form) {
      throw studioSchemaVersionUnsupported("form", row.schemaVersion);
    }
    const customKeys = [
      ...new Set(
        tree.sections.flatMap((section) =>
          section.fields
            .filter((field) => field.bindingKind === "custom")
            .map((field) => field.bindingRef),
        ),
      ),
    ];
    /* Locked reads serialize the liveness re-check against the fields
     * service's lifecycle writes — a mid-publish deactivation either
     * commits first (validation then sees the dead binding and 422s) or
     * waits for this tx (the published form keeps a live binding). The
     * query layer acquires rows in key order, keeping multi-row lock
     * acquisition deterministic. Dry-run validation stays unlocked. */
    const customRows =
      customKeys.length === 0
        ? []
        : await this.repo.listCustomFieldDefinitionsByKeys(
            tx,
            row.key,
            customKeys,
            options.lockCustomBindings === true,
          );
    const customDefinitions: CustomFieldDefinition[] = [];
    for (const customRow of customRows) {
      const candidate = {
        tenantId: customRow.tenantId,
        id: customRow.id,
        key: customRow.key,
        target: customRow.target,
        type: customRow.type,
        label: customRow.label,
        helpText: customRow.helpText,
        fieldGroup: customRow.fieldGroup,
        config: customRow.config,
        active: customRow.active,
        schemaVersion: SCHEMA_VERSIONS.form,
        createdAt: iso(customRow.createdAt) ?? new Date(0).toISOString(),
        updatedAt: iso(customRow.updatedAt) ?? new Date(0).toISOString(),
        createdBy: customRow.createdBy,
        deletedAt: iso(customRow.deletedAt),
        purgedAt: iso(customRow.purgedAt),
      };
      const parsed = customFieldDefinitionSchema.safeParse(candidate);
      if (parsed.success) customDefinitions.push(parsed.data);
    }
    const customByKey = new Map(
      customDefinitions.map((definition) => [definition.key, definition]),
    );

    const definition = this.validationDefinition(row);
    const sections: FormSection[] = [];
    const fields: FormField[] = [];
    const shapeIssues: StudioValidationIssue[] = [];
    const duplicateSections = new Set<string>();
    const seenSections = new Set<string>();
    for (const section of tree.sections) {
      if (seenSections.has(section.key)) duplicateSections.add(section.key);
      seenSections.add(section.key);
    }
    for (const section of tree.sections) {
      if (duplicateSections.has(section.key)) {
        shapeIssues.push({
          path: `sections.${section.key}.key`,
          code: "bad-value-type",
          message: "section keys must be unique within a form version",
        });
      }
    }
    /* A repeated bindingRef is pathological for both kinds: customs write
     * values by the definition key, so only one placement's rules would
     * ever run; builtins write the same host column twice. Reject at save
     * AND publish through this shared gate. */
    const seenBindings = new Map<string, string>();
    for (const section of tree.sections) {
      for (const field of section.fields) {
        const bindingId = `${field.bindingKind}:${field.bindingRef}`;
        const firstKey = seenBindings.get(bindingId);
        if (firstKey !== undefined) {
          shapeIssues.push({
            path: `fields.${field.key}.bindingRef`,
            code: "bad-value-type",
            message: `binding ${field.bindingRef} is already placed as field ${firstKey}`,
          });
        } else {
          seenBindings.set(bindingId, field.key);
        }
      }
    }

    for (const sectionInput of tree.sections) {
      const sectionId = sectionInput.rowId ?? randomUUID();
      const section: FormSection = {
        tenantId: this.tenantId(),
        id: sectionId,
        formDefinitionId: row.id,
        key: sectionInput.key,
        title: sectionInput.title,
        position: sectionInput.position,
        collapsible: sectionInput.collapsible,
        visibility: sectionInput.visibility ?? null,
        schemaVersion: SCHEMA_VERSIONS.form,
        createdAt: iso(row.createdAt) ?? new Date(0).toISOString(),
        updatedAt: new Date().toISOString(),
        createdBy: row.createdBy,
        deletedAt: null,
        purgedAt: null,
      };
      const parsedSection = formSectionSchema.safeParse(section);
      if (parsedSection.success) sections.push(parsedSection.data);
      else {
        shapeIssues.push(
          ...zodIssuesToStudio(
            parsedSection.error.issues as Parameters<
              typeof zodIssuesToStudio
            >[0],
          ),
        );
      }
      for (const fieldInput of sectionInput.fields) {
        const custom = customRows.find(
          (customRow) =>
            fieldInput.bindingKind === "custom" &&
            customRow.key === fieldInput.bindingRef,
        );
        const field: FormField = {
          tenantId: this.tenantId(),
          id: fieldInput.rowId ?? randomUUID(),
          formSectionId: sectionId,
          key: fieldInput.key,
          position: fieldInput.position,
          bindingKind: fieldInput.bindingKind,
          bindingRef: fieldInput.bindingRef,
          customFieldDefinitionId:
            fieldInput.bindingKind === "custom"
              ? (fieldInput.customFieldDefinitionId ??
                custom?.id ??
                randomUUID())
              : null,
          overrides: fieldInput.overrides ?? {},
          schemaVersion: SCHEMA_VERSIONS.form,
          createdAt: iso(row.createdAt) ?? new Date(0).toISOString(),
          updatedAt: new Date().toISOString(),
          createdBy: row.createdBy,
          deletedAt: null,
          purgedAt: null,
        };
        const parsedField = formFieldSchema.safeParse(field);
        if (parsedField.success) fields.push(parsedField.data);
        else {
          shapeIssues.push(
            ...zodIssuesToStudio(
              parsedField.error.issues as Parameters<
                typeof zodIssuesToStudio
              >[0],
            ),
          );
        }
      }
    }

    const parsedDefinition = formDefinitionSchema.safeParse(definition);
    if (!parsedDefinition.success) {
      shapeIssues.push(
        ...zodIssuesToStudio(
          parsedDefinition.error.issues as Parameters<
            typeof zodIssuesToStudio
          >[0],
        ),
      );
    }

    if (shapeIssues.length > 0) throw studioValidationFailed(shapeIssues);

    /* §7.2 step 1: invoke the migration chain before validating the publish
     * candidate. The v0 fixture exercises the first real step; future chains
     * receive the same version-row + child-tree payload. */
    let migrated: {
      definition: FormDefinition;
      sections: FormSection[];
      fields: FormField[];
    };
    try {
      migrated = migrateDef(
        "form",
        { definition, sections, fields },
        row.schemaVersion,
      ) as {
        definition: FormDefinition;
        sections: FormSection[];
        fields: FormField[];
      };
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? (error as { code?: unknown }).code
          : undefined;
      if (code === "SCHEMA_VERSION_UNSUPPORTED") {
        throw studioSchemaVersionUnsupported("form", row.schemaVersion);
      }
      throw error;
    }

    const issues = [
      ...validateFormDefinition({
        definition: migrated.definition,
        sections: migrated.sections,
        fields: migrated.fields,
        customFieldDefinitions: customDefinitions,
      }).map(mapValidatorIssue),
      ...this.tightenOnlyIssues(tree, customByKey),
    ];
    if (issues.length > 0) throw studioValidationFailed(issues);
    return { sections: migrated.sections, fields: migrated.fields };
  }

  private assertMutable(row: FormRow, attempted: string): void {
    const visibility = visibilityState(row);
    if (visibility !== "live")
      throw studioDefStateInvalid(attempted, visibility);
  }

  async list(query: ListFormsQuery, actor: Actor) {
    /* The Purged view is sysadmin-only (`03` §10 — the role itself is the
     * gate, not a permission key; same posture as /studio/fields). */
    if (
      query.view === "purged" &&
      actor.roles?.has(SEED_SYSADMIN_ROLE_KEY) !== true
    ) {
      throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
    }
    return this.repo.withTx(async (tx) => {
      let rows = await this.repo.listFormDefinitions(tx);
      rows = rows.filter((row) => visibilityState(row) === query.view);
      if (query.key !== undefined)
        rows = rows.filter((row) => row.key === query.key);
      if (query.status !== undefined)
        rows = rows.filter((row) => row.status === query.status);
      rows.sort(
        (a, b) =>
          a.key.localeCompare(b.key) ||
          b.version - a.version ||
          a.id.localeCompare(b.id),
      );
      if (query.cursor !== undefined) {
        const [key, version, id] = query.cursor.split(":");
        const cursorVersion = Number(version);
        rows = rows.filter(
          (row) =>
            row.key > (key ?? "") ||
            (row.key === key &&
              (row.version < cursorVersion ||
                (row.version === cursorVersion && row.id > (id ?? "")))),
        );
      }
      const items = rows.slice(0, query.limit).map((row) => this.summary(row));
      const next =
        rows.length > query.limit ? rows[query.limit - 1] : undefined;
      return {
        items,
        nextCursor:
          next === undefined ? null : `${next.key}:${next.version}:${next.id}`,
      };
    });
  }

  async create(
    input: CreateFormBody,
    idempotencyKey: string | undefined,
    actor: Actor,
    meta: StudioRequestMeta,
  ) {
    const fingerprint = stable(input);
    let createdId: string;
    try {
      const result = await this.repo.withTx(async (tx) => {
        await this.repo.lockFormCreate(tx, input.key, idempotencyKey);
        if (idempotencyKey !== undefined) {
          const replay = await this.repo.findFormDefinitionByIdempotencyKey(
            tx,
            idempotencyKey,
          );
          if (replay !== undefined) {
            if (
              (replay.idempotencyFingerprint ?? fingerprint) !== fingerprint
            ) {
              throw studioIdempotencyConflict();
            }
            return replay;
          }
        }
        const existing = await this.repo.listFormDefinitionsByKey(
          tx,
          input.key,
        );
        if (existing.length > 0) {
          throw studioDefStateInvalid("create", "an existing definition chain");
        }
        const row = await this.repo.insertFormDefinition(tx, {
          key: input.key,
          version: 1,
          status: "draft",
          schemaVersion: SCHEMA_VERSIONS.form,
          createdBy: actor.userId,
          idempotencyKey,
          idempotencyFingerprint: fingerprint,
        });
        await this.audit(tx, actor, meta, {
          action: "studio.def.created",
          entityId: row.id,
          changedFields: ["key", "version", "status", "schemaVersion"],
          newValues: {
            kind: "form",
            key: row.key,
            version: row.version,
            status: row.status,
          },
        });
        return row;
      });
      createdId = result.id;
      this.invalidate(input.key);
      return this.get(createdId, actor);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw studioDefStateInvalid("create", "an existing definition chain");
      }
      throw error;
    }
  }

  async get(id: string, actor: Actor) {
    void actor;
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.findFormDefinitionById(tx, id);
      if (row === undefined) throw studioDefNotFound();
      const { sections, fields } = await this.loadTree(tx, row.id);
      return this.detail(row, sections, fields);
    });
  }

  async patch(
    id: string,
    input: PatchFormBody,
    actor: Actor,
    meta: StudioRequestMeta,
  ) {
    let key = "";
    const result = await this.repo.withTx(async (tx) => {
      const row = await this.repo.findFormDefinitionById(tx, id, true);
      if (row === undefined) throw studioDefNotFound();
      /* `03` §10: archived rows remain editable — visibility is orthogonal
       * to the version machine, so an archived draft still accepts content
       * corrections. Purged rows stay frozen. Publication itself keeps the
       * live-only gate (assertMutable in publish). */
      if (row.purgedAt !== null)
        throw studioDefStateInvalid("update", "purged");
      if (row.status !== "draft")
        throw studioDefStateInvalid("update", row.status);
      key = row.key;
      const prepared = await this.prepareTree(tx, row, input, {
        lockCustomBindings: true,
      });
      await this.repo.deleteFormSectionsForDefinition(tx, row.id);
      const insertedSections: FormSectionRow[] = [];
      const insertedFields: FormFieldRow[] = [];
      for (const section of prepared.sections) {
        insertedSections.push(
          await this.repo.insertFormSection(tx, {
            id: section.id,
            formDefinitionId: row.id,
            key: section.key,
            title: section.title,
            position: section.position,
            collapsible: section.collapsible,
            visibility: section.visibility,
            schemaVersion: SCHEMA_VERSIONS.form,
            createdBy: actor.userId,
          }),
        );
      }
      for (const field of prepared.fields) {
        insertedFields.push(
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
          }),
        );
      }
      const updated = await this.repo.updateFormDefinition(tx, row.id, {
        updatedBy: actor.userId,
        schemaVersion: SCHEMA_VERSIONS.form,
      });
      if (updated === undefined) throw studioDefNotFound();
      await this.audit(tx, actor, meta, {
        action: "studio.def.updated",
        entityId: row.id,
        changedFields: ["sections", "schemaVersion"],
        newValues: {
          kind: "form",
          key: row.key,
          version: row.version,
          sections: input.sections,
        },
      });
      return this.detail(updated, insertedSections, insertedFields);
    });
    this.invalidate(key);
    return result;
  }

  /** Tx-composed validation for import/write orchestration. The caller
   *  owns the transaction so bundled custom-field atoms minted earlier in
   *  the same tx are visible to the binding liveness checks; the prepared
   *  tree carries the resolved custom-field row ids needed for insertion. */
  async prepareValidatedTreeInTx(
    tx: BusinessTx,
    keyInput: string,
    input: PatchFormBody,
    actor: Actor,
  ): Promise<PreparedTree> {
    const now = new Date();
    const synthetic = {
      tenantId: this.tenantId(),
      id: randomUUID(),
      key: keyInput,
      version: 1,
      status: "draft",
      schemaVersion: SCHEMA_VERSIONS.form,
      idempotencyKey: null,
      idempotencyFingerprint: null,
      publishedAt: null,
      publishedBy: null,
      createdAt: now,
      updatedAt: now,
      createdBy: actor.userId,
      deletedAt: null,
      purgedAt: null,
    } as FormRow;
    return this.prepareTree(tx, synthetic, input, {
      lockCustomBindings: true,
    });
  }

  async validateDraft(keyInput: string, input: PatchFormBody, actor: Actor) {
    return this.repo.withTx(async (tx) => {
      const now = new Date();
      const synthetic = {
        tenantId: this.tenantId(),
        id: randomUUID(),
        key: keyInput,
        version: 1,
        status: "draft",
        schemaVersion: SCHEMA_VERSIONS.form,
        idempotencyKey: null,
        idempotencyFingerprint: null,
        publishedAt: null,
        publishedBy: null,
        createdAt: now,
        updatedAt: now,
        createdBy: actor.userId,
        deletedAt: null,
        purgedAt: null,
      } as FormRow;
      await this.prepareTree(tx, synthetic, input);
      return { valid: true, issues: [] };
    });
  }

  async revise(
    id: string,
    actor: Actor,
    meta: StudioRequestMeta,
    idempotencyKey?: string | undefined,
  ) {
    let key = "";
    const fingerprint = stable({ op: "revise", sourceDefinitionId: id });
    try {
      const result = await this.repo.withTx(async (tx) => {
        /* Revise mints a row, so it carries the §10.1 idempotency posture:
         * a retry with the same key replays the original draft instead of
         * hitting the live-draft conflict. The fingerprint binds the key to
         * this operation and source definition, so the key cannot replay a
         * different mint (create fingerprints are a different shape).
         * Replay resolves BEFORE source lifecycle checks: the key and
         * fingerprint live on the minted version, so a retry must replay
         * even after the source is archived, purged, or hard-deleted —
         * lifecycle gates apply to minting a new revision only. */
        const replayFor = async () => {
          if (idempotencyKey === undefined) return undefined;
          const replay = await this.repo.findFormDefinitionByIdempotencyKey(
            tx,
            idempotencyKey,
          );
          if (replay === undefined) return undefined;
          if ((replay.idempotencyFingerprint ?? fingerprint) !== fingerprint) {
            throw studioIdempotencyConflict();
          }
          return replay;
        };
        const earlyReplay = await replayFor();
        if (earlyReplay !== undefined) return this.detail(earlyReplay, [], []);
        const source = await this.repo.findFormDefinitionById(tx, id, true);
        if (source === undefined) throw studioDefNotFound();
        /* Concurrent first-time retries both miss the early lookup, then
         * serialize on the source row lock — recheck under the lock so the
         * loser replays the winner's mint instead of conflicting. */
        const lockedReplay = await replayFor();
        if (lockedReplay !== undefined)
          return this.detail(lockedReplay, [], []);
        this.assertMutable(source, "revise");
        if (source.status !== "published" && source.status !== "superseded") {
          throw studioDefStateInvalid("revise", source.status);
        }
        key = source.key;
        if (
          (await this.repo.findDraftFormDefinition(tx, source.key)) !==
          undefined
        ) {
          throw studioDefStateInvalid("revise", "a live draft exists");
        }
        const versions = await this.repo.listFormDefinitionsByKey(
          tx,
          source.key,
        );
        const nextVersion = Math.max(...versions.map((row) => row.version)) + 1;
        const draft = await this.repo.insertFormDefinition(tx, {
          key: source.key,
          version: nextVersion,
          status: "draft",
          schemaVersion: SCHEMA_VERSIONS.form,
          createdBy: actor.userId,
          idempotencyKey,
          idempotencyFingerprint:
            idempotencyKey === undefined ? null : fingerprint,
        });
        const { sections, fields } = await this.loadTree(tx, source.id);
        this.assertTreeSchemaVersionsSupported(sections, fields);
        const sectionIdMap = new Map<string, string>();
        for (const section of sections) {
          const copyId = randomUUID();
          sectionIdMap.set(section.id, copyId);
          await this.repo.insertFormSection(tx, {
            id: copyId,
            formDefinitionId: draft.id,
            key: section.key,
            title: section.title,
            position: section.position,
            collapsible: section.collapsible,
            visibility: section.visibility,
            schemaVersion: SCHEMA_VERSIONS.form,
            createdBy: actor.userId,
          });
        }
        for (const field of fields) {
          const copySectionId = sectionIdMap.get(field.formSectionId);
          if (copySectionId === undefined) continue;
          await this.repo.insertFormField(tx, {
            id: randomUUID(),
            formSectionId: copySectionId,
            key: field.key,
            position: field.position,
            bindingKind: field.bindingKind as "builtin" | "custom",
            bindingRef: field.bindingRef,
            customFieldDefinitionId: field.customFieldDefinitionId,
            overrides: field.overrides,
            schemaVersion: SCHEMA_VERSIONS.form,
            createdBy: actor.userId,
          });
        }
        await this.audit(tx, actor, meta, {
          action: "studio.def.created",
          entityId: draft.id,
          changedFields: ["key", "version", "status", "schemaVersion"],
          newValues: {
            kind: "form",
            key: draft.key,
            version: draft.version,
            fromVersion: source.version,
            copiedFrom: source.id,
          },
        });
        return this.detail(draft, [], []);
      });
      this.invalidate(key);
      return this.get(result.id, actor);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw studioDefStateInvalid("revise", "a live draft exists");
      }
      throw error;
    }
  }

  async publish(id: string, actor: Actor, meta: StudioRequestMeta) {
    let key = "";
    try {
      const result = await this.repo.withTx(async (tx) => {
        /* Two-phase state classification. The unlocked first read
         * classifies the caller's intent: targeting a row that is already
         * non-draft is the caller's own error → STUDIO_DEF_STATE_INVALID.
         * The FOR UPDATE re-read is authoritative and held through commit,
         * so a concurrent tree save/archive/publish serializes behind this
         * tx; if the row flipped to published while we waited on the lock,
         * that is the concurrent-publish race → STUDIO_PUBLISH_CONFLICT.
         * The conditional draft-status update below plus the partial unique
         * remain the race backstops. */
        const initial = await this.repo.findFormDefinitionById(tx, id);
        if (initial === undefined) throw studioDefNotFound();
        this.assertMutable(initial, "publish");
        if (initial.status !== "draft")
          throw studioDefStateInvalid("publish", initial.status);
        const row = await this.repo.findFormDefinitionById(tx, id, true);
        if (row === undefined) throw studioDefNotFound();
        if (row.status !== "draft") {
          if (row.status === "published") throw studioPublishConflict();
          throw studioDefStateInvalid("publish", row.status);
        }
        this.assertMutable(row, "publish");
        key = row.key;
        const { sections, fields } = await this.loadTree(tx, row.id);
        /* Newer-than-current content rejects before validation — a v-newer
         * payload that also fails the current grammar must still surface
         * SCHEMA_VERSION_UNSUPPORTED, never VALIDATION_FAILED. */
        this.assertTreeSchemaVersionsSupported(sections, fields);
        const candidate = this.candidateTreeFromRows(sections, fields);
        await this.prepareTree(tx, row, candidate, {
          lockCustomBindings: true,
        });
        await this.normalizeTreeSchemaVersion(tx, sections, fields, actor);
        const incumbents = await this.repo.supersedePublishedFormDefinitions(
          tx,
          row.key,
          row.id,
          actor.userId,
        );
        const publishedAt = new Date();
        const published = await this.repo.updateFormDefinition(
          tx,
          row.id,
          {
            updatedBy: actor.userId,
            status: "published",
            schemaVersion: SCHEMA_VERSIONS.form,
            publishedAt,
            publishedBy: actor.userId,
          },
          "draft",
        );
        if (published === undefined) throw studioPublishConflict();
        const incumbent = incumbents[0];
        if (row.schemaVersion !== SCHEMA_VERSIONS.form) {
          await this.audit(tx, actor, meta, {
            action: "studio.def.schema-upgraded",
            entityId: row.id,
            changedFields: ["schemaVersion"],
            newValues: {
              kind: "form",
              key: row.key,
              fromSchemaVersion: row.schemaVersion,
              toSchemaVersion: SCHEMA_VERSIONS.form,
            },
          });
        }
        await this.audit(tx, actor, meta, {
          action: "studio.def.published",
          entityId: row.id,
          changedFields: ["status", "publishedAt", "publishedBy"],
          newValues: {
            kind: "form",
            key: row.key,
            fromVersion: incumbent?.version ?? null,
            toVersion: row.version,
            status: "published",
            publishedAt: publishedAt.toISOString(),
            publishedBy: actor.userId,
          },
        });
        const tree = await this.loadTree(tx, row.id);
        return this.detail(published, tree.sections, tree.fields);
      });
      this.invalidate(key);
      return result;
    } catch (error) {
      if (isUniqueViolation(error)) throw studioPublishConflict();
      throw error;
    }
  }

  async unpublish(id: string, actor: Actor, meta: StudioRequestMeta) {
    let key = "";
    const result = await this.repo.withTx(async (tx) => {
      const row = await this.repo.findFormDefinitionById(tx, id, true);
      if (row === undefined) throw studioDefNotFound();
      this.assertMutable(row, "unpublish");
      if (row.status !== "published") {
        throw studioDefStateInvalid("unpublish", row.status);
      }
      key = row.key;
      const updated = await this.repo.updateFormDefinition(
        tx,
        row.id,
        {
          updatedBy: actor.userId,
          status: "superseded",
        },
        "published",
      );
      if (updated === undefined)
        throw studioDefStateInvalid("unpublish", row.status);
      await this.audit(tx, actor, meta, {
        action: "studio.def.unpublished",
        entityId: row.id,
        changedFields: ["status"],
        newValues: {
          kind: "form",
          key: row.key,
          version: row.version,
          status: "superseded",
        },
      });
      const tree = await this.loadTree(tx, row.id);
      return this.detail(updated, tree.sections, tree.fields);
    });
    this.invalidate(key);
    return result;
  }

  private async visibilityMutation(
    id: string,
    actor: Actor,
    meta: StudioRequestMeta,
    action: "archive" | "restore" | "purge" | "unpurge",
    reason?: string,
  ) {
    let key = "";
    let result: FormRow | undefined;
    try {
      result = await this.repo.withTx(async (tx) => {
        const row = await this.repo.findFormDefinitionById(tx, id, true);
        if (row === undefined) throw studioDefNotFound();
        key = row.key;
        if (action === "archive" && row.status === "published") {
          throw studioDefStateInvalid("archive", "published");
        }
        const state = visibilityState(row);
        if (action === "archive") {
          if (state !== "live") throw studioDefStateInvalid("archive", state);
          const updated = await this.repo.updateFormDefinition(tx, id, {
            updatedBy: actor.userId,
            deletedAt: new Date(),
            deletedBy: actor.userId,
          });
          if (updated === undefined) throw studioDefNotFound();
          await this.audit(tx, actor, meta, {
            action: "studio.def.archived",
            entityId: id,
            changedFields: ["deletedAt"],
            newValues: { visibility: "archived" },
          });
          return updated;
        }
        if (action === "restore") {
          if (state !== "archived")
            throw studioDefStateInvalid("restore", state);
          /* Restoring a draft re-enters the live-draft slot — if a successor
           * draft already holds it, that is a lifecycle conflict (the
           * live-only draft index is the concurrency backstop below). */
          if (row.status === "draft") {
            const live = await this.repo.findDraftFormDefinition(tx, row.key);
            if (live !== undefined && live.id !== row.id)
              throw studioDefStateInvalid("restore", "a live draft exists");
          }
          const updated = await this.repo.updateFormDefinition(tx, id, {
            updatedBy: actor.userId,
            deletedAt: null,
            deletedBy: null,
          });
          if (updated === undefined) throw studioDefNotFound();
          await this.audit(tx, actor, meta, {
            action: "studio.def.restored",
            entityId: id,
            changedFields: ["deletedAt"],
            newValues: { visibility: "live" },
          });
          return updated;
        }
        if (action === "purge") {
          if (state !== "archived") throw studioDefStateInvalid("purge", state);
          const updated = await this.repo.updateFormDefinition(tx, id, {
            updatedBy: actor.userId,
            purgedAt: new Date(),
          });
          if (updated === undefined) throw studioDefNotFound();
          await this.audit(tx, actor, meta, {
            action: "studio.def.purged",
            entityId: id,
            changedFields: ["purgedAt"],
            newValues: { visibility: "purged", reason },
          });
          return updated;
        }
        if (state !== "purged") throw studioDefStateInvalid("unpurge", state);
        if (actor.roles?.has(SEED_SYSADMIN_ROLE_KEY) !== true) {
          throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
        }
        const updated = await this.repo.updateFormDefinition(tx, id, {
          updatedBy: actor.userId,
          purgedAt: null,
        });
        if (updated === undefined) throw studioDefNotFound();
        await this.audit(tx, actor, meta, {
          action: "studio.def.unpurged",
          entityId: id,
          changedFields: ["purgedAt"],
          newValues: { visibility: "archived", sysadmin: true },
        });
        return updated;
      });
    } catch (error) {
      /* Restore races: another tx minted the live draft between findDraft
       * and the stamp-clear — the live-only draft index is the backstop. */
      if (action === "restore" && isUniqueViolation(error))
        throw studioDefStateInvalid("restore", "a live draft exists");
      throw error;
    }
    this.invalidate(key);
    return this.get(result!.id, actor);
  }

  archive(id: string, actor: Actor, meta: StudioRequestMeta) {
    return this.visibilityMutation(id, actor, meta, "archive");
  }
  restore(id: string, actor: Actor, meta: StudioRequestMeta) {
    return this.visibilityMutation(id, actor, meta, "restore");
  }
  purge(id: string, reason: string, actor: Actor, meta: StudioRequestMeta) {
    return this.visibilityMutation(id, actor, meta, "purge", reason);
  }
  unpurge(id: string, actor: Actor, meta: StudioRequestMeta) {
    return this.visibilityMutation(id, actor, meta, "unpurge");
  }

  async hardDelete(id: string, actor: Actor, meta: StudioRequestMeta) {
    let key = "";
    const result = await this.repo.withTx(async (tx) => {
      const row = await this.repo.findFormDefinitionById(tx, id, true);
      if (row === undefined) throw studioDefNotFound();
      key = row.key;
      this.assertMutable(row, "hard-delete");
      if (row.status !== "draft" && row.status !== "superseded") {
        throw studioDefStateInvalid("hard-delete", row.status);
      }
      /* No tenant-authored runtime table references form versions yet (ESS
       * submissions are P4-T6). The query layer's reference gate is therefore
       * zero today; when submissions land, this count becomes real and rows
       * referenced by stored history remain archive-not-delete. */
      const references = 0;
      if (references > 0)
        throw studioDefStateInvalid("hard-delete", "referenced");
      /* §13's pre-delete snapshot covers the whole aggregate — the cascade
       * removes the child tree with the version row, so the audit record
       * must carry sections, fields, and their rules, not just parent
       * metadata. Loaded under the row lock already held. */
      const tree = await this.loadTree(tx, row.id);
      const snapshot = {
        ...this.summary(row),
        sections: this.treeDto(tree.sections, tree.fields),
      };
      await this.repo.deleteFormDefinition(tx, row.id);
      await this.audit(tx, actor, meta, {
        action: "studio.def.hard-deleted",
        entityId: row.id,
        changedFields: ["deleted"],
        oldValues: snapshot as Record<string, unknown>,
        newValues: { deleted: true },
      });
      return { deleted: true, id: row.id };
    });
    this.invalidate(key);
    return result;
  }
}
