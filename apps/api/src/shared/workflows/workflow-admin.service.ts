import { createHash } from "node:crypto";

import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import { z } from "zod";

import {
  SCHEMA_VERSIONS,
  definitionKeySchema,
  migrateDef,
  workflowDefinitionContentSchema,
  type WorkflowDefinitionContent,
  type WorkflowValidationIssue,
} from "@myofficehrm/studio-schemas";

import { AuditWriter, type AuditEntryInput } from "../audit/audit-writer.js";
import { permissionDenied } from "../auth/errors.js";
import type { AuthPrincipal } from "../auth/principal.js";
import type { BusinessTx } from "../db/tenant-executor.js";
import { SEED_SYSADMIN_ROLE_KEY } from "../org/org.repository.js";
import type { StudioValidationIssue } from "../studio/studio.errors.js";
import { StudioRepository } from "../studio/studio.repository.js";
import { TenantContext } from "../tenancy/tenant-context.js";

import { workflowNotFound } from "./workflow.errors.js";
import { WorkflowCoreService } from "./workflow-core.service.js";
import {
  isUniqueViolation,
  WorkflowRepository,
  type WorkflowDefinitionRow,
  type WorkflowNodeRow,
  type WorkflowTransitionRow,
  type WorkflowVersionRow,
} from "./workflow.repository.js";

export type WorkflowRequestMeta = {
  ip?: string | undefined;
  userAgent?: string | undefined;
  requestId?: string | undefined;
};

export type WorkflowImportDefReport = {
  kind: string;
  key: string;
  action: "create-draft" | "replace-draft" | "create" | "merge";
  migrated: boolean;
  errors: StudioValidationIssue[];
  applied: boolean;
  version?: number;
};

export type WorkflowImportReport = {
  mode: "dry-run" | "apply";
  defs: WorkflowImportDefReport[];
};

type JsonObject = Record<string, unknown>;

const createBodySchema = z.strictObject({
  key: definitionKeySchema,
  content: workflowDefinitionContentSchema,
});
const patchBodySchema = z.strictObject({
  content: workflowDefinitionContentSchema,
});
const validateBodySchema = z.strictObject({
  content: workflowDefinitionContentSchema,
});
const reviseBodySchema = z.strictObject({
  fromVersionId: z.string().uuid().optional(),
});
const purgeBodySchema = z.strictObject({ reason: z.string().trim().min(1) });
const listQuerySchema = z.strictObject({
  key: definitionKeySchema.optional(),
  view: z.enum(["active", "archived", "purged"]).optional(),
  status: z.enum(["draft", "published", "superseded"]).optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: z.string().optional(),
});

export type WorkflowDefinitionListQuery = z.infer<typeof listQuerySchema>;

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

function fingerprint(value: unknown): string {
  return createHash("sha256").update(stable(value)).digest("hex");
}

function dotPath(path: readonly (string | number)[]): string {
  return path.map(String).join(".");
}

function prefixedIssues(
  issues: readonly WorkflowValidationIssue[],
  base: string,
): StudioValidationIssue[] {
  return issues.map((item) =>
    issue(
      [base, dotPath(item.path)].filter(Boolean).join("."),
      item.code,
      item.message,
    ),
  );
}

