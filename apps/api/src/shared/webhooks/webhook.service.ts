import { createHash, randomBytes } from "node:crypto";

import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { z } from "zod";

import type {
  WebhookDeliveryRow,
  WebhookSubscriptionRow,
} from "@myofficehrm/db-business";

import { AuditWriter, type AuditEntryInput } from "../audit/audit-writer.js";
import { permissionDenied, validationFailed } from "../auth/errors.js";
import type { AuthPrincipal } from "../auth/principal.js";
import type { BusinessTx } from "../db/tenant-executor.js";
import { SEED_SYSADMIN_ROLE_KEY } from "../org/org.repository.js";
import { OutboxService } from "../outbox/outbox.service.js";
import { TenantContext } from "../tenancy/tenant-context.js";

import {
  isPublicWebhookEventType,
  PUBLIC_WEBHOOK_EVENT_TYPES,
} from "./event-registry.js";
import {
  defaultWebhookDnsResolver,
  validatePublicWebhookTarget,
  WebhookSsrfError,
  type WebhookDnsResolver,
} from "./ssrf.js";
import {
  webhookEndpointRejected,
  webhookIdempotencyConflict,
  webhookNotFound,
  webhookReferenced,
  webhookStateInvalid,
  webhookValidationFailed,
} from "./webhook.errors.js";
import { WebhookRepository } from "./webhook.repository.js";
import {
  SecureWebhookTransport,
  signWebhookBody,
  webhookBackoffMs,
  WEBHOOK_MAX_ATTEMPTS,
  type WebhookTransport,
} from "./webhook-transport.js";

export type WebhookRequestMeta = {
  ip?: string | undefined;
  userAgent?: string | undefined;
  requestId?: string | undefined;
};

const createBodySchema = z.strictObject({
  url: z.string().trim().min(1).max(2048),
  events: z.array(z.string().trim().min(1)).min(1).max(100),
  active: z.boolean().optional(),
});
const patchBodySchema = z.strictObject({
  url: z.string().trim().min(1).max(2048).optional(),
  events: z.array(z.string().trim().min(1)).min(1).max(100).optional(),
});
const purgeBodySchema = z.strictObject({
  reason: z.string().trim().min(1).max(1000),
});
const listQuerySchema = z.strictObject({
  view: z.enum(["active", "archived", "purged"]).optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: z.string().uuid().optional(),
});
const deliveriesQuerySchema = z.strictObject({
  status: z.enum(["pending", "delivered", "failed", "cancelled"]).optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
  cursor: z.string().uuid().optional(),
});

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => stable(v)).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(stable(value)).digest("hex");
}

function parseWith<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw validationFailed(
      parsed.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    );
  }
  return parsed.data;
}

function validateEvents(events: readonly string[]): string[] {
  const unique = [...new Set(events)];
  const invalid = unique.filter((event) => !isPublicWebhookEventType(event));
  if (invalid.length > 0) {
    throw webhookValidationFailed([
      {
        path: "events",
        message: `events must name exact registry event types; invalid: ${invalid.join(", ")}`,
      },
    ]);
  }
  return unique.sort();
}

function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

