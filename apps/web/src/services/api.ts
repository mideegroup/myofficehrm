import type {
  AuthTokensData,
  CsrfTokenData,
  DataEnvelope,
  ErrorEnvelope,
} from "@myofficehrm/contracts";
import {
  AUTH_ERROR_CODES,
  isConcurrentModificationError,
  REQUEST_ID_HEADER,
} from "@myofficehrm/contracts";

/**
 * The api transport — spec `02` §10 + `13` §5 canon (envelope unwrap,
 * `X-Request-Id` surfacing, stable machine error codes, `Retry-After`)
 * over the D7 web-auth model (`00` §6, adr/0006): the refresh
 * credential rides an httpOnly cookie the client never reads; the
 * access token lives in module memory ONLY — never localStorage,
 * sessionStorage, or a readable cookie (it dies with the tab); every
 * mutation carries `X-CSRF-Token` minted from the login/refresh/
 * `/auth/csrf` response body and re-minted on each refresh (rotation).
 *
 * Base URL (`00` §6 D19): same-origin `/api` by default — every web
 * serving tier proxies `/api/*` to its configured api upstream
 * (`vite dev` → `API_UPSTREAM`; the web image's nginx → `API_UPSTREAM`),
 * so the bundle needs no api URL and the api needs no CORS surface.
 * `VITE_API_URL` remains the honored override: when set it is the
 * api's BROWSER-facing base and calls go there directly — a deployment
 * shape that needs api-side CORS + cross-site cookies, deliberately
 * absent today (`14` §1).
 */
const configuredBase = (
  import.meta.env.VITE_API_URL as string | undefined
)?.trim();

/** Every request path is appended to this — e.g. `${API_BASE}/auth/me`. */
export const API_BASE =
  configuredBase === undefined || configuredBase === ""
    ? "/api"
    : configuredBase.replace(/\/+$/, "");

/**
 * Client-side `error.code` values — transport-level failures that never
 * produced an envelope. Codes the api answered with stay authoritative;
 * these exist so callers can `switch (code)` over one vocabulary.
 */
export const CLIENT_ERROR_CODES = {
  /** `fetch` rejected — offline, DNS, refused, TLS. `status` is 0. */
  NETWORK_ERROR: "NETWORK_ERROR",
  /** Response body wasn't the canon envelope (proxy HTML, truncation). */
  PROTOCOL_ERROR: "PROTOCOL_ERROR",
} as const;

export class ApiError extends Error {
  /** Canon `error.code` (contracts) or a CLIENT_ERROR_CODES value. */
  readonly code: string;
  /** HTTP status; 0 when the request never reached the api. */
  readonly status: number;
  /** `X-Request-Id` for support/debugging — envelope or header. */
  readonly requestId: string | undefined;
  /** Envelope `error.details`, when present. */
  readonly details: unknown;
  /** Seconds until a rate-limited call may retry (`Retry-After`). */
  readonly retryAfterSeconds: number | undefined;

  constructor(init: {
    code: string;
    message: string;
    status: number;
    requestId?: string | undefined;
    details?: unknown;
    retryAfterSeconds?: number | undefined;
  }) {
    super(init.message);
    this.name = "ApiError";
    this.code = init.code;
    this.status = init.status;
    this.requestId = init.requestId;
    this.details = init.details;
    this.retryAfterSeconds = init.retryAfterSeconds;
  }

  is(code: string): boolean {
    return this.code === code;
  }
}

/**
 * `409 <DOMAIN>_CONCURRENT_MODIFICATION` (`02` §10.1) — keeps the body's
 * `current` (the endpoint's read DTO as it stands now) so
 * `useConcurrentRecord` can merge without a re-fetch. Never flatten this
 * into a generic error toast: it is the fresh side of the merge.
 */
export class ConcurrentModificationApiError<T = unknown> extends ApiError {
  readonly current: T;

  constructor(
    init: ConstructorParameters<typeof ApiError>[0] & { current: T },
  ) {
    super(init);
    this.name = "ConcurrentModificationApiError";
    this.current = init.current;
  }
}

export function isConcurrentModificationApiError(
  error: unknown,
): error is ConcurrentModificationApiError {
  return error instanceof ConcurrentModificationApiError;
}

// ── Memory-held credentials (D7) ─────────────────────────────────────

let accessToken: string | undefined;
let csrfToken: string | undefined;
/** true once a session's tokens have been held — lets clearTokens()
 *  tell "session ended" from "never had one" for listener fan-out. */
let sessionHeld = false;

const clearedListeners = new Set<() => void>();

/** Session-ended notification — the auth provider subscribes so a dead
 *  refresh credential drops the UI to /login on the next render. */
