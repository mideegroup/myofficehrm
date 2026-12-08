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
import {
  isUniqueViolation,
  SEED_SYSADMIN_ROLE_KEY,
} from "../shared/org/org.repository.js";
import { AuditWriter } from "../shared/audit/audit-writer.js";
import { StudioEngineService } from "../shared/studio/studio-engine.service.js";
import {
  studioValidationFailed,
  studioSchemaVersionUnsupported,
} from "../shared/studio/studio.errors.js";
import { StudioRepository } from "../shared/studio/studio.repository.js";
import { TenantContext } from "../shared/tenancy/tenant-context.js";

import type { Actor } from "./studio-forms.service.js";
import type {
  CreateMenuBody,
  PatchMenuBody,
  RenameMenuBody,
} from "./studio-builders.dto.js";
import {
  mapValidatorIssue,
  parseCanonical,
  type BuilderIssue,
} from "./studio-builder-validation.js";
import { normalizeMenuMergeItems } from "./studio-menu-merge.js";
import {
  stableFingerprint,
  StudioCompositeDefinitionService,
  type CompositeStatus,
  type InsertCompositeRowInput,
} from "./studio-composite-definition.service.js";
import {
  studioDefNotFound,
  studioDefStateInvalid,
  studioIdempotencyConflict,
  studioMenuNameInUse,
} from "./studio.errors.js";

type PreparedMenu = { items: MenuItem[] };

const MENU_KEY_MAX_LENGTH = 64;

function trimKeyTrailingHyphens(key: string): string {
  return key.replace(/-+$/u, "");
}

function fitMenuKey(key: string, maxLength: number): string {
  return trimKeyTrailingHyphens(key.slice(0, maxLength));
}

/** §7.1 named-multi-menu — derive the server-minted chain slug base from
 *  the tenant-visible name. The value is internal plumbing only, but must
 *  satisfy the menu_definitions key CHECK (`^[a-z][a-z0-9-]{0,63}$`). */
export function menuKeyBaseFromName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/-{2,}/gu, "-")
    .replace(/^-+|-+$/gu, "");
  const keyed = /^[a-z]/u.test(slug) ? slug : `menu-${slug}`;
  const cleaned = trimKeyTrailingHyphens(keyed).replace(/^[^a-z]+/u, "");
  const base = fitMenuKey(cleaned || "menu", MENU_KEY_MAX_LENGTH);
  return base === "" ? "menu" : base;
}

/** Mint a chain slug satisfying the key CHECK, deduped as -2, -3… while
 *  preserving the 64-character bound. */
export function mintMenuKey(
  name: string,
  usedKeys: ReadonlySet<string>,
): string {
  const base = menuKeyBaseFromName(name);
  if (!usedKeys.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const suffixText = `-${suffix}`;
    const candidate = `${fitMenuKey(
      base,
      MENU_KEY_MAX_LENGTH - suffixText.length,
    )}${suffixText}`;
    if (!usedKeys.has(candidate)) return candidate;
  }
}

export function menuChainHeads(
  rows: readonly MenuDefinitionRow[],
): Map<string, MenuDefinitionRow> {
  const heads = new Map<string, MenuDefinitionRow>();
  for (const row of rows) {
    const existing = heads.get(row.key);
    if (existing === undefined || row.version > existing.version)
      heads.set(row.key, row);
  }
  return heads;
}

/* Names are tenant-facing labels, so uniqueness folds case and surrounding
 * whitespace — "Main Navigation" and "main navigation" are the same chain
 * name to an operator. The same fold keys the advisory locks, or two
 * casings of one name would serialize on different locks. */
export function menuNameKey(name: string): string {
  return name.trim().toLowerCase();
}

export function menuNameTaken(
  rows: readonly MenuDefinitionRow[],
  name: string,
  exceptKey?: string,
): boolean {
  const target = menuNameKey(name);
  for (const [key, row] of menuChainHeads(rows)) {
    if (key !== exceptKey && menuNameKey(row.name) === target) return true;
  }
  return false;
}

