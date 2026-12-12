import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  sql,
} from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { SYSTEM_PRINCIPAL_ID } from "./seed.js";
import {
  notificationPreferences,
  notifications,
  notificationTemplates,
  outboxEvents,
} from "./schema.js";

/**
 * P3-T8 — the `03` §8 notification rows' read/write seams (leave.md
 * §12.2 — the in-app channel + derivation). Vocabulary-free SQL over
 * the three tables like every other `-queries` file: recipient
 * resolution, category mapping, and suppression semantics live in
 * `hrm/notifications` — here are the row helpers only.
 *
 * The page is NEWEST-FIRST (`(created_at, id)` DESC keyset — an inbox
 * is a feed; the entitlements/requests ledgers' ASC convention is the
 * posting ledger's, not the feed's). The `unread` filter is the
 * `notifications_tenant_user_unread_idx` partial index verbatim.
 */

export type NotificationRow = typeof notifications.$inferSelect;
export type NotificationTemplateRow = typeof notificationTemplates.$inferSelect;
export type NotificationPreferenceRow =
  typeof notificationPreferences.$inferSelect;

export const NOTIFICATION_CHANNELS = ["inapp", "email", "push"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

// ── Writes ─────────────────────────────────────────────────────────

export interface InsertNotificationInput {
  userId: string;
  type: string;
  channel: NotificationChannel;
  /** The RENDERED copy + event refs + the derivation's dedupe key —
   *  stored, never re-rendered (a later template edit doesn't rewrite
   *  delivered rows). */
  payload: unknown;

  createdBy?: string | null | undefined;
}

/** §12.2's per-recipient fan-out — one batched insert per event.
 *  ON CONFLICT DO NOTHING is deliberately shipped WITHOUT the unique
 *  index it pairs with: the decision-scoped partial unique is deferred
 *  to the post-window retirement wave because a constraint the frozen
 *  N−1 binary's plain insert can hit is a breaking schema change (spec
 *  `14` §3 / `08` §3 — the prior runtime must keep working on the
 *  expanded schema; a wedged retry-looping outbox event is the
 *  violation shape, PR #93 round-2). Shipping the tolerance FIRST is
 *  the expand-contract staging done right: today it no-ops harmlessly,
 *  and when the index lands after the window closes every binary in
 *  the fleet already loses the check→write race INSIDE the statement
 *  as a silent no-op instead of aborting the dispatch tx into a noisy
 *  retry. Notification rows are value, never state — a dedupe hit is
 *  the correct outcome, never an error. */
export async function insertNotifications(
  tx: BusinessTx,
  tenantId: string,
  inputs: InsertNotificationInput[],
): Promise<NotificationRow[]> {
  if (inputs.length === 0) return [];
  const rows = await tx
    .insert(notifications)
    .values(
      inputs.map((input) => ({
        tenantId,
        ...input,
        createdBy: input.createdBy ?? SYSTEM_PRINCIPAL_ID,
      })),
    )
    .onConflictDoNothing()
    .returning();
  return rows;
}

/** The read-state write — `readAt = now()` on own + unread + live.
 *  Idempotent by predicate: an already-read row updates zero rows and
 *  the caller re-reads it unchanged; a foreign id is unreachable by
 *  construction (`user_id` binds server-side). */
export async function markNotificationRead(
  tx: BusinessTx,
  args: { id: string; userId: string },
): Promise<NotificationRow | undefined> {
  const rows = await tx
    .update(notifications)
    .set({
      rowversion: sql`${notifications.rowversion} + 1`,
      readAt: new Date(),
      updatedBy: args.userId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(notifications.id, args.id),
        eq(notifications.userId, args.userId),
        isNull(notifications.readAt),
        isNull(notifications.deletedAt),
        isNull(notifications.purgedAt),
      ),
    )
    .returning();
  return rows[0];
}

// ── Reads ──────────────────────────────────────────────────────────

export interface NotificationListOptions {
  /** The recipient bind — `user_id` is the ONLY axis (an own-read is
   *  the gate; there is no admin view on this surface). */
  userId: string;
  unreadOnly?: boolean | undefined;
  /** The `(created_at DESC, id DESC)` keyset — `epoch` carries
   *  extract(epoch)'s full µs precision (the ledger cursor convention). */
  after?: { epoch: string; id: string } | undefined;
  limit: number;
}

export type NotificationPageRow = NotificationRow & {
  /** `extract(epoch from created_at)` — the cursor's exact epoch. */
  cursorEpoch: string;
};

/** `GET /bff/v1/notifications` — the own-feed keyset page. `unreadOnly`
 *  is the partial index's `WHERE read_at IS NULL` verbatim. */
export async function listNotificationsPage(
  tx: BusinessTx,
  opts: NotificationListOptions,
): Promise<NotificationPageRow[]> {
  return tx
    .select({
      ...getTableColumns(notifications),
      cursorEpoch: sql<string>`extract(epoch from ${notifications.createdAt})`,
    })
    .from(notifications)
    .where(
      and(
        eq(notifications.userId, opts.userId),
        isNull(notifications.deletedAt),
        isNull(notifications.purgedAt),
        opts.unreadOnly === true ? isNull(notifications.readAt) : undefined,
        opts.after === undefined
          ? undefined
          : sql`(
              extract(epoch from ${notifications.createdAt}) < ${opts.after.epoch}
              or (extract(epoch from ${notifications.createdAt}) = ${opts.after.epoch}
                  and ${notifications.id} < ${opts.after.id})
            )`,
      ),
    )
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(opts.limit);
}

/** The mark-read fallback + foreign-404 read — own row or nothing. */
export async function findNotificationByIdAndUser(
  tx: BusinessTx,
  id: string,
  userId: string,
): Promise<NotificationRow | undefined> {
  const rows = await tx
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.id, id),
        eq(notifications.userId, userId),
        isNull(notifications.deletedAt),
        isNull(notifications.purgedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

/** The derivation's dedupe read — user_ids already notified for one
 *  outbox event (`payload.outboxEventId` is the carried key; at-least-
 *  once redelivery re-runs the handler inside a fresh tx, so the
 *  checked insert is the durable no-double-notify posture). */
/** The decision-scoped half of the dedupe (P5-T3 review): one leave
 *  decision emits two events (the canonical domain event + the graph's
 *  workflow notification event), and a rolling-deploy overlap lets
 *  different worker versions derive from either. Both derivation
 *  paths carry the same payload.taskId — the decision identity — so
 *  prior recipients are found across BOTH events regardless of which
 *  event key the prior rows were written under. */
export async function listNotificationRecipientIdsForDecision(
  tx: BusinessTx,
  type: string,
  taskId: string,
): Promise<string[]> {
  const rows = await tx
    .select({ userId: notifications.userId })
    .from(notifications)
    .where(
      and(
        eq(notifications.type, type),
        sql`${notifications.payload}->>'taskId' = ${taskId}`,
      ),
    );
  return rows.map((r) => r.userId);
}

export async function listNotificationRecipientIdsForEvent(
  tx: BusinessTx,
  type: string,
  outboxEventId: string,
): Promise<string[]> {
  const rows = await tx
    .select({ userId: notifications.userId })
    .from(notifications)
    .where(
      and(
        eq(notifications.type, type),
        sql`${notifications.payload}->>'outboxEventId' = ${outboxEventId}`,
      ),
    );
  return rows.map((r) => r.userId);
}

/** The derivation's event-pairing seam (P5-T3 review round-2): one
 *  decision's two events commit in the SAME transaction — the canonical
 *  `leave.approved`/`leave.rejected` domain event and the graph's
 *  workflow notification event — so the domain event is always visible
 *  when the workflow event drains. Keying the written rows with the
 *  DOMAIN event's id (never the workflow echo's) makes the prior
 *  runtime's unmodified per-event dedupe hit in every mixed-version
 *  drain ordering: the domain event is the decision's notification
 *  identity, the workflow event merely carries it. At-most-one match
 *  by construction (one decide mints one domain event); the caller
 *  falls back to the drained event's own id when the pair is absent.
 *
 *  FOR UPDATE is the concurrent-drain half of exactly-once (P5-T3
 *  review round-3): the domain event's dispatcher ALREADY holds this
 *  row lock for its whole handler tx in every runtime version (the
 *  outbox's re-check-under-lock predates the conversion), so the echo
 *  derivation taking the same lock SERIALIZES the two handlers —
 *  whichever commits first is visible to the other's dedupe read, and
 *  the overlapping request-time/scheduled drain pair can never both
 *  pass dedupe and double-insert. Deadlock-free by asymmetry: only
 *  the echo side ever takes a second lock and always in the
 *  echo-then-domain order; the domain side never acquires more. */
export async function findDecisionDomainEventId(
  tx: BusinessTx,
  type: string,
  taskId: string,
): Promise<string | undefined> {
  const rows = await tx
    .select({ id: outboxEvents.id })
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.type, type),
        sql`${outboxEvents.payload}->>'taskId' = ${taskId}`,
      ),
    )
    .orderBy(asc(outboxEvents.occurredAt), asc(outboxEvents.id))
    .limit(1)
    .for("update");
  return rows[0]?.id;
}

