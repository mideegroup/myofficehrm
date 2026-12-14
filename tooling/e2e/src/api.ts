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
  /** Host-mapped fixture slug — selects the one membership this target
   *  represents after the global Account login (adr/0008). */
  slug?: string;
}

interface Envelope<T> {
  data?: T;
  error?: { code?: string; details?: unknown };
}

export interface Session {
  request: APIRequestContext;
  /** TENANT access token — kept under the original field name because
   *  nearly every spec call is tenant-scoped. */
  accessToken: string;
  /** PLATFORM access token — `/auth/*` account/credential routes only. */
  platformAccessToken: string;
  csrfToken: string;
  accountId: string;
  account: { id: string; email: string; displayName: string };
  /** The TENANT principal (ids used by user_roles/employee links). */
  user: { id: string; email: string; displayName: string };
  tenantId: string;
  tenantSessionId: string;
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

interface Membership {
  tenantId: string;
  slug: string;
  name: string;
  status: string;
}

interface PlatformLoginData {
  mfaRequired: boolean;
  accessToken?: string;
  csrfToken?: string;
  account?: Session["account"];
  memberships?: Membership[];
  autoSelectTenantId?: string | null;
}

interface SelectTenantData {
  accessToken: string;
  tenantId: string;
  tenantSessionId: string;
  principal: {
    id: string;
    email: string | null;
    displayName: string;
  };
}

function membershipFor(
  tenant: TenantTarget,
  data: PlatformLoginData,
): Membership | undefined {
  const memberships = (data.memberships ?? []).filter(
    (m) => m.status === "active",
  );
  if (tenant.slug !== undefined) {
    return memberships.find((m) => m.slug === tenant.slug);
  }
  if (data.autoSelectTenantId != null) {
    return memberships.find((m) => m.tenantId === data.autoSelectTenantId);
  }
  return memberships.length === 1 ? memberships[0] : undefined;
}

/** Programmatic login + tenant entry — the adr/0008 two-step exchange:
 *  global Account login mints the PLATFORM token, then select-tenant
 *  exchanges it for the target tenant's TENANT token. The request
 *  context's cookie jar holds the re-scoped `mohr_*` cookies, so
 *  `storageState()` on it yields a browser-ready state. */
export async function login(
  tenant: TenantTarget,
  email: string,
  password: string,
): Promise<Session> {
  const ctx = await tenantRequest(tenant);
  const response = await ctx.post("/api/auth/login", {
    data: { email, password },
  });
  const body = (await response.json()) as Envelope<PlatformLoginData>;
  const data = body.data;
  if (!response.ok() || data?.mfaRequired !== false) {
    throw new Error(
      `login(${email} @ ${tenant.host ?? tenant.origin}) → ` +
        `${response.status()} ${JSON.stringify(body)}`,
    );
  }
  const platformAccessToken = data.accessToken;
  const csrfToken = data.csrfToken;
  const account = data.account;
  const membership = membershipFor(tenant, data);
  if (
    platformAccessToken === undefined ||
    csrfToken === undefined ||
    account === undefined ||
    membership === undefined
  ) {
    await ctx.dispose();
    throw new Error(
      `login(${email} @ ${tenant.host ?? tenant.origin}) issued no usable ` +
        `membership for ${tenant.slug ?? "the target tenant"}: ` +
        JSON.stringify(body),
    );
  }

  const selected = await ctx.post("/api/auth/select-tenant", {
    data: { tenantId: membership.tenantId },
    headers: {
      Authorization: `Bearer ${platformAccessToken}`,
      "X-CSRF-Token": csrfToken,
    },
  });
  const selectedBody = (await selected.json()) as Envelope<SelectTenantData>;
  if (!selected.ok() || selectedBody.data === undefined) {
    await ctx.dispose();
    throw new Error(
      `select-tenant(${membership.slug}) → ${selected.status()} ` +
        JSON.stringify(selectedBody),
    );
  }
  const entry = selectedBody.data;
  return {
    request: ctx,
    accessToken: entry.accessToken,
    platformAccessToken,
    csrfToken,
    accountId: account.id,
    account,
    user: {
      id: entry.principal.id,
      email: entry.principal.email ?? account.email,
      displayName: entry.principal.displayName,
    },
    tenantId: entry.tenantId,
    tenantSessionId: entry.tenantSessionId,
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

/** Whether the global Account credential itself verifies — a password
 *  validity probe. Tenant entry is deliberately NOT part of this check;
 *  use `login()` where membership/select-tenant must also be proven. */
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

const PLATFORM_AUTH_ROUTES = new Set([
  "login",
  "refresh",
  "logout",
  "csrf",
  "account",
  "memberships",
  "select-tenant",
  "change-password",
  "invite/accept",
]);

/** Mirror of the web client's audience split: Account/credential routes
 *  take the platform token; everything else takes the tenant token. */
function isPlatformPath(path: string): boolean {
  if (!path.startsWith("/api/auth/")) return false;
  const rest = path.slice("/api/auth/".length).split("?")[0] ?? "";
  return (
    PLATFORM_AUTH_ROUTES.has(rest) ||
    rest.startsWith("mfa/") ||
    rest.startsWith("password-reset/") ||
    rest.startsWith("email/")
  );
}

/** Authenticated call on a held session — mutating calls must carry
 *  the session's `X-CSRF-Token` (the jar has the cookies). */
export async function authed(
  session: Session,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
) {
  const bearer = isPlatformPath(path)
    ? session.platformAccessToken
    : session.accessToken;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${bearer}`,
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
