import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type pg from "pg";

import * as schema from "./schema.js";

/**
 * Tenant-scoped executor — the `withTenant()` factory (spec 03 §11,
 * adr/0007 conds 6–8). The tenant context is issued as a
 * transaction-scoped `set_config('app.current_tenant_id', …, true)`
 * (`SET LOCAL` semantics): it dies with the transaction, so a pooled
 * connection can never carry tenant context into the next checkout —
 * session-level `SET` is never used.
 *
 * Construction lives in `apps/api/src/shared/` (the only element allowed
 * DB drivers + this package); repositories receive only the constructed
 * `TenantExecutor` via DI — never the pool, never a raw `drizzle` handle.
 */
export type BusinessDb = NodePgDatabase<typeof schema>;

/** The Drizzle transaction `withTenant()` runs `fn` inside. */
export type BusinessTx = Parameters<
  Parameters<BusinessDb["transaction"]>[0]
>[0];

export interface TenantExecutor {
  /**
   * Runs `fn` inside a transaction whose tenant context is `tenantId`.
   * Commits when `fn` resolves; rolls back when it throws — the
   * `SET LOCAL` context never outlives the transaction either way.
   */
  withTenant<T>(
    tenantId: string,
    fn: (tx: BusinessTx) => Promise<T>,
  ): Promise<T>;
}

export function createTenantExecutor(pool: pg.Pool): TenantExecutor {
  const db = drizzle(pool, { schema });
  return {
    withTenant: (tenantId, fn) =>
      db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`,
        );
        return fn(tx);
      }),
  };
}
