import type { PlatformTokensData } from "@myofficehrm/contracts";

import { lastTenantHint } from "../../services/api";

/**
 * Which tenant to enter without asking.
 *
 * Fresh sign-in/MFA verify follows the server's `autoSelectTenantId` exactly
 * (fixed deployment → valid default preference → one active membership). On
 * bootstrap/F5 in the same browser a validated localStorage hint is stronger:
 * it names the tenant the user last actually entered, so it wins before the
 * server ordering. The hint is valid only while it names an active membership
 * in the server-filtered list — validation is a UX filter, never
 * authorization (select-tenant re-verifies every entry).
 */
export function preferredTenant(
  tokens: PlatformTokensData,
  restoreSelection: boolean,
): string | null {
  if (restoreSelection) {
    const hint = lastTenantHint();
    if (
      hint !== undefined &&
      tokens.memberships.some(
        (m) => m.tenantId === hint && m.status === "active",
      )
    ) {
      return hint;
    }
  }
  return tokens.autoSelectTenantId;
}