function visibilityState(row: WebhookSubscriptionRow): string {
  if (row.purgedAt !== null) return "purged";
  if (row.deletedAt !== null) return "archived";
  return row.active ? "active" : "inactive";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function trimError(message: string): string {
  return message.replaceAll(/\s+/g, " ").trim().slice(0, 1000);
}

export interface WebhookSubscriptionDetail {
  subscription: WebhookSubscriptionRow;
  deliveryCounts: Record<
    "pending" | "delivered" | "failed" | "cancelled",
    number
  >;
  /** Present ONLY in the create/rotate response edge. */
  secret?: string | undefined;
  replayed?: boolean | undefined;
}

/** workflow-reporting §16 — administration, fan-out, and delivery worker. */
@Injectable()
export class WebhookService implements OnModuleInit {
  constructor(
    @Inject(WebhookRepository) private readonly repo: WebhookRepository,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  private readonly transport: WebhookTransport = new SecureWebhookTransport();
  private readonly resolver: WebhookDnsResolver = defaultWebhookDnsResolver;

  onModuleInit(): void {
    for (const type of PUBLIC_WEBHOOK_EVENT_TYPES) {
      this.outbox.registerHandler(type, async (tx, event) => {
        await this.repo.mintFanoutDeliveries(tx, event);
      });
    }
  }

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  private auditEntry(
    action: string,
    entityType: string,
    entityId: string,
    actor: AuthPrincipal,
    meta: WebhookRequestMeta,
    extra?: Partial<AuditEntryInput>,
  ): AuditEntryInput {
    return {
      action,
      actorId: actor.userId,
      actorType: "user",
      entityType,
      entityId,
      ...(meta.requestId === undefined ? {} : { requestId: meta.requestId }),
      ...(meta.ip === undefined ? {} : { ip: meta.ip }),
      ...(meta.userAgent === undefined ? {} : { userAgent: meta.userAgent }),
      ...extra,
    };
  }

  private async assertEndpoint(raw: string): Promise<string> {
    try {
      const target = await validatePublicWebhookTarget(raw, this.resolver);
      return target.url.toString();
    } catch (error) {
      if (error instanceof WebhookSsrfError) {
        throw webhookEndpointRejected(error.message);
      }
      throw error;
    }
  }

  private async detailFor(
    tx: BusinessTx,
    row: WebhookSubscriptionRow,
    secret?: string,
    replayed?: boolean,
  ): Promise<WebhookSubscriptionDetail> {
    return {
      subscription: row,
      deliveryCounts: await this.repo.countDeliveriesByStatus(tx, row.id),
      ...(secret === undefined ? {} : { secret }),
      ...(replayed === undefined ? {} : { replayed }),
    };
  }

  async create(
    body: unknown,
    actor: AuthPrincipal,
    meta: WebhookRequestMeta,
    idempotencyKey?: string,
  ): Promise<WebhookSubscriptionDetail> {
    const input = parseWith(createBodySchema, body);
    const events = validateEvents(input.events);
    const url = await this.assertEndpoint(input.url);
    const active = input.active ?? true;
    const plaintextSecret = newSecret();
    const requestFingerprint = fingerprint({ url, events, active });
    return this.repo.withTx(async (tx) => {
      if (idempotencyKey !== undefined) {
        const existing = await this.repo.findSubscriptionByIdempotencyKey(
          tx,
          idempotencyKey,
        );
        if (existing !== undefined) {
          if (existing.idempotencyFingerprint !== requestFingerprint) {
            throw webhookIdempotencyConflict();
          }
          // The plaintext is write-once even across an idempotent replay:
          // the receipt proves no sibling was minted, but never re-discloses.
          return this.detailFor(tx, existing, undefined, true);
        }
      }
      let row: WebhookSubscriptionRow;
      try {
        row = await this.repo.insertSubscription(tx, {
          url,
          plaintextSecret,
          events,
          active,
          idempotencyKey: idempotencyKey ?? null,
          idempotencyFingerprint:
            idempotencyKey === undefined ? null : requestFingerprint,
          createdBy: actor.userId,
        });
      } catch (error) {
        if (
          idempotencyKey !== undefined &&
          typeof error === "object" &&
          error !== null &&
          (error as { code?: string }).code === "23505"
        ) {
          const existing = await this.repo.findSubscriptionByIdempotencyKey(
            tx,
            idempotencyKey,
          );
          if (
            existing !== undefined &&
            existing.idempotencyFingerprint === requestFingerprint
          ) {
            return this.detailFor(tx, existing, undefined, true);
          }
          throw webhookIdempotencyConflict();
        }
        throw error;
      }
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "webhook.subscription.created",
          "webhookSubscription",
          row.id,
          actor,
          meta,
          {
            changedFields: ["url", "events", "active"],
            newValues: { url: row.url, events, active: row.active },
          },
        ),
      );
      return this.detailFor(tx, row, plaintextSecret);
    });
  }

  async list(query: unknown, actor: AuthPrincipal) {
    const input = parseWith(listQuerySchema, query ?? {});
    const view = input.view ?? "active";
    if (view === "purged" && !actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
      throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
    }
    return this.repo.withTx(async (tx) => {
      const rows = await this.repo.listSubscriptions(tx, view);
      const start =
        input.cursor === undefined
          ? 0
          : rows.findIndex((row) => row.id === input.cursor) + 1;
      if (input.cursor !== undefined && start === 0) {
        throw validationFailed([
          {
            path: "cursor",
            message: "cursor does not identify a subscription",
          },
        ]);
      }
      const limit = input.limit ?? 50;
      const page = rows.slice(start, start + limit);
      const items: WebhookSubscriptionDetail[] = [];
      for (const row of page) items.push(await this.detailFor(tx, row));
      return {
        items,
        nextCursor:
          start + page.length < rows.length && page.length > 0
            ? page[page.length - 1]!.id
            : null,
      };
    });
  }

  async get(id: string): Promise<WebhookSubscriptionDetail> {
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.findSubscription(tx, id);
      if (row === undefined) throw webhookNotFound();
      return this.detailFor(tx, row);
    });
  }

  async patch(
    id: string,
    body: unknown,
    actor: AuthPrincipal,
    meta: WebhookRequestMeta,
  ): Promise<WebhookSubscriptionDetail> {
    const input = parseWith(patchBodySchema, body);
    if (input.url === undefined && input.events === undefined) {
      throw validationFailed([
        { path: "body", message: "at least one mutable field is required" },
      ]);
    }
    const url =
      input.url === undefined
        ? undefined
        : await this.assertEndpoint(input.url);
    const events =
      input.events === undefined ? undefined : validateEvents(input.events);
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findSubscription(tx, id, true);
      if (existing === undefined) throw webhookNotFound();
      if (existing.purgedAt !== null) {
        throw webhookStateInvalid("update", "purged");
      }
      const patch: { url?: string; events?: string[] } = {};
      const changedFields: string[] = [];
      const newValues: Record<string, unknown> = {};
      const previousValues: Record<string, unknown> = {};
      if (url !== undefined && url !== existing.url) {
        patch.url = url;
        changedFields.push("url");
        previousValues["url"] = existing.url;
        newValues["url"] = url;
      }
      if (
        events !== undefined &&
        stable(events) !== stable(existing.events as unknown)
      ) {
        patch.events = events;
        changedFields.push("events");
        previousValues["events"] = existing.events;
        newValues["events"] = events;
      }
      const row =
        changedFields.length === 0
          ? existing
          : await this.repo.updateSubscription(tx, id, {
              ...patch,
              updatedBy: actor.userId,
            });
      if (row === undefined) throw webhookNotFound();
      if (changedFields.length > 0) {
        await this.audit.append(
          tx,
          this.tenantId(),
          this.auditEntry(
            "webhook.subscription.updated",
            "webhookSubscription",
            id,
            actor,
            meta,
            { changedFields, previousValues, newValues },
          ),
        );
      }
      return this.detailFor(tx, row);
    });
  }

  private async setActive(
    id: string,
    active: boolean,
    actor: AuthPrincipal,
    meta: WebhookRequestMeta,
  ): Promise<WebhookSubscriptionDetail> {
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findSubscription(tx, id, true);
      if (existing === undefined) throw webhookNotFound();
      if (existing.purgedAt !== null) {
        throw webhookStateInvalid(active ? "activate" : "deactivate", "purged");
      }
      if (existing.active === active) {
        return this.detailFor(tx, existing);
      }
      const row = await this.repo.updateSubscription(tx, id, {
        active,
        updatedBy: actor.userId,
      });
      if (row === undefined) throw webhookNotFound();
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          active
            ? "webhook.subscription.activated"
            : "webhook.subscription.deactivated",
          "webhookSubscription",
          id,
          actor,
          meta,
          {
            changedFields: ["active"],
            previousValues: { active: existing.active },
            newValues: { active },
          },
        ),
      );
      return this.detailFor(tx, row);
    });
  }

  activate(id: string, actor: AuthPrincipal, meta: WebhookRequestMeta) {
    return this.setActive(id, true, actor, meta);
  }

  deactivate(id: string, actor: AuthPrincipal, meta: WebhookRequestMeta) {
    return this.setActive(id, false, actor, meta);
  }

  /** Immediate rotation — no overlap window. The plaintext is returned on
   *  this edge only; every later attempt re-reads and signs with the current
   *  envelope's plaintext inside the worker. */
  async rotateSecret(
    id: string,
    actor: AuthPrincipal,
    meta: WebhookRequestMeta,
  ): Promise<WebhookSubscriptionDetail> {
    const plaintextSecret = newSecret();
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findSubscription(tx, id, true);
      if (existing === undefined) throw webhookNotFound();
      if (existing.purgedAt !== null) {
        throw webhookStateInvalid("rotate-secret", "purged");
      }
      await this.repo.rotateSecret(tx, id, plaintextSecret, actor.userId);
      const row = await this.repo.findSubscription(tx, id);
      if (row === undefined) throw webhookNotFound();
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "webhook.subscription.updated",
          "webhookSubscription",
          id,
          actor,
          meta,
          { changedFields: ["secret"], newValues: { rotated: true } },
        ),
      );
      return this.detailFor(tx, row, plaintextSecret);
    });
  }

  private async visibilityMutation(
    id: string,
    transition: "archive" | "restore" | "purge" | "unpurge",
    actor: AuthPrincipal,
    meta: WebhookRequestMeta,
    reason?: string,
  ): Promise<WebhookSubscriptionDetail> {
    await this.repo.withTx(async (tx) => {
      const existing = await this.repo.findSubscription(tx, id, true);
      if (existing === undefined) throw webhookNotFound();
      const state = visibilityState(existing);
      const now = new Date();
      let patch: {
        deletedAt?: Date | null;
        purgedAt?: Date | null;
        deletedBy?: string | null;
      };
      if (transition === "archive") {
        if (state !== "active" && state !== "inactive") {
          throw webhookStateInvalid("archive", state);
        }
        patch = { deletedAt: now, deletedBy: actor.userId };
      } else if (transition === "restore") {
        if (state !== "archived") throw webhookStateInvalid("restore", state);
        patch = { deletedAt: null, deletedBy: null };
      } else if (transition === "purge") {
        if (state !== "archived") throw webhookStateInvalid("purge", state);
        if (reason === undefined || reason.trim() === "") {
          throw validationFailed([
            { path: "reason", message: "purge requires a reason" },
          ]);
        }
        patch = { purgedAt: now };
      } else {
        if (state !== "purged") throw webhookStateInvalid("unpurge", state);
        if (!actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
          throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
        }
        patch = { purgedAt: null };
      }
      const row = await this.repo.updateSubscription(tx, id, {
        ...patch,
        updatedBy: actor.userId,
      });
      if (row === undefined) throw webhookNotFound();
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          `webhook.subscription.${
            {
              archive: "archived",
              restore: "restored",
              purge: "purged",
              unpurge: "unpurged",
            }[transition]
          }`,
          "webhookSubscription",
          id,
          actor,
          meta,
          {
            changedFields:
              transition === "archive" || transition === "restore"
                ? ["deletedAt"]
                : ["purgedAt"],
            previousValues: { visibility: state },
            newValues: {
              transition,
              ...(reason === undefined ? {} : { reason }),
            },
          },
        ),
      );
    });
    return this.get(id);
  }

  archive(id: string, actor: AuthPrincipal, meta: WebhookRequestMeta) {
    return this.visibilityMutation(id, "archive", actor, meta);
  }

  restore(id: string, actor: AuthPrincipal, meta: WebhookRequestMeta) {
    return this.visibilityMutation(id, "restore", actor, meta);
  }

  async purge(
    id: string,
    body: unknown,
    actor: AuthPrincipal,
    meta: WebhookRequestMeta,
  ) {
    const input = parseWith(purgeBodySchema, body);
    return await this.visibilityMutation(
      id,
      "purge",
      actor,
      meta,
      input.reason,
    );
  }

  unpurge(id: string, actor: AuthPrincipal, meta: WebhookRequestMeta) {
    return this.visibilityMutation(id, "unpurge", actor, meta);
  }

  /** §10 final delete — zero delivery references, with the
   *  pre-delete snapshot audited before physical removal. The snapshot carries
   *  configuration metadata and counts, never the ciphertext or plaintext. */
  async hardDelete(id: string, actor: AuthPrincipal, meta: WebhookRequestMeta) {
    return this.repo.withTx(async (tx) => {
      const existing = await this.repo.findSubscription(tx, id, true);
      if (existing === undefined) throw webhookNotFound();
      const privileged =
        existing.createdBy === actor.userId ||
        actor.permissions.has("webhook:hard-delete") ||
        actor.roles.has(SEED_SYSADMIN_ROLE_KEY);
      if (!privileged) {
        throw permissionDenied([
          "webhook:hard-delete",
          `role:${SEED_SYSADMIN_ROLE_KEY}`,
        ]);
      }
      const count = await this.repo.countDeliveriesForSubscriptions(tx, [id]);
      if (count > 0) throw webhookReferenced(count);
      const snapshot = {
        id: existing.id,
        url: existing.url,
        events: existing.events,
        active: existing.active,
        createdAt: existing.createdAt.toISOString(),
        updatedAt: existing.updatedAt.toISOString(),
        createdBy: existing.createdBy,
        deletedAt: existing.deletedAt?.toISOString() ?? null,
        purgedAt: existing.purgedAt?.toISOString() ?? null,
      };
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "webhook.subscription.hard-deleted",
          "webhookSubscription",
          id,
          actor,
          meta,
          {
            changedFields: ["hardDelete"],
            previousValues: { snapshot },
            newValues: { hardDelete: true },
          },
        ),
      );
      await this.repo.deleteSubscription(tx, id);
      return { deleted: true as const, id };
    });
  }

  async listDeliveries(subscriptionId: string, query: unknown) {
    const input = parseWith(deliveriesQuerySchema, query ?? {});
    return this.repo.withTx(async (tx) => {
      const subscription = await this.repo.findSubscription(tx, subscriptionId);
      if (subscription === undefined) throw webhookNotFound();
      let cursor: { createdAt: Date; id: string } | undefined;
      if (input.cursor !== undefined) {
        const cursorRow = await this.repo.findDelivery(tx, input.cursor);
        if (cursorRow === undefined) {
          throw validationFailed([
            { path: "cursor", message: "cursor does not identify a delivery" },
          ]);
        }
        cursor = { createdAt: cursorRow.createdAt, id: cursorRow.id };
      }
      const limit = input.limit ?? 50;
      const rows = await this.repo.listDeliveries(tx, {
        subscriptionId,
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(cursor === undefined ? {} : { cursor }),
        limit: limit + 1,
      });
      const page = rows.slice(0, limit);
      return {
        items: page,
        nextCursor:
          rows.length > limit && page.length > 0
            ? page[page.length - 1]!.id
            : null,
      };
    });
  }

  async getDelivery(id: string): Promise<WebhookDeliveryRow> {
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.findDelivery(tx, id);
      if (row === undefined) throw webhookNotFound("WebhookDelivery");
      return row;
    });
  }

  // ── webhook.deliver — network outside every database transaction ──

  /** Job-consumer entry. Claims are bookkeeping txs; transmission and
   *  signature computation happen after the claim tx has committed. */
  async deliverDue(ctx: {
    withTx: <T>(fn: (tx: BusinessTx) => Promise<T>) => Promise<T>;
    heartbeat: () => Promise<void>;
    tenantId: string;
  }): Promise<void> {
    const tenantId = ctx.tenantId;
    const now = new Date();
    const leaseUntil = new Date(now.getTime() + 5 * 60_000);
    const work = await ctx.withTx(async (tx) => {
      const claimed = await this.repo.claimDueDeliveries(
        tx,
        tenantId,
        now,
        leaseUntil,
        10,
      );
      return this.repo.listDeliveryWorkItems(
        tx,
        tenantId,
        claimed.map((row) => row.id),
      );
    });
    for (const item of work) {
      await ctx.heartbeat();
      await this.deliverOne(ctx, item.delivery.id).catch(async (error) => {
        // A preparation/decryption/database fault is still an attempt failure
        // for THIS delivery; it must not poison the remaining batch or the
        // recurring sweep job itself.
        await this.recordDeliveryFailure(ctx, item.delivery, {
          responseStatus: null,
          error: trimError(errorMessage(error)),
        }).catch(() => {});
      });
    }
  }

  private async deliverOne(
    ctx: {
      withTx: <T>(fn: (tx: BusinessTx) => Promise<T>) => Promise<T>;
      tenantId: string;
    },
    deliveryId: string,
  ): Promise<void> {
    const tenantId = ctx.tenantId;
    const prepared = await ctx.withTx(async (tx) => {
      const delivery = await this.repo.findDelivery(tx, deliveryId);
      if (delivery === undefined) return undefined;
      const subscription = await this.repo.findSubscriptionForTenant(
        tx,
        tenantId,
        delivery.webhookSubscriptionId,
      );
      const event = await this.repo.findOutboxEvent(tx, delivery.outboxEventId);
      return { delivery, subscription, event };
    });
    if (
      prepared === undefined ||
      prepared.subscription === undefined ||
      prepared.event === undefined
    ) {
      if (prepared?.delivery !== undefined) {
        await this.recordDeliveryFailure(ctx, prepared.delivery, {
          responseStatus: null,
          error: "linked subscription or outbox event is missing",
          terminal: true,
        });
      }
      return;
    }
    if (prepared.delivery.status !== "pending") return;

    const plaintextSecret = await this.repo.decryptSecret(
      tenantId,
      prepared.subscription.secret,
    );
    const envelope = {
      id: prepared.event.id,
      type: prepared.event.type,
      occurredAt: prepared.event.occurredAt.toISOString(),
      tenantId,
      payload: prepared.event.payload,
    };
    // Serialize exactly once — signature and wire consume the same bytes.
    const rawBody = Buffer.from(JSON.stringify(envelope), "utf8");
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const headers = {
      "X-MyOfficeHRM-Event": prepared.event.type,
      "X-MyOfficeHRM-Delivery": prepared.delivery.id,
      "X-MyOfficeHRM-Timestamp": timestamp,
      "X-MyOfficeHRM-Signature": signWebhookBody(
        plaintextSecret,
        timestamp,
        rawBody,
      ),
    };

    try {
      const response = await this.transport.post({
        url: prepared.subscription.url,
        rawBody,
        headers,
      });
      if (response.status >= 200 && response.status < 300) {
        const at = new Date();
        await ctx.withTx((tx) =>
          this.repo.markDelivered(
            tx,
            tenantId,
            prepared.delivery.id,
            response.status,
            at,
          ),
        );
      } else {
        await this.recordDeliveryFailure(ctx, prepared.delivery, {
          responseStatus: response.status,
          error: `webhook endpoint returned HTTP ${response.status}`,
        });
      }
    } catch (error) {
      await this.recordDeliveryFailure(ctx, prepared.delivery, {
        responseStatus: null,
        error: trimError(errorMessage(error)),
      });
    }
  }

  private async recordDeliveryFailure(
    ctx: {
      withTx: <T>(fn: (tx: BusinessTx) => Promise<T>) => Promise<T>;
      tenantId: string;
    },
    delivery: WebhookDeliveryRow,
    failure: {
      responseStatus: number | null;
      error: string;
      terminal?: boolean | undefined;
    },
  ): Promise<void> {
    const tenantId = ctx.tenantId;
    const attempt = delivery.attempts + 1;
    const terminal =
      failure.terminal === true || attempt >= WEBHOOK_MAX_ATTEMPTS;
    const at = new Date();
    const nextAttemptAt = terminal
      ? null
      : new Date(at.getTime() + webhookBackoffMs(attempt));
    const row = await ctx.withTx(async (tx) => {
      const updated = await this.repo.markAttemptFailed(
        tx,
        tenantId,
        delivery.id,
        {
          responseStatus: failure.responseStatus,
          lastError: failure.error,
          nextAttemptAt,
          terminal,
          at,
        },
      );
      if (updated !== undefined) {
        await this.audit.append(tx, tenantId, {
          action: terminal
            ? "webhook.delivery.exhausted"
            : "webhook.delivery.failed",
          actorType: "system_job",
          entityType: "webhookDelivery",
          entityId: delivery.id,
          changedFields: [
            "attempts",
            "status",
            "nextAttemptAt",
            "responseStatus",
            "lastError",
          ],
          newValues: {
            webhookSubscriptionId: delivery.webhookSubscriptionId,
            outboxEventId: delivery.outboxEventId,
            attempts: attempt,
            terminal,
            nextAttemptAt: nextAttemptAt?.toISOString() ?? null,
            responseStatus: failure.responseStatus,
            lastError: failure.error,
          },
        });
      }
      return updated;
    });
    void row;
  }
}
