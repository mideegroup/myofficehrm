import { expect, test } from "@playwright/test";

import { authed, login, tenantRequest } from "../src/api.js";
import { MEMBER, TENANTS } from "../src/e2e-env.js";
import { loadFixtures } from "../src/fixtures.js";

/**
 * `08` §6 "permission restrictions" — Phase-1-real denial, asserted
 * where the enforcement lives: server-side (`00` §3 — "hiding UI is
 * not authorization", and no permission-gated UI surface exists yet).
 *
 * The role-less member user logs in fine (authentication is not
 * authorization), then `POST /auth/invite` — gated on `user:invite`,
 * which its empty permission set lacks — answers 403
 * `PERMISSION_DENIED`. The admin's paired 201 proves the deny is
 * permission-scoped, not a dead route. The cross-tenant rows assert
 * the same fail-closed posture across the host map: an alpha tenant
 * Bearer under the beta context is refused, and a beta credential
 * presented under alpha verifies only as a global Account while the
 * host-bound membership projection offers no usable workspace (adr/0008).
 */
const alpha = TENANTS.alpha;
const beta = TENANTS.beta;

test("a role-less member is denied the user:invite surface; the admin is not", async () => {
  const member = await login(alpha, MEMBER.email, MEMBER.password);

  const me = await authed(member, "GET", "/api/auth/me");
  expect(me.status).toBe(200);
  expect(me.body?.data?.["permissions"]).not.toContain("user:invite");

  const denied = await authed(member, "POST", "/api/auth/invite", {
    email: `invitee-${Date.now()}@alpha.e2e.test`,
    displayName: "Invite Target",
  });
  expect(denied.status).toBe(403);
  const error = denied.body?.error as
    { code?: string; details?: { required?: string[] } } | undefined;
  expect(error?.code).toBe("PERMISSION_DENIED");
  expect(error?.details?.required).toContain("user:invite");

  const admin = await login(alpha, alpha.adminEmail, alpha.adminPassword);
  const allowed = await authed(admin, "POST", "/api/auth/invite", {
    email: `invitee-${Date.now()}-b@alpha.e2e.test`,
    displayName: "Invite Target",
  });
  expect(allowed.status).toBe(201);
});

test("tenant context is enforced across the host map — foreign tokens die and foreign credentials expose no workspace", async () => {
  const fixtures = await loadFixtures();
  const admin = await login(alpha, alpha.adminEmail, alpha.adminPassword);

  // Alpha's access token under beta's resolved context (the Host header
  // IS the tenant identity — the resolver keys on it) — the guard's
  // `claims.tid !== tenantId` check (RLS would refuse too).
  const betaApi = await tenantRequest(beta);
  const foreign = await betaApi.get("/api/auth/me", {
    headers: { Authorization: `Bearer ${admin.accessToken}` },
  });
  expect(foreign.status()).toBe(401);
  const foreignBody = (await foreign.json()) as {
    error?: { code?: string };
  };
  expect(foreignBody.error?.code).toBe("UNAUTHENTICATED");

  // Beta's admin credential under alpha's context — login itself is
  // Account-global under adr/0008, so the password verifies. The host
  // is still the tenant authority: alpha's membership projection hides
  // the beta membership, nothing auto-selects, and the credential has
  // no usable workspace here.
  const alphaApi = await tenantRequest(alpha);
  const crossLogin = await alphaApi.post("/api/auth/login", {
    data: { email: beta.adminEmail, password: beta.adminPassword },
  });
  expect(crossLogin.status()).toBe(201);
  const crossBody = (await crossLogin.json()) as {
    data?: {
      accessToken?: string;
      csrfToken?: string;
      memberships?: unknown[];
      autoSelectTenantId?: string | null;
    };
  };
  expect(crossBody.data?.memberships).toEqual([]);
  expect(crossBody.data?.autoSelectTenantId).toBeNull();

  // Even a client that knows beta's tenant id cannot exchange the
  // credential for a beta token through alpha's host — selection is
  // bound to the resolved host tenant before any token is minted.
  const crossSelect = await alphaApi.post("/api/auth/select-tenant", {
    data: { tenantId: fixtures.beta.tenantId },
    headers: {
      Authorization: `Bearer ${crossBody.data?.accessToken ?? ""}`,
      "X-CSRF-Token": crossBody.data?.csrfToken ?? "",
    },
  });
  expect(crossSelect.status()).toBe(403);
  const selectBody = (await crossSelect.json()) as {
    error?: { code?: string };
  };
  expect(selectBody.error?.code).toBe("TENANT_ACCESS_DENIED");
});
