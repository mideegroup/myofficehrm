// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";

import { authApi } from "../../services/auth";
import { useAuth, type AuthContextValue, type EntryGate } from "./auth-context";
import { TenantPickerPage } from "./tenant-picker-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("./auth-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./auth-context")>();
  return {
    ...actual,
    useAuth: vi.fn(),
  };
});

vi.mock("../../services/auth", () => ({
  authApi: {
    refreshSession: vi.fn(),
    login: vi.fn(),
    verifyMfa: vi.fn(),
    selectTenant: vi.fn(),
    memberships: vi.fn(),
    stepUpMfa: vi.fn(),
    leaveTenant: vi.fn(),
    logout: vi.fn(),
  },
}));

function authValue(overrides: Partial<AuthContextValue>): AuthContextValue {
  return {
    status: "authenticated",
    account: null,
    memberships: [],
    tenant: null,
    entryGate: null,
    autoEntryFailure: null,
    signIn: vi.fn() as AuthContextValue["signIn"],
    verifyMfa: vi.fn() as AuthContextValue["verifyMfa"],
    enterTenant: vi.fn() as AuthContextValue["enterTenant"],
    switchTenant: vi.fn(),
    clearGate: vi.fn(),
    signOut: vi.fn() as AuthContextValue["signOut"],
    ...overrides,
  };
}

function renderPickerWithAuth(value: AuthContextValue) {
  vi.mocked(useAuth).mockReturnValue(value);
  return render(
    <MemoryRouter initialEntries={["/select-tenant"]}>
      <Routes>
        <Route path="/select-tenant" element={<TenantPickerPage />} />
        <Route path="/mfa-enroll" element={<div>MFA enrollment route</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  vi.mocked(authApi.memberships).mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe("TenantPickerPage state precedence", () => {
  it("an MFA enrollment gate outranks an automatic-entry failure instead of merging lanes", () => {
    const gate: EntryGate = { kind: "mfa-enrollment", tenantId: "tenant-1" };
    renderPickerWithAuth(
      authValue({
        entryGate: gate,
        autoEntryFailure: { tenantId: "tenant-auto", kind: "denied" },
      }),
    );

    // A gate is the newest authoritative entry answer and the security
    // requirement must stay fail-closed. The retryable failure banner is
    // lower precedence, so the route transition leaves no merged picker
    // lane half-visible underneath it.
    expect(screen.getByText("MFA enrollment route")).toBeTruthy();
    expect(screen.queryByText("Organization unavailable")).toBeNull();
    expect(screen.queryByText("Choose an organization")).toBeNull();
    // The superseded picker body must not start an unconsumed memberships
    // read underneath the enrollment route — especially not one able to
    // trigger refresh/CSRF rotation while enrollment is in progress.
    expect(authApi.memberships).not.toHaveBeenCalled();
  });
});
