import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";
import {
  Global,
  HttpException,
  Module,
  RequestMethod,
  type INestApplicationContext,
} from "@nestjs/common";
import { METHOD_METADATA } from "@nestjs/common/constants.js";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import {
  SKIPS_ROWVERSION_CHECK_KEY,
  type RowversionCheckSkip,
} from "../../shared/concurrency/skips-rowversion-check.decorator.js";
import { RecordLockService } from "../../shared/concurrency/record-lock.service.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../../shared/crypto/tenant-key-store.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import { ConcurrentModificationException } from "../../shared/errors/concurrent-modification.js";
import {
  TENANT_EXECUTOR,
  type TenantExecutor,
} from "../../shared/db/tenant-executor.js";
import { specTenantDirectory } from "../../shared/jobs/spec-tenant-directory.js";
import { OrgRepository } from "../../shared/org/org.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { contendForAuditChain } from "../../shared/testing/concurrency/audit-chain-contention.js";
import {
  recordLockChecks,
  type LockUser,
} from "../../shared/testing/concurrency/record-lock-checks.js";
import { recordTypeChecks } from "../../shared/testing/concurrency/record-type-checks.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
  TEST_STRANGER_PRINCIPAL_ID,
} from "../../shared/testing/principal-fixtures.js";
import { specAccountPortsModule } from "../../shared/testing/tenant-access-fixtures.js";
import { OrgService } from "../org/org.service.js";
import { EmployeeController } from "./employee.controller.js";
import { EMPLOYEE_RECORD_TYPE } from "./employee.record-type.js";
import { EmployeeService, type EmployeeDetail } from "./employee.service.js";

