import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import type { PlatformDb, PlatformTx } from "./executor.js";
import { tenants } from "./schema.js";

/**
 * Catalog query functions — the ONLY place drizzle operators are composed
 * for catalog reads. `catalog/` module code cannot import `drizzle-orm`
 * (the AGENTS.md driver denylist covers it), so queries live here in the
 * driver-layer package and bucket code orchestrates them through the
 * platform executor.
 *
 * Every function accepts the executor's handle (`PlatformDb`) or a
 * transaction (`PlatformTx`) — the caller chooses the scope.
 */
export interface TenantLookup {
  id: string;
  slug: string;
  name: string;
  status: string;
}

const TENANT_SELECT = {
  id: tenants.id,
  slug: tenants.slug,
  name: tenants.name,
  status: tenants.status,
} as const;

/** Active-sense tenant read by id — soft-deleted rows never resolve. */
export async function selectTenantById(
  db: PlatformDb | PlatformTx,
  id: string,
): Promise<TenantLookup | undefined> {
  const rows = await db
    .select(TENANT_SELECT)
    .from(tenants)
    .where(and(eq(tenants.id, id), isNull(tenants.deletedAt)))
    .limit(1);
  return rows[0];
}

/** Active-sense tenant read by slug — the SaaS-resolution path (F13). */
export async function selectTenantBySlug(
  db: PlatformDb | PlatformTx,
  slug: string,
): Promise<TenantLookup | undefined> {
  const rows = await db
    .select(TENANT_SELECT)
    .from(tenants)
    .where(and(eq(tenants.slug, slug), isNull(tenants.deletedAt)))
    .limit(1);
  return rows[0];
}

export interface InsertTenantInput {
  slug: string;
  name: string;
  status?: string;
  region?: string;
  planCode?: string;
  deletedAt?: Date;
}

/**
 * The `INSERT tenants` primitive (spec 03 §11 — provisioning step 1).
 * Returns the new tenant id. Caller owns status/region/planCode defaults.
 */
export async function insertTenant(
  db: PlatformDb | PlatformTx,
  input: InsertTenantInput,
): Promise<string> {
  const rows = await db
    .insert(tenants)
    .values({
      slug: input.slug,
      name: input.name,
      status: input.status ?? "active",
      region: input.region ?? "dev",
      planCode: input.planCode ?? "free",
      ...(input.deletedAt === undefined ? {} : { deletedAt: input.deletedAt }),
    })
    .returning({ id: tenants.id });
  const id = rows[0]?.id;
  if (id === undefined) {
    throw new Error("tenants insert returned no id");
  }
  return id;
}

/**
 * Hard delete by slug — the fixture/teardown seam (mirroring the
 * migration runner's `chk-` fixture discipline). Tenant lifecycle ops
 * (suspend/delete flows) are P1-T5 and land as their own functions.
 */
export async function deleteTenantsBySlug(
  db: PlatformDb | PlatformTx,
  slugs: string[],
): Promise<void> {
  if (slugs.length === 0) return;
  await db.delete(tenants).where(inArray(tenants.slug, slugs));
}

/**
 * Session diagnostic: the `app.current_tenant_id` GUC as the connection
 * sees it ("" = unset). The platform executor must ALWAYS report unset —
 * tests and the P1-T3 drift audit assert it stays that way.
 */
export async function currentTenantSetting(
  db: PlatformDb | PlatformTx,
): Promise<string> {
  const rows = await db.execute<{ v: string | null }>(
    sql`SELECT current_setting('app.current_tenant_id', true) AS v`,
  );
  return rows.rows[0]?.v ?? "";
}
