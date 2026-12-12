import { randomUUID } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";
import type { BusinessTx } from "../shared/db/tenant-executor.js";

type DashboardDefinitionRow = NonNullable<
  Awaited<ReturnType<StudioRepository["findDashboardDefinitionById"]>>
>;
type DashboardWidgetRow = Awaited<
  ReturnType<StudioRepository["listDashboardWidgets"]>
>[number];
import {
  dashboardDefinitionSchema,
  dashboardWidgetSchema,
  migrateDef,
  SCHEMA_VERSIONS,
  validateDashboardDefinition,
  type DashboardDefinition,
  type DashboardWidget,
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
  CreateDashboardBody,
  PatchDashboardBody,
} from "./studio-builders.dto.js";
import {
  mapValidatorIssue,
  parseCanonical,
  type BuilderIssue,
} from "./studio-builder-validation.js";
import {
  StudioCompositeDefinitionService,
  type InsertCompositeRowInput,
} from "./studio-composite-definition.service.js";
import type { Actor } from "./studio-forms.service.js";

type PreparedDashboard = { widgets: DashboardWidget[] };
export interface DashboardDefinitionDetail {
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
  widgets: unknown[];
}

@Injectable()
export class StudioDashboardsService extends StudioCompositeDefinitionService<
  DashboardDefinitionRow,
  CreateDashboardBody,
  PatchDashboardBody,
  PreparedDashboard,
  DashboardWidgetRow[],
  DashboardDefinitionDetail
