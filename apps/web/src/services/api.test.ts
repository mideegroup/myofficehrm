import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  api,
  applyTenantEntry,
  applyTokens,
  clearTokens,
  CLIENT_ERROR_CODES,
  isConcurrentModificationApiError,
  isPlatformPath,
  onSessionCleared,
  onTenantEntryChanged,
  type ConcurrentModificationApiError,
} from "./api";
import { authApi } from "./auth";

/**
 * Transport-canon tests for the api client (P1-T9, `08` §7 "tests
 * exist"): envelope unwrap, request-id surfacing, error-code mapping,
 * the memory-held credential posture, CSRF/refresh recovery, and the
 * single-flight refresh that keeps concurrent 401s from racing the
 * rotating credential.
 *
 * `fetch` is stubbed per test; `clearTokens()` resets the module-held
 * session between cases.
 */

/** The PLATFORM token set (login / refresh — adr/0008). */
const TOKENS = {
  accessToken: "access-1",
  accessTokenExpiresIn: 900,
  csrfToken: "csrf-1",
  account: {
    id: "a1",
    email: "a@b.test",
    emailVerified: true,
    recoveryEmail: null,
    recoveryEmailVerified: false,
    pendingPrimaryEmail: null,
    displayName: "A",
    status: "active",
    mfaEnabled: false,
  },
  memberships: [],
  autoSelectTenantId: null,
};

/** A select-tenant answer — the TENANT token for one tenant. */
function entry(accessToken: string) {
  return {
    accessToken,
    accessTokenExpiresIn: 900,
    tenantId: "t1",
    tenantSlug: "acme",
    tenantName: "Acme",
    tenantSessionId: "ts1",
    principal: {
      id: "u1",
      email: "a@b.test",
      displayName: "A",
      status: "active",
    },
    passwordChangeRequired: false,
  };
}

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function dataEnvelope(data: unknown): unknown {
  return { data, requestId: "req-1" };
}

function errorEnvelope(code: string, message = "nope"): unknown {
  return { error: { code, message, requestId: "req-err" } };
}

/** One fetch call's RequestInfo + headers, typed loosely for asserts. */
function callAt(
  fetchMock: ReturnType<typeof vi.fn>,
  index: number,
): {
  url: string;
  headers: Headers;
  method: string;
  body: string | undefined;
} {
  const [input, init] = fetchMock.mock.calls[index] as [string, RequestInit];
  return {
    url: input,
    headers: new Headers(init?.headers),
    method: init?.method ?? "GET",
    body: typeof init?.body === "string" ? init.body : undefined,
  };
}

function lastCall(
  fetchMock: ReturnType<typeof vi.fn>,
): ReturnType<typeof callAt> {
  return callAt(fetchMock, fetchMock.mock.calls.length - 1);
}

beforeEach(() => {
  clearTokens();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("envelope + transport canon", () => {
  it("unwraps DataEnvelope and surfaces the requestId", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(200, dataEnvelope({ ok: true })));
    vi.stubGlobal("fetch", fetchMock);

    const { data, requestId } = await api<{ ok: boolean }>("/health");
    expect(data).toEqual({ ok: true });
    expect(requestId).toBe("req-1");
    expect(lastCall(fetchMock).url).toBe("/api/health");
    expect(lastCall(fetchMock).method).toBe("GET");
  });

  it("maps the error envelope to ApiError (code/status/requestId/details)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(403, {
          error: {
            code: AUTH_ERROR_CODES.PERMISSION_DENIED,
            message: "Missing required permission",
            details: { required: ["x:y"] },
            requestId: "req-403",
          },
        }),
      ),
    );

    const caught = await api("/auth/me").then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(ApiError);
    const err = caught as ApiError;
    expect(err.is(AUTH_ERROR_CODES.PERMISSION_DENIED)).toBe(true);
    expect(err.status).toBe(403);
    expect(err.requestId).toBe("req-403");
    expect(err.details).toEqual({ required: ["x:y"] });
  });

  it("carries Retry-After seconds on a 429", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(429, errorEnvelope(AUTH_ERROR_CODES.RATE_LIMITED), {
          "Retry-After": "42",
        }),
      ),
    );

    const err = (await api("/x").then(
      () => undefined,
      (error: unknown) => error,
    )) as ApiError;
    expect(err.is(AUTH_ERROR_CODES.RATE_LIMITED)).toBe(true);
    expect(err.retryAfterSeconds).toBe(42);
  });

  it("NETWORK_ERROR when fetch rejects (no envelope ever produced)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("fetch failed")),
    );

    const err = (await api("/x").then(
      () => undefined,
      (error: unknown) => error,
    )) as ApiError;
    expect(err.is(CLIENT_ERROR_CODES.NETWORK_ERROR)).toBe(true);
    expect(err.status).toBe(0);
  });

  it("PROTOCOL_ERROR on a non-envelope 200", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(200, { not: "enveloped" })),
    );

    const err = (await api("/x").then(
      () => undefined,
      (error: unknown) => error,
    )) as ApiError;
    expect(err.is(CLIENT_ERROR_CODES.PROTOCOL_ERROR)).toBe(true);
  });
});

