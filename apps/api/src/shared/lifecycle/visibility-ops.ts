import type { HttpException } from "@nestjs/common";

import { SEED_SYSADMIN_ROLE_KEY } from "@myofficehrm/db-business";

import type { AuditEntryInput, AuditWriter } from "../audit/audit-writer.js";
import { permissionDenied } from "../auth/errors.js";
import type { AuthPrincipal } from "../auth/principal.js";
import type { BusinessTx } from "../db/tenant-executor.js";

/**
 * §10's visibility-lifecycle engine (P2-T6 — extracted from
 * `OrgService.lifecycleOps` when the first domain entity arrived):
 * archive/purge/restore/unpurge/hard-delete over the universal
 * `deletedAt`/`purgedAt`/`createdBy` columns, parameterized per entity
 * by a {@link VisibilityDescriptor}.
 *
 * TWO PROFILES, one engine (spec 03 §10 v1.4 — the two-layer model):
 *
 *  • Reference profile (`domainOwnedStatus: false`, the org entities)
 *    — `active` is the entity's live flag: archive writes
 *    `deletedAt + active=false`, restore writes `deletedAt=null +
 *    active=<prompted>`, bulk restore carries the UI's status prompt.
 *
 *  • Domain profile (`domainOwnedStatus: true`, Employee first) —
 *    `status` is domain truth owned by the lifecycle-event stream, so
 *    visibility transitions NEVER write it: archive/purge write only
 *    `deletedAt`/`purgedAt`, restore clears `deletedAt` and the row
 *    returns with its prior status intact, bulk restore takes no
 *    status prompt.
 *
 * Every transition lands its audit row in the same transaction; the
 * domain's `auditPrefix` + error factories keep codes/messages
 * domain-local (org keeps ORG_*, employee keeps EMPLOYEE_*).
 */

export interface VisibilityRow {
  id: string;
  deletedAt: Date | null;
  purgedAt: Date | null;
  createdBy: string | null;
}

export interface VisibilityPatch {
  deletedAt?: Date | null | undefined;
  purgedAt?: Date | null | undefined;
  /** adr/0009 audit tail — the acting principal beside archive/restore
   *  and the rowversion bump. */
  deletedBy?: string | null | undefined;
  updatedBy?: string | null | undefined;
  /** Reference profile only — domain entities carry no `active` flag. */
  active?: boolean | undefined;
}

export interface ReferenceCount {
  entity: string;
  count: number;
}

export type VisibilityVerb =
  "archived" | "purged" | "restored" | "unpurged" | "hardDeleted";

export interface VisibilityDescriptor<Row extends VisibilityRow, Dto> {
  /** Display name — "LegalEntity", "Employee". */
  entity: string;
  /** Audit `entityType` — "legalEntity", "employee". */
  entityType: string;
  /** Audit action prefix — "org.legalEntity" → `org.legalEntity.archived`,
   *  "employee" → `employee.archived`. */
  auditPrefix: string;
  /** true = domain entity — `status` is domain-owned; no `active`
   *  writes anywhere in the engine. */
  domainOwnedStatus: boolean;
  /** The privilege prong of the hard-delete gate. */
  hardDeletePermission: string;
  /** Point-lookup under FOR UPDATE — all-states (no view filter). */
  find: (tx: BusinessTx, id: string) => Promise<Row | undefined>;
  write: (
    tx: BusinessTx,
    id: string,
    patch: VisibilityPatch,
  ) => Promise<Row | undefined>;
  hardDelete: (tx: BusinessTx, id: string) => Promise<void>;
  /** Inbound references for the zero-reference gate (hard delete —
   *  and archive when `archiveRequiresZeroReferences` is set). */
  references: (tx: BusinessTx, id: string) => Promise<ReferenceCount[]>;
  /**
   * When true, ARCHIVE also requires zero inbound references — the
   * §6 tenant-catalog semantics ("merge-first": a referenced catalog
   * row can't be archived until a merge repoints its references).
   * Default false — the org/employee/profile semantics (referenced
   * rows archive fine; references stay valid as history).
   */
  archiveRequiresZeroReferences?: boolean;
  /**
   * The archive gate's reference list when it differs from the
   * hard-delete set — e.g. scope_groups: only `user_roles` bindings
   * block archive (a live grant still resolves through the group);
   * member rows are the group's own content and block hard-delete
   * only. Falls back to `references` when unset.
   */
  archiveReferences?: (tx: BusinessTx, id: string) => Promise<ReferenceCount[]>;
  /**
   * Domain fields this entity's restore clears alongside `deletedAt`
   * — e.g. a catalog's `merged_*_id` alias marker, which the
   * descriptor's `write` nulls on `deletedAt === null`. The restore
   * audit lists them in `changedFields` and records each as explicit
   * `null` in `newValues`, so the removal is an auditable fact rather
   * than an inference from `previousValues` — but ONLY fields that
   * actually transitioned non-null → null; a never-set field reports
   * no phantom change.
   */
  restoreClearFields?: readonly string[];
  toDto: (row: Row) => Dto;
  errors: {
    notFound: (entity: string) => HttpException;
    invalidTransition: (
      entity: string,
      attempted: string,
      current: string,
    ) => HttpException;
    purgeReasonRequired: (entity: string) => HttpException;
    referenced: (entity: string, refs: ReferenceCount[]) => HttpException;
  };
  /**
   * Same-tx removal of what must not outlive a live row (an edit lock) —
   * runs on archive, purge and hard delete, BEFORE the audit row. The
   * audit append takes the tenant's chain lock and keeps it until commit,
   * so every row lock the transaction needs has to be held by then; one
   * taken afterwards can deadlock with any other audited write.
   */
  releaseOnRemoval?: (tx: BusinessTx, id: string) => Promise<void>;
  /** Same-tx post-transition hook — e.g. the `employee.deleted` outbox
   *  event a domain entity emits on hard delete. Runs inside the
   *  transition's transaction, after the audit row — so it must not lock
   *  existing rows (see {@link releaseOnRemoval}). */
  afterTransition?: (
    tx: BusinessTx,
    row: Row,
    verb: VisibilityVerb,
    actor: AuthPrincipal,
  ) => Promise<void>;
}

