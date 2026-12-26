// @vitest-environment jsdom

import type {
  MembershipView,
  PlatformTokensData,
  SelectTenantData,
} from "@myofficehrm/contracts";
import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../services/api";
import { authApi } from "../../services/auth";
import { AuthProvider } from "./auth-context";
import { LoginPage } from "./login-page";
import { MfaEnrollPage } from "./mfa-enroll-page";
import { RequireAuth } from "./require-auth";
import { TenantPickerPage } from "./tenant-picker-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../services/auth", () => ({
  authApi: {
    refreshSession: vi.fn(),
    login: vi.fn(),
    selectTenant: vi.fn(),
    memberships: vi.fn(),
    enrollMfa: vi.fn(),
    confirmMfa: vi.fn(),
  },
}));

const MEMBERSHIPS: MembershipView[] = ["acme", "delta"].map((slug) => ({
  tenantId: `tenant-${slug}`,
  slug,
  name: slug === "acme" ? "Acme" : "Delta",
  status: "active",
  lastAccessedAt: null,
}));

/** Delta is the pinned default, so the server auto-selects it. */
const SESSION: PlatformTokensData = {
  accessToken: "platform",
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
  memberships: MEMBERSHIPS,
  defaultTenantId: "tenant-delta",
  autoSelectTenantId: "tenant-delta",
};

function entry(tenantId: string): SelectTenantData {
  return {
    accessToken: "tenant",
    accessTokenExpiresIn: 900,
    tenantId,
    tenantSlug: "acme",
    tenantName: "Acme",
    tenantSessionId: "session-1",
    principal: {
      id: "principal-1",
      email: "person@example.test",
      displayName: "Person",
      status: "active",
    },
    passwordChangeRequired: false,
  };
}

function Shell() {
  const location = useLocation();
  return <div>{`Shell at ${location.pathname}`}</div>;
}

/** The auth routes as `routes/router.tsx` mounts them; only the shell
 *  behind `RequireAuth` is a stand-in. */
function renderApp(initialEntry: string) {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/select-tenant" element={<TenantPickerPage />} />
          <Route path="/mfa-enroll" element={<MfaEnrollPage />} />
          <Route
            path="*"
            element={
              <RequireAuth>
                <Shell />
              </RequireAuth>
            }
          />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

async function signInToGate(user: ReturnType<typeof userEvent.setup>) {
  renderApp("/employees");
  await user.type(await screen.findByLabelText(/Email/), "person@example.test");
  await user.type(screen.getByLabelText(/^Password/), "password");
  await user.click(screen.getByRole("button", { name: /Sign in/ }));
  await screen.findByRole("heading", { name: "Set up two-factor" });
}

const backButton = () =>
  screen.getByRole<HTMLButtonElement>("button", {
    name: "Back to organizations",
  });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(authApi.refreshSession).mockResolvedValue(undefined);
  vi.mocked(authApi.login).mockResolvedValue({
    ...SESSION,
    mfaRequired: false,
  });
  vi.mocked(authApi.memberships).mockResolvedValue(MEMBERSHIPS);
  vi.mocked(authApi.enrollMfa).mockResolvedValue({
    secret: "SECRET",
    otpauthUrl: "otpauth://totp/x",
    recoveryCodes: [],
  });
  vi.mocked(authApi.selectTenant).mockImplementation((tenantId) =>
    tenantId === "tenant-delta"
      ? Promise.reject(
          new ApiError({
            code: AUTH_ERROR_CODES.MFA_ENROLLMENT_REQUIRED,
            message: "MFA enrollment is required",
            status: 403,
          }),
        )
      : Promise.resolve(entry(tenantId)),
  );
});

afterEach(() => {
  cleanup();
});

describe("MfaEnrollPage gate", () => {
  it("lets a user leave an auto-selected default's gate, choose another organization, and keep their deep link", async () => {
    const user = userEvent.setup();
    await signInToGate(user);

    await user.click(backButton());
    await user.click(await screen.findByRole("button", { name: /^Acme/ }));

    expect(await screen.findByText("Shell at /employees")).toBeTruthy();
    expect(vi.mocked(authApi.selectTenant).mock.calls).toEqual([
      ["tenant-delta"],
      ["tenant-acme"],
    ]);
    expect(authApi.confirmMfa).not.toHaveBeenCalled();
  });

  it("still requires enrollment when the gated organization is chosen again", async () => {
    const user = userEvent.setup();
    await signInToGate(user);

    await user.click(backButton());
    await user.click(await screen.findByRole("button", { name: /^Delta/ }));

    expect(
      await screen.findByRole("heading", { name: "Set up two-factor" }),
    ).toBeTruthy();
    expect(screen.queryByText(/Shell at/)).toBeNull();
  });

  it("offers the way back even when enrollment cannot start", async () => {
    vi.mocked(authApi.enrollMfa).mockRejectedValue(new Error("down"));
    const user = userEvent.setup();
    await signInToGate(user);
    await screen.findByText("Couldn't start enrollment — try again.");

    await user.click(backButton());

    expect(
      await screen.findByRole("heading", { name: "Choose an organization" }),
    ).toBeTruthy();
  });

  it("locks the way back while a code is being confirmed", async () => {
    vi.mocked(authApi.confirmMfa).mockReturnValue(new Promise(() => undefined));
    const user = userEvent.setup();
    await signInToGate(user);
    await screen.findByText("SECRET");

    await user.type(screen.getByLabelText(/Authentication code/), "123456");
    await user.click(
      screen.getByRole("button", { name: "Enable and continue" }),
    );

    await waitFor(() => {
      expect(backButton().disabled).toBe(true);
    });
  });

  it("offers no organization picker in voluntary enrollment", async () => {
    vi.mocked(authApi.refreshSession).mockResolvedValue({
      platform: SESSION,
      tenant: entry("tenant-acme"),
    });
    render(
      <AuthProvider>
        <MemoryRouter
          initialEntries={[
            { pathname: "/mfa-enroll", state: { voluntary: true } },
          ]}
        >
          <Routes>
            <Route path="/mfa-enroll" element={<MfaEnrollPage />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>,
    );
    await screen.findByText("SECRET");

    expect(
      screen.queryByRole("button", { name: "Back to organizations" }),
    ).toBeNull();
  });
});