describe("credential posture (D7)", () => {
  it("sends no Authorization before a session exists", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(200, dataEnvelope({ ok: true })));
    vi.stubGlobal("fetch", fetchMock);

    await api("/x");
    const { headers } = lastCall(fetchMock);
    expect(headers.get("Authorization")).toBeNull();
    expect(headers.get("X-CSRF-Token")).toBeNull();
  });

  it("sends the TENANT Bearer + X-CSRF-Token + Idempotency-Key on tenant routes", async () => {
    applyTokens(TOKENS);
    applyTenantEntry(entry("tenant-1"));
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(200, dataEnvelope({ ok: true })));
    vi.stubGlobal("fetch", fetchMock);

    await api("/x", { method: "POST", body: { a: 1 } });
    const { headers } = lastCall(fetchMock);
    expect(headers.get("Authorization")).toBe("Bearer tenant-1");
    expect(headers.get("X-CSRF-Token")).toBe("csrf-1");
    expect(headers.get("Idempotency-Key")).toBeTruthy();
    expect(headers.get("Content-Type")).toBe("application/json");
  });

  it("audiences never cross: @PlatformScope paths carry the platform token, tenant paths never do", async () => {
    applyTokens(TOKENS);
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(jsonResponse(200, dataEnvelope({ ok: true }))),
      );
    vi.stubGlobal("fetch", fetchMock);

    await api("/auth/memberships");
    expect(lastCall(fetchMock).headers.get("Authorization")).toBe(
      "Bearer access-1",
    );
    // No tenant entered → a tenant route carries no bearer at all.
    await api("/employees");
    expect(lastCall(fetchMock).headers.get("Authorization")).toBeNull();
    expect(isPlatformPath("/auth/select-tenant")).toBe(true);
    expect(isPlatformPath("/auth/mfa/step-up")).toBe(true);
    // PR-D — every Account Security endpoint is platform-audience: a
    // tenant token there would be an audience-misuse rejection (adr/0008).
    expect(isPlatformPath("/auth/account")).toBe(true);
    expect(isPlatformPath("/auth/email/change/request")).toBe(true);
    expect(isPlatformPath("/auth/email/change/confirm")).toBe(true);
    expect(isPlatformPath("/auth/email/request-verify")).toBe(true);
    expect(isPlatformPath("/auth/recovery-email")).toBe(true);
    expect(isPlatformPath("/auth/recovery-email/remove")).toBe(true);
    expect(isPlatformPath("/auth/change-password")).toBe(true);
    expect(isPlatformPath("/auth/mfa/disable")).toBe(true);
    expect(isPlatformPath("/auth/me")).toBe(false);
    expect(isPlatformPath("/auth/sessions")).toBe(false);
  });

  it("clearTokens ends the credential state and notifies listeners", async () => {
    applyTokens(TOKENS);
    const listener = vi.fn();
    const off = onSessionCleared(listener);
    clearTokens();
    off();

    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(200, dataEnvelope({ ok: true })));
    vi.stubGlobal("fetch", fetchMock);
    await api("/x", { method: "POST", body: {} });
    expect(lastCall(fetchMock).headers.get("Authorization")).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("single-flight refresh", () => {
  it("refused tenant re-entry notifies the UI without ending the platform session", async () => {
    applyTokens(TOKENS);
    applyTenantEntry(entry("expired"));
    const changed = vi.fn();
    const cleared = vi.fn();
    const offTenant = onTenantEntryChanged(changed);
    const offSession = onSessionCleared(cleared);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      )
      .mockResolvedValueOnce(jsonResponse(200, dataEnvelope(TOKENS)))
      .mockResolvedValueOnce(
        jsonResponse(403, errorEnvelope(AUTH_ERROR_CODES.TENANT_ACCESS_DENIED)),
      );
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(api("/employees")).rejects.toMatchObject({ status: 401 });
      expect(changed).toHaveBeenCalledWith(null);
      expect(cleared).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      offTenant();
      offSession();
    }
  });
  it("a 401 on a tenant route refreshes the platform session, re-selects the live tenant session, then retries", async () => {
    applyTokens(TOKENS);
    applyTenantEntry(entry("expired"));
    const fetchMock = vi
      .fn()
      // original call → expired tenant token
      .mockResolvedValueOnce(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      )
      // the platform refresh (csrf already held → no /auth/csrf mint)
      .mockResolvedValueOnce(
        jsonResponse(200, dataEnvelope({ ...TOKENS, accessToken: "access-2" })),
      )
      // re-select with the live tenantSessionId
      .mockResolvedValueOnce(jsonResponse(200, dataEnvelope(entry("tenant-2"))))
      // retried original
      .mockResolvedValueOnce(jsonResponse(200, dataEnvelope({ ok: true })));
    vi.stubGlobal("fetch", fetchMock);

    const { data } = await api<{ ok: boolean }>("/x");
    expect(data).toEqual({ ok: true });
    const calls = fetchMock.mock.calls.map(([input]) => input as string);
    expect(calls).toEqual([
      "/api/x",
      "/api/auth/refresh",
      "/api/auth/select-tenant",
      "/api/x",
    ]);
    const reselect = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(JSON.parse(String(reselect[1].body))).toEqual({
      tenantId: "t1",
      tenantSessionId: "ts1",
    });
    expect(new Headers(reselect[1].headers).get("Authorization")).toBe(
      "Bearer access-2",
    );
    expect(lastCall(fetchMock).headers.get("Authorization")).toBe(
      "Bearer tenant-2",
    );
  });

  it("a refresh-time re-entry that loses to a newer explicit entry stays inert", async () => {
    applyTokens(TOKENS);
    applyTenantEntry(entry("expired"));
    let finishReselect!: (response: Response) => void;
    const reselectAnswer = new Promise<Response>((resolve) => {
      finishReselect = resolve;
    });
    const fetchMock = vi.fn((input: string) => {
      if (input === "/api/x") {
        return Promise.resolve(
          jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
        );
      }
      if (input === "/api/auth/refresh") {
        return Promise.resolve(
          jsonResponse(
            200,
            dataEnvelope({ ...TOKENS, accessToken: "access-2" }),
          ),
        );
      }
      if (input === "/api/auth/select-tenant") {
        return reselectAnswer;
      }
      return Promise.resolve(jsonResponse(200, dataEnvelope({ ok: true })));
    });
    vi.stubGlobal("fetch", fetchMock);

    const request = api("/x");
    // Let the original 401 → refresh → re-select chain reach its pending
    // re-select before a newer user entry wins the credential slot.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      fetchMock.mock.calls.some(
        ([input]) => input === "/api/auth/select-tenant",
      ),
    ).toBe(true);

    const newerEntry = {
      ...entry("tenant-explicit"),
      tenantId: "t2",
      tenantSlug: "beta",
      tenantName: "Beta",
      tenantSessionId: "ts-explicit",
    };
    const changed = vi.fn();
    const offTenant = onTenantEntryChanged(changed);
    try {
      applyTenantEntry(newerEntry);
      finishReselect(jsonResponse(200, dataEnvelope(entry("tenant-reselect"))));

      await expect(request).rejects.toMatchObject({
        status: 401,
        code: AUTH_ERROR_CODES.UNAUTHENTICATED,
      });
      expect(changed).toHaveBeenCalledTimes(1);
      expect(changed).toHaveBeenCalledWith(newerEntry);
      expect(changed).not.toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: "t1" }),
      );
      // Because the re-entry was stale, refresh is platform-only for this
      // caller; the OLD tenant request must not retry under the NEW tenant.
      expect(
        fetchMock.mock.calls.filter(([input]) => input === "/api/x"),
      ).toHaveLength(1);
    } finally {
      offTenant();
    }
  });

  it("a rejected refresh-time re-entry that lost to a newer explicit entry does not clear the newer credential", async () => {
    applyTokens(TOKENS);
    applyTenantEntry(entry("expired"));
    let finishReselect!: (response: Response) => void;
    const reselectAnswer = new Promise<Response>((resolve) => {
      finishReselect = resolve;
    });
    const fetchMock = vi.fn((input: string) => {
      if (input === "/api/x") {
        return Promise.resolve(
          jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
        );
      }
      if (input === "/api/auth/refresh") {
        return Promise.resolve(
          jsonResponse(
            200,
            dataEnvelope({ ...TOKENS, accessToken: "access-2" }),
          ),
        );
      }
      if (input === "/api/auth/select-tenant") {
        return reselectAnswer;
      }
      return Promise.resolve(jsonResponse(200, dataEnvelope({ ok: true })));
    });
    vi.stubGlobal("fetch", fetchMock);

    const request = api("/x");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      fetchMock.mock.calls.some(
        ([input]) => input === "/api/auth/select-tenant",
      ),
    ).toBe(true);

    const newerEntry = {
      ...entry("tenant-explicit"),
      tenantId: "t2",
      tenantSlug: "beta",
      tenantName: "Beta",
      tenantSessionId: "ts-explicit",
    };
    const changed = vi.fn();
    const offTenant = onTenantEntryChanged(changed);
    try {
      applyTenantEntry(newerEntry);
      finishReselect(
        jsonResponse(403, errorEnvelope(AUTH_ERROR_CODES.TENANT_ACCESS_DENIED)),
      );

      await expect(request).rejects.toMatchObject({
        status: 401,
        code: AUTH_ERROR_CODES.UNAUTHENTICATED,
      });
      expect(changed).toHaveBeenCalledTimes(1);
      expect(changed).toHaveBeenCalledWith(newerEntry);
      expect(changed).not.toHaveBeenCalledWith(null);

      await api("/later");
      expect(lastCall(fetchMock).headers.get("Authorization")).toBe(
        "Bearer tenant-explicit",
      );
    } finally {
      offTenant();
    }
  });

  it("parallel 401s converge on ONE refresh — never race the rotation", async () => {
    applyTokens(TOKENS);
    applyTenantEntry(entry("expired"));
    const fetchMock = vi.fn((input: string) => {
      if (input === "/api/auth/refresh") {
        return new Promise((resolve) =>
          setTimeout(
            () =>
              resolve(
                jsonResponse(
                  200,
                  dataEnvelope({ ...TOKENS, accessToken: "access-2" }),
                ),
              ),
            10,
          ),
        );
      }
      if (input === "/api/auth/select-tenant") {
        return Promise.resolve(
          jsonResponse(200, dataEnvelope(entry("tenant-2"))),
        );
      }
      return Promise.resolve(
        fetchMock.mock.calls.filter(([u]) => u === input).length === 1
          ? jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED))
          : jsonResponse(200, dataEnvelope({ ok: true })),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const [a, b] = await Promise.all([api("/a"), api("/b")]);
    expect(a.data).toEqual({ ok: true });
    expect(b.data).toEqual({ ok: true });
    const urls = fetchMock.mock.calls.map(([input]) => input);
    expect(urls.filter((u) => u === "/api/auth/refresh")).toHaveLength(1);
    expect(urls.filter((u) => u === "/api/auth/select-tenant")).toHaveLength(1);
  });

  it("a failed refresh clears state, notifies, and surfaces the original error", async () => {
    applyTokens(TOKENS);
    applyTenantEntry(entry("tenant-1"));
    const listener = vi.fn();
    onSessionCleared(listener);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      )
      .mockResolvedValueOnce(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      );
    vi.stubGlobal("fetch", fetchMock);

    const err = (await api("/x").then(
      () => undefined,
      (error: unknown) => error,
    )) as ApiError;
    expect(err.is(AUTH_ERROR_CODES.UNAUTHENTICATED)).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("credential routes opt out — INVALID_CREDENTIALS never triggers refresh", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.INVALID_CREDENTIALS)),
      );
    vi.stubGlobal("fetch", fetchMock);

    const err = (await api("/auth/login", {
      method: "POST",
      body: { email: "a@b.test", password: "x" },
      refreshOnUnauthenticated: false,
    }).then(
      () => undefined,
      (error: unknown) => error,
    )) as ApiError;
    expect(err.is(AUTH_ERROR_CODES.INVALID_CREDENTIALS)).toBe(true);
    const urls = fetchMock.mock.calls.map(([input]) => input as string);
    expect(urls).toEqual(["/api/auth/login"]);
  });

  it("login opts exact UNAUTHENTICATED out of bearer refresh", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      );
    vi.stubGlobal("fetch", fetchMock);

    const err = (await authApi.login({ email: "a@b.test", password: "x" }).then(
      () => undefined,
      (error: unknown) => error,
    )) as ApiError;

    expect(err.is(AUTH_ERROR_CODES.UNAUTHENTICATED)).toBe(true);
    expect(fetchMock.mock.calls.map(([input]) => input as string)).toEqual([
      "/api/auth/login",
    ]);
  });

  it("change-password opts exact UNAUTHENTICATED out of bearer refresh", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      );
    vi.stubGlobal("fetch", fetchMock);

    const err = (await authApi
      .changePassword({ currentPassword: "old", newPassword: "new" })
      .then(
        () => undefined,
        (error: unknown) => error,
      )) as ApiError;

    expect(err.is(AUTH_ERROR_CODES.UNAUTHENTICATED)).toBe(true);
    expect(fetchMock.mock.calls.map(([input]) => input as string)).toEqual([
      "/api/auth/change-password",
    ]);
  });

  it("a cold bootstrap mints csrf first, then refreshes over the cookie", async () => {
    // Fresh page load: cookie-held refresh credential, empty memory.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(200, dataEnvelope({ csrfToken: "csrf-new" })),
      )
      .mockResolvedValueOnce(jsonResponse(200, dataEnvelope(TOKENS)));
    vi.stubGlobal("fetch", fetchMock);

    const { refreshSession } = await import("./api");
    const session = await refreshSession();
    expect(session?.platform.accessToken).toBe("access-1");
    // No tenant was entered on a cold load — nothing to re-select.
    expect(session?.tenant).toBeUndefined();
    const urls = fetchMock.mock.calls.map(([input]) => input as string);
    expect(urls).toEqual(["/api/auth/csrf", "/api/auth/refresh"]);
    expect(lastCall(fetchMock).headers.get("X-CSRF-Token")).toBe("csrf-new");
  });
});

