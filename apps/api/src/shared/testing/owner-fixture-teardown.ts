import {
  connectErasure,
  deleteBusinessRowsForTenants,
  resolveErasureDsn,
} from "@myofficehrm/db-business";

/**
 * Owner-tier fixture teardown for DB-gated specs. Runtime principals
 * are deliberately undeletable through `AuthRepository`; specs that
 * create rows under throwaway tenant ids therefore clean the whole
 * tenant slice through the migration-role seam, in the erasure
 * manifest's FK-safe order. This helper is test infrastructure only —
 * no product service imports it.
 */
export async function deleteTenantFixtureRows(
  tenantIds: readonly string[],
): Promise<void> {
  if (tenantIds.length === 0) return;
  const client = await connectErasure(resolveErasureDsn());
  try {
    await deleteBusinessRowsForTenants(client, [...tenantIds]);
  } finally {
    await client.end();
  }
}

/** Whether the owner-tier fixture-teardown connection is configured. */
export function hasOwnerFixtureDatabase(): boolean {
  return process.env.MIGRATION_DATABASE_URL !== undefined;
}
