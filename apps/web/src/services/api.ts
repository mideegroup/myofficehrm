import type {
  CsrfTokenData,
  DataEnvelope,
  ErrorEnvelope,
  PlatformTokensData,
  SelectTenantData,
} from "@myofficehrm/contracts";
import {
  AUTH_ERROR_CODES,
  isConcurrentModificationError,
  REQUEST_ID_HEADER,
} from "@myofficehrm/contracts";

/**
 * The api transport — spec `02` §10 + `13` §5 canon (envelope unwrap,
 * `X-Request-Id` surfacing, stable machine error codes, `Retry-After`)
 * over the D7 web-auth model (`00` §6, adr/0006 as amended by adr/0008):
 * the platform refresh credential rides an httpOnly cookie the client
 * never reads; BOTH access tokens — the `aud=platform` token from login
 * and the `aud=tenant` token from `select-tenant` — live in module
 * memory ONLY (never localStorage, sessionStorage, or a readable cookie;
 * they die with the tab) and ride `Authorization: Bearer`, the platform
 * token on `@PlatformScope()` paths and the tenant token everywhere
 * else. Every mutation carries `X-CSRF-Token` minted from the
 * login/refresh/`/auth/csrf` response body and re-minted on each refresh
 * (rotation). After a reload or expiry, `/auth/refresh` re-mints the
 * platform token and `select-tenant` re-enters the live tenant session.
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
 * `current` is absent when the caller lacks the endpoint's read
 * authorization — unreachable for an interactive editor (the edit
 * started from a read) — and a merge is impossible without it, so the
 * controller falls back to plain-error surfacing.
 */
export class ConcurrentModificationApiError<T = unknown> extends ApiError {
  readonly current: T | undefined;