export interface VisibilityMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

/** The service-supplied half — audit seam, tx runner, entry factory. */
export interface VisibilityEnv {
  audit: AuditWriter;
  tenantId: string;
  withTx: <T>(fn: (tx: BusinessTx) => Promise<T>) => Promise<T>;
  auditEntry: (
    action: string,
    entityType: string,
    entityId: string,
    actor: AuthPrincipal,
    meta: VisibilityMeta,
    extra?: Partial<AuditEntryInput>,
  ) => AuditEntryInput;
}

function stateOf<Row extends VisibilityRow>(
  ops: VisibilityDescriptor<Row, unknown>,
  row: Row,
): string {
  if (row.purgedAt !== null) return "purged";
  if (row.deletedAt !== null) return "archived";
  const active = (row as { active?: boolean }).active;
  return active === false
    ? "inactive"
    : ops.domainOwnedStatus
      ? "live"
      : "active";
}

/** Active|Inactive → Archived: `deleted_at` (+ `active=false` on the
 *  reference profile) in one write. Referenced rows archive fine —
 *  references stay valid as history. */
export async function visibilityArchive<Row extends VisibilityRow, Dto>(
  env: VisibilityEnv,
  ops: VisibilityDescriptor<Row, Dto>,
  id: string,
  actor: AuthPrincipal,
  meta: VisibilityMeta,
): Promise<{ item: Dto }> {
  return env.withTx(async (tx) => {
    const existing = await ops.find(tx, id);
    if (existing === undefined) throw ops.errors.notFound(ops.entity);
    if (existing.deletedAt !== null || existing.purgedAt !== null) {
      throw ops.errors.invalidTransition(
        ops.entity,
        "archive",
        stateOf(ops, existing),
      );
    }
    if (ops.archiveRequiresZeroReferences === true) {
      const refs = await (ops.archiveReferences ?? ops.references)(tx, id);
      if (refs.length > 0) throw ops.errors.referenced(ops.entity, refs);
    }
    const at = new Date();
    const patch: VisibilityPatch = ops.domainOwnedStatus
      ? { deletedAt: at, deletedBy: actor.userId, updatedBy: actor.userId }
      : {
          deletedAt: at,
          deletedBy: actor.userId,
          updatedBy: actor.userId,
          active: false,
        };
    const row = await ops.write(tx, id, patch);
    if (row === undefined) throw ops.errors.notFound(ops.entity);
    await ops.releaseOnRemoval?.(tx, id);
    const changedFields = ops.domainOwnedStatus
      ? ["deletedAt"]
      : ["active", "deletedAt"];
    await env.audit.append(
      tx,
      env.tenantId,
      env.auditEntry(
        `${ops.auditPrefix}.archived`,
        ops.entityType,
        id,
        actor,
        meta,
        { changedFields, newValues: { ...patch, deletedAt: row.deletedAt } },
      ),
    );
    await ops.afterTransition?.(tx, row, "archived", actor);
    return { item: ops.toDto(row) };
  });
}

