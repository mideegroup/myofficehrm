import { config } from "./config.js";
import { connect, tx } from "./db.js";

/**
 * Provisioning proof — spec 03 §2/§11: `INSERT tenants` + tenant-scoped
 * seed in ONE transaction. Never CREATE DATABASE (adr/0007).
 *
 * Runs as app_runtime: the catalog INSERT uses the platform-executor
 * grant set; the business seed must satisfy RLS WITH CHECK, so tenant
 * context is set inside the transaction — the same shape the Phase-1
 * ProvisioningJob rides. External side effects (IdentityStub write,
 * welcome flow) are NOT in this transaction — they are ProvisioningJob
 * retry steps (spec 03 §2).
 *
 * Idempotent: a second run for the same slug is a no-op — the tenant
 * insert + seed are one transaction, so a partial provision can never
 * exist to clean up.
 */
export async function provision(slug: string, name: string): Promise<void> {
  const client = await connect(config.runtimeUrl);
  try {
    const result = await tx(client, async () => {
      const existing = await client.query<{ id: string }>(
        "SELECT id FROM catalog.tenants WHERE slug = $1 AND deleted_at IS NULL",
        [slug],
      );
      const existingId = existing.rows[0]?.id;
      if (existingId !== undefined) {
        return { id: existingId, created: false };
      }
      const t = await client.query<{ id: string }>(
        `INSERT INTO catalog.tenants (slug, name, status, region, plan_code)
         VALUES ($1, $2, 'active', 'dev', 'free')
         RETURNING id`,
        [slug, name],
      );
      const tenantId = t.rows[0]?.id;
      if (tenantId === undefined) {
        throw new Error("tenants insert returned no id");
      }
      // Tenant context BEFORE any business-schema write — the WITH CHECK
      // on business.users rejects rows that don't match the context.
      await client.query(
        "SELECT set_config('app.current_tenant_id', $1::text, true)",
        [tenantId],
      );
      for (const [email, display] of [
        [`admin@${slug}.invalid`, "Tenant Admin"],
        [`member@${slug}.invalid`, "Tenant Member"],
      ]) {
        await client.query(
          `INSERT INTO business.users
             (tenant_id, email, normalized_email, password_hash, display_name, status)
           VALUES ($1, $2, lower($2), 'spike-not-a-real-hash', $3, 'active')`,
          [tenantId, email, display],
        );
      }
      return { id: tenantId, created: true };
    });
    console.log(
      result.created
        ? `provisioned '${slug}': tenant ${result.id} + 2 seeded users — one transaction`
        : `tenant '${slug}' already provisioned (${result.id}) — idempotent no-op`,
    );
  } finally {
    await client.end();
  }
}
