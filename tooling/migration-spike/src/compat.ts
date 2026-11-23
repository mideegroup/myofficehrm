import { config } from "./config.js";
import { connect, tx } from "./db.js";

/**
 * N/N−1 compat sketch — spec 08 §3 / 14 §3, roadmap §6 "compatibility
 * harness (CI)". The queries below are written against business.users at
 * schema version N−1 — i.e. BEFORE the email_verified_at expand (0003):
 * none of them name the new column. Replaying them after the expand
 * must still succeed — the rolling-deploy window where old code meets
 * new schema is tested, not assumed.
 *
 * This is the CI CHECK SHAPE, not a finished harness: the productized
 * version replays the previous release's repository query surface, not
 * a hand-written set.
 */
export async function compat(): Promise<void> {
  const runtime = await connect(config.runtimeUrl);
  try {
    const tenants = await runtime.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM catalog.tenants
        WHERE deleted_at IS NULL ORDER BY slug LIMIT 1`,
    );
    const tenant = tenants.rows[0];
    if (tenant === undefined) {
      throw new Error("no tenants — run `pnpm spike provision` first");
    }
    console.log(
      `replaying the vN−1 query surface against the expanded schema (tenant=${tenant.slug})…`,
    );
    await tx(runtime, async () => {
      await runtime.query(
        "SELECT set_config('app.current_tenant_id', $1::text, true)",
        [tenant.id],
      );
      // vN−1 insert shape — column list predates email_verified_at.
      await runtime.query(
        `INSERT INTO business.users
           (tenant_id, email, normalized_email, password_hash, display_name, status)
         VALUES ($1, 'compat@example.invalid', 'compat@example.invalid',
                 'spike-not-a-real-hash', 'Compat Probe', 'active')
         ON CONFLICT (tenant_id, normalized_email) DO NOTHING`,
        [tenant.id],
      );
      // vN−1 read shape — projects only pre-expand columns.
      const sel = await runtime.query<{
        email: string;
        status: string;
        last_login_at: string | null;
      }>(
        `SELECT email, status, last_login_at
           FROM business.users ORDER BY email`,
      );
      console.log(
        `  select: ${sel.rows.length} row(s) → ${sel.rows.map((r) => r.email).join(", ")}`,
      );
      // vN−1 update shape.
      const upd = await runtime.query(
        `UPDATE business.users SET last_login_at = now()
          WHERE tenant_id = $1 AND normalized_email = 'compat@example.invalid'`,
        [tenant.id],
      );
      console.log(`  update last_login_at: ${upd.rowCount} row(s)`);
      // Cleanup the probe row so demo data stays stable across re-runs.
      await runtime.query(
        "DELETE FROM business.users WHERE normalized_email = 'compat@example.invalid'",
      );
    });
    console.log(
      "compat: vN−1 query set replayed on the expanded schema — PASS " +
        "(expand-contract held: old code survives new schema)",
    );
  } finally {
    await runtime.end();
  }
}
