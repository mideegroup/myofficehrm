import type { PlatformTokensData } from "@myofficehrm/contracts";

import { lastTenantHint, tabTenantHint } from "../../services/api";

/**
 * Which tenant to enter without asking (adr/0008, amendment 2026-12-26).
 *
 * Fresh credential sign-in (`restoreSelection: false`) follows the
 * server's `autoSelectTenantId` exactly — fixed deployment → valid pin →
 * sole active membership — and ignores both browser hints. This is the
 * only moment the default-tenant pin governs.
 *
 * Bootstrap/F5 (`restoreSelection: true`) restores, it does not sign in:
 *   1. `sessionStorage` — this tab's own tenant;
 *   2. `localStorage` — the tenant most recently entered or restored in
 *      any tab, reached only when this tab holds no valid hint;
 *   3. the server ordering above;
 *   4. null — the picker.
 *
 * A hint counts only while it names an active membership in the
 * server-filtered list; an invalid one is skipped, never deleted or
 * repaired. That check is a UX filter, never authorization —
 * select-tenant re-verifies every entry.
 */
export function preferredTenant(
  tokens: PlatformTokensData,
  restoreSelection: boolean,
): string | null {
  const restored = restoreSelection
    ? [tabTenantHint(), lastTenantHint()].find((hint) =>
        tokens.memberships.some(
          (m) => m.tenantId === hint && m.status === "active",
        ),
      )
    : undefined;
  return restored ?? tokens.autoSelectTenantId;
}
