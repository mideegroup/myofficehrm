import { randomUUID } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";
import type { BusinessTx } from "../shared/db/tenant-executor.js";

type MenuDefinitionRow = NonNullable<
  Awaited<ReturnType<StudioRepository["findMenuDefinitionById"]>>
>;
type MenuItemRow = Awaited<
  ReturnType<StudioRepository["listMenuItems"]>
>[number];
import {
  menuDefinitionSchema,
  menuItemSchema,
  migrateDef,
  SCHEMA_VERSIONS,
  validateMenuDefinition,
  type MenuDefinition,
  type MenuItem,
} from "@myofficehrm/studio-schemas";

import { permissionDenied } from "../shared/auth/errors.js";
import { AuditWriter } from "../shared/audit/audit-writer.js";
import { StudioEngineService } from "../shared/studio/studio-engine.service.js";
import {
  studioValidationFailed,
  studioSchemaVersionUnsupported,
} from "../shared/studio/studio.errors.js";
import { StudioRepository } from "../shared/studio/studio.repository.js";
import { TenantContext } from "../shared/tenancy/tenant-context.js";

import type { Actor } from "./studio-forms.service.js";
import type { CreateMenuBody, PatchMenuBody } from "./studio-builders.dto.js";
import {
  mapValidatorIssue,
  parseCanonical,
  type BuilderIssue,
} from "./studio-builder-validation.js";
import { normalizeMenuMergeItems } from "./studio-menu-merge.js";
import {
  StudioCompositeDefinitionService,
  type CompositeStatus,
  type InsertCompositeRowInput,
} from "./studio-composite-definition.service.js";

type PreparedMenu = { items: MenuItem[] };
export interface MenuDefinitionDetail {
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
  items: unknown[];
}

@Injectable()
export class StudioMenusService extends StudioCompositeDefinitionService<
  MenuDefinitionRow,
  CreateMenuBody,
  PatchMenuBody,
  PreparedMenu,
  MenuItemRow[],
  MenuDefinitionDetail