/** Archived → Purged: UI-state marker only — retention still sweeps on
 *  `deleted_at`. The REASON is §10-mandatory and rides the audit
 *  payload, never a column. */
export async function visibilityPurge<Row extends VisibilityRow, Dto>(
  env: VisibilityEnv,
  ops: VisibilityDescriptor<Row, Dto>,
  id: string,
  reason: string,
  actor: AuthPrincipal,
  meta: VisibilityMeta,
): Promise<{ item: Dto }> {
  return env.withTx(async (tx) => {
    const existing = await ops.find(tx, id);
    if (existing === undefined) throw ops.errors.notFound(ops.entity);
    if (existing.deletedAt === null || existing.purgedAt !== null) {
      throw ops.errors.invalidTransition(
        ops.entity,
        "purge",
        stateOf(ops, existing),
      );
    }
    const trimmed = reason.trim();
    if (trimmed === "") throw ops.errors.purgeReasonRequired(ops.entity);
    const row = await ops.write(tx, id, {
      purgedAt: new Date(),
      updatedBy: actor.userId,
    });
    if (row === undefined) throw ops.errors.notFound(ops.entity);
    await ops.releaseOnRemoval?.(tx, id);
    await env.audit.append(
      tx,
      env.tenantId,
      env.auditEntry(
        `${ops.auditPrefix}.purged`,
        ops.entityType,
        id,
        actor,
        meta,
        {
          changedFields: ["purgedAt"],
          newValues: { purgedAt: row.purgedAt, reason: trimmed },
        },
      ),
    );
    await ops.afterTransition?.(tx, row, "purged", actor);
    return { item: ops.toDto(row) };
  });
}

/**
 * Archived → cleared `deleted_at`. Reference profile writes the
 * prompted `active` (single restore = Active; bulk = the UI's choice);
 * the domain profile clears `deleted_at` ONLY — `status` is
 * domain-owned and returns untouched (bulk restore carries no status
 * prompt there either — `active` is simply undefined).
 *
 * All-or-nothing in one tx; two phases keep lock acquisition monotone:
 * phase 1 takes every row lock in sorted order (consistent across
 * overlapping bulks); phase 2 writes + audits — the only remaining
 * lock is the tenant audit chain's, held only by a tx that needs
 * nothing else. Interleaving row-locks and audit-lock in one loop was
 * a real deadlock shape.
 */
export async function visibilityRestoreRows<Row extends VisibilityRow, Dto>(
  env: VisibilityEnv,
  ops: VisibilityDescriptor<Row, Dto>,
  ids: string[],
  active: boolean | undefined,
  actor: AuthPrincipal,
  meta: VisibilityMeta,
): Promise<{ items: Dto[] }> {
  return env.withTx(async (tx) => {
    const targets: Row[] = [];
    const seen = new Set<string>();
    for (const id of [...ids].sort()) {
      const existing = await ops.find(tx, id);
      if (existing === undefined) throw ops.errors.notFound(ops.entity);
      if (existing.deletedAt === null || existing.purgedAt !== null) {
        throw ops.errors.invalidTransition(
          ops.entity,
          "restore",
          stateOf(ops, existing),
        );
      }
      // A repeated id would pass the state check twice (phase 2 hasn't
      // written yet) — a bulk request is a set, not a list.
      if (seen.has(existing.id)) {
        throw ops.errors.invalidTransition(
          ops.entity,
          "restore",
          "already queued in this request",
        );
      }
      seen.add(existing.id);
      targets.push(existing);
    }
    const items: Dto[] = [];
    for (const existing of targets) {
      const patch: VisibilityPatch = ops.domainOwnedStatus
        ? { deletedAt: null, deletedBy: null, updatedBy: actor.userId }
        : {
            deletedAt: null,
            deletedBy: null,
            updatedBy: actor.userId,
            active,
          };
      const row = await ops.write(tx, existing.id, patch);
      if (row === undefined) throw ops.errors.notFound(ops.entity);
      // `restoreClearFields` are the descriptor-declared domain fields
      // its write clears on restore (a catalog's merge pointer) — the
      // audit records the removal explicitly: each name in
      // `changedFields`, each `null` in `newValues`, the dropped value
      // in `previousValues` (symmetric with `hardDeleted`). Only a
      // field that transitioned non-null → null IS a change — a
      // never-merged row's restore reports no phantom field change in
      // the permanent audit record.
      const wasSet = (v: unknown) => v !== null && v !== undefined;
      const clearFields = (ops.restoreClearFields ?? []).filter(
        (f) =>
          wasSet((existing as Record<string, unknown>)[f]) &&
          !wasSet((row as Record<string, unknown>)[f]),
      );
      const changedFields = [
        ...(ops.domainOwnedStatus ? ["deletedAt"] : ["active", "deletedAt"]),
        ...clearFields,
      ];
      const newValues = {
        ...patch,
        ...Object.fromEntries(clearFields.map((f) => [f, null])),
      };
      await env.audit.append(
        tx,
        env.tenantId,
        env.auditEntry(
          `${ops.auditPrefix}.restored`,
          ops.entityType,
          existing.id,
          actor,
          meta,
          {
            changedFields,
            newValues,
            previousValues: ops.toDto(existing),
          },
        ),
      );
      await ops.afterTransition?.(tx, row, "restored", actor);
      items.push(ops.toDto(row));
    }
    return { items };
  });
}