> {
  protected readonly kind = "dashboard" as const;
  protected readonly entityType = "dashboardDefinition";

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
      "dashboard",
      key,
      idempotencyKey,
    );
  }
  protected findById(tx: BusinessTx, id: string, forUpdate = false) {
    return this.repo.findDashboardDefinitionById(tx, id, forUpdate);
  }
  protected findByIdempotencyKey(tx: BusinessTx, key: string) {
    return this.repo.findDashboardDefinitionByIdempotencyKey(tx, key);
  }
  protected findDraft(tx: BusinessTx, key: string) {
    return this.repo.findDraftDashboardDefinition(tx, key);
  }
  protected listAll(tx: BusinessTx) {
    return this.repo.listDashboardDefinitions(tx);
  }
  protected listByKey(tx: BusinessTx, key: string, forUpdate = false) {
    return this.repo.listDashboardDefinitionsByKey(tx, key, forUpdate);
  }
  protected insertDefinition(tx: BusinessTx, input: InsertCompositeRowInput) {
    return this.repo.insertDashboardDefinition(tx, input);
  }
  protected updateDefinition(
    tx: BusinessTx,
    id: string,
    patch: Record<string, unknown>,
    expectedStatus?: "draft" | "published" | "superseded",
  ) {
    return this.repo.updateDashboardDefinition(tx, id, patch, expectedStatus);
  }
  protected deleteDefinition(tx: BusinessTx, id: string) {
    return this.repo.deleteDashboardDefinition(tx, id);
  }
  protected deleteContent(tx: BusinessTx, row: DashboardDefinitionRow) {
    return this.repo.deleteDashboardWidgetsForDefinition(tx, row.id);
  }
  protected supersedePublished(
    tx: BusinessTx,
    key: string,
    exceptId: string,
    actor: Actor,
  ) {
    return this.repo.supersedePublishedDashboardDefinitions(
      tx,
      key,
      exceptId,
      actor.userId,
    );
  }

  protected async validateContent(
    tx: BusinessTx,
    row: DashboardDefinitionRow,
    input: PatchDashboardBody,
    actor: Actor,
  ): Promise<PreparedDashboard> {
    if (row.schemaVersion > SCHEMA_VERSIONS.dashboard) {
      throw studioSchemaVersionUnsupported("dashboard", row.schemaVersion);
    }
    const now = new Date().toISOString();
    const definitionResult = parseCanonical(
      dashboardDefinitionSchema,
      {
        tenantId: row.tenantId,
        id: row.id,
        key: row.key,
        version: row.version,
        status: row.status,
        schemaVersion: SCHEMA_VERSIONS.dashboard,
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
    const parsedWidgets: DashboardWidget[] = [];
    input.widgets.forEach((widget, index) => {
      const result = parseCanonical(
        dashboardWidgetSchema,
        {
          tenantId: row.tenantId,
          id: randomUUID(),
          dashboardDefinitionId: row.id,
          key: widget.key,
          componentId: widget.componentId,
          position: widget.position,
          title: widget.title ?? null,
          dataConfig: widget.dataConfig ?? null,
          requiredPermission: widget.requiredPermission ?? null,
          requiredModule: widget.requiredModule ?? null,
          schemaVersion: SCHEMA_VERSIONS.dashboard,
          createdAt: now,
          updatedAt: now,
          createdBy: actor.userId,
        },
        `widgets[${index}]`,
      );
      issues.push(...result.issues);
      if (result.value !== undefined) parsedWidgets.push(result.value);
    });
    if (definitionResult.value !== undefined) {
      const migrated = migrateDef(
        "dashboard",
        { definition: definitionResult.value, widgets: parsedWidgets },
        row.schemaVersion,
      ) as { definition: DashboardDefinition; widgets: DashboardWidget[] };
      issues.push(
        ...validateDashboardDefinition({
          definition: migrated.definition,
          widgets: migrated.widgets,
          knownPermissions: await this.repo.listPermissionKeys(tx),
        }).map(mapValidatorIssue),
      );
      if (issues.length > 0) throw studioValidationFailed(issues);
      return { widgets: migrated.widgets };
    }
    if (issues.length > 0) throw studioValidationFailed(issues);
    return { widgets: parsedWidgets };
  }

  protected async insertContent(
    tx: BusinessTx,
    row: DashboardDefinitionRow,
    prepared: PreparedDashboard,
    actor: Actor,
  ): Promise<void> {
    for (const widget of prepared.widgets) {
      await this.repo.insertDashboardWidget(tx, {
        id: widget.id,
        dashboardDefinitionId: row.id,
        key: widget.key,
        componentId: widget.componentId,
        position: widget.position,
        title: widget.title ?? null,
        dataConfig: widget.dataConfig ?? null,
        requiredPermission: widget.requiredPermission ?? null,
        requiredModule: widget.requiredModule ?? null,
        schemaVersion: widget.schemaVersion,
        createdBy: actor.userId,
      });
    }
  }

  protected loadContent(
    tx: BusinessTx,
    row: DashboardDefinitionRow,
  ): Promise<DashboardWidgetRow[]> {
    return this.repo.listDashboardWidgets(tx, row.id);
  }

  protected async normalizeContentSchemaVersion(
    tx: BusinessTx,
    content: DashboardWidgetRow[],
    actor: Actor,
  ): Promise<void> {
    for (const row of content) {
      await this.repo.updateDashboardWidgetSchemaVersion(
        tx,
        row.id,
        SCHEMA_VERSIONS.dashboard,
        actor.userId,
      );
    }
  }

  protected async copyContent(
    tx: BusinessTx,
    source: DashboardDefinitionRow,
    target: DashboardDefinitionRow,
    actor: Actor,
  ): Promise<void> {
    for (const widget of await this.repo.listDashboardWidgets(tx, source.id)) {
      await this.repo.insertDashboardWidget(tx, {
        dashboardDefinitionId: target.id,
        key: widget.key,
        componentId: widget.componentId,
        position: widget.position,
        title: widget.title,
        dataConfig: widget.dataConfig,
        requiredPermission: widget.requiredPermission,
        requiredModule: widget.requiredModule,
        schemaVersion: SCHEMA_VERSIONS.dashboard,
        createdBy: actor.userId,
      });
    }
  }

  protected contentInputFromStored(
    row: DashboardDefinitionRow,
    content: DashboardWidgetRow[],
  ): PatchDashboardBody {
    void row;
    return {
      widgets: content.map((widget) => ({
        key: widget.key,
        componentId: widget.componentId,
        position:
          widget.position as PatchDashboardBody["widgets"][number]["position"],
        title: widget.title,
        dataConfig: widget.dataConfig,
        requiredPermission: widget.requiredPermission,
        requiredModule: widget.requiredModule,
      })),
    };
  }

  protected detail(
    row: DashboardDefinitionRow,
    content: DashboardWidgetRow[],
  ): DashboardDefinitionDetail {
    return {
      id: row.id,
      key: row.key,
      version: row.version,
      status: row.status,
      schemaVersion: row.schemaVersion,
      publishedAt: row.publishedAt,
      publishedBy: row.publishedBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      createdBy: row.createdBy,
      deletedAt: row.deletedAt,
      purgedAt: row.purgedAt,
      widgets: content.map((widget) => ({
        id: widget.id,
        key: widget.key,
        componentId: widget.componentId,
        position: widget.position,
        title: widget.title,
        dataConfig: widget.dataConfig,
        requiredPermission: widget.requiredPermission,
        requiredModule: widget.requiredModule,
      })),
    };
  }

  protected parentPatch(input: PatchDashboardBody): Record<string, unknown> {
    void input;
    return {};
  }
  protected createContent(
    _input: CreateDashboardBody,
  ): PatchDashboardBody | null {
    void _input;
    return null;
  }
  protected createParentInput(
    input: CreateDashboardBody,
    actor: Actor,
    fingerprint: string,
    idempotencyKey?: string,
  ): InsertCompositeRowInput {
    return this.insertInputForCreate(
      input,
      actor,
      SCHEMA_VERSIONS.dashboard,
      fingerprint,
      idempotencyKey,
    );
  }
  protected syntheticRow(
    key: string,
    _input: PatchDashboardBody,
  ): DashboardDefinitionRow {
    void _input;
    const now = new Date();
    return {
      tenantId: this.tenantId(),
      id: randomUUID(),
      key,
      version: 1,
      status: "draft",
      rowversion: 1,
      schemaVersion: SCHEMA_VERSIONS.dashboard,
      idempotencyKey: null,
      idempotencyFingerprint: null,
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
    return SCHEMA_VERSIONS.dashboard;
  }
  protected summaryExtra(row: DashboardDefinitionRow): Record<string, unknown> {
    void row;
    return {};
  }
}
