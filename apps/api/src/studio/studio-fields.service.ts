import { Inject, Injectable } from "@nestjs/common";

import {
  FIELD_TYPES,
  fieldConfigSchemas,
  type FieldType,
} from "@myofficehrm/studio-schemas";

import {
  AuditWriter,
  type AuditEntryInput,
} from "../shared/audit/audit-writer.js";
import { permissionDenied, validationFailed } from "../shared/auth/errors.js";
import type { AuthPrincipal } from "../shared/auth/principal.js";
import type { BusinessTx } from "../shared/db/tenant-executor.js";
import { TenantContext } from "../shared/tenancy/tenant-context.js";
import {
  isUniqueViolation,
  SEED_SYSADMIN_ROLE_KEY,
} from "../shared/org/org.repository.js";
import { StudioEngineService } from "../shared/studio/studio-engine.service.js";
import { studioValidationFailed } from "../shared/studio/studio.errors.js";
import { StudioRepository } from "../shared/studio/studio.repository.js";
import type {
  CreateFieldBody,
  ListFieldsQuery,
  PatchFieldBody,
} from "./studio-fields.dto.js";
import {
  studioFieldFrozen,
  studioFieldKeyInUse,
  studioFieldNotFound,
  studioFieldReferenced,
  studioFieldStateInvalid,
  studioIdempotencyConflict,
} from "./studio.errors.js";

type Row = NonNullable<
  Awaited<ReturnType<StudioRepository["findCustomFieldDefinitionById"]>>
>;

export interface StudioRequestMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

export interface StudioFieldDto {
  id: string;
  key: string;
  target: string;
  type: string;
  label: string;
  helpText: string | null;
  fieldGroup: string | null;
  config: unknown;
  active: boolean;
  schemaVersion: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  deletedAt: string | null;
  purgedAt: string | null;
}

function toDto(row: Row): StudioFieldDto {
  return {
    id: row.id,
    key: row.key,
    target: row.target,
    type: row.type,
    label: row.label,
    helpText: row.helpText,
    fieldGroup: row.fieldGroup,
    config: row.config,
    active: row.active,
    schemaVersion: row.schemaVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    createdBy: row.createdBy,
    deletedAt: row.deletedAt?.toISOString() ?? null,
    purgedAt: row.purgedAt?.toISOString() ?? null,
  };
}

function stateOf(row: Row): string {
  if (row.purgedAt !== null) return "purged";
  if (row.deletedAt !== null) return "archived";
  return row.active ? "active" : "inactive";
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, stable(v)]),
    );
  }
  return value;
}

function fingerprintOf(shape: {
  key: string;
  target: string;
  type: string;
  label: string;
  helpText?: string | null;
  fieldGroup?: string | null;
  config: unknown;
}): string {
  return JSON.stringify(
    stable({
      key: shape.key,
      target: shape.target,
      type: shape.type,
      label: shape.label,
      helpText: shape.helpText ?? null,
      fieldGroup: shape.fieldGroup ?? null,
      config: shape.config,
    }),
  );
}

function inputFingerprint(input: CreateFieldBody): string {
  return fingerprintOf({
    key: input.key,
    target: input.target,
    type: input.type,
    label: input.label,
    ...(input.helpText === undefined ? {} : { helpText: input.helpText }),
    ...(input.fieldGroup === undefined ? {} : { fieldGroup: input.fieldGroup }),
    config: input.config ?? {},
  });
}

function rowFingerprint(row: Row): string {
  return fingerprintOf({
    key: row.key,
    target: row.target,
    type: row.type,
    label: row.label,
    helpText: row.helpText,
    fieldGroup: row.fieldGroup,
    config: row.config,
  });
}

function auditEntry(
  action: string,
  row: Row,
  actor: AuthPrincipal,
  meta: StudioRequestMeta,
  extra?: Partial<AuditEntryInput>,
): AuditEntryInput {
  return {
    action,
    actorId: actor.userId,
    actorType: "user",
    entityType: "customField",
    entityId: row.id,
    ...(meta.requestId === undefined ? {} : { requestId: meta.requestId }),
    ...(meta.ip === undefined ? {} : { ip: meta.ip }),
    ...(meta.userAgent === undefined ? {} : { userAgent: meta.userAgent }),
    ...extra,
  };
}

function property(row: Row, key: string): unknown {
  return (row as unknown as Record<string, unknown>)[key];
}

