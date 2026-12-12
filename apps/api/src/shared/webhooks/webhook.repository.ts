import { Inject, Injectable } from "@nestjs/common";

import {
  claimDueWebhookDeliveries,
  countStuckPendingWebhookDeliveries,
  countWebhookDeliveriesByStatus,
  countWebhookDeliveriesBySubscriptionIds,
  deleteWebhookSubscription,
  findOutboxEventById,
  findWebhookDeliveryById,
  findWebhookSubscriptionById,
  findWebhookSubscriptionByIdempotencyKey,
  insertWebhookDeliveryIfAbsent,
  insertWebhookSubscription,
  listWebhookDeliveries,
  listWebhookDeliveryWorkItems,
  listWebhookSubscriptions,
  listWebhookSubscriptionsForEvent,
  markWebhookDeliveryAttemptFailed,
  markWebhookDeliveryDelivered,
  updateWebhookSubscription,
  type BusinessTx,
  type InsertWebhookSubscriptionInput,
  type OutboxEventRow,
  type WebhookDeliveryStatus,
  type WebhookLifecycleFilter,
  type WebhookSubscriptionPatch,
} from "@myofficehrm/db-business";

import { TenantDekService } from "../crypto/tenant-dek.service.js";
import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

const SECRET_FIELD = "webhook_subscriptions.secret" as const;

/** Persistence seam for workflow-reporting §16. Plaintext secret enters
 *  exactly two methods (`insertSubscription`/`rotateSecret`) and is sealed
 *  before row construction; read methods hand back envelopes only. */
@Injectable()
export class WebhookRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(TenantDekService) private readonly dek: TenantDekService,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.executor.withTenant(this.tenantId(), fn);
  }

  withTenantTx<T>(
    tenantId: string,
    fn: (tx: BusinessTx) => Promise<T>,
  ): Promise<T> {
    return this.executor.withTenant(tenantId, fn);
  }

  async insertSubscription(
    tx: BusinessTx,
    input: Omit<InsertWebhookSubscriptionInput, "secret"> & {
      plaintextSecret: string;
    },
  ) {
    const secret = await this.dek.encryptField({
      tenantId: this.tenantId(),
      field: SECRET_FIELD,
      plaintext: input.plaintextSecret,
    });
    return insertWebhookSubscription(tx, this.tenantId(), {
      url: input.url,
      secret,
      events: input.events,
      active: input.active,
      idempotencyKey: input.idempotencyKey,
      idempotencyFingerprint: input.idempotencyFingerprint,
      createdBy: input.createdBy,
    });
  }

  findSubscription(tx: BusinessTx, id: string, forUpdate = false) {
    return findWebhookSubscriptionById(tx, this.tenantId(), id, forUpdate);
  }

  findSubscriptionForTenant(
    tx: BusinessTx,
    tenantId: string,
    id: string,
    forUpdate = false,
  ) {
    return findWebhookSubscriptionById(tx, tenantId, id, forUpdate);
  }

  findSubscriptionByIdempotencyKey(tx: BusinessTx, key: string) {
    return findWebhookSubscriptionByIdempotencyKey(tx, this.tenantId(), key);
  }

  listSubscriptions(tx: BusinessTx, lifecycle: WebhookLifecycleFilter) {
    return listWebhookSubscriptions(tx, this.tenantId(), lifecycle);
  }

  updateSubscription(
    tx: BusinessTx,
    id: string,
    patch: WebhookSubscriptionPatch,
  ) {
    return updateWebhookSubscription(tx, this.tenantId(), id, patch);
  }

  async rotateSecret(
    tx: BusinessTx,
    id: string,
    plaintextSecret: string,
    actorId?: string,
  ): Promise<void> {
    const secret = await this.dek.encryptField({
      tenantId: this.tenantId(),
      field: SECRET_FIELD,
      plaintext: plaintextSecret,
    });
    const row = await updateWebhookSubscription(tx, this.tenantId(), id, {
      secret,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
    });
    if (row === undefined)
      throw new Error("webhook subscription rotation lost");
  }

  deleteSubscription(tx: BusinessTx, id: string) {
    return deleteWebhookSubscription(tx, this.tenantId(), id);
  }

  countDeliveriesForSubscriptions(
    tx: BusinessTx,
    subscriptionIds: readonly string[],
  ) {
    return countWebhookDeliveriesBySubscriptionIds(
      tx,
      this.tenantId(),
      subscriptionIds,
    );
  }

  countDeliveriesByStatus(tx: BusinessTx, subscriptionId: string) {
    return countWebhookDeliveriesByStatus(tx, this.tenantId(), subscriptionId);
  }

  listDeliveries(
    tx: BusinessTx,
    input: {
      subscriptionId?: string | undefined;
      status?: WebhookDeliveryStatus | undefined;
      cursor?: { createdAt: Date; id: string } | undefined;
      limit?: number | undefined;
    } = {},
  ) {
    return listWebhookDeliveries(tx, this.tenantId(), input);
  }

  findDelivery(tx: BusinessTx, id: string) {
    return findWebhookDeliveryById(tx, this.tenantId(), id);
  }

  /** §16.2 — fan-out inside the caller's outbox dispatch transaction. */
  async mintFanoutDeliveries(
    tx: BusinessTx,
    event: OutboxEventRow,
  ): Promise<number> {
    const subscriptions = await listWebhookSubscriptionsForEvent(
      tx,
      event.tenantId,
      event.type,
    );
    let minted = 0;
    for (const subscription of subscriptions) {
      const row = await insertWebhookDeliveryIfAbsent(tx, event.tenantId, {
        webhookSubscriptionId: subscription.id,
        outboxEventId: event.id,
      });
      if (row !== undefined) minted += 1;
    }
    return minted;
  }

  claimDueDeliveries(
    tx: BusinessTx,
    tenantId: string,
    now: Date,
    leaseUntil: Date,
    limit: number,
  ) {
    return claimDueWebhookDeliveries(tx, tenantId, now, leaseUntil, limit);
  }

  listDeliveryWorkItems(
    tx: BusinessTx,
    tenantId: string,
    deliveryIds: readonly string[],
  ) {
    return listWebhookDeliveryWorkItems(tx, tenantId, deliveryIds);
  }

  /** Worker-only decrypt — plaintext exists in memory for the signature. */
  decryptSecret(tenantId: string, ciphertext: string): Promise<string> {
    return this.dek.decryptField({
      tenantId,
      field: SECRET_FIELD,
      ciphertext,
    });
  }

  markDelivered(
    tx: BusinessTx,
    tenantId: string,
    id: string,
    responseStatus: number,
    at: Date,
  ) {
    return markWebhookDeliveryDelivered(tx, tenantId, id, responseStatus, at);
  }

  markAttemptFailed(
    tx: BusinessTx,
    tenantId: string,
    id: string,
    input: {
      responseStatus?: number | null | undefined;
      lastError: string;
      nextAttemptAt: Date | null;
      terminal: boolean;
      at: Date;
    },
  ) {
    return markWebhookDeliveryAttemptFailed(tx, tenantId, id, input);
  }

  findOutboxEvent(tx: BusinessTx, id: string, forUpdate = false) {
    return findOutboxEventById(tx, id, forUpdate);
  }

  countStuckPending(tx: BusinessTx, tenantId: string, before: Date) {
    return countStuckPendingWebhookDeliveries(tx, tenantId, before);
  }
}
