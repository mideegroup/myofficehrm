import type pg from "pg";

import { ERASURE_BUSINESS_ENTRIES } from "../erasure-manifest.js";
import { SYSTEM_PRINCIPAL_ID } from "../seed.js";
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
  emails: (string | null)[];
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
    // adr/0009's first row in EVERY tenant — the automation principal
    // owner-tier writes stamp. Keep it in the fixture (not just in the
    // production seed): query helpers under test legitimately write
    // SYSTEM_PRINCIPAL_ID into actor columns, and the composite actor
    // FKs correctly refuse it otherwise.
    await runtime.query(
      `INSERT INTO business.users
         (tenant_id, id, user_type, platform_user_id, is_visible,
          password_hash, display_name, status, created_by)
       VALUES ($1, $2, 'system_job', NULL, false,
               'check-fixture-not-a-real-hash', 'System Job', 'active', $2)
       ON CONFLICT DO NOTHING`,
      [tenantId, SYSTEM_PRINCIPAL_ID],
    );
    const emails: (string | null)[] = [
      null,
      `admin@${slug}.invalid`,
      `member@${slug}.invalid`,
    ];
    for (const [i, email] of emails.slice(1).entries()) {
      const id = `00000000-0000-0000-0000-00000000010${i + 1}`;
      await runtime.query(
        `INSERT INTO business.users
           (tenant_id, id, platform_user_id, email, normalized_email,
            password_hash, display_name, status, created_by)
         VALUES ($1, $2, $2, lower($3), lower($3),
                 'check-fixture-not-a-real-hash', $4, 'active', $2)
         ON CONFLICT DO NOTHING`,
        [tenantId, id, email, i === 0 ? "Tenant Admin" : "Tenant Member"],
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
  await deleteBusinessRowsForTenants(admin, ids);
  await admin.query(`DELETE FROM catalog.tenants WHERE id = ANY($1)`, [ids]);
}

/**
 * Delete every tenant-scoped business row for the supplied tenant ids,
 * in manifest order, using an owner-tier client. This is fixture /
 * teardown infrastructure only: `app_runtime` must never hold the
 * DELETE grants this walk relies on, and product flows erase by
 * anonymisation rather than principal deletion.
 *
 * The delete walk is `ERASURE_MANIFEST.business` (P2-T14): the same
 * enumerated ordering the erasure engine and the export table list
 * consume — one registry, three readers, no drift. Manifest order IS
 * the FK-safe order: user children cascade from users,
 * authentication_events is listed explicitly, audit_logs/
 * lifecycle_events/compensation_records are append-only for
 * app_runtime but the owner-tier teardown keeps full rights so fixture
 * chain rows still die with their tenant, employee tables precede
 * users (employees.user_id RESTRICTs), dependents order before
 * referents, and the org tail deletes what the head's references
 * RESTRICT. `selfNull` columns are NULL-ed before their table's
 * delete — the RESTRICT/NO ACTION self-FKs (employees.manager_id,
 * departments/legal_entities parents, merge tombstones, supersedes
 * chains, and the principal actor columns) can't mass-delete
 * mid-statement.
 */
export async function deleteBusinessRowsForTenants(
  admin: pg.Client,
  tenantIds: string[],
): Promise<void> {
  for (const tenantId of tenantIds) {
    await tx(admin, async () => {
      // FORCE RLS binds the migration owner too — pin the tenant in
      // the same transaction exactly like the erasure engine does.
      await admin.query(
        "SELECT set_config('app.current_tenant_id', $1::text, true)",
        [tenantId],
      );
      for (const entry of ERASURE_BUSINESS_ENTRIES) {
        if (entry.tenant !== "delete") continue;
        for (const col of entry.selfNull ?? []) {
          await admin.query(
            `UPDATE business.${entry.table} SET ${col} = NULL
              WHERE tenant_id = $1 AND ${col} IS NOT NULL`,
            [tenantId],
          );
        }
        await admin.query(
          `DELETE FROM business.${entry.table} WHERE tenant_id = $1`,
          [tenantId],
        );
      }
    });
  }
}
