import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { config } from "./config.js";
import { connect, tx } from "./db.js";
import { dropTenantFixtures, seedTenantFixture } from "./fixtures.js";
import { coverage } from "./coverage.js";
import { drift } from "./drift.js";
import { isolation } from "./isolation.js";
import { compat } from "./compat.js";
import { inspectPosture } from "./posture.js";
import { eraseTenantRows } from "../erasure.js";
import { SYSTEM_PRINCIPAL_ID } from "../seed.js";

/**
 * DB-gated integration checks — these run the productized assertions
 * against a real bootstrapped + migrated Postgres. They require:
 *   MIGRATION_DATABASE_URL  (app_migration — coverage, owner leg)
 *   BUSINESS_DATABASE_URL   (app_runtime — isolation + compat)
 *   MIGRATION_ADMIN_URL     (superuser — isolation admin leg, teardown)
 * …and the target DB already bootstrapped + applied
 * (`migrate bootstrap && migrate apply` — the CI integration job does
 * exactly that before running this suite).
 *
 * Without the env set every test skips: `pnpm test` stays green on a
 * machine with no Postgres, and setting the URLs opts the checks in.
 */
const DB =
  !!process.env.MIGRATION_DATABASE_URL &&
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.MIGRATION_ADMIN_URL;
const envIt = DB ? it : it.skip;

/** Run statements inside one tenant-pinned transaction — the same
 *  fail-closed RLS posture the runtime executor enforces. */
async function inTenant<T>(
  client: Awaited<ReturnType<typeof connect>>,
  tenantId: string,
  fn: () => Promise<T>,
): Promise<T> {
  return tx(client, async () => {
    await client.query(
      "SELECT set_config('app.current_tenant_id', $1::text, true)",
      [tenantId],
    );
    return fn();
  });
}

describe("P4-T11 address expand-contract shape", () => {
  envIt(
    "a planted legacy NULL row survives the NOT VALID expansion while new incomplete writes reject",
    async () => {
      const slug = `chk-address-${randomUUID().slice(0, 8)}`;
      const runtime = await connect(config.runtimeUrl);
      const migration = await connect(config.migrationUrl);
      const admin = await connect(config.adminUrl);
      try {
        const fixture = await seedTenantFixture(runtime, slug, "Address Check");
        const planted = await tx(runtime, async () => {
          await runtime.query(
            "SELECT set_config('app.current_tenant_id', $1::text, true)",
            [fixture.id],
          );
          const employee = await runtime.query<{ id: string }>(
            `INSERT INTO business.employees (tenant_id, first_name, last_name)
             VALUES ($1, 'Legacy', 'Fixture') RETURNING id`,
            [fixture.id],
          );
          const address = await runtime.query<{
            id: string;
            city: string | null;
            state: string | null;
            postal_code: string | null;
            country: string | null;
          }>(
            `INSERT INTO business.addresses
               (tenant_id, employee_id, type, line1)
             VALUES ($1, $2, 'home', '1 Legacy Lane')
             RETURNING id, city, state, postal_code, country`,
            [fixture.id, employee.rows[0]!.id],
          );
          return {
            address: address.rows[0]!,
            employeeId: employee.rows[0]!.id,
          };
        });
        expect(planted.address.city).toBeNull();
        expect(planted.address.state).toBeNull();
        expect(planted.address.postal_code).toBeNull();
        expect(planted.address.country).toBeNull();

        const constraint = await migration.query<{
          convalidated: boolean;
        }>(
          `SELECT convalidated FROM pg_constraint
            WHERE conname = 'addresses_required_fields_check'
              AND conrelid = 'business.addresses'::regclass`,
        );
        expect(constraint.rows[0]?.convalidated).toBe(false);

        const reread = await tx(runtime, async () => {
          await runtime.query(
            "SELECT set_config('app.current_tenant_id', $1::text, true)",
            [fixture.id],
          );
          const row = await runtime.query<{ city: string | null }>(
            `SELECT city FROM business.addresses
              WHERE tenant_id = $1 AND id = $2`,
            [fixture.id, planted.address.id],
          );
          return row.rows[0];
        });
        expect(reread?.city).toBeNull();

        await expect(
          tx(runtime, async () => {
            await runtime.query(
              "SELECT set_config('app.current_tenant_id', $1::text, true)",
              [fixture.id],
            );
            await runtime.query(
              `INSERT INTO business.addresses
                 (tenant_id, employee_id, type, line1, shape_version)
               VALUES ($1, $2, 'mailing', '2 Incomplete Lane', 2)`,
              [fixture.id, planted.employeeId],
            );
          }),
        ).rejects.toThrow(/addresses_required_fields_check/);
      } finally {
        await dropTenantFixtures(admin, [slug]).catch(() => {});
        await runtime.end().catch(() => {});
        await migration.end().catch(() => {});
        await admin.end().catch(() => {});
      }
    },
  );

  envIt(
    "ISO-3166 catalogs are populated as business-schema value references",
    async () => {
      const migration = await connect(config.migrationUrl);
      try {
        const counts = await migration.query<{
          countries: string;
          subdivisions: string;
        }>(
          `SELECT
           (SELECT count(*) FROM business.iso_countries)::text AS countries,
           (SELECT count(*) FROM business.iso_subdivisions)::text AS subdivisions`,
        );
        expect(Number(counts.rows[0]?.countries)).toBeGreaterThanOrEqual(249);
        expect(Number(counts.rows[0]?.subdivisions)).toBeGreaterThan(4000);
        const sample = await migration.query(
          `SELECT code FROM business.iso_subdivisions
          WHERE country_alpha2 = 'LK' AND code = 'LK-11'`,
        );
        expect(sample.rows.length).toBe(1);
      } finally {
        await migration.end().catch(() => {});
      }
    },
  );
});

