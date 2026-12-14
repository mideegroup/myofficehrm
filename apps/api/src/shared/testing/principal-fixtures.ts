import { randomUUID } from "node:crypto";

import {
  linkUserToAccount,
  SYSTEM_PRINCIPAL_ID,
} from "@myofficehrm/db-business";

export { SYSTEM_PRINCIPAL_ID } from "@myofficehrm/db-business";

import type { AuthRepository } from "../auth/auth.repository.js";
import type { TenantExecutor } from "../db/tenant-executor.js";

/**
 * Deterministic principal fixture for DB-gated specs. adr/0009 makes
 * actor columns real composite FKs, so the old test posture — a synthetic
 * `AuthPrincipal` carrying any random uuid — no longer writes: the actor
 * must exist as a tenant principal. Test tenants are throwaway and
 * tenant-scoped, so one constant fixture id is safe across specs.
 *
 * adr/0008: an `active` human principal binds a catalog Account by VALUE
 * reference (no cross-domain FK) and carries no credential — the fixture
 * Account ids below are deterministic value refs; specs that need a real
 * catalog Account (login, select-tenant) mint one through
 * `catalog/accounts` instead.
 */
export const TEST_ACTOR_PRINCIPAL_ID = "00000000-0000-0000-0000-000000000102";
/** A second real principal for stranger/delegate-negative cases — tests
 *  must not reuse the creator's id just to satisfy actor FKs. */
export const TEST_STRANGER_PRINCIPAL_ID =
  "00000000-0000-0000-0000-000000000103";
/** The fixture principals' Account value refs (adr/0008). */
export const TEST_ACTOR_ACCOUNT_ID = "00000000-0000-4000-8000-0000000a0102";
export const TEST_STRANGER_ACCOUNT_ID = "00000000-0000-4000-8000-0000000a0103";

/**
 * Insert the tenant's system-job principal plus the active human fixture
 * principals, idempotently. Call inside `TenantContext.run(tenantId, …)`;
 * `AuthRepository` reads the ambient tenant exactly like product code.
 */
export async function seedSystemPrincipalFixture(
  authRepo: AuthRepository,
): Promise<void> {
  if ((await authRepo.findUserById(SYSTEM_PRINCIPAL_ID)) === undefined) {
    await authRepo.createUser({
      id: SYSTEM_PRINCIPAL_ID,
      userType: "system_job",
      platformUserId: null,
      isVisible: false,
      email: null,
      normalizedEmail: null,
      displayName: "System Job",
      status: "active",
      createdBy: SYSTEM_PRINCIPAL_ID,
    });
  }
}

/**
 * Activate an INVITED principal the way invite acceptance does
 * (adr/0008): bind an Account value ref + `active` in one CAS. Specs
 * whose subject is not the accept flow use this to reach an active
 * precondition (`users_active_account_check` refuses a bare status flip).
 * Call inside `TenantContext.run(tenantId, …)`.
 */
export async function activateInvitedPrincipalFixture(
  executor: TenantExecutor,
  tenantId: string,
  userId: string,
  accountId: string = randomUUID(),
): Promise<void> {
  await executor.withTenant(tenantId, (tx) =>
    linkUserToAccount(tx, userId, accountId),
  );
}

export async function seedActorPrincipalFixtures(
  authRepo: AuthRepository,
): Promise<void> {
  await seedSystemPrincipalFixture(authRepo);

  for (const [id, accountId, email, displayName] of [
    [
      TEST_ACTOR_PRINCIPAL_ID,
      TEST_ACTOR_ACCOUNT_ID,
      "spec-actor@fixture.invalid",
      "Spec Actor",
    ],
    [
      TEST_STRANGER_PRINCIPAL_ID,
      TEST_STRANGER_ACCOUNT_ID,
      "spec-stranger@fixture.invalid",
      "Spec Stranger",
    ],
  ] as const) {
    if ((await authRepo.findUserById(id)) === undefined) {
      await authRepo.createUser({
        id,
        platformUserId: accountId,
        email,
        normalizedEmail: email,
        displayName,
        status: "active",
        createdBy: SYSTEM_PRINCIPAL_ID,
      });
    }
  }
}
