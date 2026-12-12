import { SYSTEM_PRINCIPAL_ID } from "@myofficehrm/db-business";

export { SYSTEM_PRINCIPAL_ID } from "@myofficehrm/db-business";

import type { AuthRepository } from "../auth/auth.repository.js";

/**
 * Deterministic principal fixture for DB-gated specs. adr/0009 makes
 * actor columns real composite FKs, so the old test posture — a synthetic
 * `AuthPrincipal` carrying any random uuid — no longer writes: the actor
 * must exist as a tenant principal. Test tenants are throwaway and
 * tenant-scoped, so one constant fixture id is safe across specs.
 */
export const TEST_ACTOR_PRINCIPAL_ID = "00000000-0000-0000-0000-000000000102";
/** A second real principal for stranger/delegate-negative cases — tests
 *  must not reuse the creator's id just to satisfy actor FKs. */
export const TEST_STRANGER_PRINCIPAL_ID =
  "00000000-0000-0000-0000-000000000103";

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
      passwordHash: "spec-fixture-not-a-real-hash",
      displayName: "System Job",
      status: "active",
      createdBy: SYSTEM_PRINCIPAL_ID,
    });
  }
}

export async function seedActorPrincipalFixtures(
  authRepo: AuthRepository,
): Promise<void> {
  await seedSystemPrincipalFixture(authRepo);

  for (const [id, email, displayName] of [
    [TEST_ACTOR_PRINCIPAL_ID, "spec-actor@fixture.invalid", "Spec Actor"],
    [
      TEST_STRANGER_PRINCIPAL_ID,
      "spec-stranger@fixture.invalid",
      "Spec Stranger",
    ],
  ] as const) {
    if ((await authRepo.findUserById(id)) === undefined) {
      await authRepo.createUser({
        id,
        email,
        normalizedEmail: email,
        passwordHash: "spec-fixture-not-a-real-hash",
        displayName,
        status: "active",
        emailVerifiedAt: new Date(0),
        createdBy: SYSTEM_PRINCIPAL_ID,
      });
    }
  }
}
