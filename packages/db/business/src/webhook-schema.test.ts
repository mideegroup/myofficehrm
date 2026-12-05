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

describe("P5-T9 webhook schema", () => {
  envIt(
    "enforces fan-out idempotency, retry vocabulary, RLS, and subscription RESTRICT",
    async () => {
      const slug = `chk-webhook-${randomUUID().slice(0, 8)}`;
      const runtime = await connect(config.runtimeUrl);
      const admin = await connect(config.adminUrl);
      try {
        const fixture = await seedTenantFixture(
          runtime,
          slug,
          "Webhook Schema Check",
        );
        const tenantId = fixture.id;
        let subscriptionId = "";
        let eventId = "";
        await tenantTx(runtime, tenantId, async () => {
          const subscription = await runtime.query<{ id: string }>(
            `INSERT INTO business.webhook_subscriptions
               (tenant_id, url, secret, events, active)
             VALUES ($1, 'https://1.1.1.1/hook', 'dek1.fixture', $2::jsonb, true)
             RETURNING id`,
            [tenantId, JSON.stringify(["leave.approved"])],
          );
          subscriptionId = subscription.rows[0]!.id;
          const event = await runtime.query<{ id: string }>(
            `INSERT INTO business.outbox_events
               (tenant_id, type, payload, occurred_at)
             VALUES ($1, 'leave.approved', '{}'::jsonb, now())
             RETURNING id`,
            [tenantId],
          );
          eventId = event.rows[0]!.id;
          await runtime.query(
            `INSERT INTO business.webhook_deliveries
               (tenant_id, webhook_subscription_id, outbox_event_id)
             VALUES ($1, $2, $3)`,
            [tenantId, subscriptionId, eventId],
          );
          const count = await runtime.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM business.webhook_deliveries
             WHERE tenant_id=$1 AND webhook_subscription_id=$2`,
            [tenantId, subscriptionId],
          );
          expect(count.rows[0]!.count).toBe("1");
        });

        // The fan-out idempotency backstop: a replayed dispatch minting
        // the same pair is a unique violation unless the writer uses the
        // ON CONFLICT path — never a sibling row. This tx rolls back.
        await expect(
          tenantTx(runtime, tenantId, () =>
            runtime.query(
              `INSERT INTO business.webhook_deliveries
                 (tenant_id, webhook_subscription_id, outbox_event_id)
               VALUES ($1, $2, $3)`,
              [tenantId, subscriptionId, eventId],
            ),
          ),
        ).rejects.toMatchObject({ code: "23505" });

        const violate = async (
          sqlText: string,
          values: unknown[],
          code: string,
        ) => {
          await expect(
            tenantTx(runtime, tenantId, () => runtime.query(sqlText, values)),
          ).rejects.toMatchObject({ code });
        };
        await violate(
          `INSERT INTO business.webhook_subscriptions
             (tenant_id, url, secret, events) VALUES ($1, '', 'x', '[]'::jsonb)`,
          [tenantId],
          "23514",
        );
        await violate(
          `INSERT INTO business.webhook_subscriptions
             (tenant_id, url, secret, events) VALUES ($1, 'https://1.1.1.1/h', 'x', '{}'::jsonb)`,
          [tenantId],
          "23514",
        );
        await violate(
          `INSERT INTO business.webhook_deliveries
             (tenant_id, webhook_subscription_id, outbox_event_id, status)
           VALUES ($1, $2, $3, 'retrying')`,
          [tenantId, subscriptionId, eventId],
          "23514",
        );
        await violate(
          `INSERT INTO business.webhook_deliveries
             (tenant_id, webhook_subscription_id, outbox_event_id, attempts)
           VALUES ($1, $2, $3, 11)`,
          [tenantId, subscriptionId, eventId],
          "23514",
        );
        // Delivery history RESTRICTS physical subscription deletion — the
        // §10 zero-reference gate is database-backed even if app logic misses it.
        await violate(
          `DELETE FROM business.webhook_subscriptions WHERE tenant_id=$1 AND id=$2`,
          [tenantId, subscriptionId],
          "23001",
        );

        // RLS: without tenant context the rows are invisible even to app_runtime.
        const outside = await runtime.query(
          `SELECT count(*)::text AS count FROM business.webhook_subscriptions WHERE id=$1`,
          [subscriptionId],
        );
        expect(outside.rows[0]).toMatchObject({ count: "0" });
      } finally {
        await dropTenantFixtures(admin, [slug]).catch(() => {});
        await runtime.end().catch(() => {});
        await admin.end().catch(() => {});
      }
    },
  );
});