describe("platform-session entry operations refresh recovery", () => {
  it("selectTenant leaves tenant credential application to the generation-checked entry orchestrator", async () => {
    applyTokens(TOKENS);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(200, dataEnvelope(entry("tenant-1"))),
      );
    vi.stubGlobal("fetch", fetchMock);
    const changed = vi.fn();
    const stop = onTenantEntryChanged(changed);
    try {
      const selected = await authApi.selectTenant("t1");

      expect(selected.tenantId).toBe("t1");
      expect(changed).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  it("selectTenant answers 401/UNAUTHENTICATED with one refresh and one retry (new bearer, same idempotency key)", async () => {
    applyTokens(TOKENS);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          200,
          dataEnvelope({
            ...TOKENS,
            accessToken: "platform-2",
            csrfToken: "csrf-2",
          }),
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, dataEnvelope(entry("tenant-2"))),
      );
    vi.stubGlobal("fetch", fetchMock);

    const selected = await authApi.selectTenant("t1");

    expect(selected.tenantId).toBe("t1");
    const urls = fetchMock.mock.calls.map(([input]) => input as string);
    expect(urls).toEqual([
      "/api/auth/select-tenant",
      "/api/auth/refresh",
      "/api/auth/select-tenant",
    ]);
    const first = callAt(fetchMock, 0);
    const retry = callAt(fetchMock, 2);
    expect(first.headers.get("Authorization")).toBe("Bearer access-1");
    expect(retry.headers.get("Authorization")).toBe("Bearer platform-2");
    expect(JSON.parse(first.body ?? "{}")).toEqual({ tenantId: "t1" });
    expect(JSON.parse(retry.body ?? "{}")).toEqual({ tenantId: "t1" });
    const firstKey = first.headers.get("Idempotency-Key");
    expect(firstKey).toBeTruthy();
    expect(retry.headers.get("Idempotency-Key")).toBe(firstKey);
  });

  it("composes one CSRF re-mint with one bearer refresh when CSRF fails first", async () => {
    applyTokens(TOKENS);
    const fetchMock = vi
      .fn()
      // Original select: the cookie pair rotated under this tab.
      .mockResolvedValueOnce(
        jsonResponse(403, errorEnvelope(AUTH_ERROR_CODES.CSRF_FAILED)),
      )
      // Bounded CSRF recovery.
      .mockResolvedValueOnce(
        jsonResponse(200, dataEnvelope({ csrfToken: "csrf-2" })),
      )
      // The retried request passes CSRF but proves the bearer is expired.
      .mockResolvedValueOnce(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      )
      // Exactly one bearer refresh; refresh rotates both bearer and csrf.
      .mockResolvedValueOnce(
        jsonResponse(
          200,
          dataEnvelope({
            ...TOKENS,
            accessToken: "platform-2",
            csrfToken: "csrf-3",
          }),
        ),
      )
      // Final retry carries both refreshed credentials.
      .mockResolvedValueOnce(
        jsonResponse(200, dataEnvelope(entry("tenant-2"))),
      );
    vi.stubGlobal("fetch", fetchMock);

    const selected = await authApi.selectTenant("t1");

    expect(selected.tenantId).toBe("t1");
    const urls = fetchMock.mock.calls.map(([input]) => input as string);
    expect(urls).toEqual([
      "/api/auth/select-tenant",
      "/api/auth/csrf",
      "/api/auth/select-tenant",
      "/api/auth/refresh",
      "/api/auth/select-tenant",
    ]);
    const first = callAt(fetchMock, 0);
    const csrfRetry = callAt(fetchMock, 2);
    const finalRetry = callAt(fetchMock, 4);
    const key = first.headers.get("Idempotency-Key");
    expect(key).toBeTruthy();
    expect(csrfRetry.headers.get("Idempotency-Key")).toBe(key);
    expect(finalRetry.headers.get("Idempotency-Key")).toBe(key);
    expect(csrfRetry.headers.get("Authorization")).toBe("Bearer access-1");
    expect(csrfRetry.headers.get("X-CSRF-Token")).toBe("csrf-2");
    expect(finalRetry.headers.get("Authorization")).toBe("Bearer platform-2");
    expect(finalRetry.headers.get("X-CSRF-Token")).toBe("csrf-3");
    expect(JSON.parse(finalRetry.body ?? "{}")).toEqual({ tenantId: "t1" });
  });

  it("composes one bearer refresh with one CSRF re-mint when the rotated pair fails after refresh", async () => {
    applyTokens(TOKENS);
    const fetchMock = vi
      .fn()
      // Original select: expired bearer.
      .mockResolvedValueOnce(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      )
      // Exactly one bearer refresh; it rotates the csrf pair too.
      .mockResolvedValueOnce(
        jsonResponse(
          200,
          dataEnvelope({
            ...TOKENS,
            accessToken: "platform-2",
            csrfToken: "csrf-2",
          }),
        ),
      )
      // Another tab rotated the cookie pair before this retry reached the api.
      .mockResolvedValueOnce(
        jsonResponse(403, errorEnvelope(AUTH_ERROR_CODES.CSRF_FAILED)),
      )
      // Exactly one CSRF recovery — it must not reset the bearer budget.
      .mockResolvedValueOnce(
        jsonResponse(200, dataEnvelope({ csrfToken: "csrf-3" })),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, dataEnvelope(entry("tenant-2"))),
      );
    vi.stubGlobal("fetch", fetchMock);

    const selected = await authApi.selectTenant("t1");

    expect(selected.tenantId).toBe("t1");
    const urls = fetchMock.mock.calls.map(([input]) => input as string);
    expect(urls).toEqual([
      "/api/auth/select-tenant",
      "/api/auth/refresh",
      "/api/auth/select-tenant",
      "/api/auth/csrf",
      "/api/auth/select-tenant",
    ]);
    const first = callAt(fetchMock, 0);
    const finalRetry = callAt(fetchMock, 4);
    expect(finalRetry.headers.get("Idempotency-Key")).toBe(
      first.headers.get("Idempotency-Key"),
    );
    expect(finalRetry.headers.get("Authorization")).toBe("Bearer platform-2");
    expect(finalRetry.headers.get("X-CSRF-Token")).toBe("csrf-3");
  });

  it("preserves a stepUpMfa recovery-code payload through refresh and retry", async () => {
    applyTokens(TOKENS);
    const payload = {
      challenge: "challenge-1",
      recoveryCode: "rk-9f4a-27bc",
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          200,
          dataEnvelope({
            ...TOKENS,
            accessToken: "platform-2",
            csrfToken: "csrf-2",
          }),
        ),
      )
      .mockResolvedValueOnce(jsonResponse(200, dataEnvelope(null)));
    vi.stubGlobal("fetch", fetchMock);

    await authApi.stepUpMfa(payload);

    const urls = fetchMock.mock.calls.map(([input]) => input as string);
    expect(urls).toEqual([
      "/api/auth/mfa/step-up",
      "/api/auth/refresh",
      "/api/auth/mfa/step-up",
    ]);
    const first = callAt(fetchMock, 0);
    const retry = callAt(fetchMock, 2);
    expect(JSON.parse(first.body ?? "{}")).toEqual(payload);
    expect(JSON.parse(retry.body ?? "{}")).toEqual(payload);
    expect(JSON.parse(retry.body ?? "{}")).not.toHaveProperty("code");
    expect(retry.headers.get("Authorization")).toBe("Bearer platform-2");
    expect(retry.headers.get("Idempotency-Key")).toBe(
      first.headers.get("Idempotency-Key"),
    );
  });

  const platformEntryCalls = [
    {
      label: "confirmMfa",
      url: "/api/auth/mfa/confirm",
      body: { code: "123456" },
      invoke: () => authApi.confirmMfa("123456"),
    },
    {
      label: "stepUpMfa",
      url: "/api/auth/mfa/step-up",
      body: { challenge: "challenge-1", code: "123456" },
      invoke: () =>
        authApi.stepUpMfa({ challenge: "challenge-1", code: "123456" }),
    },
  ];

  for (const entryCall of platformEntryCalls) {
    it(`${entryCall.label} answers 401/UNAUTHENTICATED with one refresh and one retry`, async () => {
      applyTokens(TOKENS);
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
        )
        .mockResolvedValueOnce(
          jsonResponse(
            200,
            dataEnvelope({
              ...TOKENS,
              accessToken: "platform-2",
              csrfToken: "csrf-2",
            }),
          ),
        )
        .mockResolvedValueOnce(jsonResponse(200, dataEnvelope(null)));
      vi.stubGlobal("fetch", fetchMock);

      await entryCall.invoke();

      const urls = fetchMock.mock.calls.map(([input]) => input as string);
      expect(urls).toEqual([entryCall.url, "/api/auth/refresh", entryCall.url]);
      const first = callAt(fetchMock, 0);
      const retry = callAt(fetchMock, 2);
      expect(first.headers.get("Authorization")).toBe("Bearer access-1");
      expect(retry.headers.get("Authorization")).toBe("Bearer platform-2");
      expect(JSON.parse(first.body ?? "{}")).toEqual(entryCall.body);
      expect(JSON.parse(retry.body ?? "{}")).toEqual(entryCall.body);
      const firstKey = first.headers.get("Idempotency-Key");
      expect(firstKey).toBeTruthy();
      expect(retry.headers.get("Idempotency-Key")).toBe(firstKey);
    });
  }

  it("the retry itself is final — a second 401 does not start another refresh", async () => {
    applyTokens(TOKENS);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          200,
          dataEnvelope({
            ...TOKENS,
            accessToken: "platform-2",
            csrfToken: "csrf-2",
          }),
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      );
    vi.stubGlobal("fetch", fetchMock);

    const error = await authApi.selectTenant("t1").then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).is(AUTH_ERROR_CODES.UNAUTHENTICATED)).toBe(true);
    const urls = fetchMock.mock.calls.map(([input]) => input as string);
    expect(urls).toEqual([
      "/api/auth/select-tenant",
      "/api/auth/refresh",
      "/api/auth/select-tenant",
    ]);
  });

  const nonExpiryFailures = [
    {
      label: "selectTenant/TENANT_ACCESS_DENIED",
      code: AUTH_ERROR_CODES.TENANT_ACCESS_DENIED,
      invoke: () => authApi.selectTenant("t1"),
    },
    {
      label: "selectTenant/MFA_ENROLLMENT_REQUIRED",
      code: AUTH_ERROR_CODES.MFA_ENROLLMENT_REQUIRED,
      invoke: () => authApi.selectTenant("t1"),
    },
    {
      label: "selectTenant/MFA_STEP_UP_REQUIRED",
      code: AUTH_ERROR_CODES.MFA_STEP_UP_REQUIRED,
      invoke: () => authApi.selectTenant("t1"),
    },
    {
      label: "confirmMfa/MFA_FAILED",
      code: AUTH_ERROR_CODES.MFA_FAILED,
      invoke: () => authApi.confirmMfa("000000"),
    },
    {
      label: "stepUpMfa/MFA_FAILED",
      code: AUTH_ERROR_CODES.MFA_FAILED,
      invoke: () =>
        authApi.stepUpMfa({ challenge: "challenge-1", code: "000000" }),
    },
  ];

  for (const failure of nonExpiryFailures) {
    it(`${failure.label} is an answer — even on 401 it never triggers refresh`, async () => {
      applyTokens(TOKENS);
      const fetchMock = vi
        .fn()
        .mockResolvedValue(jsonResponse(401, errorEnvelope(failure.code)));
      vi.stubGlobal("fetch", fetchMock);

      const error = await failure.invoke().then(
        () => undefined,
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).is(failure.code)).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(callAt(fetchMock, 0).url).not.toBe("/api/auth/refresh");
    });
  }
});

