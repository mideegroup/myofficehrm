import type {
  ExpectedRowversion,
  RowversionActor,
  RowversionedView,
} from "@myofficehrm/contracts";

import type { BusinessTx } from "../shared/db/tenant-executor.js";

import { TenantContext } from "../shared/tenancy/tenant-context.js";
import { permissionDenied } from "../shared/auth/errors.js";
import {
  assertExpectedRowversion,
  resolvePreconditionedUpdate,
  type ConcurrencyContext,
  type PreconditionedUpdateResult,
} from "../shared/errors/concurrent-modification.js";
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
  studioEditStale,
  studioIdempotencyConflict,
  studioPublishConflict,
} from "./studio.errors.js";
import { stableFingerprint } from "./studio-composite-definition.service.js";
import type { Actor } from "./studio-forms.service.js";
import type { ListBuildersQuery } from "./studio-builders.dto.js";

export type CanonicalStatus = "draft" | "published" | "suspended";

/** The canonical+workspace row shape (config-engine §7.1). One canonical
 *  row per artifact carries identity/metadata/lifecycle; at most one
 *  ephemeral workspace row carries the editing copy + checkout base. */
export interface CanonicalDefinitionRow {
  tenantId: string;
  id: string;
  key: string;
  version: number;
  status: string;
  schemaVersion: number;
  isWorkspace: boolean;
  baseVersion: number | null;
  idempotencyKey: string | null;
  idempotencyFingerprint: string | null;
  publishedAt: Date | null;
  publishedBy: string | null;
  /** `02` §10.1 — the concurrency token + last-writer stamp. */
  rowversion: number;
  updatedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  deletedAt: Date | null;
  purgedAt: Date | null;
}

/** `02` §10.1's precondition as the direct-write verbs accept it —
 *  optional until the surface makes it mandatory (per-surface rollout). */
export type RowversionPrecondition = {
  [K in keyof ExpectedRowversion]?: ExpectedRowversion[K] | undefined;
};

/** The guard-object form of the kind's definition-row update. */
export interface CanonicalUpdateGuard extends RowversionPrecondition {
  expectedStatus?: CanonicalStatus | undefined;
}

type ActorRefResolver = (
  userId: string | null,
) => Promise<RowversionActor | null>;

export interface InsertCanonicalRowInput {
  key: string;
  /** Named kinds (menus today; themes post-migration) — the canonical
   *  artifact label. Workspace inserts leave it NULL by construction. */
  name?: string | null | undefined;
  version: number;
  status?: CanonicalStatus | undefined;
  isWorkspace?: boolean | undefined;
  baseVersion?: number | null | undefined;
  schemaVersion: number;
  publishedAt?: Date | null | undefined;
  publishedBy?: string | null | undefined;
  createdBy?: string | null | undefined;
  idempotencyKey?: string | null | undefined;
  idempotencyFingerprint?: string | null | undefined;
}

/** Artifact-centric projection fields every canonical-model summary/detail
 *  carries. Workspace rows project the canonical artifact's lifecycle —
 *  their own stored `draft` status is machinery, never a lifecycle state. */
export interface CanonicalProjection extends RowversionedView {
  canonicalId: string;
  isWorkspace: boolean;
  baseVersion: number | null;
  workspaceId: string | null;
  /** `02` §10.1 — the ADDRESSED row's token: a direct write echoes it as
   *  `expectedRowversion` against that same row (the workspace's on an
   *  editing copy, the canonical record's otherwise). */
  rowversion: number;
  /** The addressed row's last writer, resolved to a display name. */
  updatedBy: RowversionActor | null;
}