export function onSessionCleared(listener: () => void): () => void {
  clearedListeners.add(listener);
  return () => {
    clearedListeners.delete(listener);
  };
}

/** Stores the memory-held pair from login/refresh/mfa-verify responses. */
export function applyTokens(
  tokens: Pick<AuthTokensData, "accessToken" | "csrfToken">,
): void {
  accessToken = tokens.accessToken;
  csrfToken = tokens.csrfToken;
  sessionHeld = true;
}

/** Ends the local session — fires onSessionCleared once per session. */
export function clearTokens(): void {
  const had = sessionHeld;
  accessToken = undefined;
  csrfToken = undefined;
  sessionHeld = false;
  if (had) {
    for (const listener of clearedListeners) listener();
  }
}

// ── Envelope unwrap (13 §5) ──────────────────────────────────────────

function isErrorEnvelope(payload: unknown): payload is ErrorEnvelope {
  return typeof payload === "object" && payload !== null && "error" in payload;
}

function isDataEnvelope<T>(payload: unknown): payload is DataEnvelope<T> {
  return typeof payload === "object" && payload !== null && "data" in payload;
}

function detailRetryAfter(details: unknown): number | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  const value = (details as { retryAfterSeconds?: unknown }).retryAfterSeconds;
  return typeof value === "number" ? value : undefined;
}

async function unwrap<T>(response: Response): Promise<{
  data: T;
  requestId: string | undefined;
}> {
  const headerRequestId = response.headers.get(REQUEST_ID_HEADER) ?? undefined;
  const retryAfterHeader = response.headers.get("Retry-After");
  const parsedRetryAfter =
    retryAfterHeader === null ? undefined : Number(retryAfterHeader);
  const retryAfterSeconds =
    parsedRetryAfter === undefined || Number.isNaN(parsedRetryAfter)
      ? undefined
      : parsedRetryAfter;

  let payload: unknown;
  try {
    const text = await response.text();
    payload = text === "" ? undefined : JSON.parse(text);
  } catch {
    throw new ApiError({
      code: CLIENT_ERROR_CODES.PROTOCOL_ERROR,
      message: "The api returned a response that is not valid JSON",
      status: response.status,
      requestId: headerRequestId,
    });
  }

  if (!response.ok || isErrorEnvelope(payload)) {
    const error = isErrorEnvelope(payload) ? payload.error : undefined;
    const init = {
      code:
        error?.code ??
        (response.status === 401
          ? AUTH_ERROR_CODES.UNAUTHENTICATED
          : `HTTP_${response.status}`),
      message: error?.message ?? `Request failed (${response.status})`,
      status: response.status,
      requestId: error?.requestId ?? headerRequestId,
      details: error?.details,
      retryAfterSeconds: retryAfterSeconds ?? detailRetryAfter(error?.details),
    };
    throw isConcurrentModificationError(payload)
      ? new ConcurrentModificationApiError({
          ...init,
          current: payload.current,
        })
      : new ApiError(init);
  }

  if (!isDataEnvelope<T>(payload)) {
    throw new ApiError({
      code: CLIENT_ERROR_CODES.PROTOCOL_ERROR,
      message: "The api response is not the canon data envelope",
      status: response.status,
      requestId: headerRequestId,
    });
  }
  return {
    data: payload.data,
    requestId: payload.requestId ?? headerRequestId,
  };
}

// ── Transport ────────────────────────────────────────────────────────

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

async function attempt<T>(
  method: Method,
  path: string,
  body: unknown,
  idempotencyKey: string | undefined,
): Promise<{ data: T; requestId: string | undefined }> {
  const isMultipart =
    typeof FormData !== "undefined" && body instanceof FormData;
  const headers = new Headers();
  // A FormData body sets its own multipart Content-Type (the boundary
  // the server parses rides the header — a manual JSON header would
  // break the upload).
  if (body !== undefined && !isMultipart) {
    headers.set("Content-Type", "application/json");
  }
  if (accessToken !== undefined) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  }
  if (MUTATING_METHODS.has(method)) {
    if (csrfToken !== undefined) headers.set("X-CSRF-Token", csrfToken);
    // Canon on mutations (`13` §5): retries reuse the same key so an
    // idempotency window can collapse them once consumers exist.
    headers.set("Idempotency-Key", idempotencyKey ?? crypto.randomUUID());
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      ...(body === undefined
        ? {}
        : { body: isMultipart ? body : JSON.stringify(body) }),
      // The httpOnly refresh + csrf credentials — D7. `include` also
      // covers a browser-direct VITE_API_URL deployment.
      credentials: "include",
    });
  } catch {
    throw new ApiError({
      code: CLIENT_ERROR_CODES.NETWORK_ERROR,
      message: "The api is unreachable — check the connection",
      status: 0,
    });
  }
  return unwrap<T>(response);
}

