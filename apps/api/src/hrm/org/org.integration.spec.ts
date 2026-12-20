import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { ExecutionContext, INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import { AuthGuard } from "../../shared/auth/auth.guard.js";
import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import { REQUIRED_PERMISSIONS_KEY } from "../../shared/auth/decorators.js";
import type {
  AuthPrincipal,
  ScopedGrant,
} from "../../shared/auth/principal.js";
import { normalizeEmail } from "../../shared/auth/password-policy.js";
import type { UserRow } from "../../shared/auth/rows.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../../shared/crypto/tenant-key-store.js";
import {
  HIERARCHY_LOCK_DEPARTMENTS,
  OrgRepository,
  SEED_SYSADMIN_ROLE_KEY,
} from "../../shared/org/org.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { OrgController } from "./org.controller.js";
import {
  holidayCreateBody,
  parseBody,
  purgeBody,
  uuidParam,
  workScheduleCreateBody,
  workSchedulePatchBody,
} from "./org.dto.js";
import { ORG_ERROR_CODES } from "./org.errors.js";
import { OrgService, type OrgRequestMeta } from "./org.service.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
  TEST_STRANGER_PRINCIPAL_ID,
} from "../../shared/testing/principal-fixtures.js";
import {
  mintTenantAccess,
  specAccountPortsModule,
} from "../../shared/testing/tenant-access-fixtures.js";

/** adr/0008 — the platform-session directory double the guard reads. */
const specPorts = specAccountPortsModule();

/**
 * Org-structure acceptance suite (P2-T5, spec `03` §4 + §10 +
 * employee-core §§4.1–4.4, §8, §10): every §4 invariant has a REJECTING
 * case — entity/dept ancestry cycles, entity-inconsistent dept
 * ancestry, retirement-over-deletion (hard-delete-while-referenced
 * rejects; deactivate-while-referenced flags), inactive/archived write
 * targets, the `weeklyPattern`/`hoursPerWeek` warning — plus the §10
 * four-state transition matrix (archive/purge/restore/bulk/unpurge/
 * hard-delete gates, the three view filters, code-reserved-forever),
 * the real `AuthGuard` deny matrix against the REAL `OrgController`
 * handler metadata (unauthenticated → 401, missing `org:*` → 403
 * `PERMISSION_DENIED`, granted → pass), same-tx audit emission, and
 * cross-tenant RLS invisibility.
 *
 * DB-gated like the auth spec: needs BUSINESS_DATABASE_URL +
 * CATALOG_DATABASE_URL against a bootstrapped, migrated database.
 * Everything runs through the REAL Nest DI tree
 * (`createApplicationContext` over SharedModule + HrmModule — the same
 * providers the app wires) inside `TenantContext.run({source:"job"})`,
 * so RLS scoping is the production path, not a test double.
 *
 * The deny matrix needs no `platform/` import (the hrm bucket may only
 * reach `hrm`+`shared`): the spec mints the session + access token
 * through the shared seams directly (`AuthRepository.createSession` +
 * `AuthTokenService.signAccessToken`) — the same rows a real login
 * produces, so the guard's `loadPrincipal` path is fully live.
 *
 * Fixtures: two random tenant ids per run; teardown deletes auth rows
 * via the repo seam and org rows via the fixture-only `purgeOrgData`
 * (audit rows stay — append-only by grant posture).
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const tenantA = randomUUID();
const tenantB = randomUUID();

let app: INestApplicationContext;
let context: TenantContext;
let org: OrgService;
let orgRepo: OrgRepository;
let authRepo: AuthRepository;
let tokens: AuthTokenService;
let guard: AuthGuard;

// Fixture bookkeeping for teardown.
const seededUserIds: { tenantId: string; userId: string }[] = [];
const seededRoleIds: string[] = [];
const seededPermissionIds: string[] = [];

/**
 * SharedModule runs `validateEnv` at MODULE-EVAL time — the module tree
 * is imported lazily so env-free runs (`pnpm test` without DB) gate on
 * `envIt` instead of throwing at import.
 */
async function bootOrgContext(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { HrmModule }] = await Promise.all([
    import("../../shared/shared.module.js"),
    import("../hrm.module.js"),
  ]);
  // Global like the prod CryptoModule — the suite can't reach
  // catalog/'s CryptoModule (the element matrix); the in-memory key
  // store over the real env KEK satisfies SharedModule's DEK
  // consumers (the scope-groups shim, same shape).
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
    imports: [SharedModule, HrmModule, SpecCryptoModule, specPorts.module],
  })
  class TestOrgModule {}
  const ctx = await NestFactory.createApplicationContext(TestOrgModule, {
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

const META: OrgRequestMeta = {
  ip: "203.0.113.9",
  userAgent: "org-spec/1.0",
  requestId: randomUUID(),
};

/** Spec actor — the audit row binds `actor.userId`, so it must be a
 *  real uuid; the row needn't exist (actor ids are value refs).
 *  Defaults to the FULL org key set so writes/lifecycle paths stay
 *  reachable; `extra` overrides permissions/roles for the gate tests. */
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
      "org:read",
      "org:write",
      "org:archive",
      "org:restore",
      "org:purge",
      "org:hard-delete",
    ],
  );
  return {
    userId: (extra.userId ?? TEST_ACTOR_PRINCIPAL_ID) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "org-spec@example.invalid",
      displayName: "Org Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set(extra.roles ?? []),
    // P2-T8 — mirrors `loadPrincipal`: one unbounded grant holding the
    // same key set (a spec actor's flat set and scope never disagree).
    scope: {
      grants: extra.grants ?? [
        {
          roleKey: "spec",
          keys: permissions,
          scopeType: "all",

          scopeDepartmentId: null,
          scopeLocationId: null,
          scopeManagerId: null,
          scopeGroupId: null,
        },
      ],
    },
  };
}

/** The sysadmin actor — §10's role-gated paths (purged view, unpurge,
 *  the hard-delete privilege prong) bind this role key. */
function sysadmin(tenantId: string): AuthPrincipal {
  return actor(tenantId, { roles: [SEED_SYSADMIN_ROLE_KEY] });
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

/** Catches and asserts HttpException status (+ optional canon code). */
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

/** A mock ExecutionContext carrying a bare request for the real guard. */
function guardCtx(
  request: Record<string, unknown>,
  handler?: (...args: never[]) => unknown,
): ExecutionContext {
  return {
    getHandler: () => handler ?? (() => {}),
    getClass: () => OrgController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

/** Unique-per-run code so same-tenant unique checks never collide. */
const code = (prefix: string) =>
  `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();

async function seedEntity(
  tenantId: string,
  extra: { parentEntityId?: string; active?: boolean } = {},
) {
  const created = await run(tenantId, () =>
    org.createLegalEntity(
      {
        name: `Entity ${code("E")}`,
        code: code("ENT"),
        country: "LK",
        currencyCode: "LKR",
        timezone: "Asia/Colombo",
        ...extra,
      },
      actor(tenantId),
      META,
    ),
  );
  return created.item;
}

async function seedDepartment(
  tenantId: string,
  extra: {
    legalEntityId?: string;
    parentDepartmentId?: string;
  } = {},
  seedActor?: AuthPrincipal,
) {
  const created = await run(tenantId, () =>
    org.createDepartment(
      { name: `Dept ${code("D")}`, code: code("DEP"), ...extra },
      seedActor ?? actor(tenantId),
      META,
    ),
  );
  return created.item;
}

// ── Deny-matrix fixture: a real user + session + signed access token,
//    minted entirely through the shared seams. ──────────────────────

async function seedUserAndToken(
  tenantId: string,
): Promise<{ user: UserRow; accessToken: string }> {
  const email = `u-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      platformUserId: randomUUID(),
      displayName: "Org Spec User",
      status: "active",
    }),
  );
  seededUserIds.push({ tenantId, userId: user.id });
  const { accessToken } = await run(tenantId, () =>
    mintTenantAccess(
      { authRepo, tokens, directory: specPorts.directory },
      { tenantId, userId: user.id, accountId: user.platformUserId! },
    ),
  );
  return { user, accessToken };
}

