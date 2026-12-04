import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { config } from "./migrate/config.js";
import { connect, tx } from "./migrate/db.js";
import { dropTenantFixtures, seedTenantFixture } from "./migrate/fixtures.js";

const DB =
  !!process.env.MIGRATION_DATABASE_URL &&
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.MIGRATION_ADMIN_URL;
const envIt = DB ? it : it.skip;

const payload = JSON.stringify({
  columns: [{ key: "employeeNumber", label: "Employee #" }],
  outputFormats: ["table"],
});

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

describe("P5-T6 report definition schema", () => {
  envIt(
    "enforces revision and lifecycle invariants under app_runtime",
    async () => {
      const slug = `chk-report-${randomUUID().slice(0, 8)}`;
      const runtime = await connect(config.runtimeUrl);
      const admin = await connect(config.adminUrl);
      try {
        const fixture = await seedTenantFixture(
          runtime,
          slug,
          "Report Schema Check",
        );
        const tenantId = fixture.id;
        const insert = (version: number, status: string, key = "headcount") =>
          runtime.query(
            `INSERT INTO business.report_definitions
             (tenant_id, key, version, schema_version, status, name, data_source, definition)
           VALUES ($1, $2, $3, 1, $4, 'Headcount', 'employee', $5::jsonb)`,
            [tenantId, key, version, status, payload],
          );
        await tenantTx(runtime, tenantId, async () => {
          await insert(1, "published");
          await insert(2, "draft");
          const shape = await runtime.query<{
            keyNormalized: string;
            sourceIndex: string | null;
          }>(
            `SELECT key_normalized AS "keyNormalized",
                  (SELECT indexname FROM pg_indexes
                    WHERE schemaname='business' AND tablename='report_definitions'
                      AND indexname='report_definitions_tenant_data_source_idx') AS "sourceIndex"
             FROM business.report_definitions
            WHERE tenant_id=$1 AND key='headcount' AND version=1`,
            [tenantId],
          );
          expect(shape.rows[0]).toMatchObject({
            keyNormalized: "headcount",
            sourceIndex: "report_definitions_tenant_data_source_idx",
          });
        });
        const violate = async (
          version: number,
          status: string,
          code: string,
        ) => {
          await expect(
            tenantTx(runtime, tenantId, () => insert(version, status)),
          ).rejects.toMatchObject({ code });
        };
        await violate(1, "superseded", "23505"); // version uniqueness
        await violate(3, "draft", "23505"); // one open draft per key
        await violate(4, "published", "23505"); // one published per key
        await violate(5, "retired", "23514"); // status vocabulary
        await expect(
          tenantTx(runtime, tenantId, () => insert(1, "draft", "BadKey")),
        ).rejects.toMatchObject({ code: "23514" });
      } finally {
        await dropTenantFixtures(admin, [slug]).catch(() => {});
        await runtime.end().catch(() => {});
        await admin.end().catch(() => {});
      }
    },
  );
});
