import { acquireAuditChainLock } from "@myofficehrm/db-business";
import { sql } from "drizzle-orm";
import { setTimeout as delay } from "node:timers/promises";

import type { BusinessTx, TenantExecutor } from "../../db/tenant-executor.js";

/** Backends that cannot continue until THIS transaction ends, directly or
 *  behind another waiter. Reads `pg_locks`, which — unlike
 *  `pg_stat_activity` — is not frozen for the length of a transaction. */
async function waitingBehind(tx: BusinessTx): Promise<number> {
  const { rows } = await tx.execute<{ waiting: number }>(sql`
    WITH RECURSIVE blocked AS (
      SELECT pid, pg_blocking_pids(pid) AS by
        FROM (SELECT DISTINCT pid FROM pg_locks WHERE NOT granted) waiters
    ), behind AS (
      SELECT pid FROM blocked WHERE pg_backend_pid() = ANY (by)
      UNION
      SELECT blocked.pid FROM blocked JOIN behind ON behind.pid = ANY (by)
    )
    SELECT count(*)::int AS waiting FROM behind`);
  return rows[0]!.waiting;
}

/**
 * Runs transactions into each other at their audit write, in a fixed order:
 * one connection holds the tenant's audit chain lock while each step starts
 * on its own connection, the next only once the previous is stuck (or
 * done). Then the lock is let go. Steps that take their row locks in
 * opposite orders deadlock here every time, not once in a while.
 * Test infrastructure only.
 */
export async function contendForAuditChain(
  executor: TenantExecutor,
  tenantId: string,
  steps: readonly (() => Promise<unknown>)[],
): Promise<PromiseSettledResult<unknown>[]> {
  const running: Promise<unknown>[] = [];
  await executor.withTenant(tenantId, async (tx) => {
    await acquireAuditChainLock(tx, tenantId);
    for (const step of steps) {
      const before = await waitingBehind(tx);
      let settled = false;
      const run = step().finally(() => {
        settled = true;
      });
      run.catch(() => undefined);
      running.push(run);
      const deadline = Date.now() + 10_000;
      while (!settled && (await waitingBehind(tx)) <= before) {
        if (Date.now() > deadline)
          throw new Error("step neither waits nor ends");
        await delay(10);
      }
    }
  });
  return Promise.allSettled(running);
}
