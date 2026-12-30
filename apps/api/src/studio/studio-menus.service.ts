import { randomUUID } from "node:crypto";

import type { RowversionActor, RowversionedView } from "@myofficehrm/contracts";
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import type { RecordTypeDefinition } from "../shared/concurrency/contract/index.js";
import {
  businessTxOf,
  withRecordTransaction,
} from "../shared/concurrency/in-repo.js";
import { RecordLockService } from "../shared/concurrency/record-lock.service.js";
import { RecordTypeRegistry } from "../shared/concurrency/record-type.registry.js";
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

import {
  isUniqueViolation,
  SEED_SYSADMIN_ROLE_KEY,
} from "../shared/org/org.repository.js";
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
import { stableFingerprint } from "./studio-composite-definition.service.js";
import {
  StudioCanonicalDefinitionService,
  type CanonicalProjection,
  type CanonicalUpdateGuard,
  type InsertCanonicalRowInput,
  type RowversionPrecondition,
} from "./studio-canonical-definition.service.js";
import {
  studioDefNotFound,
  studioDefStateInvalid,
  studioIdempotencyConflict,
  studioMenuNameInUse,
} from "./studio.errors.js";

type PreparedMenu = { items: MenuItem[] };

/** The record lock covers the ARTIFACT, so it is always taken on the
 *  canonical record's id: editing copies come and go underneath it. */
export const MENU_RECORD_TYPE = "studio.menu";

const MENU_KEY_MAX_LENGTH = 64;

function trimKeyTrailingHyphens(key: string): string {
  return key.replace(/-+$/u, "");
}

function fitMenuKey(key: string, maxLength: number): string {
  return trimKeyTrailingHyphens(key.slice(0, maxLength));
}

/** §7.1 named-multi-menu — derive the server-minted artifact slug base from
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

/** Mint an artifact slug satisfying the key CHECK, deduped as -2, -3… while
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

/* Names are tenant-facing labels, so uniqueness folds case and surrounding
 * whitespace — "Main Navigation" and "main navigation" are the same artifact
 * name to an operator. The same fold keys the advisory locks, or two
 * casings of one name would serialize on different locks. */
export function menuNameKey(name: string): string {
  return name.trim().toLowerCase();
}

/** §7.1 uniqueness domain — the folded name across every non-hard-deleted
 *  CANONICAL row (active, archived, purged-restorable). Workspace rows carry
 *  no name and never participate. */
export function menuNameTaken(
  rows: readonly { key: string; name: string | null; isWorkspace: boolean }[],
  name: string,
  exceptKey?: string,
): boolean {
  const target = menuNameKey(name);
  return rows.some(
    (row) =>
      !row.isWorkspace &&
      row.name !== null &&
      row.key !== exceptKey &&
      menuNameKey(row.name) === target,
  );
}

/** `GET /studio/menus/:id` — `02` §10.1's first consumer: `rowversion` +
 *  `updatedBy` are the ADDRESSED row's (see `CanonicalProjection`). */
export interface MenuDefinitionDetail extends RowversionedView {
  id: string;
  key: string;
  canonicalId: string;
  isWorkspace: boolean;
  baseVersion: number | null;
  workspaceId: string | null;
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
  rowversion: number;
  updatedBy: RowversionActor | null;
  items: unknown[];
}

