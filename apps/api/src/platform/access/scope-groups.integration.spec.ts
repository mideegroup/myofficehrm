import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import { ScopeGroupRepository } from "../../shared/access/scope-group.repository.js";
import { AuthRepository } from "../../shared/auth/auth.repository.js";
import type {
  AuthPrincipal,
  ScopedGrant,
} from "../../shared/auth/principal.js";
import { normalizeEmail } from "../../shared/auth/password-policy.js";
import type { UserRow } from "../../shared/auth/rows.js";
import {
  ScopeResolver,
  scopeCovers,
  scopeVisibleIds,
} from "../../shared/auth/scope-resolver.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../../shared/crypto/tenant-key-store.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import { OrgRepository } from "../../shared/org/org.repository.js";
import { TenantSeedRepository } from "../../shared/provisioning/tenant-seed.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { specTenantDirectory } from "../../shared/jobs/spec-tenant-directory.js";
import { SCOPE_GROUP_ERROR_CODES } from "./scope-group.errors.js";
import { ScopeGroupService } from "./scope-group.service.js";
import type { ScopeGroupRequestMeta } from "./scope-group.service.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
} from "../../shared/testing/principal-fixtures.js";

/**
 * The scope-group extension of P2-T8's scope model (`03` §3's fourth
 * `user_roles` bound — `scope_group_id`; employee-core §8), proven
 * end-to-end at the resolver layer (the set algebra every service
 * consumes):
 *
 *  • A named collection carries the bound ONCE — `scope_group_id` →
 *    live member-bound expansion (`scope_group_members` → dept/
 *    location → employee ids); adding office #21 widens every grant
 *    bound to the group with ZERO `user_roles` writes, removing a
 *    member narrows.
 *  • Within-grant INTERSECT holds (group ∩ location narrows);
 *    across-grant UNION holds; a NULL-bound grant still swallows
 *    scoped ones ("all" wins — recorded invariant).
 *  • Member = NODE-ONLY (recorded ruling): a department member bounds
 *    the dept's DIRECT membership — no subtree expansion.
 *  • §10 lifecycle: archive gated on `user_roles` bindings ONLY
 *    (`archiveReferences` — members don't block archive); hard-delete
 *    gated on both; the org-side `references:` gate + RESTRICT FK
 *    backstop a bound org node's delete.
 *
 * Fixtures are repo-level rows (the spec tests RESOLUTION, not hire
 * semantics — platform/ can't reach hrm/, and doesn't need to:
 * `loadPrincipal` → `ScopeResolver` is the whole production path).
 * DB-gated: BUSINESS_DATABASE_URL + CATALOG_DATABASE_URL, the real
 * Nest DI tree inside TenantContext — RLS is the production path.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const tenantA = randomUUID();
const tenantB = randomUUID();

const directoryModule = specTenantDirectory([
  {
    id: tenantA as TenantId,
    slug: "spec-scope-a",
    name: "spec-scope-a",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
  {
    id: tenantB as TenantId,
    slug: "spec-scope-b",
    name: "spec-scope-b",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
]);

let app: INestApplicationContext;
let context: TenantContext;
let scopeGroups: ScopeGroupService;
let scopeGroupRepo: ScopeGroupRepository;
let scope: ScopeResolver;
let repo: EmployeeRepository;
let orgRepo: OrgRepository;
let authRepo: AuthRepository;
let seeds: TenantSeedRepository;

const seededUserIds: { tenantId: string; userId: string }[] = [];
const seededRoleIds: string[] = [];
const seededPermissionIds: string[] = [];

async function bootContext(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { PlatformModule }] = await Promise.all([
    import("../../shared/shared.module.js"),
    import("../platform.module.js"),
  ]);
  // Global like the prod CryptoModule — MfaService's TenantDekService
  // dep resolves only through a global registration (the auth-flows
  // spec's shim, same shape): platform/ can't reach catalog/'s
  // CryptoModule, so the suite composes the in-memory key store over
  // the real env KEK provider.
  @Global()
  @Module({
    providers: [
      {
        provide: TenantDekService,
        useFactory: (): TenantDekService =>
          new TenantDekService(
            new InMemoryTenantKeyStore(),
            new EnvKmsProvider(parseKmsMasterKey(process.env.KMS_MASTER_KEY!)),
          ),
      },
    ],
    exports: [TenantDekService],
  })
  class SpecCryptoModule {}
  @Module({
    imports: [SharedModule, PlatformModule, SpecCryptoModule, directoryModule],
  })
  class TestModule {}
  const ctx = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
  });
  await ctx.init();
  return ctx;
}

function run<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  return context.run(
    {
      tenantId: tenantId as TenantId,
      isolationTier: "shared",
      dbClusterKey: "default",
      source: "job",
    },
    fn,
  );
}

const META: ScopeGroupRequestMeta = {
  ip: "203.0.113.21",
  userAgent: "scope-groups-spec/1.0",
  requestId: randomUUID(),
};

function grant(
  keys: readonly string[],
  bounds: Partial<ScopedGrant> = {},
): ScopedGrant {
  return {
    roleKey: "spec",
    keys: new Set(keys),
    scopeType:
      bounds.scopeType ??
      (bounds.scopeDepartmentId != null ||
      bounds.scopeLocationId != null ||
      bounds.scopeManagerId != null ||
      bounds.scopeGroupId != null
        ? "scoped"
        : "all"),

    scopeDepartmentId: bounds.scopeDepartmentId ?? null,
    scopeLocationId: bounds.scopeLocationId ?? null,
    scopeManagerId: bounds.scopeManagerId ?? null,
    scopeGroupId: bounds.scopeGroupId ?? null,
  };
}

function actor(
  tenantId: string,
  extra: {
    permissions?: string[];
    roles?: string[];
    userId?: string;
    grants?: ScopedGrant[];
  } = {},
): AuthPrincipal {
  const permissions = new Set(
    extra.permissions ?? [
      "scope-groups:read",
      "scope-groups:write",
      "scope-groups:archive",
      "scope-groups:restore",
      "scope-groups:purge",
      "scope-groups:hard-delete",
      "employee:read",
    ],
  );
  return {
    userId: (extra.userId ?? TEST_ACTOR_PRINCIPAL_ID) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "scope-groups-spec@example.invalid",
      displayName: "Scope Groups Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set(extra.roles ?? []),
    scope: {
      grants: extra.grants ?? [grant([...permissions])],
    },
  };
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code?: string,
): Promise<void> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  if (code !== undefined) expect(errorCode(err)).toBe(code);
}

const num = (prefix: string) =>
  `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();

/** Repo-level org fixtures — a legal entity + department + location. */
async function seedOrgRefs() {
  return orgRepo.withTx(async (tx) => {
    const entity = await orgRepo.insertLegalEntity(tx, {
      name: `Spec Entity ${num("E")}`,
      code: num("ENT"),
      country: "LK",
      currencyCode: "LKR",
      timezone: "Asia/Colombo",
    });
    const department = await orgRepo.insertDepartment(tx, {
      name: `Spec Dept ${num("D")}`,
      code: num("DEP"),
      legalEntityId: entity.id,
    });
    const location = await orgRepo.insertLocation(tx, {
      name: `Spec Location ${num("L")}`,
      code: num("LOC"),
      country: "LK",
      timezone: "Asia/Colombo",
    });
    return { entity, department, location };
  });
}