> {
  protected readonly kind = "menu" as const;
  protected readonly entityType = "menuDefinition";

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
      "menu",
      key,
      idempotencyKey,
    );
  }
  protected findById(tx: BusinessTx, id: string, forUpdate = false) {
    return this.repo.findMenuDefinitionById(tx, id, forUpdate);
  }
  protected findByIdempotencyKey(tx: BusinessTx, key: string) {
    return this.repo.findMenuDefinitionByIdempotencyKey(tx, key);
  }
  protected findDraft(tx: BusinessTx, key: string) {
    return this.repo.findDraftMenuDefinition(tx, key);
  }
  protected listAll(tx: BusinessTx) {
    return this.repo.listMenuDefinitions(tx);
  }
  protected listByKey(tx: BusinessTx, key: string, forUpdate = false) {
    return this.repo.listMenuDefinitionsByKey(tx, key, forUpdate);
  }
  protected insertDefinition(tx: BusinessTx, input: InsertCompositeRowInput) {
    return this.repo.insertMenuDefinition(tx, input);
  }
  protected updateDefinition(
    tx: BusinessTx,
    id: string,
    patch: Record<string, unknown>,
    expectedStatus?: "draft" | "published" | "superseded",
  ) {
    return this.repo.updateMenuDefinition(tx, id, patch, expectedStatus);
  }
  protected deleteDefinition(tx: BusinessTx, id: string) {
    return this.repo.deleteMenuDefinition(tx, id);
  }
  protected deleteContent(tx: BusinessTx, row: MenuDefinitionRow) {
    return this.repo.deleteMenuItemsForDefinition(tx, row.id);
  }
  protected supersedePublished(tx: BusinessTx, key: string, exceptId: string) {
    return this.repo.supersedePublishedMenuDefinitions(tx, key, exceptId);
  }

  /* Menus alone accept in-place edits on the published row — navigation
   * renames/reorders must not mint a new draft+publish cycle. The gate
   * stays status-based, so archived drafts remain patchable exactly as
   * before; superseded and purged rows are still rejected. */
  protected override editableStatuses(): readonly CompositeStatus[] {
    return ["draft", "published"];
  }

  /* A PATCH on the published menu is a live-config write — publish by
   * another name — so it escalates to `studio:publish`; a `studio:write`
   * holder without it can still patch drafts only. */
  protected override assertPatchActor(
    row: MenuDefinitionRow,
    actor: Actor,
  ): void {
    if (
      row.status === "published" &&
      actor.permissions?.has("studio:publish") !== true
    )
      throw permissionDenied(["studio:publish"]);
  }

  private normalizeMergeInput(input: PatchMenuBody) {
    return normalizeMenuMergeItems(input.items, (index) => `items[${index}]`);
  }

  protected async validateContent(
    tx: BusinessTx,
    row: MenuDefinitionRow,
    input: PatchMenuBody,
    actor: Actor,
  ): Promise<PreparedMenu> {
    if (row.schemaVersion > SCHEMA_VERSIONS.menu) {
      throw studioSchemaVersionUnsupported("menu", row.schemaVersion);
    }
    const keyIds = new Map<string, string>();
    for (const item of input.items) {
      if (!keyIds.has(item.key)) keyIds.set(item.key, randomUUID());
    }
    const now = new Date();
    const definitionResult = parseCanonical(
      menuDefinitionSchema,
      {
        tenantId: row.tenantId,
        id: row.id,
        key: row.key,
        version: row.version,
        status: row.status,
        schemaVersion: SCHEMA_VERSIONS.menu,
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
    const merge = this.normalizeMergeInput(input);
    const issues: BuilderIssue[] = [
      ...definitionResult.issues,
      ...merge.issues,
    ];
    const parsedItems: MenuItem[] = [];
    merge.items.forEach((item, index) => {
      const result = parseCanonical(
        menuItemSchema,
        {
          tenantId: row.tenantId,
          id: keyIds.get(item.key),
          menuDefinitionId: row.id,
          key: item.key,
          label: item.label,
          icon: item.icon,
          position: item.position,
          parentItemId:
            item.parentKey === undefined || item.parentKey === null
              ? null
              : (keyIds.get(item.parentKey) ?? randomUUID()),
          routeId: item.routeId,
          badge: item.badge ?? null,
          requiredPermission: item.requiredPermission ?? null,
          requiredModule: item.requiredModule ?? null,
          schemaVersion: SCHEMA_VERSIONS.menu,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
          createdBy: actor.userId,
        },
        `items[${index}]`,
      );
      issues.push(...result.issues);
      if (result.value !== undefined) parsedItems.push(result.value);
    });

    if (definitionResult.value !== undefined) {
      const migrated = migrateDef(
        "menu",
        { definition: definitionResult.value, items: parsedItems },
        row.schemaVersion,
      ) as { definition: MenuDefinition; items: MenuItem[] };
      const knownPermissions = await this.repo.listPermissionKeys(tx);
      issues.push(
        ...validateMenuDefinition({
          definition: migrated.definition,
          items: migrated.items,
          knownPermissions,
        }).map(mapValidatorIssue),
      );
      if (issues.length > 0) throw studioValidationFailed(issues);
      return { items: migrated.items };
    }
    if (issues.length > 0) throw studioValidationFailed(issues);
    return { items: parsedItems };
  }

  protected async insertContent(
    tx: BusinessTx,
    row: MenuDefinitionRow,
    prepared: PreparedMenu,
    actor: Actor,
  ): Promise<void> {
    const ordered = [...prepared.items].sort(
      (a, b) =>
        (a.parentItemId === null ? 0 : 1) - (b.parentItemId === null ? 0 : 1),
    );
    for (const item of ordered) {
      await this.repo.insertMenuItem(tx, {
        id: item.id,
        menuDefinitionId: row.id,
        key: item.key,
        label: item.label,
        icon: item.icon,
        position: item.position,
        parentItemId: item.parentItemId,
        routeId: item.routeId,
        badge: item.badge,
        requiredPermission: item.requiredPermission,
        requiredModule: item.requiredModule,
        schemaVersion: item.schemaVersion,
        createdBy: actor.userId,
      });
    }
  }

  protected loadContent(
    tx: BusinessTx,
    row: MenuDefinitionRow,
  ): Promise<MenuItemRow[]> {
    return this.repo.listMenuItems(tx, row.id);
  }

  protected async normalizeContentSchemaVersion(
    tx: BusinessTx,
    content: MenuItemRow[],
  ): Promise<void> {
    for (const row of content) {
      await this.repo.updateMenuItemSchemaVersion(
        tx,
        row.id,
        SCHEMA_VERSIONS.menu,
      );
    }
  }

  protected async copyContent(
    tx: BusinessTx,
    source: MenuDefinitionRow,
    target: MenuDefinitionRow,
    actor: Actor,
  ): Promise<void> {
    const rows = await this.repo.listMenuItems(tx, source.id);
    const idMap = new Map(rows.map((item) => [item.id, randomUUID()]));
    const ordered = [...rows].sort(
      (a, b) =>
        (a.parentItemId === null ? 0 : 1) - (b.parentItemId === null ? 0 : 1),
    );
    for (const item of ordered) {
      await this.repo.insertMenuItem(tx, {
        id: idMap.get(item.id),
        menuDefinitionId: target.id,
        key: item.key,
        label: item.label,
        icon: item.icon,
        position: item.position,
        parentItemId:
          item.parentItemId === null
            ? null
            : (idMap.get(item.parentItemId) ?? null),
        routeId: item.routeId,
        badge: item.badge,
        requiredPermission: item.requiredPermission,
        requiredModule: item.requiredModule,
        schemaVersion: SCHEMA_VERSIONS.menu,
        createdBy: actor.userId,
      });
    }
  }

  protected contentInputFromStored(
    row: MenuDefinitionRow,
    content: MenuItemRow[],
  ): PatchMenuBody {
    void row;
    const keyById = new Map(content.map((item) => [item.id, item.key]));
    return {
      items: content.map((item) => ({
        key: item.key,
        label: item.label,
        icon: item.icon ?? undefined,
        position: item.position,
        parentKey:
          item.parentItemId === null
            ? null
            : (keyById.get(item.parentItemId) ?? null),
        routeId: item.routeId,
        badge: (item.badge ?? null) as PatchMenuBody["items"][number]["badge"],
        requiredPermission: item.requiredPermission,
        requiredModule: item.requiredModule,
      })),
    };
  }

  protected detail(
    row: MenuDefinitionRow,
    content: MenuItemRow[],
  ): MenuDefinitionDetail {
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
      items: content.map((item) => ({
        id: item.id,
        key: item.key,
        label: item.label,
        icon: item.icon,
        position: item.position,
        parentItemId: item.parentItemId,
        routeId: item.routeId,
        badge: item.badge,
        requiredPermission: item.requiredPermission,
        requiredModule: item.requiredModule,
      })),
    };
  }

  protected parentPatch(input: PatchMenuBody): Record<string, unknown> {
    void input;
    return {};
  }
  protected createContent(input: CreateMenuBody): PatchMenuBody | null {
    void input;
    return null;
  }
  protected createParentInput(
    input: CreateMenuBody,
    actor: Actor,
    fingerprint: string,
    idempotencyKey?: string,
  ): InsertCompositeRowInput {
    return this.insertInputForCreate(
      input,
      actor,
      SCHEMA_VERSIONS.menu,
      fingerprint,
      idempotencyKey,
    );
  }
  protected syntheticRow(
    key: string,
    _input: PatchMenuBody,
  ): MenuDefinitionRow {
    void _input;
    const now = new Date();
    return {
      tenantId: this.tenantId(),
      id: randomUUID(),
      key,
      version: 1,
      status: "draft",
      schemaVersion: SCHEMA_VERSIONS.menu,
      idempotencyKey: null,
      idempotencyFingerprint: null,
      publishedAt: null,
      publishedBy: null,
      createdAt: now,
      updatedAt: now,
      createdBy: null,
      deletedAt: null,
      purgedAt: null,
    };
  }
  protected currentSchemaVersion(): number {
    return SCHEMA_VERSIONS.menu;
  }
  protected summaryExtra(row: MenuDefinitionRow): Record<string, unknown> {
    return { deletedAt: row.deletedAt, purgedAt: row.purgedAt };
  }
}
