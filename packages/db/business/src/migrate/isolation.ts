import type pg from "pg";

import { config } from "./config.js";
import { connect, tx } from "./db.js";
import {
  FIXTURE_SLUG_PREFIX,
  type TenantFixture,
  dropTenantFixtures,
  seedTenantFixture,
} from "./fixtures.js";

/**
 * RLS isolation check — every expectation is ASSERTED (the print-only
 * version was a Phase-0 review finding). Connects as app_runtime and
 * sets transaction-scoped tenant context exactly the way the
 * `withTenant()` executor will: `set_config('app.current_tenant_id',
 * <id>, true)` inside a transaction. Runs through the production
 * runtime role deliberately — adr/0007 condition 9: superuser/owner
 * connections mask RLS failures.
 *
 * Asserts:
 *   - per-tenant visibility: each context sees exactly its own rows
 *   - write check: an INSERT whose tenant_id mismatches the context is
 *     REJECTED (WITH CHECK), not just invisible
 *   - unset GUC → zero rows (fail-closed)
 *   - app_migration (owner under FORCE, no context) → zero rows
 *   - admin sees every fixture row — the reason superuser connections
 *     are invalid isolation evidence (cond 9)
 *
 * The check seeds + tears down its own `chk-` fixture tenants — teardown
 * always runs, pass or fail.
 */
const fail = (msg: string): never => {
  throw new Error(`isolation FAIL: ${msg}`);
};

const assertRowSet = (
  seen: { tenant_id: string; email: string | null }[],
  tenantId: string,
  expectedEmails: (string | null)[],
  who: string,
): void => {
  const wrongTenant = seen.filter((r) => r.tenant_id !== tenantId);
  if (wrongTenant.length > 0) {
    fail(
      `${who}: saw ${wrongTenant.length} row(s) from another tenant ` +
        `(${wrongTenant.map((r) => r.email).join(", ")}) — isolation broken`,
    );
  }
  const got = seen.map((r) => r.email).sort();
  const want = [...expectedEmails].sort();
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    fail(`${who}: emails ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`);
  }
};

async function runtimeLegs(a: TenantFixture, b: TenantFixture): Promise<void> {
  const runtime = await connect(config.runtimeUrl);
  try {
    for (const t of [a, b]) {
      const seen = await tx(runtime, async () => {
        await runtime.query(
          "SELECT set_config('app.current_tenant_id', $1::text, true)",
          [t.id],
        );
        const r = await runtime.query<{
          tenant_id: string;
          email: string | null;
        }>("SELECT tenant_id, email FROM business.users ORDER BY email");
        return r.rows;
      });
      assertRowSet(seen, t.id, t.emails, `app_runtime ctx=${t.slug}`);
      console.log(
        `assert: app_runtime ctx=${t.slug} sees exactly its ${seen.length} row(s) ✓`,
      );
    }

    // Write check: tenant_id ≠ context must be REJECTED by WITH CHECK —
    // RLS is a write boundary, not just a read filter.
    const rejected = await tx(runtime, async () => {
      await runtime.query(
        "SELECT set_config('app.current_tenant_id', $1::text, true)",
        [a.id],
      );
      try {
        await runtime.query(
          `INSERT INTO business.users
             (tenant_id, email, normalized_email, password_hash, display_name, status)
           VALUES ($1, 'cross@tenant.invalid', 'cross@tenant.invalid',
                   'x', 'Cross Tenant', 'active')`,
          [b.id],
        );
        return false;
      } catch {
        return true;
      }
    });
    if (!rejected) {
      fail(
        `app_runtime ctx=${a.slug} inserted a ${b.slug} row — WITH CHECK ` +
          `did not fire (write-side isolation broken)`,
      );
    }
    console.log(
      "assert: app_runtime cross-tenant INSERT rejected by WITH CHECK ✓",
    );

    const none = await tx(runtime, async () => {
      const r = await runtime.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM business.users",
      );
      return r.rows[0]?.n ?? -1;
    });
    if (none !== 0) {
      fail(`app_runtime with NO tenant context saw ${none} row(s) — fail-open`);
    }
    console.log(
      "assert: app_runtime with NO tenant context sees 0 rows (fail-closed) ✓",
    );
  } finally {
    await runtime.end();
  }
}

async function ownerSeesZero(): Promise<void> {
  const migration = await connect(config.migrationUrl);
  try {
    const n = await tx(migration, async () => {
      const r = await migration.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM business.users",
      );
      return r.rows[0]?.n ?? -1;
    });
    if (n !== 0) {
      fail(
        `app_migration (table owner under FORCE, no context) saw ${n} row(s) — ` +
          `the owner must not be exempt; backfills iterate tenant context`,
      );
    }
    console.log(
      "assert: app_migration (owner, FORCE, no context) sees 0 rows ✓",
    );
  } finally {
    await migration.end();
  }
}

async function adminLegsAndTeardown(
  fixtures: TenantFixture[],
  slugs: string[],
): Promise<void> {
  const admin: pg.Client = await connect(config.adminUrl);
  try {
    if (fixtures.length > 0) {
      const r = await admin.query<{ tenant_id: string; email: string | null }>(
        `SELECT u.tenant_id, u.email FROM business.users u
          WHERE u.tenant_id = ANY($1)
          ORDER BY u.email`,
        [fixtures.map((f) => f.id)],
      );
      const want = fixtures.flatMap((f) => f.emails).sort();
      const got = r.rows.map((row) => row.email).sort();
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        fail(
          `admin sees ${JSON.stringify(got)} ≠ fixture set ${JSON.stringify(want)}`,
        );
      }
      console.log(
        `assert: superuser sees all ${got.length} fixture row(s) across both tenants — ` +
          `which is why superuser connections are invalid isolation evidence (adr/0007 cond 9) ✓`,
      );
    }
  } finally {
    try {
      await dropTenantFixtures(admin, slugs);
      console.log("teardown: chk- fixture tenants removed");
    } finally {
      await admin.end();
    }
  }
}

export async function isolation(): Promise<void> {
  const slugs = [`${FIXTURE_SLUG_PREFIX}alpha`, `${FIXTURE_SLUG_PREFIX}beta`];
  const fixtures: TenantFixture[] = [];
  try {
    const runtime = await connect(config.runtimeUrl);
    try {
      fixtures.push(
        await seedTenantFixture(runtime, slugs[0]!, "Check Fixture A"),
        await seedTenantFixture(runtime, slugs[1]!, "Check Fixture B"),
      );
    } finally {
      await runtime.end();
    }
    await runtimeLegs(fixtures[0]!, fixtures[1]!);
    await ownerSeesZero();
    await adminLegsAndTeardown(fixtures, slugs);
  } finally {
    // Assertions that threw above still owe teardown — drop by slug.
    const admin = await connect(config.adminUrl);
    try {
      await dropTenantFixtures(admin, slugs);
    } finally {
      await admin.end();
    }
  }
  console.log("isolation: all assertions pass");
}
