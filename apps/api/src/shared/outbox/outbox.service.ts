import { Inject, Injectable } from "@nestjs/common";

import {
  findOutboxEventById,
  insertOutboxEvent,
  listOutboxEvents,
  listPendingOutboxEvents,
  markOutboxEventDispatched,
  recordOutboxEventFailure,
  type BusinessTx,
  type OutboxEventRow,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/** In-process handler — runs inside the dispatch tx, so a handler's
 *  own writes commit with the `dispatched_at` mark (or roll back and
 *  the row retries). */
export type OutboxHandler = (
  tx: BusinessTx,
  event: OutboxEventRow,
) => Promise<void>;

/**
 * The D14 transactional outbox (spec 02 §7 / 03 §8, P2-T6 — first real
 * consumer: employee lifecycle events). Two halves:
 *
 *  • {@link append} — written inside the SAME `withTenant()` tx as the
 *    state change it announces: event emitted iff the change commits,
 *    never lost to a post-commit emit (the outbox's whole point).
 *
 *  • {@link drainPending} — the in-process dispatcher (02 §7's
 *    "in-process dispatch now, queue later"): claims undispatched rows
 *    (`dispatched_at IS NULL`, FOR UPDATE SKIP LOCKED), runs the
 *    registered handlers per type inside a fresh tenant tx, marks
 *    `dispatched_at` on success, `attempts+1`/`last_error` on throw.
 *    The writing service calls it after the write tx commits — the
 *    row is the seam, so a queue transport later swaps only this half.
 */
@Injectable()
export class OutboxService {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private readonly handlers = new Map<string, OutboxHandler[]>();

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  /** Subscribe a type (exact match, or `"*"` for every event). */
  registerHandler(type: string, handler: OutboxHandler): void {
    const list = this.handlers.get(type) ?? [];
    list.push(handler);
    this.handlers.set(type, list);
  }

  /** Spec seam — clear all subscriptions between cases. */
  clearHandlers(): void {
    this.handlers.clear();
  }

  /** Same-tx write — call inside the state-change's transaction. The
   *  payload is self-describing (F14): it carries tenant_id + actorId
   *  + the ids consumers need so handlers never re-query for context. */
  async append(
    tx: BusinessTx,
    tenantId: string,
    input: { id?: string; type: string; payload: unknown; occurredAt?: Date },
  ): Promise<OutboxEventRow> {
    return insertOutboxEvent(tx, tenantId, input);
  }

  /**
   * Dispatch every undispatched event for the tenant. Called
   * POST-COMMIT by the writing service (and by the spec to prove
   * dispatch) — a handler failure marks the row for retry instead of
   * losing it; a drained row dispatches exactly once. Events whose
   * type has no registered handler stay PENDING (not "delivered to
   * nobody"): a later subscriber then still receives the backlog, and
   * unclaimable rows can't crowd deliverable ones out of the claim
   * batch's LIMIT.
   */
  async drainPending(
    tenantId?: string,
  ): Promise<{ dispatched: number; failed: number }> {
    const tid = tenantId ?? this.tenantId();
    // `"*"` subscribes to every type → claim the whole pending set;
    // otherwise only the explicitly registered types enter the batch.
    const types = this.handlers.has("*")
      ? undefined
      : [...this.handlers.keys()];
    if (types !== undefined && types.length === 0) {
      return { dispatched: 0, failed: 0 };
    }
    const claimed = await this.executor.withTenant(tid, (tx) =>
      listPendingOutboxEvents(tx, types === undefined ? {} : { types }),
    );
    let dispatched = 0;
    let failed = 0;
    for (const event of claimed) {
      const handlers = [
        ...(this.handlers.get(event.type) ?? []),
        ...(this.handlers.get("*") ?? []),
      ];
      try {
        await this.executor.withTenant(tid, async (tx) => {
          // Re-check under the row lock — another drain may have won
          // the row between the claim list and this tx.
          const row = await findOutboxEventById(tx, event.id, true);
          if (row === undefined || row.dispatchedAt !== null) return;
          for (const handler of handlers) await handler(tx, row);
          await markOutboxEventDispatched(tx, event.id);
        });
        dispatched += 1;
      } catch (error) {
        failed += 1;
        const message = error instanceof Error ? error.message : String(error);
        await this.executor
          .withTenant(tid, (tx) =>
            recordOutboxEventFailure(tx, event.id, message.slice(0, 1000)),
          )
          .catch(() => {});
      }
    }
    return { dispatched, failed };
  }

  /** Read seam for specs/jobs — undispatched or all, newest page. */
  listEvents(tx: BusinessTx, opts?: { type?: string | undefined }) {
    return listOutboxEvents(tx, opts);
  }
}