@Injectable()
export class StudioMenusService
  extends StudioCanonicalDefinitionService<
    MenuDefinitionRow,
    CreateMenuBody,
    PatchMenuBody,
    PreparedMenu,
    MenuItemRow[],
    MenuDefinitionDetail
  >
  implements OnModuleInit
{
  protected readonly kind = "menu" as const;
  protected readonly entityType = "menuDefinition";

  constructor(
    @Inject(StudioRepository) repo: StudioRepository,
    @Inject(StudioEngineService) engine: StudioEngineService,
    @Inject(AuditWriter) auditWriter: AuditWriter,
    @Inject(TenantContext) context: TenantContext,
    @Inject(RecordTypeRegistry)
    private readonly recordTypes: RecordTypeRegistry,
    @Inject(RecordLockService) private readonly locks: RecordLockService,
  ) {
    super(repo, engine, auditWriter, context);
  }

  onModuleInit(): void {
    this.recordTypes.register(this.record);
  }

  /** Registered for the record lock (config-engine §7.5). Menu writes keep
   *  their own guarded path: one write can address either of two rows. */
  private readonly record: RecordTypeDefinition<
    MenuDefinitionRow,
    MenuDefinitionDetail
  > = {
    recordType: MENU_RECORD_TYPE,
    errorPrefix: "STUDIO_MENU",
    expectedRowversion: "optional",
    lockable: true,
    findForUpdate: async ({ transaction }, id) => {
      const row = await this.findById(businessTxOf(transaction), id, true);
      return row?.isWorkspace === true ? undefined : row;
    },
    notFound: studioDefNotFound,
    authorizeEdit: ({ actor }, row) => {
      if (!actor.hasPermission("studio:write")) throw studioDefNotFound();
      this.assertLive(row, "start editing");
    },
    canRead: ({ actor }) => actor.hasPermission("studio:read"),
    read: ({ transaction }, row) =>
      this.readDetail(businessTxOf(transaction), row.id),
  };

  protected removeEditLock(tx: BusinessTx, canonicalId: string) {
    return withRecordTransaction(tx, (transaction) =>
      this.locks.removeLock(transaction, MENU_RECORD_TYPE, canonicalId),
    );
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
  protected listAll(tx: BusinessTx) {
    return this.repo.listMenuDefinitions(tx);
  }
  protected listByKey(tx: BusinessTx, key: string, forUpdate = false) {
    return this.repo.listMenuDefinitionsByKey(tx, key, forUpdate);
  }
  protected insertDefinition(tx: BusinessTx, input: InsertCanonicalRowInput) {
    return this.repo.insertMenuDefinition(tx, {
      key: input.key,
      name: input.isWorkspace === true ? null : (input.name ?? null),
      version: input.version,
      status: input.status,
      isWorkspace: input.isWorkspace ?? false,
      baseVersion: input.baseVersion ?? null,
      schemaVersion: input.schemaVersion,
      publishedAt: input.publishedAt,
      publishedBy: input.publishedBy,
      createdBy: input.createdBy,
      /* `02` §10.1 — a minted row's last writer is its creator. */
      updatedBy: input.createdBy,
      idempotencyKey: input.idempotencyKey,
      idempotencyFingerprint: input.idempotencyFingerprint,
    });
  }
  protected updateDefinition(
    tx: BusinessTx,
    id: string,
    patch: Record<string, unknown>,
    expectedStatus?: "draft" | "published" | "suspended",
  ) {
    return this.repo.updateMenuDefinition(tx, id, patch, expectedStatus);
  }
  protected updateDefinitionGuarded(
    tx: BusinessTx,
    id: string,
    patch: Record<string, unknown>,
    guard: CanonicalUpdateGuard,
  ) {
    return this.repo.updateMenuDefinition(tx, id, patch, guard);
  }
  protected deleteDefinition(tx: BusinessTx, id: string) {
    return this.repo.deleteMenuDefinition(tx, id);
  }
  protected deleteContent(tx: BusinessTx, row: MenuDefinitionRow) {
    return this.repo.deleteMenuItemsForDefinition(tx, row.id);
  }
  protected suspendPublished(
    tx: BusinessTx,
    key: string,
    exceptId: string,
    actor: Actor,
  ) {
    void key;
    return this.repo.suspendPublishedMenuDefinitions(
      tx,
      exceptId,
      actor.userId,
    );
  }
  protected lockPublish(tx: BusinessTx) {
    return this.repo.lockStudioImportNames(tx, ["menu-publish"]);
  }

  /* Chain slugs are internal plumbing, but the resolve target remains the
   * constant 'main-nav'. Every menu mutation therefore evicts the resolve
   * target family rather than the arbitrary artifact key. */
  protected override invalidateKey(key: string): string {
    void key;
    return "main-nav";
  }

  /** Canonical rows only — workspace rows carry no name. */
  private canonicalRows(rows: readonly MenuDefinitionRow[]) {
    return rows.filter((row) => !row.isWorkspace);
  }

  private async assertMenuNameAvailable(
    tx: BusinessTx,
    name: string,
    exceptKey?: string,
  ): Promise<void> {
    const rows = await this.listAll(tx);
    if (menuNameTaken(rows, name, exceptKey)) throw studioMenuNameInUse(name);
  }

  protected createKey(input: CreateMenuBody): string {
    return menuKeyBaseFromName(input.name);
  }
  protected async assertCreateConstraints(
    tx: BusinessTx,
    input: CreateMenuBody,
  ): Promise<void> {
    await this.assertMenuNameAvailable(tx, input.name);
  }
  protected createParentInput(
    input: CreateMenuBody,
    actor: Actor,
    fingerprint: string,
    idempotencyKey?: string,
  ): InsertCanonicalRowInput {
    return {
      key: this.createKey(input),
      name: input.name,
      version: 1,
      schemaVersion: SCHEMA_VERSIONS.menu,
      createdBy: actor.userId,
      idempotencyKey: idempotencyKey ?? null,
      idempotencyFingerprint: idempotencyKey === undefined ? null : fingerprint,
    };
  }

  /* §7.1 named multi-menu — creation is name-first. The minted key is a
   * server-owned artifact slug, never client-supplied. Advisory locks
   * serialize slug minting and the exact-name invariant with rename/
   * restore/unpurge/import; uniqueness judges canonical rows only. */
  override async create(
    input: CreateMenuBody,
    actor: Actor,
    idempotencyKey?: string,
  ): Promise<MenuDefinitionDetail> {
    const fingerprint = stableFingerprint(input);
    let id: string;
    let key = "";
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
        key = mintMenuKey(input.name, new Set(rows.map((row) => row.key)));
        await this.lockCreate(tx, key, idempotencyKey);
        /* Imports namespace artifact locks as def:<kind>:<key>; take that
         * name too so creation cannot race an import into the same key. */
        await this.repo.lockStudioImportNames(tx, [`def:menu:${key}`]);
        const row = await this.insertDefinition(tx, {
          key,
          name: input.name,
          version: 1,
          schemaVersion: SCHEMA_VERSIONS.menu,
          createdBy: actor.userId,
          idempotencyKey: idempotencyKey ?? null,
          idempotencyFingerprint:
            idempotencyKey === undefined ? null : fingerprint,
        });
        await this.writeAudit(tx, actor, {
          action: "studio.def.created",
          entityType: this.entityType,
          entityId: row.id,
          afterVersion: row.version,
          payload: { key, name: input.name },
        });
        return row.id;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw studioMenuNameInUse(input.name);
      throw error;
    }
    await this.invalidate(key);
    return this.get(id, actor);
  }

  /* §7.1 — rename writes ONLY the canonical record + one audit event,
   * correct in every visibility state by construction. v0.10: name is
   * identity metadata — the rename is live immediately, survives a later
   * discard of the editing copy (it was never the copy's content), and
   * NEVER increments version, so it can never stale the copy. */
  async rename(
    id: string,
    input: RenameMenuBody,
    actor: Actor,
  ): Promise<MenuDefinitionDetail> {
    await this.repo.withTx(async (tx) => {
      const pair = await this.resolveArtifact(tx, id, true);
      const { canonical } = pair;
      /* `02` §10.1 — a stale token rejects even a no-op rename: the
       * caller's view of the record is out of date either way. The check
       * precedes lifecycle-state validation, so a record that moved
       * underneath the caller earns the 409 envelope with `current`
       * rather than a bare state rejection. */
      await this.assertCanonicalPrecondition(tx, pair, "rename", input, actor);
      if (canonical.purgedAt !== null)
        throw studioDefStateInvalid("rename", "purged");
      const from = canonical.name ?? "";
      const to = input.name;
      if (from === to) return;
      await this.repo.lockStudioImportNames(tx, [
        `menu-name:${menuNameKey(to)}`,
      ]);
      await this.assertMenuNameAvailable(tx, to, canonical.key);
      await this.writeDefinition(tx, canonical, { name: to }, actor, {
        addressedId: id,
        expectedRowversion: input.expectedRowversion,
      });
      await this.writeAudit(tx, actor, {
        action: "studio.menu.renamed",
        entityType: this.entityType,
        entityId: canonical.id,
        payload: { key: canonical.key, from, to },
      });
    });
    await this.invalidate("main-nav");
    return this.get(id, actor);
  }

  /* Restore/unpurge accept a replacement name when the artifact's folded
   * name collides with another canonical row's (§7.1 — rename-then-restore;
   * no silent dedupe). A replacement without a collision is rejected as a
   * rename backdoor around the studio:write key. */
  override async restore(
    id: string,
    actor: Actor,
    name?: string,
    precondition: RowversionPrecondition = {},
  ): Promise<MenuDefinitionDetail> {
    return this.restoreOrUnpurge(id, actor, "restore", name, precondition);
  }

  override async unpurge(
    id: string,
    actor: Actor,
    name?: string,
    precondition: RowversionPrecondition = {},
  ): Promise<MenuDefinitionDetail> {
    return this.restoreOrUnpurge(id, actor, "unpurge", name, precondition);
  }

  private async restoreOrUnpurge(
    id: string,
    actor: Actor,
    operation: "restore" | "unpurge",
    replacementName: string | undefined,
    precondition: RowversionPrecondition,
  ): Promise<MenuDefinitionDetail> {
    await this.repo.withTx(async (tx) => {
      if (
        operation === "unpurge" &&
        actor.roles?.has(SEED_SYSADMIN_ROLE_KEY) !== true
      )
        throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
      const pair = await this.resolveArtifact(tx, id, true);
      const { canonical } = pair;
      const from = canonical.name ?? "";
      const to = replacementName ?? from;
      if (to !== from) {
        /* Rename-then-restore is a COMPOUND operation: the retitle is a
         * rename, so it demands the rename permission on top of the
         * endpoint's studio:restore — a restore-only actor must never
         * retitle through this path (the dedicated rename endpoint
         * requires studio:write). Authorization precedes the
         * precondition so an unauthorized actor learns nothing of the
         * artifact's state. */
        if (actor.permissions?.has("studio:write") !== true)
          throw permissionDenied(["studio:write"]);
      }
      /* `02` §10.1 — the stale-token check precedes lifecycle-state
       * validation: a record that moved underneath the caller earns the
       * 409 envelope with `current` even when the move also made the
       * transition ineligible; a fresh or absent token still rejects on
       * state below. */
      await this.assertCanonicalPrecondition(
        tx,
        pair,
        operation,
        precondition,
        actor,
      );
      const state = this.visibilityState(canonical);
      const restorable =
        operation === "restore" ? state === "archived" : state === "purged";
      if (!restorable) throw studioDefStateInvalid(operation, state);

      /* §7.1's folded-name unique covers canonical rows in EVERY
       * visibility state, so the artifact's own name can never be taken
       * while it exists — a restore-time collision is structurally
       * impossible. The replacement name is therefore a voluntary
       * retitle at restore time, not conflict resolution; the
       * conflict checks below are pure defense-in-depth backstops. */
      const conflict = menuNameTaken(
        await this.listAll(tx),
        from,
        canonical.key,
      );
      if (conflict && to === from) throw studioMenuNameInUse(from);
      if (to !== from) {
        await this.repo.lockStudioImportNames(tx, [
          `menu-name:${menuNameKey(to)}`,
        ]);
        await this.assertMenuNameAvailable(tx, to, canonical.key);
      }
      /* One conditional write lands the retitle (if any) with the
       * visibility flip — a single rowversion move. */
      const patch = {
        ...(to === from ? {} : { name: to }),
        ...(operation === "restore"
          ? { deletedAt: null, deletedBy: null }
          : { purgedAt: null }),
      };
      const updated = await this.writeDefinition(tx, canonical, patch, actor, {
        addressedId: id,
        expectedRowversion: precondition.expectedRowversion,
      });
      if (updated === undefined)
        throw studioDefStateInvalid(operation, "concurrent");
      if (to !== from) {
        await this.writeAudit(tx, actor, {
          action: "studio.menu.renamed",
          entityType: this.entityType,
          entityId: canonical.id,
          payload: { key: canonical.key, from, to },
        });
      }
      await this.writeAudit(tx, actor, {
        action:
          operation === "restore"
            ? "studio.def.restored"
            : "studio.def.unpurged",
        entityType: this.entityType,
        entityId: canonical.id,
        payload: { key: canonical.key, name: to },
      });
    });
    await this.invalidate("main-nav");
    return this.get(id, actor);
  }

  /* ── import routing (§8.3) — the artifact's lifecycle ───────────── */

  /** Apply imported content to the artifact identified by `key`, following
   *  §8.3: an existing workspace takes the content; no
   *  workspace → one is checked out from the canonical record; a
   *  never-published artifact's draft canonical updates directly. The
   *  imported name applies to the canonical record — the caller owns
   *  availability validation. Returns the landing row id + report version.
   *
   *  `02` §10.1 — a DECLARED unguarded lane: applying a bundle is a
   *  deliberate declarative overwrite (the operator asks for the artifact
   *  to become what the bundle says — name and content), so the lane takes
   *  no precondition. The rowversion write-path invariant still holds:
   *  every definition row the import writes bumps its token + writer
   *  stamp, so a concurrent editing session's next save meets the 409
   *  rather than silently overwriting the imported content. */
  async applyImport(
    tx: BusinessTx,
    input: {
      key: string;
      name: string;
      content: PatchMenuBody;
    },
    actor: Actor,
  ): Promise<{
    definitionId: string;
    version: number;
    action: "create-draft" | "replace-draft" | "import-to-workspace";
  }> {
    const rows = await this.listByKey(tx, input.key, true);
    const canonical = rows.find((row) => !row.isWorkspace);
    const workspace = rows.find((row) => row.isWorkspace);

    if (canonical === undefined) {
      /* Unseen key — the artifact is born as a never-published draft
       * canonical under the imported key (promotion is key-stable). */
      const row = await this.insertDefinition(tx, {
        key: input.key,
        name: input.name,
        version: 1,
        schemaVersion: SCHEMA_VERSIONS.menu,
        createdBy: actor.userId,
      });
      const prepared = await this.validateContent(
        tx,
        row,
        input.content,
        actor,
      );
      await this.insertContent(tx, row, prepared, actor);
      return {
        definitionId: row.id,
        version: row.version,
        action: "create-draft",
      };
    }

    if (canonical.purgedAt !== null)
      throw studioDefStateInvalid("import", "purged");

    /* §8.3 — the imported name lands on the canonical record IMMEDIATELY,
     * audited via `renamed`: it is live identity metadata, permanent (it
     * survives a later cancel — it was never session content), and never
     * increments version, so it can never stale an open editing session.
     * The write must land BEFORE a fresh workspace is minted. */
    const renameNeeded =
      canonical.name !== null && canonical.name !== input.name;
    const writeCanonicalName = async (): Promise<boolean> => {
      if (!renameNeeded) return false;
      await this.writeDefinition(tx, canonical, { name: input.name }, actor, {
        addressedId: canonical.id,
      });
      await this.writeAudit(tx, actor, {
        action: "studio.menu.renamed",
        entityType: this.entityType,
        entityId: canonical.id,
        payload: {
          key: canonical.key,
          from: canonical.name,
          to: input.name,
          source: "import",
        },
      });
      return true;
    };

    if (workspace !== undefined) {
      await writeCanonicalName();
      const prepared = await this.validateContent(
        tx,
        workspace,
        input.content,
        actor,
      );
      /* The content replace is a write of the workspace row — bump its
       * token + writer stamp, so an editing session holding the pre-import
       * token cannot silently overwrite the imported content. */
      await this.writeDefinition(tx, workspace, {}, actor, {
        addressedId: workspace.id,
      });
      await this.deleteContent(tx, workspace);
      await this.insertContent(tx, workspace, prepared, actor);
      return {
        definitionId: workspace.id,
        version: canonical.version,
        action: "import-to-workspace",
      };
    }

    if (canonical.status === "draft") {
      const renamed = await writeCanonicalName();
      const prepared = await this.validateContent(
        tx,
        canonical,
        input.content,
        actor,
      );
      /* The content replace is a write of the draft canonical — bump its
       * token + writer unless the name write already did. */
      if (!renamed)
        await this.writeDefinition(tx, canonical, {}, actor, {
          addressedId: canonical.id,
        });
      await this.deleteContent(tx, canonical);
      await this.insertContent(tx, canonical, prepared, actor);
      return {
        definitionId: canonical.id,
        version: canonical.version,
        action: "replace-draft",
      };
    }

    /* Ever-published, no open editing session — check out a workspace from
     * the canonical record and land the imported content in it. Publish
     * stays a tenant act; import never live-flips configuration. */
    await writeCanonicalName();
    const copy = await this.insertDefinition(tx, {
      key: canonical.key,
      version: canonical.version,
      status: "draft",
      isWorkspace: true,
      baseVersion: canonical.version,
      schemaVersion: canonical.schemaVersion,
      createdBy: actor.userId,
    });
    const prepared = await this.validateContent(tx, copy, input.content, actor);
    await this.insertContent(tx, copy, prepared, actor);
    await this.writeAudit(tx, actor, {
      entityType: this.entityType,
      entityId: canonical.id,
      action: "studio.def.edit-started",
      payload: {
        key: canonical.key,
        workspaceId: copy.id,
        baseVersion: copy.baseVersion,
        source: "import",
      },
    });
    return {
      definitionId: copy.id,
      version: canonical.version,
      action: "import-to-workspace",
    };
  }

  /* ── content validation + persistence (the menu grammar adapter) ── */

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
        isWorkspace: row.isWorkspace,
        baseVersion: row.baseVersion,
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
    actor: Actor,
  ): Promise<void> {
    for (const row of content) {
      await this.repo.updateMenuItemSchemaVersion(
        tx,
        row.id,
        SCHEMA_VERSIONS.menu,
        actor.userId,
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
    projection: CanonicalProjection,
    canonical: MenuDefinitionRow,
  ): MenuDefinitionDetail {
    return {
      id: row.id,
      key: canonical.key,
      canonicalId: projection.canonicalId,
      isWorkspace: projection.isWorkspace,
      baseVersion: projection.baseVersion,
      workspaceId: projection.workspaceId,
      name: canonical.name ?? "",
      /* Artifact-centric projection: identity/lifecycle read from the
       * canonical row even when the workspace's content is being shown. */
      version: canonical.version,
      status: canonical.status,
      schemaVersion: row.schemaVersion,
      publishedAt: canonical.publishedAt,
      publishedBy: canonical.publishedBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      createdBy: row.createdBy,
      deletedAt: canonical.deletedAt,
      purgedAt: canonical.purgedAt,
      rowversion: projection.rowversion,
      updatedBy: projection.updatedBy,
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

  protected parentMetadata(
    row: MenuDefinitionRow,
    canonical: MenuDefinitionRow,
  ): Record<string, unknown> {
    return {
      /* Identity lives only on the canonical record — workspace rows
       * carry NULL names but still project the artifact's name in
       * summaries, exactly like the detail projection. */
      name: canonical.name,
      deletedAt: row.deletedAt,
      purgedAt: row.purgedAt,
    };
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
      rowversion: 1,
      isWorkspace: false,
      baseVersion: null,
      schemaVersion: SCHEMA_VERSIONS.menu,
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

  override async validateDraft(
    input: PatchMenuBody,
    actor: Actor,
  ): Promise<{ valid: true }> {
    return super.validateDraft({ ...input, key: "main-nav" }, actor);
  }

  protected currentSchemaVersion(): number {
    return SCHEMA_VERSIONS.menu;
  }
}
