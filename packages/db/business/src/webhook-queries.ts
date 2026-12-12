import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { SYSTEM_PRINCIPAL_ID } from "./seed.js";
import { webhookDeliveries, webhookSubscriptions } from "./schema.js";

/**
 * workflow-reporting §16 — webhook subscription/delivery query seam. This is
 * the only place webhook SQL is compiled. Tenant scope is carried by RLS and
 * the explicit tenant predicates on mutable paths; the `(tenant_id,
 * webhook_subscription_id, outbox_event_id)` unique is the fan-out dedupe —
 * callers mint inside the outbox dispatch tx with `ON CONFLICT DO NOTHING`.
 */

export type WebhookSubscriptionRow = typeof webhookSubscriptions.$inferSelect;
export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;
export type WebhookDeliveryStatus =
  "pending" | "delivered" | "failed" | "cancelled";

function where(...clauses: (SQL | undefined)[]): SQL | undefined {
  const present = clauses.filter((c): c is SQL => c !== undefined);
  if (present.length === 0) return undefined;
  return and(...present);
}

export interface InsertWebhookSubscriptionInput {
  url: string;
  /** Tenant-DEK envelope text — plaintext never reaches this seam. */
  secret: string;
  events: readonly string[];
  active: boolean;
  idempotencyKey?: string | null | undefined;
  idempotencyFingerprint?: string | null | undefined;
  createdBy?: string | null | undefined;
}

export async function insertWebhookSubscription(
  tx: BusinessTx,
  tenantId: string,
  input: InsertWebhookSubscriptionInput,
): Promise<WebhookSubscriptionRow> {
  const rows = await tx
    .insert(webhookSubscriptions)
    .values({
      tenantId,
      url: input.url,
      secret: input.secret,
      events: [...input.events],
      active: input.active,
      idempotencyKey: input.idempotencyKey ?? null,
      idempotencyFingerprint: input.idempotencyFingerprint ?? null,
      createdBy: input.createdBy ?? null,
    })
    .returning();
  const row = rows[0];
  if (row === undefined) {
    throw new Error("webhook_subscriptions insert returned no row");
  }
  return row;
}

export async function findWebhookSubscriptionById(
  tx: BusinessTx,
  tenantId: string,
  id: string,
  forUpdate = false,
): Promise<WebhookSubscriptionRow | undefined> {
  const q = tx
    .select()
    .from(webhookSubscriptions)
    .where(
      and(
        eq(webhookSubscriptions.tenantId, tenantId),
        eq(webhookSubscriptions.id, id),
      ),
    )
    .limit(1)
    .$dynamic();
  return (await (forUpdate ? q.for("update") : q))[0];
}

export async function findWebhookSubscriptionByIdempotencyKey(
  tx: BusinessTx,
  tenantId: string,
  key: string,
): Promise<WebhookSubscriptionRow | undefined> {
  return (
    await tx
      .select()
      .from(webhookSubscriptions)
      .where(
        and(
          eq(webhookSubscriptions.tenantId, tenantId),
          eq(webhookSubscriptions.idempotencyKey, key),
        ),
      )
      .limit(1)
  )[0];
}

export type WebhookLifecycleFilter = "active" | "archived" | "purged" | "all";

export async function listWebhookSubscriptions(
  tx: BusinessTx,
  tenantId: string,
  lifecycle: WebhookLifecycleFilter,
): Promise<WebhookSubscriptionRow[]> {
  const visibility =
    lifecycle === "active"
      ? and(
          isNull(webhookSubscriptions.deletedAt),
          isNull(webhookSubscriptions.purgedAt),
        )
      : lifecycle === "archived"
        ? and(
            sql`${webhookSubscriptions.deletedAt} IS NOT NULL`,
            isNull(webhookSubscriptions.purgedAt),
          )
        : lifecycle === "purged"
          ? sql`${webhookSubscriptions.purgedAt} IS NOT NULL`
          : undefined;
  return tx
    .select()
    .from(webhookSubscriptions)
    .where(where(eq(webhookSubscriptions.tenantId, tenantId), visibility))
    .orderBy(asc(webhookSubscriptions.createdAt), asc(webhookSubscriptions.id));
}

