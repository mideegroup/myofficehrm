import { createHash } from "node:crypto";

import { HttpException, Inject, Injectable } from "@nestjs/common";
import { z } from "zod";

import {
  isUniqueViolation,
  type ReportDefinitionRow as ReportDefinitionRowLike,
} from "@myofficehrm/db-business";
import {
  REPORT_DATA_SOURCE_REGISTRY,
  SCHEMA_VERSIONS,
  definitionKeySchema,
  migrateDef,
  reportDefinitionContentSchema,
  validateReportDefinitionForPublish,
  type ReportDefinitionContent,
  type ReportValidationIssue,
} from "@myofficehrm/studio-schemas";

import { AuditWriter, type AuditEntryInput } from "../audit/audit-writer.js";
import { permissionDenied } from "../auth/errors.js";
import type { AuthPrincipal } from "../auth/principal.js";
import type { BusinessTx } from "../db/tenant-executor.js";
import { SEED_SYSADMIN_ROLE_KEY } from "../org/org.repository.js";
import type { StudioValidationIssue } from "../studio/studio.errors.js";
import { StudioRepository } from "../studio/studio.repository.js";
import { TenantContext } from "../tenancy/tenant-context.js";

import {
  reportDefKeyInUse,
  reportDefReferenced,
  reportDefStateInvalid,
  reportIdempotencyConflict,
  reportImportInvalid,
  reportNotFound,
  reportPublishConflict,
  reportValidationFailed,
} from "./report.errors.js";
import { ReportRepository } from "./report.repository.js";

export type ReportRequestMeta = {
  ip?: string | undefined;
  userAgent?: string | undefined;
  requestId?: string | undefined;
};

export type ReportImportDefReport = {
  kind: string;
  key: string;
  action: "create-draft" | "replace-draft" | "create" | "merge";
  migrated: boolean;
  errors: StudioValidationIssue[];
  applied: boolean;
  version?: number;
};

export type ReportImportReport = {
  mode: "dry-run" | "apply";
  defs: ReportImportDefReport[];
};

type JsonObject = Record<string, unknown>;