/** Purged → Archived ONLY (§10: purged → active directly is not
 *  supported) — system-administrator ROLE gate. */
export async function visibilityUnpurge<Row extends VisibilityRow, Dto>(
  env: VisibilityEnv,
  ops: VisibilityDescriptor<Row, Dto>,
  id: string,
  actor: AuthPrincipal,
  meta: VisibilityMeta,
): Promise<{ item: Dto }> {
  if (!actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
    throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
  }
  return env.withTx(async (tx) => {
    const existing = await ops.find(tx, id);
    if (existing === undefined) throw ops.errors.notFound(ops.entity);
    if (existing.purgedAt === null) {
      throw ops.errors.invalidTransition(
        ops.entity,
        "unpurge",
        stateOf(ops, existing),
      );
    }
    const row = await ops.write(tx, id, {
      purgedAt: null,
      updatedBy: actor.userId,
    });
    if (row === undefined) throw ops.errors.notFound(ops.entity);
    await env.audit.append(
      tx,
      env.tenantId,
      env.auditEntry(
        `${ops.auditPrefix}.unpurged`,
        ops.entityType,
        id,
        actor,
        meta,
        { changedFields: ["purgedAt"], newValues: { purgedAt: null } },
      ),
    );
    await ops.afterTransition?.(tx, row, "unpurged", actor);
    return { item: ops.toDto(row) };
  });
}

/**
 * §10 hard delete — the ONLY physical-removal path, gated on BOTH:
 *   1. privilege — the record's creator, the domain's hard-delete
 *      permission holder, or the system-administrator role (checked
 *      FIRST: a denied actor learns nothing about the reference
 *      graph); AND
 *   2. zero references — a referenced row must be archived, never
 *      removed (the RESTRICT FKs backstop a missed check).
 */
export async function visibilityHardDelete<Row extends VisibilityRow, Dto>(
  env: VisibilityEnv,
  ops: VisibilityDescriptor<Row, Dto>,
  id: string,
  actor: AuthPrincipal,
  meta: VisibilityMeta,
): Promise<{ item: { id: string; deleted: true } }> {
  return env.withTx(async (tx) => {
    const existing = await ops.find(tx, id);
    if (existing === undefined) throw ops.errors.notFound(ops.entity);
    const privileged =
      existing.createdBy === actor.userId ||
      actor.permissions.has(ops.hardDeletePermission) ||
      actor.roles.has(SEED_SYSADMIN_ROLE_KEY);
    if (!privileged) {
      throw permissionDenied([
        ops.hardDeletePermission,
        `role:${SEED_SYSADMIN_ROLE_KEY}`,
      ]);
    }
    const refs = await ops.references(tx, id);
    if (refs.length > 0) throw ops.errors.referenced(ops.entity, refs);
    await ops.hardDelete(tx, id);
    await ops.releaseOnRemoval?.(tx, id);
    await env.audit.append(
      tx,
      env.tenantId,
      env.auditEntry(
        `${ops.auditPrefix}.hardDeleted`,
        ops.entityType,
        id,
        actor,
        meta,
        { previousValues: ops.toDto(existing) },
      ),
    );
    await ops.afterTransition?.(tx, existing, "hardDeleted", actor);
    return { item: { id, deleted: true } };
  });
}