describe("schema-policy coverage (adr/0007 cond 4)", () => {
  envIt(
    "every business table carries RLS + FORCE + tenant policy; every catalog table is enumerated + RLS-free",
    async () => {
      const r = await coverage();
      expect(r.failures).toEqual([]);
      expect(r.ok).toBe(true);
    },
  );

  envIt(
    "a rogue business table without the posture FAILS the check",
    async () => {
      const client = await connect(config.migrationUrl);
      try {
        await client.query(
          `CREATE TABLE IF NOT EXISTS business.no_policy_demo (
           tenant_id uuid NOT NULL, id uuid NOT NULL,
           PRIMARY KEY (tenant_id, id)
         )`,
        );
        const r = await coverage();
        expect(r.ok).toBe(false);
        expect(r.failures.join("\n")).toMatch(/no_policy_demo/);
      } finally {
        await client
          .query("DROP TABLE IF EXISTS business.no_policy_demo")
          .catch(() => {});
        await client.end().catch(() => {});
      }
      const after = await coverage();
      expect(after.ok).toBe(true);
    },
  );

  envIt(
    "a policy naming tenant_id + the GUC but with a wrong predicate FAILS the check — the gate compares the canonical predicate, not identifiers",
    async () => {
      const client = await connect(config.migrationUrl);
      try {
        // Both expressions name tenant_id + app.current_tenant_id, but
        // the equality is literal/lax — the failure class identifier
        // substring-matching could not see (Phase-1 review S2).
        await client.query(
          `CREATE TABLE business.bad_predicate_demo (
           tenant_id uuid NOT NULL, id uuid NOT NULL,
           PRIMARY KEY (tenant_id, id)
         )`,
        );
        await client.query(
          `ALTER TABLE business.bad_predicate_demo ENABLE ROW LEVEL SECURITY`,
        );
        await client.query(
          `ALTER TABLE business.bad_predicate_demo FORCE ROW LEVEL SECURITY`,
        );
        await client.query(
          `CREATE POLICY bad_predicate_demo_tenant_isolation ON business.bad_predicate_demo
             FOR ALL TO PUBLIC
             USING     (tenant_id = '00000000-0000-0000-0000-000000000000'::uuid
                        OR current_setting('app.current_tenant_id', true) IS NOT NULL)
             WITH CHECK (tenant_id = '00000000-0000-0000-0000-000000000000'::uuid
                        OR current_setting('app.current_tenant_id', true) IS NOT NULL)`,
        );
        const r = await coverage();
        expect(r.ok).toBe(false);
        expect(r.failures.join("\n")).toMatch(
          /bad_predicate_demo: rls=true force=true tenant-policy=missing/,
        );
      } finally {
        await client
          .query("DROP TABLE IF EXISTS business.bad_predicate_demo")
          .catch(() => {});
        await client.end().catch(() => {});
      }
      const after = await coverage();
      expect(after.ok).toBe(true);
    },
  );

  envIt(
    "a partitioned parent (relkind 'p') enters the inventory — children inherit its policies, so the gate must see it",
    async () => {
      const client = await connect(config.migrationUrl);
      try {
        await client.query(
          `CREATE TABLE business.part_parent_demo (
           tenant_id uuid NOT NULL, id uuid NOT NULL,
           PRIMARY KEY (tenant_id, id)
         ) PARTITION BY RANGE (id)`,
        );
        const posture = await inspectPosture(client);
        expect(
          posture.tables.some(
            (t) =>
              t.schema === "business" &&
              t.table === "part_parent_demo" &&
              t.relkind === "p",
          ),
        ).toBe(true);
        // …and it is audited like any tenant-scoped business table —
        // posture absent → named drift, never silently skipped.
        const r = await drift();
        expect(r.drifts).toContainEqual(
          expect.objectContaining({
            kind: "policy-missing",
            object: "business.part_parent_demo",
          }),
        );
        const c = await coverage();
        expect(c.failures.join("\n")).toMatch(/part_parent_demo/);
      } finally {
        await client
          .query("DROP TABLE IF EXISTS business.part_parent_demo")
          .catch(() => {});
        await client.end().catch(() => {});
      }
      const after = await drift();
      expect(after.ok).toBe(true);
    },
  );

  envIt(
    "an enumerated catalog table MISSING from live posture FAILS the check (dropped-table direction)",
    async () => {
      const client = await connect(config.migrationUrl);
      try {
        // RENAME is metadata-only + instant — the safe way to make an
        // enumerated table "absent" for the check.
        await client.query(
          "ALTER TABLE catalog.platform_settings RENAME TO drift_hidden",
        );
        const r = await coverage();
        expect(r.ok).toBe(false);
        expect(r.failures.join("\n")).toMatch(
          /catalog\.platform_settings: enumerated but absent live/,
        );
      } finally {
        await client
          .query("ALTER TABLE catalog.drift_hidden RENAME TO platform_settings")
          .catch(() => {});
        await client.end().catch(() => {});
      }
      const after = await coverage();
      expect(after.ok).toBe(true);
    },
  );
});