/** The suppression matrix's read side — every preference row these
 *  users hold on `channel` (live rows; an archived preference frees
 *  the cell back to default-enabled). */
export async function listNotificationPreferences(
  tx: BusinessTx,
  userIds: string[],
  channel: NotificationChannel,
): Promise<NotificationPreferenceRow[]> {
  if (userIds.length === 0) return [];
  return tx
    .select()
    .from(notificationPreferences)
    .where(
      and(
        inArray(notificationPreferences.userId, userIds),
        eq(notificationPreferences.channel, channel),
        isNull(notificationPreferences.deletedAt),
        isNull(notificationPreferences.purgedAt),
      ),
    );
}

/** The preference write — the spec seam + the later preference-
 *  management card's insert leg (the `(user, category, channel)`
 *  unique is the cell's identity). */
export async function insertNotificationPreference(
  tx: BusinessTx,
  tenantId: string,
  input: {
    userId: string;
    category: string;
    channel: NotificationChannel;
    enabled: boolean;
    createdBy?: string | null | undefined;
  },
): Promise<NotificationPreferenceRow> {
  const rows = await tx
    .insert(notificationPreferences)
    .values({ tenantId, ...input, createdBy: input.createdBy ?? null })
    .returning();
  return rows[0]!;
}

/** Template lookup — exact `(key, channel, locale)` first, the `en`
 *  fallback when the asked locale has no row (the `en` seed set IS
 *  the fallback copy; a `en` ask resolves in one pass). */
