// @vitest-environment jsdom

import type {
  MembershipView,
  PlatformTokensData,
  SelectTenantData,
} from "@myofficehrm/contracts";
import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";

import {
  ApiError,
  clearTokens,
  CLIENT_ERROR_CODES,
  type RefreshedSession,
} from "../../services/api";
import { authApi } from "../../services/auth";
import { AuthProvider } from "./auth-context";
import { TenantPickerPage } from "./tenant-picker-page";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../services/auth", () => ({
  authApi: {
    refreshSession: vi.fn(),
    login: vi.fn(),
    verifyMfa: vi.fn(),
    selectTenant: vi.fn(),
    memberships: vi.fn(),
    setDefaultTenant: vi.fn(),
    stepUpMfa: vi.fn(),
    leaveTenant: vi.fn(),
    logout: vi.fn(),
  },
}));

const ACCOUNT = {
  id: "account-1",
  email: "admin@example.test",
  emailVerified: true,
  recoveryEmail: null,
  recoveryEmailVerified: false,
  pendingRecoveryEmail: null,
  pendingPrimaryEmail: null,
  displayName: "Admin",
  status: "active",
  mfaEnabled: false,
} as const;

function membership(
  tenantId: string,
  name: string,
  slug: string,
  status = "active",
): MembershipView {
  return { tenantId, name, slug, status, lastAccessedAt: null };
}

function platformTokens(
  autoSelectTenantId: string | null = null,
): PlatformTokensData {
  return {
    accessToken: "platform-1",
    accessTokenExpiresIn: 900,
    csrfToken: "csrf-1",
    account: ACCOUNT,
    memberships:
      autoSelectTenantId === null
        ? []
        : [membership(autoSelectTenantId, "Acme", "acme")],
    defaultTenantId: null,
    autoSelectTenantId,
  };
}

function tenantEntry(tenantId: string): SelectTenantData {
  return {
    accessToken: `tenant-${tenantId}`,
    accessTokenExpiresIn: 900,
    tenantId,
    tenantSlug: "acme",
    tenantName: "Acme",
    tenantSessionId: `session-${tenantId}`,
    principal: {
      id: "principal-1",
      email: "admin@example.test",
      displayName: "Admin",
      status: "active",
    },
    passwordChangeRequired: false,
  };
}

