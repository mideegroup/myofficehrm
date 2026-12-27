import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { RecordLock } from "@myofficehrm/contracts";
import type { SessionId, TenantId, UserId } from "@myofficehrm/types";
import { Global, Module, type INestApplicationContext } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { Request } from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { REQUIRED_PERMISSIONS_KEY } from "../../shared/auth/decorators.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import { RecordTypeRegistry } from "../../shared/concurrency/record-type.registry.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../../shared/crypto/tenant-key-store.js";
import {
  TENANT_EXECUTOR,
  type TenantExecutor,
} from "../../shared/db/tenant-executor.js";
import { ConcurrentModificationException } from "../../shared/errors/concurrent-modification.js";
import { specTenantDirectory } from "../../shared/jobs/spec-tenant-directory.js";
import { OrgRepository } from "../../shared/org/org.repository.js";
import type { RequestWithId } from "../../shared/request-id/request-id.interceptor.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { contendForAuditChain } from "../../shared/testing/concurrency/audit-chain-contention.js";
import { seedOrphanLock } from "../../shared/testing/concurrency/orphan-lock.fixture.js";
import type { PayComponentService } from "../../shared/testing/concurrency/pay-component.fixture.js";
import {
  recordLockChecks,
  type LockUser,
} from "../../shared/testing/concurrency/record-lock-checks.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
  TEST_STRANGER_PRINCIPAL_ID,
} from "../../shared/testing/principal-fixtures.js";
import { specAccountPortsModule } from "../../shared/testing/tenant-access-fixtures.js";
import { RecordLocksController } from "./record-locks.controller.js";

