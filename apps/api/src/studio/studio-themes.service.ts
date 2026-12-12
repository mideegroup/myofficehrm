import { randomUUID } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";
import type { BusinessTx } from "../shared/db/tenant-executor.js";

type ThemeDefinitionRow = NonNullable<
  Awaited<ReturnType<StudioRepository["findThemeDefinitionById"]>>
>;
type ThemeTokenRow = Awaited<
  ReturnType<StudioRepository["listThemeTokens"]>
>[number];
import {
  IMAGE_MIME_TYPES,
  migrateDef,
  PERMITTED_THEME_TOKENS,
  SCHEMA_VERSIONS,
  THEME_TOKEN_TAXONOMY,
  themeDefinitionSchema,
  themeTokenSchema,
  type ThemeDefinition,
  type ThemeToken,
} from "@myofficehrm/studio-schemas";

import { AuditWriter } from "../shared/audit/audit-writer.js";
import { StudioEngineService } from "../shared/studio/studio-engine.service.js";
import {
  studioSchemaVersionUnsupported,
  studioValidationFailed,
} from "../shared/studio/studio.errors.js";
import { StudioRepository } from "../shared/studio/studio.repository.js";
import { TenantContext } from "../shared/tenancy/tenant-context.js";

import type {
  CreateThemeBody,
  ThemeContentInput,
} from "./studio-builders.dto.js";
import {
  builderIssue,
  parseCanonical,
  type BuilderIssue,
} from "./studio-builder-validation.js";
import {
  StudioCompositeDefinitionService,
  type InsertCompositeRowInput,
} from "./studio-composite-definition.service.js";
import { studioDefNotFound, studioThemeNotPublished } from "./studio.errors.js";
import type { Actor } from "./studio-forms.service.js";

type PreparedTheme = {
  scheme: string;
  modeDefault: "light" | "dark" | "system";
  tokens: ThemeToken[];
};
export interface ThemeDefinitionDetail {
  id: string;
  key: string;
  version: number;
  status: string;
  schemaVersion: number;
  scheme: string;
  modeDefault: string;
  publishedAt: Date | null;
  publishedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  deletedAt: Date | null;
  purgedAt: Date | null;
  tokens: Record<string, string>;
}

const permittedTokens = new Set<string>(PERMITTED_THEME_TOKENS);
const taxonomyTokens = new Set<string>(THEME_TOKEN_TAXONOMY);

@Injectable()
export class StudioThemesService extends StudioCompositeDefinitionService<
  ThemeDefinitionRow,
  CreateThemeBody,
  ThemeContentInput,
  PreparedTheme,
  ThemeTokenRow[],
  ThemeDefinitionDetail
