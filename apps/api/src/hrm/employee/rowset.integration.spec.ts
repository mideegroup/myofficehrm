import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { GRANT_MATRIX } from "../../shared/auth/field-groups.js";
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
import { DocumentRepository } from "../../shared/documents/document.repository.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import { OrgRepository } from "../../shared/org/org.repository.js";
import { TenantSeedRepository } from "../../shared/provisioning/tenant-seed.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { specTenantDirectory } from "../../shared/jobs/spec-tenant-directory.js";
import { DocumentService } from "../documents/document.service.js";
import { OrgService } from "../org/org.service.js";
import type { OrgRequestMeta } from "../org/org.service.js";
import { EmployeeService } from "./employee.service.js";
import type { EmployeeRequestMeta } from "./employee.service.js";
import { ROWSET_ERROR_CODES } from "./rowset.errors.js";
import { parseBody } from "./employee.dto.js";
import { dependantBody, skillBody } from "./rowset.dto.js";
import { RowsetService } from "./rowset.service.js";
import type { RowsetRequestMeta } from "./rowset.service.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
} from "../../shared/testing/principal-fixtures.js";

/**
 * The employee-core §6 row set + P2-T8's two system-wide halves,
 * proven end-to-end (employee-core §6/§8.2/§8.3 + `03` §3/§9 + `08`
 * §4's bypass style):
 *
 *  • The §8.3 grant matrix is EXECUTABLE — the seeded `manager` role
 *    carries exactly the matrix's manager keys on a REAL seeded
 *    tenant, and the matrix's behavior rows run: admin reads+writes
 *    every group, manager reads the `team:read` subtree but no group
 *    fields, self reads own base + identity + non-sensitive documents
 *    and never notes.
 *  • `team:read` row scope — a manager sees their reporting subtree
 *    (rooted at their OWN linked employee, or at a `scopeManagerId`
 *    bound), never out-of-subtree rows; `scopeDepartmentId` bounds an
 *    `employee:read` grant; both proven through `loadPrincipal` — the
 *    real user_roles → principal → ScopeResolver path.
 *  • Field-group bypass — a caller lacking the group gets the ROW
 *    minus the fields (never a 403 on a readable row), the write
 *    denies, and `notes`/`identity` whole-resource gates hold.
 *  • §6 invariants — second primary contact 409s (partial unique
 *    index), dependant window 422s, delegation overlap 409s, expired/
 *    revoked delegations never resolve, delegation never touches
 *    `user_roles` (coverage, not a grant).
 *
 * DB-gated like the employee spec: needs BUSINESS_DATABASE_URL +
 * CATALOG_DATABASE_URL. Everything runs through the REAL Nest DI tree
 * inside `TenantContext.run` — RLS scoping is the production path.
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
    slug: "spec-rowset-a",
    name: "spec-rowset-a",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
  {
    id: tenantB as TenantId,
    slug: "spec-rowset-b",
    name: "spec-rowset-b",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
]);

let app: INestApplicationContext;
let context: TenantContext;
let rowset: RowsetService;
let employees: EmployeeService;
let documents: DocumentService;
let repo: EmployeeRepository;
let docRepo: DocumentRepository;
let org: OrgService;
let orgRepo: OrgRepository;
let authRepo: AuthRepository;
let seeds: TenantSeedRepository;

const seededUserIds: { tenantId: string; userId: string }[] = [];
const seededRoleIds: string[] = [];
const seededPermissionIds: string[] = [];

async function bootContext(): Promise<INestApplicationContext> {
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
    imports: [SharedModule, HrmModule, SpecCryptoModule, directoryModule],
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

async function versionOf(tenantId: string, id: string): Promise<number> {
  const row = await run(tenantId, () =>
    repo.withTx((tx) => repo.findEmployeeById(tx, id)),
  );
  return row!.rowversion;
}

const META: RowsetRequestMeta & EmployeeRequestMeta & OrgRequestMeta = {
  ip: "203.0.113.11",
  userAgent: "rowset-spec/1.0",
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

/** Spec actor — the full admin-shaped key set by default; `extra`
 *  prunes for the gate tests and `grants` re-binds the descriptor for
 *  the scope specs (same convention as the employee spec). */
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
      "employee:read",
      "employee:write",
      "employee:create",
      "employee:archive",
      "employee:restore",
      "employee:purge",
      "employee:hard-delete",
      "identity:read",
      "identity:write",
      "notes:read",
      "notes:write",
      "documents:read",
      "documents:write",
      "documents:download",
    ],
  );
  return {
    userId: (extra.userId ?? TEST_ACTOR_PRINCIPAL_ID) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "rowset-spec@example.invalid",
      displayName: "Rowset Spec",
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

async function seedOrgRefs(tenantId: string) {
  const a = actor(tenantId);
  const entity = (
    await run(tenantId, () =>
      org.createLegalEntity(
        {
          name: `Spec Entity ${num("E")}`,
          code: num("ENT"),
          country: "LK",
          currencyCode: "LKR",
          timezone: "Asia/Colombo",
        },
        a,
        META,
      ),
    )
  ).item;
  const department = (
    await run(tenantId, () =>
      org.createDepartment(
        {
          name: `Spec Dept ${num("D")}`,
          code: num("DEP"),
          legalEntityId: entity.id,
        },
        a,
        META,
      ),
    )
  ).item;
  const position = (
    await run(tenantId, () =>
      org.createPosition(
        {
          code: num("POS"),
          title: `Spec Position ${num("P")}`,
          departmentId: department.id,
        },
        a,
        META,
      ),
    )
  ).item;
  return { entity, department, position };
}

/** Hire fixture — the service path (all four writes run). */
async function hire(tenantId: string, extra: Record<string, unknown> = {}) {
  const refs = await seedOrgRefs(tenantId);
  const result = await run(tenantId, () =>
    employees.hire(
      {
        firstName: "Spec",
        lastName: `Person-${num("N")}`,
        employeeNumber: num("EMP"),
        legalEntityId: refs.entity.id,
        startDate: "2024-01-15",
        departmentId: refs.department.id,
        positionId: refs.position.id,
        ...extra,
      },
      actor(tenantId),
      META,
    ),
  );
  return { ...result, refs };
}

/** A real user (identity row) — the self/team fixtures' account half. */
async function seedUser(tenantId: string): Promise<UserRow> {
  const email = `u-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      platformUserId: randomUUID(),
      displayName: "Rowset Spec User",
      status: "active",
    }),
  );
  seededUserIds.push({ tenantId, userId: user.id });
  return user;
}

/** A clean FileObject + EmployeeDocument — the read/download fixtures
 *  skip the upload pipeline (the bytes themselves are irrelevant). */
async function seedDocument(
  tenantId: string,
  employeeId: string,
  opts: { sensitive?: boolean } = {},
) {
  return run(tenantId, () =>
    docRepo.withTx(async (tx) => {
      const file = await docRepo.insertFileObject(tx, {
        storageKey: randomUUID(),
        bucket: "spec",
        originalName: "spec.pdf",
        mimeDeclared: "application/pdf",
        mimeDetected: "application/pdf",
        sizeBytes: 128,
        status: "clean",
        uploadedBy: null,
      });
      const doc = await docRepo.insertEmployeeDocument(tx, {
        employeeId,
        fileObjectId: file.id,
        documentType: "contract",
        issuingCountry: null,
        expiryDate: null,
        sensitive: opts.sensitive ?? false,
        createdBy: null,
      });
      return doc;
    }),
  );
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await bootContext();
  context = app.get(TenantContext);
  rowset = app.get(RowsetService);
  employees = app.get(EmployeeService);
  documents = app.get(DocumentService);
  repo = app.get(EmployeeRepository);
  docRepo = app.get(DocumentRepository);
  org = app.get(OrgService);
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
        await deleteTenantFixtureRows([tenantId]);
        for (const id of seededRoleIds) await authRepo.deleteRole(id);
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

// ── §8.3 — the executable grant matrix ──────────────────────────────

describe("§8.3 grant matrix — the seeded `manager` role is the matrix", () => {
  envIt(
    "seedTenant writes `manager` bound to exactly {team:read, org:read, lookup-data:read}; every matrix surface key is a seeded permission",
    { timeout: TEST_TIMEOUT },
    async () => {
      const seeded = await seeds.seedTenant(tenantB, {
        email: `admin-${randomUUID()}@spec.invalid`,
        normalizedEmail: normalizeEmail(`admin-${randomUUID()}@spec.invalid`),
        displayName: "Spec Admin",
      });
      seededUserIds.push({ tenantId: tenantB, userId: seeded.adminUserId });

      const role = await run(tenantB, () => authRepo.findRoleByKey("manager"));
      expect(role).toBeDefined();
      expect(role!.isSystem).toBe(true);

      // A user bound to `manager` resolves exactly the matrix's manager
      // keys — `base` ⇒ team:read (read:subtree), `org` ⇒ org:read —
      // plus D27's universal lookup-data read permission.
      const user = await seedUser(tenantB);
      await run(tenantB, () =>
        authRepo.assignUserRole({ userId: user.id, roleId: role!.id }),
      );
      const keys = await run(tenantB, () =>
        authRepo.permissionKeysForUser(user.id),
      );
      expect([...keys].sort()).toEqual([
        "lookup-data:read",
        "org:read",
        "team:read",
      ]);

      // Every surface key the matrix names is a seeded permission on
      // the real tenant — the matrix and the seed can't drift.
      for (const row of GRANT_MATRIX) {
        for (const key of [row.keys.read, row.keys.write]) {
          const perm = await run(tenantB, () =>
            authRepo.findPermissionByKey(key),
          );
          expect(perm, `seeded permission ${key}`).toBeDefined();
        }
      }
    },
  );

  envIt(
    "manager row — `team:read` sees the reporting subtree, gets NO group fields on it",
    { timeout: TEST_TIMEOUT },
    async () => {
      // Chain: M (the manager's own employee) → A → B; D is a peer.
      const managerUser = await seedUser(tenantA);
      const { item: mgr } = await hire(tenantA, {
        userId: managerUser.id,
        personalEmail: "mgr@spec.invalid",
      });
      const { item: a } = await hire(tenantA, { managerId: mgr.id });
      const { item: b } = await hire(tenantA, { managerId: a.id });
      const { item: d } = await hire(tenantA, {
        personalEmail: "d@spec.invalid",
        dateOfBirth: "1990-01-01",
      });

      const manager = actor(tenantA, {
        userId: managerUser.id,
        permissions: ["team:read", "org:read"],
        grants: [grant(["team:read", "org:read"])],
      });
      const listed = await run(tenantA, () =>
        employees.list({}, manager, META),
      );
      const ids = new Set(listed.items.map((i) => i.id));
      expect(ids.has(mgr.id)).toBe(true); // the root counts itself
      expect(ids.has(a.id)).toBe(true);
      expect(ids.has(b.id)).toBe(true);
      expect(ids.has(d.id)).toBe(false); // out-of-subtree never leaks

      // The subtree row reads — but ONLY the base profile: no
      // identity-group fields without `identity:read` (§8.2's
      // intersection — team:read widens rows, never fields).
      const read = await run(tenantA, () => employees.get(a.id, manager, META));
      expect(read.id).toBe(a.id);
      expect(read.personalEmail).toBeUndefined();
      expect(read.dateOfBirth).toBeUndefined();
      // Notes deny on the subtree too — manager holds no notes keys.
      await expectHttpError(
        run(tenantA, () => rowset.listNotes(a.id, manager, META)),
        403,
        "PERMISSION_DENIED",
      );
      // The manager's writes deny — read:subtree is read-only.
      await expectHttpError(
        run(tenantA, async () =>
          employees.update(
            a.id,
            {
              expectedRowversion: await versionOf(tenantA, a.id),
              firstName: "Nope",
            },
            manager,
            META,
          ),
        ),
        404,
      );
      await expectHttpError(
        run(tenantA, () => employees.get(d.id, manager, META)),
        404,
      );
    },
  );

  envIt(
    "self row — own base + identity + non-sensitive documents; never notes, never another's row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const selfUser = await seedUser(tenantA);
      const { item: me } = await hire(tenantA, {
        userId: selfUser.id,
        personalEmail: "me@spec.invalid",
        dateOfBirth: "1991-02-02",
      });
      const { item: other } = await hire(tenantA);
      await seedDocument(tenantA, me.id, {});
      const sensitive = await seedDocument(tenantA, me.id, {
        sensitive: true,
      });
      await run(tenantA, () =>
        rowset.createNote(
          me.id,
          { body: "manager's note about self" },
          actor(tenantA),
          META,
        ),
      );

      // The self actor — NO permissions at all; the §8.3 self column
      // does everything via the linked-employee binding.
      const self = actor(tenantA, {
        userId: selfUser.id,
        permissions: [],
        grants: [],
      });
      const read = await run(tenantA, () => employees.get(me.id, self, META));
      expect(read.personalEmail).toBe("me@spec.invalid");
      expect(read.dateOfBirth).toBe("1991-02-02");
      const listed = await run(tenantA, () => employees.list({}, self, META));
      expect(listed.items.map((i) => i.id)).toEqual([me.id]);
      await expectHttpError(
        run(tenantA, () => employees.get(other.id, self, META)),
        404,
      );
      // Notes — §8.3's self cell is empty: own-record notes still deny.
      await expectHttpError(
        run(tenantA, () => rowset.listNotes(me.id, self, META)),
        403,
      );
      // Documents — `read:non-sensitive`: the list withholds the
      // sensitive row; a direct sensitive read denies (group-miss 403).
      const docs = await run(tenantA, () =>
        documents.list(me.id, {}, self, META),
      );
      expect(docs.items).toHaveLength(1);
      expect(docs.items[0]!.sensitive).toBe(false);
      await expectHttpError(
        run(tenantA, () => documents.get(sensitive.id, self, META)),
        403,
      );
      // download:non-sensitive — the self column mints a clean
      // non-sensitive download but never a sensitive one.
      const issued = await run(tenantA, () =>
        documents.issueDownload(docs.items[0]!.id, self, META),
      );
      expect(issued.item.url).toContain("/files/");
      await expectHttpError(
        run(tenantA, () => documents.issueDownload(sensitive.id, self, META)),
        403,
      );
    },
  );

  envIt(
    "field-group bypass — a caller lacking the group gets the row minus the fields; writes hard-deny",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: employee } = await hire(tenantA, {
        personalEmail: "hidden@spec.invalid",
        dateOfBirth: "1988-05-05",
      });
      // employee:read + employee:write — NO identity/notes keys.
      const denied = actor(tenantA, {
        permissions: ["employee:read", "employee:write"],
        grants: [grant(["employee:read", "employee:write"])],
      });
      const read = await run(tenantA, () =>
        employees.get(employee.id, denied, META),
      );
      // §8.2 omit-on-read — the ROW answers, the fields are absent.
      expect(read.id).toBe(employee.id);
      expect(read.personalEmail).toBeUndefined();
      expect(read.dateOfBirth).toBeUndefined();
      // §8.2 deny-on-write — a group-field write is PERMISSION_DENIED,
      // never a silent drop.
      await expectHttpError(
        run(tenantA, async () =>
          employees.update(
            employee.id,
            {
              expectedRowversion: await versionOf(tenantA, employee.id),
              personalEmail: "x@spec.invalid",
            },
            denied,
            META,
          ),
        ),
        403,
        "PERMISSION_DENIED",
      );
      // The notes whole-resource gate — employee:write alone is not
      // notes:write.
      await expectHttpError(
        run(tenantA, () =>
          rowset.createNote(employee.id, { body: "nope" }, denied, META),
        ),
        403,
        "PERMISSION_DENIED",
      );
      await expectHttpError(
        run(tenantA, () => rowset.listNotes(employee.id, denied, META)),
        403,
        "PERMISSION_DENIED",
      );
      // And a bypass through the ROUTE layer is equally absent: the
      // controller carries no @RequiresPermissions on reads — the
      // service gate is what answered above (real DI tree, not a mock).
    },
  );
});

// ── Row scope — user_roles.scope_* consumed end-to-end ──────────────

describe("row scope — `team:read` subtree + `scope_*` bounds (03 §3)", () => {
  envIt(
    "`scopeManagerId` roots the subtree at the BOUND manager, not the actor's own employee",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: m1 } = await hire(tenantA);
      const { item: a1 } = await hire(tenantA, { managerId: m1.id });
      const { item: m2 } = await hire(tenantA);
      const { item: a2 } = await hire(tenantA, { managerId: m2.id });

      const scoped = actor(tenantA, {
        permissions: ["team:read"],
        grants: [grant(["team:read"], { scopeManagerId: m2.id })],
      });
      const listed = await run(tenantA, () => employees.list({}, scoped, META));
      const ids = new Set(listed.items.map((i) => i.id));
      expect(ids.has(m2.id)).toBe(true);
      expect(ids.has(a2.id)).toBe(true);
      expect(ids.has(m1.id)).toBe(false);
      expect(ids.has(a1.id)).toBe(false);
      // A bound manager scope cannot read a note on a covered row
      // without the group key — intersection again.
      await expectHttpError(
        run(tenantA, () => rowset.listNotes(a2.id, scoped, META)),
        403,
      );
    },
  );

  envIt(
    "`scopeDepartmentId` bounds an `employee:read` grant — proven through the real loadPrincipal path",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: inDept, refs } = await hire(tenantA);
      const { item: outDept } = await hire(tenantA);

      // The END-TO-END proof: a real user_roles row carrying
      // scope_department_id → loadPrincipal folds it into the scope
      // descriptor → ScopeResolver bounds the key's row set.
      const user = await seedUser(tenantA);
      const role = await run(tenantA, () =>
        authRepo.createRole({ key: `spec-${num("D")}`, name: "Dept HR" }),
      );
      seededRoleIds.push(role.id);
      const permission = await run(tenantA, () =>
        authRepo.createPermission({ key: "employee:read" }),
      );
      seededPermissionIds.push(permission.id);
      await run(tenantA, async () => {
        await authRepo.grantPermissionToRole(role.id, permission.id);
        await authRepo.assignUserRole({
          userId: user.id,
          roleId: role.id,
          scopeType: "scoped",
          scopeDepartmentId: refs.department.id,
        });
      });
      const psid = randomUUID();
      const session = await run(tenantA, () =>
        authRepo.createSession({
          id: randomUUID(),
          userId: user.id,
          platformSessionId: psid,
          lastUsedAt: new Date(),
          idleExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        }),
      );
      const loaded = await run(tenantA, () =>
        authRepo.loadPrincipal({
          sessionId: session.id,
          userId: user.id,
          platformSessionId: psid,
          accountId: user.platformUserId!,
        }),
      );
      expect(loaded).toBeDefined();
      const scopedActor: AuthPrincipal = {
        userId: user.id as UserId,
        accountId: user.platformUserId!,
        tenantSessionId: session.id as SessionId,
        platformSessionId: psid,
        tenantId: tenantA as TenantId,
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
      const listed = await run(tenantA, () =>
        employees.list({}, scopedActor, META),
      );
      const ids = new Set(listed.items.map((i) => i.id));
      expect(ids.has(inDept.id)).toBe(true);
      expect(ids.has(outDept.id)).toBe(false);
      // The bound also gates writes — `employee:read` is read anyway,
      // but the row-set gate still answers 404 on an unbound row.
      await expectHttpError(
        run(tenantA, () => employees.get(outDept.id, scopedActor, META)),
        404,
      );
    },
  );
});

// ── EmployeeNote — the `notes` field group ──────────────────────────

describe("EmployeeNote — `notes` group CRUD + gates (§6)", () => {
  envIt(
    "create/list/get/patch/delete with the group keys; audit lands per write",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: employee } = await hire(tenantA);
      const a = actor(tenantA);
      const created = await run(tenantA, () =>
        rowset.createNote(
          employee.id,
          { body: "probation review went well", pinned: true },
          a,
          META,
        ),
      );
      expect(created.item.body).toContain("probation");
      const listed = await run(tenantA, () =>
        rowset.listNotes(employee.id, a, META),
      );
      expect(listed.items.map((n) => n.id)).toEqual([created.item.id]);
      const patched = await run(tenantA, () =>
        rowset.updateNote(
          employee.id,
          created.item.id,
          { pinned: false, body: "updated" },
          a,
          META,
        ),
      );
      expect(patched.item.pinned).toBe(false);
      const logs = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      for (const action of [
        "employee.note.created",
        "employee.note.updated",
        "employee.notes.read",
      ]) {
        expect(
          logs.some((row) => row.action === action),
          `audit ${action}`,
        ).toBe(true);
      }
      // The note BODY never lands in an audit payload — restricted
      // content stays out of the chain.
      const noteAudit = logs.find(
        (row) => row.action === "employee.note.created",
      );
      expect(JSON.stringify(noteAudit)).not.toContain("probation review");
      const deleted = await run(tenantA, () =>
        rowset.deleteNote(employee.id, created.item.id, a, META),
      );
      expect(deleted.item.deleted).toBe(true);
      const after = await run(tenantA, () =>
        rowset.listNotes(employee.id, a, META),
      );
      expect(after.items).toHaveLength(0);
    },
  );

  envIt(
    "notes:read holder without employee:write cannot write; a note on an out-of-scope row 404s",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: employee } = await hire(tenantA);
      const reader = actor(tenantA, {
        permissions: ["employee:read", "notes:read"],
        grants: [grant(["employee:read", "notes:read"])],
      });
      const listed = await run(tenantA, () =>
        rowset.listNotes(employee.id, reader, META),
      );
      expect(listed.items).toHaveLength(0);
      await expectHttpError(
        run(tenantA, () =>
          rowset.createNote(employee.id, { body: "x" }, reader, META),
        ),
        // employee:write covering the row is missing → the row-scope
        // write gate answers 404 (the write-miss posture).
        404,
      );
      // An unlinked nobody — no keys, no self → the row 404s on read.
      const nobody = actor(tenantA, { permissions: [], grants: [] });
      await expectHttpError(
        run(tenantA, () => rowset.listNotes(employee.id, nobody, META)),
        404,
      );
    },
  );
});

// ── EmergencyContact — the single-primary invariant ─────────────────

describe("EmergencyContact — §6 single-primary invariant", () => {
  envIt(
    "CRUD + a second primary conflicts on insert AND on promote (409)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: employee } = await hire(tenantA);
      const a = actor(tenantA);
      const first = await run(tenantA, () =>
        rowset.createContact(
          employee.id,
          {
            name: "Amara Perera",
            relationship: "spouse",
            phone: "+94-11-000-0001",
            isPrimary: true,
          },
          a,
          META,
        ),
      );
      expect(first.item.isPrimary).toBe(true);
      const second = await run(tenantA, () =>
        rowset.createContact(
          employee.id,
          {
            name: "Ruwan Perera",
            relationship: "sibling",
            phone: "+94-11-000-0002",
          },
          a,
          META,
        ),
      );
      // §6 — a second is_primary insert violates the partial unique.
      await expectHttpError(
        run(tenantA, () =>
          rowset.createContact(
            employee.id,
            {
              name: "Third",
              relationship: "parent",
              phone: "+94-11-000-0003",
              isPrimary: true,
            },
            a,
            META,
          ),
        ),
        409,
        ROWSET_ERROR_CODES.CONTACT_PRIMARY_CONFLICT,
      );
      // …and promoting the second row to primary does the same.
      await expectHttpError(
        run(tenantA, () =>
          rowset.updateContact(
            employee.id,
            second.item.id,
            { isPrimary: true },
            a,
            META,
          ),
        ),
        409,
        ROWSET_ERROR_CODES.CONTACT_PRIMARY_CONFLICT,
      );
      const patched = await run(tenantA, () =>
        rowset.updateContact(
          employee.id,
          second.item.id,
          { altPhone: "+94-11-111-1111" },
          a,
          META,
        ),
      );
      expect(patched.item.altPhone).toBe("+94-11-111-1111");
      const listed = await run(tenantA, () =>
        rowset.listContacts(employee.id, a),
      );
      expect(listed.items).toHaveLength(2);
      const deleted = await run(tenantA, () =>
        rowset.deleteContact(employee.id, second.item.id, a, META),
      );
      expect(deleted.item.deleted).toBe(true);
    },
  );
});

// ── EmployeeDependent — validity windows ────────────────────────────

describe("EmployeeDependant — §6 validity windows", () => {
  envIt(
    "CRUD + an inverted window 422s on create AND on a merged patch",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: employee } = await hire(tenantA);
      const a = actor(tenantA);
      const created = await run(tenantA, () =>
        rowset.createDependant(
          employee.id,
          {
            name: "Child One",
            relationship: "child",
            dateOfBirth: "2015-06-01",
            coversFrom: "2024-01-01",
            coversTo: "2032-12-31",
          },
          a,
          META,
        ),
      );
      expect(created.item.coversFrom).toBe("2024-01-01");
      // Inverted on create — the DTO's window refine answers 422 at
      // the parse boundary (the controller's parseBody is what routes
      // run; the service trusts typed input).
      await expectHttpError(
        Promise.resolve().then(() =>
          parseBody(dependantBody, {
            name: "Bad Window",
            relationship: "child",
            dateOfBirth: "2018-01-01",
            coversFrom: "2030-01-01",
            coversTo: "2029-01-01",
          }),
        ),
        422,
      );
      // Inverted through a partial patch — coversTo before the STORED
      // coversFrom merges to an impossible window → 422 (the CHECK
      // would catch it too; the service answers honestly first).
      await expectHttpError(
        run(tenantA, () =>
          rowset.updateDependant(
            employee.id,
            created.item.id,
            { coversTo: "2023-01-01" },
            a,
            META,
          ),
        ),
        422,
      );
      const listed = await run(tenantA, () =>
        rowset.listDependants(employee.id, a),
      );
      expect(listed.items).toHaveLength(1);
    },
  );
});

// ── Skill + Qualification — §6 vocab CRUD ───────────────────────────

describe("Skill + Qualification — §6 vocab rows", () => {
  envIt(
    "skill CRUD (level enum + years); qualification CRUD with attachment ref",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: employee } = await hire(tenantA);
      const a = actor(tenantA);
      const skill = await run(tenantA, () =>
        rowset.createSkill(
          employee.id,
          { name: "Payroll", level: "advanced", yearsOfExperience: 4.5 },
          a,
          META,
        ),
      );
      expect(skill.item.yearsOfExperience).toBe(4.5);
      // The level vocab rejects at the DTO boundary (parseBody is the
      // controller's parse — the same zod the route runs).
      await expectHttpError(
        Promise.resolve().then(() =>
          parseBody(skillBody, { name: "Bad", level: "guru" }),
        ),
        422,
      );
      // A bogus attachment id is a domain 422, never a raw 23503.
      await expectHttpError(
        run(tenantA, () =>
          rowset.createQualification(
            employee.id,
            {
              type: "Professional Qualification",
              title: "Chartered Accountant",
              attachmentFileObjectId: randomUUID(),
            },
            a,
            META,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
      const attached = await run(tenantA, () =>
        docRepo.withTx((tx) =>
          docRepo.insertFileObject(tx, {
            storageKey: randomUUID(),
            bucket: "spec",
            originalName: "cert.pdf",
            sizeBytes: 64,
            status: "clean",
          }),
        ),
      );
      const quals = await run(tenantA, () =>
        rowset.createQualification(
          employee.id,
          {
            type: "Professional Qualification",
            title: "Chartered Accountant",
            institution: "ICASL",
            completedAt: "2020-03-01",
            expiryDate: "2030-03-01",
            attachmentFileObjectId: attached.id,
          },
          a,
          META,
        ),
      );
      expect(quals.item.institution).toBe("ICASL");
      expect(quals.item.type).toBe("Professional Qualification");
      expect(quals.item.attachmentFileObjectId).toBe(attached.id);
      const list = await run(tenantA, () =>
        rowset.listQualifications(employee.id, a),
      );
      expect(list.items).toHaveLength(1);
      const deleted = await run(tenantA, () =>
        rowset.deleteSkill(employee.id, skill.item.id, a, META),
      );
      expect(deleted.item.deleted).toBe(true);
    },
  );
});

// ── Delegation — coverage, never a grant ────────────────────────────

describe("Delegation — §6 coverage rows (03 §9)", () => {
  envIt(
    "admin creates; overlapping live window 409s; coverage resolves only live in-window rows; revoke works; delegate's grants never change",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: delegator } = await hire(tenantA);
      const { item: delegate } = await hire(tenantA);
      const delegateUser = await seedUser(tenantA);
      const a = actor(tenantA);

      const first = await run(tenantA, () =>
        rowset.createDelegation(
          delegator.id,
          {
            delegateId: delegate.id,
            scope: "leaveApprovals",
            fromDate: "2026-01-01",
            toDate: "2026-12-31",
          },
          a,
          META,
        ),
      );
      expect(first.item.actorId).toBe(a.userId);

      // §6 overlap — same delegator+scope, intersecting window.
      await expectHttpError(
        run(tenantA, () =>
          rowset.createDelegation(
            delegator.id,
            {
              delegateId: delegate.id,
              scope: "leaveApprovals",
              fromDate: "2026-06-01",
              toDate: "2027-01-01",
            },
            a,
            META,
          ),
        ),
        409,
        ROWSET_ERROR_CODES.DELEGATION_OVERLAP,
      );
      // A DIFFERENT scope over the same window is fine.
      const other = await run(tenantA, () =>
        rowset.createDelegation(
          delegator.id,
          {
            delegateId: delegate.id,
            scope: "all",
            fromDate: "2026-06-01",
            toDate: "2026-06-30",
          },
          a,
          META,
        ),
      );
      // Same scope, disjoint window — fine.
      await run(tenantA, () =>
        rowset.createDelegation(
          delegator.id,
          {
            delegateId: delegate.id,
            scope: "leaveApprovals",
            fromDate: "2027-01-01",
            toDate: "2027-06-30",
          },
          a,
          META,
        ),
      );

      // Coverage resolution — date-driven; `all` covers any scope.
      const covering = await run(tenantA, () =>
        rowset.resolveCoverage(delegator.id, "leaveApprovals", "2026-06-15"),
      );
      expect(covering).toEqual([delegate.id]);
      // Outside the window — the expired/future rows stay inert.
      const afterWindow = await run(tenantA, () =>
        rowset.resolveCoverage(delegator.id, "leaveApprovals", "2030-01-01"),
      );
      expect(afterWindow).toEqual([]);
      // Delegation is NOT a grant — the delegate's permission set and
      // user_roles bindings are untouched.
      const keys = await run(tenantA, () =>
        authRepo.permissionKeysForUser(delegateUser.id),
      );
      expect(keys).toEqual([]);
      // Revoke — coverage drops immediately (the row stays for audit).
      const revoked = await run(tenantA, () =>
        rowset.revokeDelegation(first.item.id, a, META),
      );
      expect(revoked.item.revokedAt).not.toBeNull();
      const postRevoke = await run(tenantA, () =>
        rowset.resolveCoverage(delegator.id, "leaveApprovals", "2026-06-15"),
      );
      // `all` still covers 2026-06-15 — revoke only killed `first`.
      expect(postRevoke).toEqual([delegate.id]);
      await run(tenantA, () => rowset.revokeDelegation(other.item.id, a, META));
      const now = await run(tenantA, () =>
        rowset.resolveCoverage(delegator.id, "leaveApprovals", "2026-06-15"),
      );
      expect(now).toEqual([]);
      const listed = await run(tenantA, () =>
        rowset.listDelegations(delegator.id, a),
      );
      expect(listed.items).toHaveLength(3);
    },
  );

  envIt(
    "delegator self-service creates their own coverage; a stranger cannot",
    { timeout: TEST_TIMEOUT },
    async () => {
      const delegatorUser = await seedUser(tenantA);
      const { item: delegator } = await hire(tenantA, {
        userId: delegatorUser.id,
      });
      const { item: delegate } = await hire(tenantA);

      // The delegator's own actor — NO employee:write — files their
      // own coverage row (03 §6 self-service).
      const selfActor = actor(tenantA, {
        userId: delegatorUser.id,
        permissions: [],
        grants: [],
      });
      const created = await run(tenantA, () =>
        rowset.createDelegation(
          delegator.id,
          {
            delegateId: delegate.id,
            scope: "attendanceApprovals",
            fromDate: "2026-02-01",
            toDate: "2026-02-28",
          },
          selfActor,
          META,
        ),
      );
      expect(created.item.delegatorId).toBe(delegator.id);

      // A stranger — no keys, no self-link — cannot file coverage for
      // someone else.
      const stranger = actor(tenantA, { permissions: [], grants: [] });
      await expectHttpError(
        run(tenantA, () =>
          rowset.createDelegation(
            delegator.id,
            {
              delegateId: delegate.id,
              scope: "leaveApprovals",
              fromDate: "2026-03-01",
              toDate: "2026-03-31",
            },
            stranger,
            META,
          ),
        ),
        403,
      );
      // Self-delegation is rejected at validation.
      await expectHttpError(
        run(tenantA, () =>
          rowset.createDelegation(
            delegator.id,
            {
              delegateId: delegator.id,
              scope: "all",
              fromDate: "2026-04-01",
              toDate: "2026-04-30",
            },
            actor(tenantA),
            META,
          ),
        ),
        422,
      );
    },
  );

  envIt(
    "dead parties can't hold coverage — archived delegator 409s, archived delegate 422s",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: delegator } = await hire(tenantA);
      const { item: deadDelegate } = await hire(tenantA);
      const { item: deadDelegator } = await hire(tenantA);
      const a = actor(tenantA);
      await run(tenantA, () => employees.archive(deadDelegate.id, a, META));
      await run(tenantA, () => employees.archive(deadDelegator.id, a, META));

      // Coverage naming a departed delegate — `resolveCoverage`
      // returning a dead employee is an approver-resolution trap.
      await expectHttpError(
        run(tenantA, () =>
          rowset.createDelegation(
            delegator.id,
            {
              delegateId: deadDelegate.id,
              scope: "leaveApprovals",
              fromDate: "2026-01-01",
              toDate: "2026-06-30",
            },
            a,
            META,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
      // And the delegator side — a departed employee's own coverage
      // row can't be created either (scope covers it; lifecycle is
      // the second gate, same disclose discipline as writes).
      await expectHttpError(
        run(tenantA, () =>
          rowset.createDelegation(
            deadDelegator.id,
            {
              delegateId: delegator.id,
              scope: "leaveApprovals",
              fromDate: "2026-01-01",
              toDate: "2026-06-30",
            },
            a,
            META,
          ),
        ),
        409,
        "EMPLOYEE_INVALID_TRANSITION",
      );
    },
  );
});

// ── Row-scope consistency across the §6 surfaces ────────────────────

describe("§6 sub-resources inherit the parent's row scope", () => {
  envIt(
    "a `team:read` manager reads subtree rows' contacts/skills but never out-of-subtree (404), and cannot write (404)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const managerUser = await seedUser(tenantA);
      const { item: mgr } = await hire(tenantA, { userId: managerUser.id });
      const { item: report } = await hire(tenantA, { managerId: mgr.id });
      const { item: outsider } = await hire(tenantA);
      const a = actor(tenantA);
      await run(tenantA, () =>
        rowset.createContact(
          report.id,
          {
            name: "Kin",
            relationship: "parent",
            phone: "+94-11-222-2222",
          },
          a,
          META,
        ),
      );
      await run(tenantA, () =>
        rowset.createSkill(
          report.id,
          { name: "Forklift", level: "beginner" },
          a,
          META,
        ),
      );
      const manager = actor(tenantA, {
        userId: managerUser.id,
        permissions: ["team:read", "org:read"],
        grants: [grant(["team:read", "org:read"])],
      });
      const contacts = await run(tenantA, () =>
        rowset.listContacts(report.id, manager),
      );
      expect(contacts.items).toHaveLength(1);
      const skills = await run(tenantA, () =>
        rowset.listSkills(report.id, manager),
      );
      expect(skills.items).toHaveLength(1);
      await expectHttpError(
        run(tenantA, () => rowset.listContacts(outsider.id, manager)),
        404,
      );
      await expectHttpError(
        run(tenantA, () =>
          rowset.createContact(
            report.id,
            { name: "X", relationship: "x", phone: "1" },
            manager,
            META,
          ),
        ),
        404,
      );
      // The DELEGATE-half also respects scope — a manager cannot file
      // coverage for an out-of-subtree delegator.
      await expectHttpError(
        run(tenantA, () =>
          rowset.createDelegation(
            outsider.id,
            {
              delegateId: report.id,
              scope: "all",
              fromDate: "2026-01-01",
              toDate: "2026-01-31",
            },
            manager,
            META,
          ),
        ),
        403,
      );
    },
  );

  envIt(
    "documents:read scoped to the subtree sees only subtree documents",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: m } = await hire(tenantA);
      const { item: report } = await hire(tenantA, { managerId: m.id });
      const { item: outsider } = await hire(tenantA);
      await seedDocument(tenantA, report.id, { sensitive: true });
      await seedDocument(tenantA, report.id, {});
      await seedDocument(tenantA, outsider.id, {});

      const scopedDocs = actor(tenantA, {
        permissions: ["team:read", "documents:read", "documents:download"],
        grants: [
          // Both axes bound to m's subtree — the row gate wants
          // team:read coverage; the group gate wants documents:read.
          grant(["team:read"], { scopeManagerId: m.id }),
          grant(["documents:read", "documents:download"], {
            scopeManagerId: m.id,
          }),
        ],
      });
      const listed = await run(tenantA, () =>
        documents.list(report.id, {}, scopedDocs, META),
      );
      // `documents:read` bounded to m's subtree covers report — and
      // the holder sees BOTH rows (sensitive is a self-only filter).
      expect(listed.items).toHaveLength(2);
      // The outsider's doc row-set isn't covered — the parent row is
      // out of scope → 404.
      await expectHttpError(
        run(tenantA, () => documents.list(outsider.id, {}, scopedDocs, META)),
        404,
      );
    },
  );
});