// ── CSRF mint (GET /auth/csrf) ───────────────────────────────────────

let csrfFlight: Promise<string> | undefined;

/**
 * Mints a fresh csrf pair: the api sets `mohr_csrf` and returns the
 * matching `X-CSRF-Token` value. Single-flighted — concurrent callers
 * must not mint two pairs (each mint overwrites the cookie the other
 * caller's token was derived from).
 */
function mintCsrfToken(): Promise<string> {
  csrfFlight ??= attempt<CsrfTokenData>(
    "GET",
    "/auth/csrf",
    undefined,
    undefined,
  )
    .then(({ data }) => {
      csrfToken = data.csrfToken;
      return data.csrfToken;
    })
    .finally(() => {
      csrfFlight = undefined;
    });
  return csrfFlight;
}

// ── Single-flight refresh (adr/0006 rotation) ────────────────────────

let refreshFlight: Promise<AuthTokensData | undefined> | undefined;

/**
 * THE session refresh — every 401-recovery and the session bootstrap
 * share this one promise. Parallel refreshes race the rotating refresh
 * credential: the second-presented (stale) credential trips the api's
 * reuse detection and kills the whole session family, so concurrent
 * callers must converge on a single in-flight attempt.
 *
 * Resolves with the new tokens on success, `undefined` on failure —
 * callers surface the error that triggered the refresh.
 */
export function refreshSession(): Promise<AuthTokensData | undefined> {
  refreshFlight ??= doRefresh().finally(() => {
    refreshFlight = undefined;
  });
  return refreshFlight;
}

async function doRefresh(): Promise<AuthTokensData | undefined> {
  for (let i = 0; i < 2; i += 1) {
    try {
      // A fresh page load holds the refresh cookie but no in-memory
      // csrf token — mint the pair first (the whole reason
      // GET /auth/csrf exists).
      csrfToken ??= await mintCsrfToken();
      const { data } = await attempt<AuthTokensData>(
        "POST",
        "/auth/refresh",
        {},
        undefined,
      );
      applyTokens(data);
      return data;
    } catch (error) {
      // A stale csrf pair (the cookie rotated under us — another tab's
      // mint wins: cookie state is shared, memory is not) heals once by
      // re-minting; anything else ends the session.
      if (
        i === 0 &&
        error instanceof ApiError &&
        error.is(AUTH_ERROR_CODES.CSRF_FAILED)
      ) {
        csrfToken = undefined;
        continue;
      }
      clearTokens();
      return undefined;
    }
  }
  return undefined;
}

// ── Public transport ─────────────────────────────────────────────────

export interface ApiRequestOptions {
  method?: Method;
  /** JSON-serialized, or a `FormData` for the multipart upload mounts. */
  body?: unknown;
  /**
   * `false` on credential routes (login, refresh, logout, mfa/verify):
   * their 401s carry `UNAUTHENTICATED`-class codes that must surface to
   * the caller — a refresh attempted FOR a failed credential call would
   * loop on the rotating credential. Everything else refreshes once.
   */
  refreshOnUnauthenticated?: boolean;
  /**
   * Pin the `Idempotency-Key` for this submission (mutating methods
   * only). A form mints one key per logical operation so user-driven
   * retries (a second click after an ambiguous failure) replay instead
   * of double-minting; absent = a fresh key per call (the default).
   */
  idempotencyKey?: string;
}

/**
 * Canon request: unwraps `DataEnvelope<T>`, throws `ApiError` for the
 * error envelope / transport failures, and recovers once on
 * `CSRF_FAILED` (re-mint + retry) and `UNAUTHENTICATED` (single-flight
 * refresh + retry).
 */
export async function api<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<{ data: T; requestId: string | undefined }> {
  const method = options.method ?? "GET";
  const idempotencyKey = MUTATING_METHODS.has(method)
    ? (options.idempotencyKey ?? crypto.randomUUID())
    : undefined;
  try {
    return await attempt<T>(method, path, options.body, idempotencyKey);
  } catch (error) {
    if (error instanceof ApiError && error.is(AUTH_ERROR_CODES.CSRF_FAILED)) {
      await mintCsrfToken();
      return await attempt<T>(method, path, options.body, idempotencyKey);
    }
    if (
      error instanceof ApiError &&
      error.is(AUTH_ERROR_CODES.UNAUTHENTICATED) &&
      (options.refreshOnUnauthenticated ?? true)
    ) {
      const tokens = await refreshSession();
      if (tokens !== undefined) {
        return await attempt<T>(method, path, options.body, idempotencyKey);
      }
    }
    throw error;
  }
}
