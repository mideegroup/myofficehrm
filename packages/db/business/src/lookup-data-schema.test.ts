import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { normalizeCatalogName } from "./employee-catalog-queries.js";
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
    /* Dense-rank ownership is a service invariant, so the column itself is
     * nullable: inactive/archived rows must be able to carry no position. */
    expect(migration).toContain("position                integer,");
    expect(migration).not.toContain("position                integer NOT NULL");
    expect(migration).toContain(
      "CONSTRAINT lookup_data_values_position_positive_check",
    );
    expect(migration).toContain(
      "ON business.lookup_data_values (tenant_id, list_id, position, label, id)",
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
               SET deleted_at = now(), deleted_by = $3, active = false, position = NULL
             WHERE tenant_id = $1 AND id = $2`,
            [tenantId, valueId, SYSTEM_PRINCIPAL_ID],
          );
        });

        // Rank positivity is a simple database invariant even though the
        // multi-row dense/contiguous rule remains service-owned. The failing
        // insert runs in its own transaction because PostgreSQL aborts all
        // later statements in a transaction after a constraint error.
        await expect(
          tenantTx(runtime, tenantId, () =>
            runtime.query(
              `INSERT INTO business.lookup_data_values
                 (tenant_id, list_id, label, position, created_by)
               VALUES ($1, $2, 'Zero rank', 0, $3)`,
              [tenantId, listId, SYSTEM_PRINCIPAL_ID],
            ),
          ),
        ).rejects.toMatchObject({ code: "23514" });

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

  envIt(
    "matches normalizeCatalogName for ASCII punctuation, Unicode punctuation, and Unicode whitespace",
    async () => {
      const slug = `chk-lookup-parity-${randomUUID().slice(0, 8)}`;
      const runtime = await connect(config.runtimeUrl);
      try {
        const fixture = await seedTenantFixture(
          runtime,
          slug,
          "Lookup Normalization Parity",
        );
        const labels = [
          "Full-time",
          "Full–time",
          "Full—time",
          "“CURLY” ‘QUOTES’",
          "\u65e5\u672c\u8a9e\u3001\u30c6\u30b9\u30c8",
          "\u00a0Alpha\u1680Beta\u2003Gamma\ufeff",
          "Tab\tseparated\r\nvalue",
          "A!B@C#D$E%F^G&H*I(J)K_L-M+N=O[P]Q{R}S\\T;U:'V,W<X.Y/Z?`~",
          /* Every printable non-space ASCII byte: the punctuation class and
           * ASCII lowercasing are exercised together. (The label CHECK and
           * wire DTO both reject untrimmed outer ASCII whitespace.) */
          Array.from({ length: 94 }, (_, index) =>
            String.fromCharCode(33 + index),
          ).join(""),
        ];
        await tenantTx(runtime, fixture.id, async () => {
          for (const [index, label] of labels.entries()) {
            const code = `PARITY_${String(index + 1).padStart(3, "0")}`;
            const list = await runtime.query<{
              id: string;
              code_normalized: string;
            }>(
              `INSERT INTO business.lookup_data_lists
                 (tenant_id, code, name, created_by)
               VALUES ($1, $2, $2, $3)
               RETURNING id, code_normalized`,
              [fixture.id, code, SYSTEM_PRINCIPAL_ID],
            );
            expect(list.rows[0]!.code_normalized).toBe(
              normalizeCatalogName(code),
            );
            const inserted = await runtime.query<{ label_normalized: string }>(
              `INSERT INTO business.lookup_data_values
                 (tenant_id, list_id, label, position, created_by)
               VALUES ($1, $2, $3, $4, $5)
               RETURNING label_normalized`,
              [
                fixture.id,
                list.rows[0]!.id,
                label,
                index + 1,
                SYSTEM_PRINCIPAL_ID,
              ],
            );
            expect(inserted.rows[0]!.label_normalized).toBe(
              normalizeCatalogName(label),
            );
          }
        });
      } finally {
        const admin = await connect(config.adminUrl).catch(() => undefined);
        if (admin !== undefined) {
          await dropTenantFixtures(admin, [slug]).catch(() => {});
          await admin.end().catch(() => {});
        }
        await runtime.end().catch(() => {});
      }
    },
  );
});