const createBodySchema = z.strictObject({
  key: definitionKeySchema,
  name: z.string().trim().min(1).max(200),
  description: z.string().max(1000).optional(),
  content: reportDefinitionContentSchema,
});
const patchBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(1000).nullable().optional(),
  content: reportDefinitionContentSchema,
});
const validateBodySchema = z.strictObject({
  content: reportDefinitionContentSchema,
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

export type ReportDefinitionListQuery = z.infer<typeof listQuerySchema>;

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
  issues: readonly ReportValidationIssue[],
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
  if (!parsed.success) throw reportValidationFailed(zodIssues(parsed.error));
  return parsed.data;
}

function iso(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

/** Portable-entry `name`/`description` metadata — row columns riding as
 *  entry-level fields, never payload grammar. Shared by BOTH import
 *  endpoints (the dedicated report import and the studio bundle import)
 *  so a bundle round-trip can never silently drop or reshape them: the
 *  studio parse used to reconstruct entries without these fields, which
 *  defaulted imported drafts to key-as-name with no description. */
export function parseReportEntryMetadata(
  obj: Record<string, unknown>,
  base: string,
): {
  name?: string | undefined;
  description?: string | null | undefined;
  issues: StudioValidationIssue[];
} {
  const issues: StudioValidationIssue[] = [];
  const nameValue = obj["name"];
  const descriptionValue = obj["description"];
  if (
    nameValue !== undefined &&
    (typeof nameValue !== "string" ||
      nameValue.trim() === "" ||
      nameValue.length > 200)
  ) {
    issues.push(
      issue(
        `${base}.name`,
        "bad-value-type",
        "name must be bounded display text when present",
      ),
    );
  }
  if (
    descriptionValue !== undefined &&
    descriptionValue !== null &&
    (typeof descriptionValue !== "string" || descriptionValue.length > 1000)
  ) {
    issues.push(
      issue(
        `${base}.description`,
        "bad-value-type",
        "description must be bounded display text when present",
      ),
    );
  }
  return {
    name: typeof nameValue === "string" ? nameValue : undefined,
    description:
      typeof descriptionValue === "string" || descriptionValue === null
        ? (descriptionValue as string | null)
        : undefined,
    issues,
  };
}

/**
 * §15.1's definition administration — the workflow §9.2 lifecycle applied
 * to the parentless report row family (§11.1: canon names no logical
 * parent entity, so the logical definition IS the key's version chain).
 * Every verb resolves the addressed row, then operates on the whole
 * family: drafts mutable, published immutable, publish validates the
 * complete payload and supersedes the incumbent in one transaction,
 * revise copies a version forward, unpublish demotes to superseded.
 * Import ingress is draft-only — a published report is never overwritten
 * because the published version is the executable contract.
 */
@Injectable()
export class ReportAdminService {
  constructor(
    @Inject(ReportRepository) private readonly repo: ReportRepository,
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
    meta: ReportRequestMeta,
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

  private visibilityState(row: {
    deletedAt: Date | null;
    purgedAt: Date | null;
  }): "live" | "archived" | "purged" {
    if (row.purgedAt !== null) return "purged";
    if (row.deletedAt !== null) return "archived";
    return "live";
  }

  /** The portable validation envelope is ASSEMBLED from the row's two
   *  fields — `dataSource` is the indexed column, `definition` the §12.2
   *  payload (the same assembly the T7 runtime revalidation performs). */
  private contentOf(row: {
    dataSource: string;
    definition: unknown;
  }): ReportDefinitionContent {
    return {
      dataSource: row.dataSource,
      definition: row.definition,
    } as ReportDefinitionContent;
  }

  /** Publish-grade validation against the live registry context — unknown
   *  columns/operators/permissions are hard rejects here (§12.3); the
   *  runtime degradation posture is T7's execution-time revalidation. */
  private async validateContent(
    tx: BusinessTx,
    content: unknown,
    base = "content",
  ): Promise<ReportDefinitionContent> {
    const [permissionKeys, customFieldDefinitions] = await Promise.all([
      this.studioRepo.listPermissionKeys(tx),
      this.studioRepo.listCustomFieldDefinitions(tx),
    ]);
    const result = validateReportDefinitionForPublish(content, {
      dataSources: REPORT_DATA_SOURCE_REGISTRY,
      permissionKeys,
      customFieldDefinitions: customFieldDefinitions as never,
    });
    if (!result.valid) {
      throw reportValidationFailed(prefixedIssues(result.issues, base));
    }
    return content as ReportDefinitionContent;
  }

  /** Diagnostics-only validation — the validate route's honest answer:
   *  issues path-mapped, never a throw, so the editor renders them inline. */
  private async diagnose(
    tx: BusinessTx,
    content: unknown,
    base = "content",
  ): Promise<StudioValidationIssue[]> {
    const [permissionKeys, customFieldDefinitions] = await Promise.all([
      this.studioRepo.listPermissionKeys(tx),
      this.studioRepo.listCustomFieldDefinitions(tx),
    ]);
    const result = validateReportDefinitionForPublish(content, {
      dataSources: REPORT_DATA_SOURCE_REGISTRY,
      permissionKeys,
      customFieldDefinitions: customFieldDefinitions as never,
    });
    return prefixedIssues(result.issues, base);
  }

  private async familyOf(tx: BusinessTx, key: string, forUpdate = false) {
    return this.repo.listDefinitionsByKey(tx, key, forUpdate);
  }

  /** Resolve the addressed row, then its key family — `:id` in the route
   *  grammar is any version row of the logical definition. */
  private async resolveFamily(tx: BusinessTx, id: string, forUpdate = false) {
    const row = await this.repo.findDefinition(tx, id, forUpdate);
    if (row === undefined) throw reportNotFound();
    const family = await this.familyOf(tx, row.key, forUpdate);
    return { row, family };
  }

  private familyDetail(family: readonly ReportDefinitionRowLike[]) {
    const sorted = [...family].sort((a, b) => a.version - b.version);
    const latest = sorted[sorted.length - 1]!;
    return {
      definition: {
        id: latest.id,
        key: latest.key,
        name: latest.name,
        description: latest.description,
        dataSource: latest.dataSource,
        createdAt: latest.createdAt,
        updatedAt: latest.updatedAt,
        createdBy: latest.createdBy,
        deletedAt: latest.deletedAt,
        purgedAt: latest.purgedAt,
        latestVersion: latest.version,
      },
      versions: sorted.map((row) => ({
        id: row.id,
        version: row.version,
        status: row.status,
        schemaVersion: row.schemaVersion,
        name: row.name,
        description: row.description,
        dataSource: row.dataSource,
        publishedAt: row.publishedAt,
        publishedBy: row.publishedBy,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        createdBy: row.createdBy,
        deletedAt: row.deletedAt,
        purgedAt: row.purgedAt,
        content: this.contentOf(row),
      })),
    };
  }

  parseListQuery(query: unknown): ReportDefinitionListQuery {
    return parseWith(listQuerySchema, query);
  }

  async list(rawQuery: unknown, actor: AuthPrincipal) {
    const query = this.parseListQuery(rawQuery);
    const view = query.view ?? "active";
    if (view === "purged" && !actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
      throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
    }
    return this.repo.withTx(async (tx) => {
      const rows = await this.repo.listDefinitions(tx);
      const families = new Map<string, ReportDefinitionRowLike[]>();
      for (const row of rows) {
        const list = families.get(row.key) ?? [];
        list.push(row);
        families.set(row.key, list);
      }
      const summaries = [];
      for (const family of families.values()) {
        const detail = this.familyDetail(family);
        const representative = detail.definition;
        const state = this.visibilityState(representative);
        if (
          view === "active"
            ? state !== "live"
            : view === "archived"
              ? state !== "archived"
              : state !== "purged"
        ) {
          continue;
        }
        if (query.key !== undefined && representative.key !== query.key) {
          continue;
        }
        const draft = family.find((row) => row.status === "draft");
        const published = family.find((row) => row.status === "published");
        if (query.status === "draft" && draft === undefined) continue;
        if (query.status === "published" && published === undefined) continue;
        if (
          query.status === "superseded" &&
          !family.some((row) => row.status === "superseded")
        ) {
          continue;
        }
        summaries.push({
          ...representative,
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
      const { family } = await this.resolveFamily(tx, id);
      return this.familyDetail(family);
    });
  }

  async validate(body: unknown) {
    const input = parseWith(validateBodySchema, body);
    return this.repo.withTx(async (tx) => {
      const issues = await this.diagnose(tx, input.content);
      return { valid: issues.length === 0, issues };
    });
  }

  async create(
    body: unknown,
    actor: AuthPrincipal,
    meta: ReportRequestMeta,
    idempotencyKey?: string,
  ) {
    const input = parseWith(createBodySchema, body);
    const fp = fingerprint({ op: "create", input });
    const id = await this.repo.withTx(async (tx) => {
      if (idempotencyKey !== undefined) {
        const replay = await this.repo.findDefinitionByIdempotencyKey(
          tx,
          idempotencyKey,
        );
        if (replay !== undefined) {
          if (replay.idempotencyFingerprint !== fp) {
            throw reportIdempotencyConflict();
          }
          return replay.id;
        }
      }
      const content = await this.validateContent(tx, input.content);
      const existing = await this.repo.findDefinitionByKey(tx, input.key, true);
      if (existing !== undefined) throw reportDefKeyInUse(input.key);
      let definition: ReportDefinitionRowLike;
      try {
        definition = await this.repo.insertDefinition(tx, {
          key: input.key,
          version: 1,
          schemaVersion: SCHEMA_VERSIONS.report,
          status: "draft",
          name: input.name,
          description: input.description ?? null,
          dataSource: content.dataSource,
          definition: content.definition,
          publishedAt: null,
          publishedBy: null,
          idempotencyKey: idempotencyKey ?? null,
          idempotencyFingerprint: idempotencyKey === undefined ? null : fp,
          createdBy: actor.userId,
        });
      } catch (error) {
        if (isUniqueViolation(error)) throw reportDefKeyInUse(input.key);
        throw error;
      }
      await this.audit(tx, actor, meta, {
        action: "report.definition.created",
        entityType: "reportDefinition",
        entityId: definition.id,
        changedFields: ["key", "dataSource", "version"],
        previousValues: {},
        newValues: {
          key: definition.key,
          dataSource: definition.dataSource,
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
    meta: ReportRequestMeta,
  ) {
    const input = parseWith(patchBodySchema, body);
    await this.repo.withTx(async (tx) => {
      const { family } = await this.resolveFamily(tx, id, true);
      const head = family[family.length - 1]!;
      if (this.visibilityState(head) === "purged") {
        throw reportDefStateInvalid("patch", "purged");
      }
      const draft = family.find((row) => row.status === "draft");
      if (draft === undefined) {
        throw reportDefStateInvalid("patch", "without-draft");
      }
      if (draft.purgedAt !== null)
        throw reportDefStateInvalid("patch", "purged");
      const content = await this.validateContent(tx, input.content);
      await this.repo.updateDefinition(tx, draft.id, {
        updatedBy: actor.userId,
        name: input.name ?? draft.name,
        description:
          input.description === undefined
            ? draft.description
            : input.description,
        dataSource: content.dataSource,
        definition: content.definition,
        schemaVersion: SCHEMA_VERSIONS.report,
      });
      await this.audit(tx, actor, meta, {
        action: "report.definition.updated",
        entityType: "reportDefinition",
        entityId: draft.id,
        changedFields: ["name", "description", "dataSource", "definition"],
        previousValues: {
          name: draft.name,
          description: draft.description,
          dataSource: draft.dataSource,
          draftVersion: draft.version,
        },
        newValues: {
          name: input.name ?? draft.name,
          description:
            input.description === undefined
              ? draft.description
              : input.description,
          dataSource: content.dataSource,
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
    meta: ReportRequestMeta,
    idempotencyKey?: string,
  ) {
    const input = parseWith(reviseBodySchema, body ?? {});
    const fp = fingerprint({ op: "revise", definitionId: id, input });
    await this.repo.withTx(async (tx) => {
      if (idempotencyKey !== undefined) {
        const replay = await this.repo.findDefinitionByIdempotencyKey(
          tx,
          idempotencyKey,
        );
        if (replay !== undefined) {
          if (replay.idempotencyFingerprint !== fp) {
            throw reportIdempotencyConflict();
          }
          return;
        }
      }
      const { family } = await this.resolveFamily(tx, id, true);
      const head = family[family.length - 1]!;
      if (this.visibilityState(head) === "purged") {
        throw reportDefStateInvalid("revise", "purged");
      }
      if (family.some((row) => row.status === "draft")) {
        throw reportDefStateInvalid("revise", "draft-exists");
      }
      const source =
        input.fromVersionId === undefined
          ? (family.find((row) => row.status === "published") ??
            [...family]
              .filter((row) => row.status === "superseded")
              .sort((a, b) => b.version - a.version)[0])
          : family.find((row) => row.id === input.fromVersionId);
      if (
        source === undefined ||
        (source.status !== "published" && source.status !== "superseded")
      ) {
        throw reportDefStateInvalid(
          "revise",
          "without-published-or-superseded-source",
        );
      }
      // The copy-forward is deliberately VERBATIM — no registry validation
      // gates revision. A draft is inert until publish, and both draft-save
      // and publish revalidate fully; gating revision on live-registry
      // validity would dead-end exactly the definitions revision exists to
      // rescue (a custom field deactivated since publication can never be
      // removed when no draft can be created to edit). The archived-state
      // inheritance is the parentless-family analogue of the workflow
      // parent row carrying lifecycle: without it, revising an archived
      // family would mint a LIVE head under report:write and silently
      // reactivate the family — bypassing report:restore.
      const content = this.contentOf(source);
      const versionNumber = Math.max(...family.map((row) => row.version)) + 1;
      try {
        await this.repo.insertDefinition(tx, {
          key: head.key,
          version: versionNumber,
          schemaVersion: SCHEMA_VERSIONS.report,
          status: "draft",
          name: source.name,
          description: source.description,
          dataSource: content.dataSource,
          definition: content.definition,
          publishedAt: null,
          publishedBy: null,
          idempotencyKey: idempotencyKey ?? null,
          idempotencyFingerprint: idempotencyKey === undefined ? null : fp,
          createdBy: actor.userId,
          deletedAt: head.deletedAt,
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw reportDefStateInvalid("revise", "draft-exists");
        }
        throw error;
      }
      await this.audit(tx, actor, meta, {
        action: "report.definition.updated",
        entityType: "reportDefinition",
        entityId: head.id,
        changedFields: ["version", "status"],
        previousValues: { sourceVersion: source.version },
        newValues: { version: versionNumber, status: "draft" },
      });
    });
    return this.get(id, actor);
  }

  async publish(id: string, actor: AuthPrincipal, meta: ReportRequestMeta) {
    await this.repo.withTx(async (tx) => {
      const initial = await this.resolveFamily(tx, id);
      const initiallyHadDraft = initial.family.some(
        (row) => row.status === "draft",
      );
      if (!initiallyHadDraft) {
        throw reportDefStateInvalid("publish", "without-draft");
      }
      const { family } = await this.resolveFamily(tx, id, true);
      const head = family[family.length - 1]!;
      if (this.visibilityState(head) !== "live") {
        throw reportDefStateInvalid("publish", this.visibilityState(head));
      }
      const draft = family.find((row) => row.status === "draft");
      if (draft === undefined) {
        if (family.some((row) => row.status === "published")) {
          throw reportPublishConflict();
        }
        throw reportDefStateInvalid("publish", "without-draft");
      }
      // Publish validates the COMPLETE payload (§11.2) — a registry-shrunk
      // draft cannot ship; the runtime degradation posture is execution's.
      await this.validateContent(tx, this.contentOf(draft));
      const incumbent = family.find((row) => row.status === "published");
      if (incumbent !== undefined) {
        const superseded = await this.repo.updateDefinition(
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
        if (superseded === undefined) throw reportPublishConflict();
      }
      const publishedAt = new Date();
      let published;
      try {
        published = await this.repo.updateDefinition(
          tx,
          draft.id,
          {
            updatedBy: actor.userId,
            status: "published",
            schemaVersion: SCHEMA_VERSIONS.report,
            publishedAt,
            publishedBy: actor.userId,
          },
          "draft",
        );
      } catch (error) {
        if (isUniqueViolation(error)) throw reportPublishConflict();
        throw error;
      }
      if (published === undefined) throw reportPublishConflict();
      await this.audit(tx, actor, meta, {
        action: "report.definition.published",
        entityType: "reportDefinition",
        entityId: draft.id,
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

  async unpublish(id: string, actor: AuthPrincipal, meta: ReportRequestMeta) {
    await this.repo.withTx(async (tx) => {
      const { family } = await this.resolveFamily(tx, id, true);
      const head = family[family.length - 1]!;
      if (this.visibilityState(head) === "purged") {
        throw reportDefStateInvalid("unpublish", "purged");
      }
      const published = family.find((row) => row.status === "published");
      if (published === undefined) {
        throw reportDefStateInvalid("unpublish", "without-published");
      }
      const updated = await this.repo.updateDefinition(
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
        throw reportDefStateInvalid("unpublish", "without-published");
      }
      await this.audit(tx, actor, meta, {
        action: "report.definition.unpublished",
        entityType: "reportDefinition",
        entityId: published.id,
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
    meta: ReportRequestMeta,
    reason?: string,
  ) {
    await this.repo.withTx(async (tx) => {
      const { family } = await this.resolveFamily(tx, id, true);
      const head = family[family.length - 1]!;
      const state = this.visibilityState(head);
      const now = new Date();
      if (transition === "archive") {
        if (state !== "live") throw reportDefStateInvalid("archive", state);
        if (family.some((row) => row.status === "published")) {
          throw reportDefStateInvalid("archive", "published");
        }
        for (const row of family) {
          await this.repo.updateDefinition(tx, row.id, {
            updatedBy: actor.userId,
            deletedAt: now,
            deletedBy: actor.userId,
          });
        }
      } else if (transition === "restore") {
        if (state !== "archived") throw reportDefStateInvalid("restore", state);
        for (const row of family) {
          await this.repo.updateDefinition(tx, row.id, {
            updatedBy: actor.userId,
            deletedAt: null,
            deletedBy: null,
          });
        }
      } else if (transition === "purge") {
        if (state !== "archived") throw reportDefStateInvalid("purge", state);
        if (reason === undefined || reason.trim() === "") {
          throw reportValidationFailed([
            issue("reason", "bad-value-type", "purge requires a reason"),
          ]);
        }
        for (const row of family) {
          await this.repo.updateDefinition(tx, row.id, {
            updatedBy: actor.userId,
            purgedAt: now,
          });
        }
      } else {
        if (state !== "purged") throw reportDefStateInvalid("unpurge", state);
        if (!actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
          throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
        }
        for (const row of family) {
          await this.repo.updateDefinition(tx, row.id, {
            updatedBy: actor.userId,
            purgedAt: null,
          });
        }
      }
      await this.audit(tx, actor, meta, {
        action: `report.definition.${
          {
            archive: "archived",
            restore: "restored",
            purge: "purged",
            unpurge: "unpurged",
          }[transition]
        }`,
        entityType: "reportDefinition",
        entityId: head.id,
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

  archive(id: string, actor: AuthPrincipal, meta: ReportRequestMeta) {
    return this.visibilityMutation(id, "archive", actor, meta);
  }

  restore(id: string, actor: AuthPrincipal, meta: ReportRequestMeta) {
    return this.visibilityMutation(id, "restore", actor, meta);
  }

  purge(
    id: string,
    body: unknown,
    actor: AuthPrincipal,
    meta: ReportRequestMeta,
  ) {
    const input = parseWith(purgeBodySchema, body);
    return this.visibilityMutation(id, "purge", actor, meta, input.reason);
  }

  unpurge(id: string, actor: AuthPrincipal, meta: ReportRequestMeta) {
    return this.visibilityMutation(id, "unpurge", actor, meta);
  }

  /** The §10 zero-reference gate: report executions RESTRICT their pinned
   *  version row, so ANY execution anywhere in the family freezes the
   *  logical definition forever — the audit snapshot writes before the
   *  physical delete exactly like workflow. */
  async hardDelete(id: string, actor: AuthPrincipal, meta: ReportRequestMeta) {
    return this.repo.withTx(async (tx) => {
      const { family } = await this.resolveFamily(tx, id, true);
      const head = family[family.length - 1]!;
      const count = await this.repo.countExecutionsByDefinitionIds(
        tx,
        family.map((row) => row.id),
      );
      if (count > 0) throw reportDefReferenced(count);
      const detail = this.familyDetail(family);
      await this.audit(tx, actor, meta, {
        action: "report.definition.hard-deleted",
        entityType: "reportDefinition",
        entityId: head.id,
        changedFields: ["hardDelete"],
        previousValues: { snapshot: detail },
        newValues: { hardDelete: true },
      });
      for (const row of family) {
        await this.repo.deleteDefinition(tx, row.id);
      }
      return { deleted: true as const, id };
    });
  }

  /** Portable entries — published versions only, name/description riding
   *  as entry-level metadata (they are row columns, never payload grammar),
   *  zero tenant identity anywhere in the portable content. */
  async exportEntries(tx: BusinessTx): Promise<JsonObject[]> {
    const entries: JsonObject[] = [];
    const rows = await this.repo.listDefinitions(tx);
    for (const row of rows) {
      if (
        row.status !== "published" ||
        row.deletedAt !== null ||
        row.purgedAt !== null
      ) {
        continue;
      }
      entries.push({
        kind: "report",
        key: row.key,
        version: row.version,
        schemaVersion: row.schemaVersion,
        publishedAt: iso(row.publishedAt),
        name: row.name,
        description: row.description,
        content: this.contentOf(row),
      });
    }
    return entries;
  }

  async export(actor: AuthPrincipal, meta: ReportRequestMeta) {
    return this.repo.withTx(async (tx) => {
      const entries = await this.exportEntries(tx);
      const bundle = {
        formatVersion: 1,
        exportedAt: new Date().toISOString(),
        tenantId: this.tenantId(),
        defs: entries,
      };
      await this.audit(tx, actor, meta, {
        action: "report.definition.exported",
        entityType: "reportDefinition",
        changedFields: ["kinds"],
        previousValues: {},
        newValues: { kinds: ["report"], count: entries.length },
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
      reportImportInvalid([
        issue("body", "bad-value-type", "import body must be an object"),
      ]);
    }
    const mode = body["mode"];
    if (mode !== "dry-run" && mode !== "apply") {
      reportImportInvalid([
        issue("mode", "bad-value-type", "mode must be dry-run or apply"),
      ]);
    }
    const bundle = body["bundle"];
    if (!isObject(bundle)) {
      reportImportInvalid([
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
    if (shapeIssues.length > 0) reportImportInvalid(shapeIssues);
    return { mode, defs: bundle["defs"] as unknown[], bundle };
  }

  async import(
    body: unknown,
    actor: AuthPrincipal,
    meta: ReportRequestMeta,
    idempotencyKey?: string,
  ): Promise<ReportImportReport> {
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
          throw { marker: "report-import-dry-run", report };
        });
      } catch (error) {
        if (isObject(error) && error["marker"] === "report-import-dry-run") {
          return error["report"] as ReportImportReport;
        }
        throw error;
      }
    }
    const fp = fingerprint({ mode: parsed.mode, bundle: parsed.bundle });
    return this.repo.withTx(async (tx) => {
      if (idempotencyKey !== undefined) {
        await this.studioRepo.lockStudioImportNames(tx, [
          `report-import-key:${idempotencyKey}`,
        ]);
        const existing = await this.studioRepo.findStudioImportOperation(
          tx,
          idempotencyKey,
        );
        if (existing !== undefined) {
          if (existing.idempotencyFingerprint !== fp) {
            throw reportIdempotencyConflict();
          }
          return existing.result as ReportImportReport;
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
    meta: ReportRequestMeta,
    audit: boolean,
  ): Promise<ReportImportReport> {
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
    const reports: ReportImportDefReport[] = [];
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
        parsed.entry.kind === "report"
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
                  "the report import endpoint accepts only report definition entries",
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
          name?: string | undefined;
          description?: string | null | undefined;
          content: unknown;
        };
      }
    | { errors: true; report: ReportImportDefReport } {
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
    const metadata = parseReportEntryMetadata(obj, base);
    errors.push(...metadata.issues);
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
        name: metadata.name,
        description: metadata.description,
        content: obj["content"],
      },
    };
  }

  /** Apply ONE portable report entry as a draft — the ONLY import ingress.
   *  A published version is never overwritten: a same-key family with no
   *  draft gains one (create-draft), an existing draft is replaced
   *  (replace-draft), and published/superseded rows sit untouched. */
  async importEntry(
    tx: BusinessTx,
    entry: {
      key: string;
      version: number;
      schemaVersion: number;
      name?: string | undefined;
      description?: string | null | undefined;
      content: unknown;
    },
    base: string,
    actor: AuthPrincipal,
    meta: ReportRequestMeta,
    audit: boolean,
  ): Promise<ReportImportDefReport> {
    let content = entry.content;
    const migrated = entry.schemaVersion < SCHEMA_VERSIONS.report;
    try {
      content = migrateDef("report", content, entry.schemaVersion);
      if (isObject(content) && "schemaVersion" in content) {
        const portable = { ...content };
        delete portable["schemaVersion"];
        content = portable;
      }
    } catch (error) {
      return {
        kind: "report",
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
    let validated: ReportDefinitionContent;
    try {
      validated = await this.validateContent(tx, content, `${base}.content`);
    } catch (error) {
      if (error instanceof HttpException) {
        const response = error.getResponse();
        const details = isObject(response) ? response["details"] : undefined;
        return {
          kind: "report",
          key: entry.key,
          action: "create-draft",
          migrated,
          errors: Array.isArray(details)
            ? (details as StudioValidationIssue[])
            : [
                issue(
                  `${base}.content`,
                  "bad-value-type",
                  "report definition validation failed",
                ),
              ],
          applied: false,
        };
      }
      throw error;
    }
    const name = entry.name ?? entry.key;
    const description = entry.description ?? null;
    const existing = await this.repo.findDefinitionByKey(tx, entry.key, true);
    if (existing !== undefined && existing.purgedAt !== null) {
      return {
        kind: "report",
        key: entry.key,
        action: "create-draft",
        migrated,
        errors: [
          issue(
            `${base}.key`,
            "lifecycle-frozen",
            "a purged report definition occupies this key — purged rows are frozen",
          ),
        ],
        applied: false,
      };
    }
    const family =
      existing === undefined ? [] : await this.familyOf(tx, entry.key, true);
    const draft = family.find((row) => row.status === "draft");
    const action = draft === undefined ? "create-draft" : "replace-draft";
    let versionNumber: number;
    let rowId: string;
    if (draft !== undefined) {
      if (draft.purgedAt !== null) {
        return {
          kind: "report",
          key: entry.key,
          action,
          migrated,
          errors: [
            issue(
              `${base}.key`,
              "lifecycle-frozen",
              "a purged report draft is frozen",
            ),
          ],
          applied: false,
        };
      }
      versionNumber = draft.version;
      rowId = draft.id;
      await this.repo.updateDefinition(tx, draft.id, {
        updatedBy: actor.userId,
        name,
        description,
        dataSource: validated.dataSource,
        definition: validated.definition,
        schemaVersion: SCHEMA_VERSIONS.report,
      });
    } else {
      versionNumber = Math.max(0, ...family.map((row) => row.version)) + 1;
      // Importing onto an ARCHIVED family must not reactivate it — the new
      // draft inherits the family's lifecycle state exactly like revise
      // does, so a bundle applied under report:write can never bypass
      // report:restore. A brand-new key has no family and lands live.
      const head = family[family.length - 1];
      const inserted = await this.repo.insertDefinition(tx, {
        key: entry.key,
        version: versionNumber,
        schemaVersion: SCHEMA_VERSIONS.report,
        status: "draft",
        name,
        description,
        dataSource: validated.dataSource,
        definition: validated.definition,
        publishedAt: null,
        publishedBy: null,
        createdBy: actor.userId,
        deletedAt: head?.deletedAt ?? null,
      });
      rowId = inserted.id;
    }
    if (audit) {
      await this.audit(tx, actor, meta, {
        action:
          existing === undefined
            ? "report.definition.created"
            : "report.definition.updated",
        entityType: "reportDefinition",
        entityId: rowId,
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
      kind: "report",
      key: entry.key,
      action,
      migrated,
      errors: [],
      applied: true,
      version: versionNumber,
    };
  }
}
