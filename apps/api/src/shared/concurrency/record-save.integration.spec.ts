import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";
import {
  Global,
  HttpException,
  Module,
  type INestApplicationContext,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AuthRepository } from "../auth/auth.repository.js";
import type { AuthPrincipal } from "../auth/principal.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../crypto/env-kms.provider.js";
import { TenantDekService } from "../crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../crypto/tenant-key-store.js";
import { ConcurrentModificationException } from "../errors/concurrent-modification.js";
import { specTenantDirectory } from "../jobs/spec-tenant-directory.js";
import { TenantContext } from "../tenancy/tenant-context.js";
import { recordTypeChecks } from "../testing/concurrency/record-type-checks.js";
import type { PayComponentService } from "../testing/concurrency/pay-component.fixture.js";
import { deleteTenantFixtureRows } from "../testing/owner-fixture-teardown.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
  TEST_STRANGER_PRINCIPAL_ID,
} from "../testing/principal-fixtures.js";
import { specAccountPortsModule } from "../testing/tenant-access-fixtures.js";
import { RecordTypeRegistry } from "./record-type.registry.js";

/**
 * `02` §10.1 against a real database as `app_runtime`, through a record
 * type the platform has never heard of (`pay-component.fixture.ts`).
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TIMEOUT = 60_000;

const tenantId = randomUUID();
const READ = "pay-component:read";
const WRITE = "pay-component:write";
const APPROVE = "pay-component:approve";
const NOTE = "pay-component-note:read";

let app: INestApplicationContext;
let context: TenantContext;
let service: PayComponentService;

function principal(
  permissions: string[],
  userId: string = TEST_ACTOR_PRINCIPAL_ID,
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
const editor = principal([READ, WRITE, NOTE]);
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

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  const [{ SharedModule }, fixture] = await Promise.all([
    import("../shared.module.js"),
    import("../testing/concurrency/pay-component.fixture.js"),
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
      SpecCryptoModule,
      specAccountPortsModule().module,
      specTenantDirectory([
        {
          id: tenantId as TenantId,
          slug: "spec-record-save",
          name: "spec-record-save",
          status: "active",
          isolationTier: "shared",
          dbClusterKey: "default",
        },
      ]),
    ],
  })
  class TestModule {}
  await fixture.createPayComponentTables();
  app = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
  });
  context = app.get(TenantContext);
  service = app.get(fixture.PayComponentService);
  await run(() => seedActorPrincipalFixtures(app.get(AuthRepository)));
}, TIMEOUT);

afterAll(async () => {
  if (!DB) return;
  const { dropPayComponentTables } =
    await import("../testing/concurrency/pay-component.fixture.js");
  try {
    await dropPayComponentTables();
    await deleteTenantFixtureRows([tenantId]);
  } finally {
    await app?.close();
  }
});

let edits = 0;
const edit = () => ({ name: `Transport ${++edits}` });

describe("a record type added by registration only", () => {
  for (const check of recordTypeChecks({
    errorPrefix: "PAY_COMPONENT",
    create: () => run(() => service.create()),
    read: (id) => run(() => service.read(id, editor)),
    save: (id, expected) =>
      run(() => service.update(id, edit(), expected, editor)),
    saveWithoutReadAccess: (id, expected) =>
      run(() => service.update(id, edit(), expected, principal([WRITE]))),
    saveWithoutWriteAccess: (id, expected) =>
      run(() => service.update(id, edit(), expected, principal([READ]))),
    makeUneditable: (id) =>
      run(async () => {
        const { rowversion } = await service.read(id, editor);
        await service.approve(id, rowversion, principal([APPROVE]));
      }),
    stored: (id) => run(() => service.stored(id)),
    saveChild: (id, expected) =>
      run(() =>
        service.update(id, { rateLabel: `Rate ${++edits}` }, expected, editor),
      ),
    sensitiveReadAudits: (id) => run(() => service.noteReadAudits(id)),
  })) {
    envIt(check.name, { timeout: TIMEOUT }, check.run);
  }

  envIt(
    "`current` is the caller's own projection — the restricted field stays out for a reader without it",
    { timeout: TIMEOUT },
    async () => {
      const id = await run(() => service.create());
      await run(() => service.update(id, edit(), 1, editor));
      const error = await run(() =>
        service.update(id, edit(), 1, principal([READ, WRITE])),
      ).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(ConcurrentModificationException);
      const { current } = error as ConcurrentModificationException<object>;
      expect(current).toMatchObject({
        rowversion: 2,
        updatedBy: { id: TEST_ACTOR_PRINCIPAL_ID, name: "Spec Actor" },
        amount: { amountMinor: "250000", currencyCode: "USD" },
      });
      expect(current).not.toHaveProperty("internalNote");
    },
  );

  envIt(
    "an approve action uses its own permission, and a stale one is refused without being carried out",
    { timeout: TIMEOUT },
    async () => {
      const id = await run(() => service.create());
      const approver = principal([READ, APPROVE], TEST_STRANGER_PRINCIPAL_ID);
      await expect(
        run(() => service.approve(id, 1, editor)),
      ).rejects.toMatchObject({ status: 403 });

      await run(() => service.update(id, edit(), 1, editor));
      await expect(
        run(() => service.approve(id, 1, approver)),
      ).rejects.toBeInstanceOf(ConcurrentModificationException);
      expect((await run(() => service.read(id, approver))).status).toBe(
        "draft",
      );

      const approved = await run(() => service.approve(id, 2, approver));
      expect(approved).toMatchObject({ status: "approved", rowversion: 3 });
    },
  );

  envIt(
    "a module's framework-independent rejection becomes the canon error",
    { timeout: TIMEOUT },
    async () => {
      const id = await run(() => service.create());
      await run(() => service.approve(id, 1, principal([APPROVE])));
      const error = (await run(() =>
        service.update(id, edit(), 2, editor),
      ).catch((reason: unknown) => reason)) as HttpException;
      expect(error).toBeInstanceOf(HttpException);
      expect(error.getStatus()).toBe(409);
      expect(error.getResponse()).toEqual({
        code: "PAY_COMPONENT_INVALID_STATE",
        message: "Pay component is approved",
      });
    },
  );

  envIt(
    "registering the same record type again throws",
    { timeout: TIMEOUT },
    () => {
      expect(() =>
        app.get(RecordTypeRegistry).register(service.record),
      ).toThrow("registered twice");
    },
  );
});