describe("adr/0009 tenant principals, actor FKs, and scope_type", () => {
  envIt("enforces the principal CHECK matrix and partial uniques", async () => {
    const slug = `chk-principal-${randomUUID().slice(0, 8)}`;
    const runtime = await connect(config.runtimeUrl);
    const admin = await connect(config.adminUrl);
    try {
      const fixture = await seedTenantFixture(runtime, slug, "Principal Check");
      const insertUser = async (input: {
        id: string;
        userType?: string;
        platformUserId?: string | null;
        email?: string | null;
        status?: string;
        isVisible?: boolean;
      }) =>
        inTenant(runtime, fixture.id, () =>
          runtime.query(
            `INSERT INTO business.users
               (tenant_id, id, user_type, platform_user_id, is_visible,
                email, normalized_email, display_name, status)
             VALUES ($1, $2, $3, $4, $5, $6, lower($6),
                     'Principal Probe', $7)`,
            [
              fixture.id,
              input.id,
              input.userType ?? "user",
              input.platformUserId ?? null,
              input.isVisible ?? true,
              input.email ?? null,
              input.status ?? "active",
            ],
          ),
        );
      const expectUserRejected = async (
        input: Parameters<typeof insertUser>[0],
        constraint: RegExp,
      ) => {
        await expect(insertUser(input)).rejects.toThrow(constraint);
      };

      // Valid matrix representatives — including the fixture's constant
      // system principal and an Account-bound support principal (the
      // Account id is a value ref — adr/0008, 03 §12).
      const systemRows = await inTenant(runtime, fixture.id, () =>
        runtime.query<{
          user_type: string;
          platform_user_id: string | null;
          is_visible: boolean;
          created_by: string;
        }>(
          `SELECT user_type, platform_user_id, is_visible, created_by
             FROM business.users WHERE tenant_id = $1 AND id = $2`,
          [fixture.id, SYSTEM_PRINCIPAL_ID],
        ),
      );
      expect(systemRows.rows[0]).toMatchObject({
        user_type: "system_job",
        platform_user_id: null,
        is_visible: false,
        created_by: SYSTEM_PRINCIPAL_ID,
      });
      const supportId = randomUUID();
      await insertUser({
        id: supportId,
        userType: "support",
        platformUserId: supportId,
      });
      await insertUser({
        id: randomUUID(),
        status: "invited",
        email: `invited-${randomUUID().slice(0, 8)}@${slug}.invalid`,
      });

      await expectUserRejected(
        {
          id: randomUUID(),
          userType: "api_user",
          platformUserId: randomUUID(),
        },
        /users_nonhuman_account_check/,
      );
      await expectUserRejected(
        { id: randomUUID(), userType: "system_job", isVisible: true },
        /users_system_job_visibility_check/,
      );
      await expectUserRejected(
        { id: randomUUID(), status: "invited" },
        /users_invited_shape_check/,
      );
      await expectUserRejected(
        { id: randomUUID() },
        /users_active_account_check/,
      );

      // One principal per Account per tenant, and the live-email
      // namespace rejects duplicates while a revoked row releases it.
      // The fixture admin binds a REAL catalog Account (adr/0008).
      const fixturePlatformId = (
        await inTenant(runtime, fixture.id, () =>
          runtime.query<{ platform_user_id: string }>(
            `SELECT platform_user_id FROM business.users
              WHERE tenant_id = $1 AND id = '00000000-0000-0000-0000-000000000101'`,
            [fixture.id],
          ),
        )
      ).rows[0]!.platform_user_id;
      await expectUserRejected(
        {
          id: randomUUID(),
          userType: "support",
          platformUserId: fixturePlatformId,
        },
        /users_tenant_platform_user_key/,
      );
      const duplicateEmailId = randomUUID();
      await expectUserRejected(
        {
          id: duplicateEmailId,
          platformUserId: duplicateEmailId,
          email: `admin@${slug}.invalid`,
        },
        /users_tenant_normalized_email_live_key/,
      );
      await insertUser({
        id: randomUUID(),
        status: "revoked",
        email: `admin@${slug}.invalid`,
      });
    } finally {
      await dropTenantFixtures(admin, [slug]).catch(() => {});
      await runtime.end().catch(() => {});
      await admin.end().catch(() => {});
    }
  });

  envIt(
    "enforces the explicit user_roles scope_type shape and NULLS NOT DISTINCT arbiter",
    async () => {
      const slug = `chk-scope-${randomUUID().slice(0, 8)}`;
      const runtime = await connect(config.runtimeUrl);
      const admin = await connect(config.adminUrl);
      try {
        const fixture = await seedTenantFixture(runtime, slug, "Scope Check");
        const userId = "00000000-0000-0000-0000-000000000101";
        const { roleId, departmentId } = await inTenant(
          runtime,
          fixture.id,
          async () => {
            const role = await runtime.query<{ id: string }>(
              `INSERT INTO business.roles (tenant_id, key, name, created_by)
             VALUES ($1, 'scope-probe', 'Scope Probe', $2) RETURNING id`,
              [fixture.id, userId],
            );
            const department = await runtime.query<{ id: string }>(
              `INSERT INTO business.departments
               (tenant_id, name, code, created_by)
             VALUES ($1, 'Scope Probe Dept', 'scope-probe', $2) RETURNING id`,
              [fixture.id, userId],
            );
            return {
              roleId: role.rows[0]!.id,
              departmentId: department.rows[0]!.id,
            };
          },
        );
        const insertBinding = (scopeType: string, department: string | null) =>
          inTenant(runtime, fixture.id, () =>
            runtime.query(
              `INSERT INTO business.user_roles
               (tenant_id, user_id, role_id, scope_type, scope_department_id)
             VALUES ($1, $2, $3, $4, $5)`,
              [fixture.id, userId, roleId, scopeType, department],
            ),
          );

        await insertBinding("all", null);
        await insertBinding("self", null);
        await insertBinding("scoped", departmentId);
        await expect(insertBinding("all", null)).rejects.toThrow(
          /user_roles_tenant_id_user_id_role_id_scope_key/,
        );
        await expect(insertBinding("all", departmentId)).rejects.toThrow(
          /user_roles_scope_shape_check/,
        );
        await expect(insertBinding("self", departmentId)).rejects.toThrow(
          /user_roles_scope_shape_check/,
        );
        await expect(insertBinding("scoped", null)).rejects.toThrow(
          /user_roles_scope_shape_check/,
        );
      } finally {
        await dropTenantFixtures(admin, [slug]).catch(() => {});
        await runtime.end().catch(() => {});
        await admin.end().catch(() => {});
      }
    },
  );
});

