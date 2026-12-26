import type { PlatformTokensData } from "@myofficehrm/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { preferredTenant } from "./preferred-tenant";

const ACTIVE_A = "11111111-1111-4111-8111-111111111111";
const ACTIVE_B = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";

function tokens(input: {
  autoSelectTenantId?: string | null;
  defaultTenantId?: string | null;
  memberships?: { tenantId: string; status?: string }[];
}): PlatformTokensData {
  return {
    accessToken: "access",
    accessTokenExpiresIn: 900,
    csrfToken: "csrf",
    account: {
      id: "account-1",
      email: "person@example.test",
      emailVerified: true,
      recoveryEmail: null,
      recoveryEmailVerified: false,
      pendingRecoveryEmail: null,
      pendingPrimaryEmail: null,
      displayName: "Person",
      status: "active",
      mfaEnabled: false,
    },
    memberships: (input.memberships ?? []).map((m) => ({
      tenantId: m.tenantId,
      slug: m.tenantId,
      name: m.tenantId,
      status: m.status ?? "active",
      lastAccessedAt: null,
    })),
    defaultTenantId: input.defaultTenantId ?? null,
    autoSelectTenantId: input.autoSelectTenantId ?? null,
  };
}

function stubHint(value: string | null): void {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => (key === "mohr.lastTenantId" ? value : null),
    setItem: () => undefined,
    removeItem: () => undefined,
    clear: () => undefined,
    key: () => null,
    get length() {
      return value === null ? 0 : 1;
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("preferredTenant", () => {
  it("lets a valid browser hint beat server auto-select on bootstrap/F5", () => {
    stubHint(ACTIVE_A);
    const session = tokens({
      autoSelectTenantId: ACTIVE_B,
      defaultTenantId: ACTIVE_B,
      memberships: [{ tenantId: ACTIVE_A }, { tenantId: ACTIVE_B }],
    });

    expect(preferredTenant(session, true)).toBe(ACTIVE_A);
  });

  it("restores a valid browser hint on bootstrap/F5 when server auto-select does not apply", () => {
    stubHint(ACTIVE_A);
    const session = tokens({
      memberships: [{ tenantId: ACTIVE_A }, { tenantId: ACTIVE_B }],
    });

    expect(preferredTenant(session, true)).toBe(ACTIVE_A);
  });

  it("lets server auto-select win over the browser hint on a fresh sign-in", () => {
    stubHint(ACTIVE_A);
    const session = tokens({
      autoSelectTenantId: ACTIVE_B,
      defaultTenantId: ACTIVE_B,
      memberships: [{ tenantId: ACTIVE_A }, { tenantId: ACTIVE_B }],
    });

    expect(preferredTenant(session, false)).toBe(ACTIVE_B);
  });

  it("falls back to server auto-select when the restore hint is unknown or inactive", () => {
    const session = tokens({
      autoSelectTenantId: ACTIVE_B,
      memberships: [
        { tenantId: ACTIVE_A, status: "disabled" },
        { tenantId: ACTIVE_B },
      ],
    });

    for (const hint of [ACTIVE_A, OTHER]) {
      stubHint(hint);
      expect(preferredTenant(session, true)).toBe(ACTIVE_B);
    }
  });

  it("is null when neither server auto-select nor a valid restore hint applies", () => {
    stubHint(null);
    const session = tokens({
      memberships: [{ tenantId: ACTIVE_A }, { tenantId: ACTIVE_B }],
    });

    expect(preferredTenant(session, true)).toBeNull();
    expect(preferredTenant(session, false)).toBeNull();
  });
});