/**
 * `02` §10.1 on the employee record (employee-core §10): one `rowversion`
 * covers the employee and its addresses, and every guarded endpoint saves
 * through the platform's order. The first block is the platform's shared
 * checks; the rest is what only the employee module decides.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TIMEOUT = 60_000;
const tenantId = randomUUID();
const META = { requestId: randomUUID() };

let app: INestApplicationContext;
let context: TenantContext;
let employees: EmployeeService;
let repo: EmployeeRepository;
let orgRepo: OrgRepository;
let legalEntityId: string;

const run = <T>(fn: () => Promise<T>): Promise<T> =>
  context.run(
    {
      tenantId: tenantId as TenantId,
      isolationTier: "shared",
      dbClusterKey: "default",
      source: "job",
    },
    fn,
  );

function actor(
  permissions: string[],
  userId: string = TEST_ACTOR_PRINCIPAL_ID,
): AuthPrincipal {
  const keys = new Set(permissions);
  return {
    userId: userId as UserId,
    accountId: randomUUID(),
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: randomUUID(),
    tenantId: tenantId as TenantId,
    user: {
      email: "spec@example.invalid",
      displayName: "Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions: keys,
    roles: new Set(),
    scope: {
      grants: [
        {
          roleKey: "spec",
          keys,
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
const HR_KEYS = [
  "employee:read",
  "employee:write",
  "employee:create",
  "employee:archive",
  "employee:purge",
  "employee:import",
  "identity:read",
  "identity:write",
  "org:write",
];
const hr = actor(HR_KEYS);
const otherHr = actor(HR_KEYS, TEST_STRANGER_PRINCIPAL_ID);

const ADDRESS = {
  line1: "1 Spec Way",
  city: "Colombo",
  state: "LK-11",
  postalCode: "00100",
  country: "LK",
};

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  const [{ SharedModule }, { HrmModule }] = await Promise.all([
    import("../../shared/shared.module.js"),
    import("../hrm.module.js"),
  ]);
  @Global()
  @Module({
    providers: [
      {
        provide: TenantDekService,
        useFactory: () =>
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
    imports: [
      SharedModule,
      HrmModule,
      SpecCryptoModule,
      specAccountPortsModule().module,
      specTenantDirectory([
        {
          id: tenantId as TenantId,
          slug: "spec-employee-rv",
          name: "spec-employee-rv",
          status: "active",
          isolationTier: "shared",
          dbClusterKey: "default",
        },
      ]),
    ],
  })
  class TestModule {}
  app = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
  });
  context = app.get(TenantContext);
  employees = app.get(EmployeeService);
  repo = app.get(EmployeeRepository);
  orgRepo = app.get(OrgRepository);
  await run(() => seedActorPrincipalFixtures(app.get(AuthRepository)));
  const entity = await run(() =>
    app.get(OrgService).createLegalEntity(
      {
        name: "Spec Entity",
        code: "SPEC-RV",
        country: "LK",
        currencyCode: "LKR",
        timezone: "Asia/Colombo",
      },
      hr,
      META,
    ),
  );
  legalEntityId = entity.item.id;
}, TIMEOUT);

afterAll(async () => {
  if (!DB) return;
  try {
    await deleteTenantFixtureRows([tenantId]);
  } finally {
    await app?.close();
  }
});

async function hire(extra: { userId?: string } = {}): Promise<string> {
  const { item } = await run(() =>
    employees.hire(
      {
        firstName: "Asha",
        lastName: "Fernando",
        employeeNumber: `RV-${randomUUID().slice(0, 8)}`,
        legalEntityId,
        startDate: "2024-01-15",
        ...extra,
      },
      hr,
      META,
    ),
  );
  return item.id;
}
const get = (id: string, reader = hr) =>
  run(() => employees.get(id, reader, META));
const versionOf = async (id: string) =>
  (await run(() => repo.withTx((tx) => repo.findEmployeeById(tx, id))))!
    .rowversion;
const stored = (id: string) =>
  run(() =>
    repo.withTx(async (tx) => [
      await repo.findEmployeeById(tx, id),
      await repo.listAddressesByEmployee(tx, id),
    ]),
  );
const audits = (action: string, entityId: string) =>
  run(() =>
    orgRepo.withTx(async (tx) =>
      (await orgRepo.listAuditLogs(tx)).filter(
        (row) => row.action === action && row.entityId === entityId,
      ),
    ),
  );
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );

let edits = 0;
const rename = (
  id: string,
  expectedRowversion: number | undefined,
  as: AuthPrincipal,
) =>
  run(() =>
    employees.update(
      id,
      {
        preferredName: `Asha ${++edits}`,
        expectedRowversion: expectedRowversion as number,
      },
      as,
      META,
    ),
  );

describe("the employee record type — shared checks", () => {
  for (const check of recordTypeChecks({
    errorPrefix: "EMPLOYEE",
    create: () => hire(),
    read: (id) => get(id),
    save: (id, expected) => rename(id, expected, hr),
    saveWithoutReadAccess: (id, expected) =>
      rename(id, expected, actor(["employee:write"])),
    saveWithoutWriteAccess: (id, expected) =>
      rename(id, expected, actor(["employee:read"])),
    makeUneditable: (id) =>
      run(async () => {
        await employees.archive(id, hr, META);
        await employees.purge(id, "spec", hr, META);
      }),
    stored,
    saveChild: (id, expectedRowversion) =>
      run(() =>
        employees.upsertAddress(
          id,
          "home",
          { ...ADDRESS, line1: `${++edits} Spec Way`, expectedRowversion },
          hr,
          META,
        ),
      ),
    sensitiveReadAudits: async (id) =>
      (await audits("employee.addresses.read", id)).length,
  })) {
    envIt(check.name, { timeout: TIMEOUT }, check.run);
  }
});

describe("the employee edit lock — shared checks", () => {
  const users: Record<LockUser, AuthPrincipal> = {
    editor: hr,
    otherEditor: otherHr,
    nonEditor: actor(["employee:read"], TEST_STRANGER_PRINCIPAL_ID),
  };
  const locks = () => app.get(RecordLockService);
  const key = (recordId: string) => ({
    recordType: EMPLOYEE_RECORD_TYPE,
    recordId,
  });
  const take = (id: string, user: LockUser) =>
    run(() => locks().take(key(id), users[user], META));

  for (const check of recordLockChecks({
    /* No employment and no lifecycle events — the only employee a hard
     * delete accepts. */
    create: async () =>
      (
        await run(() =>
          repo.withTx((tx) =>
            repo.insertEmployee(tx, {
              firstName: "Asha",
              lastName: "Fernando",
              status: "active",
              createdBy: hr.userId,
            }),
          ),
        )
      ).id,
    take,
    release: (id, user) => run(() => locks().release(key(id), users[user])),
    lockOf: async (id) =>
      (await run(() => locks().list({ limit: 1, q: id }))).items[0],
    saveAsOtherEditor: async (id) => rename(id, await versionOf(id), otherHr),
    forceUnlock: (lockId) =>
      run(() => locks().forceUnlock(lockId, otherHr, META)),
    contend: (steps) =>
      run(() =>
        contendForAuditChain(
          app.get<TenantExecutor>(TENANT_EXECUTOR),
          tenantId,
          steps,
        ),
      ),
    removals: [
      {
        name: "archived",
        remove: (id) => run(() => employees.archive(id, hr, META)),
      },
      {
        name: "purged",
        prepare: (id) => run(() => employees.archive(id, hr, META)),
        remove: (id) => run(() => employees.purge(id, "spec", hr, META)),
      },
      {
        name: "deleted",
        remove: (id) => run(() => employees.hardDelete(id, hr, META)),
      },
    ],
  })) {
    envIt(check.name, { timeout: TIMEOUT }, check.run);
  }
});

