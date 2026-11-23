import { config } from "./config.js";
import { connect, tx } from "./db.js";

/**
 * RLS posture proof — NOT the executor (withTenant() is Phase 1, out of
 * scope). Connects as app_runtime and sets transaction-scoped tenant
 * context exactly the way the executor will:
 * `set_config('app.current_tenant_id', <id>, true)` inside a
 * transaction. Then ASSERTS what each role actually sees on
 * business.users — printed-only output used to let a regression pass
 * CI (Phase-0 review finding); every expectation below is checked and
 * fails the run.
 *
 * Why the superuser comparison exists: a superuser (or BYPASSRLS role,
 * or the table owner without FORCE) sees every row regardless of the
 * GUC — a "test passed" from such a connection proves nothing, which is
 * why adr/0007 condition 9 demands isolation tests through the
 * production runtime role. The admin count is asserted too: it must see
 * exactly the seeded rows, no more, no fewer.
 */
const fail = (msg: string): never => {
  throw new Error(`rls-proof FAIL: ${msg}`);
};

const assertRowSet = (
  seen: { tenant_id: string; email: string }[],
  tenantId: string,
  expectedEmails: string[],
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

export async function rlsProof(): Promise<void> {
  const runtime = await connect(config.runtimeUrl);
  try {
    const tenants = await runtime.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM catalog.tenants
        WHERE deleted_at IS NULL ORDER BY slug`,
    );
    if (tenants.rows.length < 2) {
      throw new Error(
        "need ≥2 provisioned tenants — run `pnpm spike provision <slug> <name>` twice",
      );
    }
    // The provision fixture seeds exactly these two users per tenant.
    const expectedFor = (slug: string) => [
      `admin@${slug}.invalid`,
      `member@${slug}.invalid`,
    ];

    for (const t of tenants.rows.slice(0, 2)) {
      const seen = await tx(runtime, async () => {
        await runtime.query(
          "SELECT set_config('app.current_tenant_id', $1::text, true)",
          [t.id],
        );
        const r = await runtime.query<{ tenant_id: string; email: string }>(
          "SELECT tenant_id, email FROM business.users ORDER BY email",
        );
        return r.rows;
      });
      assertRowSet(
        seen,
        t.id,
        expectedFor(t.slug),
        `app_runtime ctx=${t.slug}`,
      );
      console.log(
        `assert: app_runtime ctx=${t.slug} sees exactly its ${seen.length} row(s) ✓`,
      );
    }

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

  const admin = await connect(config.adminUrl);
  try {
    const r = await admin.query<{ tenant_id: string; email: string }>(
      `SELECT u.tenant_id, u.email FROM business.users u
         ORDER BY u.email`,
    );
    // Admin must see ALL rows: exactly the union of every provisioned
    // tenant's seeded users — not a projection of one tenant's view.
    const tenants = await admin.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM catalog.tenants
        WHERE deleted_at IS NULL ORDER BY slug`,
    );
    const want = tenants.rows
      .flatMap((t) => [`admin@${t.slug}.invalid`, `member@${t.slug}.invalid`])
      .sort();
    const got = r.rows.map((row) => row.email).sort();
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      fail(
        `admin sees ${JSON.stringify(got)} ≠ seeded set ${JSON.stringify(want)}`,
      );
    }
    console.log(
      `assert: superuser sees all ${got.length} row(s) across every tenant — ` +
        `which is why superuser connections are invalid isolation evidence (adr/0007 cond 9) ✓`,
    );
  } finally {
    await admin.end();
  }

  console.log("rls-proof: all isolation assertions pass");
}
