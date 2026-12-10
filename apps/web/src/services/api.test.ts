import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiError,
  api,
  applyTokens,
  clearTokens,
  CLIENT_ERROR_CODES,
  isConcurrentModificationApiError,
  onSessionCleared,
  type ConcurrentModificationApiError,
} from "./api";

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

const TOKENS = {
  accessToken: "access-1",
  accessTokenExpiresIn: 900,
  refreshToken: "refresh-1",
  csrfToken: "csrf-1",
  user: {
    id: "u1",
    email: "a@b.test",
    displayName: "A",
    status: "active",
    emailVerified: true,
    mfaEnabled: false,
    passwordChangeRequired: false,
  },
};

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

/** Last fetch call's RequestInfo + headers, typed loosely for asserts. */
function lastCall(fetchMock: ReturnType<typeof vi.fn>): {
  url: string;
  headers: Headers;
  method: string;
} {
  const [input, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return {
    url: input,
    headers: new Headers(init?.headers),
    method: init?.method ?? "GET",
  };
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

  it("sends Bearer + X-CSRF-Token + Idempotency-Key after applyTokens", async () => {
    applyTokens(TOKENS);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(200, dataEnvelope({ ok: true })));
    vi.stubGlobal("fetch", fetchMock);

    await api("/x", { method: "POST", body: { a: 1 } });
    const { headers } = lastCall(fetchMock);
    expect(headers.get("Authorization")).toBe("Bearer access-1");
    expect(headers.get("X-CSRF-Token")).toBe("csrf-1");
    expect(headers.get("Idempotency-Key")).toBeTruthy();
    expect(headers.get("Content-Type")).toBe("application/json");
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
  it("a 401 UNAUTHENTICATED triggers one refresh then retries the original", async () => {
    applyTokens({ ...TOKENS, accessToken: "expired" });
    const fetchMock = vi
      .fn()
      // original call → expired session
      .mockResolvedValueOnce(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      )
      // the refresh (csrf is already held → no /auth/csrf mint)
      .mockResolvedValueOnce(
        jsonResponse(200, dataEnvelope({ ...TOKENS, accessToken: "access-2" })),
      )
      // retried original
      .mockResolvedValueOnce(jsonResponse(200, dataEnvelope({ ok: true })));
    vi.stubGlobal("fetch", fetchMock);

    const { data } = await api<{ ok: boolean }>("/x");
    expect(data).toEqual({ ok: true });
    const calls = fetchMock.mock.calls.map(([input]) => input as string);
    expect(calls).toEqual(["/api/x", "/api/auth/refresh", "/api/x"]);
    expect(lastCall(fetchMock).headers.get("Authorization")).toBe(
      "Bearer access-2",
    );
  });

  it("parallel 401s converge on ONE refresh — never race the rotation", async () => {
    applyTokens({ ...TOKENS, accessToken: "expired" });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      )
      .mockResolvedValueOnce(
        jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED)),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) =>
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
          ),
      )
      .mockImplementation(() =>
        Promise.resolve(jsonResponse(200, dataEnvelope({ ok: true }))),
      );
    vi.stubGlobal("fetch", fetchMock);

    const [a, b] = await Promise.all([api("/a"), api("/b")]);
    expect(a.data).toEqual({ ok: true });
    expect(b.data).toEqual({ ok: true });
    const urls = fetchMock.mock.calls.map(([input]) => input as string);
    expect(urls.filter((u) => u === "/api/auth/refresh")).toHaveLength(1);
  });

  it("a failed refresh clears state, notifies, and surfaces the original error", async () => {
    applyTokens(TOKENS);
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
    const tokens = await refreshSession();
    expect(tokens?.accessToken).toBe("access-1");
    const urls = fetchMock.mock.calls.map(([input]) => input as string);
    expect(urls).toEqual(["/api/auth/csrf", "/api/auth/refresh"]);
    expect(lastCall(fetchMock).headers.get("X-CSRF-Token")).toBe("csrf-new");
  });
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
