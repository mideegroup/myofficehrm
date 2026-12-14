import {
  connectErasure,
  deleteAccountFixtures,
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

/**
 * Owner-tier teardown of fixture catalog Accounts (adr/0008) — every
 * account-owned row in RESTRICT-safe order, then the Account. Runtime
 * cannot do this: `account_auth_events`/`account_password_history` are
 * append-only for app_runtime. Delete tenant rows first (the principal
 * link is a value ref, so order between the two is free).
 */
export async function deleteAccountFixtureRows(
  accountIds: readonly string[],
): Promise<void> {
  if (accountIds.length === 0) return;
  const client = await connectErasure(resolveErasureDsn());
  try {
    await deleteAccountFixtures(client, [...accountIds]);
  } finally {
    await client.end();
  }
}

/** Whether the owner-tier fixture-teardown connection is configured. */
export function hasOwnerFixtureDatabase(): boolean {
  return process.env.MIGRATION_DATABASE_URL !== undefined;
}
