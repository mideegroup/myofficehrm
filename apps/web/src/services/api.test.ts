import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import {
  ApiError,
  api,
  applyTenantEntry,
  applyTokens,
  clearTenantEntry,
  clearTokens,
  CLIENT_ERROR_CODES,
  isConcurrentModificationApiError,
  isPlatformPath,
  lastTenantHint,
  onSessionCleared,
  onTenantEntryChanged,
  tabTenantHint,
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
  defaultTenantId: null,
  autoSelectTenantId: null,
};

/** A select-tenant answer — the TENANT token for one tenant. */
function entry(accessToken: string, tenantId = "t1") {
  return {
    accessToken,
    accessTokenExpiresIn: 900,
    tenantId,
    tenantSlug: "acme",
    tenantName: "Acme",
    tenantSessionId: tenantId.replace("t", "ts"),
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

/** Map-backed web storage — enough surface for the tenant hints. */
function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

/** Storage that exists but refuses every operation (privacy modes). */
const DISABLED_STORAGE = {
  getItem: () => {
    throw new Error("storage disabled");
  },
  setItem: () => {
    throw new Error("storage disabled");
  },
};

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
    expect(isPlatformPath("/auth/default-tenant")).toBe(true);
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

describe("tenant hints", () => {
  it("every successful entry writes both layers; leaving the tenant or the session clears neither", () => {
    const local = memoryStorage();
    const session = memoryStorage();
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", session);

    applyTokens(TOKENS);
    applyTenantEntry(entry("tenant-1", "t1"));
    expect(session.getItem("mohr.tabTenantId")).toBe("t1");
    expect(local.getItem("mohr.lastTenantId")).toBe("t1");

    applyTenantEntry(entry("tenant-2", "t2"));
    expect(tabTenantHint()).toBe("t2");
    expect(lastTenantHint()).toBe("t2");

    clearTenantEntry();
    expect(tabTenantHint()).toBe("t2");
    expect(lastTenantHint()).toBe("t2");

    clearTokens();
    expect(tabTenantHint()).toBe("t2");
    expect(lastTenantHint()).toBe("t2");
  });

  it("one unavailable layer never blocks entry or the other layer", () => {
    const local = memoryStorage();
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", DISABLED_STORAGE);
    applyTenantEntry(entry("tenant-1", "t1"));
    expect(tabTenantHint()).toBeUndefined();
    expect(lastTenantHint()).toBe("t1");

    const session = memoryStorage();
    vi.stubGlobal("localStorage", DISABLED_STORAGE);
    vi.stubGlobal("sessionStorage", session);
    applyTenantEntry(entry("tenant-2", "t2"));
    expect(tabTenantHint()).toBe("t2");
    expect(lastTenantHint()).toBeUndefined();
  });
});

describe("reselect ordering", () => {
  /**
   * Drives a tenant call into its 401 → refresh → reselect path and
   * parks it with the select-tenant answer for `t1` outstanding.
   */
  async function parkReselect() {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("sessionStorage", memoryStorage());
    applyTokens(TOKENS);
    applyTenantEntry(entry("expired", "t1"));
    let answer!: (response: Response) => void;
    const reselectResponse = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    let tenantCalls = 0;
    const fetchMock = vi.fn((input: string) => {
      if (input === "/api/auth/refresh") {
        return Promise.resolve(jsonResponse(200, dataEnvelope(TOKENS)));
      }
      if (input === "/api/auth/select-tenant") return reselectResponse;
      tenantCalls += 1;
      return Promise.resolve(
        tenantCalls === 1
          ? jsonResponse(401, errorEnvelope(AUTH_ERROR_CODES.UNAUTHENTICATED))
          : jsonResponse(200, dataEnvelope({ ok: true })),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const settled = api<{ ok: boolean }>("/x").then(
      ({ data }) => data,
      (error: unknown) => error,
    );
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/auth/select-tenant",
        expect.anything(),
      );
    });
    const changed = vi.fn();
    onTestFinished(onTenantEntryChanged(changed));
    return { answer, changed, fetchMock, settled };
  }

  /** The bearer the next tenant call carries — the live tenant context. */
  async function liveBearer(fetchMock: ReturnType<typeof vi.fn>) {
    await api("/probe");
    return lastCall(fetchMock).headers.get("Authorization");
  }

  const reentered = () =>
    jsonResponse(200, dataEnvelope(entry("tenant-1b", "t1")));
  const refused = () =>
    jsonResponse(403, errorEnvelope(AUTH_ERROR_CODES.TENANT_ACCESS_DENIED));

  it("applies an uncontested reselect, rewrites both hints, and retries", async () => {
    const { answer, changed, fetchMock, settled } = await parkReselect();
    // Another tab entered t2 meanwhile — the re-entry is this browser's
    // most recent one again.
    localStorage.setItem("mohr.lastTenantId", "t2");

    answer(reentered());

    expect(await settled).toEqual({ ok: true });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(tabTenantHint()).toBe("t1");
    expect(lastTenantHint()).toBe("t1");
    expect(await liveBearer(fetchMock)).toBe("Bearer tenant-1b");
  });

  it.each([
    ["success", reentered],
    ["refusal", refused],
  ])(
    "a stale reselect %s never clobbers a newer entry",
    async (_label, response) => {
      const { answer, changed, fetchMock, settled } = await parkReselect();
      applyTenantEntry(entry("tenant-2", "t2"));
      changed.mockClear();

      answer(response());

      // The superseded request fails with its own 401 — it is never
      // replayed under the newer tenant.
      expect(await settled).toMatchObject({ status: 401 });
      expect(
        fetchMock.mock.calls.filter(([url]) => url === "/api/x"),
      ).toHaveLength(1);
      expect(changed).not.toHaveBeenCalled();
      expect(tabTenantHint()).toBe("t2");
      expect(lastTenantHint()).toBe("t2");
      expect(await liveBearer(fetchMock)).toBe("Bearer tenant-2");
    },
  );

  it.each([
    ["leaving to the picker", clearTenantEntry],
    ["sign-out", clearTokens],
  ])("a stale reselect never re-enters after %s", async (_label, leave) => {
    const { answer, changed, fetchMock, settled } = await parkReselect();
    leave();
    changed.mockClear();

    answer(reentered());

    expect(await settled).toMatchObject({ status: 401 });
    expect(changed).not.toHaveBeenCalled();
    expect(await liveBearer(fetchMock)).toBeNull();
  });
});

describe("recovery never replays a request under another tenant", () => {
  /** Sends a write under `t1`, then holds its first answer. */
  function sendHeldWrite() {
    applyTokens(TOKENS);
    applyTenantEntry(entry("tenant-1", "t1"));
    let answer!: (response: Response) => void;
    const firstAnswer = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const bearers: (string | null)[] = [];
    const fetchMock = vi.fn((input: string, init: RequestInit) => {
      switch (input) {
        case "/api/auth/refresh":
          return Promise.resolve(jsonResponse(200, dataEnvelope(TOKENS)));
        case "/api/auth/csrf":
          return Promise.resolve(
            jsonResponse(200, dataEnvelope({ csrfToken: "csrf-2" })),
          );
        case "/api/auth/select-tenant": {
          const { tenantId } = JSON.parse(String(init.body)) as {
            tenantId: string;
          };
          return Promise.resolve(
            jsonResponse(200, dataEnvelope(entry(`re-${tenantId}`, tenantId))),
          );
        }
        default:
          bearers.push(new Headers(init.headers).get("Authorization"));
          return bearers.length === 1
            ? firstAnswer
            : Promise.resolve(jsonResponse(200, dataEnvelope({ ok: true })));
      }
    });
    vi.stubGlobal("fetch", fetchMock);
    const settled = api<{ ok: boolean }>("/employees", {
      method: "POST",
      body: { name: "A" },
    }).then(
      ({ data }) => data,
      (error: unknown) => error,
    );
    return { answer, bearers, settled };
  }

  const failures: [string, number][] = [
    [AUTH_ERROR_CODES.UNAUTHENTICATED, 401],
    [AUTH_ERROR_CODES.CSRF_FAILED, 403],
  ];

  it.each(failures)(
    "a late %s after a tenant switch surfaces instead of retrying",
    async (code, status) => {
      const { answer, bearers, settled } = sendHeldWrite();
      applyTenantEntry(entry("tenant-2", "t2"));

      answer(jsonResponse(status, errorEnvelope(code)));

      expect(await settled).toMatchObject({ code, status });
      expect(bearers).toEqual(["Bearer tenant-1"]);
    },
  );

  it.each(failures)(
    "a late %s still retries when the same tenant was re-entered",
    async (code, status) => {
      const { answer, bearers, settled } = sendHeldWrite();
      applyTenantEntry(entry("tenant-1b", "t1"));

      answer(jsonResponse(status, errorEnvelope(code)));

      expect(await settled).toEqual({ ok: true });
      expect(bearers).toHaveLength(2);
    },
  );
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