describe("CSRF recovery", () => {
  it("CSRF_FAILED re-mints via GET /auth/csrf and retries once", async () => {
    applyTokens(TOKENS);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(403, errorEnvelope(AUTH_ERROR_CODES.CSRF_FAILED)),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, dataEnvelope({ csrfToken: "csrf-2" })),
      )
      .mockResolvedValueOnce(jsonResponse(200, dataEnvelope({ ok: true })));
    vi.stubGlobal("fetch", fetchMock);

    const { data } = await api<{ ok: boolean }>("/x", {
      method: "POST",
      body: {},
    });
    expect(data).toEqual({ ok: true });
    const urls = fetchMock.mock.calls.map(([input]) => input as string);
    expect(urls).toEqual(["/api/x", "/api/auth/csrf", "/api/x"]);
    expect(lastCall(fetchMock).headers.get("X-CSRF-Token")).toBe("csrf-2");
  });

  it("the CSRF retry itself is final — a second CSRF answer does not re-mint again", async () => {
    applyTokens(TOKENS);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(403, errorEnvelope(AUTH_ERROR_CODES.CSRF_FAILED)),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, dataEnvelope({ csrfToken: "csrf-2" })),
      )
      .mockResolvedValueOnce(
        jsonResponse(403, errorEnvelope(AUTH_ERROR_CODES.CSRF_FAILED)),
      );
    vi.stubGlobal("fetch", fetchMock);

    const error = await api("/x", { method: "POST", body: {} }).then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).is(AUTH_ERROR_CODES.CSRF_FAILED)).toBe(true);
    expect(fetchMock.mock.calls.map(([input]) => input as string)).toEqual([
      "/api/x",
      "/api/auth/csrf",
      "/api/x",
    ]);
  });
});

