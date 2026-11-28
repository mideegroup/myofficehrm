import type pg from "pg";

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
  // Deletion list covers exactly what fixtures can seed transitively:
  // user children cascade from users, authentication_events has no FK
  // by design (listed explicitly — telemetry would otherwise survive),
  // and audit_logs + lifecycle_events — append-only for app_runtime
  // but the ADMIN-owned teardown path keeps full rights, so fixture
  // chain rows still die with their tenant. Employee tables precede
  // users (employees.user_id RESTRICTs user teardown); dependents
  // order before their referents. The compat replay's probe files can
  // land a row in nearly every Phase-2 table — the org tail deletes
  // what the head's references RESTRICT (employees → org nodes,
  // scope_group_members → departments/locations).
  // When a fixture seeds more entity types (roles, permissions,
  // password_policies…), extend this list — omitting a table silently
  // leaks its rows past teardown.
  for (const table of [
    "audit_logs",
    "outbox_events",
    "scheduled_jobs",
    // import_jobs → file_objects is RESTRICT — dependents first.
    "import_jobs",
    "lifecycle_events",
    "terminations",
    "delegations",
    "employee_notes",
    "emergency_contacts",
    "employee_dependants",
    // employee_skills/employee_qualifications RESTRICT their catalogs.
    "employee_skills",
    "employee_qualifications",
    "compensation_records",
    "bank_accounts",
    "tax_identifiers",
    "skills",
    "qualification_types",
    "addresses",
    // P2-T7 — document rows RESTRICT both file_objects and employees;
    // dependents order before their referents.
    "employee_documents",
    // scope_group_members RESTRICTs departments/locations — before the
    // org tail.
    "scope_group_members",
    "file_objects",
    "employments",
    "employees",
    "authentication_events",
    "password_history",
    "user_tokens",
    "mfa_recovery_codes",
    "user_roles",
    // scope_groups RESTRICTs under live user_roles bindings.
    "scope_groups",
    "sessions",
    "api_keys",
    "users",
    // Org tail — employees/employments already gone; positions RESTRICT
    // departments + grades, departments RESTRICT legal_entities,
    // cost_centers RESTRICT legal_entities, holidays RESTRICT
    // holiday_calendars.
    "positions",
    "departments",
    "grades",
    "cost_centers",
    "locations",
    "holidays",
    "holiday_calendars",
    "work_schedules",
    "legal_entities",
  ]) {
    if (table === "employees") {
      // employees.manager_id is a self-FK under RESTRICT — a manager +
      // report pair deleted in one statement can still fire the check
      // mid-statement; null the chain first (same posture as the
      // departments/entities self-FKs in purgeOrgData).
      await admin.query(
        `UPDATE business.employees SET manager_id = NULL WHERE tenant_id = ANY($1)`,
        [ids],
      );
    }
    if (table === "departments") {
      await admin.query(
        `UPDATE business.departments SET parent_department_id = NULL WHERE tenant_id = ANY($1)`,
        [ids],
      );
    }
    if (table === "legal_entities") {
      await admin.query(
        `UPDATE business.legal_entities SET parent_entity_id = NULL WHERE tenant_id = ANY($1)`,
        [ids],
      );
    }
    await admin.query(
      `DELETE FROM business.${table} WHERE tenant_id = ANY($1)`,
      [ids],
    );
  }
  await admin.query(`DELETE FROM catalog.tenants WHERE id = ANY($1)`, [ids]);
}