export interface MenuDefinitionDetail {
  id: string;
  key: string;
  name: string;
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
    if (input.name === undefined)
      throw new Error("menu definition inserts require a chain name");
    return this.repo.insertMenuDefinition(tx, {
      ...input,
      name: input.name,
    });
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
    void key;
    return this.repo.supersedePublishedMenuDefinitions(tx, exceptId);
  }

  /* Menus alone accept in-place edits on the published row — navigation
   * renames/reorders must not mint a new draft+publish cycle. The gate
   * stays status-based, so archived drafts remain patchable exactly as
   * before; superseded and purged rows are still rejected. */
  protected override editableStatuses(): readonly CompositeStatus[] {
    return ["draft", "published"];
  }

  /* Chain slugs are internal plumbing, but the resolve target remains the
   * constant 'main-nav'. Every menu mutation therefore evicts the resolve
   * target family rather than the arbitrary chain key. */
  protected override async invalidate(key: string): Promise<void> {
    void key;
    await super.invalidate("main-nav");
  }

  private async assertMenuNameAvailable(
    tx: BusinessTx,
    name: string,
    exceptKey?: string,
  ): Promise<void> {
    const rows = await this.listAll(tx);
    if (menuNameTaken(rows, name, exceptKey)) throw studioMenuNameInUse(name);
  }

  /* §7.1 named multi-menu — creation is name-first. The minted key is a
   * server-owned chain slug, never client-supplied. A tenant-wide advisory
   * create lock serializes slug minting; exact-name locks serialize the
   * service-enforced name invariant with rename/restore/unpurge. Historical
   * superseded rows keep frozen names, so uniqueness is judged against the
   * newest row of every non-hard-deleted chain rather than a simple index. */
  override async create(
    input: CreateMenuBody,
    actor: Actor,
    idempotencyKey?: string,
  ): Promise<MenuDefinitionDetail> {
    const fingerprint = stableFingerprint(input);
    let id: string;
    try {
      id = await this.repo.withTx(async (tx) => {
        await this.repo.lockStudioImportNames(tx, [
          "menu-create",
          `menu-name:${menuNameKey(input.name)}`,
        ]);
        if (idempotencyKey !== undefined) {
          const replay = await this.findByIdempotencyKey(tx, idempotencyKey);
          if (replay !== undefined) {
            if (replay.idempotencyFingerprint !== fingerprint)
              throw studioIdempotencyConflict();
            return replay.id;
          }
        }
        await this.assertMenuNameAvailable(tx, input.name);
        const rows = await this.listAll(tx);
        const key = mintMenuKey(
          input.name,
          new Set(rows.map((row) => row.key)),
        );
        await this.lockCreate(tx, key, idempotencyKey);
        const row = await this.insertDefinition(tx, {
          key,
          name: input.name,
          version: 1,
          schemaVersion: SCHEMA_VERSIONS.menu,
          createdBy: actor.userId,
          idempotencyKey,
          idempotencyFingerprint: fingerprint,
        });
        await this.writeAudit(tx, actor, {
          action: "studio.def.created",
          entityType: this.entityType,
          entityId: row.id,
          payload: { key, name: input.name },
        });
        return row.id;
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw studioDefStateInvalid(
          "create a duplicate menu chain",
          "existing",
        );
      throw error;
    }
    await this.invalidate("main-nav");
    return this.get(id, actor);
  }

  /* Rename the chain head by writing only its live rows. Superseded rows are
   * immutable historical snapshots and deliberately keep the old label. One
   * audit event names the chain-level transition regardless of how many live
   * version rows exist. */
  async rename(
    id: string,
    input: RenameMenuBody,
    actor: Actor,
  ): Promise<MenuDefinitionDetail> {
    await this.repo.withTx(async (tx) => {
      const row = await this.findById(tx, id, true);
      if (row === undefined) throw studioDefNotFound();
      const chain = await this.listByKey(tx, row.key, true);
      const head = menuChainHeads(chain).get(row.key);
      if (head === undefined) throw studioDefNotFound();
      const from = head.name;
      const to = input.name;
      if (from === to) return;
      await this.repo.lockStudioImportNames(tx, [
        `menu-name:${menuNameKey(to)}`,
      ]);
      await this.assertMenuNameAvailable(tx, to, row.key);
      /* Purged rows are erasure-staged and immutable to writer-tier actors;
       * archived rows are outside operational life — neither takes rename
       * writes. An archived/purged HEAD means the chain itself is outside
       * operational life: refuse rather than write a rename the head would
       * never reflect (restore/unpurge with a replacement name is the path
       * for non-live chains). */
      if (head.deletedAt !== null || head.purgedAt !== null)
        throw studioDefStateInvalid("rename", "head-not-live");
      const liveRows = chain.filter(
        (chainRow) =>
          chainRow.deletedAt === null &&
          chainRow.purgedAt === null &&
          (chainRow.status === "draft" ||
            chainRow.status === "published" ||
            /* unpublish/cross-chain supersede leaves superseded live heads —
             * the head holds the chain name, so it must take the write or
             * the rename is void (same exception as restore/unpurge). */
            chainRow.id === head.id),
      );
      if (liveRows.length === 0)
        throw studioDefStateInvalid("rename", "no-live-version");
      for (const chainRow of liveRows) {
        await this.updateDefinition(tx, chainRow.id, { name: to });
      }
      await this.writeAudit(tx, actor, {
        action: "studio.menu.renamed",
        entityType: this.entityType,
        entityId: head.id,
        payload: { key: row.key, from, to },
      });
    });
    await this.invalidate("main-nav");
    return this.get(id, actor);
  }

  /* Chain name ownership reads from the newest surviving version row.
   * Hard-deleting the head while older versions survive would silently
   * revert a rename — the successor head carries its frozen pre-rename
   * label, possibly colliding with a chain that has since claimed it.
   * Chains erase oldest-first; the head goes only when it is the last
   * row, which is also the moment the name is genuinely freed. */
  protected override async assertHardDeletable(
    tx: BusinessTx,
    row: MenuDefinitionRow,
  ): Promise<void> {
    const chain = await this.listByKey(tx, row.key, true);
    const head = menuChainHeads(chain).get(row.key);
    if (head === undefined || head.id !== row.id) return;
    const survivors = chain.filter((chainRow) => chainRow.id !== row.id);
    if (survivors.length === 0) return;
    /* Deleting the head is safe when the successor carries the SAME name —
     * ownership passes through unchanged (the common revise-then-delete
     * path where both rows carry the chain label). Only a successor under
     * a DIFFERENT (pre-rename) name makes the deletion a silent rename
     * revert — reject until the older rows are erased first. */
    const successor = menuChainHeads(survivors).get(row.key);
    if (successor !== undefined && successor.name !== row.name)
      throw studioDefStateInvalid("hard-delete", "chain-head");
  }

  override async restore(
    id: string,
    actor: Actor,
    name?: string,
  ): Promise<MenuDefinitionDetail> {
    return this.restoreOrUnpurge(id, actor, "restore", name);
  }

  override async unpurge(
    id: string,
    actor: Actor,
    name?: string,
  ): Promise<MenuDefinitionDetail> {
    return this.restoreOrUnpurge(id, actor, "unpurge", name);
  }

  private async restoreOrUnpurge(
    id: string,
    actor: Actor,
    operation: "restore" | "unpurge",
    replacementName?: string,
  ): Promise<MenuDefinitionDetail> {
    await this.repo.withTx(async (tx) => {
      if (
        operation === "unpurge" &&
        actor.roles?.has(SEED_SYSADMIN_ROLE_KEY) !== true
      )
        throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
      const row = await this.findById(tx, id, true);
      if (row === undefined) throw studioDefNotFound();
      const restorable =
        operation === "restore"
          ? row.deletedAt !== null && row.purgedAt === null
          : row.purgedAt !== null;
      if (!restorable) throw studioDefStateInvalid(operation, "current");

      const chain = await this.listByKey(tx, row.key, true);
      const head = menuChainHeads(chain).get(row.key);
      if (head === undefined) throw studioDefNotFound();
      const from = head.name;
      const to = replacementName ?? from;
      const conflict = menuNameTaken(await this.listAll(tx), from, row.key);
      /* A replacement name is conflict-resolution tooling, not a rename
       * backdoor: restore only needs `studio:restore` while rename needs
       * `studio:write`, so a rename no conflict forces is rejected rather
       * than smuggled through the weaker permission. */
      if (to !== from && !conflict)
        throw studioDefStateInvalid(operation, "name-not-in-conflict");
      if (to !== from || conflict) {
        await this.repo.lockStudioImportNames(tx, [
          `menu-name:${menuNameKey(to)}`,
        ]);
        await this.assertMenuNameAvailable(tx, to, row.key);
      }

      /* Unpurge returns the row to ARCHIVED state — it never competes for
       * the live draft slot, so the incumbent-draft guard is restore-only. */
      if (operation === "restore" && row.status === "draft") {
        const incumbent = await this.findDraft(tx, row.key);
        if (
          incumbent !== undefined &&
          incumbent.id !== row.id &&
          incumbent.deletedAt === null &&
          incumbent.purgedAt === null
        )
          throw studioDefStateInvalid(operation, "with-live-draft");
      }

      const renamed = to !== from;
      /* A purged head the operation is not itself unpurging can never take
       * the rename — erasure-staged rows are immutable — so the chain name
       * would stay colliding. Refuse rather than audit a rename no row
       * reflects; unpurge the head first. */
      if (renamed && head.purgedAt !== null && head.id !== row.id)
        throw studioDefStateInvalid(operation, "head-purged");
      if (renamed) {
        for (const chainRow of chain) {
          /* Write rows in operational life (live draft/published, or the
           * superseded live head that still holds the chain name) plus the
           * operation's target, which is transitioning back. Rows that stay
           * archived are frozen history; rows that stay PURGED are
           * erasure-staged and must never take writer-tier writes. */
          const transitioning = chainRow.id === row.id;
          const operational =
            chainRow.deletedAt === null && chainRow.purgedAt === null;
          if (
            (transitioning || operational) &&
            (chainRow.status === "draft" ||
              chainRow.status === "published" ||
              chainRow.id === head.id)
          ) {
            await this.updateDefinition(tx, chainRow.id, { name: to });
          }
        }
      }
      const patch =
        operation === "restore" ? { deletedAt: null } : { purgedAt: null };
      const updated = await this.updateDefinition(tx, row.id, patch);
      /* A restored draft re-enters operational life as an editable,
       * publishable row — if it predates a rename it would otherwise
       * publish and export under the obsolete label. Sync it to the
       * chain's current name in the same tx; rows that stay archived
       * keep their historical label until their own restore. */
      if (operation === "restore" && row.status === "draft" && row.name !== to)
        await this.updateDefinition(tx, row.id, { name: to });
      if (updated === undefined)
        throw studioDefStateInvalid(operation, "concurrent");
      if (renamed) {
        await this.writeAudit(tx, actor, {
          action: "studio.menu.renamed",
          entityType: this.entityType,
          entityId: head.id,
          payload: { key: row.key, from, to },
        });
      }
      await this.writeAudit(tx, actor, {
        action:
          operation === "restore"
            ? "studio.def.restored"
            : "studio.def.unpurged",
        entityType: this.entityType,
        entityId: row.id,
        payload: { key: row.key, name: to },
      });
    });
    await this.invalidate("main-nav");
    return this.get(id, actor);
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
        name: row.name,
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
      name: row.name,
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
      name: "Validation menu",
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
  /* Rename deliberately leaves superseded rows with their historical name,
   * so a revision minted from a stale superseded source must NOT copy
   * `source.name` — the draft becomes the chain head and would silently
   * revert the rename (and corrupt name ownership). The chain's current
   * name is its newest row's, so the revision inherits the head's name. */
  protected override async insertDefinitionForRevision(
    tx: BusinessTx,
    source: MenuDefinitionRow,
    input: InsertCompositeRowInput,
  ): Promise<MenuDefinitionRow> {
    /* FOR UPDATE — rename locks the same chain rows before writing, so the
     * head name read here serializes with any in-flight rename rather than
     * copying a name the rename is already replacing. */
    const chain = await this.listByKey(tx, source.key, true);
    const head = menuChainHeads(chain).get(source.key);
    return this.insertDefinition(tx, {
      ...input,
      name: head?.name ?? source.name,
    });
  }

  override async validateDraft(
    input: PatchMenuBody,
    actor: Actor,
  ): Promise<{ valid: true }> {
    return super.validateDraft({ ...input, key: "main-nav" }, actor);
  }

  protected currentSchemaVersion(): number {
    return SCHEMA_VERSIONS.menu;
  }
  protected summaryExtra(row: MenuDefinitionRow): Record<string, unknown> {
    return {
      name: row.name,
      deletedAt: row.deletedAt,
      purgedAt: row.purgedAt,
    };
  }
}
