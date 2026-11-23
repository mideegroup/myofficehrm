import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type pg from "pg";

import * as schema from "./schema.js";

/**
 * Platform executor — catalog/platform data path (spec 03 §11,
 * adr/0007). It sets NO tenant context: catalog tables are
 * platform-global and carry no RLS policy. It must never be reached by
 * business code and never used for tenant-scoped rows — a tenant-scoped
 * executor pointed at catalog tables would silently zero them if a
 * policy ever appeared (spec 02 §4).
 *
 * Construction lives in `apps/api/src/catalog/`; it is never
 * re-exported through `shared/` — no import path exists from business
 * code to it (AGENTS.md structural rule, lint-enforced).
 */
export type PlatformDb = NodePgDatabase<typeof schema>;

/** The Drizzle transaction `transaction()` runs `fn` inside. */
export type PlatformTx = Parameters<
  Parameters<PlatformDb["transaction"]>[0]
>[0];

export interface PlatformExecutor {
  /**
   * Runs `fn` against the catalog Drizzle handle with no tenant
   * context — single or multi-statement reads/writes.
   */
  run<T>(fn: (db: PlatformDb) => Promise<T>): Promise<T>;
  /**
   * Runs `fn` inside a transaction — still no tenant context; catalog
   * work never sets `app.current_tenant_id`.
   */
  transaction<T>(fn: (tx: PlatformTx) => Promise<T>): Promise<T>;
}

export function createPlatformExecutor(pool: pg.Pool): PlatformExecutor {
  const db = drizzle(pool, { schema });
  return {
    run: (fn) => fn(db),
    transaction: (fn) => db.transaction(fn),
  };
}
