import { request, type APIRequestContext } from "@playwright/test";

/**
 * Api helpers over Playwright's request context — every call goes
 * through the web tier's same-origin `/api/` proxy (D19), so the lane
 * exercises the cookie re-scoping + Host pass-through exactly as
 * shipped. A tenant's identity IS its Host value: beta rides the
 * fictional `e2e-beta.test` via an explicit `Host` header (a second
 * loopback IP is Linux-only under Docker Desktop's Windows forwarder;
 * the header is uniform everywhere) — the api still resolves
 * server-side off `request.headers.host`, so resolution honesty is
 * unchanged.
 */

export interface TenantTarget {
  origin: string;
  host?: string;
}

interface Envelope<T> {
  data?: T;
  error?: { code?: string; details?: unknown };
}

export interface Session {
  request: APIRequestContext;
  accessToken: string;
  csrfToken: string;
  user: { id: string; email: string; displayName: string };
}

/** A request context pointed at a tenant's host-mapped identity. */
export function tenantRequest(
  tenant: TenantTarget,
): Promise<APIRequestContext> {
  return request.newContext({
    baseURL: tenant.origin,
    ...(tenant.host === undefined
      ? {}
      : { extraHTTPHeaders: { Host: tenant.host } }),
  });
}

/** Programmatic login — the session bootstrap for every spec except
 *  the one asserting the UI login flow itself. The request context's
 *  cookie jar holds the re-scoped `mohr_*` cookies, so `storageState()`
 *  on it yields a browser-ready state. */
export async function login(
  tenant: TenantTarget,
  email: string,
  password: string,
): Promise<Session> {
  const ctx = await tenantRequest(tenant);
  const response = await ctx.post("/api/auth/login", {
    data: { email, password },
  });
  const body = (await response.json()) as Envelope<{
    mfaRequired: boolean;
    accessToken?: string;
    csrfToken?: string;
    user?: Session["user"];
  }>;
  if (!response.ok() || body.data?.mfaRequired !== false) {
    throw new Error(
      `login(${email} @ ${tenant.host ?? tenant.origin}) → ` +
        `${response.status()} ${JSON.stringify(body)}`,
    );
  }
  return {
    request: ctx,
    accessToken: body.data.accessToken!,
    csrfToken: body.data.csrfToken!,
    user: body.data.user!,
  };
}

/** Invite-accept — the credential path provisioned admins + fixture
 *  users share (the token itself is the credential; no session). */
export async function acceptInvite(
  tenant: TenantTarget,
  input: { token: string; password: string; displayName: string },
): Promise<void> {
  const ctx = await tenantRequest(tenant);
  const response = await ctx.post("/api/auth/invite/accept", {
    data: {
      token: input.token,
      password: input.password,
      displayName: input.displayName,
    },
  });
  if (!response.ok()) {
    throw new Error(
      `invite/accept → ${response.status()} ${await response.text()}`,
    );
  }
  await ctx.dispose();
}

/** Whether `email` can log in at `tenant` — the idempotency probe the
 *  fixture uses so re-running the seed on a live lane is a no-op. */
export async function canLogin(
  tenant: TenantTarget,
  email: string,
  password: string,
): Promise<boolean> {
  const ctx = await tenantRequest(tenant);
  const response = await ctx.post("/api/auth/login", {
    data: { email, password },
  });
  await ctx.dispose();
  return response.ok();
}

/** Authenticated call on a held session — mutating calls must carry
 *  the session's `X-CSRF-Token` (the jar has the cookies). */
export async function authed(
  session: Session,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
) {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${session.accessToken}`,
  };
  if (method !== "GET") headers["X-CSRF-Token"] = session.csrfToken;
  const response = await session.request.fetch(path, {
    method,
    headers,
    ...(body === undefined ? {} : { data: body }),
  });
  const json = (await response.json().catch(() => undefined)) as
    Envelope<Record<string, unknown>> | undefined;
  return { status: response.status(), body: json };
}
