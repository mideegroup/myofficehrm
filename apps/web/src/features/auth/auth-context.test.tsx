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

import { ApiError, clearTokens } from "../../services/api";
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
      {auth.status === "authenticated" ? (
        <>
          <button type="button" onClick={() => auth.switchTenant()}>
            Open picker
          </button>
          <button type="button" onClick={() => void auth.signOut()}>
            Sign out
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

/**
 * Restoration over the REAL auth service + transport with `fetch` as the
 * seam, so storage writes happen where they really happen
 * (`applyTenantEntry`), not in a mock. The Account's pin is Delta.
 */
describe("AuthProvider tenant restoration", () => {
  const TAB_KEY = "mohr.tabTenantId";
  const LAST_KEY = "mohr.lastTenantId";

  function memoryStorage(initial: Record<string, string> = {}) {
    const items = new Map(Object.entries(initial));
    return {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
    };
  }
  type MemoryStorage = ReturnType<typeof memoryStorage>;

  /** The shared-origin api: one refresh cookie for every tab. */
  let server: {
    sessionLive: boolean;
    /** Error code select-tenant answers with; null = entry succeeds. */
    refuseEntry: string | null;
    entries: string[];
  };
  let local: MemoryStorage;

  function route(path: string, init: RequestInit): Response {
    const ok = (data: unknown) =>
      new Response(JSON.stringify({ data, requestId: "req" }));
    const fail = (status: number, code: string) =>
      new Response(
        JSON.stringify({ error: { code, message: code, requestId: "req" } }),
        { status },
      );
    switch (path) {
      case "/api/auth/csrf":
        return ok({ csrfToken: "csrf" });
      case "/api/auth/login":
        server.sessionLive = true;
        return ok(loginResult());
      case "/api/auth/logout":
        server.sessionLive = false;
        return ok({ ok: true });
      case "/api/auth/refresh":
        return server.sessionLive
          ? ok(loginResult())
          : fail(401, AUTH_ERROR_CODES.UNAUTHENTICATED);
      case "/api/auth/select-tenant": {
        const { tenantId } = JSON.parse(String(init.body)) as {
          tenantId: string;
        };
        server.entries.push(tenantId);
        return server.refuseEntry === null
          ? ok(tenantEntry(tenantId))
          : fail(403, server.refuseEntry);
      }
      default:
        throw new Error(`unexpected request ${path}`);
    }
  }

  /** A fresh document in `tab`: module memory and React state are gone;
   *  the tab's sessionStorage and the shared localStorage survive. */
  async function loadPage(tab: MemoryStorage) {
    cleanup();
    clearTokens();
    vi.stubGlobal("sessionStorage", tab);
    renderProvider();
    await screen.findByTestId("status");
  }

  async function click(name: string) {
    await userEvent.setup().click(await screen.findByRole("button", { name }));
  }

  async function expectTenant(tenantId: string) {
    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("authenticated");
      expect(screen.getByTestId("tenant").textContent).toBe(tenantId);
    });
  }

  beforeEach(async () => {
    const { authApi: real } = await vi.importActual<{
      authApi: typeof authApi;
    }>("../../services/auth");
    vi.mocked(authApi.login).mockImplementation(real.login);
    vi.mocked(authApi.logout).mockImplementation(real.logout);
    vi.mocked(authApi.selectTenant).mockImplementation(real.selectTenant);
    vi.mocked(authApi.leaveTenant).mockImplementation(real.leaveTenant);
    vi.mocked(authApi.refreshSession).mockImplementation(real.refreshSession);
    server = { sessionLive: false, refuseEntry: null, entries: [] };
    local = memoryStorage();
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal(
      "fetch",
      vi.fn((path: string, init: RequestInit) =>
        Promise.resolve(route(path, init)),
      ),
    );
  });

  afterEach(() => {
    cleanup();
    clearTokens();
    vi.unstubAllGlobals();
  });

  it("bootstrap enters the tab's own tenant over a different local hint and the pin", async () => {
    server.sessionLive = true;
    local.setItem(LAST_KEY, TENANT_D);
    await loadPage(memoryStorage({ [TAB_KEY]: TENANT_A }));

    await expectTenant(TENANT_A);
    expect(server.entries).toEqual([TENANT_A]);
    // An automatic restoration is an entry: it writes both layers.
    expect(local.getItem(LAST_KEY)).toBe(TENANT_A);
  });

  it("a new tab restores the most recent tenant and claims it as its own", async () => {
    server.sessionLive = true;
    local.setItem(LAST_KEY, TENANT_A);
    const tab = memoryStorage();
    await loadPage(tab);

    await expectTenant(TENANT_A);
    expect(server.entries).toEqual([TENANT_A]);
    expect(tab.getItem(TAB_KEY)).toBe(TENANT_A);
  });

  it("fresh sign-in enters the pinned tenant despite both hints naming another", async () => {
    local.setItem(LAST_KEY, TENANT_A);
    const tab = memoryStorage({ [TAB_KEY]: TENANT_A });
    await loadPage(tab);
    await click("Sign in");

    await expectTenant(TENANT_D);
    expect(server.entries).toEqual([TENANT_D]);
    expect(tab.getItem(TAB_KEY)).toBe(TENANT_D);
    expect(local.getItem(LAST_KEY)).toBe(TENANT_D);
  });

  it.each([
    AUTH_ERROR_CODES.MFA_ENROLLMENT_REQUIRED,
    AUTH_ERROR_CODES.MFA_STEP_UP_REQUIRED,
    AUTH_ERROR_CODES.TENANT_ACCESS_DENIED,
  ])("an entry answered %s writes neither layer", async (code) => {
    server.refuseEntry = code;
    const tab = memoryStorage();
    await loadPage(tab);
    await click("Sign in");

    await waitFor(() => {
      expect(screen.getByTestId("status").textContent).toBe("authenticated");
    });
    expect(server.entries).toEqual([TENANT_D]);
    expect(tab.getItem(TAB_KEY)).toBeNull();
    expect(local.getItem(LAST_KEY)).toBeNull();
  });

  it("switch → F5 → browser restart keep the switched tenant; signing in again returns to the pin", async () => {
    const tab = memoryStorage();
    await loadPage(tab);
    await click("Sign in");
    await expectTenant(TENANT_D);

    // Opening the picker mutates neither layer.
    await click("Open picker");
    expect(tab.getItem(TAB_KEY)).toBe(TENANT_D);
    expect(local.getItem(LAST_KEY)).toBe(TENANT_D);

    await click("Choose Acme");
    await expectTenant(TENANT_A);
    await loadPage(tab);
    await expectTenant(TENANT_A);

    const restarted = memoryStorage();
    await loadPage(restarted);
    await expectTenant(TENANT_A);

    // Sign-out clears neither layer, yet fresh credentials ignore both.
    await click("Sign out");
    await screen.findByRole("button", { name: "Sign in" });
    expect(restarted.getItem(TAB_KEY)).toBe(TENANT_A);
    expect(local.getItem(LAST_KEY)).toBe(TENANT_A);
    await click("Sign in");
    await expectTenant(TENANT_D);
  });

  it("two tabs restore independently, including across a sign-out in one of them", async () => {
    const tab1 = memoryStorage();
    const tab2 = memoryStorage();
    await loadPage(tab1);
    await click("Sign in");
    await click("Open picker");
    await click("Choose Acme");
    await expectTenant(TENANT_A);

    await loadPage(tab2);
    await expectTenant(TENANT_A);
    await click("Sign out");
    await click("Sign in");
    await expectTenant(TENANT_D);

    // Tab 2's sign-in left tab 1's hint alone: a reload there rides the
    // new session back to Acme, and tab 2 still reloads into Delta.
    expect(tab1.getItem(TAB_KEY)).toBe(TENANT_A);
    await loadPage(tab1);
    await expectTenant(TENANT_A);
    await loadPage(tab2);
    await expectTenant(TENANT_D);
  });
});
