// @vitest-environment jsdom

import type {
  PlatformTokensData,
  SelectTenantData,
} from "@myofficehrm/contracts";
import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import { cleanup, render, waitFor } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  applyTenantEntry,
  applyTokens,
  clearTenantEntry,
  clearTokens,
  onTenantEntryChanged,
  type RefreshedSession,
} from "../../services/api";
import { authApi } from "../../services/auth";
import { AuthProvider, useAuth } from "./auth-context";
import type { AuthContextValue } from "./auth-context";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../services/auth", () => ({
  authApi: {
    refreshSession: vi.fn(),
    login: vi.fn(),
    verifyMfa: vi.fn(),
    selectTenant: vi.fn(),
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

function platformTokens(autoSelectTenantId: string | null): PlatformTokensData {
  return {
    accessToken: "platform-1",
    accessTokenExpiresIn: 900,
    csrfToken: "csrf-1",
    account: ACCOUNT,
    memberships:
      autoSelectTenantId === null
        ? []
        : [
            {
              tenantId: autoSelectTenantId,
              name: "Acme",
              slug: "acme",
              status: "active",
              lastAccessedAt: null,
            },
          ],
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

function apiError(code: string, details?: unknown, status = 403): ApiError {
  return new ApiError({
    code,
    message: code,
    status,
    ...(details === undefined ? {} : { details }),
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

function collectTenantEntries(): {
  entries: Array<string | null>;
  stop: () => void;
} {
  const entries: Array<string | null> = [];
  const stop = onTenantEntryChanged((entry) => {
    entries.push(entry?.tenantId ?? null);
  });
  return { entries, stop };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

let latest: AuthContextValue;

function Probe() {
  latest = useAuth();
  return null;
}

async function renderProvider(session: RefreshedSession | undefined) {
  vi.mocked(authApi.refreshSession).mockResolvedValue(session);
  const rendered = render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
  await waitFor(() => {
    expect(latest.status).not.toBe("booting");
  });
  return rendered;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  clearTokens();
  vi.mocked(authApi.refreshSession).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  clearTokens();
});

describe("AuthProvider automatic tenant entry failure state", () => {
  it("records a TENANT_ACCESS_DENIED auto-entry instead of swallowing it", async () => {
    vi.mocked(authApi.selectTenant).mockRejectedValue(
      apiError(AUTH_ERROR_CODES.TENANT_ACCESS_DENIED),
    );

    await renderProvider({ platform: platformTokens("tenant-1") });

    await waitFor(() => {
      expect(latest.autoEntryFailure).toEqual({
        tenantId: "tenant-1",
        kind: "denied",
      });
    });
    expect(latest.status).toBe("authenticated");
    expect(latest.tenant).toBeNull();
  });

  it("records an unexpected auto-entry transport error with its original error object", async () => {
    const failure = apiError("HTTP_500", undefined, 500);
    vi.mocked(authApi.selectTenant).mockRejectedValue(failure);

    await renderProvider({ platform: platformTokens("tenant-1") });

    await waitFor(() => {
      expect(latest.autoEntryFailure).toEqual({
        tenantId: "tenant-1",
        kind: "error",
        error: failure,
      });
    });
    expect(
      latest.autoEntryFailure?.kind === "error" &&
        latest.autoEntryFailure.error === failure,
    ).toBe(true);
  });

  it("successful auto-entry leaves no failure state", async () => {
    vi.mocked(authApi.selectTenant).mockResolvedValue(tenantEntry("tenant-1"));

    await renderProvider({ platform: platformTokens("tenant-1") });

    await waitFor(() => {
      expect(latest.tenant?.tenantId).toBe("tenant-1");
    });
    expect(latest.autoEntryFailure).toBeNull();
    expect(latest.entryGate).toBeNull();
  });

  const gates = [
    {
      label: "MFA enrollment",
      error: apiError(AUTH_ERROR_CODES.MFA_ENROLLMENT_REQUIRED),
      expected: { kind: "mfa-enrollment", tenantId: "tenant-1" },
    },
    {
      label: "MFA step-up",
      error: apiError(AUTH_ERROR_CODES.MFA_STEP_UP_REQUIRED, {
        mfaChallenge: "challenge-1",
      }),
      expected: {
        kind: "mfa-step-up",
        tenantId: "tenant-1",
        challenge: "challenge-1",
      },
    },
  ];

  for (const gate of gates) {
    it(`${gate.label} is a gate, never an automatic-entry failure`, async () => {
      vi.mocked(authApi.selectTenant).mockRejectedValue(gate.error);

      await renderProvider({ platform: platformTokens("tenant-1") });

      await waitFor(() => {
        expect(latest.entryGate).toEqual(gate.expected);
      });
      expect(latest.autoEntryFailure).toBeNull();
      expect(latest.tenant).toBeNull();
    });
  }

  it("clears the prior automatic failure as soon as a manual entry attempt starts", async () => {
    vi.mocked(authApi.selectTenant).mockRejectedValueOnce(
      apiError(AUTH_ERROR_CODES.TENANT_ACCESS_DENIED),
    );
    await renderProvider({ platform: platformTokens("tenant-1") });
    await waitFor(() => {
      expect(latest.autoEntryFailure?.kind).toBe("denied");
    });

    const manual = deferred<SelectTenantData>();
    vi.mocked(authApi.selectTenant).mockReturnValueOnce(manual.promise);
    let manualPromise!: Promise<unknown>;
    act(() => {
      manualPromise = latest.enterTenant("tenant-manual");
    });

    await waitFor(() => {
      expect(latest.autoEntryFailure).toBeNull();
    });
    manual.resolve(tenantEntry("tenant-manual"));
    await act(async () => {
      await manualPromise;
    });
    expect(latest.tenant?.tenantId).toBe("tenant-manual");
    expect(latest.autoEntryFailure).toBeNull();
  });

  it("a late automatic failure stays inert once a manual attempt has started", async () => {
    const automatic = deferred<SelectTenantData>();
    vi.mocked(authApi.selectTenant).mockReturnValueOnce(automatic.promise);
    await renderProvider({ platform: platformTokens("tenant-1") });
    await waitFor(() => {
      expect(latest.status).toBe("authenticated");
    });

    const manual = deferred<SelectTenantData>();
    vi.mocked(authApi.selectTenant).mockReturnValueOnce(manual.promise);
    let manualPromise!: Promise<unknown>;
    act(() => {
      manualPromise = latest.enterTenant("tenant-manual");
    });

    automatic.reject(apiError(AUTH_ERROR_CODES.TENANT_ACCESS_DENIED));
    await act(async () => {
      await Promise.resolve();
    });
    expect(latest.autoEntryFailure).toBeNull();

    manual.resolve(tenantEntry("tenant-manual"));
    await act(async () => {
      await manualPromise;
    });
    expect(latest.tenant?.tenantId).toBe("tenant-manual");
    expect(latest.autoEntryFailure).toBeNull();
  });

  it("a late automatic success stays inert once a manual attempt has started", async () => {
    const automatic = deferred<SelectTenantData>();
    vi.mocked(authApi.selectTenant).mockReturnValueOnce(automatic.promise);
    const collected = collectTenantEntries();
    try {
      await renderProvider({ platform: platformTokens("tenant-1") });
      await waitFor(() => {
        expect(latest.status).toBe("authenticated");
      });

      const manual = deferred<SelectTenantData>();
      vi.mocked(authApi.selectTenant).mockReturnValueOnce(manual.promise);
      let manualPromise!: Promise<unknown>;
      act(() => {
        manualPromise = latest.enterTenant("tenant-manual");
      });

      automatic.resolve(tenantEntry("tenant-1"));
      await act(async () => {
        await flushMicrotasks();
      });

      expect(latest.tenant).toBeNull();
      expect(collected.entries).not.toContain("tenant-1");

      manual.resolve(tenantEntry("tenant-manual"));
      await act(async () => {
        await manualPromise;
      });
      expect(latest.tenant?.tenantId).toBe("tenant-manual");
      expect(collected.entries).toContain("tenant-manual");
      expect(collected.entries).not.toContain("tenant-1");
    } finally {
      collected.stop();
    }
  });

  it("a late automatic success stays inert after fresh session adoption", async () => {
    const automatic = deferred<SelectTenantData>();
    vi.mocked(authApi.selectTenant).mockReturnValueOnce(automatic.promise);
    const collected = collectTenantEntries();
    try {
      await renderProvider({ platform: platformTokens("tenant-1") });
      await waitFor(() => {
        expect(latest.status).toBe("authenticated");
      });

      vi.mocked(authApi.login).mockResolvedValue({
        ...platformTokens(null),
        mfaRequired: false,
      });
      await act(async () => {
        await latest.signIn("admin@example.test", "password");
      });

      automatic.resolve(tenantEntry("tenant-1"));
      await act(async () => {
        await flushMicrotasks();
      });

      expect(latest.status).toBe("authenticated");
      expect(latest.tenant).toBeNull();
      expect(collected.entries).not.toContain("tenant-1");
    } finally {
      collected.stop();
    }
  });

  it("a late automatic success stays inert after sign-out", async () => {
    const automatic = deferred<SelectTenantData>();
    vi.mocked(authApi.selectTenant).mockReturnValueOnce(automatic.promise);
    const collected = collectTenantEntries();
    try {
      await renderProvider({ platform: platformTokens("tenant-1") });
      await waitFor(() => {
        expect(latest.status).toBe("authenticated");
      });

      vi.mocked(authApi.logout).mockResolvedValue(undefined);
      await act(async () => {
        await latest.signOut();
      });
      expect(latest.status).toBe("unauthenticated");

      automatic.resolve(tenantEntry("tenant-1"));
      await act(async () => {
        await flushMicrotasks();
      });

      expect(latest.status).toBe("unauthenticated");
      expect(latest.tenant).toBeNull();
      expect(collected.entries).not.toContain("tenant-1");
    } finally {
      collected.stop();
    }
  });

  it("a late automatic gate stays inert once a manual attempt has started", async () => {
    const automatic = deferred<SelectTenantData>();
    vi.mocked(authApi.selectTenant).mockReturnValueOnce(automatic.promise);
    await renderProvider({ platform: platformTokens("tenant-1") });
    await waitFor(() => {
      expect(latest.status).toBe("authenticated");
    });

    const manual = deferred<SelectTenantData>();
    vi.mocked(authApi.selectTenant).mockReturnValueOnce(manual.promise);
    let manualPromise!: Promise<unknown>;
    act(() => {
      manualPromise = latest.enterTenant("tenant-manual");
    });

    automatic.reject(
      apiError(AUTH_ERROR_CODES.MFA_STEP_UP_REQUIRED, {
        mfaChallenge: "stale-challenge",
      }),
    );
    await act(async () => {
      await flushMicrotasks();
    });

    expect(latest.entryGate).toBeNull();
    expect(latest.tenant).toBeNull();

    manual.resolve(tenantEntry("tenant-manual"));
    await act(async () => {
      await manualPromise;
    });
    expect(latest.tenant?.tenantId).toBe("tenant-manual");
    expect(latest.entryGate).toBeNull();
  });

  it("a late automatic gate stays inert after fresh session adoption", async () => {
    const automatic = deferred<SelectTenantData>();
    vi.mocked(authApi.selectTenant).mockReturnValueOnce(automatic.promise);
    await renderProvider({ platform: platformTokens("tenant-1") });
    await waitFor(() => {
      expect(latest.status).toBe("authenticated");
    });

    vi.mocked(authApi.login).mockResolvedValue({
      ...platformTokens(null),
      mfaRequired: false,
    });
    await act(async () => {
      await latest.signIn("admin@example.test", "password");
    });

    automatic.reject(
      apiError(AUTH_ERROR_CODES.MFA_STEP_UP_REQUIRED, {
        mfaChallenge: "stale-challenge",
      }),
    );
    await act(async () => {
      await flushMicrotasks();
    });

    expect(latest.entryGate).toBeNull();
    expect(latest.tenant).toBeNull();
    expect(latest.autoEntryFailure).toBeNull();
  });

  it("a late automatic failure stays inert after fresh session adoption", async () => {
    const automatic = deferred<SelectTenantData>();
    vi.mocked(authApi.selectTenant).mockReturnValueOnce(automatic.promise);
    await renderProvider({ platform: platformTokens("tenant-1") });
    await waitFor(() => {
      expect(latest.status).toBe("authenticated");
    });

    vi.mocked(authApi.login).mockResolvedValue({
      ...platformTokens(null),
      mfaRequired: false,
    });
    await act(async () => {
      await latest.signIn("admin@example.test", "password");
    });

    automatic.reject(apiError(AUTH_ERROR_CODES.TENANT_ACCESS_DENIED));
    await act(async () => {
      await Promise.resolve();
    });
    expect(latest.autoEntryFailure).toBeNull();
    expect(latest.status).toBe("authenticated");
  });

  it("fresh platform-session adoption clears the prior automatic failure", async () => {
    vi.mocked(authApi.selectTenant).mockRejectedValue(
      apiError(AUTH_ERROR_CODES.TENANT_ACCESS_DENIED),
    );
    await renderProvider({ platform: platformTokens("tenant-1") });
    await waitFor(() => {
      expect(latest.autoEntryFailure?.kind).toBe("denied");
    });

    vi.mocked(authApi.login).mockResolvedValue({
      ...platformTokens(null),
      mfaRequired: false,
    });
    await act(async () => {
      await latest.signIn("admin@example.test", "password");
    });

    expect(latest.autoEntryFailure).toBeNull();
    expect(latest.status).toBe("authenticated");
  });

  it("sign-out clears the automatic failure with the session", async () => {
    vi.mocked(authApi.selectTenant).mockRejectedValue(
      apiError(AUTH_ERROR_CODES.TENANT_ACCESS_DENIED),
    );
    await renderProvider({ platform: platformTokens("tenant-1") });
    await waitFor(() => {
      expect(latest.autoEntryFailure?.kind).toBe("denied");
    });

    vi.mocked(authApi.logout).mockResolvedValue(undefined);
    await act(async () => {
      await latest.signOut();
    });

    expect(latest.status).toBe("unauthenticated");
    expect(latest.autoEntryFailure).toBeNull();
  });

  it("the unauthenticated transition wins over a late automatic failure", async () => {
    const automatic = deferred<SelectTenantData>();
    vi.mocked(authApi.selectTenant).mockReturnValue(automatic.promise);
    applyTokens({ accessToken: "held", csrfToken: "held-csrf" });
    await renderProvider({ platform: platformTokens("tenant-1") });
    await waitFor(() => {
      expect(latest.status).toBe("authenticated");
    });

    act(() => {
      clearTokens();
    });
    await waitFor(() => {
      expect(latest.status).toBe("unauthenticated");
    });
    automatic.reject(apiError(AUTH_ERROR_CODES.TENANT_ACCESS_DENIED));
    await act(async () => {
      await Promise.resolve();
    });

    expect(latest.status).toBe("unauthenticated");
    expect(latest.autoEntryFailure).toBeNull();
  });

  it("keeps the failure object stable across unrelated rerenders", async () => {
    vi.mocked(authApi.selectTenant).mockRejectedValue(
      apiError(AUTH_ERROR_CODES.TENANT_ACCESS_DENIED),
    );
    const rendered = await renderProvider({
      platform: platformTokens("tenant-1"),
    });
    await waitFor(() => {
      expect(latest.autoEntryFailure?.kind).toBe("denied");
    });
    const first = latest.autoEntryFailure;

    rendered.rerender(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );

    expect(latest.autoEntryFailure).toBe(first);
  });
});

describe("AuthProvider tenant-entry invalidation and fan-out contract", () => {
  it("an in-flight entry stays inert when switchTenant supersedes it", async () => {
    const collected = collectTenantEntries();
    try {
      await renderProvider({
        platform: platformTokens(null),
        tenant: tenantEntry("tenant-1"),
      });
      expect(latest.tenant?.tenantId).toBe("tenant-1");

      const pendingEntry = deferred<SelectTenantData>();
      vi.mocked(authApi.selectTenant).mockReturnValueOnce(pendingEntry.promise);
      let entryPromise!: Promise<unknown>;
      act(() => {
        entryPromise = latest.enterTenant("tenant-2");
      });

      act(() => {
        latest.switchTenant();
      });
      expect(latest.tenant).toBeNull();
      expect(authApi.leaveTenant).toHaveBeenCalledTimes(1);

      pendingEntry.resolve(tenantEntry("tenant-2"));
      let result: unknown;
      await act(async () => {
        result = await entryPromise;
      });

      expect(result).toEqual({ kind: "superseded" });
      expect(latest.tenant).toBeNull();
      expect(collected.entries).not.toContain("tenant-2");
    } finally {
      collected.stop();
    }
  });

  it("observes external tenant clears while ignoring direct non-null fan-outs", async () => {
    const collected = collectTenantEntries();
    try {
      await renderProvider({
        platform: platformTokens(null),
        tenant: tenantEntry("tenant-1"),
      });
      expect(latest.tenant?.tenantId).toBe("tenant-1");

      await act(async () => {
        applyTenantEntry(tenantEntry("tenant-external"));
        await flushMicrotasks();
      });
      // The direct application really did fan out, but successful entries
      // are written by their orchestrating path and must not reorder context.
      expect(collected.entries).toEqual(["tenant-external"]);
      expect(latest.tenant?.tenantId).toBe("tenant-1");

      await act(async () => {
        clearTenantEntry();
        await flushMicrotasks();
      });
      // A null fan-out is externally owned (for example, refresh re-entry was
      // refused), so the provider must observe it and drop the entered tenant.
      expect(collected.entries).toEqual(["tenant-external", null]);
      expect(latest.tenant).toBeNull();
    } finally {
      collected.stop();
    }
  });
});