async function grantPermission(
  tenantId: string,
  userId: string,
  key: string,
): Promise<void> {
  const role = await run(tenantId, () =>
    authRepo.createRole({ key: `spec-${key}`, name: `Spec ${key}` }),
  );
  seededRoleIds.push(role.id);
  const permission = await run(tenantId, () =>
    authRepo.createPermission({ key }),
  );
  seededPermissionIds.push(permission.id);
  await run(tenantId, async () => {
    await authRepo.grantPermissionToRole(role.id, permission.id);
    await authRepo.assignUserRole({ userId, roleId: role.id });
  });
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await bootOrgContext();
  context = app.get(TenantContext);
  org = app.get(OrgService);
  orgRepo = app.get(OrgRepository);
  authRepo = app.get(AuthRepository);
  tokens = app.get(AuthTokenService);
  guard = app.get(AuthGuard);
  for (const tenantId of [tenantA, tenantB]) {
    await run(tenantId, () => seedActorPrincipalFixtures(authRepo));
  }
});

afterAll(async () => {
  if (!DB) return;
  try {
    for (const tenantId of [tenantA, tenantB]) {
      await run(tenantId, async () => {
        await deleteTenantFixtureRows([tenantId]);
        for (const id of seededRoleIds) await authRepo.deleteRole(id);
        for (const id of seededPermissionIds) {
          await authRepo.deletePermission(id);
        }
        // Fixture-only seam — product code can never hard-delete these.
        await orgRepo.withTx((tx) => orgRepo.purgeOrgData(tx));
        await authRepo.deleteAllEvents();
      });
    }
  } finally {
    await app.close();
  }
});

