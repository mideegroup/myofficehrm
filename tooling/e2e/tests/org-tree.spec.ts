import { expect, test } from "@playwright/test";

import { authed, login, tenantRequest } from "../src/api.js";
import { MEMBER, TENANTS } from "../src/e2e-env.js";

/**
 * P2-T5 — the org-structure surface end-to-end (spec `03` §4 +
 * employee-core §10): the department FOREST exercised through real
 * auth + real rows. The seeded tenant-admin carries the `org:*` keys
 * the seed binds (P1-T6's upgrade mechanism), so a real login drives
 * the whole path: create → reparent-invariant → tree read → deny
 * matrix → cross-tenant invisibility.
 *
 * Write/read shapes are the canon envelope: `{data: {item}}` for
 * writes, `{data: {items, nextCursor}}` for lists — the tree endpoint
 * materializes `path` + `children` (the picker shape P2-T6 consumes).
 */
const alpha = TENANTS.alpha;
const beta = TENANTS.beta;

const runTag = `e2e-${Date.now()}`;

interface OrgItem {
  id: string;
  code?: string;
  name?: string;
  active?: boolean;
  path?: string;
  children?: OrgItem[];
}

test("org surface: admin builds an entity-bound dept forest and the tree read returns the materialized shape", async () => {
  const admin = await login(alpha, alpha.adminEmail, alpha.adminPassword);

  const entity = await authed(admin, "POST", "/api/org/legal-entities", {
    name: `${runTag} Holdings`,
    code: `${runTag}-HQ`.toUpperCase().slice(0, 60),
    country: "LK",
    currencyCode: "LKR",
    timezone: "Asia/Colombo",
  });
  expect(entity.status).toBe(201);
  const entityId = (entity.body?.data?.["item"] as OrgItem).id;

  const mkDept = async (
    name: string,
    code: string,
    extra: Record<string, string> = {},
  ) => {
    const created = await authed(admin, "POST", "/api/org/departments", {
      name,
      code,
      legalEntityId: entityId,
      ...extra,
    });
    expect(created.status).toBe(201);
    return (created.body?.data?.["item"] as OrgItem).id;
  };

  const root = await mkDept(`${runTag} Exec`, `${runTag}-EX`.toUpperCase());
  const child = await mkDept(`${runTag} Eng`, `${runTag}-EN`.toUpperCase(), {
    parentDepartmentId: root,
  });
  const leaf = await mkDept(
    `${runTag} Platform`,
    `${runTag}-PL`.toUpperCase(),
    {
      parentDepartmentId: child,
    },
  );

  // The §4.1/§4.2 invariants are live at HTTP: reparenting the root
  // under its own leaf rejects the canon 422 shape.
  const cycle = await authed(admin, "PATCH", `/api/org/departments/${root}`, {
    parentDepartmentId: leaf,
  });
  expect(cycle.status).toBe(422);
  expect((cycle.body?.error as { code?: string })?.code).toBe("ORG_CYCLE");

  // The picker read P2-T6 consumes — nested children + materialized path.
  const tree = await authed(admin, "GET", "/api/org/departments/tree");
  expect(tree.status).toBe(200);
  const nodes = (tree.body?.data?.["items"] ?? []) as OrgItem[];
  const rootNode = nodes.find((n) => n.id === root);
  expect(rootNode).toBeDefined();
  const childNode = rootNode!.children?.find((n) => n.id === child);
  expect(childNode).toBeDefined();
  const leafNode = childNode!.children?.find((n) => n.id === leaf);
  expect(leafNode).toBeDefined();
  expect(leafNode!.path).toBe(
    `${runTag} Exec / ${runTag} Eng / ${runTag} Platform`,
  );
});

test("org surface deny matrix: member lacks org:read (403), the unauthenticated get 401, beta can't see alpha's forest", async () => {
  const admin = await login(alpha, alpha.adminEmail, alpha.adminPassword);
  const marker = await authed(admin, "POST", "/api/org/departments", {
    name: `${runTag} Marker`,
    code: `${runTag}-MK`.toUpperCase(),
  });
  expect(marker.status).toBe(201);
  const markerId = (marker.body?.data?.["item"] as OrgItem).id;

  // Role-less member — authenticated, but org:read is not in the set.
  const member = await login(alpha, MEMBER.email, MEMBER.password);
  const denied = await authed(member, "GET", "/api/org/departments/tree");
  expect(denied.status).toBe(403);
  const deniedError = denied.body?.error as
    { code?: string; details?: { required?: string[] } } | undefined;
  expect(deniedError?.code).toBe("PERMISSION_DENIED");
  expect(deniedError?.details?.required).toContain("org:read");

  // Unauthenticated — the guard's fail-closed posture on org routes.
  const anon = await tenantRequest(alpha);
  const unauth = await anon.get("/api/org/departments/tree");
  expect(unauth.status()).toBe(401);
  expect(
    ((await unauth.json()) as { error?: { code?: string } }).error?.code,
  ).toBe("UNAUTHENTICATED");

  // Cross-tenant — alpha's forest is RLS-invisible under beta: the
  // tree excludes it and the direct id 404s (never a leak).
  const betaAdmin = await login(beta, beta.adminEmail, beta.adminPassword);
  const betaTree = await authed(betaAdmin, "GET", "/api/org/departments/tree");
  expect(betaTree.status).toBe(200);
  const betaNodes = (betaTree.body?.data?.["items"] ?? []) as OrgItem[];
  expect(betaNodes.some((n) => n.id === markerId)).toBe(false);
  const foreignGet = await authed(
    betaAdmin,
    "GET",
    `/api/org/departments/${markerId}`,
  );
  expect(foreignGet.status).toBe(404);
});
