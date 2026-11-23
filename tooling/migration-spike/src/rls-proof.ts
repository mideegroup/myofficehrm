import { config } from "./config.js";
import { connect, tx } from "./db.js";

/**
 * RLS posture proof — NOT the executor (withTenant() is Phase 1, out of
 * scope). Connects as app_runtime and sets transaction-scoped tenant
 * context exactly the way the executor will:
 * `set_config('app.current_tenant_id', <id>, true)` inside a
 * transaction. Then shows what each role actually sees on
 * business.users.
 *
 * Why the superuser comparison exists: a superuser (or BYPASSRLS role,
 * or the table owner without FORCE) sees every row regardless of the
 * GUC — a "test passed" from such a connection proves nothing, which is
 * why adr/0007 condition 9 demands isolation tests through the
 * production runtime role.
 */
export async function rlsProof(): Promise<void> {
  const runtime = await connect(config.runtimeUrl);
  try {
    const tenants = await runtime.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM catalog.tenants
        WHERE deleted_at IS NULL ORDER BY slug`,
    );
    const [t1, t2] = tenants.rows;
    if (t1 === undefined || t2 === undefined) {
      throw new Error(
        "need ≥2 provisioned tenants — run `pnpm spike provision <slug> <name>` twice",
      );
    }

    for (const t of [t1, t2]) {
      const seen = await tx(runtime, async () => {
        await runtime.query(
          "SELECT set_config('app.current_tenant_id', $1::text, true)",
          [t.id],
        );
        const r = await runtime.query<{ email: string }>(
          "SELECT email FROM business.users ORDER BY email",
        );
        return r.rows.map((row) => row.email);
      });
      console.log(
        `app_runtime, context=${t.slug}: sees ${seen.length} user(s) → ${seen.join(", ")}`,
      );
    }

    const none = await tx(runtime, async () => {
      const r = await runtime.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM business.users",
      );
      return r.rows[0]?.n ?? -1;
    });
    console.log(
      `app_runtime, NO tenant context: sees ${none} user(s) — fail-closed when the GUC is unset`,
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
    console.log(
      `app_migration (table owner, FORCE applies, no context): sees ${n} — ` +
        `the owner isn't exempt; that's why backfills iterate tenant context`,
    );
  } finally {
    await migration.end();
  }

  const admin = await connect(config.adminUrl);
  try {
    const r = await admin.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM business.users",
    );
    console.log(
      `postgres SUPERUSER: sees ${r.rows[0]?.n} user(s) — bypasses RLS ` +
        `unconditionally, so superuser test connections are invalid evidence (adr/0007 cond 9)`,
    );
  } finally {
    await admin.end();
  }
}