describe("adr/0009 actor integrity and teardown", () => {
  envIt(
    "rejects a bogus created_by actor and forbids app_runtime DELETE on business.users",
    async () => {
      const slug = `chk-actor-${randomUUID().slice(0, 8)}`;
      const runtime = await connect(config.runtimeUrl);
      const admin = await connect(config.adminUrl);
      try {
        const fixture = await seedTenantFixture(runtime, slug, "Actor Check");
        await expect(
          inTenant(runtime, fixture.id, () =>
            runtime.query(
              `INSERT INTO business.roles (tenant_id, key, name, created_by)
             VALUES ($1, 'bogus-actor', 'Bogus Actor', $2)`,
              [fixture.id, randomUUID()],
            ),
          ),
        ).rejects.toThrow(/roles_created_by_actor_fkey/);

        await expect(
          inTenant(runtime, fixture.id, () =>
            runtime.query(`DELETE FROM business.users WHERE tenant_id = $1`, [
              fixture.id,
            ]),
          ),
        ).rejects.toThrow(/permission denied for (table|relation) users/);
        const remaining = await inTenant(runtime, fixture.id, () =>
          runtime.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM business.users WHERE tenant_id = $1`,
            [fixture.id],
          ),
        );
        expect(remaining.rows[0]?.n).toBe(3);
      } finally {
        await dropTenantFixtures(admin, [slug]).catch(() => {});
        await runtime.end().catch(() => {});
        await admin.end().catch(() => {});
      }
    },
  );

  envIt(
    "enforces api_keys.user_id as an api_user principal through the generated-type FK",
    async () => {
      const slug = `chk-apikey-${randomUUID().slice(0, 8)}`;
      const runtime = await connect(config.runtimeUrl);
      const admin = await connect(config.adminUrl);
      try {
        const fixture = await seedTenantFixture(runtime, slug, "Api Key Check");
        const apiPrincipalId = randomUUID();
        await inTenant(runtime, fixture.id, async () => {
          await runtime.query(
            `INSERT INTO business.users
             (tenant_id, id, user_type, display_name, status)
           VALUES ($1, $2, 'api_user', 'API Principal', 'active')`,
            [fixture.id, apiPrincipalId],
          );
          await runtime.query(
            `INSERT INTO business.api_keys
             (tenant_id, user_id, name, key_hash, created_by)
           VALUES ($1, $2, 'valid-api-key', 'valid-key-hash', $2)`,
            [fixture.id, apiPrincipalId],
          );
        });

        await expect(
          inTenant(runtime, fixture.id, () =>
            runtime.query(
              `INSERT INTO business.api_keys
               (tenant_id, user_id, name, key_hash, created_by)
             VALUES ($1, $2, 'human-key', 'human-key-hash', $2)`,
              [fixture.id, "00000000-0000-0000-0000-000000000101"],
            ),
          ),
        ).rejects.toThrow(/api_keys_user_principal_type_fkey/);
      } finally {
        await dropTenantFixtures(admin, [slug]).catch(() => {});
        await runtime.end().catch(() => {});
        await admin.end().catch(() => {});
      }
    },
  );

  envIt(
    "owner-tier teardown deletes the principal set in one pass (users self-FKs are NO ACTION)",
    async () => {
      const slug = `chk-teardown-${randomUUID().slice(0, 8)}`;
      const runtime = await connect(config.runtimeUrl);
      const admin = await connect(config.adminUrl);
      try {
        const fixture = await seedTenantFixture(
          runtime,
          slug,
          "Teardown Check",
        );
        // seedTenantFixture's created_by=self rows are the self-reference
        // proof. Add one downstream row stamped by a principal too, so the
        // manifest ordering (all actor-FK children before users) is the
        // path under test, not just an empty tenant.
        await inTenant(runtime, fixture.id, () =>
          runtime.query(
            `INSERT INTO business.roles (tenant_id, key, name, created_by)
           VALUES ($1, 'teardown-probe', 'Teardown Probe', $2)`,
            [fixture.id, "00000000-0000-0000-0000-000000000101"],
          ),
        );
        await expect(
          dropTenantFixtures(admin, [slug]),
        ).resolves.toBeUndefined();
        const tenants = await admin.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM catalog.tenants WHERE slug = $1`,
          [slug],
        );
        expect(tenants.rows[0]?.n).toBe(0);
      } finally {
        await dropTenantFixtures(admin, [slug]).catch(() => {});
        await runtime.end().catch(() => {});
        await admin.end().catch(() => {});
      }
    },
  );

  envIt(
    "tenant erasure + teardown survive manager-scoped roles on an intact tenant (scope-FK ordering)",
    async () => {
      // adr/0009's deferred scope FK makes user_roles.scope_manager_id a
      // hard RESTRICT reference to employees. The manifest must delete
      // user_roles ahead of the employee cluster or the mass employees
      // delete violates it — a tenant carrying a manager-scoped role was
      // unerasable (the erase integration spec's CLI cleanup swallowed
      // exactly this failure and leaked the active catalog tenant that
      // broke CI's fixed-tenant gate). This test drives BOTH consumers
      // of the manifest order — the erasure engine and the owner-tier
      // teardown — against intact fixtures with no subject pre-cleaning.
      const seedManagerScopedRole = async (
        runtime: Awaited<ReturnType<typeof connect>>,
        tenantId: string,
      ): Promise<void> => {
        const adminId = "00000000-0000-0000-0000-000000000101";
        const memberId = "00000000-0000-0000-0000-000000000102";
        await inTenant(runtime, tenantId, async () => {
          const employeeId = randomUUID();
          await runtime.query(
            `INSERT INTO business.employees
               (tenant_id, id, first_name, last_name, created_by)
             VALUES ($1, $2, 'Manager', 'Scoped', $3)`,
            [tenantId, employeeId, adminId],
          );
          const roleId = randomUUID();
          await runtime.query(
            `INSERT INTO business.roles (tenant_id, id, key, name, created_by)
             VALUES ($1, $2, 'scoped-mgr', 'Scoped Manager', $3)`,
            [tenantId, roleId, adminId],
          );
          await runtime.query(
            `INSERT INTO business.user_roles
               (tenant_id, user_id, role_id, scope_type, scope_manager_id, created_by)
             VALUES ($1, $2, $3, 'scoped', $4, $5)`,
            [tenantId, memberId, roleId, employeeId, adminId],
          );
        });
      };

      // Consumer 1 — the erasure engine on an intact tenant.
      const slugErase = `chk-era-${randomUUID().slice(0, 8)}`;
      const runtime = await connect(config.runtimeUrl);
      const migration = await connect(config.migrationUrl);
      const admin = await connect(config.adminUrl);
      try {
        const fixture = await seedTenantFixture(
          runtime,
          slugErase,
          "Erasure Order",
        );
        await seedManagerScopedRole(runtime, fixture.id);
        await expect(
          eraseTenantRows(migration, {
            id: fixture.id,
            slug: slugErase,
            name: "Erasure Order",
            status: "active",
            deletedAt: null,
          }),
        ).resolves.toBeDefined();
        const remaining = await admin.query<{ n: number }>(
          `SELECT (
             (SELECT count(*) FROM business.user_roles WHERE tenant_id = $1) +
             (SELECT count(*) FROM business.employees  WHERE tenant_id = $1) +
             (SELECT count(*) FROM business.users      WHERE tenant_id = $1)
           )::int AS n`,
          [fixture.id],
        );
        expect(remaining.rows[0]?.n).toBe(0);
        const tombstone = await admin.query<{
          status: string;
          tombstoned: boolean;
        }>(
          `SELECT status, deleted_at IS NOT NULL AS tombstoned
             FROM catalog.tenants WHERE id = $1`,
          [fixture.id],
        );
        expect(tombstone.rows[0]).toMatchObject({
          status: "deleting",
          tombstoned: true,
        });
      } finally {
        await dropTenantFixtures(admin, [slugErase]).catch(() => {});
        await runtime.end().catch(() => {});
        await migration.end().catch(() => {});
        await admin.end().catch(() => {});
      }

      // Consumer 2 — the owner-tier fixture teardown on the same shape.
      const slugTear = `chk-tear-${randomUUID().slice(0, 8)}`;
      const runtime2 = await connect(config.runtimeUrl);
      const admin2 = await connect(config.adminUrl);
      try {
        const fixture = await seedTenantFixture(
          runtime2,
          slugTear,
          "Teardown Order",
        );
        await seedManagerScopedRole(runtime2, fixture.id);
        await expect(
          dropTenantFixtures(admin2, [slugTear]),
        ).resolves.toBeUndefined();
      } finally {
        await dropTenantFixtures(admin2, [slugTear]).catch(() => {});
        await runtime2.end().catch(() => {});
        await admin2.end().catch(() => {});
      }
    },
  );
});

