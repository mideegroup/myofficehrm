import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { config } from "./migrate/config.js";
import { connect, tx } from "./migrate/db.js";
import { dropTenantFixtures, seedTenantFixture } from "./migrate/fixtures.js";
import { SYSTEM_PRINCIPAL_ID } from "./seed.js";

const DB =
  !!process.env.MIGRATION_DATABASE_URL &&
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.MIGRATION_ADMIN_URL;
const envIt = DB ? it : it.skip;
const HERE = dirname(fileURLToPath(import.meta.url));

async function tenantTx<T>(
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

describe("D27 lookup-data migration posture", () => {
  it("keeps normalized uniqueness full — never live-only partial", () => {
    const migration = readFileSync(
      join(HERE, "../migrations/0094_business_lookup_data.sql"),
      "utf8",
    );
    expect(migration).toContain("UNIQUE (tenant_id, code_normalized)");
    expect(migration).toContain(
      "UNIQUE (tenant_id, list_id, label_normalized)",
    );
    expect(migration).not.toMatch(
      /code_normalized[^\n]*WHERE deleted_at IS NULL/i,
    );
    expect(migration).not.toMatch(
      /label_normalized[^\n]*WHERE deleted_at IS NULL/i,
    );
    expect(migration).toContain(
      "GRANT SELECT, INSERT, UPDATE ON business.lookup_data_lists TO app_runtime",
    );
    expect(migration).toContain(
      "REVOKE DELETE ON business.lookup_data_lists FROM app_runtime",
    );
    expect(migration).toContain(
      "GRANT SELECT, INSERT, UPDATE ON business.lookup_data_values TO app_runtime",
    );
    expect(migration).toContain(
      "REVOKE DELETE ON business.lookup_data_values FROM app_runtime",
    );
    expect(migration).not.toContain(
      "GRANT DELETE ON business.lookup_data_lists",
    );
    expect(migration).not.toContain(
      "GRANT DELETE ON business.lookup_data_values",
    );
  });

  envIt(
    "enforces generated normalization, forever-uniques, RESTRICT, RLS, and no runtime DELETE",
    async () => {
      const slug = `chk-lookup-${randomUUID().slice(0, 8)}`;
      const otherSlug = `chk-lookup-other-${randomUUID().slice(0, 8)}`;
      const runtime = await connect(config.runtimeUrl);
      const admin = await connect(config.adminUrl);
      try {
        const fixture = await seedTenantFixture(
          runtime,
          slug,
          "Lookup Schema Check",
        );
        const other = await seedTenantFixture(
          runtime,
          otherSlug,
          "Lookup Schema Other",
        );
        const tenantId = fixture.id;
        let listId = "";
        let valueId = "";

        await tenantTx(runtime, tenantId, async () => {
          const list = await runtime.query<{
            id: string;
            code_normalized: string;
          }>(
            `INSERT INTO business.lookup_data_lists
               (tenant_id, code, name, module, created_by)
             VALUES ($1, 'TEST_LOOKUP', 'Test Lookup', 'hr', $2)
             RETURNING id, code_normalized`,
            [tenantId, SYSTEM_PRINCIPAL_ID],
          );
          listId = list.rows[0]!.id;
          expect(list.rows[0]!.code_normalized).toBe("test lookup");
          const value = await runtime.query<{
            id: string;
            label_normalized: string;
          }>(
            `INSERT INTO business.lookup_data_values
               (tenant_id, list_id, label, position, created_by)
             VALUES ($1, $2, 'Full-time', 1, $3)
             RETURNING id, label_normalized`,
            [tenantId, listId, SYSTEM_PRINCIPAL_ID],
          );
          valueId = value.rows[0]!.id;
          expect(value.rows[0]!.label_normalized).toBe("full time");
          // Archived rows still reserve the normalized label forever.
          await runtime.query(
            `UPDATE business.lookup_data_values
               SET deleted_at = now(), deleted_by = $3, active = false
             WHERE tenant_id = $1 AND id = $2`,
            [tenantId, valueId, SYSTEM_PRINCIPAL_ID],
          );
        });

        await expect(
          tenantTx(runtime, tenantId, () =>
            runtime.query(
              `INSERT INTO business.lookup_data_values
                 (tenant_id, list_id, label, position)
               VALUES ($1, $2, 'Full time', 2)`,
              [tenantId, listId],
            ),
          ),
        ).rejects.toMatchObject({ code: "23505" });

        await expect(
          tenantTx(runtime, tenantId, () =>
            runtime.query(
              `INSERT INTO business.lookup_data_lists
                 (tenant_id, code, name, created_by)
               VALUES ($1, 'BAD_ACTOR', 'Bad actor', $2)`,
              [tenantId, randomUUID()],
            ),
          ),
        ).rejects.toMatchObject({ code: "23503" });

        // app_runtime has no DELETE grant even when RLS would expose the row.
        await expect(
          tenantTx(runtime, tenantId, () =>
            runtime.query(
              `DELETE FROM business.lookup_data_values WHERE tenant_id=$1 AND id=$2`,
              [tenantId, valueId],
            ),
          ),
        ).rejects.toMatchObject({ code: "42501" });

        // RLS: no context and the wrong tenant both see nothing.
        const outside = await runtime.query(
          `SELECT count(*)::text AS count FROM business.lookup_data_lists WHERE id=$1`,
          [listId],
        );
        expect(outside.rows[0]).toMatchObject({ count: "0" });
        await tenantTx(runtime, other.id, async () => {
          const wrongTenant = await runtime.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM business.lookup_data_lists WHERE id=$1`,
            [listId],
          );
          expect(wrongTenant.rows[0]).toMatchObject({ count: "0" });
        });

        // The composite value FK RESTRICTs owner-tier physical removal of
        // the list; deleting values first is the FK-safe erasure order.
        await expect(
          tenantTx(admin, tenantId, () =>
            admin.query(
              `DELETE FROM business.lookup_data_lists WHERE tenant_id=$1 AND id=$2`,
              [tenantId, listId],
            ),
          ),
        ).rejects.toMatchObject({ code: "23001" });
        await tenantTx(admin, tenantId, async () => {
          await admin.query(
            `DELETE FROM business.lookup_data_values WHERE tenant_id=$1 AND list_id=$2`,
            [tenantId, listId],
          );
          await admin.query(
            `DELETE FROM business.lookup_data_lists WHERE tenant_id=$1 AND id=$2`,
            [tenantId, listId],
          );
        });
      } finally {
        await dropTenantFixtures(admin, [slug, otherSlug]).catch(() => {});
        await runtime.end().catch(() => {});
        await admin.end().catch(() => {});
      }
    },
  );
});