/** A bare employee row — departmentId/locationId are the only fields
 *  the scope bounds read. */
async function seedEmployee(
  bound: { departmentId?: string; locationId?: string } = {},
) {
  return repo.withTx((tx) =>
    repo.insertEmployee(tx, {
      firstName: "Spec",
      lastName: `Person-${num("N")}`,
      employeeNumber: num("EMP"),
      departmentId: bound.departmentId ?? null,
      locationId: bound.locationId ?? null,
    }),
  );
}

async function seedUser(tenantId: string): Promise<UserRow> {
  const email = `u-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      platformUserId: randomUUID(),
      displayName: "Scope Spec User",
      status: "active",
    }),
  );
  seededUserIds.push({ tenantId, userId: user.id });
  return user;
}

/** The real loadPrincipal path — a `user_roles` binding → session →
 *  folded scope descriptor → principal (the rowset spec's shape). */
async function loadScopedActor(
  tenantId: string,
  user: UserRow,
): Promise<AuthPrincipal> {
  const psid = randomUUID();
  const session = await run(tenantId, () =>
    authRepo.createSession({
      id: randomUUID(),
      userId: user.id,
      platformSessionId: psid,
      lastUsedAt: new Date(),
      idleExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    }),
  );
  const loaded = await run(tenantId, () =>
    authRepo.loadPrincipal({
      sessionId: session.id,
      userId: user.id,
      platformSessionId: psid,
      accountId: user.platformUserId!,
    }),
  );
  expect(loaded).toBeDefined();
  return {
    userId: user.id as UserId,
    accountId: user.platformUserId!,
    tenantSessionId: session.id as SessionId,
    platformSessionId: psid,
    tenantId: tenantId as TenantId,
    user: {
      email: loaded!.user.email,
      displayName: loaded!.user.displayName,
      status: loaded!.user.status,
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions: new Set(loaded!.permissions),
    roles: new Set(loaded!.roles),
    scope: { grants: loaded!.grants },
  };
}

/** A real `user_roles` binding carrying `scopeGroupId` — through
 *  `assignUserRole` (the grant-assignment seam) → `loadPrincipal`. */
async function seedScopedGrant(
  tenantId: string,
  bounds: {
    scopeGroupId?: string;
    scopeLocationId?: string;
    scopeDepartmentId?: string;
  },
): Promise<AuthPrincipal> {
  const user = await seedUser(tenantId);
  const role = await run(tenantId, () =>
    authRepo.createRole({ key: `spec-${num("SG")}`, name: "Scoped Spec" }),
  );
  seededRoleIds.push(role.id);
  let permission = await run(tenantId, () =>
    authRepo.findPermissionByKey("employee:read"),
  );
  if (permission === undefined) {
    permission = await run(tenantId, () =>
      authRepo.createPermission({ key: "employee:read" }),
    );
    seededPermissionIds.push(permission.id);
  }
  await run(tenantId, async () => {
    await authRepo.grantPermissionToRole(role.id, permission.id);
    await authRepo.assignUserRole({
      userId: user.id,
      roleId: role.id,
      scopeType: "scoped",
      ...bounds,
    });
  });
  return loadScopedActor(tenantId, user);
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "cd".repeat(32);
  app = await bootContext();
  context = app.get(TenantContext);
  scopeGroups = app.get(ScopeGroupService);
  scopeGroupRepo = app.get(ScopeGroupRepository);
  scope = app.get(ScopeResolver);
  repo = app.get(EmployeeRepository);
  orgRepo = app.get(OrgRepository);
  authRepo = app.get(AuthRepository);
  seeds = app.get(TenantSeedRepository);
  for (const tenantId of [tenantA, tenantB]) {
    await run(tenantId, () => seedActorPrincipalFixtures(authRepo));
  }
});

afterAll(async () => {
  if (!DB) return;
  try {
    for (const tenantId of [tenantA, tenantB]) {
      await run(tenantId, async () => {
        await repo.withTx((tx) => repo.purgeEmployeeData(tx));
        // user deletes cascade user_roles — they must precede the
        // group deletes (user_roles.scope_group_id RESTRICTs).
        await deleteTenantFixtureRows([tenantId]);
        for (const id of seededRoleIds) await authRepo.deleteRole(id);
        // scope_group_members RESTRICT — groups release org refs
        // before the org purge; members die with the group rows here.
        await scopeGroupRepo.withTx(async (tx) => {
          for (const g of await scopeGroupRepo.listScopeGroups(tx)) {
            for (const m of await scopeGroupRepo.listScopeGroupMembers(
              tx,
              g.id,
            )) {
              await scopeGroupRepo.deleteScopeGroupMember(tx, m.id);
            }
            await scopeGroupRepo.deleteScopeGroup(tx, g.id);
          }
        });
        for (const id of seededPermissionIds) {
          await authRepo.deletePermission(id);
        }
        await orgRepo.withTx((tx) => orgRepo.purgeOrgData(tx));
        await authRepo.deleteAllEvents();
      });
    }
  } finally {
    await app.close();
  }
});

// ── CRUD + members + lifecycle gates ────────────────────────────────

describe("scope groups — CRUD + members + lifecycle", () => {
  envIt(
    "create → name dedupe 409 → rename → add/remove member bounds → list/get",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const refs = await run(tenantA, () => seedOrgRefs());

      const created = await run(tenantA, () =>
        scopeGroups.create(
          { name: "Region Offices", description: "all branch offices" },
          a,
          META,
        ),
      );
      const groupId = created.item.id;
      expect(created.item.name).toBe("Region Offices");

      // The live name_normalized unique — a second live row with the
      // same normalized name is a domain 409 (case/punct folded).
      await expectHttpError(
        run(tenantA, () =>
          scopeGroups.create({ name: "region  offices!" }, a, META),
        ),
        409,
        SCOPE_GROUP_ERROR_CODES.SCOPE_GROUP_NAME_IN_USE,
      );

      const renamed = await run(tenantA, () =>
        scopeGroups.update(groupId, { name: "Branch Offices" }, a, META),
      );
      expect(renamed.item.name).toBe("Branch Offices");
      const stored = await run(tenantA, () =>
        scopeGroupRepo.withTx((tx) =>
          scopeGroupRepo.findScopeGroupById(tx, groupId),
        ),
      );
      expect(stored?.createdBy).toBe(a.userId);
      expect(stored?.updatedBy).toBe(a.userId);

      // The bound must name a live org node (§10 write-side reference
      // validation) — a fabricated id is a domain 422, not a raw FK.
      await expectHttpError(
        run(tenantA, () =>
          scopeGroups.addMember(
            groupId,
            { departmentId: randomUUID() },
            a,
            META,
          ),
        ),
        422,
        SCOPE_GROUP_ERROR_CODES.SCOPE_GROUP_MEMBER_INVALID,
      );
      const deptMember = await run(tenantA, () =>
        scopeGroups.addMember(
          groupId,
          { departmentId: refs.department.id },
          a,
          META,
        ),
      );
      const locMember = await run(tenantA, () =>
        scopeGroups.addMember(
          groupId,
          { locationId: refs.location.id },
          a,
          META,
        ),
      );
      // Idempotent re-add — the same bound returns the same member row.
      const again = await run(tenantA, () =>
        scopeGroups.addMember(
          groupId,
          { departmentId: refs.department.id },
          a,
          META,
        ),
      );
      expect(again.item.id).toBe(deptMember.item.id);
      const storedMember = await run(tenantA, () =>
        scopeGroupRepo.withTx((tx) =>
          scopeGroupRepo.findScopeGroupMemberById(tx, deptMember.item.id),
        ),
      );
      expect(storedMember?.createdBy).toBe(a.userId);

      const got = await run(tenantA, () => scopeGroups.get(groupId));
      expect(got.item.id).toBe(groupId);
      expect(got.members.map((m) => m.id).sort()).toEqual(
        [deptMember.item.id, locMember.item.id].sort(),
      );

      const listed = await run(tenantA, () =>
        scopeGroups.list({ view: "list" }, a),
      );
      expect(listed.items.some((g) => g.id === groupId)).toBe(true);

      const removed = await run(tenantA, () =>
        scopeGroups.removeMember(groupId, locMember.item.id, a, META),
      );
      expect(removed.removed).toBe(true);
      const afterRemove = await run(tenantA, () => scopeGroups.get(groupId));
      expect(afterRemove.members.map((m) => m.id)).toEqual([
        deptMember.item.id,
      ]);
    },
  );

  envIt(
    "archive is user_roles-gated ONLY — members never block; restore lands; the scope-groups:* keys seed on a real tenant",
    { timeout: TEST_TIMEOUT },
    async () => {
      // The seeded tenant carries the dedicated key set end-to-end.
      const seeded = await seeds.seedTenant(tenantB, {
        email: `admin-${randomUUID()}@spec.invalid`,
        normalizedEmail: normalizeEmail(`admin-${randomUUID()}@spec.invalid`),
        displayName: "Spec Admin",
      });
      seededUserIds.push({ tenantId: tenantB, userId: seeded.adminUserId });
      for (const key of [
        "scope-groups:read",
        "scope-groups:write",
        "scope-groups:archive",
        "scope-groups:restore",
        "scope-groups:purge",
        "scope-groups:hard-delete",
      ]) {
        const p = await run(tenantB, () => authRepo.findPermissionByKey(key));
        expect(p?.key).toBe(key);
      }

      const a = actor(tenantB);
      const refs = await run(tenantB, () => seedOrgRefs());
      const group = await run(tenantB, () =>
        scopeGroups.create({ name: "Archiveable Group" }, a, META),
      );
      await run(tenantB, () =>
        scopeGroups.addMember(
          group.item.id,
          { departmentId: refs.department.id },
          a,
          META,
        ),
      );
      // Members present, zero user_roles → archive lands (members are
      // the group's own content; archive keeps them for restore).
      const archived = await run(tenantB, () =>
        scopeGroups.archive(group.item.id, a, META),
      );
      expect(archived.item.deletedAt).not.toBeNull();
      expect(archived.item.active).toBe(false);
      const restored = await run(tenantB, () =>
        scopeGroups.restore(group.item.id, a, META),
      );
      expect(restored.item.deletedAt).toBeNull();
      expect(restored.item.active).toBe(true);
    },
  );

  envIt(
    "archive + hard-delete block while a user_roles binding references the group (SCOPE_GROUP_REFERENCED); clearing the grant unblocks",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const group = await run(tenantA, () =>
        scopeGroups.create({ name: `Grant-Bound ${num("G")}` }, a, META),
      );
      const user = await seedUser(tenantA);
      const role = await run(tenantA, () =>
        authRepo.createRole({ key: `spec-${num("GB")}`, name: "Bound" }),
      );
      seededRoleIds.push(role.id);
      await run(tenantA, () =>
        authRepo.assignUserRole({
          userId: user.id,
          roleId: role.id,
          scopeType: "scoped",
          scopeGroupId: group.item.id,
        }),
      );

      await expectHttpError(
        run(tenantA, () => scopeGroups.archive(group.item.id, a, META)),
        409,
        SCOPE_GROUP_ERROR_CODES.SCOPE_GROUP_REFERENCED,
      );
      // Hard-delete 409s on the same inbound binding (references:
      // user_roles + members — the report names what holds it).
      await expectHttpError(
        run(tenantA, () => scopeGroups.hardDelete(group.item.id, a, META)),
        409,
        SCOPE_GROUP_ERROR_CODES.SCOPE_GROUP_REFERENCED,
      );

      // Release the binding (the user_roles row cascades with the
      // role) → archive now lands. Principals themselves are never
      // hard-deleted through the runtime role.
      await run(tenantA, () => authRepo.deleteRole(role.id));
      const archived = await run(tenantA, () =>
        scopeGroups.archive(group.item.id, a, META),
      );
      expect(archived.item.deletedAt).not.toBeNull();
    },
  );
});

// ── Resolver expansion — the live member-bound union ────────────────

describe("scope-group expansion — live member bounds", () => {
  envIt(
    "a group bound resolves the UNION of member depts/locations LIVE; adding a member post-grant widens the SAME grant (zero user_roles writes); removing narrows",
    { timeout: TEST_TIMEOUT },
    async () => {
      const refs = await run(tenantA, () => seedOrgRefs());
      const inDept = await run(tenantA, () =>
        seedEmployee({ departmentId: refs.department.id }),
      );
      const inLoc = await run(tenantA, () =>
        seedEmployee({ locationId: refs.location.id }),
      );
      const outRow = await run(tenantA, () => seedEmployee());

      const a = actor(tenantA);
      const group = await run(tenantA, () =>
        scopeGroups.create({ name: `Offices ${num("GO")}` }, a, META),
      );
      await run(tenantA, () =>
        scopeGroups.addMember(
          group.item.id,
          { departmentId: refs.department.id },
          a,
          META,
        ),
      );

      // ONE grant row on the group — the real loadPrincipal path:
      // user_roles.scope_group_id → folded ScopedGrant → resolver.
      const scoped = await seedScopedGrant(tenantA, {
        scopeGroupId: group.item.id,
      });
      expect(scoped.scope.grants[0]!.scopeGroupId).toBe(group.item.id);
      const visible1 = await run(tenantA, () =>
        scopeGroupRepo.withTx((tx) =>
          scope
            .resolve(tx, scoped)
            .then((s) => scopeVisibleIds(s, ["employee:read"])),
        ),
      );
      expect(visible1).not.toBe("all");
      expect((visible1 as ReadonlySet<string>).has(inDept.id)).toBe(true);
      expect((visible1 as ReadonlySet<string>).has(inLoc.id)).toBe(false);
      expect((visible1 as ReadonlySet<string>).has(outRow.id)).toBe(false);

      // Adding office #21 to the GROUP widens the SAME grant — the
      // user_roles row is untouched (live expansion is the point).
      await run(tenantA, () =>
        scopeGroups.addMember(
          group.item.id,
          { locationId: refs.location.id },
          a,
          META,
        ),
      );
      const visible2 = await run(tenantA, () =>
        scopeGroupRepo.withTx((tx) =>
          scope
            .resolve(tx, scoped)
            .then((s) => scopeVisibleIds(s, ["employee:read"])),
        ),
      );
      const vis2 = visible2 as ReadonlySet<string>;
      expect(vis2.has(inDept.id)).toBe(true);
      expect(vis2.has(inLoc.id)).toBe(true);
      expect(vis2.has(outRow.id)).toBe(false);

      // Removing the member narrows — again, zero user_roles writes.
      const got = await run(tenantA, () => scopeGroups.get(group.item.id));
      const locMember = got.members.find(
        (m) => m.locationId === refs.location.id,
      )!;
      await run(tenantA, () =>
        scopeGroups.removeMember(group.item.id, locMember.id, a, META),
      );
      const visible3 = await run(tenantA, () =>
        scopeGroupRepo.withTx((tx) =>
          scope
            .resolve(tx, scoped)
            .then((s) => scopeVisibleIds(s, ["employee:read"])),
        ),
      );
      const vis3 = visible3 as ReadonlySet<string>;
      expect(vis3.has(inDept.id)).toBe(true);
      expect(vis3.has(inLoc.id)).toBe(false);
    },
  );

  envIt(
    "`active=false` suspends a bound group — expansion resolves EMPTY (narrows to nobody, never widens); reactivate restores",
    { timeout: TEST_TIMEOUT },
    async () => {
      const refs = await run(tenantA, () => seedOrgRefs());
      const inDept = await run(tenantA, () =>
        seedEmployee({ departmentId: refs.department.id }),
      );
      const a = actor(tenantA);
      const group = await run(tenantA, () =>
        scopeGroups.create({ name: `Suspend ${num("GS")}` }, a, META),
      );
      await run(tenantA, () =>
        scopeGroups.addMember(
          group.item.id,
          { departmentId: refs.department.id },
          a,
          META,
        ),
      );
      const scoped = await seedScopedGrant(tenantA, {
        scopeGroupId: group.item.id,
      });
      const covered = async () =>
        run(tenantA, () =>
          scopeGroupRepo.withTx((tx) =>
            scope
              .resolve(tx, scoped)
              .then((s) => s.grants[0]!.employees as ReadonlySet<string>),
          ),
        );
      expect((await covered()).has(inDept.id)).toBe(true);

      // Archive can't fire under the binding — `active=false` is the
      // ONLY suspend lever. The bound still pushes into the intersect
      // (as an empty set): the grant covers NOBODY, never widens.
      await run(tenantA, () =>
        scopeGroups.update(group.item.id, { active: false }, a, META),
      );
      const suspended = await covered();
      expect(suspended).not.toBe("all");
      expect(suspended.size).toBe(0);

      await run(tenantA, () =>
        scopeGroups.update(group.item.id, { active: true }, a, META),
      );
      expect((await covered()).has(inDept.id)).toBe(true);
    },
  );

  envIt(
    "within-grant INTERSECT — group ∩ location bound narrows; across-grant UNION holds; a NULL-bound grant swallows scoped grants",
    { timeout: TEST_TIMEOUT },
    async () => {
      const refs = await run(tenantA, () => seedOrgRefs());
      const inDeptInLoc = await run(tenantA, () =>
        seedEmployee({
          departmentId: refs.department.id,
          locationId: refs.location.id,
        }),
      );
      const inDeptNotLoc = await run(tenantA, () =>
        seedEmployee({ departmentId: refs.department.id }),
      );
      const inLocNotDept = await run(tenantA, () =>
        seedEmployee({ locationId: refs.location.id }),
      );

      const a = actor(tenantA);
      const group = await run(tenantA, () =>
        scopeGroups.create({ name: `Intersect ${num("GI")}` }, a, META),
      );
      await run(tenantA, () =>
        scopeGroups.addMember(
          group.item.id,
          { departmentId: refs.department.id },
          a,
          META,
        ),
      );

      // group ∩ location — the intersect narrows to inDeptInLoc only.
      const resolved = await run(tenantA, () =>
        scopeGroupRepo.withTx((tx) =>
          scope.resolve(
            tx,
            actor(tenantA, {
              grants: [
                grant(["employee:read"], {
                  scopeGroupId: group.item.id,
                  scopeLocationId: refs.location.id,
                }),
              ],
            }),
          ),
        ),
      );
      const covered = resolved.grants[0]!.employees;
      expect(covered).not.toBe("all");
      const coveredSet = covered as ReadonlySet<string>;
      expect(coveredSet.has(inDeptInLoc.id)).toBe(true);
      expect(coveredSet.has(inDeptNotLoc.id)).toBe(false);
      expect(coveredSet.has(inLocNotDept.id)).toBe(false);

      // Across-grant UNION — a second grant on the location alone adds
      // its rows to the visible set (grants union, bounds intersect).
      const resolved2 = await run(tenantA, () =>
        scopeGroupRepo.withTx((tx) =>
          scope.resolve(
            tx,
            actor(tenantA, {
              grants: [
                grant(["employee:read"], {
                  scopeGroupId: group.item.id,
                  scopeLocationId: refs.location.id,
                }),
                grant(["employee:read"], {
                  scopeLocationId: refs.location.id,
                }),
              ],
            }),
          ),
        ),
      );
      const visible = scopeVisibleIds(resolved2, ["employee:read"]);
      expect(visible).not.toBe("all");
      const visSet = visible as ReadonlySet<string>;
      expect(visSet.has(inDeptInLoc.id)).toBe(true);
      expect(visSet.has(inLocNotDept.id)).toBe(true);
      expect(visSet.has(inDeptNotLoc.id)).toBe(false);

      // A NULL-bound grant still swallows scoped ones — "all" wins.
      const resolved3 = await run(tenantA, () =>
        scopeGroupRepo.withTx((tx) =>
          scope.resolve(
            tx,
            actor(tenantA, {
              grants: [
                grant(["employee:read"], {
                  scopeGroupId: group.item.id,
                }),
                grant(["employee:read"]),
              ],
            }),
          ),
        ),
      );
      expect(scopeVisibleIds(resolved3, ["employee:read"])).toBe("all");
      // scopeCovers agrees — the group-bound grant alone covers its
      // member rows; the unbounded grant covers everything.
      expect(scopeCovers(resolved3, inDeptNotLoc.id, "employee:read")).toBe(
        true,
      );
    },
  );

  envIt(
    "scope_type='self' resolves the linked SEPARATED employee only — team keys never widen it",
    { timeout: TEST_TIMEOUT },
    async () => {
      const user = await seedUser(tenantA);
      const role = await run(tenantA, () =>
        authRepo.createRole({ key: `spec-${num("SELF")}`, name: "Self Spec" }),
      );
      seededRoleIds.push(role.id);
      for (const key of ["employee:read", "team:read"] as const) {
        let permission = await run(tenantA, () =>
          authRepo.findPermissionByKey(key),
        );
        if (permission === undefined) {
          permission = await run(tenantA, () =>
            authRepo.createPermission({ key }),
          );
          seededPermissionIds.push(permission.id);
        }
        await run(tenantA, () =>
          authRepo.grantPermissionToRole(role.id, permission.id),
        );
      }
      await run(tenantA, () =>
        authRepo.assignUserRole({
          userId: user.id,
          roleId: role.id,
          scopeType: "self",
        }),
      );

      // Alumni are exactly the case adr/0009 names: the employee row is
      // separated, the principal stays active, and self scope still
      // resolves the row. A direct report exists solely to prove the
      // self grant never widens into team visibility.
      const own = await run(tenantA, () =>
        repo.withTx((tx) =>
          repo.insertEmployee(tx, {
            firstName: "Alum",
            lastName: `Self-${num("N")}`,
            employeeNumber: num("ALU"),
            status: "separated",
            userId: user.id,
          }),
        ),
      );
      const report = await run(tenantA, () =>
        repo.withTx((tx) =>
          repo.insertEmployee(tx, {
            firstName: "Report",
            lastName: `Self-${num("N")}`,
            employeeNumber: num("REP"),
            managerId: own.id,
          }),
        ),
      );

      const principal = await loadScopedActor(tenantA, user);
      expect(principal.scope.grants[0]?.scopeType).toBe("self");
      const resolved = await run(tenantA, () =>
        scopeGroupRepo.withTx((tx) => scope.resolve(tx, principal)),
      );
      // findEmployeeByUserId carrying separated rows is the load-bearing
      // alumni behavior — ownEmployeeId is present precisely because the
      // lookup did not filter the lifecycle state out.
      expect(resolved.ownEmployeeId).toBe(own.id);
      expect(scopeCovers(resolved, own.id, "employee:read")).toBe(true);
      expect(scopeCovers(resolved, report.id, "employee:read")).toBe(false);
      expect(scopeCovers(resolved, report.id, "team:read")).toBe(false);
      const visible = scopeVisibleIds(resolved, ["employee:read"]);
      expect(visible).not.toBe("all");
      expect([...(visible as ReadonlySet<string>)]).toEqual([own.id]);
      const teamVisible = scopeVisibleIds(resolved, ["team:read"]);
      expect(teamVisible).not.toBe("all");
      expect((teamVisible as ReadonlySet<string>).size).toBe(0);
    },
  );

  envIt(
    "member = NODE-ONLY — a department member bounds direct membership, never the subtree (recorded ruling)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const refs = await run(tenantA, () => seedOrgRefs());
      // A child department under the bound one — a group bound on the
      // PARENT covers parent employees only, never the child's.
      const childDept = await run(tenantA, () =>
        orgRepo.withTx((tx) =>
          orgRepo.insertDepartment(tx, {
            name: `Child Dept ${num("CD")}`,
            code: num("CDEP"),
            legalEntityId: refs.entity.id,
            parentDepartmentId: refs.department.id,
          }),
        ),
      );
      const inParent = await run(tenantA, () =>
        seedEmployee({ departmentId: refs.department.id }),
      );
      const inChild = await run(tenantA, () =>
        seedEmployee({ departmentId: childDept.id }),
      );

      const group = await run(tenantA, () =>
        scopeGroups.create({ name: `NodeOnly ${num("GN")}` }, a, META),
      );
      await run(tenantA, () =>
        scopeGroups.addMember(
          group.item.id,
          { departmentId: refs.department.id },
          a,
          META,
        ),
      );
      const resolved = await run(tenantA, () =>
        scopeGroupRepo.withTx((tx) =>
          scope.resolve(
            tx,
            actor(tenantA, {
              grants: [
                grant(["employee:read"], { scopeGroupId: group.item.id }),
              ],
            }),
          ),
        ),
      );
      const coveredSet = resolved.grants[0]!.employees as ReadonlySet<string>;
      expect(coveredSet.has(inParent.id)).toBe(true);
      // The recorded node-only ruling: the subtree does NOT leak in —
      // subtree groups are a documented deferral, not today's shape.
      expect(coveredSet.has(inChild.id)).toBe(false);
    },
  );

  envIt(
    "the bound org node can't die under a group — RESTRICT FK backstops + the references-gate count names scopeGroupMember",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const refs = await run(tenantA, () => seedOrgRefs());
      const group = await run(tenantA, () =>
        scopeGroups.create({ name: `Guarded ${num("GG")}` }, a, META),
      );
      await run(tenantA, () =>
        scopeGroups.addMember(
          group.item.id,
          { departmentId: refs.department.id },
          a,
          META,
        ),
      );
      // The references-gate input (what the org service's
      // `references:` reports): the member bound counts like a
      // user_roles scope bound.
      const inbound = await run(tenantA, () =>
        orgRepo.withTx((tx) =>
          orgRepo.countScopeGroupMembersByDepartment(tx, refs.department.id),
        ),
      );
      expect(inbound).toBe(1);
      // And the RESTRICT FK itself blocks the physical delete — the
      // member row must be removed first (force-admin-awareness is the
      // intent).
      const err = await run(tenantA, () =>
        orgRepo
          .withTx((tx) => orgRepo.hardDeleteDepartment(tx, refs.department.id))
          .catch((e: unknown) => e),
      );
      expect(err).toBeInstanceOf(Error);
      // Removing the bound releases the node.
      const got = await run(tenantA, () => scopeGroups.get(group.item.id));
      await run(tenantA, () =>
        scopeGroups.removeMember(group.item.id, got.members[0]!.id, a, META),
      );
      const after = await run(tenantA, () =>
        orgRepo.withTx((tx) =>
          orgRepo.countScopeGroupMembersByDepartment(tx, refs.department.id),
        ),
      );
      expect(after).toBe(0);
    },
  );
});
