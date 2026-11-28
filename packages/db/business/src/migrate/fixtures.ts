import type pg from "pg";

import { ERASURE_BUSINESS_ENTRIES } from "../erasure-manifest.js";
import { tx } from "./db.js";

/**
 * Check fixtures — the isolation + compat checks seed their own tenants
 * through the SAME path real provisioning uses (spec 03 §2/§11 —
 * `INSERT catalog.tenants` + tenant-scoped seed in one transaction as
 * app_runtime, tenant context set inside the tx so the business seed
 * satisfies RLS WITH CHECK). Fictional data only (spec 10 §8).
 *
 * Fixture tenants carry the `chk-` slug prefix so teardown can target
 * exactly them — the checks are self-cleaning and re-runnable.
 */
export const FIXTURE_SLUG_PREFIX = "chk-";

export interface TenantFixture {
  id: string;
  slug: string;
  emails: string[];
}

/** INSERT a fixture tenant + users as app_runtime — the provision shape. */
export async function seedTenantFixture(
  runtime: pg.Client,
  slug: string,
  name: string,
): Promise<TenantFixture> {
  return tx(runtime, async () => {
    const existing = await runtime.query<{ id: string }>(
      `SELECT id FROM catalog.tenants
        WHERE slug = $1 AND deleted_at IS NULL`,
      [slug],
    );
    const existingId = existing.rows[0]?.id;
    const tenantId =
      existingId ??
      (
        await runtime.query<{ id: string }>(
          `INSERT INTO catalog.tenants (slug, name, status, region, plan_code)
           VALUES ($1, $2, 'active', 'dev', 'free')
           RETURNING id`,
          [slug, name],
        )
      ).rows[0]?.id;
    if (tenantId === undefined) {
      throw new Error("tenants insert returned no id");
    }
    // Tenant context BEFORE any business-schema write — the WITH CHECK
    // on business.users rejects rows that don't match the context.
    await runtime.query(
      "SELECT set_config('app.current_tenant_id', $1::text, true)",
      [tenantId],
    );
    const emails = [`admin@${slug}.invalid`, `member@${slug}.invalid`];
    for (const [i, email] of emails.entries()) {
      await runtime.query(
        `INSERT INTO business.users
           (tenant_id, email, normalized_email, password_hash, display_name, status)
         VALUES ($1, $2, lower($2), 'check-fixture-not-a-real-hash', $3, 'active')
         ON CONFLICT (tenant_id, normalized_email) DO NOTHING`,
        [tenantId, email, i === 0 ? "Tenant Admin" : "Tenant Member"],
      );
    }
    return { id: tenantId, slug, emails };
  });
}

/**
 * Remove the named fixture tenants + their business rows — run as admin
 * (the check harness's teardown, not a product path). tenant_id carries
 * no cross-schema FK (spec 03 §12), so business rows are deleted
 * explicitly before the catalog row.
 *
 * The `LIKE 'chk-%'` guard is load-bearing: teardown deletes every
 * business row under the matched tenants, so it must only ever be able
 * to reach fixture tenants. Provisioning reserves the `chk-` prefix
 * (provisionBody rejects it on both the HTTP seam and the provision
 * script), making every live `chk-*` tenant check-owned by convention —
 * but this function stays the last line of defense regardless of what
 * a caller passes.
 */
export async function dropTenantFixtures(
  admin: pg.Client,
  slugs: string[],
): Promise<void> {
  if (slugs.length === 0) return;
  const tenants = await admin.query<{ id: string }>(
    `SELECT id FROM catalog.tenants
      WHERE slug = ANY($1) AND slug LIKE '${FIXTURE_SLUG_PREFIX}%'`,
    [slugs],
  );
  const ids = tenants.rows.map((r) => r.id);
  if (ids.length === 0) return;
  // The delete walk is `ERASURE_MANIFEST.business` (P2-T14): the same
  // enumerated ordering the erasure engine and the export table list
  // consume — one registry, three readers, no drift. Manifest order IS
  // the FK-safe order: user children cascade from users,
  // authentication_events has no FK by design (listed explicitly —
  // telemetry would otherwise survive), audit_logs/lifecycle_events/
  // compensation_records are append-only for app_runtime but the
  // ADMIN-owned teardown keeps full rights so fixture chain rows still
  // die with their tenant, employee tables precede users
  // (employees.user_id RESTRICTs), dependents order before referents,
  // and the org tail deletes what the head's references RESTRICT.
  // `selfNull` columns are NULL-ed before their table's delete — the
  // RESTRICT/NO ACTION self-FKs (employees.manager_id, departments/
  // legal_entities parents, merge tombstones, supersedes chains)
  // can't mass-delete mid-statement.
  for (const entry of ERASURE_BUSINESS_ENTRIES) {
    if (entry.tenant !== "delete") continue;
    for (const col of entry.selfNull ?? []) {
      await admin.query(
        `UPDATE business.${entry.table} SET ${col} = NULL
          WHERE tenant_id = ANY($1) AND ${col} IS NOT NULL`,
        [ids],
      );
    }
    await admin.query(
      `DELETE FROM business.${entry.table} WHERE tenant_id = ANY($1)`,
      [ids],
    );
  }
  await admin.query(`DELETE FROM catalog.tenants WHERE id = ANY($1)`, [ids]);
}
