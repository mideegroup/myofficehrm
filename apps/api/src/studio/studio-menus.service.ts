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
  NAV_ROUTE_REGISTRY,
  type MenuItem,
} from "@myofficehrm/studio-schemas";

import { AuditWriter } from "../shared/audit/audit-writer.js";
import {
  BUILTIN_NAV,
  StudioEngineService,
} from "../shared/studio/studio-engine.service.js";
import {
  studioValidationFailed,
  studioSchemaVersionUnsupported,
} from "../shared/studio/studio.errors.js";
import { StudioRepository } from "../shared/studio/studio.repository.js";
import { TenantContext } from "../shared/tenancy/tenant-context.js";

import type { Actor } from "./studio-forms.service.js";
import type { CreateMenuBody, PatchMenuBody } from "./studio-builders.dto.js";
import {
  builderIssue,
  mapValidatorIssue,
  parseCanonical,
  type BuilderIssue,
} from "./studio-builder-validation.js";
import {
  StudioCompositeDefinitionService,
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

  private builtinCodeItems(): Map<
    string,
    {
      routeId?: string | undefined;
      requiredPermission: string | null;
      requiredModule: string | null;
    }
  > {
    const codeItems = new Map<
      string,
      {
        routeId?: string | undefined;
        requiredPermission: string | null;
        requiredModule: string | null;
      }
    >();
    const collect = (
      items: readonly (typeof BUILTIN_NAV)[number]["items"][number][],
    ): void => {
      for (const item of items) {
        const route =
          item.routeId === undefined
            ? undefined
            : NAV_ROUTE_REGISTRY.find((r) => r.routeId === item.routeId);
        codeItems.set(item.key, {
          routeId: item.routeId,
          requiredPermission:
            item.permission !== undefined
              ? item.permission
              : route && "permission" in route
                ? (route.permission ?? null)
                : null,
          requiredModule:
            item.module !== undefined
              ? item.module
              : route && "module" in route
                ? (route.module ?? null)
                : null,
        });
        collect(item.children ?? []);
      }
    };
    for (const group of BUILTIN_NAV) collect(group.items);
    return codeItems;
  }

  /** Normalize a display-only override before canonical validation. Omitted
   * route/gate fields on a key-matched builtin mean "inherit the code-owned
   * value" — the merge ignores stored values on those rows, so requiring the
   * caller to repeat them would make simple renames impossible. An explicitly
   * conflicting value remains a loud re-route/re-gate failure. New tenant
   * links still require a registry route. */
  private normalizeMergeInput(input: PatchMenuBody): {
    items: PatchMenuBody["items"];
    issues: BuilderIssue[];
  } {
    const issues: BuilderIssue[] = [];
    const groupKeys = new Set(BUILTIN_NAV.map((group) => group.key));
    const codeItems = this.builtinCodeItems();
    const items = input.items.map((item, index) => {
      const path = `items[${index}]`;
      if (groupKeys.has(item.key)) {
        issues.push(
          builderIssue(
            `${path}.key`,
            "bad-value-type",
            "Menu group keys are code-owned; tenant items cannot create, rename, or reparent a builtin group",
          ),
        );
      }
      const code = codeItems.get(item.key);
      if (code === undefined) {
        if (item.routeId === undefined || item.routeId === null) {
          issues.push(
            builderIssue(
              `${path}.routeId`,
              "bad-value-type",
              "A new tenant menu item requires a NAV_ROUTE_REGISTRY routeId",
            ),
          );
        }
        return {
          ...item,
          routeId: item.routeId ?? null,
          requiredPermission: item.requiredPermission ?? null,
          requiredModule: item.requiredModule ?? null,
        };
      }
      if (item.parentKey !== undefined && item.parentKey !== null) {
        issues.push(
          builderIssue(
            `${path}.parentKey`,
            "bad-value-type",
            "A key-matched builtin menu item override cannot be reparented; the merge only applies display properties in place",
          ),
        );
      }
      const expectedRoute = code.routeId ?? null;
      if (item.routeId !== undefined && item.routeId !== expectedRoute) {
        issues.push(
          builderIssue(
            `${path}.routeId`,
            "bad-value-type",
            "routeId is code-owned for a key-matched builtin menu item and cannot be overridden",
            { expected: expectedRoute },
          ),
        );
      }
      if (
        item.requiredPermission !== undefined &&
        item.requiredPermission !== code.requiredPermission
      ) {
        issues.push(
          builderIssue(
            `${path}.requiredPermission`,
            "bad-value-type",
            "requiredPermission is code-owned for a key-matched builtin menu item and cannot be re-gated",
            { expected: code.requiredPermission },
          ),
        );
      }
      if (
        item.requiredModule !== undefined &&
        item.requiredModule !== code.requiredModule
      ) {
        issues.push(
          builderIssue(
            `${path}.requiredModule`,
            "bad-value-type",
            "requiredModule is code-owned for a key-matched builtin menu item and cannot be re-gated",
            { expected: code.requiredModule },
          ),
        );
      }
      return {
        ...item,
        routeId: expectedRoute,
        requiredPermission: code.requiredPermission,
        requiredModule: code.requiredModule,
      };
    });
    return { items, issues };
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
        schemaVersion: row.schemaVersion,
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
          schemaVersion: row.schemaVersion,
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
      ) as { items: MenuItem[] };
      const knownPermissions = await this.repo.listPermissionKeys(tx);
      issues.push(
        ...validateMenuDefinition({
          definition: definitionResult.value,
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
        schemaVersion: item.schemaVersion,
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
    void row;
    return {};
  }
}
