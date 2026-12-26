// @vitest-environment jsdom

import type {
  LoginResultData,
  MembershipView,
  SelectTenantData,
} from "@myofficehrm/contracts";
import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../services/api";
import { authApi } from "../../services/auth";
import { AuthProvider, useAuth } from "./auth-context";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../services/auth", () => ({
  authApi: {
    login: vi.fn(),
    verifyMfa: vi.fn(),
    selectTenant: vi.fn(),
    leaveTenant: vi.fn(),
    memberships: vi.fn(),
    setDefaultTenant: vi.fn(),
    enrollMfa: vi.fn(),
    confirmMfa: vi.fn(),
    stepUpMfa: vi.fn(),
    refreshSession: vi.fn(),
    logout: vi.fn(),
    me: vi.fn(),
    requestPasswordReset: vi.fn(),
  },
}));

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_D = "44444444-4444-4444-8444-444444444444";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function membership(tenantId: string, slug: string): MembershipView {
  return {
    tenantId,
    slug,
    name: slug === "acme" ? "Acme" : "Delta",
    status: "active",
    lastAccessedAt: null,
  };
}

function loginResult(): LoginResultData {
  return {
    mfaRequired: false,
    accessToken: "platform-access",
    accessTokenExpiresIn: 900,
    csrfToken: "csrf",
    account: {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      email: "person@example.invalid",
      emailVerified: true,
      recoveryEmail: null,
      recoveryEmailVerified: false,
      pendingRecoveryEmail: null,
      pendingPrimaryEmail: null,
      displayName: "Spec Person",
      status: "active",
      mfaEnabled: false,
    },
    memberships: [membership(TENANT_A, "acme"), membership(TENANT_D, "delta")],
    defaultTenantId: TENANT_D,
    autoSelectTenantId: TENANT_D,
  };
}

function tenantEntry(tenantId: string): SelectTenantData {
  const slug = tenantId === TENANT_A ? "acme" : "delta";
  return {
    accessToken: `tenant-access-${slug}`,
    accessTokenExpiresIn: 900,
    tenantId,
    tenantSlug: slug,
    tenantName: slug === "acme" ? "Acme" : "Delta",
    tenantSessionId: `tenant-session-${slug}`,
    principal: {
      id: `principal-${slug}`,
      email: "person@example.invalid",
      displayName: "Spec Person",
      status: "active",
    },
    passwordChangeRequired: false,
  };
}

function Harness() {
  const auth = useAuth();
  return (
    <>
      <output data-testid="status">{auth.status}</output>
      <output data-testid="tenant">{auth.tenant?.tenantId ?? "none"}</output>
      <output data-testid="entry-gate">{auth.entryGate?.kind ?? "none"}</output>
      {auth.status === "unauthenticated" ? (
        <button
          type="button"
          onClick={() => void auth.signIn("person@example.invalid", "password")}
        >
          Sign in
        </button>
      ) : null}
      {auth.status === "authenticated" &&
      auth.tenant === null &&
      auth.entryGate === null ? (
        <>
          <div>tenant picker</div>
          <button type="button" onClick={() => void auth.enterTenant(TENANT_A)}>
            Choose Acme
          </button>
        </>
      ) : null}
    </>
  );
}

function renderProvider() {
  return render(
    <AuthProvider>
      <Harness />
    </AuthProvider>,
  );
}

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  vi.mocked(authApi.refreshSession).mockReset().mockResolvedValue(undefined);
  vi.mocked(authApi.login).mockReset();
  vi.mocked(authApi.selectTenant).mockReset();
});

describe("AuthProvider adoption serialization", () => {
  it("does not expose the picker while automatic entry is in flight, then enters the auto-selected tenant", async () => {
    const automatic = deferred<SelectTenantData>();
    vi.mocked(authApi.login).mockResolvedValue(loginResult());
    vi.mocked(authApi.selectTenant).mockImplementation((tenantId) => {
      expect(tenantId).toBe(TENANT_D);
      return automatic.promise;
    });

    renderProvider();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(authApi.selectTenant).toHaveBeenCalledWith(TENANT_D);
    });
    // The regression boundary: no interactive picker exists while the
    // automatic request is unsettled, so a competing manual request cannot
    // start and response ordering cannot choose the workspace.
    expect(screen.queryByText("tenant picker")).toBeNull();
    expect(screen.getByTestId("status").textContent).toBe("unauthenticated");

    await act(async () => {
      automatic.resolve(tenantEntry(TENANT_D));
      await automatic.promise;
    });

    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("authenticated");
    });
    expect(screen.getByTestId("tenant").textContent).toBe(TENANT_D);
    expect(screen.queryByText("tenant picker")).toBeNull();
    expect(authApi.selectTenant).toHaveBeenCalledTimes(1);
  });

  it("folds a gated automatic entry into the first authenticated state instead of exposing the picker", async () => {
    const automatic = deferred<SelectTenantData>();
    vi.mocked(authApi.login).mockResolvedValue(loginResult());
    vi.mocked(authApi.selectTenant).mockImplementation((tenantId) => {
      expect(tenantId).toBe(TENANT_D);
      return automatic.promise;
    });

    renderProvider();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      expect(authApi.selectTenant).toHaveBeenCalledWith(TENANT_D);
    });
    expect(screen.queryByText("tenant picker")).toBeNull();

    await act(async () => {
      automatic.reject(
        new ApiError({
          code: AUTH_ERROR_CODES.MFA_ENROLLMENT_REQUIRED,
          message: "MFA enrollment is required",
          status: 403,
        }),
      );
      await automatic.promise.catch(() => undefined);
    });

    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("authenticated");
    });
    expect(screen.getByTestId("tenant").textContent).toBe("none");
    expect(screen.getByTestId("entry-gate").textContent).toBe("mfa-enrollment");
    expect(screen.queryByText("tenant picker")).toBeNull();
    expect(authApi.selectTenant).toHaveBeenCalledTimes(1);
  });

  it("exposes the picker only after automatic entry settles denied, then a manual selection wins", async () => {
    const automatic = deferred<SelectTenantData>();
    const manual = deferred<SelectTenantData>();
    vi.mocked(authApi.login).mockResolvedValue(loginResult());
    vi.mocked(authApi.selectTenant)
      .mockImplementationOnce(() => automatic.promise)
      .mockImplementationOnce(() => manual.promise);

    renderProvider();
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      expect(authApi.selectTenant).toHaveBeenCalledWith(TENANT_D);
    });
    expect(screen.queryByRole("button", { name: "Choose Acme" })).toBeNull();

    await act(async () => {
      automatic.reject(
        new ApiError({
          code: AUTH_ERROR_CODES.TENANT_ACCESS_DENIED,
          message: "Access to this tenant is not available",
          status: 403,
        }),
      );
      await automatic.promise.catch(() => undefined);
    });

    const chooseAcme = await screen.findByRole("button", {
      name: "Choose Acme",
    });
    await user.click(chooseAcme);
    await waitFor(() => {
      expect(authApi.selectTenant).toHaveBeenCalledWith(TENANT_A);
    });

    await act(async () => {
      manual.resolve(tenantEntry(TENANT_A));
      await manual.promise;
    });
    await waitFor(() => {
      expect(screen.getByTestId("tenant").textContent).toBe(TENANT_A);
    });
    expect(screen.queryByText("tenant picker")).toBeNull();
    expect(authApi.selectTenant).toHaveBeenCalledTimes(2);
  });
});
