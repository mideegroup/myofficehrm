import { Inject, Injectable } from "@nestjs/common";

import {
  findDecisionDomainEventId,
  findNotificationByIdAndUser,
  findNotificationTemplate,
  insertNotificationPreference,
  insertNotifications,
  listNotificationPreferences,
  listNotificationRecipientIdsForDecision,
  listNotificationRecipientIdsForEvent,
  listNotificationsPage,
  markNotificationRead,
  SEED_NOTIFICATION_TEMPLATES,
  type BusinessTx,
  type InsertNotificationInput,
  type NotificationChannel,
  type NotificationListOptions,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/**
 * Persistence seam for the notifications surface (P3-T8 — `03` §8,
 * leave.md §12.2) — the `shared/` half of the three-layer split: the
 * element matrix bars `hrm/` from `@myofficehrm/db-business`, so the
 * notification row writes the derivation consumers land inside their
 * outbox dispatch tx live beside the executor (the `WorkflowRepository`/
 * `LeaveRepository` precedent).
 *
 * Every method is tx-parameterized — a consumer's fan-out commit rides
 * the SAME `withTenant()` transaction as the event's `dispatched_at`
 * mark; a per-call repository would split it. Vocabulary-free like the
 * query file beneath it: recipient resolution + category mapping live
 * in `hrm/notifications`.
 */
@Injectable()
export class NotificationRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  /** ONE tenant-scoped transaction — the caller's unit of work. */
  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.executor.withTenant(this.tenantId(), fn);
  }

  // ── Writes ────────────────────────────────────────────────────────

  insertNotifications(tx: BusinessTx, inputs: InsertNotificationInput[]) {
    return insertNotifications(tx, this.tenantId(), inputs);
  }

  markNotificationRead(tx: BusinessTx, args: { id: string; userId: string }) {
    return markNotificationRead(tx, args);
  }

  insertNotificationPreference(
    tx: BusinessTx,
    input: {
      userId: string;
      category: string;
      channel: NotificationChannel;
      enabled: boolean;
      createdBy?: string | null | undefined;
    },
  ) {
    return insertNotificationPreference(tx, this.tenantId(), input);
  }

  // ── Reads ─────────────────────────────────────────────────────────

  listNotificationRecipientIdsForDecision(
    tx: BusinessTx,
    type: string,
    taskId: string,
  ) {
    return listNotificationRecipientIdsForDecision(tx, type, taskId);
  }

  listNotificationsPage(tx: BusinessTx, opts: NotificationListOptions) {
    return listNotificationsPage(tx, opts);
  }

  findNotificationByIdAndUser(tx: BusinessTx, id: string, userId: string) {
    return findNotificationByIdAndUser(tx, id, userId);
  }

  listNotificationRecipientIdsForEvent(
    tx: BusinessTx,
    type: string,
    outboxEventId: string,
  ) {
    return listNotificationRecipientIdsForEvent(tx, type, outboxEventId);
  }

  /** The derivation's event-pairing read — the canonical domain event
   *  of one decision, so rows derived from the graph's workflow echo
   *  are keyed under the identity the prior runtime's per-event dedupe
   *  already matches (P5-T3 review round-2). */
  findDecisionDomainEventId(tx: BusinessTx, type: string, taskId: string) {
    return findDecisionDomainEventId(tx, type, taskId);
  }

  listNotificationPreferences(
    tx: BusinessTx,
    userIds: string[],
    channel: NotificationChannel,
  ) {
    return listNotificationPreferences(tx, userIds, channel);
  }

  /**
   * The derivation's copy resolution — the tenant's template row when
   * it exists (`en` fallback inside the query), else the seeded `en`
   * copy for the type (a tenant that never seeded the row — or an
   * event type the seed doesn't name — still derives: the constants
   * ARE the fallback, never a missing-template failure).
   */
  async findTemplateCopy(
    tx: BusinessTx,
    key: string,
    channel: NotificationChannel,
    locale = "en",
  ): Promise<{ subject: string | null; body: string } | undefined> {
    const row = await findNotificationTemplate(tx, { key, channel, locale });
    if (row !== undefined) return { subject: row.subject, body: row.body };
    const seeded =
      SEED_NOTIFICATION_TEMPLATES.find(
        (t) => t.key === key && t.channel === channel && t.locale === locale,
      ) ??
      SEED_NOTIFICATION_TEMPLATES.find(
        (t) => t.key === key && t.channel === channel && t.locale === "en",
      );
    return seeded === undefined
      ? undefined
      : { subject: seeded.subject, body: seeded.body };
  }
}