  constructor(
    init: ConstructorParameters<typeof ApiError>[0] & {
      current: T | undefined;
    },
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

// ── Memory-held credentials (D7, adr/0008) ───────────────────────────

let platformAccessToken: string | undefined;
let tenantAccessToken: string | undefined;
let csrfToken: string | undefined;
/** The entered tenant — the re-select target after a refresh. */
let entered: { tenantId: string; tenantSessionId: string } | undefined;
/** true once a session's tokens have been held — lets clearTokens()
 *  tell "session ended" from "never had one" for listener fan-out. */
let sessionHeld = false;

/**
 * Remembered tenant ids — UX HINTS for bootstrap restoration only (never
 * a credential, never a resolution source: select-tenant re-verifies).
 * `sessionStorage` names THIS tab's tenant; `localStorage` names the one
 * most recently entered or restored anywhere in this browser, so it only
 * seeds tabs that hold no hint of their own. Both are written on every
 * successful entry and never cleared — not on sign-out, not on leaving a
 * tenant for the picker.
 */
const TAB_TENANT_KEY = "mohr.tabTenantId";
const LAST_TENANT_KEY = "mohr.lastTenantId";
type HintStorage = "sessionStorage" | "localStorage";

function readHint(storage: HintStorage, key: string): string | undefined {
  try {
    return globalThis[storage]?.getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

function writeHint(storage: HintStorage, key: string, value: string): void {
  try {
    globalThis[storage]?.setItem(key, value);
  } catch {
    // Storage disabled — the hint is optional.
  }
}

export function tabTenantHint(): string | undefined {
  return readHint("sessionStorage", TAB_TENANT_KEY);
}

export function lastTenantHint(): string | undefined {
  return readHint("localStorage", LAST_TENANT_KEY);
}

function rememberTenant(tenantId: string): void {
  writeHint("sessionStorage", TAB_TENANT_KEY, tenantId);
  writeHint("localStorage", LAST_TENANT_KEY, tenantId);
}

const PLATFORM_AUTH_ROUTES = new Set([
  "login",
  "refresh",
  "logout",
  "csrf",
  "account",
  "memberships",
  "default-tenant",
  "select-tenant",
  "change-password",
  "invite/accept",
]);

/**
 * `@PlatformScope()` routes take the platform token; every other route
 * is tenant-scoped (adr/0008 — the audiences are never interchangeable).
 */
export function isPlatformPath(path: string): boolean {
  if (!path.startsWith("/auth/")) return false;
  const rest = path.slice("/auth/".length).split("?")[0] ?? "";
  return (
    PLATFORM_AUTH_ROUTES.has(rest) ||
    rest.startsWith("mfa/") ||
    rest.startsWith("password-reset/") ||
    rest.startsWith("email/") ||
    rest.startsWith("recovery-email")
  );
}

const clearedListeners = new Set<() => void>();

/** Session-ended notification — the auth provider subscribes so a dead
 *  refresh credential drops the UI to /login on the next render. */
export function onSessionCleared(listener: () => void): () => void {
  clearedListeners.add(listener);
  return () => {
    clearedListeners.delete(listener);
  };
}

const tenantEntryListeners = new Set<
  (entry: SelectTenantData | null) => void
>();

export function onTenantEntryChanged(
  listener: (entry: SelectTenantData | null) => void,
): () => void {
  tenantEntryListeners.add(listener);
  return () => {
    tenantEntryListeners.delete(listener);
  };
}

/** Stores the platform pair from login/refresh/mfa-verify responses. */
export function applyTokens(
  tokens: Pick<PlatformTokensData, "accessToken" | "csrfToken">,
): void {
  platformAccessToken = tokens.accessToken;
  csrfToken = tokens.csrfToken;
  sessionHeld = true;
}

/** Stores the tenant token from a `select-tenant` response. */
export function applyTenantEntry(entry: SelectTenantData): void {
  tenantAccessToken = entry.accessToken;
  entered = {
    tenantId: entry.tenantId,
    tenantSessionId: entry.tenantSessionId,
  };
  rememberTenant(entry.tenantId);
  for (const listener of tenantEntryListeners) listener(entry);
}

/** Leaves the entered tenant (tenant switch) — the platform session
 *  stays; the next tenant call needs a fresh `select-tenant`. */
export function clearTenantEntry(): void {
  tenantAccessToken = undefined;
  entered = undefined;
  for (const listener of tenantEntryListeners) listener(null);
}

/** Ends the local session — fires onSessionCleared once per session. */
export function clearTokens(): void {
  const had = sessionHeld;
  platformAccessToken = undefined;
  tenantAccessToken = undefined;
  entered = undefined;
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
  keepalive = false,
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
  const bearer = isPlatformPath(path) ? platformAccessToken : tenantAccessToken;
  if (bearer !== undefined) {
    headers.set("Authorization", `Bearer ${bearer}`);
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
      ...(keepalive ? { keepalive } : {}),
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

/** A refreshed session: the platform token set + the re-entered tenant
 *  (absent when no tenant was entered, or re-entry was refused or
 *  superseded by a newer entry). */
export interface RefreshedSession {
  platform: PlatformTokensData;
  tenant?: SelectTenantData;
}

let refreshFlight: Promise<RefreshedSession | undefined> | undefined;

/**
 * THE session refresh — every 401-recovery and the session bootstrap
 * share this one promise. Parallel refreshes race the rotating refresh
 * credential: the second-presented (stale) credential trips the api's
 * reuse detection and kills the whole session family, so concurrent
 * callers must converge on a single in-flight attempt.
 *
 * adr/0008: after the platform refresh, an entered tenant is re-entered
 * through `select-tenant` with its live `tenantSessionId` (the 401
 * re-select path). Resolves `undefined` on failure — callers surface the
 * error that triggered the refresh.
 */
export function refreshSession(): Promise<RefreshedSession | undefined> {
  refreshFlight ??= doRefresh().finally(() => {
    refreshFlight = undefined;
  });
  return refreshFlight;
}

/**
 * Automatic re-entry never overrides a newer entry decision: `entered`
 * is a fresh object per entry and undefined after leaving or sign-out,
 * so reference identity proves nothing happened since the target was
 * captured. A superseded answer — success or refusal — is discarded
 * whole, and resolving `undefined` keeps the caller from replaying a
 * request issued under the old tenant into the new one.
 */
async function reselect(): Promise<SelectTenantData | undefined> {
  const target = entered;
  if (target === undefined) return undefined;
  try {
    const { data } = await attempt<SelectTenantData>(
      "POST",
      "/auth/select-tenant",
      target,
      undefined,
    );
    if (entered !== target) return undefined;
    applyTenantEntry(data);
    return data;
  } catch {
    // Re-entry refused (revoked principal, policy change) — the
    // platform session survives; the shell drops to the picker.
    if (entered === target) clearTenantEntry();
    return undefined;
  }
}

async function doRefresh(): Promise<RefreshedSession | undefined> {
  for (let i = 0; i < 2; i += 1) {
    try {
      // A fresh page load holds the refresh cookie but no in-memory
      // csrf token — mint the pair first (the whole reason
      // GET /auth/csrf exists).
      csrfToken ??= await mintCsrfToken();
      const { data } = await attempt<PlatformTokensData>(
        "POST",
        "/auth/refresh",
        {},
        undefined,
      );
      applyTokens(data);
      const tenant = await reselect();
      return tenant === undefined
        ? { platform: data }
        : { platform: data, tenant };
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
  /** Let the request outlive the page — for a write sent while leaving. */
  keepalive?: boolean;
}

/**
 * Canon request: unwraps `DataEnvelope<T>`, throws `ApiError` for the
 * error envelope / transport failures, and recovers once on
 * `CSRF_FAILED` (re-mint + retry) and `UNAUTHENTICATED` (single-flight
 * refresh + retry). A tenant call is only ever retried under the tenant
 * it was sent for: if the user switched meanwhile, the original error
 * surfaces — a replay would carry one tenant's payload into another.
 */
export async function api<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<{ data: T; requestId: string | undefined }> {
  const method = options.method ?? "GET";
  const idempotencyKey = MUTATING_METHODS.has(method)
    ? (options.idempotencyKey ?? crypto.randomUUID())
    : undefined;
  const sentTenantId = entered?.tenantId;
  const sameTenant = () =>
    isPlatformPath(path) || entered?.tenantId === sentTenantId;
  try {
    return await attempt<T>(
      method,
      path,
      options.body,
      idempotencyKey,
      options.keepalive,
    );
  } catch (error) {
    if (error instanceof ApiError && error.is(AUTH_ERROR_CODES.CSRF_FAILED)) {
      await mintCsrfToken();
      if (!sameTenant()) throw error;
      return await attempt<T>(method, path, options.body, idempotencyKey);
    }
    if (
      error instanceof ApiError &&
      error.is(AUTH_ERROR_CODES.UNAUTHENTICATED) &&
      (options.refreshOnUnauthenticated ?? true)
    ) {
      const session = await refreshSession();
      // A tenant call retries only when the tenant was re-entered — a
      // platform-only session would just 401 again.
      if (
        session !== undefined &&
        (isPlatformPath(path) || session.tenant !== undefined) &&
        sameTenant()
      ) {
        return await attempt<T>(method, path, options.body, idempotencyKey);
      }
    }
    throw error;
  }
}
