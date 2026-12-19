import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createTenantExecutor,
  users,
  type BusinessTx,
  type TenantExecutor,
} from "@myofficehrm/db-business";

import { getRuntimePool, closeRuntimePools } from "./runtime-pool.js";

/**
 * Production-pool isolation suite (adr/0007 conds 8 + 9 — the piece
 * T1's migrate-CLI `isolation` check cannot prove): every leg runs
 * through the INNER per-cluster construction — `createTenantExecutor(
 * getRuntimePool(BUSINESS_DATABASE_URL))`. After adr/0010 the production
 * provider wraps that executor in the placement router; this suite
 * deliberately isolates the unchanged pool/RLS behavior underneath it,
 * while routing behavior is covered separately. The pool is a real-size
 * `pg.Pool` connecting as `app_runtime` (`NOSUPERUSER NOBYPASSRLS`).
 * Spec 07 §3's connection-reuse attack surface meets spec 08 §4's
 * production-role/pool requirement: superuser or table-owner
 * connections would mask RLS failures, and T2's `max: 1` smoke could
 * not cover concurrent transactions.
 *
 * Sequential AND concurrent `withTenant()` calls interleave on reused
 * pooled connections — each tenant must see only its own rows the
 * whole way through. The suite ends by sweeping EVERY pooled
 * connection for residual `app.current_tenant_id`: a session-level
 * `SET` leak (cond 8's failure mode) turns this suite RED — verified
 * against a deliberately session-scoped executor build (the evidence
 * lives on the P1-T3 card). The clean-connection sweep is the test
 * that keeps guarding that failure mode.
 *
 * DB-gated like the sibling `executor.integration.spec.ts`: needs
 * BUSINESS_DATABASE_URL + MIGRATION_ADMIN_URL against a bootstrapped,
 * migrated database (the CI `integration` stage provides exactly
 * that). Fixtures carry the `chk-pool-` slug prefix and always tear
 * down — the runner's `chk-` discipline.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL && !!process.env.MIGRATION_ADMIN_URL;
const envIt = DB ? it : it.skip;

const SLUG_A = "chk-pool-alpha";
const SLUG_B = "chk-pool-beta";
const USER_A = "member@chk-pool-alpha.invalid";
const USER_B = "member@chk-pool-beta.invalid";

let admin: pg.Client;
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

/** Walk the drizzle cause chain for a pg error code. */
function pgCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null; depth += 1) {
    if (typeof current !== "object") return undefined;
    const code = (current as { code?: string }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

beforeAll(async () => {
  if (!DB) return;
  admin = new pg.Client({ connectionString: process.env.MIGRATION_ADMIN_URL });
  await admin.connect();
  // The production construction verbatim — same calls, same registry,
  // same application_name as the api: pool default size (pg's max: 10)
  // IS the "real-size pool" T2's max: 1 smoke could not produce.
  pool = getRuntimePool(process.env.BUSINESS_DATABASE_URL!);
  executor = createTenantExecutor(pool);
  tenantA = await seedTenant(SLUG_A, "Pool Check A");
  tenantB = await seedTenant(SLUG_B, "Pool Check B");
  await seedUser(tenantA, USER_A);
  await seedUser(tenantB, USER_B);
});

afterAll(async () => {
  if (!DB) return;
  try {
    if (tenantIds.length > 0) {
      // Same teardown discipline as the runner's chk- fixtures:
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
    await closeRuntimePools().catch(() => {});
    await admin.end().catch(() => {});
  }
});

describe("production path precondition (adr/0007 cond 9)", () => {
  envIt(
    "the pooled connections are app_runtime — NOSUPERUSER NOBYPASSRLS",
    async () => {
      const r = await pool.query<{
        user: string;
        super: boolean;
        bypass: boolean;
      }>(
        `SELECT current_user AS "user",
                rolsuper AS super, rolbypassrls AS bypass
           FROM pg_roles WHERE rolname = current_user`,
      );
      expect(r.rows[0]).toEqual({
        user: "app_runtime",
        super: false,
        bypass: false,
      });
    },
  );
});

describe("sequential reuse — alternating tenants on the shared pool", () => {
  envIt(
    "each withTenant() sees only its own rows across reused connections",
    async () => {
      // Six sequential calls alternate tenants: the pool reuses the
      // same physical connections, and context must follow the
      // transaction, not the connection (cond 8).
      for (let i = 0; i < 3; i++) {
        expect(await visibleEmails(tenantA)).toEqual([USER_A]);
        expect(await visibleEmails(tenantB)).toEqual([USER_B]);
      }
    },
  );

  envIt(
    "a checked-out connection reports a clean GUC after every commit",
    async () => {
      await executor.withTenant(tenantA, async (tx) => {
        const inside = await tx.execute<{ v: string | null }>(
          sql`SELECT current_setting('app.current_tenant_id', true) AS v`,
        );
        expect(inside.rows[0]?.v).toBe(tenantA);
      });
      const after = await pool.query<{ v: string | null }>(
        "SELECT current_setting('app.current_tenant_id', true) AS v",
      );
      expect(after.rows[0]?.v ?? "").toBe("");
    },
  );
});

describe("concurrent interleave — the case max: 1 cannot cover", () => {
  envIt(
    "two tenants' transactions overlap mid-flight; each sees only its own rows the whole way through",
    async () => {
      // Rendezvous: A and B hold open transactions on two pooled
      // connections simultaneously. Each asserts its own rowset before
      // AND after the other tenant's tx interleaves — a context smeared
      // across the pool would show up as a foreign row or a wrong GUC.
      let signalA!: () => void;
      let signalB!: () => void;
      const aOpened = new Promise<void>((r) => (signalA = r));
      const bOpened = new Promise<void>((r) => (signalB = r));

      const readOwn = async (tx: BusinessTx) => {
        const guc = await tx.execute<{ v: string | null }>(
          sql`SELECT current_setting('app.current_tenant_id', true) AS v`,
        );
        const rows = await tx
          .select({ tenantId: users.tenantId, email: users.email })
          .from(users);
        return { guc: guc.rows[0]?.v, rows };
      };

      const legA = executor.withTenant(tenantA, async (tx) => {
        signalA();
        await bOpened; // B's tx is now open on another pooled connection
        const first = await readOwn(tx);
        await tx.execute(sql`SELECT pg_sleep(0.05)`); // hold the checkout while B finishes
        const second = await readOwn(tx);
        for (const r of [first, second]) {
          expect(r.guc).toBe(tenantA);
          expect(r.rows).toEqual([{ tenantId: tenantA, email: USER_A }]);
        }
      });
      const legB = executor.withTenant(tenantB, async (tx) => {
        signalB();
        await aOpened;
        const first = await readOwn(tx);
        const second = await readOwn(tx);
        for (const r of [first, second]) {
          expect(r.guc).toBe(tenantB);
          expect(r.rows).toEqual([{ tenantId: tenantB, email: USER_B }]);
        }
      });
      await Promise.all([legA, legB]);
    },
  );

  envIt(
    "a burst larger than the pool max queues onto reused connections — every tenant still sees only its own rows",
    async () => {
      // pool.options.max is pg's default 10 (getRuntimePool takes no
      // size override — the production pool as deployed). Running more
      // concurrent withTenant() calls than connections forces checkouts
      // to be released and re-served mid-burst: the reuse-under-
      // concurrency path the spec demands.
      const max = pool.options.max ?? 10;
      const burst = max + 6;
      await Promise.all(
        Array.from({ length: burst }, (_, i) => {
          const tenantId = i % 2 === 0 ? tenantA : tenantB;
          const expected = i % 2 === 0 ? USER_A : USER_B;
          return executor.withTenant(tenantId, async (tx) => {
            const guc = await tx.execute<{ v: string | null }>(
              sql`SELECT current_setting('app.current_tenant_id', true) AS v`,
            );
            expect(guc.rows[0]?.v).toBe(tenantId);
            const rows = await tx
              .select({ tenantId: users.tenantId, email: users.email })
              .from(users);
            expect(rows).toEqual([{ tenantId, email: expected }]);
            // Hold the checkout briefly so the queue is real.
            await tx.execute(sql`SELECT pg_sleep(0.02)`);
          });
        }),
      );
    },
  );
});

describe("deny matrix through the executor path (spec 07 §3 / 08 §4)", () => {
  envIt(
    "cross-tenant INSERT is rejected by WITH CHECK — not just invisible",
    async () => {
      await expect(
        executor.withTenant(tenantA, async (tx) => {
          const id = randomUUID();
          await tx.insert(users).values({
            id,
            tenantId: tenantB, // mismatched tenant_id under A's context
            platformUserId: randomUUID(),
            email: "cross@chk-pool.invalid",
            normalizedEmail: "cross@chk-pool.invalid",
            displayName: "Cross Tenant",
            status: "active",
          });
        }),
      ).rejects.toThrow();
    },
  );

  envIt(
    "UPDATE moving an own row to another tenant is rejected by WITH CHECK",
    async () => {
      await expect(
        executor.withTenant(tenantA, async (tx) => {
          await tx
            .update(users)
            .set({ tenantId: tenantB })
            .where(eq(users.email, USER_A));
        }),
      ).rejects.toThrow();
    },
  );

  envIt(
    "cross-tenant UPDATE touches ZERO rows; principal DELETE is denied outright (adr/0009)",
    async () => {
      const updated = await executor.withTenant(tenantA, async (tx) => {
        return tx
          .update(users)
          .set({ displayName: "Should Not Land" })
          .where(eq(users.tenantId, tenantB))
          .returning({ id: users.id });
      });
      expect(updated).toEqual([]);
      const deleteError = await executor
        .withTenant(tenantA, async (tx) => {
          return tx
            .delete(users)
            .where(eq(users.tenantId, tenantB))
            .returning({ id: users.id });
        })
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      // Principals are never runtime-deletable — even a correctly
      // scoped DELETE is outside app_runtime's grants, so the cross-
      // tenant attempt fails closed at 42501 before row visibility matters.
      expect(pgCode(deleteError)).toBe("42501");
      // And B's row is still there — nothing was touched.
      expect(await visibleEmails(tenantB)).toEqual([USER_B]);
    },
  );
});

describe("unset context — fail closed (cond 1 + 8)", () => {
  envIt(
    "a bare pooled query with no tenant context sees ZERO rows",
    async () => {
      const r = await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM business.users",
      );
      expect(r.rows[0]?.n).toBe(0);
    },
  );

  envIt(
    "a context-free INSERT on a pooled connection is rejected — RLS is the boundary even outside withTenant()",
    async () => {
      // No executor path exists for "no context" by design — the raw
      // checkout is the thing under test here (a code path that forgets
      // to establish context must fail closed, not write).
      await expect(
        pool.query(
          `INSERT INTO business.users
             (tenant_id, email, normalized_email, password_hash, display_name, status)
           VALUES ($1, 'nocontext@chk-pool.invalid', 'nocontext@chk-pool.invalid',
                   'x', 'No Context', 'active')`,
          [tenantA],
        ),
      ).rejects.toThrow();
    },
  );
});

describe("post-traffic leak sweep — the session-SET detector (cond 8)", () => {
  envIt(
    "EVERY pooled connection reports a clean app.current_tenant_id and sees zero rows",
    async () => {
      // Checks out all `max` clients at once — every physical
      // connection the production pool can hand out gets verified,
      // not just the ones the earlier tests happened to reuse. A
      // session-scoped SET (the cond-8 failure mode this suite was
      // proven red against) leaves `app.current_tenant_id` set on the
      // connection: the GUC check catches the residue, the count
      // catches the visibility it would grant.
      const max = pool.options.max ?? 10;
      const clients = await Promise.all(
        Array.from({ length: max }, () => pool.connect()),
      );
      try {
        expect(clients.length).toBe(max);
        for (const client of clients) {
          const guc = await client.query<{ v: string | null }>(
            "SELECT current_setting('app.current_tenant_id', true) AS v",
          );
          expect(guc.rows[0]?.v ?? "").toBe("");
          const rows = await client.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM business.users",
          );
          expect(rows.rows[0]?.n).toBe(0);
        }
      } finally {
        for (const client of clients) client.release();
      }
    },
  );
});