> {
  protected readonly kind = "theme" as const;
  protected readonly entityType = "themeDefinition";

  constructor(
    @Inject(StudioRepository) repo: StudioRepository,
    @Inject(StudioEngineService) engine: StudioEngineService,
    @Inject(AuditWriter) auditWriter: AuditWriter,
    @Inject(TenantContext) context: TenantContext,
  ) {
    super(repo, engine, auditWriter, context);
  }

  protected lockCreate(tx: BusinessTx, key: string, idempotencyKey?: string) {
    return this.repo.lockCompositeDefinitionCreate(
      tx,
      "theme",
      key,
      idempotencyKey,
    );
  }
  protected findById(tx: BusinessTx, id: string, forUpdate = false) {
    return this.repo.findThemeDefinitionById(tx, id, forUpdate);
  }
  protected findByIdempotencyKey(tx: BusinessTx, key: string) {
    return this.repo.findThemeDefinitionByIdempotencyKey(tx, key);
  }
  protected findDraft(tx: BusinessTx, key: string) {
    return this.repo.findDraftThemeDefinition(tx, key);
  }
  protected listAll(tx: BusinessTx) {
    return this.repo.listThemeDefinitions(tx);
  }
  protected listByKey(tx: BusinessTx, key: string, forUpdate = false) {
    return this.repo.listThemeDefinitionsByKey(tx, key, forUpdate);
  }
  protected insertDefinition(tx: BusinessTx, input: InsertCompositeRowInput) {
    const themeInput = input as InsertCompositeRowInput & {
      scheme: string;
      modeDefault: "light" | "dark" | "system";
    };
    return this.repo.insertThemeDefinition(tx, themeInput);
  }
  protected updateDefinition(
    tx: BusinessTx,
    id: string,
    patch: Record<string, unknown>,
    expectedStatus?: "draft" | "published" | "superseded",
  ) {
    return this.repo.updateThemeDefinition(tx, id, patch, expectedStatus);
  }
  protected deleteDefinition(tx: BusinessTx, id: string) {
    return this.repo.deleteThemeDefinition(tx, id);
  }
  protected deleteContent(tx: BusinessTx, row: ThemeDefinitionRow) {
    return this.repo.deleteThemeTokensForDefinition(tx, row.id);
  }
  protected supersedePublished(
    _tx: BusinessTx,
    _key: string,
    _exceptId: string,
    actor: Actor,
  ): Promise<ThemeDefinitionRow[]> {
    // §7.1: supersede prior versions of this logical key only — sibling named
    // themes are the tenant library and are never touched.
    return this.repo.supersedePublishedThemeDefinitions(
      _tx,
      _key,
      _exceptId,
      actor.userId,
    );
  }

  protected async validateContent(
    tx: BusinessTx,
    row: ThemeDefinitionRow,
    input: ThemeContentInput,
    actor: Actor,
  ): Promise<PreparedTheme> {
    if (row.schemaVersion > SCHEMA_VERSIONS.theme) {
      throw studioSchemaVersionUnsupported("theme", row.schemaVersion);
    }
    const now = new Date().toISOString();
    const definitionResult = parseCanonical(
      themeDefinitionSchema,
      {
        tenantId: row.tenantId,
        id: row.id,
        key: row.key,
        version: row.version,
        status: row.status,
        schemaVersion: SCHEMA_VERSIONS.theme,
        scheme: input.scheme,
        modeDefault: input.modeDefault,
        publishedAt: row.publishedAt?.toISOString() ?? null,
        publishedBy: row.publishedBy,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        createdBy: row.createdBy,
        deletedAt: row.deletedAt?.toISOString() ?? null,
        purgedAt: row.purgedAt?.toISOString() ?? null,
      },
      "definition",
    );
    const issues: BuilderIssue[] = [...definitionResult.issues];
    const parsedTokens: ThemeToken[] = [];
    const storedLogo = (await this.repo.listThemeTokens(tx, row.id)).find(
      (token) => token.token === "logoFileObjectId",
    );
    for (const [token, value] of Object.entries(input.tokens)) {
      const path = `tokens.${token}`;
      if (!taxonomyTokens.has(token)) {
        issues.push(
          builderIssue(path, "token-unknown", `unknown theme token ${token}`),
        );
        continue;
      }
      if (!permittedTokens.has(token)) {
        issues.push(
          builderIssue(
            path,
            "token-not-permitted",
            `theme token ${token} is outside the Phase-4 permitted override set`,
          ),
        );
        continue;
      }
      const parsed = parseCanonical(
        themeTokenSchema,
        {
          tenantId: row.tenantId,
          id: randomUUID(),
          themeDefinitionId: row.id,
          token,
          value,
          schemaVersion: SCHEMA_VERSIONS.theme,
          createdAt: now,
          updatedAt: now,
          createdBy: actor.userId,
        },
        path,
      );
      issues.push(...parsed.issues);
      if (parsed.value !== undefined) {
        parsedTokens.push(parsed.value);
        if (token === "logoFileObjectId") {
          const file = await this.repo.findFileObjectById(tx, value, true);
          const mime = file?.mimeDetected ?? file?.mimeDeclared ?? null;
          /* Uploader provenance is a write-time property of an introduced or
           * replaced reference. An unchanged stored reference was authorized
           * when it was written; publish/handoff revalidates only its current
           * existence and image shape. */
          const introducedOrReplaced = storedLogo?.value !== value;
          if (
            file === undefined ||
            (introducedOrReplaced && file.uploadedBy !== actor.userId) ||
            mime === null ||
            !(IMAGE_MIME_TYPES as readonly string[]).includes(mime)
          ) {
            issues.push(
              builderIssue(
                path,
                "bad-value-type",
                "logoFileObjectId must reference an existing image file; a new or replacement reference must be uploaded by the writer",
              ),
            );
          }
        }
      }
    }
    if (issues.length > 0) throw studioValidationFailed(issues);
    if (definitionResult.value === undefined) {
      throw studioValidationFailed(definitionResult.issues);
    }
    const migrated = migrateDef(
      "theme",
      {
        definition: definitionResult.value,
        tokens: parsedTokens,
      },
      row.schemaVersion,
    ) as { definition: ThemeDefinition; tokens: ThemeToken[] };
    return {
      scheme: migrated.definition.scheme,
      modeDefault: migrated.definition.modeDefault,
      tokens: migrated.tokens,
    };
  }

  protected async insertContent(
    tx: BusinessTx,
    row: ThemeDefinitionRow,
    prepared: PreparedTheme,
    actor: Actor,
  ): Promise<void> {
    for (const token of prepared.tokens) {
      await this.repo.insertThemeToken(tx, {
        id: token.id,
        themeDefinitionId: row.id,
        token: token.token,
        value: token.value,
        schemaVersion: token.schemaVersion,
        createdBy: actor.userId,
      });
    }
  }

  protected loadContent(
    tx: BusinessTx,
    row: ThemeDefinitionRow,
  ): Promise<ThemeTokenRow[]> {
    return this.repo.listThemeTokens(tx, row.id);
  }

  protected async normalizeContentSchemaVersion(
    tx: BusinessTx,
    content: ThemeTokenRow[],
    actor: Actor,
  ): Promise<void> {
    for (const row of content) {
      await this.repo.updateThemeTokenSchemaVersion(
        tx,
        row.id,
        SCHEMA_VERSIONS.theme,
        actor.userId,
      );
    }
  }

  protected async copyContent(
    tx: BusinessTx,
    source: ThemeDefinitionRow,
    target: ThemeDefinitionRow,
    actor: Actor,
  ): Promise<void> {
    for (const token of await this.repo.listThemeTokens(tx, source.id)) {
      await this.repo.insertThemeToken(tx, {
        themeDefinitionId: target.id,
        token: token.token,
        value: token.value,
        schemaVersion: SCHEMA_VERSIONS.theme,
        createdBy: actor.userId,
      });
    }
  }

  protected contentInputFromStored(
    row: ThemeDefinitionRow,
    content: ThemeTokenRow[],
  ): ThemeContentInput {
    return {
      scheme: row.scheme,
      modeDefault: row.modeDefault as ThemeContentInput["modeDefault"],
      tokens: Object.fromEntries(
        content.map((token) => [token.token, token.value]),
      ),
    };
  }

  protected detail(
    row: ThemeDefinitionRow,
    content: ThemeTokenRow[],
  ): ThemeDefinitionDetail {
    return {
      id: row.id,
      key: row.key,
      version: row.version,
      status: row.status,
      schemaVersion: row.schemaVersion,
      scheme: row.scheme,
      modeDefault: row.modeDefault,
      publishedAt: row.publishedAt,
      publishedBy: row.publishedBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      createdBy: row.createdBy,
      deletedAt: row.deletedAt,
      purgedAt: row.purgedAt,
      tokens: Object.fromEntries(
        content.map((token) => [token.token, token.value]),
      ),
    };
  }

  protected parentPatch(input: ThemeContentInput): Record<string, unknown> {
    return { scheme: input.scheme, modeDefault: input.modeDefault };
  }
  protected createContent(input: CreateThemeBody): ThemeContentInput {
    return {
      scheme: input.scheme,
      modeDefault: input.modeDefault,
      tokens: input.tokens,
    };
  }
  protected createParentInput(
    input: CreateThemeBody,
    actor: Actor,
    fingerprint: string,
    idempotencyKey?: string,
  ): InsertCompositeRowInput {
    return {
      ...this.insertInputForCreate(
        input,
        actor,
        SCHEMA_VERSIONS.theme,
        fingerprint,
        idempotencyKey,
      ),
      scheme: input.scheme,
      modeDefault: input.modeDefault,
    } as InsertCompositeRowInput;
  }
  protected override async insertDefinitionForRevision(
    tx: BusinessTx,
    source: ThemeDefinitionRow,
    input: InsertCompositeRowInput,
  ): Promise<ThemeDefinitionRow> {
    return this.insertDefinition(tx, {
      ...input,
      scheme: source.scheme,
      modeDefault: source.modeDefault as "light" | "dark" | "system",
    } as InsertCompositeRowInput);
  }
  protected syntheticRow(
    key: string,
    input: ThemeContentInput,
  ): ThemeDefinitionRow {
    const now = new Date();
    return {
      tenantId: this.tenantId(),
      id: randomUUID(),
      key,
      version: 1,
      status: "draft",
      rowversion: 1,
      schemaVersion: SCHEMA_VERSIONS.theme,
      idempotencyKey: null,
      idempotencyFingerprint: null,
      scheme: input.scheme,
      modeDefault: input.modeDefault,
      publishedAt: null,
      publishedBy: null,
      createdAt: now,
      updatedAt: now,
      createdBy: null,
      updatedBy: null,
      deletedBy: null,
      deletedAt: null,
      purgedAt: null,
    };
  }
  protected currentSchemaVersion(): number {
    return SCHEMA_VERSIONS.theme;
  }
  protected summaryExtra(row: ThemeDefinitionRow): Record<string, unknown> {
    return { scheme: row.scheme, modeDefault: row.modeDefault };
  }

  async apply(
    id: string,
    actor: Actor,
  ): Promise<ThemeDefinitionDetail & { activeTheme: string }> {
    const key = await this.repo.withTx(async (tx) => {
      const row = await this.repo.findThemeDefinitionById(tx, id, true);
      if (row === undefined) throw studioDefNotFound();
      if (
        row.status !== "published" ||
        row.deletedAt !== null ||
        row.purgedAt !== null
      ) {
        throw studioThemeNotPublished();
      }
      await this.repo.upsertTenantSetting(
        tx,
        "studio.activeTheme",
        row.key,
        actor.userId,
      );
      await this.auditWriter.append(tx, this.tenantId(), {
        action: "studio.theme.applied",
        actorId: actor.userId,
        actorType: "user",
        entityType: "themeDefinition",
        entityId: row.id,
        changedFields: ["studio.activeTheme"],
        newValues: { key: row.key, themeDefinitionId: row.id },
      });
      return row.key;
    });
    this.engine.invalidateSetting(this.tenantId(), "studio.activeTheme");
    await this.invalidate(key);
    return { ...(await this.get(id, actor)), activeTheme: key };
  }
}
