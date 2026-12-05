import { z } from "zod";

import type { WebhookSubscriptionDetail } from "../../shared/webhooks/webhook.service.js";

const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());

export const uuidParam = uuid;

export function isoDate(value: Date | null | undefined): string | null {
  return value?.toISOString() ?? null;
}

/** §16.4 wire shape — metadata + counters only. The row's ciphertext secret
 *  never leaves the service; `secret` exists solely on create/rotate edges. */
export function subscriptionWire(detail: WebhookSubscriptionDetail) {
  const row = detail.subscription;
  return {
    id: row.id,
    url: row.url,
    events: Array.isArray(row.events) ? row.events : [],
    active: row.active,
    deliveryCounts: detail.deliveryCounts,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    createdBy: row.createdBy,
    deletedAt: isoDate(row.deletedAt),
    purgedAt: isoDate(row.purgedAt),
    ...(detail.secret === undefined ? {} : { secret: detail.secret }),
    ...(detail.replayed === undefined ? {} : { replayed: detail.replayed }),
  };
}

export function deliveryWire(row: {
  id: string;
  webhookSubscriptionId: string;
  outboxEventId: string;
  status: string;
  attempts: number;
  nextAttemptAt: Date | null;
  responseStatus: number | null;
  lastError: string | null;
  deliveredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  deletedAt: Date | null;
  purgedAt: Date | null;
}) {
  return {
    id: row.id,
    webhookSubscriptionId: row.webhookSubscriptionId,
    outboxEventId: row.outboxEventId,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: isoDate(row.nextAttemptAt),
    responseStatus: row.responseStatus,
    lastError: row.lastError,
    deliveredAt: isoDate(row.deliveredAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    createdBy: row.createdBy,
    deletedAt: isoDate(row.deletedAt),
    purgedAt: isoDate(row.purgedAt),
  };
}