function apiError(
  code: string,
  options: {
    status?: number;
    requestId?: string;
    details?: unknown;
  } = {},
): ApiError {
  return new ApiError({
    code,
    message: code,
    status: options.status ?? 403,
    ...(options.requestId === undefined
      ? {}
      : { requestId: options.requestId }),
    ...(options.details === undefined ? {} : { details: options.details }),
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function AccountSecurityDestination() {
  const navigate = useNavigate();
  return (
    <div>
      Account security destination
      <button type="button" onClick={() => navigate(-1)}>
        Back from account security
      </button>
    </div>
  );
}

function renderRoutes() {
  return render(
    <AuthProvider>
      <MemoryRouter initialEntries={["/select-tenant"]}>
        <Routes>
          <Route path="/select-tenant" element={<TenantPickerPage />} />
          <Route path="/login" element={<div>Login destination</div>} />
          <Route
            path="/account/security"
            element={<AccountSecurityDestination />}
          />
          <Route
            path="/mfa-enroll"
            element={<div>MFA enrollment destination</div>}
          />
          <Route path="/" element={<div>Shell destination</div>} />
        </Routes>
      </MemoryRouter>
    </AuthProvider>,
  );
}

function renderPicker(
  session: RefreshedSession = { platform: platformTokens() },
) {
  vi.mocked(authApi.refreshSession).mockResolvedValue(session);
  return renderRoutes();
}

function renderUnauthenticatedPicker() {
  vi.mocked(authApi.refreshSession).mockResolvedValue(undefined);
  return renderRoutes();
}

async function waitForPicker() {
  return await screen.findByRole("heading", {
    name: "Choose an organization",
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  clearTokens();
  vi.mocked(authApi.refreshSession).mockResolvedValue(undefined);
  vi.mocked(authApi.memberships).mockResolvedValue([]);
  vi.mocked(authApi.logout).mockResolvedValue(undefined);
  vi.mocked(authApi.setDefaultTenant).mockResolvedValue({
    defaultTenantId: null,
  });
  vi.mocked(authApi.stepUpMfa).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  clearTokens();
});

describe("TenantPickerPage", () => {
  it("fetches memberships on mount and keeps a mirrored skeleton lane visible until the response settles", async () => {
    const pending = deferred<MembershipView[]>();
    vi.mocked(authApi.memberships).mockReturnValue(pending.promise);

    renderPicker();
    await waitForPicker();

    await waitFor(() => {
      expect(vi.mocked(authApi.memberships)).toHaveBeenCalledTimes(1);
    });
    const loading = screen.getByRole("status", {
      name: "Loading organizations…",
    });
    expect(loading.querySelectorAll(":scope > div")).toHaveLength(3);
    expect(screen.queryByText("No organizations yet")).toBeNull();

    pending.resolve([]);
    expect(await screen.findByText("No organizations yet")).toBeTruthy();
    expect(
      screen.queryByRole("status", { name: "Loading organizations…" }),
    ).toBeNull();
  });

  it("fetches memberships fresh on every picker mount", async () => {
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
    ]);

    const first = renderPicker();
    await waitForPicker();
    expect(await screen.findByRole("button", { name: /^Acme/ })).toBeTruthy();
    first.unmount();

    const second = renderPicker();
    await waitForPicker();
    expect(await screen.findByRole("button", { name: /^Acme/ })).toBeTruthy();
    second.unmount();

    expect(vi.mocked(authApi.memberships)).toHaveBeenCalledTimes(2);
  });

  it("ignores a late memberships completion after unmount", async () => {
    const firstRequest = deferred<MembershipView[]>();
    const secondRequest = deferred<MembershipView[]>();
    vi.mocked(authApi.memberships)
      .mockReturnValueOnce(firstRequest.promise)
      .mockReturnValueOnce(secondRequest.promise);

    const first = renderPicker();
    await waitForPicker();
    await waitFor(() => {
      expect(vi.mocked(authApi.memberships)).toHaveBeenCalledTimes(1);
    });
    first.unmount();

    const second = renderPicker();
    await waitForPicker();
    await waitFor(() => {
      expect(vi.mocked(authApi.memberships)).toHaveBeenCalledTimes(2);
    });

    // The first response belongs to the unmounted mount. It must neither
    // satisfy nor corrupt the replacement mount's in-flight request.
    firstRequest.resolve([membership("tenant-stale", "Stale Org", "stale")]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText("Stale Org")).toBeNull();
    expect(
      screen.getByRole("status", { name: "Loading organizations…" }),
    ).toBeTruthy();

    secondRequest.resolve([membership("tenant-fresh", "Fresh Org", "fresh")]);
    expect(await screen.findByText("Fresh Org")).toBeTruthy();
    expect(screen.queryByText("Stale Org")).toBeNull();
    second.unmount();
  });

  it("a membership fetch started before leaving for account security cannot overwrite the fresh retry after returning", async () => {
    const user = userEvent.setup();
    const firstRequest = deferred<MembershipView[]>();
    const retryRequest = deferred<MembershipView[]>();
    vi.mocked(authApi.memberships)
      .mockReturnValueOnce(firstRequest.promise)
      .mockReturnValueOnce(retryRequest.promise);

    renderPicker();
    await waitForPicker();
    expect(vi.mocked(authApi.memberships)).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Account security" }));
    expect(
      await screen.findByText("Account security destination"),
    ).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Back from account security" }),
    );
    await waitForPicker();
    expect(vi.mocked(authApi.memberships)).toHaveBeenCalledTimes(2);

    firstRequest.resolve([membership("tenant-stale", "Stale Org", "stale")]);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText("Stale Org")).toBeNull();
    expect(
      screen.getByRole("status", { name: "Loading organizations…" }),
    ).toBeTruthy();

    retryRequest.resolve([membership("tenant-fresh", "Fresh Org", "fresh")]);
    expect(await screen.findByText("Fresh Org")).toBeTruthy();
    expect(screen.queryByText("Stale Org")).toBeNull();
  });

  it("renders the canonical empty state only after a successful zero response", async () => {
    vi.mocked(authApi.memberships).mockResolvedValue([]);

    renderPicker();
    await waitForPicker();

    expect(await screen.findByText("No organizations yet")).toBeTruthy();
    expect(
      screen.getByText("Accept an invitation to get started."),
    ).toBeTruthy();
  });

  it("renders active rows as selectable native buttons and enters the tenant on click", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
    ]);
    const entry = deferred<SelectTenantData>();
    vi.mocked(authApi.selectTenant).mockReturnValue(entry.promise);

    renderPicker();
    await waitForPicker();
    const row = await screen.findByRole("button", { name: /^Acme/ });

    await user.click(row);

    expect(vi.mocked(authApi.selectTenant)).toHaveBeenCalledWith("tenant-1");
    const pendingRow = screen.getByRole("button", { name: /^Acme/ });
    expect(pendingRow.getAttribute("aria-busy")).toBe("true");
    expect((pendingRow as HTMLButtonElement).disabled).toBe(true);

    entry.resolve(tenantEntry("tenant-1"));
    expect(await screen.findByText("Shell destination")).toBeTruthy();
  });

  it("one pending entry disables every active row and prevents a concurrent second selection", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
      membership("tenant-2", "Beta", "beta"),
    ]);
    const entry = deferred<SelectTenantData>();
    vi.mocked(authApi.selectTenant).mockReturnValue(entry.promise);

    renderPicker();
    await waitForPicker();
    const acme = await screen.findByRole("button", { name: /^Acme/ });
    const beta = screen.getByRole("button", { name: /^Beta/ });

    await user.click(acme);

    expect(vi.mocked(authApi.selectTenant)).toHaveBeenCalledTimes(1);
    expect((acme as HTMLButtonElement).disabled).toBe(true);
    expect((beta as HTMLButtonElement).disabled).toBe(true);

    await user.click(beta);

    expect(vi.mocked(authApi.selectTenant)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(authApi.selectTenant)).toHaveBeenCalledWith("tenant-1");

    entry.resolve(tenantEntry("tenant-1"));
    expect(await screen.findByText("Shell destination")).toBeTruthy();
  });

  it("shows invited and disabled rows as informational pills with no selectable row or role badge", async () => {
    vi.mocked(authApi.memberships).mockResolvedValue([
      Object.assign(
        membership("tenant-invited", "Invited Org", "invited-org", "invited"),
        { role: "Owner" },
      ),
      Object.assign(
        membership(
          "tenant-disabled",
          "Disabled Org",
          "disabled-org",
          "disabled",
        ),
        { role: "Admin" },
      ),
    ]);

    renderPicker();
    await waitForPicker();

    expect(await screen.findByText("Invited Org")).toBeTruthy();
    expect(screen.getByText("Pending")).toBeTruthy();
    expect(screen.getByText("Disabled Org")).toBeTruthy();
    expect(screen.getByText("Disabled")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Invited Org/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Disabled Org/ })).toBeNull();
    expect(screen.queryByText(/owner|admin/i)).toBeNull();
  });

  it("hides search below six memberships", async () => {
    vi.mocked(authApi.memberships).mockResolvedValue(
      Array.from({ length: 5 }, (_, index) =>
        membership(`tenant-${index}`, `Org ${index}`, `org-${index}`),
      ),
    );

    renderPicker();
    await waitForPicker();
    expect(await screen.findByRole("button", { name: /^Org 0/ })).toBeTruthy();

    expect(screen.queryByLabelText("Search organizations")).toBeNull();
  });

  it("shows search at six memberships, filters by name and slug, and clears the filter-empty lane", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-alpha", "Alpha Organization", "alpha-org"),
      membership("tenant-beta", "Beta Organization", "beta-org"),
      membership("tenant-gamma", "Gamma Organization", "gamma-org"),
      membership("tenant-delta", "Delta Organization", "delta-org"),
      membership("tenant-epsilon", "Epsilon Organization", "epsilon-org"),
      membership("tenant-zeta", "Zeta Organization", "zeta-org"),
    ]);

    renderPicker();
    await waitForPicker();
    const search = await screen.findByLabelText("Search organizations");
    const rows = within(
      screen.getByRole("list", { name: "Organizations" }),
    ).getAllByRole("listitem");
    const serverOrder = [
      "Alpha Organization",
      "Beta Organization",
      "Gamma Organization",
      "Delta Organization",
      "Epsilon Organization",
      "Zeta Organization",
    ];
    expect(
      serverOrder.map((name) =>
        rows.findIndex((row) => row.textContent?.includes(name)),
      ),
    ).toEqual([0, 1, 2, 3, 4, 5]);

    await user.type(search, "beta");
    expect(
      screen.queryByRole("button", { name: /Alpha Organization/ }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: /^Beta Organization/ }),
    ).toBeTruthy();

    await user.clear(search);
    await user.type(search, "zeta-org");
    expect(
      screen.getByRole("button", { name: /^Zeta Organization/ }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Beta Organization/ }),
    ).toBeNull();

    await user.clear(search);
    await user.type(search, "missing");
    expect(await screen.findByText("No matching organizations")).toBeTruthy();
    expect(screen.getByText("Try a different name or slug.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Clear search" }));
    expect(
      screen.getByRole("button", { name: /^Alpha Organization/ }),
    ).toBeTruthy();
    expect((search as HTMLInputElement).value).toBe("");
  });

  it("uses network-specific load failure copy when no response is produced", async () => {
    vi.mocked(authApi.memberships).mockRejectedValue(
      apiError(CLIENT_ERROR_CODES.NETWORK_ERROR, { status: 0 }),
    );

    renderPicker();
    await waitForPicker();

    expect(
      await screen.findByText(
        "Can't reach the server — check your connection.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Reference:/)).toBeNull();
  });

  it("surfaces a load failure in a persistent alert, includes the request id, and retries into rows", async () => {
    const user = userEvent.setup();
    const retryRequest = deferred<MembershipView[]>();
    vi.mocked(authApi.memberships)
      .mockRejectedValueOnce(
        apiError("HTTP_500", { status: 500, requestId: "req-load-1" }),
      )
      .mockReturnValueOnce(retryRequest.promise);

    renderPicker();
    await waitForPicker();

    expect(await screen.findByText("Couldn't load organizations")).toBeTruthy();
    expect(screen.getByText(/Reference: req-load-1/)).toBeTruthy();
    expect(screen.queryByText("No organizations yet")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(
      screen.getByRole("status", { name: "Loading organizations…" }),
    ).toBeTruthy();
    retryRequest.resolve([membership("tenant-1", "Acme", "acme")]);
    expect(await screen.findByRole("button", { name: /^Acme/ })).toBeTruthy();
    expect(vi.mocked(authApi.memberships)).toHaveBeenCalledTimes(2);
  });

  it("redirects an unauthenticated session to login without fetching memberships", async () => {
    renderUnauthenticatedPicker();

    expect(await screen.findByText("Login destination")).toBeTruthy();
    expect(vi.mocked(authApi.memberships)).not.toHaveBeenCalled();
  });

  it("redirects an entered tenant to the shell without fetching memberships", async () => {
    renderPicker({
      platform: platformTokens(),
      tenant: tenantEntry("tenant-1"),
    });

    expect(await screen.findByText("Shell destination")).toBeTruthy();
    expect(vi.mocked(authApi.memberships)).not.toHaveBeenCalled();
  });

  it("keeps a manual row-entry failure visible with its request id and retries the same row", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
    ]);
    vi.mocked(authApi.selectTenant)
      .mockRejectedValueOnce(
        apiError("HTTP_500", { status: 500, requestId: "req-entry-1" }),
      )
      .mockResolvedValueOnce(tenantEntry("tenant-1"));

    renderPicker();
    await waitForPicker();
    await user.click(await screen.findByRole("button", { name: /^Acme/ }));

    expect(await screen.findByText("Couldn't open organization")).toBeTruthy();
    expect(screen.getByText(/Reference: req-entry-1/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(vi.mocked(authApi.selectTenant)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(authApi.selectTenant)).toHaveBeenLastCalledWith(
      "tenant-1",
    );
    expect(await screen.findByText("Shell destination")).toBeTruthy();
  });

  it("renders manual row TENANT_ACCESS_DENIED as a persistent denial lane and retries that row", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
    ]);
    vi.mocked(authApi.selectTenant)
      .mockRejectedValueOnce(apiError(AUTH_ERROR_CODES.TENANT_ACCESS_DENIED))
      .mockResolvedValueOnce(tenantEntry("tenant-1"));

    renderPicker();
    await waitForPicker();
    await user.click(await screen.findByRole("button", { name: /^Acme/ }));

    expect(await screen.findByText("Organization unavailable")).toBeTruthy();
    expect(
      screen.getByText("That organization is not available to your account."),
    ).toBeTruthy();
    expect(screen.queryByText(/Reference:/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(vi.mocked(authApi.selectTenant)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(authApi.selectTenant)).toHaveBeenLastCalledWith(
      "tenant-1",
    );
    expect(await screen.findByText("Shell destination")).toBeTruthy();
  });

  it("opens Account security from the footer before tenant entry", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([]);

    renderPicker();
    await waitForPicker();
    await screen.findByText("No organizations yet");

    await user.click(screen.getByRole("button", { name: "Account security" }));

    expect(
      await screen.findByText("Account security destination"),
    ).toBeTruthy();
  });

  it("signs out from the footer and reaches login", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([]);

    renderPicker();
    await waitForPicker();
    await screen.findByText("No organizations yet");

    await user.click(screen.getByRole("button", { name: "Sign out" }));

    expect(vi.mocked(authApi.logout)).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Login destination")).toBeTruthy();
  });

  it("redirects the MFA enrollment gate to the enrollment route", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
    ]);
    vi.mocked(authApi.selectTenant).mockRejectedValue(
      apiError(AUTH_ERROR_CODES.MFA_ENROLLMENT_REQUIRED),
    );

    renderPicker();
    await waitForPicker();
    await user.click(await screen.findByRole("button", { name: /^Acme/ }));

    expect(await screen.findByText("MFA enrollment destination")).toBeTruthy();
  });

  it("an enrollment gate already set at mount redirects without fetching memberships", async () => {
    vi.mocked(authApi.selectTenant).mockRejectedValue(
      apiError(AUTH_ERROR_CODES.MFA_ENROLLMENT_REQUIRED),
    );

    // Bootstrap auto-entry meets the gate before the picker exists.
    renderPicker({ platform: platformTokens("tenant-1") });

    expect(await screen.findByText("MFA enrollment destination")).toBeTruthy();
    expect(vi.mocked(authApi.selectTenant)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(authApi.memberships)).not.toHaveBeenCalled();
  });

  it("a step-up gate already set at mount renders the form immediately and completes entry", async () => {
    const user = userEvent.setup();
    const pending = deferred<MembershipView[]>();
    vi.mocked(authApi.memberships).mockReturnValue(pending.promise);
    vi.mocked(authApi.selectTenant)
      .mockRejectedValueOnce(
        apiError(AUTH_ERROR_CODES.MFA_STEP_UP_REQUIRED, {
          details: { mfaChallenge: "challenge-boot" },
        }),
      )
      .mockResolvedValueOnce(tenantEntry("tenant-1"));

    renderPicker({ platform: platformTokens("tenant-1") });
    await waitForPicker();

    // The form never waits on the still-pending membership list.
    const input = screen.getByLabelText(/Verification code/);
    expect(
      screen.queryByRole("status", { name: "Loading organizations…" }),
    ).toBeNull();

    await user.type(input, "123456");
    await user.click(
      screen.getByRole("button", { name: "Verify and continue" }),
    );
    expect(await screen.findByText("Shell destination")).toBeTruthy();
    expect(vi.mocked(authApi.stepUpMfa)).toHaveBeenCalledWith({
      challenge: "challenge-boot",
      code: "123456",
    });
    expect(vi.mocked(authApi.selectTenant)).toHaveBeenLastCalledWith(
      "tenant-1",
    );
  });

  it("submits the MFA step-up factor, shows bad-factor copy, then retries tenant entry after success", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
    ]);
    vi.mocked(authApi.selectTenant)
      .mockRejectedValueOnce(
        apiError(AUTH_ERROR_CODES.MFA_STEP_UP_REQUIRED, {
          details: { mfaChallenge: "challenge-1" },
        }),
      )
      .mockResolvedValueOnce(tenantEntry("tenant-1"));
    vi.mocked(authApi.stepUpMfa)
      .mockRejectedValueOnce(
        apiError(AUTH_ERROR_CODES.MFA_FAILED, { status: 401 }),
      )
      .mockResolvedValueOnce(undefined);

    renderPicker();
    await waitForPicker();
    await user.click(await screen.findByRole("button", { name: /^Acme/ }));

    expect(
      await screen.findByText("Two-factor verification required"),
    ).toBeTruthy();
    const input = screen.getByLabelText(/Verification code/);
    await user.click(
      screen.getByRole("button", { name: "Verify and continue" }),
    );
    expect(await screen.findByText("Enter a verification code.")).toBeTruthy();

    await user.type(input, "000000");
    await user.click(
      screen.getByRole("button", { name: "Verify and continue" }),
    );
    expect(
      await screen.findByText(
        "That code didn't work — check it and try again.",
      ),
    ).toBeTruthy();

    await user.clear(input);
    await user.type(input, "123456");
    await user.click(
      screen.getByRole("button", { name: "Verify and continue" }),
    );

    await waitFor(() => {
      expect(vi.mocked(authApi.stepUpMfa)).toHaveBeenLastCalledWith({
        challenge: "challenge-1",
        code: "123456",
      });
    });
    expect(vi.mocked(authApi.selectTenant)).toHaveBeenCalledTimes(2);
    expect(await screen.findByText("Shell destination")).toBeTruthy();
  });

  it("submits an alphanumeric recovery code as recoveryCode rather than code", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
    ]);
    vi.mocked(authApi.selectTenant)
      .mockRejectedValueOnce(
        apiError(AUTH_ERROR_CODES.MFA_STEP_UP_REQUIRED, {
          details: { mfaChallenge: "challenge-1" },
        }),
      )
      .mockResolvedValueOnce(tenantEntry("tenant-1"));
    vi.mocked(authApi.stepUpMfa).mockResolvedValue(undefined);

    renderPicker();
    await waitForPicker();
    await user.click(await screen.findByRole("button", { name: /^Acme/ }));
    const input = await screen.findByLabelText(/Verification code/);
    await user.type(input, "rk-9f4a-27bc");
    await user.click(
      screen.getByRole("button", { name: "Verify and continue" }),
    );

    await waitFor(() => {
      expect(vi.mocked(authApi.stepUpMfa)).toHaveBeenCalledWith({
        challenge: "challenge-1",
        recoveryCode: "rk-9f4a-27bc",
      });
    });
    const payload = vi.mocked(authApi.stepUpMfa).mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(payload).not.toHaveProperty("code");
    expect(await screen.findByText("Shell destination")).toBeTruthy();
  });

  it("uses network, generic, and request-id copy for step-up transport failures", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
    ]);
    vi.mocked(authApi.selectTenant).mockRejectedValue(
      apiError(AUTH_ERROR_CODES.MFA_STEP_UP_REQUIRED, {
        details: { mfaChallenge: "challenge-1" },
      }),
    );
    vi.mocked(authApi.stepUpMfa)
      .mockRejectedValueOnce(
        apiError(CLIENT_ERROR_CODES.NETWORK_ERROR, { status: 0 }),
      )
      .mockRejectedValueOnce(apiError("HTTP_500", { status: 500 }))
      .mockRejectedValueOnce(
        apiError("HTTP_500", { status: 500, requestId: "req-step-1" }),
      );

    renderPicker();
    await waitForPicker();
    await user.click(await screen.findByRole("button", { name: /^Acme/ }));
    const input = await screen.findByLabelText(/Verification code/);
    await user.type(input, "123456");

    await user.click(
      screen.getByRole("button", { name: "Verify and continue" }),
    );
    expect(
      await screen.findByText(
        "Can't reach the server — check your connection.",
      ),
    ).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Verify and continue" }),
    );
    expect(
      await screen.findByText(
        "Something went wrong while verifying — try again.",
      ),
    ).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Verify and continue" }),
    );
    expect(await screen.findByText(/Reference: req-step-1/)).toBeTruthy();
    expect(screen.getByLabelText(/Verification code/)).toBeTruthy();
    expect((input as HTMLInputElement).value).toBe("123456");
  });

  it("returns from successful step-up to a persistent entry failure lane when tenant re-entry fails", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
    ]);
    vi.mocked(authApi.selectTenant)
      .mockRejectedValueOnce(
        apiError(AUTH_ERROR_CODES.MFA_STEP_UP_REQUIRED, {
          details: { mfaChallenge: "challenge-1" },
        }),
      )
      .mockRejectedValueOnce(
        apiError("HTTP_500", { status: 500, requestId: "req-entry-step-1" }),
      );
    vi.mocked(authApi.stepUpMfa).mockResolvedValue(undefined);

    renderPicker();
    await waitForPicker();
    await user.click(await screen.findByRole("button", { name: /^Acme/ }));
    const input = await screen.findByLabelText(/Verification code/);
    await user.type(input, "123456");
    await user.click(
      screen.getByRole("button", { name: "Verify and continue" }),
    );

    expect(await screen.findByText("Couldn't open organization")).toBeTruthy();
    expect(screen.getByText(/Reference: req-entry-step-1/)).toBeTruthy();
    expect(screen.queryByLabelText(/Verification code/)).toBeNull();
    expect(vi.mocked(authApi.selectTenant)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(authApi.selectTenant)).toHaveBeenLastCalledWith(
      "tenant-1",
    );
  });

  it("shows distinct expired-challenge copy and the ghost back action returns to organizations", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
    ]);
    vi.mocked(authApi.selectTenant).mockRejectedValue(
      apiError(AUTH_ERROR_CODES.MFA_STEP_UP_REQUIRED, {
        details: { mfaChallenge: "challenge-1" },
      }),
    );
    vi.mocked(authApi.stepUpMfa).mockRejectedValue(
      apiError(AUTH_ERROR_CODES.UNAUTHENTICATED, { status: 401 }),
    );

    renderPicker();
    await waitForPicker();
    await user.click(await screen.findByRole("button", { name: /^Acme/ }));
    const input = await screen.findByLabelText(/Verification code/);
    await user.type(input, "123456");
    await user.click(
      screen.getByRole("button", { name: "Verify and continue" }),
    );

    expect(
      await screen.findByText(
        "This verification challenge has expired — go back and choose the organization again.",
      ),
    ).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: "Back to organizations" }),
    );
    expect(await screen.findByRole("button", { name: /^Acme/ })).toBeTruthy();
    expect(screen.queryByLabelText(/Verification code/)).toBeNull();
  });

  it("pins the default and enters in parallel when the star is clicked", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
    ]);
    vi.mocked(authApi.selectTenant).mockResolvedValue(tenantEntry("tenant-1"));
    vi.mocked(authApi.setDefaultTenant).mockResolvedValue({
      defaultTenantId: "tenant-1",
    });

    renderPicker();
    await waitForPicker();
    await user.click(
      await screen.findByRole("button", {
        name: "Set Acme as default and enter",
      }),
    );

    expect(vi.mocked(authApi.setDefaultTenant)).toHaveBeenCalledWith(
      "tenant-1",
    );
    // Exactly one entry — the star is a sibling of the row button, so its
    // click never bubbles into the row's own choose handler.
    expect(vi.mocked(authApi.selectTenant)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(authApi.selectTenant)).toHaveBeenCalledWith("tenant-1");
    expect(await screen.findByText("Shell destination")).toBeTruthy();
  });

  it("still enters the tenant when the pin write fails", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
    ]);
    vi.mocked(authApi.selectTenant).mockResolvedValue(tenantEntry("tenant-1"));
    vi.mocked(authApi.setDefaultTenant).mockRejectedValue(
      apiError("HTTP_500", { status: 500 }),
    );

    renderPicker();
    await waitForPicker();
    await user.click(
      await screen.findByRole("button", {
        name: "Set Acme as default and enter",
      }),
    );

    // A preference failure never gates entry — the tenant opens regardless.
    expect(await screen.findByText("Shell destination")).toBeTruthy();
    expect(vi.mocked(authApi.selectTenant)).toHaveBeenCalledWith("tenant-1");
  });

  it("renders the Default badge on the pinned row and never pins on a plain row click", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
      membership("tenant-2", "Beta", "beta"),
    ]);
    vi.mocked(authApi.selectTenant).mockResolvedValue(tenantEntry("tenant-2"));

    renderPicker({
      platform: { ...platformTokens(), defaultTenantId: "tenant-1" },
    });
    await waitForPicker();

    expect(await screen.findByText("Default")).toBeTruthy();
    const acmeRow = screen.getByRole("button", { name: /^Acme/ });
    expect(acmeRow.textContent).toContain("Default");
    const betaRow = screen.getByRole("button", { name: /^Beta/ });
    expect(betaRow.textContent).not.toContain("Default");

    await user.click(betaRow);

    expect(vi.mocked(authApi.selectTenant)).toHaveBeenCalledWith("tenant-2");
    expect(vi.mocked(authApi.setDefaultTenant)).not.toHaveBeenCalled();
    expect(await screen.findByText("Shell destination")).toBeTruthy();
  });

  it("disables the star while any entry is pending", async () => {
    const user = userEvent.setup();
    vi.mocked(authApi.memberships).mockResolvedValue([
      membership("tenant-1", "Acme", "acme"),
      membership("tenant-2", "Beta", "beta"),
    ]);
    const entry = deferred<SelectTenantData>();
    vi.mocked(authApi.selectTenant).mockReturnValue(entry.promise);

    renderPicker();
    await waitForPicker();
    await user.click(await screen.findByRole("button", { name: /^Acme/ }));

    const betaStar = screen.getByRole("button", {
      name: "Set Beta as default and enter",
    });
    expect((betaStar as HTMLButtonElement).disabled).toBe(true);
    await user.click(betaStar);
    expect(vi.mocked(authApi.setDefaultTenant)).not.toHaveBeenCalled();

    entry.resolve(tenantEntry("tenant-1"));
    expect(await screen.findByText("Shell destination")).toBeTruthy();
  });
});