export async function findNotificationTemplate(
  tx: BusinessTx,
  args: { key: string; channel: NotificationChannel; locale: string },
): Promise<NotificationTemplateRow | undefined> {
  const find = (locale: string) =>
    tx
      .select()
      .from(notificationTemplates)
      .where(
        and(
          eq(notificationTemplates.key, args.key),
          eq(notificationTemplates.channel, args.channel),
          eq(notificationTemplates.locale, locale),
          isNull(notificationTemplates.deletedAt),
          isNull(notificationTemplates.purgedAt),
        ),
      )
      .limit(1)
      .then((rows) => rows[0]);
  const exact = await find(args.locale);
  if (exact !== undefined || args.locale === "en") return exact;
  return find("en");
}

/** Seed-refresh's ensure — the `(tenant,key,channel,locale)` unique
 *  spans ALL lifecycle states, so the existence read is all-states
 *  (a tenant-deleted template still owns its slot — the ensure returns
 *  it, never resurrects it; the "tenant owns the row the instant it
 *  exists" convention). */
export async function ensureNotificationTemplate(
  tx: BusinessTx,
  tenantId: string,
  input: {
    key: string;
    channel: NotificationChannel;
    locale: string;
    subject?: string | null | undefined;
    body: string;
    createdBy?: string | null | undefined;
  },
): Promise<NotificationTemplateRow> {
  const existing = await tx
    .select()
    .from(notificationTemplates)
    .where(
      and(
        eq(notificationTemplates.key, input.key),
        eq(notificationTemplates.channel, input.channel),
        eq(notificationTemplates.locale, input.locale),
      ),
    )
    .limit(1);
  if (existing[0] !== undefined) return existing[0];
  const rows = await tx
    .insert(notificationTemplates)
    .values({
      tenantId,
      key: input.key,
      channel: input.channel,
      locale: input.locale,
      subject: input.subject ?? null,
      body: input.body,
      createdBy: input.createdBy ?? null,
    })
    .returning();
  return rows[0]!;
}

/** Fixture/teardown seam — `TenantSeedRepository.deleteSeededVocabulary`
 *  symmetry for the seeded template set (RLS scopes the delete). */
export async function deleteNotificationTemplates(
  tx: BusinessTx,
): Promise<void> {
  await tx.delete(notificationTemplates);
}
