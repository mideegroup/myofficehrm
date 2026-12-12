import type { BusinessTx } from "../shared/db/tenant-executor.js";

import { TenantContext } from "../shared/tenancy/tenant-context.js";
import { permissionDenied } from "../shared/auth/errors.js";
import {
  isUniqueViolation,
  SEED_SYSADMIN_ROLE_KEY,
} from "../shared/org/org.repository.js";
import { AuditWriter } from "../shared/audit/audit-writer.js";
import { StudioEngineService } from "../shared/studio/studio-engine.service.js";
import { StudioRepository } from "../shared/studio/studio.repository.js";

import { studioSchemaVersionUnsupported } from "../shared/studio/studio.errors.js";
import {
  studioDefNotFound,
  studioDefStateInvalid,
  studioIdempotencyConflict,
  studioPublishConflict,
} from "./studio.errors.js";
import { stable, type Actor } from "./studio-forms.service.js";
import type { ListBuildersQuery } from "./studio-builders.dto.js";

export type CompositeStatus = "draft" | "published" | "superseded";

export interface CompositeDefinitionRow {
  tenantId: string;
  id: string;
  key: string;
  name?: string | undefined;
  version: number;
  status: string;
  schemaVersion: number;
  idempotencyKey: string | null;
  idempotencyFingerprint: string | null;
  publishedAt: Date | null;
  publishedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  deletedAt: Date | null;
  purgedAt: Date | null;
}

export interface InsertCompositeRowInput {
  key: string;
  /** Menu chains only — the tenant-visible chain label (§7.1). */
  name?: string | undefined;
  version: number;
  status?: "draft" | "published" | "superseded" | undefined;
  schemaVersion: number;
  publishedAt?: Date | null | undefined;
  publishedBy?: string | null | undefined;
  createdBy?: string | null | undefined;
  idempotencyKey?: string | null | undefined;
  idempotencyFingerprint?: string | null | undefined;
}

export interface CompositeSummary {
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
}

export interface CompositeListResult {
  items: CompositeSummary[];
  nextCursor: string | null;
  total: number;
}

export function stableFingerprint(value: unknown): string {
  return stable(value);
}

/**
 * P4-T8's shared composite-definition machine. The lifecycle, idempotency,
 * visibility and publish transaction are deliberately kind-independent; the
 * three concrete services supply only content validation/persistence and the
 * target-bound-vs-named supersession branch.
 */
export abstract class StudioCompositeDefinitionService<
  Row extends CompositeDefinitionRow,
  CreateInput extends object,
  PatchInput extends object,
  PreparedContent,
  ChildRow,
  Detail,