describe("the employee and its addresses save as one record", () => {
  envIt(
    "one PATCH saves the employee and both addresses, moves the version once and answers with the GET projection",
    { timeout: TIMEOUT },
    async () => {
      const id = await hire();
      const base = await versionOf(id);
      const { item } = await run(() =>
        employees.update(
          id,
          {
            expectedRowversion: base,
            preferredName: "Ash",
            addresses: {
              home: ADDRESS,
              mailing: { ...ADDRESS, line1: "PO Box 7" },
            },
          },
          otherHr,
          META,
        ),
      );
      expect(item).toMatchObject({
        preferredName: "Ash",
        rowversion: base + 1,
        updatedBy: { id: TEST_STRANGER_PRINCIPAL_ID, name: "Spec Stranger" },
        addresses: {
          home: { line1: "1 Spec Way", state: "LK-11" },
          mailing: { line1: "PO Box 7" },
        },
      });
      expect(item).toEqual(await get(id));
    },
  );

  envIt(
    "an address-only PATCH moves the version too",
    { timeout: TIMEOUT },
    async () => {
      const id = await hire();
      const base = await versionOf(id);
      const { item } = await run(() =>
        employees.update(
          id,
          { expectedRowversion: base, addresses: { home: ADDRESS } },
          hr,
          META,
        ),
      );
      expect(item.rowversion).toBe(base + 1);
      expect(await failure(rename(id, base, hr))).toBeInstanceOf(
        ConcurrentModificationException,
      );
    },
  );

  envIt(
    "an invalid address leaves the employee and the other address unchanged, and names the submitted field",
    { timeout: TIMEOUT },
    async () => {
      const id = await hire();
      const base = await versionOf(id);
      const before = await stored(id);
      const paths = async (mailing: Partial<typeof ADDRESS>) => {
        const error = (await failure(
          run(() =>
            employees.update(
              id,
              {
                expectedRowversion: base,
                preferredName: "Ash",
                addresses: { home: ADDRESS, mailing },
              },
              hr,
              META,
            ),
          ),
        )) as HttpException;
        expect(error.getStatus()).toBe(422);
        const { details } = error.getResponse() as {
          details: { path: string }[];
        };
        return details.map(({ path }) => path);
      };
      expect(await paths({ ...ADDRESS, city: "" })).toEqual([
        "addresses.mailing.city",
      ]);
      expect(await paths({ ...ADDRESS, state: "US-CA" })).toEqual([
        "addresses.mailing.state",
      ]);
      expect(await paths({ city: "Colombo" })).toEqual([
        "addresses.mailing.line1",
      ]);
      expect(await stored(id)).toEqual(before);
    },
  );

  envIt(
    "deleting an address needs the employee's version and moves it",
    { timeout: TIMEOUT },
    async () => {
      const id = await hire();
      const base = await versionOf(id);
      const remove = (expectedRowversion: number) =>
        run(() =>
          employees.deleteAddress(id, "home", { expectedRowversion }, hr, META),
        );
      const put = await run(() =>
        employees.upsertAddress(
          id,
          "home",
          { ...ADDRESS, expectedRowversion: base },
          hr,
          META,
        ),
      );
      expect(put.rowversion).toBe(base + 1);
      expect(await failure(remove(base))).toBeInstanceOf(
        ConcurrentModificationException,
      );
      expect((await get(id)).addresses?.home).not.toBeNull();
      expect(await remove(base + 1)).toEqual({
        item: { deleted: true },
        rowversion: base + 2,
      });
      expect(await versionOf(id)).toBe(base + 2);
    },
  );

  envIt(
    "addresses follow identity:read — on GET, in `current`, and in the audit",
    { timeout: TIMEOUT },
    async () => {
      const id = await hire();
      const base = await versionOf(id);
      const withoutIdentity = actor(["employee:read", "employee:write"]);
      expect(await get(id, withoutIdentity)).not.toHaveProperty("addresses");
      expect(await audits("employee.addresses.read", id)).toHaveLength(0);

      await rename(id, base, hr);
      const conflict = (await failure(
        rename(id, base, withoutIdentity),
      )) as ConcurrentModificationException<EmployeeDetail>;
      expect(conflict.current).toMatchObject({ id, rowversion: base + 1 });
      expect(conflict.current).not.toHaveProperty("addresses");
      expect(conflict.current).not.toHaveProperty("personalEmail");
    },
  );

  envIt(
    "addresses in a PATCH need identity:write",
    { timeout: TIMEOUT },
    async () => {
      const id = await hire();
      const base = await versionOf(id);
      await expect(
        run(() =>
          employees.update(
            id,
            { expectedRowversion: base, addresses: { home: ADDRESS } },
            actor(["employee:read", "employee:write", "identity:read"]),
            META,
          ),
        ),
      ).rejects.toMatchObject({ status: 403 });
    },
  );

  envIt(
    "a user who can write but not read gets no record back from a save",
    { timeout: TIMEOUT },
    async () => {
      const id = await hire();
      const base = await versionOf(id);
      expect(await rename(id, base, actor(["employee:write"]))).toEqual({
        item: { id, rowversion: base + 1 },
      });
    },
  );
});