describe("legal entities — CRUD + §4.1 code unique + ancestry cycles", () => {
  envIt(
    "create/list/get happy path; the write lands a same-tx audit row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const entity = await seedEntity(tenantA);
      expect(entity.active).toBe(true);

      const fetched = await run(tenantA, () => org.getLegalEntity(entity.id));
      expect(fetched.code).toBe(entity.code);

      const listed = await run(tenantA, () => org.listLegalEntities({}, a));
      expect(listed.items.some((e) => e.id === entity.id)).toBe(true);

      await run(tenantA, () =>
        org.updateLegalEntity(entity.id, { name: "Renamed" }, a, META),
      );
      expect(
        (await run(tenantA, () => org.getLegalEntity(entity.id))).name,
      ).toBe("Renamed");

      const logs = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      expect(
        logs.some(
          (row) =>
            row.action === "org.legalEntity.created" &&
            row.entityId === entity.id,
        ),
      ).toBe(true);
      expect(
        logs.some(
          (row) =>
            row.action === "org.legalEntity.updated" &&
            row.entityId === entity.id,
        ),
      ).toBe(true);
    },
  );

  envIt(
    "normalized-code unique: a case-variant code is ORG_DUPLICATE_CODE (409)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const dup = `DUP-${randomUUID().slice(0, 8)}`;
      await run(tenantA, () =>
        org.createLegalEntity(
          {
            name: "First",
            code: dup.toUpperCase(),
            country: "LK",
            currencyCode: "LKR",
            timezone: "Asia/Colombo",
          },
          a,
          META,
        ),
      );
      // Case-variant — the generated normalized column collides.
      await expectHttpError(
        run(tenantA, () =>
          org.createLegalEntity(
            {
              name: "Second",
              code: dup.toLowerCase(),
              country: "LK",
              currencyCode: "LKR",
              timezone: "Asia/Colombo",
            },
            a,
            META,
          ),
        ),
        409,
        ORG_ERROR_CODES.ORG_DUPLICATE_CODE,
      );
    },
  );

  envIt(
    "§4.1 cycle walk: self-parent and descendant-parent reparents reject 422 ORG_CYCLE",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const parent = await seedEntity(tenantA);
      const child = await seedEntity(tenantA, { parentEntityId: parent.id });
      const grandchild = await seedEntity(tenantA, {
        parentEntityId: child.id,
      });

      // Self-parent.
      await expectHttpError(
        run(tenantA, () =>
          org.updateLegalEntity(
            parent.id,
            { parentEntityId: parent.id },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_CYCLE,
      );
      // Reparenting the root under its own grandchild closes the loop.
      await expectHttpError(
        run(tenantA, () =>
          org.updateLegalEntity(
            parent.id,
            { parentEntityId: grandchild.id },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_CYCLE,
      );
      // Mixed-case spellings are the same uuid to PostgreSQL — they must
      // not evade the string-compare cycle guards (the DTO layer
      // canonicalizes; the service compares case-free regardless).
      await expectHttpError(
        run(tenantA, () =>
          org.updateLegalEntity(
            parent.id.toUpperCase(),
            { parentEntityId: parent.id.toLowerCase() },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_CYCLE,
      );
      await expectHttpError(
        run(tenantA, () =>
          org.updateLegalEntity(
            parent.id,
            { parentEntityId: grandchild.id.toUpperCase() },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_CYCLE,
      );
      // The rejected tx rolled back — the chain is still parent→child.
      expect(
        (await run(tenantA, () => org.getLegalEntity(child.id))).parentEntityId,
      ).toBe(parent.id);
    },
  );
});

describe("departments — §4.2 forest + entity-consistent ancestry + §4.3 retirement", () => {
  envIt(
    "entity-consistent ancestry: a child dept carrying an entity id whose ancestor doesn't rejects ORG_ANCESTRY_MISMATCH",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const entityX = await seedEntity(tenantA);
      const entityY = await seedEntity(tenantA);
      const rootX = await seedDepartment(tenantA, {
        legalEntityId: entityX.id,
      });

      // Child under rootX carrying a DIFFERENT entity — the classic
      // cross-entity ancestry hole §4.2 names.
      await expectHttpError(
        run(tenantA, () =>
          org.createDepartment(
            {
              name: "Straddler",
              code: code("DEP"),
              parentDepartmentId: rootX.id,
              legalEntityId: entityY.id,
            },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_ANCESTRY_MISMATCH,
      );

      // Same entity all the way up — legal.
      const child = await run(tenantA, () =>
        org.createDepartment(
          {
            name: "Consistent",
            code: code("DEP"),
            parentDepartmentId: rootX.id,
            legalEntityId: entityX.id,
          },
          a,
          META,
        ),
      );
      expect(child.item.parentDepartmentId).toBe(rootX.id);

      // Reparenting the consistent child under entityY's tree rejects too.
      const rootY = await seedDepartment(tenantA, {
        legalEntityId: entityY.id,
      });
      await expectHttpError(
        run(tenantA, () =>
          org.updateDepartment(
            child.item.id,
            { parentDepartmentId: rootY.id },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_ANCESTRY_MISMATCH,
      );
    },
  );

  envIt(
    "descendant closure: re-entitying a dept whose descendants carry the old entity rejects",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const entityX = await seedEntity(tenantA);
      const entityY = await seedEntity(tenantA);
      const root = await seedDepartment(tenantA, {
        legalEntityId: entityX.id,
      });
      await seedDepartment(tenantA, {
        legalEntityId: entityX.id,
        parentDepartmentId: root.id,
      });

      // Moving the ROOT to entityY would strand the child's X-claim —
      // §4.2's closure direction.
      await expectHttpError(
        run(tenantA, () =>
          org.updateDepartment(root.id, { legalEntityId: entityY.id }, a, META),
        ),
        422,
        ORG_ERROR_CODES.ORG_ANCESTRY_MISMATCH,
      );
    },
  );

  envIt(
    "descendant closure sees ARCHIVED children: a restorable child's entity claim still binds the parent's placement",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const entityX = await seedEntity(tenantA);
      const entityY = await seedEntity(tenantA);
      const root = await seedDepartment(tenantA, {
        legalEntityId: entityX.id,
      });
      const child = await seedDepartment(tenantA, {
        legalEntityId: entityX.id,
        parentDepartmentId: root.id,
      });
      await seedDepartment(tenantA, {
        legalEntityId: entityX.id,
        parentDepartmentId: child.id,
      });
      // Archive the middle row — restorable, so its (and its live
      // grandchild's) X-claim still constrains the root's placement.
      await run(tenantA, () => org.archive("departments", child.id, a, META));
      // If the walk hid archived children, both the child and the live
      // grandchild behind it vanish and this write commits — the bug.
      await expectHttpError(
        run(tenantA, () =>
          org.updateDepartment(root.id, { legalEntityId: entityY.id }, a, META),
        ),
        422,
        ORG_ERROR_CODES.ORG_ANCESTRY_MISMATCH,
      );
    },
  );

  envIt(
    "dept forest cycle: reparent under own descendant + self-parent reject ORG_CYCLE",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const root = await seedDepartment(tenantA);
      const child = await seedDepartment(tenantA, {
        parentDepartmentId: root.id,
      });
      const grandchild = await seedDepartment(tenantA, {
        parentDepartmentId: child.id,
      });

      await expectHttpError(
        run(tenantA, () =>
          org.updateDepartment(
            root.id,
            { parentDepartmentId: root.id },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_CYCLE,
      );
      await expectHttpError(
        run(tenantA, () =>
          org.updateDepartment(
            root.id,
            { parentDepartmentId: grandchild.id },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_CYCLE,
      );
      // Mixed-case spellings must not evade the walk either — PG
      // resolves both to the same uuid.
      await expectHttpError(
        run(tenantA, () =>
          org.updateDepartment(
            root.id.toUpperCase(),
            { parentDepartmentId: root.id.toLowerCase() },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_CYCLE,
      );
      await expectHttpError(
        run(tenantA, () =>
          org.updateDepartment(
            root.id,
            { parentDepartmentId: grandchild.id.toUpperCase() },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_CYCLE,
      );
    },
  );

  envIt(
    "a corrupted cycle in stored data rejects BOUNDED — the ancestor walk's visited set can't loop",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const parent = await seedDepartment(tenantA);
      const child = await seedDepartment(tenantA, {
        parentDepartmentId: parent.id,
      });
      // Service guards can never write a cycle — corrupt the edge at
      // the repo seam directly (models data drift / manual surgery).
      await run(tenantA, () =>
        orgRepo.withTx((tx) =>
          orgRepo.updateDepartment(tx, parent.id, {
            parentDepartmentId: child.id,
          }),
        ),
      );
      // A reparent that walks INTO the corrupted component must reject
      // via the visited set — not hang on unbounded reads.
      const stray = await seedDepartment(tenantA);
      await expectHttpError(
        run(tenantA, () =>
          org.updateDepartment(
            stray.id,
            { parentDepartmentId: child.id },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_CYCLE,
      );
    },
  );

  envIt(
    "reparent queues on the forest lock BEFORE any row lock — pg_locks-visible ordering, then commits on release",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const deptB = await seedDepartment(tenantA);
      const deptC = await seedDepartment(tenantA);

      // Pin the forest advisory lock on a dedicated tx so the reparent
      // queues at its FIRST lock acquisition. `forestHeld` flips only
      // after acquireHierarchyLock resolves — a real barrier, not a
      // sleep guess. withTx keeps the tx open until the gate resolves.
      let releaseForest!: () => void;
      const forestGate = new Promise<void>((r) => {
        releaseForest = r;
      });
      let forestHeld = false;
      const holder = run(tenantA, () =>
        orgRepo.withTx(async (tx) => {
          await orgRepo.acquireHierarchyLock(tx, HIERARCHY_LOCK_DEPARTMENTS);
          forestHeld = true;
          await forestGate;
        }),
      );

      // Every path out of the probe block releases the forest gate —
      // a thrown assertion must not strand the holder's connection or
      // pool shutdown stalls at teardown.
      let move: Promise<unknown> | undefined;
      try {
        for (let i = 0; i < 400 && !forestHeld; i += 1) {
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(forestHeld).toBe(true);

        move = run(tenantA, () =>
          org.updateDepartment(
            deptB.id,
            { parentDepartmentId: deptC.id },
            a,
            META,
          ),
        );

        // Wait until the reparent's advisory request is verifiably
        // QUEUED (ungranted) in pg_locks — under the correct order its
        // first lock attempt IS the forest. Then probe row B: a queued
        // move must hold NO row lock, so NOWAIT succeeds. Under the old
        // row-first order B's FOR UPDATE would already be held while
        // waiting on the forest → the probe fails (55P03 → false).
        const queued = await run(tenantA, () =>
          orgRepo.withTx(async (tx) => {
            for (let i = 0; i < 400; i += 1) {
              if (
                await orgRepo.isHierarchyLockQueued(
                  tx,
                  HIERARCHY_LOCK_DEPARTMENTS,
                )
              ) {
                return true;
              }
              await new Promise((r) => setTimeout(r, 25));
            }
            return false;
          }),
        );
        expect(queued).toBe(true);
        const bLockable = await run(tenantA, () =>
          orgRepo.withTx((tx) => orgRepo.tryLockDepartment(tx, deptB.id)),
        );
        expect(bLockable).toBe(true);
      } finally {
        releaseForest();
        // Cleanup-only settle: guarantees the gate releases + both txs
        // finish without masking a thrown probe assertion. Real tx
        // failures are surfaced by the awaits below on the pass path.
        await Promise.allSettled(
          move === undefined ? [holder] : [holder, move],
        );
      }
      // Probes passed — a failed commit or reparent must fail the test,
      // not get swallowed by the cleanup settle.
      await move;
      await holder;
      expect(
        (await run(tenantA, () => org.getDepartment(deptB.id)))
          .parentDepartmentId,
      ).toBe(deptC.id);
    },
  );

  envIt(
    "§10: hard-deleting a referenced dept rejects ORG_REFERENCED (child + position + role-scope); the unreferenced row is physically gone",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const parent = await seedDepartment(tenantA);
      await seedDepartment(tenantA, { parentDepartmentId: parent.id });
      await expectHttpError(
        run(tenantA, () => org.hardDelete("departments", parent.id, a, META)),
        409,
        ORG_ERROR_CODES.ORG_REFERENCED,
      );

      const withPosition = await seedDepartment(tenantA);
      await run(tenantA, () =>
        org.createPosition(
          {
            title: "Engineer",
            code: code("POS"),
            departmentId: withPosition.id,
          },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () =>
          org.hardDelete("departments", withPosition.id, a, META),
        ),
        409,
        ORG_ERROR_CODES.ORG_REFERENCED,
      );

      // A department-scoped role binding is a §10 reference too.
      const scoped = await seedDepartment(tenantA);
      const { user } = await seedUserAndToken(tenantA);
      const role = await run(tenantA, () =>
        authRepo.createRole({ key: "dept-scoped", name: "Dept Scoped" }),
      );
      seededRoleIds.push(role.id);
      await run(tenantA, () =>
        authRepo.assignUserRole({
          userId: user.id,
          roleId: role.id,
          scopeType: "scoped",
          scopeDepartmentId: scoped.id,
        }),
      );
      await expectHttpError(
        run(tenantA, () => org.hardDelete("departments", scoped.id, a, META)),
        409,
        ORG_ERROR_CODES.ORG_REFERENCED,
      );

      // Unreferenced + privileged → physically gone (404 everywhere).
      const lonely = await seedDepartment(tenantA);
      const del = await run(tenantA, () =>
        org.hardDelete("departments", lonely.id, a, META),
      );
      expect(del.item.deleted).toBe(true);
      await expectHttpError(
        run(tenantA, () => org.getDepartment(lonely.id)),
        404,
        ORG_ERROR_CODES.NOT_FOUND,
      );
      const archived = await run(tenantA, () =>
        org.listDepartments({ view: "archived" }, a),
      );
      expect(archived.items.some((d) => d.id === lonely.id)).toBe(false);
    },
  );

  envIt(
    "§4.3: deactivating a still-referenced dept is allowed but FLAGGED; new writes to it reject ORG_INACTIVE_REFERENCE",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const parent = await seedDepartment(tenantA);
      await seedDepartment(tenantA, { parentDepartmentId: parent.id });

      const retired = await run(tenantA, () =>
        org.updateDepartment(parent.id, { active: false }, a, META),
      );
      expect(retired.item.active).toBe(false);
      expect(retired.warnings?.length).toBeGreaterThan(0);

      await expectHttpError(
        run(tenantA, () =>
          org.createDepartment(
            {
              name: "Under Retired",
              code: code("DEP"),
              parentDepartmentId: parent.id,
            },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_INACTIVE_REFERENCE,
      );
    },
  );

  envIt(
    "the forest read: /departments/tree nests + materializes path",
    { timeout: TEST_TIMEOUT },
    async () => {
      const entity = await seedEntity(tenantA);
      const root = await seedDepartment(tenantA, {
        legalEntityId: entity.id,
      });
      const child = await seedDepartment(tenantA, {
        parentDepartmentId: root.id,
        legalEntityId: entity.id,
      });
      const leaf = await seedDepartment(tenantA, {
        parentDepartmentId: child.id,
        legalEntityId: entity.id,
      });

      const tree = await run(tenantA, () => org.departmentTree({}));
      const rootNode = tree.find((n) => n.id === root.id);
      expect(rootNode).toBeDefined();
      const childNode = rootNode!.children.find((n) => n.id === child.id);
      expect(childNode).toBeDefined();
      const leafNode = childNode!.children.find((n) => n.id === leaf.id);
      expect(leafNode).toBeDefined();
      // path is the materialized "Root / Child / Leaf" picker shape.
      expect(leafNode!.path).toContain(root.name);
      expect(leafNode!.path).toContain(child.name);
      expect(leafNode!.path).toContain(leaf.name);
    },
  );

  envIt(
    "the tree reads the WHOLE live forest — 500+ rows lose nothing to the internal page size",
    { timeout: TEST_TIMEOUT },
    async () => {
      // 505 direct repo inserts (no service overhead, one tx) — enough
      // to cross the internal read batch. Tenant B so the flood can't
      // push A's seeded rows off its 100-row list pages.
      await run(tenantB, () =>
        orgRepo.withTx(async (tx) => {
          for (let i = 0; i < 505; i += 1) {
            await orgRepo.insertDepartment(tx, {
              name: `Bulk ${i}`,
              code: `BULK-${i}-${randomUUID().slice(0, 6)}`,
            });
          }
        }),
      );
      const tree = await run(tenantB, () => org.departmentTree({}));
      expect(tree.filter((n) => n.code.startsWith("BULK-"))).toHaveLength(505);
    },
  );
});

describe("grades + positions — §4.3 inactive-reference + tombstone", () => {
  envIt(
    "position refs must be live: ghost dept 404; inactive grade/dept reject ORG_INACTIVE_REFERENCE",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const grade = await run(tenantA, () =>
        org.createGrade({ name: `G-${code("GR")}`, rank: 5 }, a, META),
      );
      const dept = await seedDepartment(tenantA);

      await expectHttpError(
        run(tenantA, () =>
          org.createPosition(
            {
              title: "Ghost Dept",
              code: code("POS"),
              departmentId: randomUUID(),
            },
            a,
            META,
          ),
        ),
        404,
        ORG_ERROR_CODES.NOT_FOUND,
      );

      await run(tenantA, () =>
        org.updateGrade(grade.item.id, { active: false }, a, META),
      );
      await expectHttpError(
        run(tenantA, () =>
          org.createPosition(
            {
              title: "Inactive Grade",
              code: code("POS"),
              gradeId: grade.item.id,
            },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_INACTIVE_REFERENCE,
      );

      await run(tenantA, () =>
        org.updateDepartment(dept.id, { active: false }, a, META),
      );
      await expectHttpError(
        run(tenantA, () =>
          org.createPosition(
            {
              title: "Inactive Dept",
              code: code("POS"),
              departmentId: dept.id,
            },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_INACTIVE_REFERENCE,
      );
    },
  );

  envIt(
    "deactivating a grade still referenced by a position is allowed but flagged",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const grade = await run(tenantA, () =>
        org.createGrade({ name: `G-${code("GR")}`, rank: 3 }, a, META),
      );
      await run(tenantA, () =>
        org.createPosition(
          { title: "Analyst", code: code("POS"), gradeId: grade.item.id },
          a,
          META,
        ),
      );
      const retired = await run(tenantA, () =>
        org.updateGrade(grade.item.id, { active: false }, a, META),
      );
      expect(retired.item.active).toBe(false);
      expect(retired.warnings?.length).toBeGreaterThan(0);
    },
  );

  envIt(
    "position archive leaves the point-lookup live; the row drops out of the List view into Archived",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const position = await run(tenantA, () =>
        org.createPosition({ title: "Temp", code: code("POS") }, a, META),
      );
      const archived = await run(tenantA, () =>
        org.archive("positions", position.item.id, a, META),
      );
      expect(archived.item.active).toBe(false);
      expect(archived.item.deletedAt).not.toBeNull();

      // §10: point-lookups carry no state filter — the row still reads.
      const fetched = await run(tenantA, () =>
        org.getPosition(position.item.id),
      );
      expect(fetched.deletedAt).not.toBeNull();

      const list = await run(tenantA, () => org.listPositions({}, a));
      expect(list.items.some((p) => p.id === position.item.id)).toBe(false);
      const view = await run(tenantA, () =>
        org.listPositions({ view: "archived" }, a),
      );
      expect(view.items.some((p) => p.id === position.item.id)).toBe(true);
    },
  );
});

describe("cost centers + locations — CRUD + retirement posture", () => {
  envIt(
    "cost center: normalized-code unique + inactive-entity reference rejection",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const entity = await seedEntity(tenantA);
      const cc = code("CC");
      const created = await run(tenantA, () =>
        org.createCostCenter(
          { code: cc, name: "Ops", legalEntityId: entity.id },
          a,
          META,
        ),
      );
      expect(created.item.legalEntityId).toBe(entity.id);

      const err = await run(tenantA, () =>
        org
          .createCostCenter({ code: cc.toLowerCase(), name: "Dupe" }, a, META)
          .catch((e: unknown) => e),
      );
      expect(errorCode(err)).toBe(ORG_ERROR_CODES.ORG_DUPLICATE_CODE);

      // Retire the entity → new cost centers on it reject.
      await run(tenantA, () =>
        org.updateLegalEntity(entity.id, { active: false }, a, META),
      );
      await expectHttpError(
        run(tenantA, () =>
          org.createCostCenter(
            { code: code("CC"), name: "Late", legalEntityId: entity.id },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_INACTIVE_REFERENCE,
      );
    },
  );

  envIt(
    "location: role-scoped location hard-deletes to ORG_REFERENCED; the unreferenced row is physically gone",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const scoped = await run(tenantA, () =>
        org.createLocation(
          {
            name: `HQ ${code("L")}`,
            code: code("LOC"),
            country: "LK",
            timezone: "Asia/Colombo",
          },
          a,
          META,
        ),
      );
      const { user } = await seedUserAndToken(tenantA);
      const role = await run(tenantA, () =>
        authRepo.createRole({ key: "loc-scoped", name: "Loc Scoped" }),
      );
      seededRoleIds.push(role.id);
      await run(tenantA, () =>
        authRepo.assignUserRole({
          userId: user.id,
          roleId: role.id,
          scopeType: "scoped",
          scopeLocationId: scoped.item.id,
        }),
      );
      await expectHttpError(
        run(tenantA, () =>
          org.hardDelete("locations", scoped.item.id, a, META),
        ),
        409,
        ORG_ERROR_CODES.ORG_REFERENCED,
      );

      const free = await run(tenantA, () =>
        org.createLocation(
          {
            name: `Branch ${code("L")}`,
            code: code("LOC"),
            country: "LK",
            timezone: "Asia/Colombo",
          },
          a,
          META,
        ),
      );
      await run(tenantA, () =>
        org.hardDelete("locations", free.item.id, a, META),
      );
      await expectHttpError(
        run(tenantA, () => org.getLocation(free.item.id)),
        404,
        ORG_ERROR_CODES.NOT_FOUND,
      );
    },
  );
});

describe("work schedules — §4.4 pattern validation + consistency warning", () => {
  envIt(
    "a pattern whose hours don't sum to hoursPerWeek WRITES with a warning, not a rejection",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const mismatch = await run(tenantA, () =>
        org.createWorkSchedule(
          {
            name: `S-${code("WS")}`,
            weeklyPattern: { "1": 8, "2": 8, "3": 8, "4": 8, "5": 8 },
            hoursPerWeek: 37.5, // pattern sums 40 — divergence is a flag
            timezone: "Asia/Colombo",
          },
          a,
          META,
        ),
      );
      expect(mismatch.item.id).toBeDefined();
      expect(mismatch.warnings?.[0]).toContain("hoursPerWeek");

      const consistent = await run(tenantA, () =>
        org.createWorkSchedule(
          {
            name: `S-${code("WS")}`,
            weeklyPattern: { mon: 8, tue: 8, wed: 8, thu: 8, fri: 8 },
            hoursPerWeek: 40,
            timezone: "Asia/Colombo",
          },
          a,
          META,
        ),
      );
      expect(consistent.warnings).toBeUndefined();
      // Named keys normalized to the canonical numeric form.
      expect(consistent.item.weeklyPattern).toEqual({
        "1": 8,
        "2": 8,
        "3": 8,
        "4": 8,
        "5": 8,
      });
    },
  );

  envIt(
    "the DTO gate rejects bad pattern keys + out-of-range hours as VALIDATION_FAILED",
    { timeout: TEST_TIMEOUT },
    async () => {
      const badKey = await Promise.resolve()
        .then(() =>
          parseBody(workScheduleCreateBody, {
            name: "Bad",
            weeklyPattern: { noday: 8 },
            hoursPerWeek: 8,
            timezone: "Asia/Colombo",
          }),
        )
        .catch((e: unknown) => e);
      expect(errorCode(badKey)).toBe("VALIDATION_FAILED");

      const badHours = await Promise.resolve()
        .then(() =>
          parseBody(workScheduleCreateBody, {
            name: "Bad",
            weeklyPattern: { "1": 25 },
            hoursPerWeek: 25,
            timezone: "Asia/Colombo",
          }),
        )
        .catch((e: unknown) => e);
      expect(errorCode(badHours)).toBe("VALIDATION_FAILED");

      // Aliased duplicate — '1' and 'mon' resolve to the same weekday;
      // normalization would silently overwrite one entry's hours.
      for (const schema of [workScheduleCreateBody, workSchedulePatchBody]) {
        const dupDay = await Promise.resolve()
          .then(() =>
            parseBody(schema, {
              name: "Dup",
              weeklyPattern: { "1": 8, mon: 4 },
              hoursPerWeek: 4,
              timezone: "Asia/Colombo",
            }),
          )
          .catch((e: unknown) => e);
        expect(errorCode(dupDay)).toBe("VALIDATION_FAILED");
      }

      // UUIDs canonicalize at the boundary — a mixed-case spelling
      // parses to its lowercase form so service compares can't evade.
      const upperId = randomUUID().toUpperCase();
      expect(parseBody(uuidParam, upperId)).toBe(upperId.toLowerCase());
    },
  );
});

describe("holiday calendars + holidays", () => {
  envIt(
    "calendar CRUD; holiday on an inactive calendar rejects; holiday hard delete physically removes",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const calendar = await run(tenantA, () =>
        org.createHolidayCalendar(
          { name: `Cal ${code("HC")}`, country: "LK" },
          a,
          META,
        ),
      );
      const holiday = await run(tenantA, () =>
        org.createHoliday(
          {
            calendarId: calendar.item.id,
            date: "2026-02-04",
            name: "Independence Day",
            type: "public",
          },
          a,
          META,
        ),
      );
      expect(
        (
          await run(tenantA, () =>
            org.listHolidays({ calendarId: calendar.item.id }, a),
          )
        ).items.some((h) => h.id === holiday.item.id),
      ).toBe(true);

      // Retire the calendar → new holidays on it reject.
      await run(tenantA, () =>
        org.updateHolidayCalendar(calendar.item.id, { active: false }, a, META),
      );
      await expectHttpError(
        run(tenantA, () =>
          org.createHoliday(
            {
              calendarId: calendar.item.id,
              date: "2026-12-25",
              name: "Christmas",
              type: "public",
            },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_INACTIVE_REFERENCE,
      );

      await run(tenantA, () =>
        org.hardDelete("holidays", holiday.item.id, a, META),
      );
      await expectHttpError(
        run(tenantA, () => org.getHoliday(holiday.item.id)),
        404,
        ORG_ERROR_CODES.NOT_FOUND,
      );
    },
  );

  envIt(
    "the DTO gate rejects impossible dates (non-leap 02-29, year 0) as VALIDATION_FAILED — never a driver 500",
    { timeout: TEST_TIMEOUT },
    async () => {
      for (const date of ["2023-02-29", "0000-04-01"]) {
        const err = await Promise.resolve()
          .then(() =>
            parseBody(holidayCreateBody, {
              calendarId: randomUUID(),
              date,
              name: "Bad Day",
              type: "public",
            }),
          )
          .catch((e: unknown) => e);
        expect(errorCode(err)).toBe("VALIDATION_FAILED");
      }
    },
  );
});

describe("lifecycle — §10 four-state transition matrix", () => {
  envIt(
    "archive sets deleted_at AND active=false in one write; a REFERENCED row archives fine (references stay valid history)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const parent = await seedDepartment(tenantA);
      await seedDepartment(tenantA, { parentDepartmentId: parent.id });

      const archived = await run(tenantA, () =>
        org.archive("departments", parent.id, a, META),
      );
      expect(archived.item.active).toBe(false);
      expect(archived.item.deletedAt).not.toBeNull();
      expect(archived.item.purgedAt).toBeNull();

      // Re-archiving is a transition violation, not a no-op.
      await expectHttpError(
        run(tenantA, () => org.archive("departments", parent.id, a, META)),
        409,
        ORG_ERROR_CODES.ORG_INVALID_TRANSITION,
      );

      // The live child of an archived parent stays in the List view —
      // the tree surfaces it as a root, not silently dropped.
      const tree = await run(tenantA, () => org.departmentTree({}));
      const orphanNode = tree.find((n) => n.parentDepartmentId === parent.id);
      expect(orphanNode).toBeDefined();
      expect(orphanNode!.path).toBe(orphanNode!.name); // root-level path

      // The archive wrote its own audit action.
      const logs = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      expect(
        logs.some(
          (row) =>
            row.action === "org.department.archived" &&
            row.entityId === parent.id,
        ),
      ).toBe(true);
    },
  );

  envIt(
    "the three views return exactly their sets — and Purged is role-gated, not permission-gated",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const live = await seedDepartment(tenantA);
      const toArchive = await seedDepartment(tenantA);
      const toPurge = await seedDepartment(tenantA);
      const toInactive = await seedDepartment(tenantA);
      const inactive = await run(tenantA, () =>
        org.updateDepartment(toInactive.id, { active: false }, a, META),
      );
      await run(tenantA, () =>
        org.archive("departments", toArchive.id, a, META),
      );
      await run(tenantA, () => org.archive("departments", toPurge.id, a, META));
      await run(tenantA, () =>
        org.purge("departments", toPurge.id, "retention check", a, META),
      );

      // List = active + inactive, nothing deleted_at-stamped.
      const list = await run(tenantA, () => org.listDepartments({}, a));
      const listIds = new Set(list.items.map((d) => d.id));
      expect(listIds.has(live.id)).toBe(true);
      expect(listIds.has(inactive.item.id)).toBe(true); // inactive stays listed
      expect(listIds.has(toArchive.id)).toBe(false);
      expect(listIds.has(toPurge.id)).toBe(false);

      // Archived = deleted_at set, purged_at null — exactly.
      const archived = await run(tenantA, () =>
        org.listDepartments({ view: "archived" }, a),
      );
      const archivedIds = new Set(archived.items.map((d) => d.id));
      expect(archivedIds.has(toArchive.id)).toBe(true);
      expect(archivedIds.has(toPurge.id)).toBe(false);
      expect(archivedIds.has(live.id)).toBe(false);

      // Purged = both stamps, sysadmin-role only.
      await expectHttpError(
        run(tenantA, () => org.listDepartments({ view: "purged" }, a)),
        403,
        "PERMISSION_DENIED",
      );
      const purged = await run(tenantA, () =>
        org.listDepartments({ view: "purged" }, sysadmin(tenantA)),
      );
      const purgedIds = new Set(purged.items.map((d) => d.id));
      expect(purgedIds.has(toPurge.id)).toBe(true);
      expect(purgedIds.has(toArchive.id)).toBe(false);
    },
  );

  envIt(
    "purge: live row → ORG_INVALID_TRANSITION; blank reason → ORG_PURGE_REASON_REQUIRED; the reason rides the audit payload",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const dept = await seedDepartment(tenantA);

      // Not archived yet — purge can't start from Active/Inactive.
      await expectHttpError(
        run(tenantA, () =>
          org.purge("departments", dept.id, "too early", a, META),
        ),
        409,
        ORG_ERROR_CODES.ORG_INVALID_TRANSITION,
      );

      await run(tenantA, () => org.archive("departments", dept.id, a, META));

      // §10: purge REQUIRES a reason — blank/whitespace rejects. The
      // route schema only demands the field be PRESENT; the non-empty
      // rule is the domain check, so HTTP callers get this same code
      // (not a shape VALIDATION_FAILED).
      expect(parseBody(purgeBody, { reason: "   " })).toEqual({
        reason: "",
      });
      await expectHttpError(
        run(tenantA, () => org.purge("departments", dept.id, "   ", a, META)),
        422,
        ORG_ERROR_CODES.ORG_PURGE_REASON_REQUIRED,
      );

      const purged = await run(tenantA, () =>
        org.purge("departments", dept.id, "retention sweep", a, META),
      );
      expect(purged.item.purgedAt).not.toBeNull();
      expect(purged.item.deletedAt).not.toBeNull(); // archived stamp stays

      const logs = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      const entry = logs.find(
        (row) =>
          row.action === "org.department.purged" && row.entityId === dept.id,
      );
      expect(entry).toBeDefined();
      expect(JSON.stringify(entry?.newValues)).toContain("retention sweep");

      // Double-purge is a transition violation too.
      await expectHttpError(
        run(tenantA, () => org.purge("departments", dept.id, "again", a, META)),
        409,
        ORG_ERROR_CODES.ORG_INVALID_TRANSITION,
      );
    },
  );

  envIt(
    "unpurge is sysadmin-only and lands in Archived — never Active directly",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const dept = await seedDepartment(tenantA);

      // Unpurge requires the Purged state first.
      await run(tenantA, () => org.archive("departments", dept.id, a, META));
      await expectHttpError(
        run(tenantA, () =>
          org.unpurge("departments", dept.id, sysadmin(tenantA), META),
        ),
        409,
        ORG_ERROR_CODES.ORG_INVALID_TRANSITION,
      );

      await run(tenantA, () =>
        org.purge("departments", dept.id, "check", a, META),
      );

      // Role gate — a fully-keyed non-sysadmin actor still denies.
      await expectHttpError(
        run(tenantA, () => org.unpurge("departments", dept.id, a, META)),
        403,
        "PERMISSION_DENIED",
      );

      const back = await run(tenantA, () =>
        org.unpurge("departments", dept.id, sysadmin(tenantA), META),
      );
      expect(back.item.purgedAt).toBeNull();
      expect(back.item.deletedAt).not.toBeNull(); // landed in Archived
      expect(back.item.active).toBe(false); // never Active directly

      // From Archived the normal restore path applies.
      const restored = await run(tenantA, () =>
        org.restore("departments", dept.id, a, META),
      );
      expect(restored.item.active).toBe(true);
      expect(restored.item.deletedAt).toBeNull();
    },
  );

  envIt(
    "restore (single) lands Active; bulk restore applies the prompted status and is all-or-nothing",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const first = await seedDepartment(tenantA);
      const second = await seedDepartment(tenantA);
      await run(tenantA, () => org.archive("departments", first.id, a, META));
      await run(tenantA, () => org.archive("departments", second.id, a, META));

      // Single restore → Active (the UI returns to List on it).
      const one = await run(tenantA, () =>
        org.restore("departments", first.id, a, META),
      );
      expect(one.item.active).toBe(true);
      expect(one.item.deletedAt).toBeNull();

      // Bulk restore with the prompted Inactive target.
      const third = await seedDepartment(tenantA);
      await run(tenantA, () => org.archive("departments", third.id, a, META));
      const bulk = await run(tenantA, () =>
        org.restoreBulk("departments", [second.id, third.id], false, a, META),
      );
      expect(bulk.items).toHaveLength(2);
      for (const item of bulk.items) {
        expect(item.active).toBe(false); // prompted status, not forced Active
        expect(item.deletedAt).toBeNull();
      }
      // Inactive rows still surface in the List view.
      const list = await run(tenantA, () => org.listDepartments({}, a));
      expect(list.items.some((d) => d.id === second.id)).toBe(true);

      // Mixed-state bulk is all-or-nothing: one live row poisons the
      // tx. The engine iterates in sorted id order (deadlock-safe lock
      // order), so archive whichever seeds FIRST — its in-tx restore
      // write lands before the live row rejects, which makes the final
      // assertion a real rollback check, not a no-write pass.
      const bulkA = await seedDepartment(tenantA);
      const bulkB = await seedDepartment(tenantA);
      const [archivedFirst, liveInvalid] =
        bulkA.id < bulkB.id ? [bulkA, bulkB] : [bulkB, bulkA];
      await run(tenantA, () =>
        org.archive("departments", archivedFirst.id, a, META),
      );
      await expectHttpError(
        run(tenantA, () =>
          org.restoreBulk(
            "departments",
            [archivedFirst.id, liveInvalid.id],
            true,
            a,
            META,
          ),
        ),
        409,
        ORG_ERROR_CODES.ORG_INVALID_TRANSITION,
      );
      // archivedFirst's in-tx restore rolled back with the poisoned tx.
      expect(
        (await run(tenantA, () => org.getDepartment(archivedFirst.id)))
          .deletedAt,
      ).not.toBeNull();

      // A repeated id in one bulk request is a set violation: both
      // copies would validate the same archived state before phase 2
      // writes, then write + audit twice for one transition. The
      // request rejects all-or-nothing — the row stays archived and no
      // restore event lands.
      const dup = await seedDepartment(tenantA);
      await run(tenantA, () => org.archive("departments", dup.id, a, META));
      await expectHttpError(
        run(tenantA, () =>
          org.restoreBulk("departments", [dup.id, dup.id], true, a, META),
        ),
        409,
        ORG_ERROR_CODES.ORG_INVALID_TRANSITION,
      );
      expect(
        (await run(tenantA, () => org.getDepartment(dup.id))).deletedAt,
      ).not.toBeNull();
      const auditAfterDup = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      expect(
        auditAfterDup.filter(
          (r) =>
            r.action === "org.department.restored" && r.entityId === dup.id,
        ),
      ).toHaveLength(0);
    },
  );

  envIt(
    "hard-delete privilege gate: creator | org:hard-delete | sysadmin — everyone else PERMISSION_DENIED even on unreferenced rows",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      // Seeded BY `a` — so createdBy = a.userId and the creator prong
      // binds it.
      const dept = await seedDepartment(tenantA, {}, a);

      // A stranger: other user id, no org:hard-delete, no sysadmin role.
      const stranger = actor(tenantA, {
        permissions: ["org:read", "org:write"],
        userId: TEST_STRANGER_PRINCIPAL_ID,
      });
      await expectHttpError(
        run(tenantA, () =>
          org.hardDelete("departments", dept.id, stranger, META),
        ),
        403,
        "PERMISSION_DENIED",
      );

      // The creator prong — same userId as the row's creator, even with
      // NO org keys at all.
      const asCreator = actor(tenantA, {
        permissions: [],
        userId: a.userId,
      });
      const gone = await run(tenantA, () =>
        org.hardDelete("departments", dept.id, asCreator, META),
      );
      expect(gone.item.deleted).toBe(true);

      // org:hard-delete key holder.
      const privileged = await seedDepartment(tenantA);
      await run(tenantA, () =>
        org.hardDelete("departments", privileged.id, a, META),
      );

      // sysadmin role prong.
      const bySysadmin = await seedDepartment(tenantA);
      await run(tenantA, () =>
        org.hardDelete("departments", bySysadmin.id, sysadmin(tenantA), META),
      );

      // hardDeleted wrote its audit row with the pre-delete snapshot.
      const logs = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      expect(
        logs.some(
          (row) =>
            row.action === "org.department.hardDeleted" &&
            row.entityId === dept.id,
        ),
      ).toBe(true);
    },
  );

  envIt(
    "code stays reserved after archive: a case-variant recreate is ORG_DUPLICATE_CODE naming the archived holder",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const reserved = `RSV-${randomUUID().slice(0, 8)}`;
      const dept = await run(tenantA, () =>
        org.createDepartment(
          { name: "Reserved", code: reserved.toUpperCase() },
          a,
          META,
        ),
      );
      await run(tenantA, () =>
        org.archive("departments", dept.item.id, a, META),
      );
      // The row is invisible in List — but its code is not free.
      const err = await run(tenantA, () =>
        org
          .createDepartment(
            { name: "Squatter", code: reserved.toLowerCase() },
            a,
            META,
          )
          .catch((e: unknown) => e),
      );
      expect(errorCode(err)).toBe(ORG_ERROR_CODES.ORG_DUPLICATE_CODE);
      expect((err as HttpException).message).toContain("archived");
    },
  );

  envIt(
    "PATCH can't move lifecycle state: {active} on an archived row and ANY patch on a purged row reject ORG_INVALID_TRANSITION",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const dept = await seedDepartment(tenantA);
      await run(tenantA, () => org.archive("departments", dept.id, a, META));

      // Archived rows still take field edits (history corrections)…
      const edited = await run(tenantA, () =>
        org.updateDepartment(dept.id, { name: "Corrected Name" }, a, META),
      );
      expect(edited.item.name).toBe("Corrected Name");
      // …but `active` only moves back via restore.
      await expectHttpError(
        run(tenantA, () =>
          org.updateDepartment(dept.id, { active: true }, a, META),
        ),
        409,
        ORG_ERROR_CODES.ORG_INVALID_TRANSITION,
      );

      await run(tenantA, () =>
        org.purge("departments", dept.id, "freeze", a, META),
      );
      await expectHttpError(
        run(tenantA, () =>
          org.updateDepartment(dept.id, { name: "Too Late" }, a, META),
        ),
        409,
        ORG_ERROR_CODES.ORG_INVALID_TRANSITION,
      );
    },
  );

  envIt(
    "activate/deactivate write distinct audit actions (not generic updates); writes referencing an archived row reject ORG_INACTIVE_REFERENCE",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const parent = await seedDepartment(tenantA);
      await run(tenantA, () => org.archive("departments", parent.id, a, META));

      // Archived parent is a dead write target — the archived state
      // reads as inactive to reference validation.
      await expectHttpError(
        run(tenantA, () =>
          org.createDepartment(
            {
              name: "Under Archived",
              code: code("DEP"),
              parentDepartmentId: parent.id,
            },
            a,
            META,
          ),
        ),
        422,
        ORG_ERROR_CODES.ORG_INACTIVE_REFERENCE,
      );

      const dept = await seedDepartment(tenantA);
      await run(tenantA, () =>
        org.updateDepartment(dept.id, { active: false }, a, META),
      );
      await run(tenantA, () =>
        org.updateDepartment(dept.id, { active: true }, a, META),
      );
      const logs = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      expect(
        logs.some(
          (row) =>
            row.action === "org.department.deactivated" &&
            row.entityId === dept.id,
        ),
      ).toBe(true);
      expect(
        logs.some(
          (row) =>
            row.action === "org.department.activated" &&
            row.entityId === dept.id,
        ),
      ).toBe(true);
    },
  );
});

describe("deny matrix — real guard + real OrgController metadata (07 §2, 13 §5)", () => {
  envIt(
    "unauthenticated → 401; no org grant → 403 PERMISSION_DENIED; org:read reads but can't write; org:write writes",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { user, accessToken } = await seedUserAndToken(tenantA);
      const authed = {
        headers: { authorization: `Bearer ${accessToken}` },
      };

      // Real handlers — the guard reads their @RequiresPermissions
      // metadata, so this asserts BOTH the wiring and the enforcement.
      const readHandler = OrgController.prototype
        .listLegalEntities as unknown as (...args: never[]) => unknown;
      const writeHandler = OrgController.prototype
        .createLegalEntity as unknown as (...args: never[]) => unknown;

      // No token → UNAUTHENTICATED on an org route.
      await expectHttpError(
        run(tenantA, () =>
          guard.canActivate(guardCtx({ headers: {} }, readHandler)),
        ),
        401,
        "UNAUTHENTICATED",
      );

      // Valid token, no grants → PERMISSION_DENIED on read AND write.
      await expectHttpError(
        run(tenantA, () => guard.canActivate(guardCtx(authed, readHandler))),
        403,
        "PERMISSION_DENIED",
      );
      await expectHttpError(
        run(tenantA, () => guard.canActivate(guardCtx(authed, writeHandler))),
        403,
        "PERMISSION_DENIED",
      );

      // org:read — reads pass, writes still deny (the matrix's split).
      await grantPermission(tenantA, user.id, "org:read");
      const req2 = {
        headers: { authorization: `Bearer ${accessToken}` },
      };
      expect(
        await run(tenantA, () =>
          guard.canActivate(guardCtx(req2, readHandler)),
        ),
      ).toBe(true);
      // §10: the principal also carries the ROLE key set (the Purged
      // view + unpurge bind `system-administrator` — a role, not a key).
      const principal2 = (req2 as Record<string, unknown>)[
        "authPrincipal"
      ] as AuthPrincipal;
      expect(principal2.roles.has("spec-org:read")).toBe(true);
      await expectHttpError(
        run(tenantA, () => guard.canActivate(guardCtx(authed, writeHandler))),
        403,
        "PERMISSION_DENIED",
      );

      // org:write — the write route opens.
      await grantPermission(tenantA, user.id, "org:write");
      const req3 = {
        headers: { authorization: `Bearer ${accessToken}` },
      };
      expect(
        await run(tenantA, () =>
          guard.canActivate(guardCtx(req3, writeHandler)),
        ),
      ).toBe(true);
    },
  );

  envIt(
    "every org route carries an org:* key — a missing decorator would silently fail open to authn-only",
    { timeout: TEST_TIMEOUT },
    async () => {
      const proto = OrgController.prototype as unknown as Record<
        string,
        (...args: never[]) => unknown
      >;
      const expectations: Record<string, string[]> = {
        listLegalEntities: ["org:read"],
        getLegalEntity: ["org:read"],
        createLegalEntity: ["org:write"],
        updateLegalEntity: ["org:write"],
        listDepartments: ["org:read"],
        departmentTree: ["org:read"],
        getDepartment: ["org:read"],
        createDepartment: ["org:write"],
        updateDepartment: ["org:write"],
        listGrades: ["org:read"],
        getGrade: ["org:read"],
        createGrade: ["org:write"],
        updateGrade: ["org:write"],
        listPositions: ["org:read"],
        getPosition: ["org:read"],
        createPosition: ["org:write"],
        updatePosition: ["org:write"],
        listCostCenters: ["org:read"],
        getCostCenter: ["org:read"],
        createCostCenter: ["org:write"],
        updateCostCenter: ["org:write"],
        listLocations: ["org:read"],
        getLocation: ["org:read"],
        createLocation: ["org:write"],
        updateLocation: ["org:write"],
        listWorkSchedules: ["org:read"],
        getWorkSchedule: ["org:read"],
        createWorkSchedule: ["org:write"],
        updateWorkSchedule: ["org:write"],
        listHolidayCalendars: ["org:read"],
        getHolidayCalendar: ["org:read"],
        createHolidayCalendar: ["org:write"],
        updateHolidayCalendar: ["org:write"],
        listHolidays: ["org:read"],
        getHoliday: ["org:read"],
        createHoliday: ["org:write"],
        updateHoliday: ["org:write"],
        archive: ["org:archive"],
        restore: ["org:restore"],
        restoreBulk: ["org:restore"],
        purge: ["org:purge"],
      };
      for (const [method, expected] of Object.entries(expectations)) {
        const handler = proto[method];
        expect(handler, `${method} not on OrgController`).toBeDefined();
        const meta = Reflect.getMetadata(
          REQUIRED_PERMISSIONS_KEY,
          handler as object,
        ) as string[] | undefined;
        expect(meta, `${method} missing @RequiresPermissions`).toEqual(
          expected,
        );
      }
      // §10's non-permission gates deliberately carry NO decorator:
      // hardDelete's OR-gate (creator | org:hard-delete | sysadmin) and
      // unpurge's role gate are service-evaluated. Assert the absence so
      // a stray future decorator can't silently double-gate them.
      for (const method of ["hardDelete", "unpurge"]) {
        const handler = proto[method];
        expect(handler, `${method} not on OrgController`).toBeDefined();
        expect(
          Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler as object),
          `${method} must stay undecorated — §10's gate is not a key`,
        ).toBeUndefined();
      }
    },
  );
});

describe("cross-tenant — RLS invisibility, never a leak (00 §3)", () => {
  envIt(
    "tenant A's rows are invisible to tenant B: reads 404, lists exclude, writes to A's ids 404",
    { timeout: TEST_TIMEOUT },
    async () => {
      const b = actor(tenantB);
      const entity = await seedEntity(tenantA);
      const dept = await seedDepartment(tenantA, {
        legalEntityId: entity.id,
      });

      await expectHttpError(
        run(tenantB, () => org.getLegalEntity(entity.id)),
        404,
        ORG_ERROR_CODES.NOT_FOUND,
      );
      await expectHttpError(
        run(tenantB, () => org.getDepartment(dept.id)),
        404,
        ORG_ERROR_CODES.NOT_FOUND,
      );
      expect(
        (await run(tenantB, () => org.listLegalEntities({}, b))).items.some(
          (e) => e.id === entity.id,
        ),
      ).toBe(false);
      expect(
        (await run(tenantB, () => org.departmentTree({}))).some(
          (n) => n.id === dept.id,
        ),
      ).toBe(false);

      // Writes against A's ids under B's context — invisible row →
      // NOT_FOUND, never a leak or a cross-tenant mutation.
      await expectHttpError(
        run(tenantB, () =>
          org.updateDepartment(dept.id, { name: "Hijack" }, b, META),
        ),
        404,
        ORG_ERROR_CODES.NOT_FOUND,
      );
      await expectHttpError(
        run(tenantB, () => org.hardDelete("departments", dept.id, b, META)),
        404,
        ORG_ERROR_CODES.NOT_FOUND,
      );
      // Same code is free under B — the unique is (tenant_id, code).
      const sameCode = await run(tenantB, () =>
        org.createLegalEntity(
          {
            name: "B Entity",
            code: entity.code,
            country: "LK",
            currencyCode: "LKR",
            timezone: "Asia/Colombo",
          },
          b,
          META,
        ),
      );
      expect(sameCode.item.code).toBe(entity.code);
    },
  );
});