describe("409 concurrent modification (02 §10.1)", () => {
  it("propagates `current` on a typed error instead of flattening it", async () => {
    applyTokens(TOKENS);
    const current = { id: "m1", name: "Theirs", rowversion: 7 };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        jsonResponse(409, {
          error: {
            code: "STUDIO_MENU_CONCURRENT_MODIFICATION",
            message: "modified",
            requestId: "req-409",
          },
          current,
        }),
      ),
    );

    const err = await api("/studio/menus/m1", {
      method: "PATCH",
      body: { name: "Mine", expectedRowversion: 6 },
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isConcurrentModificationApiError(err)).toBe(true);
    const conflict = err as ConcurrentModificationApiError;
    expect(conflict).toBeInstanceOf(ApiError);
    expect(conflict.status).toBe(409);
    expect(conflict.code).toBe("STUDIO_MENU_CONCURRENT_MODIFICATION");
    expect(conflict.requestId).toBe("req-409");
    expect(conflict.current).toEqual(current);
  });

  it("other 409 codes stay a plain ApiError", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse(409, errorEnvelope("STUDIO_MENU_NAME_IN_USE")),
        ),
    );

    const err = await api("/x", { method: "POST", body: {} }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(err).toBeInstanceOf(ApiError);
    expect(isConcurrentModificationApiError(err)).toBe(false);
  });
});

describe("VITE_API_URL", () => {
  it("is honored as the absolute api base when set at build time", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_API_URL", "https://api.example.test");
    const fresh = await import("./api");
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(200, dataEnvelope({ ok: true })));
    vi.stubGlobal("fetch", fetchMock);

    await fresh.api("/health");
    expect(lastCall(fetchMock).url).toBe("https://api.example.test/health");
    vi.unstubAllEnvs();
  });
});