export interface CanonicalSummary extends CanonicalProjection {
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

export interface CanonicalListResult {
  items: CanonicalSummary[];
  nextCursor: string | null;
  total: number;
}

interface ArtifactPair<Row> {
  canonical: Row;
  workspace: Row | undefined;
  /** The row the caller addressed — canonical or workspace. */
  requested: Row;
}

/**
 * config-engine §7's canonical+workspace lifecycle machine. The lifecycle,
 * editing-copy checkout/publish transaction, idempotency, audit writes,
 * and visibility transitions are deliberately
 * kind-independent so forms/dashboards/themes can migrate onto this service
 * as their consumers satisfy §7.7's snapshot rule; concrete services supply
 * content validation/persistence and the kind's publish-cardinality branch.
 */
export abstract class StudioCanonicalDefinitionService<
  Row extends CanonicalDefinitionRow,
  CreateInput extends object,
  PatchInput extends RowversionPrecondition,
  PreparedContent,
  ChildRow,
  Detail,
> {
  protected abstract readonly kind: "menu" | "dashboard" | "theme" | "form";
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
  protected abstract listAll(tx: BusinessTx): Promise<Row[]>;
  protected abstract listByKey(
    tx: BusinessTx,
    key: string,
    forUpdate?: boolean,
  ): Promise<Row[]>;
  protected abstract insertDefinition(
    tx: BusinessTx,
    input: InsertCanonicalRowInput,
  ): Promise<Row>;
  protected abstract updateDefinition(
    tx: BusinessTx,
    id: string,
    patch: Record<string, unknown>,
    expectedStatus?: CanonicalStatus | undefined,
  ): Promise<Row | undefined>;
  /** `02` §10.1 — the preconditioned form: settles into `updated |
   *  notFound | conflict`, never a silent zero-rows. */
  protected abstract updateDefinitionGuarded(
    tx: BusinessTx,
    id: string,
    patch: Record<string, unknown>,
    guard: CanonicalUpdateGuard,
  ): Promise<PreconditionedUpdateResult<Row>>;
  protected abstract deleteDefinition(
    tx: BusinessTx,
    id: string,
  ): Promise<void>;
  protected abstract deleteContent(tx: BusinessTx, row: Row): Promise<void>;
  /** Suspend the kind's published incumbents by status flip ONLY (§7.1 —
   *  content untouched). Menus suspend tenant-wide; target-bound kinds
   *  suspend per key; named kinds never suspend siblings. */
  protected abstract suspendPublished(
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
  protected abstract detail(
    row: Row,
    content: ChildRow,
    projection: CanonicalProjection,
    canonical: Row,
  ): Detail;
  protected abstract parentMetadata(
    row: Row,
    canonical: Row,
  ): Record<string, unknown>;
  protected abstract currentSchemaVersion(): number;
  /** Removes the artifact's record lock (config-engine §7.5). Called
   *  before the transaction's audit row — see `RecordLockRemover`. */
  protected abstract removeEditLock(
    tx: BusinessTx,
    canonicalId: string,
  ): Promise<void>;

  /** Adapter hook: the key used for cache invalidation — menus invalidate
   *  the resolve-target constant rather than the artifact key. */
  protected invalidateKey(key: string): string {
    return key;
  }

  /* ── artifact resolution ────────────────────────────────────────── */

  /** Resolve the artifact a row id belongs to: the canonical row plus its
   *  workspace (if any), row-locked when `forUpdate`. Callers may address
   *  either row — lifecycle verbs are artifact-level operations. */
  protected async resolveArtifact(
    tx: BusinessTx,
    id: string,
    forUpdate: boolean,
  ): Promise<ArtifactPair<Row>> {
    const requested = await this.findById(tx, id, forUpdate);
    if (requested === undefined) throw studioDefNotFound();
    const rows = await this.listByKey(tx, requested.key, forUpdate);
    const canonical = rows.find((row) => !row.isWorkspace);
    if (canonical === undefined) throw studioDefNotFound();
    const workspace = rows.find((row) => row.isWorkspace);
    return { canonical, workspace, requested };
  }

  /** A per-read memo resolving writer ids to the `{id, name}` actor ref —
   *  a vanished user projects as an absent writer. */
  protected actorRefs(tx: BusinessTx): ActorRefResolver {
    const cache = new Map<string, RowversionActor | null>();
    return async (userId) => {
      if (userId === null) return null;
      if (!cache.has(userId)) {
        const user = await this.repo.findUserById(tx, userId);
        cache.set(
          userId,
          user === undefined ? null : { id: user.id, name: user.displayName },
        );
      }
      return cache.get(userId) ?? null;
    };
  }

  protected async projectionFor(
    pair: ArtifactPair<Row>,
    actorRef: ActorRefResolver,
  ): Promise<CanonicalProjection> {
    const { canonical, workspace, requested } = pair;
    return {
      canonicalId: canonical.id,
      isWorkspace: requested.isWorkspace,
      baseVersion: requested.isWorkspace ? requested.baseVersion : null,
      workspaceId: workspace?.id ?? null,
      rowversion: requested.rowversion,
      updatedBy: await actorRef(requested.updatedBy),
    };
  }

  /* ── `02` §10.1 — the direct-write precondition ──────────────────── */

  /** The conflict context for a write addressed at `addressedId`: the 409
   *  `current` is that row re-read through the endpoint's NORMAL detail
   *  projection inside the same (row-locked) transaction — exactly the
   *  DTO the client loaded. The projection embeds EXACTLY when the actor
   *  holds `studio:read` (the key the detail endpoints demand): read and
   *  write are independent keys, and a write-only caller can fabricate
   *  staleness at zero cost — an unguarded `current` would oracle the
   *  content of any addressed row in any visibility state, archived
   *  included (CWE-862). Interactive editors always hold the read key —
   *  the edit started from a read — so the merge never re-fetches. */
  protected concurrency(
    tx: BusinessTx,
    addressedId: string,
    actor: Actor,
  ): ConcurrencyContext<Row, Detail> & { notFound: typeof studioDefNotFound } {
    return {
      domain: `STUDIO_${this.kind.toUpperCase()}`,
      serialize: () => this.readDetail(tx, addressedId),
      embedCurrent: actor.permissions?.has("studio:read") === true,
      notFound: studioDefNotFound,
    };
  }

  /** Early check for a canonical-record write (identity metadata, status
   *  and visibility flips) — runs after the FOR UPDATE resolve and BEFORE
   *  any dependent write. The token names the addressed row, so a
   *  preconditioned canonical-record write must address the canonical id:
   *  a workspace token can never vouch for the canonical record. */
  protected async assertCanonicalPrecondition(
    tx: BusinessTx,
    pair: ArtifactPair<Row>,
    attempted: string,
    precondition: RowversionPrecondition,
    actor: Actor,
  ): Promise<void> {
    const { expectedRowversion } = precondition;
    if (expectedRowversion === undefined) return;
    if (pair.requested.isWorkspace)
      throw studioDefStateInvalid(
        `${attempted} with expectedRowversion`,
        "workspace-addressed",
      );
    await assertExpectedRowversion(
      pair.canonical,
      expectedRowversion,
      this.concurrency(tx, pair.requested.id, actor),
    );
  }

  /** Early check for publish and discard, which act on the editing copy
   *  while one exists. Any Studio user may have changed it since the
   *  caller looked, so the token must be the copy's own: the canonical
   *  record's can never vouch for content it does not hold. */
  private async assertContentPrecondition(
    tx: BusinessTx,
    pair: ArtifactPair<Row>,
    attempted: string,
    { expectedRowversion }: RowversionPrecondition,
    actor: Actor,
  ): Promise<void> {
    if (expectedRowversion === undefined) return;
    const target = pair.workspace ?? pair.canonical;
    if (pair.requested.id !== target.id)
      throw studioDefStateInvalid(
        `${attempted} from the canonical record`,
        "workspace-open",
      );
    await assertExpectedRowversion(
      target,
      expectedRowversion,
      this.concurrency(tx, target.id, actor),
    );
  }

  /** Every direct definition-row write: stamps the writer and, when the
   *  request carried a precondition, runs the conditional UPDATE and
   *  settles it (missing → 404, stale → 409 with `current`). Without one
   *  the legacy form keeps its exact semantics (`undefined` on a missed
   *  status guard) — per-surface rollout. */
  protected async writeDefinition(
    tx: BusinessTx,
    row: Row,
    patch: Record<string, unknown>,
    actor: Actor,
    options: CanonicalUpdateGuard & { addressedId: string },
  ): Promise<Row | undefined> {
    const { addressedId, expectedRowversion, expectedStatus } = options;
    const stamped = { ...patch, updatedBy: actor.userId };
    if (expectedRowversion === undefined)
      return this.updateDefinition(tx, row.id, stamped, expectedStatus);
    return resolvePreconditionedUpdate(
      await this.updateDefinitionGuarded(tx, row.id, stamped, {
        expectedRowversion,
        expectedStatus,
      }),
      this.concurrency(tx, addressedId, actor),
    );
  }

  protected visibilityState(row: Row): "live" | "archived" | "purged" {
    if (row.purgedAt !== null) return "purged";
    if (row.deletedAt !== null) return "archived";
    return "live";
  }

  protected assertLive(row: Row, attempted: string): void {
    const state = this.visibilityState(row);
    if (state !== "live") throw studioDefStateInvalid(attempted, state);
  }

  protected async writeAudit(
    tx: BusinessTx,
    actor: Actor,
    input: {
      entityType: string;
      entityId: string;
      action: string;
      payload?: Record<string, unknown> | undefined;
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

  protected async summary(
    row: Row,
    pair: ArtifactPair<Row>,
    actorRef: ActorRefResolver,
  ): Promise<CanonicalSummary> {
    const { canonical } = pair;
    const projection = await this.projectionFor(pair, actorRef);
    return {
      id: row.id,
      key: canonical.key,
      /* version/status are artifact projections: the canonical row's
       * traceability counter + lifecycle state, even on workspace rows
       * (whose stored draft/version machinery is never surfaced). */
      version: canonical.version,
      status: canonical.status,
      schemaVersion: row.schemaVersion,
      publishedAt: canonical.publishedAt,
      publishedBy: canonical.publishedBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      createdBy: row.createdBy,
      ...projection,
      ...this.parentMetadata(row, canonical),
    };
  }

  /* ── read surface ───────────────────────────────────────────────── */

  async list(
    query: ListBuildersQuery,
    actor: Actor,
  ): Promise<CanonicalListResult> {
    if (
      query.view === "purged" &&
      actor.roles?.has(SEED_SYSADMIN_ROLE_KEY) !== true
    ) {
      throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
    }
    return this.repo.withTx(async (tx) => {
      const includePurged = actor.roles?.has(SEED_SYSADMIN_ROLE_KEY) === true;
      const rows = await this.listAll(tx);
      /* Group rows into artifacts so workspace rows inherit their
       * canonical row's lifecycle for view/status filtering. */
      const byKey = new Map<string, Row[]>();
      for (const row of rows) {
        const group = byKey.get(row.key) ?? [];
        group.push(row);
        byKey.set(row.key, group);
      }
      const projected: { row: Row; pair: ArtifactPair<Row> }[] = [];
      for (const group of byKey.values()) {
        const canonical = group.find((row) => !row.isWorkspace);
        if (canonical === undefined) continue;
        const workspace = group.find((row) => row.isWorkspace);
        for (const row of group) {
          projected.push({
            row,
            pair: { canonical, workspace, requested: row },
          });
        }
      }
      const filtered = projected.filter(({ pair }) => {
        if (query.key !== undefined && pair.canonical.key !== query.key)
          return false;
        if (
          query.status !== undefined &&
          pair.canonical.status !== query.status
        )
          return false;
        const lifecycle = this.visibilityState(pair.canonical);
        if (query.view === "active") return lifecycle === "live";
        if (query.view === "archived") return lifecycle === "archived";
        if (query.view === "purged") return lifecycle === "purged";
        if (!includePurged && lifecycle === "purged") return false;
        return true;
      });
      /* Canonical before its workspace inside each artifact; artifacts
       * ordered by key. */
      filtered.sort(
        (a, b) =>
          a.pair.canonical.key.localeCompare(b.pair.canonical.key) ||
          Number(a.row.isWorkspace) - Number(b.row.isWorkspace),
      );
      const start = query.cursor
        ? filtered.findIndex(({ row }) => row.id === query.cursor) + 1
        : 0;
      const page = filtered.slice(start, start + query.limit);
      const last = page.at(-1);
      const actorRef = this.actorRefs(tx);
      const items: CanonicalSummary[] = [];
      for (const { row, pair } of page)
        items.push(await this.summary(row, pair, actorRef));
      return {
        items,
        nextCursor:
          start + page.length < filtered.length && last !== undefined
            ? last.row.id
            : null,
        total: filtered.length,
      };
    });
  }

  async get(id: string, _actor: Actor): Promise<Detail> {
    void _actor;
    return this.repo.withTx((tx) => this.readDetail(tx, id));
  }

  /** The detail read projection inside a caller's transaction — `get`'s
   *  body, and the 409 `current` serializer. */
  protected async readDetail(tx: BusinessTx, id: string): Promise<Detail> {
    const pair = await this.resolveArtifact(tx, id, false);
    return this.detail(
      pair.requested,
      await this.loadContent(tx, pair.requested),
      await this.projectionFor(pair, this.actorRefs(tx)),
      pair.canonical,
    );
  }

  /* ── create (canonical draft) ───────────────────────────────────── */

  protected abstract createKey(input: CreateInput): string;
  protected abstract createParentInput(
    input: CreateInput,
    actor: Actor,
    fingerprint: string,
    idempotencyKey?: string,
  ): InsertCanonicalRowInput;
  protected abstract assertCreateConstraints(
    tx: BusinessTx,
    input: CreateInput,
  ): Promise<void>;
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
        await this.assertCreateConstraints(tx, input);
        if ((await this.listByKey(tx, key, false)).length > 0) {
          throw studioDefStateInvalid("create a duplicate key", "existing");
        }
        const row = await this.insertDefinition(
          tx,
          this.createParentInput(input, actor, fingerprint, idempotencyKey),
        );
        /* Kinds that mint content inside the create transaction (the
         * legacy kinds, when they migrate) extend this flow — menus
         * create empty and patch content in afterwards. */
        await this.writeAudit(tx, actor, {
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
        throw studioDefStateInvalid("create a duplicate key", "existing");
      throw error;
    }
    await this.invalidate(key);
    return this.get(id, actor);
  }

  /* ── content writes — workspace-scoped for ever-published artifacts ─ */

  async patch(id: string, input: PatchInput, actor: Actor): Promise<Detail> {
    return this.repo.withTx(async (tx) => {
      const pair = await this.resolveArtifact(tx, id, true);
      const { canonical, workspace, requested } = pair;
      /* The target is always the addressed row. The editing copy belongs
       * to the artifact, not to whoever opened it (§7.5): any Studio
       * editor may write it. */
      let target: Row;
      if (requested.isWorkspace) {
        if (workspace === undefined || workspace.id !== requested.id)
          throw studioDefNotFound();
        target = workspace;
      } else {
        target = canonical;
      }
      /* `02` §10.1 — the content write is a direct write of the target
       * row: fail fast on a stale token BEFORE lifecycle-state
       * validation, so a record that moved underneath the caller always
       * earns the 409 envelope with `current` — even when the same move
       * (a first publish, a visibility flip, an opened workspace) also
       * made the edit itself ineligible. A fresh or absent token falls
       * through to the state machine unchanged: receiving `current`
       * must never make an invalid retry writable. */
      const { expectedRowversion } = input;
      await assertExpectedRowversion(
        target,
        expectedRowversion,
        this.concurrency(tx, requested.id, actor),
      );
      if (canonical.purgedAt !== null)
        throw studioDefStateInvalid("edit content", "purged");
      if (!requested.isWorkspace) {
        if (workspace !== undefined) {
          /* §7.5 — while a workspace exists, direct canonical content
           * writes are blocked for everyone: the workspace is then the
           * artifact's only content write path. */
          throw studioDefStateInvalid("edit content", "workspace-open");
        }
        if (canonical.status !== "draft") {
          /* Ever-published canonical content is frozen between publishes. */
          throw studioDefStateInvalid("edit content", canonical.status);
        }
      }
      const prepared = await this.validateContent(tx, target, input, actor);
      await this.writeDefinition(tx, target, {}, actor, {
        addressedId: requested.id,
        expectedRowversion,
      });
      await this.deleteContent(tx, target);
      await this.insertContent(tx, target, prepared, actor);
      /* §7.6 — NO audit rows for content edits: intermediate states never
       * affected the business; publish carries the snapshot history. */

      /* Read back while the row is still locked: the returned token must
       * name exactly what this call wrote. "Save & publish" publishes it
       * unseen, so a write that lands after the commit has to make that
       * publish stale. */
      return this.readDetail(tx, requested.id);
    });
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
  protected abstract syntheticRow(key: string, input: PatchInput): Row;

  /* §8.1 write-side rejection for newer-than-current content markers. */
  protected assertContentSchemaVersionsSupported(content: ChildRow): void {
    for (const row of content as ReadonlyArray<{ schemaVersion: number }>) {
      if (row.schemaVersion > this.currentSchemaVersion()) {
        throw studioSchemaVersionUnsupported(this.kind, row.schemaVersion);
      }
    }
  }

  /* ── the editing copy: checkout / cancel ────────────────────────── */

  async edit(
    id: string,
    actor: Actor,
    idempotencyKey?: string,
  ): Promise<Detail> {
    let workspaceId: string;
    let key = "";
    try {
      workspaceId = await this.repo.withTx(async (tx) => {
        const pair = await this.resolveArtifact(tx, id, true);
        const { canonical, workspace } = pair;
        key = canonical.key;
        /* §10.1 — checkout is idempotent under the header: a retry of the
         * same keyed request replays the minted workspace instead of
         * tripping the workspace-open conflict. The fingerprint is the
         * checkout intent itself (the artifact identity) — a key reused
         * against different intent conflicts. */
        const fingerprint = stableFingerprint({ artifactId: canonical.id });
        this.assertLive(canonical, "start editing");
        if (workspace !== undefined) {
          if (
            idempotencyKey !== undefined &&
            workspace.idempotencyKey === idempotencyKey
          ) {
            if (workspace.idempotencyFingerprint !== fingerprint)
              throw studioIdempotencyConflict();
            return workspace.id;
          }
          /* There is one copy per artifact: open it, don't mint another. */
          throw studioDefStateInvalid("start editing", "workspace-open");
        }
        if (canonical.status === "draft") {
          /* Never-published artifacts have no workspace concept — the
           * draft canonical is edited in place. */
          throw studioDefStateInvalid("start editing", "draft");
        }
        if (
          canonical.status !== "published" &&
          canonical.status !== "suspended"
        ) {
          throw studioDefStateInvalid("start editing", canonical.status);
        }
        const copy = await this.insertDefinition(tx, {
          key: canonical.key,
          version: canonical.version,
          status: "draft",
          isWorkspace: true,
          baseVersion: canonical.version,
          schemaVersion: canonical.schemaVersion,
          createdBy: actor.userId,
          idempotencyKey: idempotencyKey ?? null,
          idempotencyFingerprint:
            idempotencyKey === undefined ? null : fingerprint,
        });
        this.assertContentSchemaVersionsSupported(
          await this.loadContent(tx, canonical),
        );
        await this.copyContent(tx, canonical, copy, actor);
        await this.writeAudit(tx, actor, {
          entityType: this.entityType,
          entityId: canonical.id,
          action: "studio.def.edit-started",
          payload: {
            key: canonical.key,
            workspaceId: copy.id,
            baseVersion: copy.baseVersion,
          },
        });
        return copy.id;
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw studioDefStateInvalid("start editing", "workspace-open");
      throw error;
    }
    await this.invalidate(key);
    return this.get(workspaceId, actor);
  }

  /** Discards the editing copy. Not how an edit session ends: leaving,
   *  saving and cancelling release the record lock and keep the copy.
   *
   *  `expectedVisibility: "archived"` is for a caller who holds no record
   *  lock because an archived artifact has none to take. A restore leaves
   *  the copy and its version alone, so the version cannot tell them that
   *  the artifact is live again and someone may be editing the copy. The
   *  row locks taken here order this against the restore. */
  async cancelEdit(
    id: string,
    actor: Actor,
    precondition: RowversionPrecondition & {
      expectedVisibility?: "archived" | undefined;
    } = {},
  ): Promise<Detail> {
    let key = "";
    const canonicalId = await this.repo.withTx(async (tx) => {
      const pair = await this.resolveArtifact(tx, id, true);
      const { canonical, workspace } = pair;
      key = canonical.key;
      if (workspace === undefined)
        throw studioDefStateInvalid("cancel editing", "no-workspace");
      await this.assertContentPrecondition(
        tx,
        pair,
        "cancel editing",
        precondition,
        actor,
      );
      const visibility = this.visibilityState(canonical);
      if (
        precondition.expectedVisibility !== undefined &&
        visibility !== precondition.expectedVisibility
      )
        throw studioDefStateInvalid("cancel editing as archived", visibility);
      await this.deleteDefinition(tx, workspace.id);
      await this.writeAudit(tx, actor, {
        entityType: this.entityType,
        entityId: canonical.id,
        action: "studio.def.edit-cancelled",
        payload: {
          key: canonical.key,
          workspaceId: workspace.id,
          baseVersion: workspace.baseVersion,
        },
      });
      return canonical.id;
    });
    await this.invalidate(key);
    return this.get(canonicalId, actor);
  }

  /* ── publish — the §7.2 transaction ─────────────────────────────── */

  /** The tenant-wide publish serialization hook — adapters pick the lock
   *  scope appropriate to their publish cardinality. Two artifacts
   *  publishing concurrently would otherwise lock their rows in opposite
   *  orders and the singleton suspension is a cross-artifact write. */
  protected abstract lockPublish(tx: BusinessTx): Promise<void>;

  private async suspendAndAudit(
    tx: BusinessTx,
    canonical: Row,
    actor: Actor,
  ): Promise<Row[]> {
    const incumbents = await this.suspendPublished(
      tx,
      canonical.key,
      canonical.id,
      actor,
    );
    for (const incumbent of incumbents) {
      await this.writeAudit(tx, actor, {
        entityType: this.entityType,
        entityId: incumbent.id,
        action: "studio.def.suspended",
        payload: {
          key: incumbent.key,
          suspendedByPublishOf: canonical.key,
        },
      });
    }
    return incumbents;
  }

  private async writeSchemaUpgradeAudit(
    tx: BusinessTx,
    canonical: Row,
    actor: Actor,
  ): Promise<void> {
    if (canonical.schemaVersion === this.currentSchemaVersion()) return;
    /* Named kinds (menus) carry their canonical identity in the payload —
     * name lives outside the base row shape, so read it defensively. */
    const name = (canonical as { name?: string | null }).name;
    await this.writeAudit(tx, actor, {
      entityType: this.entityType,
      entityId: canonical.id,
      action: "studio.def.schema-upgraded",
      payload: {
        key: canonical.key,
        ...(name === null || name === undefined ? {} : { name }),
        fromSchemaVersion: canonical.schemaVersion,
        toSchemaVersion: this.currentSchemaVersion(),
      },
    });
  }

  async publish(
    id: string,
    actor: Actor,
    precondition: RowversionPrecondition = {},
  ): Promise<Detail> {
    let key = "";
    let canonicalId: string;
    try {
      canonicalId = await this.repo.withTx(async (tx) => {
        const pair = await this.resolveArtifact(tx, id, true);
        const { canonical, workspace } = pair;
        key = canonical.key;
        await this.assertContentPrecondition(
          tx,
          pair,
          "publish",
          precondition,
          actor,
        );
        this.assertLive(canonical, "publish");
        await this.lockPublish(tx);
        const publishedAt = new Date();

        if (canonical.status === "draft") {
          /* First publish — lightweight: nothing was replaced, the version
           * stays at the draft's 1 (§7.1 — only live-config overwrites
           * increment the traceability counter). */
          const stored = await this.loadContent(tx, canonical);
          this.assertContentSchemaVersionsSupported(stored);
          await this.validateContent(
            tx,
            canonical,
            this.contentInputFromStored(canonical, stored),
            actor,
          );
          await this.normalizeContentSchemaVersion(tx, stored, actor);
          await this.suspendAndAudit(tx, canonical, actor);
          const updated = await this.updateDefinition(
            tx,
            canonical.id,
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
          await this.writeSchemaUpgradeAudit(tx, canonical, actor);
          await this.writeAudit(tx, actor, {
            entityType: this.entityType,
            entityId: canonical.id,
            action: "studio.def.published",
            payload: {
              key: canonical.key,
              fromVersion: null,
              toVersion: canonical.version,
              actor: actor.userId,
              at: publishedAt.toISOString(),
            },
          });
          return canonical.id;
        }

        if (
          canonical.status !== "published" &&
          canonical.status !== "suspended"
        ) {
          throw studioDefStateInvalid("publish", canonical.status);
        }

        if (canonical.status === "suspended" && workspace === undefined) {
          /* §7.1's rollback path — the suspended artifact's content is
           * frozen intact, so republishing is a pure status flip: no
           * version bump, no snapshot (nothing is replaced). The
           * singleton invariant still applies — the incumbent published
           * artifact suspends in the same transaction. The flip stays
           * gated on the stored grammar remaining readable. */
          const stored = await this.loadContent(tx, canonical);
          this.assertContentSchemaVersionsSupported(stored);
          await this.suspendAndAudit(tx, canonical, actor);
          const updated = await this.updateDefinition(
            tx,
            canonical.id,
            {
              updatedBy: actor.userId,
              status: "published",
              publishedAt,
              publishedBy: actor.userId,
            },
            "suspended",
          );
          if (updated === undefined) throw studioPublishConflict();
          await this.writeAudit(tx, actor, {
            entityType: this.entityType,
            entityId: canonical.id,
            action: "studio.def.published",
            payload: {
              key: canonical.key,
              fromVersion: null,
              toVersion: canonical.version,
              actor: actor.userId,
              at: publishedAt.toISOString(),
              republish: true,
            },
          });
          return canonical.id;
        }

        if (workspace === undefined)
          throw studioDefStateInvalid("publish", "no-workspace");
        if (workspace.baseVersion !== canonical.version) {
          throw studioEditStale(workspace.baseVersion ?? 0, canonical.version);
        }

        /* The snapshot of the REPLACED content is taken before the
         * overwrite — §7.6's destruction-answer rule. */
        const canonicalContent = await this.loadContent(tx, canonical);
        const snapshot = {
          schemaVersion: canonical.schemaVersion,
          ...(this.contentInputFromStored(
            canonical,
            canonicalContent,
          ) as Record<string, unknown>),
        };
        const workspaceContent = await this.loadContent(tx, workspace);
        this.assertContentSchemaVersionsSupported(workspaceContent);
        await this.validateContent(
          tx,
          workspace,
          this.contentInputFromStored(workspace, workspaceContent),
          actor,
        );
        await this.deleteContent(tx, canonical);
        await this.copyContent(tx, workspace, canonical, actor);
        await this.deleteDefinition(tx, workspace.id);
        await this.suspendAndAudit(tx, canonical, actor);
        const toVersion = canonical.version + 1;
        const updated = await this.updateDefinition(tx, canonical.id, {
          updatedBy: actor.userId,
          status: "published",
          version: toVersion,
          schemaVersion: this.currentSchemaVersion(),
          publishedAt,
          publishedBy: actor.userId,
        });
        if (updated === undefined) throw studioPublishConflict();
        await this.writeSchemaUpgradeAudit(tx, canonical, actor);
        await this.writeAudit(tx, actor, {
          entityType: this.entityType,
          entityId: canonical.id,
          action: "studio.def.published",
          payload: {
            key: canonical.key,
            fromVersion: canonical.version,
            toVersion,
            actor: actor.userId,
            at: publishedAt.toISOString(),
            snapshot,
          },
        });
        return canonical.id;
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw studioPublishConflict();
      throw error;
    }
    await this.invalidate(key);
    return this.get(canonicalId, actor);
  }

  /* ── unpublish — the lightweight status flip ────────────────────── */

  async unpublish(
    id: string,
    actor: Actor,
    precondition: RowversionPrecondition = {},
  ): Promise<Detail> {
    let key = "";
    const canonicalId = await this.repo.withTx(async (tx) => {
      const pair = await this.resolveArtifact(tx, id, true);
      const { canonical } = pair;
      key = canonical.key;
      /* `02` §10.1 — the stale-token check precedes lifecycle-state
       * validation: a record that moved (another unpublish, a rename, an
       * archive) earns the 409 envelope with `current`; a fresh or
       * absent token still rejects here when the flip is ineligible. */
      await this.assertCanonicalPrecondition(
        tx,
        pair,
        "unpublish",
        precondition,
        actor,
      );
      this.assertLive(canonical, "unpublish");
      if (canonical.status !== "published")
        throw studioDefStateInvalid("unpublish", canonical.status);
      /* Status flip ONLY — content, version, and the published stamps
       * stay untouched, so republishing is the lightweight rollback. */
      const updated = await this.writeDefinition(
        tx,
        canonical,
        { status: "suspended" },
        actor,
        {
          addressedId: id,
          expectedStatus: "published",
          expectedRowversion: precondition.expectedRowversion,
        },
      );
      if (updated === undefined)
        throw studioDefStateInvalid("unpublish", canonical.status);
      await this.writeAudit(tx, actor, {
        entityType: this.entityType,
        entityId: canonical.id,
        action: "studio.def.unpublished",
        beforeVersion: canonical.version,
        afterVersion: canonical.version,
        payload: { key: canonical.key },
      });
      return canonical.id;
    });
    await this.invalidate(key);
    return this.get(canonicalId, actor);
  }

  /* ── §10 visibility transitions — removal destroys the workspace ─── */

  protected async destroyWorkspace(
    tx: BusinessTx,
    workspace: Row | undefined,
  ): Promise<boolean> {
    if (workspace === undefined) return false;
    await this.deleteDefinition(tx, workspace.id);
    return true;
  }

  protected async visibilityMutation(
    id: string,
    actor: Actor,
    transition: "archive" | "restore" | "purge" | "unpurge",
    reason?: string,
    precondition: RowversionPrecondition = {},
  ): Promise<Detail> {
    let key = "";
    const canonicalId = await this.repo.withTx(async (tx) => {
      const pair = await this.resolveArtifact(tx, id, true);
      const { canonical, workspace } = pair;
      key = canonical.key;
      /* Authorization first — an actor without the transition's privilege
       * learns nothing about the artifact's state. */
      if (
        transition === "unpurge" &&
        actor.roles?.has(SEED_SYSADMIN_ROLE_KEY) !== true
      ) {
        throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
      }
      /* `02` §10.1 — fail fast on a stale token BEFORE the workspace is
       * destroyed, and BEFORE lifecycle-state validation: a record that
       * moved earns the 409 envelope with `current` even when the move
       * also made the transition ineligible; a fresh or absent token
       * still rejects on state below. */
      await this.assertCanonicalPrecondition(
        tx,
        pair,
        transition,
        precondition,
        actor,
      );
      if (transition === "archive" && canonical.status === "published") {
        throw studioDefStateInvalid("archive", "published");
      }
      const state = this.visibilityState(canonical);
      const required = {
        archive: "live",
        restore: "archived",
        purge: "archived",
        unpurge: "purged",
      }[transition];
      if (state !== required) throw studioDefStateInvalid(transition, state);
      const patch = {
        archive: { deletedAt: new Date(), deletedBy: actor.userId },
        restore: { deletedAt: null, deletedBy: null },
        purge: { purgedAt: new Date() },
        unpurge: { purgedAt: null },
      }[transition];
      const removal = transition === "archive" || transition === "purge";
      if (removal) await this.removeEditLock(tx, canonical.id);
      const workspaceDiscarded = removal
        ? await this.destroyWorkspace(tx, workspace)
        : false;
      await this.writeDefinition(tx, canonical, patch, actor, {
        addressedId: id,
        expectedRowversion: precondition.expectedRowversion,
      });
      const action = {
        archive: "studio.def.archived",
        restore: "studio.def.restored",
        purge: "studio.def.purged",
        unpurge: "studio.def.unpurged",
      }[transition];
      await this.writeAudit(tx, actor, {
        entityType: this.entityType,
        entityId: canonical.id,
        action,
        payload: {
          key: canonical.key,
          ...(reason === undefined ? {} : { reason }),
          ...(workspaceDiscarded ? { workspaceDiscarded: true } : {}),
        },
      });
      return canonical.id;
    });
    await this.invalidate(key);
    return this.get(canonicalId, actor);
  }

  archive(
    id: string,
    actor: Actor,
    precondition: RowversionPrecondition = {},
  ): Promise<Detail> {
    return this.visibilityMutation(
      id,
      actor,
      "archive",
      undefined,
      precondition,
    );
  }
  restore(id: string, actor: Actor): Promise<Detail> {
    return this.visibilityMutation(id, actor, "restore");
  }
  purge(
    id: string,
    actor: Actor,
    reason: string,
    precondition: RowversionPrecondition = {},
  ): Promise<Detail> {
    return this.visibilityMutation(id, actor, "purge", reason, precondition);
  }
  unpurge(id: string, actor: Actor): Promise<Detail> {
    return this.visibilityMutation(id, actor, "unpurge");
  }

  /* ── hard delete — plain §10 posture ────────────────────────────── */

  async hardDelete(
    id: string,
    actor: Actor,
  ): Promise<{ deleted: true; id: string }> {
    let key = "";
    await this.repo.withTx(async (tx) => {
      const pair = await this.resolveArtifact(tx, id, true);
      const { canonical, workspace } = pair;
      key = canonical.key;
      /* §10: privilege + zero references, no visibility precondition; the
       * non-published status gate still applies. Menus have no inbound
       * references today. Deleting the artifact destroys its editing copy
       * in the same tx. */
      if (canonical.status === "published") {
        throw studioDefStateInvalid("hard-delete", canonical.status);
      }
      const snapshot = this.detail(
        canonical,
        await this.loadContent(tx, canonical),
        await this.projectionFor(
          { ...pair, requested: canonical },
          this.actorRefs(tx),
        ),
        canonical,
      );
      await this.removeEditLock(tx, canonical.id);
      await this.writeAudit(tx, actor, {
        entityType: this.entityType,
        entityId: canonical.id,
        action: "studio.def.hard-deleted",
        payload: { key: canonical.key, hardDelete: true, snapshot },
      });
      if (workspace !== undefined)
        await this.deleteDefinition(tx, workspace.id);
      await this.deleteDefinition(tx, canonical.id);
    });
    await this.invalidate(key);
    return { deleted: true, id };
  }

  protected async invalidate(key: string): Promise<void> {
    if (key !== "")
      await this.engine.invalidateDefinition(
        this.tenantId(),
        this.kind,
        this.invalidateKey(key),
      );
  }
}