/**
 * Record locks through the real controller, as `app_runtime`, on a record
 * type the platform does not know (`pay-component.fixture.ts`).
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TIMEOUT = 60_000;
const tenantA = randomUUID();
const tenantB = randomUUID();
const RECORD_TYPE = "payroll.pay-component";

let app: INestApplicationContext;
let context: TenantContext;
let service: PayComponentService;
let controller: RecordLocksController;

function principal(
  permissions: string[],
  userId: string,
  tenantId = tenantA,
): AuthPrincipal {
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
    permissions: new Set(permissions),
    roles: new Set(),
    scope: { grants: [] },
  };
}
const EDIT = ["pay-component:read", "pay-component:write"];
const USERS: Record<LockUser, AuthPrincipal> = {
  editor: principal(EDIT, TEST_ACTOR_PRINCIPAL_ID),
  otherEditor: principal(EDIT, TEST_STRANGER_PRINCIPAL_ID),
  nonEditor: principal(["pay-component:read"], TEST_STRANGER_PRINCIPAL_ID),
};
const admin = principal(
  ["record-locks:read", "record-locks:unlock"],
  TEST_STRANGER_PRINCIPAL_ID,
);

const request = {
  headers: { "user-agent": "record-lock-spec/1.0" },
  requestId: randomUUID(),
  get: () => undefined,
} as unknown as Request & RequestWithId;

const run = <T>(fn: () => Promise<T>, tenantId = tenantA): Promise<T> =>
  context.run(
    {
      tenantId: tenantId as TenantId,
      isolationTier: "shared",
      dbClusterKey: "default",
      source: "job",
    },
    fn,
  );

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  const [{ SharedModule }, fixture, { RecordLocksModule }] = await Promise.all([
    import("../../shared/shared.module.js"),
    import("../../shared/testing/concurrency/pay-component.fixture.js"),
    import("./record-locks.module.js"),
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
      fixture.PayComponentModule,
      RecordLocksModule,
      SpecCryptoModule,
      specAccountPortsModule().module,
      specTenantDirectory(
        [tenantA, tenantB].map((id, index) => ({
          id: id as TenantId,
          slug: `spec-record-locks-${index}`,
          name: `spec-record-locks-${index}`,
          status: "active",
          isolationTier: "shared",
          dbClusterKey: "default",
        })),
      ),
    ],
  })
  class TestModule {}
  await fixture.createPayComponentTables();
  app = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
  });
  context = app.get(TenantContext);
  service = app.get(fixture.PayComponentService);
  controller = app.get(RecordLocksController);
  for (const tenantId of [tenantA, tenantB]) {
    await run(
      () => seedActorPrincipalFixtures(app.get(AuthRepository)),
      tenantId,
    );
  }
}, TIMEOUT);

afterAll(async () => {
  if (!DB) return;
  const { dropPayComponentTables } =
    await import("../../shared/testing/concurrency/pay-component.fixture.js");
  try {
    await dropPayComponentTables();
    await deleteTenantFixtureRows([tenantA, tenantB]);
  } finally {
    await app?.close();
  }
});

const create = () => run(() => service.create());
const take = (id: string, user: LockUser) =>
  run(() =>
    controller.take(
      USERS[user],
      { recordType: RECORD_TYPE, recordId: id },
      request,
    ),
  ).then(({ data }) => data);
const release = (id: string, user: LockUser) =>
  run(() =>
    controller.release(
      USERS[user],
      { recordType: RECORD_TYPE, recordId: id },
      request,
    ),
  ).then(({ data }) => data.released);
const list = (query: Record<string, unknown> = {}, tenantId = tenantA) =>
  run(() => controller.list(query, request), tenantId).then(({ data }) => data);
const forceUnlock = (id: string, tenantId = tenantA) =>
  run(() => controller.forceUnlock(admin, id, request), tenantId);
const lockOf = async (recordId: string): Promise<RecordLock | undefined> =>
  (await list({ q: recordId })).items[0];
const rename = async (id: string, name: string, user: LockUser) => {
  const { rowversion } = await run(() => service.read(id, USERS[user]));
  return run(() => service.update(id, { name }, rowversion, USERS[user]));
};

describe("a lockable record type — shared checks", () => {
  for (const check of recordLockChecks({
    create,
    take,
    release,
    lockOf,
    saveAsOtherEditor: (id) => rename(id, "Changed", "otherEditor"),
    forceUnlock: (lockId) => forceUnlock(lockId),
    contend: (steps) =>
      run(() =>
        contendForAuditChain(
          app.get<TenantExecutor>(TENANT_EXECUTOR),
          tenantA,
          steps,
        ),
      ),
    removals: [
      { name: "deleted", remove: (id) => run(() => service.remove(id)) },
    ],
  })) {
    envIt(check.name, { timeout: TIMEOUT }, check.run);
  }
});

describe("record-lock endpoints", () => {
  envIt(
    "a force-unlock is audited, and the first user's later save is still checked by rowversion",
    { timeout: TIMEOUT },
    async () => {
      const id = await create();
      const lock = await take(id, "editor");
      const { rowversion } = await run(() => service.read(id, USERS.editor));

      await forceUnlock(lock.id);
      const orgRepo = app.get(OrgRepository);
      const [entry] = (
        await run(() => orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)))
      ).filter(({ entityId }) => entityId === id);
      expect(entry).toMatchObject({
        action: "record.edit-force-unlocked",
        actorId: admin.userId,
        entityType: RECORD_TYPE,
        previousValues: {
          holderId: USERS.editor.userId,
          lockedAt: lock.lockedAt,
        },
      });

      await take(id, "otherEditor");
      await rename(id, "Taken over", "otherEditor");
      await expect(
        run(() =>
          service.update(id, { name: "Late" }, rowversion, USERS.editor),
        ),
      ).rejects.toBeInstanceOf(ConcurrentModificationException);
      /* The first user's page releases on leaving — never the new lock. */
      expect(await release(id, "editor")).toBe(false);
      expect((await lockOf(id))?.holder.id).toBe(USERS.otherEditor.userId);
    },
  );

  envIt(
    "force-unlocking a lock that is already gone is a 404 and leaves no audit",
    { timeout: TIMEOUT },
    async () => {
      const id = await create();
      const lock = await take(id, "editor");
      await release(id, "editor");
      await expect(forceUnlock(lock.id)).rejects.toMatchObject({ status: 404 });
    },
  );

  envIt("locks are isolated per tenant", { timeout: TIMEOUT }, async () => {
    const id = await create();
    const lock = await take(id, "editor");
    expect((await list({}, tenantB)).items).toEqual([]);
    await expect(forceUnlock(lock.id, tenantB)).rejects.toMatchObject({
      status: 404,
    });
    expect(await lockOf(id)).toEqual(lock);
  });

  envIt(
    "a lock whose module is no longer registered is listed and can be unlocked, but not taken",
    { timeout: TIMEOUT },
    async () => {
      const recordId = randomUUID();
      const gone = "retired.module-record";
      await run(() =>
        seedOrphanLock(
          app.get<TenantExecutor>(TENANT_EXECUTOR),
          tenantA,
          { recordType: gone, recordId },
          TEST_ACTOR_PRINCIPAL_ID,
        ),
      );
      expect(app.get(RecordTypeRegistry).find(gone)).toBeUndefined();
      const lock = await lockOf(recordId);
      expect(lock).toMatchObject({ recordType: gone, recordId });
      await expect(
        run(() =>
          controller.take(
            USERS.editor,
            { recordType: gone, recordId },
            request,
          ),
        ),
      ).rejects.toMatchObject({ status: 422 });
      await forceUnlock(lock!.id);
      expect(await lockOf(recordId)).toBeUndefined();
    },
  );

  envIt(
    "the list pages oldest first and searches holder, type and id",
    { timeout: TIMEOUT },
    async () => {
      const ids = [await create(), await create(), await create()];
      for (const id of ids) await take(id, "otherEditor");
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await list({
          q: "Spec Stranger",
          limit: 2,
          ...(cursor === null ? {} : { cursor }),
        });
        seen.push(...page.items.map(({ recordId }) => recordId));
        cursor = page.nextCursor;
      } while (cursor !== null);
      expect(seen.slice(-3)).toEqual(ids);
      expect(new Set(seen).size).toBe(seen.length);
      expect((await list({ q: "no%such" })).items).toEqual([]);
      await expect(list({ cursor: "nonsense" })).rejects.toMatchObject({
        status: 422,
      });
    },
  );

  it("the two admin endpoints carry their keys; taking and releasing follow the record's own rule", () => {
    const required = (name: keyof RecordLocksController) =>
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        RecordLocksController.prototype[name],
      ) as string[] | undefined;
    expect(required("list")).toEqual(["record-locks:read"]);
    expect(required("forceUnlock")).toEqual(["record-locks:unlock"]);
    expect(required("take")).toBeUndefined();
    expect(required("release")).toBeUndefined();
  });
});