describe("RLS isolation (adr/0007 cond 1 + 9)", () => {
  envIt(
    "per-tenant visibility, fail-closed unset GUC, owner-under-FORCE zero, admin sees all",
    async () => {
      await expect(isolation()).resolves.toBeUndefined();
    },
  );
});

describe("posture drift audit (adr/0007 cond 5, spec 14 §6)", () => {
  envIt(
    "live posture on a migrated database matches the baseline — zero drifts",
    async () => {
      const r = await drift();
      expect(r.drifts).toEqual([]);
      expect(r.ok).toBe(true);
    },
  );

  envIt(
    "a hand-added policy + a ledger grant are both flagged — the audit detects the drift it guards",
    async () => {
      const client = await connect(config.migrationUrl);
      try {
        // Two drift species the card names: a manual policy on a
        // platform-global table, and a grant on the owner-only
        // schema_migrations ledger (the Phase-0 review's B2 mode).
        await client.query(
          `CREATE POLICY drift_demo ON catalog.platform_settings
             FOR SELECT TO app_runtime USING (true)`,
        );
        await client.query(
          `GRANT SELECT ON catalog.schema_migrations TO app_runtime`,
        );
        const r = await drift();
        expect(r.ok).toBe(false);
        expect(r.drifts).toContainEqual(
          expect.objectContaining({
            kind: "policy-unexpected",
            object: "catalog.platform_settings",
          }),
        );
        expect(r.drifts).toContainEqual(
          expect.objectContaining({
            kind: "grant-unexpected",
            object: "catalog.schema_migrations",
          }),
        );
      } finally {
        await client
          .query(
            "DROP POLICY IF EXISTS drift_demo ON catalog.platform_settings",
          )
          .catch(() => {});
        await client
          .query("REVOKE SELECT ON catalog.schema_migrations FROM app_runtime")
          .catch(() => {});
        await client.end().catch(() => {});
      }
      const after = await drift();
      expect(after.ok).toBe(true);
    },
  );

  envIt(
    "an injected COLUMN grant on the audit chain is flagged — the attacl surface relacl cannot see (review S2)",
    async () => {
      const client = await connect(config.migrationUrl);
      try {
        // The review's exact injection: column-level UPDATE on the hash
        // chain passed both gates while the runtime role could rewrite
        // history. attacl now enumerates, so all three columns drift.
        await client.query(
          `GRANT UPDATE (new_values, hash, prev_hash) ON business.audit_logs TO app_runtime`,
        );
        const r = await drift();
        expect(r.ok).toBe(false);
        for (const column of ["new_values", "hash", "prev_hash"]) {
          expect(r.drifts).toContainEqual(
            expect.objectContaining({
              kind: "grant-unexpected",
              object: `business.audit_logs.${column}`,
            }),
          );
        }
      } finally {
        await client
          .query(
            "REVOKE UPDATE (new_values, hash, prev_hash) ON business.audit_logs FROM app_runtime",
          )
          .catch(() => {});
        await client.end().catch(() => {});
      }
      const after = await drift();
      expect(after.ok).toBe(true);
    },
  );

  envIt(
    "the narrow column grants enumerate — revocation is drift too (both directions)",
    async () => {
      const client = await connect(config.migrationUrl);
      try {
        const posture = await inspectPosture(client);
        // Baseline grants visible (enumeration, not inference).
        for (const expected of [
          { table: "lifecycle_events", column: "applied_at" },
          { table: "lifecycle_events", column: "rowversion" },
          { table: "lifecycle_events", column: "updated_by" },
          { table: "lifecycle_events", column: "updated_at" },
          { table: "compensation_records", column: "effective_to" },
          { table: "compensation_records", column: "rowversion" },
          { table: "compensation_records", column: "updated_by" },
          { table: "compensation_records", column: "updated_at" },
          { table: "leave_policies", column: "effective_to" },
          { table: "leave_policies", column: "rowversion" },
          { table: "leave_policies", column: "updated_by" },
          { table: "leave_policies", column: "updated_at" },
        ]) {
          expect(posture.columnGrants).toContainEqual(
            expect.objectContaining({
              ...expected,
              grantee: "app_runtime",
              privilege: "UPDATE",
            }),
          );
        }
        // …and removing one is grant-missing drift, the removal-
        // direction blind spot the review recorded.
        await client.query(
          `REVOKE UPDATE (applied_at) ON business.lifecycle_events FROM app_runtime`,
        );
        const r = await drift();
        expect(r.ok).toBe(false);
        expect(r.drifts).toContainEqual(
          expect.objectContaining({
            kind: "grant-missing",
            object: "business.lifecycle_events.applied_at",
          }),
        );
      } finally {
        await client
          .query(
            "GRANT UPDATE (applied_at) ON business.lifecycle_events TO app_runtime",
          )
          .catch(() => {});
        await client.end().catch(() => {});
      }
      const after = await drift();
      expect(after.ok).toBe(true);
    },
  );

  envIt(
    "a wrong-but-identifier-complete predicate is policy-shape drift — the audit checks the predicate, not the identifiers",
    async () => {
      const client = await connect(config.migrationUrl);
      try {
        await client.query(
          `CREATE TABLE business.bad_predicate_drift (
           tenant_id uuid NOT NULL, id uuid NOT NULL,
           PRIMARY KEY (tenant_id, id)
         )`,
        );
        await client.query(
          `ALTER TABLE business.bad_predicate_drift ENABLE ROW LEVEL SECURITY`,
        );
        await client.query(
          `ALTER TABLE business.bad_predicate_drift FORCE ROW LEVEL SECURITY`,
        );
        await client.query(
          `CREATE POLICY bad_predicate_drift_tenant_isolation ON business.bad_predicate_drift
             FOR ALL TO PUBLIC
             USING     (tenant_id = '00000000-0000-0000-0000-000000000000'::uuid
                        OR current_setting('app.current_tenant_id', true) IS NOT NULL)
             WITH CHECK (tenant_id = '00000000-0000-0000-0000-000000000000'::uuid
                        OR current_setting('app.current_tenant_id', true) IS NOT NULL)`,
        );
        const r = await drift();
        expect(r.ok).toBe(false);
        expect(r.drifts).toContainEqual(
          expect.objectContaining({
            kind: "policy-shape",
            object: "business.bad_predicate_drift",
          }),
        );
      } finally {
        await client
          .query("DROP TABLE IF EXISTS business.bad_predicate_drift")
          .catch(() => {});
        await client.end().catch(() => {});
      }
      const after = await drift();
      expect(after.ok).toBe(true);
    },
  );

  envIt(
    "a dropped catalog table is flagged table-missing — the live→baseline blind spot closed",
    async () => {
      const client = await connect(config.migrationUrl);
      try {
        await client.query(
          "ALTER TABLE catalog.platform_settings RENAME TO drift_hidden",
        );
        const r = await drift();
        expect(r.ok).toBe(false);
        expect(r.drifts).toContainEqual(
          expect.objectContaining({
            kind: "table-missing",
            object: "catalog.platform_settings",
          }),
        );
        // …and the renamed-away table shows up as unknown — both
        // directions of the enumeration diff fire.
        expect(r.drifts).toContainEqual(
          expect.objectContaining({
            kind: "table-unknown",
            object: "catalog.drift_hidden",
          }),
        );
      } finally {
        await client
          .query("ALTER TABLE catalog.drift_hidden RENAME TO platform_settings")
          .catch(() => {});
        await client.end().catch(() => {});
      }
      const after = await drift();
      expect(after.ok).toBe(true);
    },
  );
});

describe("N/N−1 compat replay (spec 08 §3)", () => {
  envIt("the vN−1 query surface replays on the current schema", async () => {
    await expect(compat()).resolves.toBeUndefined();
  });
});