describe("writes that do not check the version still move it", () => {
  envIt(
    "an import that changes only the address makes an open edit stale",
    { timeout: TIMEOUT },
    async () => {
      const id = await hire();
      const base = await versionOf(id);
      await run(() =>
        employees.applyImportUpdate(
          id,
          {
            person: {},
            employment: {},
            address: ADDRESS,
            importJobId: randomUUID(),
          },
          hr,
          META,
        ),
      );
      expect(await versionOf(id)).toBe(base + 1);
    },
  );

  envIt("a self-service save does too", { timeout: TIMEOUT }, async () => {
    const id = await hire({ userId: TEST_ACTOR_PRINCIPAL_ID });
    const base = await versionOf(id);
    const self = actor(["employee:read"]);
    const { item } = await run(() =>
      employees.updateSelfProfile({ phone: "+94 11 555 0100" }, self, META),
    );
    expect(await versionOf(id)).toBe(base + 1);
    /* The profile keeps its own shape — the token is not part of it. */
    expect(item).not.toHaveProperty("rowversion");
  });

  it("every employee write endpoint either requires the version or declares why not", () => {
    const guarded = ["update", "upsertAddress", "deleteAddress"];
    /* Neither writes an existing employee row. */
    const outside = ["hire", "addEmployment"];
    const proto = EmployeeController.prototype as unknown as Record<
      string,
      object
    >;
    const undeclared = Object.getOwnPropertyNames(proto).filter((name) => {
      const method = Reflect.getMetadata(METHOD_METADATA, proto[name]!) as
        RequestMethod | undefined;
      if (method === undefined || method === RequestMethod.GET) return false;
      const skip = Reflect.getMetadata(
        SKIPS_ROWVERSION_CHECK_KEY,
        proto[name]!,
      ) as RowversionCheckSkip | undefined;
      if (guarded.includes(name)) return skip !== undefined;
      return (
        !outside.includes(name) && skip?.recordType !== EMPLOYEE_RECORD_TYPE
      );
    });
    expect(undeclared).toEqual([]);
  });
});