/** `/studio/fields` (config-engine §10.1) — the atom CRUD+lifecycle
 *  surface. The service owns §3.2's reference-gated frozen axes, the
 *  forever-key replay posture, same-tx §13 audit rows, and descriptor
 *  invalidation on every state change. */
@Injectable()
export class StudioFieldsService {
  constructor(
    @Inject(StudioRepository) private readonly repo: StudioRepository,
    @Inject(StudioEngineService) private readonly engine: StudioEngineService,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  private validateConfig(type: string, config: unknown): void {
    if (!(FIELD_TYPES as readonly string[]).includes(type)) {
      throw validationFailed([{ path: "type", message: "unknown field type" }]);
    }
    const result = fieldConfigSchemas[type as FieldType].safeParse(
      config ?? {},
    );
    if (result.success) return;
    throw studioValidationFailed(
      result.error.issues.map((issue) => ({
        path: `config.${issue.path.join(".")}`.replace(/\.$/, ""),
        code:
          "params" in issue &&
          typeof issue.params === "object" &&
          issue.params !== null &&
          typeof (issue.params as { code?: unknown }).code === "string"
            ? String((issue.params as { code: string }).code)
            : "bad-value-type",
        message: issue.message,
      })),
    );
  }

  async list(
    query: ListFieldsQuery,
    actor: AuthPrincipal,
  ): Promise<{
    items: StudioFieldDto[];
    nextCursor: string | null;
  }> {
    return this.repo.withTx(async (tx) => {
      const view = query.view ?? "list";
      // 03 §10 — the Purged view is system-administrator-role-gated at
      // the read, independent of the studio:read surface key.
      if (view === "purged" && !actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
        throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
      }
      let rows = (await this.repo.listCustomFieldDefinitions(tx))
        .sort((a, b) =>
          a.target === b.target
            ? a.key < b.key
              ? -1
              : a.key > b.key
                ? 1
                : 0
            : a.target < b.target
              ? -1
              : 1,
        )
        .filter((row) => {
          if (query.target !== undefined && row.target !== query.target)
            return false;
          if (view === "archived")
            return row.deletedAt !== null && row.purgedAt === null;
          if (view === "purged")
            return row.deletedAt !== null && row.purgedAt !== null;
          return row.deletedAt === null;
        });
      if (query.cursor !== undefined) {
        const [target = "", key = ""] = query.cursor.split(":", 2);
        rows = rows.filter(
          (row) =>
            row.target > target || (row.target === target && row.key > key),
        );
      }
      const page = rows.slice(0, query.limit + 1);
      const visible = page.slice(0, query.limit);
      const last = visible[visible.length - 1];
      return {
        items: visible.map(toDto),
        nextCursor:
          page.length > query.limit && last !== undefined
            ? `${last.target}:${last.key}`
            : null,
      };
    });
  }

  async get(id: string): Promise<{ item: StudioFieldDto }> {
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.findCustomFieldDefinitionById(tx, id);
      if (row === undefined) throw studioFieldNotFound();
      return { item: toDto(row) };
    });
  }

  async create(
    input: CreateFieldBody,
    idempotencyKey: string | undefined,
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
  ): Promise<{ item: StudioFieldDto }> {
    this.validateConfig(input.type, input.config ?? {});
    const fp = inputFingerprint(input);
    const result = await this.repo.withTx(async (tx) => {
      await this.repo.lockCustomFieldCreate(
        tx,
        input.target,
        input.key,
        idempotencyKey,
      );
      if (idempotencyKey !== undefined) {
        const replay =
          await this.repo.findCustomFieldDefinitionByIdempotencyKey(
            tx,
            idempotencyKey,
          );
        if (replay !== undefined) {
          if ((replay.idempotencyFingerprint ?? rowFingerprint(replay)) !== fp)
            throw studioIdempotencyConflict();
          return { row: replay, replayed: true };
        }
      }
      if (
        (await this.repo.findCustomFieldDefinitionByKey(
          tx,
          input.target,
          input.key,
        )) !== undefined
      ) {
        throw studioFieldKeyInUse(input.key, input.target);
      }
      let row: Row;
      try {
        row = await this.repo.insertCustomFieldDefinition(tx, {
          key: input.key,
          target: input.target,
          type: input.type,
          label: input.label,
          ...(input.helpText === undefined ? {} : { helpText: input.helpText }),
          ...(input.fieldGroup === undefined
            ? {}
            : { fieldGroup: input.fieldGroup }),
          config: input.config ?? {},
          active: true,
          schemaVersion: 1,
          createdBy: actor.userId,
          ...(idempotencyKey === undefined
            ? {}
            : { idempotencyKey, idempotencyFingerprint: fp }),
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        if (
          (await this.repo.findCustomFieldDefinitionByKey(
            tx,
            input.target,
            input.key,
          )) !== undefined
        ) {
          throw studioFieldKeyInUse(input.key, input.target);
        }
        if (idempotencyKey !== undefined) {
          const holder =
            await this.repo.findCustomFieldDefinitionByIdempotencyKey(
              tx,
              idempotencyKey,
            );
          if (holder !== undefined) {
            if (
              (holder.idempotencyFingerprint ?? rowFingerprint(holder)) !== fp
            )
              throw studioIdempotencyConflict();
            return { row: holder, replayed: true };
          }
        }
        throw error;
      }
      await this.audit.append(
        tx,
        this.tenantId(),
        auditEntry("studio.field.created", row, actor, meta, {
          changedFields: [
            "active",
            "config",
            "fieldGroup",
            "helpText",
            "key",
            "label",
            "target",
            "type",
          ],
          newValues: toDto(row),
        }),
      );
      return { row, replayed: false };
    });
    if (!result.replayed) {
      this.engine.invalidateCustomField(result.row.tenantId, result.row.target);
    }
    return { item: toDto(result.row) };
  }

  private async references(tx: BusinessTx, row: Row) {
    const bindings = await this.repo.countFormFieldBindingsForCustomField(
      tx,
      row.id,
    );
    const values = await this.repo.countEmployeesWithCustomFieldKey(
      tx,
      row.key,
    );
    return [
      ...(bindings > 0 ? [{ entity: "form_fields", count: bindings }] : []),
      ...(values > 0
        ? [{ entity: "employees.custom_fields", count: values }]
        : []),
    ];
  }

  async patch(
    id: string,
    input: PatchFieldBody,
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
  ): Promise<{ item: StudioFieldDto }> {
    const row = await this.repo.withTx(async (tx) => {
      const existing = await this.repo.findCustomFieldDefinitionById(
        tx,
        id,
        true,
      );
      if (existing === undefined) throw studioFieldNotFound();
      const state = stateOf(existing);
      // 03 §10 — archived rows still take field edits (history
      // corrections); purged rows are frozen entirely.
      if (state === "purged") {
        throw studioFieldStateInvalid("patch", state);
      }
      const nextType = input.type ?? existing.type;
      const nextConfig = input.config ?? existing.config;
      this.validateConfig(nextType, nextConfig);
      const frozen = [
        ...(input.type !== undefined && input.type !== existing.type
          ? ["type"]
          : []),
        ...(input.fieldGroup !== undefined &&
        input.fieldGroup !== existing.fieldGroup
          ? ["fieldGroup"]
          : []),
      ];
      if (
        frozen.length > 0 &&
        (await this.references(tx, existing)).length > 0
      ) {
        throw studioFieldFrozen(frozen);
      }
      const patch = {
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(input.helpText !== undefined ? { helpText: input.helpText } : {}),
        ...(input.fieldGroup !== undefined
          ? { fieldGroup: input.fieldGroup }
          : {}),
        ...(input.config !== undefined ? { config: input.config } : {}),
      };
      const updated = await this.repo.updateCustomFieldDefinition(tx, id, {
        ...patch,
        updatedBy: actor.userId,
      });
      if (updated === undefined) throw studioFieldNotFound();
      const changedFields = Object.keys(patch).filter(
        (key) =>
          JSON.stringify(property(existing, key)) !==
          JSON.stringify(property(updated, key)),
      );
      if (changedFields.length > 0) {
        await this.audit.append(
          tx,
          this.tenantId(),
          auditEntry("studio.field.updated", updated, actor, meta, {
            changedFields,
            previousValues: Object.fromEntries(
              changedFields.map((key) => [key, property(existing, key)]),
            ),
            newValues: Object.fromEntries(
              changedFields.map((key) => [key, property(updated, key)]),
            ),
          }),
        );
      }
      return updated;
    });
    this.engine.invalidateCustomField(row.tenantId, row.target);
    return { item: toDto(row) };
  }

  private async transition(
    id: string,
    verb:
      | "deactivated"
      | "activated"
      | "archived"
      | "restored"
      | "purged"
      | "unpurged",
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
    reason?: string,
  ): Promise<{ item: StudioFieldDto }> {
    const row = await this.repo.withTx(async (tx) => {
      const existing = await this.repo.findCustomFieldDefinitionById(
        tx,
        id,
        true,
      );
      if (existing === undefined) throw studioFieldNotFound();
      const state = stateOf(existing);
      let patch: {
        active?: boolean;
        deletedAt?: Date | null;
        deletedBy?: string | null;
        purgedAt?: Date | null;
      };
      if (verb === "deactivated") {
        if (state !== "active")
          throw studioFieldStateInvalid("deactivate", state);
        patch = { active: false };
      } else if (verb === "activated") {
        if (state !== "inactive")
          throw studioFieldStateInvalid("activate", state);
        patch = { active: true };
      } else if (verb === "archived") {
        if (state !== "active" && state !== "inactive") {
          throw studioFieldStateInvalid("archive", state);
        }
        patch = {
          deletedAt: new Date(),
          deletedBy: actor.userId,
          active: false,
        };
      } else if (verb === "restored") {
        if (state !== "archived")
          throw studioFieldStateInvalid("restore", state);
        patch = { deletedAt: null, deletedBy: null, active: true };
      } else if (verb === "purged") {
        if (state !== "archived") throw studioFieldStateInvalid("purge", state);
        patch = { purgedAt: new Date() };
      } else {
        if (state !== "purged") throw studioFieldStateInvalid("unpurge", state);
        patch = { purgedAt: null };
      }
      const updated = await this.repo.updateCustomFieldDefinition(tx, id, {
        ...patch,
        updatedBy: actor.userId,
      });
      if (updated === undefined) throw studioFieldNotFound();
      const changedFields = Object.keys(patch);
      await this.audit.append(
        tx,
        this.tenantId(),
        auditEntry(`studio.field.${verb}`, updated, actor, meta, {
          changedFields,
          previousValues: Object.fromEntries(
            changedFields.map((key) => [key, property(existing, key)]),
          ),
          newValues: {
            ...Object.fromEntries(
              changedFields.map((key) => [key, property(updated, key)]),
            ),
            ...(reason === undefined ? {} : { reason }),
          },
        }),
      );
      return updated;
    });
    this.engine.invalidateCustomField(row.tenantId, row.target);
    return { item: toDto(row) };
  }

  deactivate(id: string, actor: AuthPrincipal, meta: StudioRequestMeta) {
    return this.transition(id, "deactivated", actor, meta);
  }
  activate(id: string, actor: AuthPrincipal, meta: StudioRequestMeta) {
    return this.transition(id, "activated", actor, meta);
  }
  archive(id: string, actor: AuthPrincipal, meta: StudioRequestMeta) {
    return this.transition(id, "archived", actor, meta);
  }
  restore(id: string, actor: AuthPrincipal, meta: StudioRequestMeta) {
    return this.transition(id, "restored", actor, meta);
  }
  purge(
    id: string,
    reason: string,
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
  ) {
    return this.transition(id, "purged", actor, meta, reason.trim());
  }
  unpurge(id: string, actor: AuthPrincipal, meta: StudioRequestMeta) {
    // 03 §10 — purged-state reversion is system-administrator-only even
    // though §9.1 mints no separate unpurge permission key.
    if (!actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
      throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
    }
    return this.transition(id, "unpurged", actor, meta);
  }

  async hardDelete(
    id: string,
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
  ): Promise<{ item: { id: string; deleted: true } }> {
    const row = await this.repo.withTx(async (tx) => {
      const existing = await this.repo.findCustomFieldDefinitionById(
        tx,
        id,
        true,
      );
      if (existing === undefined) throw studioFieldNotFound();
      const refs = await this.references(tx, existing);
      if (refs.length > 0) throw studioFieldReferenced(refs);
      await this.repo.deleteCustomFieldDefinition(tx, id);
      await this.audit.append(
        tx,
        this.tenantId(),
        auditEntry("studio.field.hard-deleted", existing, actor, meta, {
          previousValues: toDto(existing),
        }),
      );
      return existing;
    });
    this.engine.invalidateCustomField(row.tenantId, row.target);
    return { item: { id, deleted: true } };
  }
}
