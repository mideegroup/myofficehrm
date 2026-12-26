import type { PlatformTokensData } from "@myofficehrm/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { preferredTenant } from "./preferred-tenant";

const ACTIVE_A = "11111111-1111-4111-8111-111111111111";
const ACTIVE_B = "22222222-2222-4222-8222-222222222222";
const ACTIVE_C = "33333333-3333-4333-8333-333333333333";
const INACTIVE = "44444444-4444-4444-8444-444444444444";
const NON_MEMBER = "55555555-5555-4555-8555-555555555555";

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

/** Each layer answers only for its own key; absent = no hint held. */
function stubHints(hints: { session?: string; local?: string }): void {
  const storage = (ownKey: string, value: string | undefined) => ({
    getItem: (key: string) => (key === ownKey ? (value ?? null) : null),
  });
  vi.stubGlobal("sessionStorage", storage("mohr.tabTenantId", hints.session));
  vi.stubGlobal("localStorage", storage("mohr.lastTenantId", hints.local));
}

/** Three active memberships, one inactive; the pin (server pick) is C. */
const PINNED = tokens({
  autoSelectTenantId: ACTIVE_C,
  defaultTenantId: ACTIVE_C,
  memberships: [
    { tenantId: ACTIVE_A },
    { tenantId: ACTIVE_B },
    { tenantId: ACTIVE_C },
    { tenantId: INACTIVE, status: "disabled" },
  ],
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("preferredTenant — restoration (bootstrap/F5)", () => {
  it.each<[string, { session?: string; local?: string }, string]>([
    ["session hint alone", { session: ACTIVE_A }, ACTIVE_A],
    [
      "session hint over a different valid local hint",
      { session: ACTIVE_A, local: ACTIVE_B },
      ACTIVE_A,
    ],
    ["local hint when the tab holds none", { local: ACTIVE_B }, ACTIVE_B],
    [
      "local hint past an inactive session hint",
      { session: INACTIVE, local: ACTIVE_B },
      ACTIVE_B,
    ],
    [
      "local hint past a non-member session hint",
      { session: NON_MEMBER, local: ACTIVE_B },
      ACTIVE_B,
    ],
    ["the pin when no hint is held", {}, ACTIVE_C],
    [
      "the pin when the session hint is inactive and the local one foreign",
      { session: INACTIVE, local: NON_MEMBER },
      ACTIVE_C,
    ],
    [
      "the pin when the session hint is foreign and the local one inactive",
      { session: NON_MEMBER, local: INACTIVE },
      ACTIVE_C,
    ],
  ])("picks the %s", (_label, hints, expected) => {
    stubHints(hints);
    expect(preferredTenant(PINNED, true)).toBe(expected);
  });

  it("follows the server's sole-membership pick when no hint is held", () => {
    stubHints({});
    const session = tokens({
      autoSelectTenantId: ACTIVE_A,
      memberships: [{ tenantId: ACTIVE_A }],
    });
    expect(preferredTenant(session, true)).toBe(ACTIVE_A);
  });

  it("is null (the picker) when neither a hint nor the server picks", () => {
    stubHints({});
    const session = tokens({
      memberships: [{ tenantId: ACTIVE_A }, { tenantId: ACTIVE_B }],
    });
    expect(preferredTenant(session, true)).toBeNull();
  });

  it.each([
    ["absent", undefined],
    [
      "throwing",
      {
        getItem: () => {
          throw new Error("storage disabled");
        },
      },
    ],
  ])("treats %s storage as holding no hint", (_label, storage) => {
    vi.stubGlobal("sessionStorage", storage);
    vi.stubGlobal("localStorage", storage);
    expect(preferredTenant(PINNED, true)).toBe(ACTIVE_C);
  });
});

describe("preferredTenant — fresh sign-in", () => {
  it("ignores both hints even when valid — the pin governs", () => {
    stubHints({ session: ACTIVE_A, local: ACTIVE_B });
    expect(preferredTenant(PINNED, false)).toBe(ACTIVE_C);
  });

  it("is null (the picker) when the server picks nothing, valid hints or not", () => {
    stubHints({ session: ACTIVE_A, local: ACTIVE_A });
    const session = tokens({
      memberships: [{ tenantId: ACTIVE_A }, { tenantId: ACTIVE_B }],
    });
    expect(preferredTenant(session, false)).toBeNull();
  });
});