export type WebhookSubscriptionPatch = {
  url?: string;
  secret?: string;
  events?: readonly string[];
  active?: boolean;
  idempotencyKey?: string | null;
  idempotencyFingerprint?: string | null;
  deletedAt?: Date | null;
  purgedAt?: Date | null;
  deletedBy?: string | null;
  updatedBy?: string | null;
};

export async function updateWebhookSubscription(
  tx: BusinessTx,
  tenantId: string,
  id: string,
  patch: WebhookSubscriptionPatch,
): Promise<WebhookSubscriptionRow | undefined> {
  const rows = await tx
    .update(webhookSubscriptions)
    .set({
      ...patch,
      rowversion: sql`${webhookSubscriptions.rowversion} + 1`,
      ...(patch.events === undefined ? {} : { events: [...patch.events] }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(webhookSubscriptions.tenantId, tenantId),
        eq(webhookSubscriptions.id, id),
      ),
    )
    .returning();
  return rows[0];
}

export async function deleteWebhookSubscription(
  tx: BusinessTx,
  tenantId: string,
  id: string,
): Promise<void> {
  await tx
    .delete(webhookSubscriptions)
    .where(
      and(
        eq(webhookSubscriptions.tenantId, tenantId),
        eq(webhookSubscriptions.id, id),
      ),
    );
}

/** Active live subscriptions whose `events` array contains this exact type.
 *  The jsonb `?` operator is existence-in-array for string members. */
export async function listWebhookSubscriptionsForEvent(
  tx: BusinessTx,
  tenantId: string,
  eventType: string,
): Promise<WebhookSubscriptionRow[]> {
  return tx
    .select()
    .from(webhookSubscriptions)
    .where(
      and(
        eq(webhookSubscriptions.tenantId, tenantId),
        eq(webhookSubscriptions.active, true),
        isNull(webhookSubscriptions.deletedAt),
        isNull(webhookSubscriptions.purgedAt),
        sql`${webhookSubscriptions.events} ? ${eventType}`,
      ),
    )
    .orderBy(asc(webhookSubscriptions.createdAt), asc(webhookSubscriptions.id));
}

/** Fan-out mint — replay-safe by the store unique, never select-then-insert. */
export async function insertWebhookDeliveryIfAbsent(
  tx: BusinessTx,
  tenantId: string,
  input: {
    webhookSubscriptionId: string;
    outboxEventId: string;
    nextAttemptAt?: Date | null | undefined;
  },
): Promise<WebhookDeliveryRow | undefined> {
  const rows = await tx
    .insert(webhookDeliveries)
    .values({
      tenantId,
      webhookSubscriptionId: input.webhookSubscriptionId,
      outboxEventId: input.outboxEventId,
      status: "pending",
      attempts: 0,
      nextAttemptAt: input.nextAttemptAt ?? null,
      createdBy: SYSTEM_PRINCIPAL_ID,
    })
    .onConflictDoNothing({
      target: [
        webhookDeliveries.tenantId,
        webhookDeliveries.webhookSubscriptionId,
        webhookDeliveries.outboxEventId,
      ],
    })
    .returning();
  return rows[0];
}

export async function findWebhookDeliveryById(
  tx: BusinessTx,
  tenantId: string,
  id: string,
): Promise<WebhookDeliveryRow | undefined> {
  return (
    await tx
      .select()
      .from(webhookDeliveries)
      .where(
        and(
          eq(webhookDeliveries.tenantId, tenantId),
          eq(webhookDeliveries.id, id),
        ),
      )
      .limit(1)
  )[0];
}

export async function listWebhookDeliveries(
  tx: BusinessTx,
  tenantId: string,
  input: {
    subscriptionId?: string | undefined;
    status?: WebhookDeliveryStatus | undefined;
    /** Keyset position in the createdAt DESC, id DESC ordering. */
    cursor?: { createdAt: Date; id: string } | undefined;
    limit?: number | undefined;
  } = {},
): Promise<WebhookDeliveryRow[]> {
  const keyset =
    input.cursor === undefined
      ? undefined
      : or(
          lt(webhookDeliveries.createdAt, input.cursor.createdAt),
          and(
            eq(webhookDeliveries.createdAt, input.cursor.createdAt),
            lt(webhookDeliveries.id, input.cursor.id),
          ),
        );
  const query = tx
    .select()
    .from(webhookDeliveries)
    .where(
      where(
        eq(webhookDeliveries.tenantId, tenantId),
        input.subscriptionId === undefined
          ? undefined
          : eq(webhookDeliveries.webhookSubscriptionId, input.subscriptionId),
        input.status === undefined
          ? undefined
          : eq(webhookDeliveries.status, input.status),
        keyset,
      ),
    )
    .orderBy(desc(webhookDeliveries.createdAt), desc(webhookDeliveries.id))
    .$dynamic();
  return input.limit === undefined ? query : query.limit(input.limit);
}

export async function countWebhookDeliveriesBySubscriptionIds(
  tx: BusinessTx,
  tenantId: string,
  subscriptionIds: readonly string[],
): Promise<number> {
  if (subscriptionIds.length === 0) return 0;
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(webhookDeliveries)
    .where(
      and(
        eq(webhookDeliveries.tenantId, tenantId),
        inArray(webhookDeliveries.webhookSubscriptionId, [...subscriptionIds]),
      ),
    );
  return rows[0]?.count ?? 0;
}

/** Delivery counters for subscription list/detail metadata. */
export async function countWebhookDeliveriesByStatus(
  tx: BusinessTx,
  tenantId: string,
  subscriptionId: string,
): Promise<Record<WebhookDeliveryStatus, number>> {
  const rows = await tx
    .select({
      status: webhookDeliveries.status,
      count: sql<number>`count(*)::int`,
    })
    .from(webhookDeliveries)
    .where(
      and(
        eq(webhookDeliveries.tenantId, tenantId),
        eq(webhookDeliveries.webhookSubscriptionId, subscriptionId),
      ),
    )
    .groupBy(webhookDeliveries.status);
  const counts: Record<WebhookDeliveryStatus, number> = {
    pending: 0,
    delivered: 0,
    failed: 0,
    cancelled: 0,
  };
  for (const row of rows) {
    if (row.status in counts) {
      counts[row.status as WebhookDeliveryStatus] = row.count;
    }
  }
  return counts;
}

/**
 * Claim due rows inside the sweep tx. `next_attempt_at` doubles as the claim
 * lease: claim moves it forward while network I/O happens outside the DB tx;
 * a crashed runner therefore cannot strand the row forever, and SKIP LOCKED
 * prevents concurrent replicas double-sending the same attempt.
 */
export async function claimDueWebhookDeliveries(
  tx: BusinessTx,
  tenantId: string,
  now: Date,
  leaseUntil: Date,
  limit: number,
): Promise<WebhookDeliveryRow[]> {
  const due = tx
    .select({ id: webhookDeliveries.id })
    .from(webhookDeliveries)
    .where(
      and(
        eq(webhookDeliveries.tenantId, tenantId),
        eq(webhookDeliveries.status, "pending"),
        or(
          isNull(webhookDeliveries.nextAttemptAt),
          lte(webhookDeliveries.nextAttemptAt, now),
        ),
      ),
    )
    .orderBy(
      sql`${webhookDeliveries.nextAttemptAt} ASC NULLS FIRST`,
      asc(webhookDeliveries.createdAt),
      asc(webhookDeliveries.id),
    )
    .limit(limit)
    .for("update", { skipLocked: true })
    .$dynamic();
  const rows = await due;
  if (rows.length === 0) return [];
  return tx
    .update(webhookDeliveries)
    .set({
      rowversion: sql`${webhookDeliveries.rowversion} + 1`,
      nextAttemptAt: leaseUntil,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: now,
    })
    .where(
      and(
        eq(webhookDeliveries.tenantId, tenantId),
        inArray(
          webhookDeliveries.id,
          rows.map((row) => row.id),
        ),
      ),
    )
    .returning();
}

export interface WebhookDeliveryWorkItem {
  delivery: WebhookDeliveryRow;
  subscription: WebhookSubscriptionRow;
}

export async function listWebhookDeliveryWorkItems(
  tx: BusinessTx,
  tenantId: string,
  deliveryIds: readonly string[],
): Promise<WebhookDeliveryWorkItem[]> {
  if (deliveryIds.length === 0) return [];
  const rows = await tx
    .select({
      delivery: webhookDeliveries,
      subscription: webhookSubscriptions,
    })
    .from(webhookDeliveries)
    .innerJoin(
      webhookSubscriptions,
      and(
        eq(webhookSubscriptions.tenantId, webhookDeliveries.tenantId),
        eq(webhookSubscriptions.id, webhookDeliveries.webhookSubscriptionId),
      ),
    )
    .where(
      and(
        eq(webhookDeliveries.tenantId, tenantId),
        inArray(webhookDeliveries.id, [...deliveryIds]),
      ),
    );
  const order = new Map(deliveryIds.map((id, index) => [id, index]));
  return rows.sort(
    (a, b) => (order.get(a.delivery.id) ?? 0) - (order.get(b.delivery.id) ?? 0),
  );
}

export async function markWebhookDeliveryDelivered(
  tx: BusinessTx,
  tenantId: string,
  id: string,
  responseStatus: number,
  at: Date,
): Promise<WebhookDeliveryRow | undefined> {
  const rows = await tx
    .update(webhookDeliveries)
    .set({
      rowversion: sql`${webhookDeliveries.rowversion} + 1`,
      status: "delivered",
      attempts: sql`${webhookDeliveries.attempts} + 1`,
      nextAttemptAt: null,
      responseStatus,
      lastError: null,
      deliveredAt: at,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: at,
    })
    .where(
      and(
        eq(webhookDeliveries.tenantId, tenantId),
        eq(webhookDeliveries.id, id),
        eq(webhookDeliveries.status, "pending"),
      ),
    )
    .returning();
  return rows[0];
}

export async function markWebhookDeliveryAttemptFailed(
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
): Promise<WebhookDeliveryRow | undefined> {
  const rows = await tx
    .update(webhookDeliveries)
    .set({
      rowversion: sql`${webhookDeliveries.rowversion} + 1`,
      status: input.terminal ? "failed" : "pending",
      attempts: sql`${webhookDeliveries.attempts} + 1`,
      nextAttemptAt: input.nextAttemptAt,
      responseStatus: input.responseStatus ?? null,
      lastError: input.lastError,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: input.at,
    })
    .where(
      and(
        eq(webhookDeliveries.tenantId, tenantId),
        eq(webhookDeliveries.id, id),
        eq(webhookDeliveries.status, "pending"),
      ),
    )
    .returning();
  return rows[0];
}

export async function countStuckPendingWebhookDeliveries(
  tx: BusinessTx,
  tenantId: string,
  before: Date,
): Promise<number> {
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(webhookDeliveries)
    .where(
      and(
        eq(webhookDeliveries.tenantId, tenantId),
        eq(webhookDeliveries.status, "pending"),
        sql`${webhookDeliveries.nextAttemptAt} IS NOT NULL`,
        lte(webhookDeliveries.nextAttemptAt, before),
      ),
    );
  return rows[0]?.count ?? 0;
}

/** WH1 scan set — pending rows either beyond the retry cap or whose due/
 * lease timestamp is older than the caller's stuck threshold. */
export async function listStuckPendingWebhookDeliveries(
  tx: BusinessTx,
  tenantId: string,
  before: Date,
): Promise<WebhookDeliveryRow[]> {
  return tx
    .select()
    .from(webhookDeliveries)
    .where(
      and(
        eq(webhookDeliveries.tenantId, tenantId),
        eq(webhookDeliveries.status, "pending"),
        or(
          sql`${webhookDeliveries.attempts} >= 10`,
          and(
            sql`${webhookDeliveries.nextAttemptAt} IS NOT NULL`,
            lte(webhookDeliveries.nextAttemptAt, before),
          ),
        ),
      ),
    )
    .orderBy(asc(webhookDeliveries.createdAt), asc(webhookDeliveries.id))
    .limit(1000);
}
