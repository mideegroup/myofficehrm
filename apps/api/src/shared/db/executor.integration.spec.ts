import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createTenantExecutor,
  users,
  type TenantExecutor,
} from "@myofficehrm/db-business";
import type { TenantId } from "@myofficehrm/types";

import { TenantContext } from "../tenancy/tenant-context.js";
import { TenantProbeRepository } from "../tenancy/tenant-probe.repository.js";
import { BusinessPoolRegistry } from "./business-pool-registry.js";
import { RoutingTenantExecutor } from "./routing-tenant-executor.js";
import { TenantDbResolver } from "./tenant-db-resolver.js";

/**
 * Executor-layer abuse/leak cases (spec 07 §3, spec 08 §4 — the
 * tenant-resolution/executor surface): wrong-context, stale context on
 * reused pooled connections, cross-tenant write rejection, rollback,
 * and the job re-establish path. Runs through `createTenantExecutor`
 * over a REAL `pg.Pool` connecting as `app_runtime` — after adr/0010 this
 * is deliberately the INNER per-cluster executor, not the full routing
 * executor; it isolates the unchanged transaction-scoped RLS path while
 * the routing/fail-closed seam is covered by the sibling unit specs.
 * The production role matters: superuser connections would mask RLS
 * failures (adr/0007 cond 9).
 *
 * DB-gated like the migration runner's checks (`checks.test.ts`): needs
 * BUSINESS_DATABASE_URL + MIGRATION_ADMIN_URL against a bootstrapped,
 * migrated database (the CI `integration` stage provides exactly that).
 * Without the env every test skips. Fixtures carry the `chk-exec-` slug
 * prefix and always tear down — mirroring the runner's `chk-` discipline.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL && !!process.env.MIGRATION_ADMIN_URL;
const envIt = DB ? it : it.skip;

const SLUG_A = "chk-exec-alpha";
const SLUG_B = "chk-exec-beta";
const USER_A = "member@chk-exec-alpha.invalid";
const USER_B = "member@chk-exec-beta.invalid";

let admin: pg.Client;
// max: 1 — every assertion below runs on the SAME pooled connection, so a
// leaked tenant context cannot hide behind a fresh checkout.
let pool: pg.Pool;
let executor: TenantExecutor;
let tenantA: string;
let tenantB: string;
const tenantIds: string[] = [];

async function seedTenant(slug: string, name: string): Promise<string> {
  const existing = await admin.query<{ id: string }>(
    `SELECT id FROM catalog.tenants WHERE slug = $1 AND deleted_at IS NULL`,
    [slug],
  );
  const id =
    existing.rows[0]?.id ??
    (
      await admin.query<{ id: string }>(
        `INSERT INTO catalog.tenants (slug, name, status, region, plan_code)
         VALUES ($1, $2, 'active', 'dev', 'free') RETURNING id`,
        [slug, name],
      )
    ).rows[0]?.id;
  if (id === undefined) throw new Error("tenants insert returned no id");
  tenantIds.push(id);
  return id;
}

async function seedUser(tenantId: string, email: string): Promise<void> {
  await executor.withTenant(tenantId, async (tx) => {
    const id = randomUUID();
    await tx.insert(users).values({
      id,
      tenantId,
      platformUserId: randomUUID(),
      email,
      normalizedEmail: email,
      displayName: "Check User",
      status: "active",
    });
  });
}

async function visibleEmails(tenantId: string): Promise<string[]> {
  return executor.withTenant(tenantId, async (tx) => {
    const rows = await tx
      .select({ email: users.email })
      .from(users)
      .orderBy(users.email);
    return rows
      .map((r) => r.email)
      .filter((email): email is string => email !== null);
  });
}

beforeAll(async () => {
  if (!DB) return;
  admin = new pg.Client({ connectionString: process.env.MIGRATION_ADMIN_URL });
  await admin.connect();
  pool = new pg.Pool({
    connectionString: process.env.BUSINESS_DATABASE_URL,
    max: 1,
    application_name: "executor-integration-spec",
  });
  executor = createTenantExecutor(pool);
  tenantA = await seedTenant(SLUG_A, "Executor Check A");
  tenantB = await seedTenant(SLUG_B, "Executor Check B");
  await seedUser(tenantA, USER_A);
  await seedUser(tenantB, USER_B);
});

afterAll(async () => {
  if (!DB) return;
  try {
    if (tenantIds.length > 0) {
      // Same teardown discipline as the migration runner's chk- fixtures:
      // business rows first (no cross-schema FK), then catalog tenants.
      await admin.query(
        `DELETE FROM business.users WHERE tenant_id = ANY($1)`,
        [tenantIds],
      );
      await admin.query(`DELETE FROM catalog.tenants WHERE id = ANY($1)`, [
        tenantIds,
      ]);
    }
  } finally {
    await pool.end().catch(() => {});
    await admin.end().catch(() => {});
  }
});

describe("withTenant — wrong-context isolation (spec 07 §3)", () => {
  envIt("tenant A context sees only tenant A rows; B sees only B", async () => {
    expect(await visibleEmails(tenantA)).toEqual([USER_A]);
    expect(await visibleEmails(tenantB)).toEqual([USER_B]);
  });

  envIt(
    "cross-tenant write is REJECTED by WITH CHECK, not just invisible",
    async () => {
      await expect(
        executor.withTenant(tenantA, async (tx) => {
          const id = randomUUID();
          await tx.insert(users).values({
            id,
            tenantId: tenantB, // mismatched tenant_id under A's context
            platformUserId: randomUUID(),
            email: "cross@chk-exec.invalid",
            normalizedEmail: "cross@chk-exec.invalid",
            displayName: "Cross Tenant",
            status: "active",
          });
        }),
      ).rejects.toThrow();
    },
  );

  envIt(
    "a thrown fn rolls the transaction back (insert-then-throw is absent)",
    async () => {
      const email = "rollback@chk-exec-alpha.invalid";
      await expect(
        executor.withTenant(tenantA, async (tx) => {
          const id = randomUUID();
          await tx.insert(users).values({
            id,
            tenantId: tenantA,
            platformUserId: randomUUID(),
            email,
            normalizedEmail: email,
            displayName: "Rollback",
            status: "active",
          });
          throw new Error("force rollback");
        }),
      ).rejects.toThrow("force rollback");
      expect(await visibleEmails(tenantA)).toEqual([USER_A]);
    },
  );
});

describe("withTenant — context-leak smoke on a reused pooled connection", () => {
  envIt(
    "after commit the SAME connection reports a clean app.current_tenant_id GUC (SET LOCAL is transaction-scoped — never session SET, cond 8)",
    async () => {
      await executor.withTenant(tenantA, async (tx) => {
        const inside = await tx.execute<{ v: string | null }>(
          sql`SELECT current_setting('app.current_tenant_id', true) AS v`,
        );
        expect(inside.rows[0]?.v).toBe(tenantA); // context exists inside
      });
      const after = await pool.query<{ v: string | null }>(
        "SELECT current_setting('app.current_tenant_id', true) AS v",
      );
      expect(after.rows[0]?.v ?? "").toBe("");
    },
  );

  envIt(
    "unset context on the reused connection sees ZERO tenant rows (fail closed)",
    async () => {
      const r = await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM business.users",
      );
      expect(r.rows[0]?.n).toBe(0);
    },
  );

  envIt(
    "tenant B on the same connection afterwards sees only B — no A residue",
    async () => {
      expect(await visibleEmails(tenantA)).toEqual([USER_A]);
      expect(await visibleEmails(tenantB)).toEqual([USER_B]);
    },
  );
});

describe("full routing executor (adr/0010)", () => {
  envIt(
    "default/shared placement reaches the unchanged transaction-scoped RLS path through directory fallback",
    async () => {
      const context = new TenantContext();
      const resolver = new TenantDbResolver(context, {
        findTenantById: async () => ({
          id: tenantA as TenantId,
          slug: SLUG_A,
          name: "Executor Check A",
          status: "active",
          isolationTier: "shared",
          dbClusterKey: "default",
        }),
        findTenantBySlug: async () => undefined,
        listActiveTenants: async () => [],
      });
      const registry = new BusinessPoolRegistry(
        process.env.BUSINESS_DATABASE_URL!,
        {},
        { poolForUrl: () => pool },
      );
      const routing = new RoutingTenantExecutor(resolver, registry);

      const count = await context.run(
        { tenantId: tenantA as TenantId, source: "job" },
        () =>
          routing.withTenant(tenantA, async (tx) => {
            const rows = await tx.select({ id: users.id }).from(users);
            return rows.length;
          }),
      );

      expect(count).toBe(1);
    },
  );
});

describe("job-facing re-establish path (adr/0007 cond 11)", () => {
  envIt(
    "a job carrying tenant_id re-establishes context and reads its own rows",
    async () => {
      const context = new TenantContext();
      const probe = new TenantProbeRepository(executor, context);
      // No request — the job payload's tenant_id is the context source.
      const seen = await context.run(
        { tenantId: tenantB as TenantId, slug: SLUG_B, source: "job" },
        () => probe.countVisibleUsers(),
      );
      expect(seen).toBe(1);
      expect(context.get()).toBeUndefined(); // scope ended with run()
    },
  );

  envIt("the probe fails closed outside any context", () => {
    const context = new TenantContext();
    const probe = new TenantProbeRepository(executor, context);
    expect(() => probe.countVisibleUsers()).toThrow(/no tenant context/);
  });
});