> {
  protected abstract readonly kind: "menu" | "dashboard" | "theme";
  protected abstract readonly entityType: string;

  constructor(
    protected readonly repo: StudioRepository,
    protected readonly engine: StudioEngineService,
    protected readonly auditWriter: AuditWriter,
    protected readonly context: TenantContext,
  ) {}

  protected tenantId(): string {
    return this.context.require().tenantId;
  }

  protected abstract lockCreate(
    tx: BusinessTx,
    key: string,
    idempotencyKey: string | undefined,
  ): Promise<void>;
  protected abstract findById(
    tx: BusinessTx,
    id: string,
    forUpdate?: boolean,
  ): Promise<Row | undefined>;
  protected abstract findByIdempotencyKey(
    tx: BusinessTx,
    key: string,
  ): Promise<Row | undefined>;
  protected abstract findDraft(
    tx: BusinessTx,
    key: string,
  ): Promise<Row | undefined>;
  protected abstract listAll(tx: BusinessTx): Promise<Row[]>;
  protected abstract listByKey(
    tx: BusinessTx,
    key: string,
    forUpdate?: boolean,
  ): Promise<Row[]>;
  protected abstract insertDefinition(
    tx: BusinessTx,
    input: InsertCompositeRowInput,
  ): Promise<Row>;
  protected abstract updateDefinition(
    tx: BusinessTx,
    id: string,
    patch: Record<string, unknown>,
    expectedStatus?: "draft" | "published" | "superseded" | undefined,
  ): Promise<Row | undefined>;
  protected abstract deleteDefinition(
    tx: BusinessTx,
    id: string,
  ): Promise<void>;
  protected abstract deleteContent(tx: BusinessTx, row: Row): Promise<void>;
  protected abstract supersedePublished(
    tx: BusinessTx,
    key: string,
    exceptId: string,
    actor: Actor,
  ): Promise<Row[]>;

  protected abstract validateContent(
    tx: BusinessTx,
    row: Row,
    input: PatchInput,
    actor: Actor,
  ): Promise<PreparedContent>;
  protected abstract insertContent(
    tx: BusinessTx,
    row: Row,
    prepared: PreparedContent,
    actor: Actor,
  ): Promise<void>;
  protected abstract loadContent(tx: BusinessTx, row: Row): Promise<ChildRow>;
  /** Publish normalizes every content row to the same current grammar
   *  version the parent is stamped with (§8.1 — writes store current). */
  protected abstract normalizeContentSchemaVersion(
    tx: BusinessTx,
    content: ChildRow,
    actor: Actor,
  ): Promise<void>;
  protected abstract copyContent(
    tx: BusinessTx,
    source: Row,
    target: Row,
    actor: Actor,
  ): Promise<void>;
  protected abstract contentInputFromStored(
    row: Row,
    content: ChildRow,
  ): PatchInput;
  protected abstract detail(row: Row, content: ChildRow): Detail;
  protected abstract parentPatch(input: PatchInput): Record<string, unknown>;
  protected abstract createContent(input: CreateInput): PatchInput | null;
  protected abstract syntheticRow(key: string, input: PatchInput): Row;
  protected abstract summaryExtra(row: Row): Record<string, unknown>;
  protected abstract currentSchemaVersion(): number;

  /** Lifecycle statuses that accept an in-place content PATCH. The shared
   *  machine stays draft-only; menus widen this to `published` so the live
   *  menu can be edited without minting a new version (the expected-status
   *  write below still fails a concurrent lifecycle flip). */
  protected editableStatuses(): readonly CompositeStatus[] {
    return ["draft"];
  }

  /** Per-row actor gate beyond the route permission — menus override it so
   *  a PATCH on the published row escalates to `studio:publish` (a live
   *  menu edit is a publish-equivalent act). */
  protected assertPatchActor(row: Row, actor: Actor): void {
    void row;
    void actor;
  }

  protected insertInputForCreate(
    input: CreateInput,
    actor: Actor,
    schemaVersion: number,
    fingerprint: string,
    idempotencyKey?: string,
  ): InsertCompositeRowInput {
    return {
      key: this.createKey(input),
      version: 1,
      schemaVersion,
      createdBy: actor.userId,
      idempotencyKey: idempotencyKey ?? null,
      idempotencyFingerprint: idempotencyKey === undefined ? null : fingerprint,
    };
  }

  protected createKey(input: CreateInput): string {
    return (input as { key: string }).key;
  }

  protected abstract createParentInput(
    input: CreateInput,
    actor: Actor,
    fingerprint: string,
    idempotencyKey?: string,
  ): InsertCompositeRowInput;

  protected summary(row: Row): CompositeSummary {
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
      ...this.summaryExtra(row),
    };
  }

  protected async writeAudit(
    tx: BusinessTx,
    actor: Actor,
    input: {
      entityType: string;
      entityId: string;
      action: string;
      payload?: Record<string, unknown> | undefined;
      tenantId?: string | undefined;
      actorUserId?: string | undefined;
      beforeVersion?: number | undefined;
      afterVersion?: number | undefined;
    },
  ): Promise<void> {
    const { payload, beforeVersion, afterVersion, ...rest } = input;
    await this.auditWriter.append(tx, this.tenantId(), {
      action: rest.action,
      actorId: actor.userId,
      actorType: "user",
      entityType: rest.entityType,
      entityId: rest.entityId,
      changedFields: [],
      newValues: {
        ...(payload ?? {}),
        ...(beforeVersion === undefined ? {} : { beforeVersion }),
        ...(afterVersion === undefined ? {} : { afterVersion }),
      },
    });
  }

  private visibilityState(row: Row): "live" | "archived" | "purged" {
    if (row.purgedAt !== null) return "purged";
    if (row.deletedAt !== null) return "archived";
    return "live";
  }

  private assertLive(row: Row, attempted: string): void {
    const state = this.visibilityState(row);
    if (state !== "live") throw studioDefStateInvalid(attempted, state);
  }

  async list(
    query: ListBuildersQuery,
    actor: Actor,
  ): Promise<CompositeListResult> {
    if (
      query.view === "purged" &&
      actor.roles?.has(SEED_SYSADMIN_ROLE_KEY) !== true
    ) {
      throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
    }
    return this.repo.withTx(async (tx) => {
      const includePurged = actor.roles?.has(SEED_SYSADMIN_ROLE_KEY) === true;
      const all = (await this.listAll(tx)).filter((row) => {
        if (query.key !== undefined && row.key !== query.key) return false;
        if (query.status !== undefined && row.status !== query.status)
          return false;
        const lifecycle = this.visibilityState(row);
        if (query.view === "active") return lifecycle === "live";
        if (query.view === "archived") return lifecycle === "archived";
        if (query.view === "purged") return lifecycle === "purged";
        if (!includePurged && lifecycle === "purged") return false;
        return true;
      });
      const start = query.cursor
        ? all.findIndex((row) => row.id === query.cursor) + 1
        : 0;
      const page = all.slice(start, start + query.limit);
      const last = page.at(-1);
      return {
        items: page.map((row) => this.summary(row)),
        nextCursor:
          start + page.length < all.length && last !== undefined
            ? last.id
            : null,
        total: all.length,
      };
    });
  }

  async create(
    input: CreateInput,
    actor: Actor,
    idempotencyKey?: string,
  ): Promise<Detail> {
    const fingerprint = stableFingerprint(input);
    const key = this.createKey(input);
    let id: string;
    try {
      id = await this.repo.withTx(async (tx) => {
        await this.lockCreate(tx, key, idempotencyKey);
        if (idempotencyKey !== undefined) {
          const replay = await this.findByIdempotencyKey(tx, idempotencyKey);
          if (replay !== undefined) {
            if (replay.idempotencyFingerprint !== fingerprint)
              throw studioIdempotencyConflict();
            return replay.id;
          }
        }
        if ((await this.listByKey(tx, key, false)).length > 0) {
          throw studioDefStateInvalid(
            "create a duplicate key chain",
            "existing",
          );
        }
        const row = await this.insertDefinition(
          tx,
          this.createParentInput(input, actor, fingerprint, idempotencyKey),
        );
        const content = this.createContent(input);
        if (content !== null) {
          const prepared = await this.validateContent(tx, row, content, actor);
          await this.insertContent(tx, row, prepared, actor);
        }
        await this.writeAudit(tx, actor, {
          tenantId: this.tenantId(),
          actorUserId: actor.userId,
          entityType: this.entityType,
          entityId: row.id,
          action: "studio.def.created",
          afterVersion: row.version,
          payload: { key: row.key },
        });
        return row.id;
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw studioDefStateInvalid("create a duplicate key chain", "existing");
      throw error;
    }
    await this.invalidate(key);
    return this.get(id, actor);
  }

  async get(id: string, _actor: Actor): Promise<Detail> {
    void _actor;
    return this.repo.withTx(async (tx) => {
      const row = await this.findById(tx, id, false);
      if (row === undefined) throw studioDefNotFound();
      return this.detail(row, await this.loadContent(tx, row));
    });
  }

  async patch(id: string, input: PatchInput, actor: Actor): Promise<Detail> {
    let key = "";
    await this.repo.withTx(async (tx) => {
      const row = await this.findById(tx, id, true);
      if (row === undefined) throw studioDefNotFound();
      if (row.purgedAt !== null)
        throw studioDefStateInvalid("edit content", "purged");
      if (!this.editableStatuses().includes(row.status as CompositeStatus))
        throw studioDefStateInvalid("edit content", row.status);
      this.assertPatchActor(row, actor);
      const prepared = await this.validateContent(tx, row, input, actor);
      await this.deleteContent(tx, row);
      await this.insertContent(tx, row, prepared, actor);
      const updated = await this.updateDefinition(
        tx,
        row.id,
        this.parentPatch(input),
        row.status as CompositeStatus,
      );
      if (updated === undefined)
        throw studioDefStateInvalid("edit content", row.status);
      key = row.key;
      await this.writeAudit(tx, actor, {
        tenantId: this.tenantId(),
        actorUserId: actor.userId,
        entityType: this.entityType,
        entityId: row.id,
        action: "studio.def.updated",
        afterVersion: row.version,
        payload: input as Record<string, unknown>,
      });
    });
    await this.invalidate(key);
    return this.get(id, actor);
  }

  async validateDraft(
    input: PatchInput & { key: string },
    actor: Actor,
  ): Promise<{ valid: true }> {
    return this.repo.withTx(async (tx) => {
      await this.validateContent(
        tx,
        this.syntheticRow(input.key, input),
        input,
        actor,
      );
      return { valid: true };
    });
  }

  async revise(
    id: string,
    actor: Actor,
    idempotencyKey?: string,
  ): Promise<Detail> {
    const fingerprint = stableFingerprint({
      op: "revise",
      sourceDefinitionId: id,
    });
    let revisedId: string;
    let key = "";
    try {
      revisedId = await this.repo.withTx(async (tx) => {
        const replayFor = async (): Promise<Row | undefined> => {
          if (idempotencyKey === undefined) return undefined;
          const replay = await this.findByIdempotencyKey(tx, idempotencyKey);
          if (replay === undefined) return undefined;
          if (replay.idempotencyFingerprint !== fingerprint)
            throw studioIdempotencyConflict();
          return replay;
        };
        /* Replay resolves before source lifecycle/visibility gates — the key
         * and fingerprint live on the minted version, so a retry must replay
         * even after the source is archived, purged, or hard-deleted. */
        const earlyReplay = await replayFor();
        if (earlyReplay !== undefined) {
          key = earlyReplay.key;
          return earlyReplay.id;
        }
        const source = await this.findById(tx, id, true);
        if (source === undefined) throw studioDefNotFound();
        key = source.key;
        /* Concurrent first-time retries serialize on the source row lock;
         * recheck under it so the loser replays the winner's mint. */
        const lockedReplay = await replayFor();
        if (lockedReplay !== undefined) return lockedReplay.id;
        this.assertLive(source, "revise");
        if (source.status !== "published" && source.status !== "superseded") {
          throw studioDefStateInvalid("revise", source.status);
        }
        await this.lockCreate(tx, source.key, idempotencyKey);
        if ((await this.findDraft(tx, source.key)) !== undefined) {
          throw studioDefStateInvalid("revise", "a live draft exists");
        }
        const chain = await this.listByKey(tx, source.key, false);
        const version = Math.max(...chain.map((row) => row.version)) + 1;
        const insertInput = {
          ...this.createParentInput(
            { key: source.key } as CreateInput,
            actor,
            fingerprint,
            idempotencyKey,
          ),
          version,
        };
        const draft = await this.insertDefinitionForRevision(
          tx,
          source,
          insertInput,
        );
        this.assertContentSchemaVersionsSupported(
          await this.loadContent(tx, source),
        );
        await this.copyContent(tx, source, draft, actor);
        await this.writeAudit(tx, actor, {
          entityType: this.entityType,
          entityId: draft.id,
          action: "studio.def.created",
          payload: {
            key: draft.key,
            version: draft.version,
            fromVersion: source.version,
            copiedFrom: source.id,
          },
        });
        return draft.id;
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw studioDefStateInvalid("revise", "a live draft exists");
      throw error;
    }
    await this.invalidate(key);
    return this.get(revisedId, actor);
  }

  protected async insertDefinitionForRevision(
    tx: BusinessTx,
    _source: Row,
    input: InsertCompositeRowInput,
  ): Promise<Row> {
    return this.insertDefinition(tx, input);
  }

  /* §8.1 write-side rejection for CONTENT rows: a newer-than-current child
   * marker means a downgrade left rows this binary cannot migrate. Relabeling
   * them current without migration would corrupt the version contract, so
   * publish/revise reject instead — the same 422 posture as a newer parent. */
  protected assertContentSchemaVersionsSupported(content: ChildRow): void {
    for (const row of content as ReadonlyArray<{ schemaVersion: number }>) {
      if (row.schemaVersion > this.currentSchemaVersion()) {
        throw studioSchemaVersionUnsupported(this.kind, row.schemaVersion);
      }
    }
  }

  async publish(id: string, actor: Actor): Promise<Detail> {
    let key = "";
    try {
      key = await this.repo.withTx(async (tx) => {
        /* Two-phase state classification, copied from the T5 machine: the
         * unlocked read classifies caller intent; the locked re-read is the
         * authoritative race boundary. */
        const initial = await this.findById(tx, id, false);
        if (initial === undefined) throw studioDefNotFound();
        this.assertLive(initial, "publish");
        if (initial.status !== "draft")
          throw studioDefStateInvalid("publish", initial.status);
        /* Import locks the whole version chain in ascending version order.
         * Take the same ordered chain lock before touching the draft so a
         * concurrent import/publish cannot acquire the published predecessor
         * and the draft in opposite order. */
        await this.listByKey(tx, initial.key, true);
        const row = await this.findById(tx, id, true);
        if (row === undefined) throw studioDefNotFound();
        if (row.status !== "draft") {
          if (row.status === "published") throw studioPublishConflict();
          throw studioDefStateInvalid("publish", row.status);
        }
        this.assertLive(row, "publish");
        const stored = await this.loadContent(tx, row);
        this.assertContentSchemaVersionsSupported(stored);
        await this.validateContent(
          tx,
          row,
          this.contentInputFromStored(row, stored),
          actor,
        );
        await this.normalizeContentSchemaVersion(tx, stored, actor);

        // The adapter owns the kind-conditional semantics: target-bound kinds
        // supersede their target incumbent; theme's adapter supersedes only
        // rows of the same logical key, never sibling named themes.
        const incumbents = await this.supersedePublished(
          tx,
          row.key,
          row.id,
          actor,
        );
        const publishedAt = new Date();
        const updated = await this.updateDefinition(
          tx,
          row.id,
          {
            updatedBy: actor.userId,
            status: "published",
            schemaVersion: this.currentSchemaVersion(),
            publishedAt,
            publishedBy: actor.userId,
          },
          "draft",
        );
        if (updated === undefined) throw studioPublishConflict();
        if (row.schemaVersion !== this.currentSchemaVersion()) {
          await this.writeAudit(tx, actor, {
            entityType: this.entityType,
            entityId: row.id,
            action: "studio.def.schema-upgraded",
            payload: {
              key: row.key,
              ...(row.name === undefined ? {} : { name: row.name }),
              fromSchemaVersion: row.schemaVersion,
              toSchemaVersion: this.currentSchemaVersion(),
            },
          });
        }
        await this.writeAudit(tx, actor, {
          entityType: this.entityType,
          entityId: row.id,
          action: "studio.def.published",
          payload: {
            key: row.key,
            fromVersion: incumbents[0]?.version ?? null,
            toVersion: row.version,
            status: "published",
            publishedAt: publishedAt.toISOString(),
            publishedBy: actor.userId,
          },
        });
        return row.key;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw studioPublishConflict();
      throw error;
    }
    await this.invalidate(key);
    return this.get(id, actor);
  }

  async unpublish(id: string, actor: Actor): Promise<Detail> {
    const key = await this.repo.withTx(async (tx) => {
      const row = await this.findById(tx, id, true);
      if (row === undefined) throw studioDefNotFound();
      if (row.status !== "published")
        throw studioDefStateInvalid("unpublish", row.status);
      const updated = await this.updateDefinition(
        tx,
        row.id,
        {
          updatedBy: actor.userId,
          status: "superseded",
          publishedAt: null,
          publishedBy: null,
        },
        "published",
      );
      if (updated === undefined)
        throw studioDefStateInvalid("unpublish", row.status);
      await this.writeAudit(tx, actor, {
        tenantId: this.tenantId(),
        actorUserId: actor.userId,
        entityType: this.entityType,
        entityId: row.id,
        action: "studio.def.unpublished",
        beforeVersion: row.version,
        afterVersion: row.version,
        payload: { key: row.key },
      });
      return row.key;
    });
    await this.invalidate(key);
    return this.get(id, actor);
  }

  private async visibilityMutation(
    id: string,
    actor: Actor,
    transition: "archive" | "restore" | "purge" | "unpurge",
    reason?: string,
  ): Promise<Detail> {
    let key: string;
    try {
      key = await this.repo.withTx(async (tx) => {
        const row = await this.findById(tx, id, true);
        if (row === undefined) throw studioDefNotFound();
        if (transition === "archive" && row.status === "published") {
          throw studioDefStateInvalid("archive", "published");
        }
        const state = this.visibilityState(row);
        if (transition === "archive") {
          if (state !== "live") throw studioDefStateInvalid("archive", state);
          await this.updateDefinition(tx, row.id, {
            updatedBy: actor.userId,
            deletedAt: new Date(),
            deletedBy: actor.userId,
          });
        } else if (transition === "restore") {
          if (state !== "archived")
            throw studioDefStateInvalid("restore", state);
          /* Restoring a draft re-enters the live-draft slot — if a successor
           * draft already holds it, that is a lifecycle conflict (the
           * live-only draft index is the concurrency backstop below). */
          if (row.status === "draft") {
            const live = await this.findDraft(tx, row.key);
            if (live !== undefined && live.id !== row.id)
              throw studioDefStateInvalid("restore", "a live draft exists");
          }
          await this.updateDefinition(tx, row.id, {
            updatedBy: actor.userId,
            deletedAt: null,
            deletedBy: null,
          });
        } else if (transition === "purge") {
          if (state !== "archived") throw studioDefStateInvalid("purge", state);
          await this.updateDefinition(tx, row.id, {
            updatedBy: actor.userId,
            purgedAt: new Date(),
          });
        } else {
          if (state !== "purged") throw studioDefStateInvalid("unpurge", state);
          if (actor.roles?.has(SEED_SYSADMIN_ROLE_KEY) !== true) {
            throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
          }
          await this.updateDefinition(tx, row.id, {
            updatedBy: actor.userId,
            purgedAt: null,
          });
        }
        const action = {
          archive: "studio.def.archived",
          restore: "studio.def.restored",
          purge: "studio.def.purged",
          unpurge: "studio.def.unpurged",
        }[transition];
        await this.writeAudit(tx, actor, {
          entityType: this.entityType,
          entityId: row.id,
          action,
          payload: {
            key: row.key,
            ...(reason === undefined ? {} : { reason }),
          },
        });
        return row.key;
      });
    } catch (error) {
      /* Restore races: another tx minted the live draft between findDraft
       * and the stamp-clear — the live-only draft index is the backstop. */
      if (transition === "restore" && isUniqueViolation(error))
        throw studioDefStateInvalid("restore", "a live draft exists");
      throw error;
    }
    await this.invalidate(key);
    return this.get(id, actor);
  }

  archive(id: string, actor: Actor): Promise<Detail> {
    return this.visibilityMutation(id, actor, "archive");
  }
  restore(id: string, actor: Actor): Promise<Detail> {
    return this.visibilityMutation(id, actor, "restore");
  }
  purge(id: string, actor: Actor, reason: string): Promise<Detail> {
    return this.visibilityMutation(id, actor, "purge", reason);
  }
  unpurge(id: string, actor: Actor): Promise<Detail> {
    return this.visibilityMutation(id, actor, "unpurge");
  }

  async hardDelete(
    id: string,
    actor: Actor,
  ): Promise<{ deleted: true; id: string }> {
    const key = await this.repo.withTx(async (tx) => {
      const row = await this.findById(tx, id, true);
      if (row === undefined) throw studioDefNotFound();
      /* §10 posture: privilege + zero references, no visibility-state
       * precondition — purge is the erasure staging state, so requiring
       * live rows would force resurrecting data in order to destroy it.
       * The status gate stays: published rows mutate live navigation on
       * deletion and must be unpublished/superseded first. */
      if (row.status !== "draft" && row.status !== "superseded") {
        throw studioDefStateInvalid("hard-delete", row.status);
      }
      /* No tenant-authored runtime table references these version rows yet;
       * the reference count is therefore zero today, matching the T5 posture. */
      const snapshot = this.detail(row, await this.loadContent(tx, row));
      await this.writeAudit(tx, actor, {
        entityType: this.entityType,
        entityId: row.id,
        action: "studio.def.hard-deleted",
        payload: { key: row.key, hardDelete: true, snapshot },
      });
      await this.deleteDefinition(tx, row.id);
      return row.key;
    });
    await this.invalidate(key);
    return { deleted: true, id };
  }

  protected async invalidate(key: string): Promise<void> {
    if (key !== "")
      await this.engine.invalidateDefinition(this.tenantId(), this.kind, key);
  }
}