function workflowValidationFailed(
  issues: readonly StudioValidationIssue[],
): HttpException {
  return new HttpException(
    {
      code: "VALIDATION_FAILED",
      message: "Workflow definition validation failed",
      details: issues,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

function workflowConflict(
  code: string,
  message: string,
  details?: unknown,
): HttpException {
  return new HttpException(
    { code, message, ...(details === undefined ? {} : { details }) },
    HttpStatus.CONFLICT,
  );
}

function workflowStateInvalid(
  attempted: string,
  current: string,
): HttpException {
  return workflowConflict(
    "WORKFLOW_DEF_STATE_INVALID",
    `Workflow definition cannot ${attempted} while ${current}`,
    { attempted, current },
  );
}

function workflowPublishConflict(): HttpException {
  return workflowConflict(
    "WORKFLOW_PUBLISH_CONFLICT",
    "Another publish won the singleton-published race for this workflow",
  );
}

function workflowIdempotencyConflict(): HttpException {
  return workflowConflict(
    "WORKFLOW_IDEMPOTENCY_CONFLICT",
    "Idempotency-Key was already used with a different request payload",
  );
}

function workflowKeyInUse(key: string): HttpException {
  return workflowConflict(
    "WORKFLOW_DEF_KEY_IN_USE",
    `Workflow definition key '${key}' is already in use across all visibility states`,
    { key },
  );
}

function workflowReferenced(count: number): HttpException {
  return workflowConflict(
    "WORKFLOW_DEF_REFERENCED",
    "Workflow definition is referenced by runtime instances and can never be hard-deleted",
    { references: [{ entity: "workflowInstance", count }] },
  );
}

function importInvalid(details: StudioValidationIssue[]): never {
  throw new HttpException(
    {
      code: "WORKFLOW_IMPORT_INVALID",
      message: "Workflow import bundle is malformed",
      details,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

function zodIssues(error: z.ZodError, base = ""): StudioValidationIssue[] {
  return error.issues.map((item) =>
    issue(
      [base, ...item.path.map(String)].filter(Boolean).join("."),
      "bad-value-type",
      item.message,
    ),
  );
}

function parseWith<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw workflowValidationFailed(zodIssues(parsed.error));
  return parsed.data;
}

function iso(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

type PortableVersion = {
  id: string;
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
  content: WorkflowDefinitionContent;
};

@Injectable()
export class WorkflowAdminService {
  constructor(
    @Inject(WorkflowRepository) private readonly repo: WorkflowRepository,
    @Inject(WorkflowCoreService) private readonly core: WorkflowCoreService,
    @Inject(StudioRepository) private readonly studioRepo: StudioRepository,
    @Inject(AuditWriter) private readonly auditWriter: AuditWriter,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  private async audit(
    tx: BusinessTx,
    actor: AuthPrincipal,
    meta: WorkflowRequestMeta,
    entry: Pick<
      AuditEntryInput,
      | "action"
      | "entityType"
      | "entityId"
      | "changedFields"
      | "previousValues"
      | "newValues"
    >,
  ): Promise<void> {
    await this.auditWriter.append(tx, this.tenantId(), {
      ...entry,
      actorId: actor.userId,
      actorType: "user",
      ...(meta.ip === undefined ? {} : { ip: meta.ip }),
      ...(meta.userAgent === undefined ? {} : { userAgent: meta.userAgent }),
      ...(meta.requestId === undefined ? {} : { requestId: meta.requestId }),
    });
  }

  private visibilityState(
    row: Pick<WorkflowDefinitionRow, "deletedAt" | "purgedAt">,
  ): "live" | "archived" | "purged" {
    if (row.purgedAt !== null) return "purged";
    if (row.deletedAt !== null) return "archived";
    return "live";
  }

  private assertNotPurged(
    row: Pick<WorkflowDefinitionRow, "deletedAt" | "purgedAt">,
    attempted: string,
  ): void {
    if (this.visibilityState(row) === "purged") {
      throw workflowStateInvalid(attempted, "purged");
    }
  }

  private assertLive(
    row: Pick<WorkflowDefinitionRow, "deletedAt" | "purgedAt">,
    attempted: string,
  ): void {
    const state = this.visibilityState(row);
    if (state !== "live") throw workflowStateInvalid(attempted, state);
  }

  private portableGraph(
    definition: WorkflowDefinitionRow,
    nodes: readonly WorkflowNodeRow[],
    transitions: readonly WorkflowTransitionRow[],
  ): WorkflowDefinitionContent {
    const keys = new Map(nodes.map((node) => [node.id, node.key]));
    return {
      definition: {
        name: definition.name,
        description: definition.description,
        type: definition.type,
        subjectType: definition.subjectType,
      },
      nodes: nodes.map((node) => ({
        key: node.key,
        type: node.type,
        config: node.config,
      })) as WorkflowDefinitionContent["nodes"],
      transitions: transitions.map((transition) => ({
        fromKey: keys.get(transition.fromNodeId) ?? "",
        toKey: keys.get(transition.toNodeId) ?? "",
        outcome: transition.outcome,
      })) as WorkflowDefinitionContent["transitions"],
    };
  }

  private async graphContent(
    tx: BusinessTx,
    version: WorkflowVersionRow,
  ): Promise<WorkflowDefinitionContent> {
    const rows = await this.repo.loadWorkflowGraphByVersionId(tx, version.id);
    if (rows === undefined) throw workflowNotFound("WorkflowDefinition");
    return this.portableGraph(rows.definition, rows.nodes, rows.transitions);
  }

  private async versionDetail(
    tx: BusinessTx,
    version: WorkflowVersionRow,
  ): Promise<PortableVersion> {
    return {
      id: version.id,
      version: version.version,
      status: version.status,
      schemaVersion: version.schemaVersion,
      publishedAt: version.publishedAt,
      publishedBy: version.publishedBy,
      createdAt: version.createdAt,
      updatedAt: version.updatedAt,
      createdBy: version.createdBy,
      deletedAt: version.deletedAt,
      purgedAt: version.purgedAt,
      content: await this.graphContent(tx, version),
    };
  }

  private async detailTx(
    tx: BusinessTx,
    definition: WorkflowDefinitionRow,
  ): Promise<{
    definition: WorkflowDefinitionRow;
    versions: PortableVersion[];
  }> {
    const versions = await this.repo.listWorkflowVersionsByDefinition(
      tx,
      definition.id,
    );
    return {
      definition,
      versions: await Promise.all(
        versions.map((version) => this.versionDetail(tx, version)),
      ),
    };
  }

  private async validateContent(
    tx: BusinessTx,
    content: unknown,
    base = "content",
  ): Promise<WorkflowDefinitionContent> {
    const validated = await this.core.validateDefinitionContent(tx, content);
    if (validated.issues.length > 0 || validated.value === undefined) {
      throw workflowValidationFailed(prefixedIssues(validated.issues, base));
    }
    return validated.value;
  }

  private async insertGraph(
    tx: BusinessTx,
    versionId: string,
    content: WorkflowDefinitionContent,
    actor: AuthPrincipal,
  ): Promise<void> {
    const ids = new Map<string, string>();
    for (const node of content.nodes) {
      const inserted = await this.repo.insertWorkflowNode(tx, {
        workflowVersionId: versionId,
        key: node.key,
        type: node.type,
        config: node.config,
        schemaVersion: SCHEMA_VERSIONS.workflow,
        createdBy: actor.userId,
      });
      ids.set(node.key, inserted.id);
    }
    for (const transition of content.transitions) {
      const fromNodeId = ids.get(transition.fromKey);
      const toNodeId = ids.get(transition.toKey);
      if (fromNodeId === undefined || toNodeId === undefined) {
        throw new Error(
          "validated workflow transition did not resolve its nodes",
        );
      }
      await this.repo.insertWorkflowTransition(tx, {
        workflowVersionId: versionId,
        fromNodeId,
        toNodeId,
        outcome: transition.outcome,
        schemaVersion: SCHEMA_VERSIONS.workflow,
        createdBy: actor.userId,
      });
    }
  }

  parseListQuery(query: unknown): WorkflowDefinitionListQuery {
    return parseWith(listQuerySchema, query);
  }

  async list(rawQuery: unknown, actor: AuthPrincipal) {
    const query = this.parseListQuery(rawQuery);
    const view = query.view ?? "active";
    if (view === "purged" && !actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
      throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
    }
    return this.repo.withTx(async (tx) => {
      let rows = await this.repo.listWorkflowDefinitions(tx);
      rows = rows.filter((row) =>
        view === "active"
          ? row.deletedAt === null && row.purgedAt === null
          : view === "archived"
            ? row.deletedAt !== null && row.purgedAt === null
            : row.purgedAt !== null,
      );
      if (query.key !== undefined) {
        rows = rows.filter((row) => row.key === query.key);
      }
      const summaries = [];
      for (const definition of rows) {
        const versions = await this.repo.listWorkflowVersionsByDefinition(
          tx,
          definition.id,
        );
        const draft = versions.find((version) => version.status === "draft");
        const published = versions.find(
          (version) => version.status === "published",
        );
        if (query.status === "draft" && draft === undefined) continue;
        if (query.status === "published" && published === undefined) continue;
        if (
          query.status === "superseded" &&
          !versions.some((version) => version.status === "superseded")
        ) {
          continue;
        }
        summaries.push({
          id: definition.id,
          key: definition.key,
          name: definition.name,
          description: definition.description,
          type: definition.type,
          subjectType: definition.subjectType,
          createdAt: definition.createdAt,
          updatedAt: definition.updatedAt,
          createdBy: definition.createdBy,
          deletedAt: definition.deletedAt,
          purgedAt: definition.purgedAt,
          latestVersion: Math.max(
            0,
            ...versions.map((version) => version.version),
          ),
          draftVersion:
            draft === undefined
              ? null
              : { id: draft.id, version: draft.version, status: draft.status },
          publishedVersion:
            published === undefined
              ? null
              : {
                  id: published.id,
                  version: published.version,
                  status: published.status,
                },
        });
      }
      const total = summaries.length;
      const offset =
        query.cursor === undefined
          ? 0
          : summaries.findIndex((row) => row.id === query.cursor) + 1;
      const limit = query.limit ?? 50;
      const items = summaries.slice(offset, offset + limit);
      return {
        items,
        total,
        nextCursor:
          offset + limit < summaries.length
            ? (items[items.length - 1]?.id ?? null)
            : null,
      };
    });
  }

  async get(id: string, actor: AuthPrincipal) {
    void actor;
    return this.repo.withTx(async (tx) => {
      const definition = await this.repo.findWorkflowDefinitionById(tx, id);
      if (definition === undefined)
        throw workflowNotFound("WorkflowDefinition");
      return this.detailTx(tx, definition);
    });
  }

  async validate(body: unknown) {
    const input = parseWith(validateBodySchema, body);
    return this.repo.withTx(async (tx) => {
      const validated = await this.core.validateDefinitionContent(
        tx,
        input.content,
      );
      return {
        valid: validated.issues.length === 0,
        issues: prefixedIssues(validated.issues, "content"),
      };
    });
  }

  async create(
    body: unknown,
    actor: AuthPrincipal,
    meta: WorkflowRequestMeta,
    idempotencyKey?: string,
  ) {
    const input = parseWith(createBodySchema, body);
    const fp = fingerprint({ op: "create", input });
    const id = await this.repo.withTx(async (tx) => {
      if (idempotencyKey !== undefined) {
        const replay = await this.repo.findWorkflowVersionByIdempotencyKey(
          tx,
          idempotencyKey,
        );
        if (replay !== undefined) {
          if (replay.idempotencyFingerprint !== fp) {
            throw workflowIdempotencyConflict();
          }
          return replay.workflowDefinitionId;
        }
      }
      const content = await this.validateContent(tx, input.content);
      const existing = await this.repo.findWorkflowDefinitionByKey(
        tx,
        input.key,
        true,
      );
      if (existing !== undefined) throw workflowKeyInUse(input.key);
      let definition: WorkflowDefinitionRow;
      try {
        definition = await this.repo.insertWorkflowDefinition(tx, {
          key: input.key,
          name: content.definition.name,
          description: content.definition.description,
          type: content.definition.type,
          subjectType: content.definition.subjectType,
          createdBy: actor.userId,
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw workflowKeyInUse(input.key);
        throw error;
      }
      const version = await this.repo.insertWorkflowVersion(tx, {
        workflowDefinitionId: definition.id,
        version: 1,
        schemaVersion: SCHEMA_VERSIONS.workflow,
        status: "draft",
        idempotencyKey: idempotencyKey ?? null,
        idempotencyFingerprint: idempotencyKey === undefined ? null : fp,
        createdBy: actor.userId,
      });
      await this.insertGraph(tx, version.id, content, actor);
      await this.audit(tx, actor, meta, {
        action: "workflow.definition.created",
        entityType: "workflowDefinition",
        entityId: definition.id,
        changedFields: ["key", "type", "subjectType", "version"],
        previousValues: {},
        newValues: {
          key: definition.key,
          type: definition.type,
          subjectType: definition.subjectType,
          version: 1,
          status: "draft",
        },
      });
      return definition.id;
    });
    return this.get(id, actor);
  }

  async patch(
    id: string,
    body: unknown,
    actor: AuthPrincipal,
    meta: WorkflowRequestMeta,
  ) {
    const input = parseWith(patchBodySchema, body);
    await this.repo.withTx(async (tx) => {
      const definition = await this.repo.findWorkflowDefinitionById(
        tx,
        id,
        true,
      );
      if (definition === undefined)
        throw workflowNotFound("WorkflowDefinition");
      this.assertNotPurged(definition, "patch");
      if (
        input.content.definition.type !== definition.type ||
        input.content.definition.subjectType !== definition.subjectType
      ) {
        throw workflowValidationFailed([
          issue(
            "content.definition.type",
            "immutable-identity",
            "workflow type/subjectType are logical identity and cannot be patched",
          ),
        ]);
      }
      const versions = await this.repo.listWorkflowVersionsByDefinition(
        tx,
        definition.id,
        true,
      );
      const draft = versions.find((version) => version.status === "draft");
      if (draft === undefined) {
        throw workflowStateInvalid("patch", "without-draft");
      }
      if (draft.purgedAt !== null)
        throw workflowStateInvalid("patch", "purged");
      const content = await this.validateContent(tx, input.content);
      if (
        definition.name !== content.definition.name ||
        definition.description !== content.definition.description
      ) {
        await this.repo.updateWorkflowDefinition(tx, definition.id, {
          updatedBy: actor.userId,
          name: content.definition.name,
          description: content.definition.description,
        });
      }
      await this.repo.deleteWorkflowGraphForVersion(tx, draft.id);
      await this.insertGraph(tx, draft.id, content, actor);
      await this.repo.updateWorkflowVersion(tx, draft.id, {
        updatedBy: actor.userId,
        schemaVersion: SCHEMA_VERSIONS.workflow,
      });
      await this.audit(tx, actor, meta, {
        action: "workflow.definition.updated",
        entityType: "workflowDefinition",
        entityId: definition.id,
        changedFields: ["name", "description", "draftGraph"],
        previousValues: {
          name: definition.name,
          description: definition.description,
          draftVersion: draft.version,
        },
        newValues: {
          name: content.definition.name,
          description: content.definition.description,
          draftVersion: draft.version,
        },
      });
    });
    return this.get(id, actor);
  }

  async revise(
    id: string,
    body: unknown,
    actor: AuthPrincipal,
    meta: WorkflowRequestMeta,
    idempotencyKey?: string,
  ) {
    const input = parseWith(reviseBodySchema, body ?? {});
    const fp = fingerprint({ op: "revise", definitionId: id, input });
    await this.repo.withTx(async (tx) => {
      if (idempotencyKey !== undefined) {
        const replay = await this.repo.findWorkflowVersionByIdempotencyKey(
          tx,
          idempotencyKey,
        );
        if (replay !== undefined) {
          if (replay.idempotencyFingerprint !== fp) {
            throw workflowIdempotencyConflict();
          }
          return;
        }
      }
      const definition = await this.repo.findWorkflowDefinitionById(
        tx,
        id,
        true,
      );
      if (definition === undefined)
        throw workflowNotFound("WorkflowDefinition");
      this.assertNotPurged(definition, "revise");
      const versions = await this.repo.listWorkflowVersionsByDefinition(
        tx,
        definition.id,
        true,
      );
      if (versions.some((version) => version.status === "draft")) {
        throw workflowStateInvalid("revise", "draft-exists");
      }
      const source =
        input.fromVersionId === undefined
          ? (versions.find((version) => version.status === "published") ??
            [...versions]
              .filter((version) => version.status === "superseded")
              .sort((a, b) => b.version - a.version)[0])
          : versions.find((version) => version.id === input.fromVersionId);
      if (
        source === undefined ||
        (source.status !== "published" && source.status !== "superseded")
      ) {
        throw workflowStateInvalid(
          "revise",
          "without-published-or-superseded-source",
        );
      }
      const content = await this.graphContent(tx, source);
      await this.validateContent(tx, content);
      const versionNumber =
        Math.max(...versions.map((version) => version.version)) + 1;
      let draft: WorkflowVersionRow;
      try {
        draft = await this.repo.insertWorkflowVersion(tx, {
          workflowDefinitionId: definition.id,
          version: versionNumber,
          schemaVersion: SCHEMA_VERSIONS.workflow,
          status: "draft",
          idempotencyKey: idempotencyKey ?? null,
          idempotencyFingerprint: idempotencyKey === undefined ? null : fp,
          createdBy: actor.userId,
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw workflowStateInvalid("revise", "draft-exists");
        }
        throw error;
      }
      await this.insertGraph(tx, draft.id, content, actor);
      await this.audit(tx, actor, meta, {
        action: "workflow.definition.updated",
        entityType: "workflowDefinition",
        entityId: definition.id,
        changedFields: ["version", "status"],
        previousValues: { sourceVersion: source.version },
        newValues: { version: versionNumber, status: "draft" },
      });
    });
    return this.get(id, actor);
  }

  async publish(id: string, actor: AuthPrincipal, meta: WorkflowRequestMeta) {
    await this.repo.withTx(async (tx) => {
      const initialDefinition = await this.repo.findWorkflowDefinitionById(
        tx,
        id,
      );
      if (initialDefinition === undefined)
        throw workflowNotFound("WorkflowDefinition");
      const initialVersions = await this.repo.listWorkflowVersionsByDefinition(
        tx,
        initialDefinition.id,
      );
      const initiallyHadDraft = initialVersions.some(
        (version) => version.status === "draft",
      );
      if (!initiallyHadDraft) {
        throw workflowStateInvalid("publish", "without-draft");
      }
      const definition = await this.repo.findWorkflowDefinitionById(
        tx,
        id,
        true,
      );
      if (definition === undefined)
        throw workflowNotFound("WorkflowDefinition");
      this.assertLive(definition, "publish");
      const versions = await this.repo.listWorkflowVersionsByDefinition(
        tx,
        definition.id,
        true,
      );
      const draft = versions.find((version) => version.status === "draft");
      if (draft === undefined) {
        if (versions.some((version) => version.status === "published")) {
          throw workflowPublishConflict();
        }
        throw workflowStateInvalid("publish", "without-draft");
      }
      await this.validateContent(tx, await this.graphContent(tx, draft));
      const incumbent = versions.find(
        (version) => version.status === "published",
      );
      if (incumbent !== undefined) {
        const superseded = await this.repo.updateWorkflowVersion(
          tx,
          incumbent.id,
          {
            updatedBy: actor.userId,
            status: "superseded",
            publishedAt: null,
            publishedBy: null,
          },
          "published",
        );
        if (superseded === undefined) throw workflowPublishConflict();
      }
      const publishedAt = new Date();
      let published;
      try {
        published = await this.repo.updateWorkflowVersion(
          tx,
          draft.id,
          {
            updatedBy: actor.userId,
            status: "published",
            schemaVersion: SCHEMA_VERSIONS.workflow,
            publishedAt,
            publishedBy: actor.userId,
          },
          "draft",
        );
      } catch (error) {
        if (isUniqueViolation(error)) throw workflowPublishConflict();
        throw error;
      }
      if (published === undefined) throw workflowPublishConflict();
      await this.audit(tx, actor, meta, {
        action: "workflow.definition.published",
        entityType: "workflowDefinition",
        entityId: definition.id,
        changedFields: ["status", "publishedAt", "publishedBy"],
        previousValues: { publishedVersion: incumbent?.version ?? null },
        newValues: {
          publishedVersion: draft.version,
          publishedAt: publishedAt.toISOString(),
          publishedBy: actor.userId,
        },
      });
    });
    return this.get(id, actor);
  }

  async unpublish(id: string, actor: AuthPrincipal, meta: WorkflowRequestMeta) {
    await this.repo.withTx(async (tx) => {
      const definition = await this.repo.findWorkflowDefinitionById(
        tx,
        id,
        true,
      );
      if (definition === undefined)
        throw workflowNotFound("WorkflowDefinition");
      this.assertNotPurged(definition, "unpublish");
      const versions = await this.repo.listWorkflowVersionsByDefinition(
        tx,
        definition.id,
        true,
      );
      const published = versions.find(
        (version) => version.status === "published",
      );
      if (published === undefined) {
        throw workflowStateInvalid("unpublish", "without-published");
      }
      const updated = await this.repo.updateWorkflowVersion(
        tx,
        published.id,
        {
          updatedBy: actor.userId,
          status: "superseded",
          publishedAt: null,
          publishedBy: null,
        },
        "published",
      );
      if (updated === undefined) {
        throw workflowStateInvalid("unpublish", "without-published");
      }
      await this.audit(tx, actor, meta, {
        action: "workflow.definition.unpublished",
        entityType: "workflowDefinition",
        entityId: definition.id,
        changedFields: ["status"],
        previousValues: { publishedVersion: published.version },
        newValues: {
          unpublishedVersion: published.version,
          status: "superseded",
        },
      });
    });
    return this.get(id, actor);
  }

  private async visibilityMutation(
    id: string,
    transition: "archive" | "restore" | "purge" | "unpurge",
    actor: AuthPrincipal,
    meta: WorkflowRequestMeta,
    reason?: string,
  ) {
    await this.repo.withTx(async (tx) => {
      const definition = await this.repo.findWorkflowDefinitionById(
        tx,
        id,
        true,
      );
      if (definition === undefined)
        throw workflowNotFound("WorkflowDefinition");
      const state = this.visibilityState(definition);
      const now = new Date();
      const versions = await this.repo.listWorkflowVersionsByDefinition(
        tx,
        definition.id,
        true,
      );
      if (transition === "archive") {
        if (state !== "live") throw workflowStateInvalid("archive", state);
        if (versions.some((version) => version.status === "published")) {
          throw workflowStateInvalid("archive", "published");
        }
        await this.repo.updateWorkflowDefinition(tx, id, {
          updatedBy: actor.userId,
          deletedAt: now,
          deletedBy: actor.userId,
        });
        for (const version of versions) {
          await this.repo.updateWorkflowVersion(tx, version.id, {
            updatedBy: actor.userId,
            deletedAt: now,
            deletedBy: actor.userId,
          });
        }
      } else if (transition === "restore") {
        if (state !== "archived") throw workflowStateInvalid("restore", state);
        await this.repo.updateWorkflowDefinition(tx, id, {
          updatedBy: actor.userId,
          deletedAt: null,
          deletedBy: null,
        });
        for (const version of versions) {
          await this.repo.updateWorkflowVersion(tx, version.id, {
            updatedBy: actor.userId,
            deletedAt: null,
            deletedBy: null,
          });
        }
      } else if (transition === "purge") {
        if (state !== "archived") throw workflowStateInvalid("purge", state);
        if (reason === undefined || reason.trim() === "") {
          throw workflowValidationFailed([
            issue("reason", "bad-value-type", "purge requires a reason"),
          ]);
        }
        await this.repo.updateWorkflowDefinition(tx, id, {
          updatedBy: actor.userId,
          purgedAt: now,
        });
        for (const version of versions) {
          await this.repo.updateWorkflowVersion(tx, version.id, {
            updatedBy: actor.userId,
            purgedAt: now,
          });
        }
      } else {
        if (state !== "purged") throw workflowStateInvalid("unpurge", state);
        if (!actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
          throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
        }
        await this.repo.updateWorkflowDefinition(tx, id, {
          updatedBy: actor.userId,
          purgedAt: null,
        });
        for (const version of versions) {
          await this.repo.updateWorkflowVersion(tx, version.id, {
            updatedBy: actor.userId,
            purgedAt: null,
          });
        }
      }
      await this.audit(tx, actor, meta, {
        action: `workflow.definition.${
          {
            archive: "archived",
            restore: "restored",
            purge: "purged",
            unpurge: "unpurged",
          }[transition]
        }`,
        entityType: "workflowDefinition",
        entityId: id,
        changedFields:
          transition === "archive" || transition === "restore"
            ? ["deletedAt"]
            : ["purgedAt"],
        previousValues: { visibility: state },
        newValues: {
          transition,
          ...(reason === undefined ? {} : { reason }),
        },
      });
    });
    return this.get(id, actor);
  }

  archive(id: string, actor: AuthPrincipal, meta: WorkflowRequestMeta) {
    return this.visibilityMutation(id, "archive", actor, meta);
  }

  restore(id: string, actor: AuthPrincipal, meta: WorkflowRequestMeta) {
    return this.visibilityMutation(id, "restore", actor, meta);
  }

  purge(
    id: string,
    body: unknown,
    actor: AuthPrincipal,
    meta: WorkflowRequestMeta,
  ) {
    const input = parseWith(purgeBodySchema, body);
    return this.visibilityMutation(id, "purge", actor, meta, input.reason);
  }

  unpurge(id: string, actor: AuthPrincipal, meta: WorkflowRequestMeta) {
    return this.visibilityMutation(id, "unpurge", actor, meta);
  }

  async hardDelete(
    id: string,
    actor: AuthPrincipal,
    meta: WorkflowRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const definition = await this.repo.findWorkflowDefinitionById(
        tx,
        id,
        true,
      );
      if (definition === undefined)
        throw workflowNotFound("WorkflowDefinition");
      let count = await this.repo.countWorkflowInstancesByDefinition(tx, id);
      if (
        count === 0 &&
        definition.type === "leave.request" &&
        definition.subjectType === "leaveRequest"
      ) {
        count += (await this.repo.listLegacyWorkflowInstances(tx, { limit: 1 }))
          .length;
      }
      if (count > 0) throw workflowReferenced(count);
      const detail = await this.detailTx(tx, definition);
      await this.audit(tx, actor, meta, {
        action: "workflow.definition.hard-deleted",
        entityType: "workflowDefinition",
        entityId: id,
        changedFields: ["hardDelete"],
        previousValues: { snapshot: detail },
        newValues: { hardDelete: true },
      });
      await this.repo.deleteWorkflowDefinition(tx, id);
      return { deleted: true as const, id };
    });
  }

  async exportEntries(tx: BusinessTx): Promise<JsonObject[]> {
    const entries: JsonObject[] = [];
    for (const definition of await this.repo.listWorkflowDefinitions(tx)) {
      if (definition.deletedAt !== null || definition.purgedAt !== null) {
        continue;
      }
      const versions = await this.repo.listWorkflowVersionsByDefinition(
        tx,
        definition.id,
      );
      const published = versions.find(
        (version) =>
          version.status === "published" &&
          version.deletedAt === null &&
          version.purgedAt === null,
      );
      if (published === undefined) continue;
      entries.push({
        kind: "workflow",
        key: definition.key,
        version: published.version,
        schemaVersion: published.schemaVersion,
        publishedAt: iso(published.publishedAt),
        content: await this.graphContent(tx, published),
      });
    }
    return entries;
  }

  async export(actor: AuthPrincipal, meta: WorkflowRequestMeta) {
    return this.repo.withTx(async (tx) => {
      const entries = await this.exportEntries(tx);
      const bundle = {
        formatVersion: 1,
        exportedAt: new Date().toISOString(),
        tenantId: this.tenantId(),
        defs: entries,
      };
      await this.audit(tx, actor, meta, {
        action: "workflow.definition.exported",
        entityType: "workflowDefinition",
        changedFields: ["kinds"],
        previousValues: {},
        newValues: { kinds: ["workflow"], count: entries.length },
      });
      return bundle;
    });
  }

  private parseImportBundle(body: unknown): {
    mode: "dry-run" | "apply";
    defs: unknown[];
    bundle: JsonObject;
  } {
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
    const shapeIssues: StudioValidationIssue[] = [];
    const keys = new Set(Object.keys(bundle));
    for (const key of ["formatVersion", "exportedAt", "tenantId", "defs"]) {
      if (!keys.has(key)) {
        shapeIssues.push(
          issue(`bundle.${key}`, "bad-value-type", `${key} is required`),
        );
      }
    }
    for (const key of keys) {
      if (!["formatVersion", "exportedAt", "tenantId", "defs"].includes(key)) {
        shapeIssues.push(
          issue(`bundle.${key}`, "bad-value-type", "unknown bundle field"),
        );
      }
    }
    if (bundle["formatVersion"] !== 1) {
      shapeIssues.push(
        issue(
          "bundle.formatVersion",
          "bad-value-type",
          "formatVersion must be the supported value 1",
        ),
      );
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
    return { mode, defs: bundle["defs"] as unknown[], bundle };
  }

  async import(
    body: unknown,
    actor: AuthPrincipal,
    meta: WorkflowRequestMeta,
    idempotencyKey?: string,
  ): Promise<WorkflowImportReport> {
    const parsed = this.parseImportBundle(body);
    if (parsed.mode === "dry-run") {
      try {
        return await this.repo.withTx(async (tx) => {
          const report = await this.executeImport(
            tx,
            parsed.defs,
            "dry-run",
            actor,
            meta,
            false,
          );
          throw { marker: "workflow-import-dry-run", report };
        });
      } catch (error) {
        if (isObject(error) && error["marker"] === "workflow-import-dry-run") {
          return error["report"] as WorkflowImportReport;
        }
        throw error;
      }
    }
    const fp = fingerprint({ mode: parsed.mode, bundle: parsed.bundle });
    return this.repo.withTx(async (tx) => {
      if (idempotencyKey !== undefined) {
        await this.studioRepo.lockStudioImportNames(tx, [
          `workflow-import-key:${idempotencyKey}`,
        ]);
        const existing = await this.studioRepo.findStudioImportOperation(
          tx,
          idempotencyKey,
        );
        if (existing !== undefined) {
          if (existing.idempotencyFingerprint !== fp) {
            throw workflowIdempotencyConflict();
          }
          return existing.result as WorkflowImportReport;
        }
      }
      const report = await this.executeImport(
        tx,
        parsed.defs,
        "apply",
        actor,
        meta,
        true,
      );
      if (idempotencyKey !== undefined) {
        await this.studioRepo.insertStudioImportOperation(tx, {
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
    meta: WorkflowRequestMeta,
    audit: boolean,
  ): Promise<WorkflowImportReport> {
    const lockNames: string[] = [];
    for (const raw of defs) {
      if (
        isObject(raw) &&
        typeof raw["kind"] === "string" &&
        typeof raw["key"] === "string"
      ) {
        lockNames.push(`def:${String(raw["kind"])}:${String(raw["key"])}`);
      }
    }
    await this.studioRepo.lockStudioImportNames(tx, lockNames);
    const reports: WorkflowImportDefReport[] = [];
    const seen = new Set<string>();
    for (const [index, raw] of defs.entries()) {
      const base = `bundle.defs.${index}`;
      const parsed = this.parseImportEntry(raw, base);
      if ("errors" in parsed) {
        reports[index] = parsed.report;
        continue;
      }
      const identity = `${parsed.entry.kind}:${parsed.entry.key}`;
      if (seen.has(identity)) {
        reports[index] = {
          kind: parsed.entry.kind,
          key: parsed.entry.key,
          action: "create-draft",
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
      const applied =
        parsed.entry.kind === "workflow"
          ? await this.importEntry(tx, parsed.entry, base, actor, meta, audit)
          : {
              kind: parsed.entry.kind,
              key: parsed.entry.key,
              action: "create-draft" as const,
              migrated: false,
              errors: [
                issue(
                  `${base}.kind`,
                  "unsupported-kind",
                  "the workflow import endpoint accepts only workflow definition entries",
                ),
              ],
              applied: false,
            };
      reports[index] =
        mode === "dry-run" ? { ...applied, applied: false } : applied;
    }
    return { mode, defs: defs.map((_, index) => reports[index]!) };
  }

  private parseImportEntry(
    raw: unknown,
    base: string,
  ):
    | {
        entry: {
          kind: string;
          key: string;
          version: number;
          schemaVersion: number;
          content: unknown;
        };
      }
    | { errors: true; report: WorkflowImportDefReport } {
    const errors: StudioValidationIssue[] = [];
    const obj = isObject(raw) ? raw : {};
    if (!isObject(raw)) {
      errors.push(
        issue(base, "bad-value-type", "definition entry must be an object"),
      );
    }
    const kind = typeof obj["kind"] === "string" ? obj["kind"] : "<invalid>";
    const key = typeof obj["key"] === "string" ? obj["key"] : "<invalid>";
    if (!definitionKeySchema.safeParse(key).success) {
      errors.push(
        issue(
          `${base}.key`,
          "bad-value-type",
          "key must use the definition-key grammar",
        ),
      );
    }
    if (!Number.isInteger(obj["version"]) || (obj["version"] as number) <= 0) {
      errors.push(
        issue(
          `${base}.version`,
          "bad-value-type",
          "version must be a positive integer",
        ),
      );
    }
    if (
      !Number.isInteger(obj["schemaVersion"]) ||
      (obj["schemaVersion"] as number) < 0
    ) {
      errors.push(
        issue(
          `${base}.schemaVersion`,
          "bad-value-type",
          "schemaVersion must be a non-negative integer",
        ),
      );
    }
    if (!isObject(obj["content"])) {
      errors.push(
        issue(`${base}.content`, "bad-value-type", "content must be an object"),
      );
    }
    if (errors.length > 0) {
      return {
        errors: true,
        report: {
          kind,
          key,
          action: "create-draft",
          migrated: false,
          errors,
          applied: false,
        },
      };
    }
    return {
      entry: {
        kind,
        key,
        version: obj["version"] as number,
        schemaVersion: obj["schemaVersion"] as number,
        content: obj["content"],
      },
    };
  }

  /** Apply ONE portable workflow entry as a draft revision. This is the only
   * import ingress — including for the built-in `leave.request` — so the
   * published built-in is never overwritten silently. */
  async importEntry(
    tx: BusinessTx,
    entry: {
      key: string;
      version: number;
      schemaVersion: number;
      content: unknown;
    },
    base: string,
    actor: AuthPrincipal,
    meta: WorkflowRequestMeta,
    audit: boolean,
  ): Promise<WorkflowImportDefReport> {
    let content = entry.content;
    const migrated = entry.schemaVersion < SCHEMA_VERSIONS.workflow;
    try {
      content = migrateDef("workflow", content, entry.schemaVersion);
      if (isObject(content) && "schemaVersion" in content) {
        const portable = { ...content };
        delete portable["schemaVersion"];
        content = portable;
      }
    } catch (error) {
      return {
        kind: "workflow",
        key: entry.key,
        action: "create-draft",
        migrated: false,
        errors: [
          issue(
            `${base}.schemaVersion`,
            isObject(error)
              ? String(error["code"] ?? "SCHEMA_VERSION_UNSUPPORTED")
              : "SCHEMA_VERSION_UNSUPPORTED",
            error instanceof Error
              ? error.message
              : "unsupported schema version",
          ),
        ],
        applied: false,
      };
    }
    const validated = await this.core.validateDefinitionContent(tx, content);
    if (validated.issues.length > 0 || validated.value === undefined) {
      return {
        kind: "workflow",
        key: entry.key,
        action: "create-draft",
        migrated,
        errors: prefixedIssues(validated.issues, `${base}.content`),
        applied: false,
      };
    }
    const value = validated.value;
    let definition = await this.repo.findWorkflowDefinitionByKey(
      tx,
      entry.key,
      true,
    );
    let createdDefinition = false;
    if (definition === undefined) {
      const typeHolder = (await this.repo.listWorkflowDefinitions(tx)).find(
        (row) => row.type === value.definition.type,
      );
      if (typeHolder !== undefined) {
        return {
          kind: "workflow",
          key: entry.key,
          action: "create-draft",
          migrated,
          errors: [
            issue(
              `${base}.content.definition.type`,
              "workflow-type-in-use",
              `workflow type '${value.definition.type}' is already bound to key '${typeHolder.key}'`,
            ),
          ],
          applied: false,
        };
      }
      definition = await this.repo.insertWorkflowDefinition(tx, {
        key: entry.key,
        name: value.definition.name,
        description: value.definition.description,
        type: value.definition.type,
        subjectType: value.definition.subjectType,
        createdBy: actor.userId,
      });
      createdDefinition = true;
    }
    if (
      definition.type !== value.definition.type ||
      definition.subjectType !== value.definition.subjectType
    ) {
      return {
        kind: "workflow",
        key: entry.key,
        action: "create-draft",
        migrated,
        errors: [
          issue(
            `${base}.content.definition.type`,
            "workflow-identity-mismatch",
            "the portable type/subjectType pair does not match the existing logical definition",
          ),
        ],
        applied: false,
      };
    }
    if (definition.purgedAt !== null) {
      return {
        kind: "workflow",
        key: entry.key,
        action: "create-draft",
        migrated,
        errors: [
          issue(
            `${base}.key`,
            "lifecycle-frozen",
            "a purged workflow definition occupies this key — purged rows are frozen",
          ),
        ],
        applied: false,
      };
    }
    const versions = await this.repo.listWorkflowVersionsByDefinition(
      tx,
      definition.id,
      true,
    );
    const draft = versions.find((version) => version.status === "draft");
    const action = draft === undefined ? "create-draft" : "replace-draft";
    let versionNumber: number;
    let versionId: string;
    if (draft !== undefined) {
      if (draft.purgedAt !== null) {
        return {
          kind: "workflow",
          key: entry.key,
          action,
          migrated,
          errors: [
            issue(
              `${base}.key`,
              "lifecycle-frozen",
              "a purged workflow draft is frozen",
            ),
          ],
          applied: false,
        };
      }
      versionNumber = draft.version;
      versionId = draft.id;
      await this.repo.deleteWorkflowGraphForVersion(tx, draft.id);
      await this.repo.updateWorkflowVersion(tx, draft.id, {
        updatedBy: actor.userId,
        schemaVersion: SCHEMA_VERSIONS.workflow,
      });
    } else {
      versionNumber = Math.max(
        0,
        ...versions.map((version) => version.version),
      );
      const inserted = await this.repo.insertWorkflowVersion(tx, {
        workflowDefinitionId: definition.id,
        version: versionNumber + 1,
        schemaVersion: SCHEMA_VERSIONS.workflow,
        status: "draft",
        createdBy: actor.userId,
      });
      versionNumber += 1;
      versionId = inserted.id;
    }
    await this.insertGraph(tx, versionId, value, actor);
    if (
      definition.name !== value.definition.name ||
      definition.description !== value.definition.description
    ) {
      await this.repo.updateWorkflowDefinition(tx, definition.id, {
        updatedBy: actor.userId,
        name: value.definition.name,
        description: value.definition.description,
      });
    }
    if (audit) {
      await this.audit(tx, actor, meta, {
        action: createdDefinition
          ? "workflow.definition.created"
          : "workflow.definition.updated",
        entityType: "workflowDefinition",
        entityId: definition.id,
        changedFields: ["key", "version", "status"],
        previousValues:
          draft === undefined ? {} : { draftVersion: draft.version },
        newValues: {
          key: entry.key,
          version: versionNumber,
          status: "draft",
          imported: true,
        },
      });
    }
    return {
      kind: "workflow",
      key: entry.key,
      action,
      migrated,
      errors: [],
      applied: true,
      version: versionNumber,
    };
  }
}
