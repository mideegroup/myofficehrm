import { count } from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { users } from "./schema.js";

/**
 * Business query functions — the ONLY place drizzle operators are
 * composed for business reads. Domain buckets cannot import
 * `drizzle-orm` (the AGENTS.md driver denylist covers them), so queries
 * live here in the driver-layer package and repositories orchestrate
 * them inside `withTenant()` — the `tx` is already RLS-scoped to the
 * resolved tenant.
 */
export async function countTenantUsers(tx: BusinessTx): Promise<number> {
  const rows = await tx.select({ n: count() }).from(users);
  return rows[0]?.n ?? 0;
}
