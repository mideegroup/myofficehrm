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
          { table: "compensation_records", column: "effective_to" },
          { table: "compensation_records", column: "rowversion" },
          { table: "leave_policies", column: "effective_to" },
          { table: "leave_policies", column: "rowversion" },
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
