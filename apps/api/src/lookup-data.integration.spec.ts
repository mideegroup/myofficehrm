import "reflect-metadata";

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { LookupDataReader } from "@myofficehrm/sdk";
import { listAuditLogs } from "@myofficehrm/db-business";
import type { SessionId, TenantId, UserId } from "@myofficehrm/types";
import type { INestApplicationContext } from "@nestjs/common";
import { Global, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LookupDataService } from "./platform/lookup-data/lookup-data.service.js";
import type { AuthPrincipal, ScopedGrant } from "./shared/auth/principal.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import {
  TENANT_EXECUTOR,
  type TenantExecutor,
} from "./shared/db/tenant-executor.js";
import { ConcurrentModificationException } from "./shared/errors/concurrent-modification.js";
import { specTenantDirectory } from "./shared/jobs/spec-tenant-directory.js";
import { LookupDataRepository } from "./shared/lookup-data/lookup-data.repository.js";
import {
  LOOKUP_DATA_READER,
  LookupDataListNotFoundError,
} from "./shared/lookup-data/lookup-data.service.js";
import { TenantSeedRepository } from "./shared/provisioning/tenant-seed.repository.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import { activateInvitedPrincipalFixture } from "./shared/testing/principal-fixtures.js";
import { deleteTenantFixtureRows } from "./shared/testing/owner-fixture-teardown.js";

/**
 * RD-T1 / D27 — DB-gated acceptance through the real tenant executor, RLS,
 * seed refresh, record-concurrency service, audit writer, and SDK reader
 * implementation. HTTP controller authorization is unit-covered; this lane
 * owns tenant truth and lifecycle semantics.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TIMEOUT = 60_000;

const tenantA = randomUUID();
const tenantB = randomUUID();
const ALL_KEYS = [
  "lookup-data:read",
  "lookup-data:write",
  "lookup-data:archive",
  "lookup-data:restore",
] as const;

let storageRoot = "";
let app: INestApplicationContext;
let context: TenantContext;
let service: LookupDataService;
let reader: LookupDataReader;
let repo: LookupDataRepository;
let seeds: TenantSeedRepository;
let adminUserId = "";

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

function grant(keys: readonly string[]): ScopedGrant {
  return {
    roleKey: "spec",
    keys: new Set(keys),
    scopeType: "all",
    scopeDepartmentId: null,
    scopeLocationId: null,
    scopeManagerId: null,
    scopeGroupId: null,
  };
}

function actor(
  tenantId: string,
  keys: readonly string[] = ALL_KEYS,
): AuthPrincipal {
  return {
    userId: adminUserId as UserId,
    accountId: randomUUID(),
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: randomUUID(),
    tenantId: tenantId as TenantId,
    user: {
      email: "lookup-spec@example.invalid",
      displayName: "Lookup Spec Admin",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions: new Set(keys),
    roles: new Set(),
    scope: { grants: [grant(keys)] },
  };
}

const META = { requestId: "lookup-data-spec" };

async function responseOf(promise: Promise<unknown>): Promise<unknown> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeDefined();
  return typeof error === "object" &&
    error !== null &&
    "getResponse" in error &&
    typeof (error as { getResponse?: unknown }).getResponse === "function"
    ? (error as { getResponse: () => unknown }).getResponse()
    : undefined;
}

beforeAll(async () => {
  if (!DB) return;
  storageRoot = mkdtempSync(join(tmpdir(), "lookup-data-spec-files-"));
  process.env.FILE_STORAGE_ROOT = storageRoot;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  const { LookupDataModule } =
    await import("./platform/lookup-data/lookup-data.module.js");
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
      LookupDataModule,
      SpecCryptoModule,
      specTenantDirectory(
        [tenantA, tenantB].map((id, index) => ({
          id: id as TenantId,
          slug: `spec-lookup-data-${index}`,
          name: `spec-lookup-data-${index}`,
          status: "active",
          isolationTier: "shared",
          dbClusterKey: "default",
        })),
      ),
    ],
  })
  class TestModule {}
  app = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
  });
  await app.init();
  context = app.get(TenantContext);
  service = app.get(LookupDataService);
  reader = app.get<LookupDataReader>(LOOKUP_DATA_READER);
  repo = app.get(LookupDataRepository);
  seeds = app.get(TenantSeedRepository);
  for (const tenantId of [tenantA, tenantB]) {
    const email = `lookup-admin-${tenantId.slice(0, 8)}@spec.invalid`;
    const seeded = await seeds.seedTenant(tenantId, {
      email,
      normalizedEmail: email,
      displayName: "Lookup Spec Admin",
    });
    if (tenantId === tenantA) adminUserId = seeded.adminUserId;
    await activateInvitedPrincipalFixture(
      app.get<TenantExecutor>(TENANT_EXECUTOR),
      tenantId,
      seeded.adminUserId,
    );
  }
}, TIMEOUT);

afterAll(async () => {
  if (!DB) return;
  try {
    await deleteTenantFixtureRows([tenantA, tenantB]);
  } finally {
    await app?.close().catch(() => {});
    if (storageRoot !== "")
      rmSync(storageRoot, { recursive: true, force: true });
  }
});

describe("D27 seed convergence and runtime selection", () => {
  envIt(
    "seeds the fixed vocabulary and seed refresh never resurrects administrator lifecycle choices",
    { timeout: TIMEOUT },
    async () => {
      const options = await run(tenantA, () => reader.getOptions("SYS_GENDER"));
      expect(options).toMatchObject({
        listCode: "SYS_GENDER",
        listState: "active",
        selectable: true,
      });
      expect(options.items.map((item) => item.label)).toEqual([
        "Male",
        "Female",
      ]);

      const detail = await run(tenantA, async () => {
        const page = await service.listValues(
          (await service.listLists({ search: "Gender", limit: 1 })).items[0]!
            .id,
          {},
        );
        return {
          list: (await service.listLists({ search: "Gender", limit: 1 }))
            .items[0]!,
          values: page.items,
        };
      });
      const female = detail.values.find((row) => row.label === "Female")!;
      const male = detail.values.find((row) => row.label === "Male")!;
      const admin = actor(tenantA);
      const renamedMale = await run(tenantA, () =>
        service.patchValue(
          male.id,
          {
            label: "Masculine",
            position: 5,
            expectedRowversion: male.rowversion,
          },
          admin,
          META,
        ),
      );
      expect(renamedMale.item).toMatchObject({
        label: "Masculine",
        position: 5,
      });
      await run(tenantA, () =>
        service.transitionValue(
          female.id,
          "archive",
          { expectedRowversion: female.rowversion },
          admin,
          META,
        ),
      );
      const list = detail.list;
      await run(tenantA, () =>
        service.transitionList(
          list.id,
          "deactivate",
          { expectedRowversion: list.rowversion },
          admin,
          META,
        ),
      );

      await seeds.seedTenant(tenantA, {
        email: "lookup-admin-refresh@spec.invalid",
        normalizedEmail: "lookup-admin-refresh@spec.invalid",
        displayName: "Lookup Refresh Admin",
      });

      const after = await run(tenantA, async () => ({
        list: (await service.getList(list.id)).item,
        value: (await service.getValue(female.id)).item,
        male: (await service.getValue(male.id)).item,
        options: await reader.getOptions("SYS_GENDER"),
      }));
      expect(after.list.state).toBe("inactive");
      expect(after.value.state).toBe("archived");
      expect(after.male).toMatchObject({ label: "Masculine", position: 5 });
      expect(after.options).toMatchObject({
        listState: "inactive",
        selectable: false,
        items: [],
      });
      await expect(
        run(tenantA, () => reader.getOptions("NO_SUCH_LIST")),
      ).rejects.toBeInstanceOf(LookupDataListNotFoundError);
    },
  );

  envIt(
    "keeps child and parent lifecycle independent while dependent resolution requires both active",
    { timeout: TIMEOUT },
    async () => {
      const admin = actor(tenantA);
      const child = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "SPEC_CHILD", name: "Spec Child", module: "hr" },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      await run(tenantA, () =>
        service.createValue(
          child.id,
          { label: "Child one", position: 1 },
          admin,
          META,
          undefined,
        ),
      );
      const parent = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              {
                code: "SPEC_PARENT",
                name: "Spec Parent",
                childCode: child.code,
              },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const secondParent = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              {
                code: "SPEC_PARENT_TWO",
                name: "Spec Parent Two",
                childCode: child.code,
              },
              admin,
              META,
              undefined,
            )
          ).item,
      );

      const both = await run(tenantA, () =>
        reader.getChildOptions(parent.code),
      );
      expect(both).toMatchObject({
        parentListState: "active",
        childListCode: child.code,
        childListState: "active",
        selectable: true,
      });
      expect(both.items.map((item) => item.label)).toEqual(["Child one"]);
      await expect(
        run(tenantA, () => reader.getChildOptions(secondParent.code)),
      ).resolves.toMatchObject({ childListCode: child.code, selectable: true });

      const inactiveParent = await run(tenantA, () =>
        service.transitionList(
          parent.id,
          "deactivate",
          { expectedRowversion: parent.rowversion },
          admin,
          META,
        ),
      );
      const dependent = await run(tenantA, () =>
        reader.getChildOptions(parent.code),
      );
      expect(dependent).toMatchObject({
        parentListState: "inactive",
        childListState: "active",
        selectable: false,
        items: [],
      });
      const direct = await run(tenantA, () => reader.getOptions(child.code));
      expect(direct).toMatchObject({ selectable: true });
      expect(direct.items).toHaveLength(1);

      const inactiveChild = await run(tenantA, () =>
        service.transitionList(
          child.id,
          "deactivate",
          { expectedRowversion: child.rowversion },
          admin,
          META,
        ),
      );
      await expect(
        run(tenantA, () => reader.getChildOptions(secondParent.code)),
      ).resolves.toMatchObject({
        parentListState: "active",
        childListState: "inactive",
        selectable: false,
        items: [],
      });
      await expect(
        run(tenantA, () => reader.getOptions(child.code)),
      ).resolves.toMatchObject({
        listState: "inactive",
        selectable: false,
        items: [],
      });

      await run(tenantA, () =>
        service.transitionList(
          child.id,
          "activate",
          { expectedRowversion: inactiveChild.item.rowversion },
          admin,
          META,
        ),
      );
      await run(tenantA, () =>
        service.transitionList(
          parent.id,
          "archive",
          { expectedRowversion: inactiveParent.item.rowversion },
          admin,
          META,
        ),
      );
      await expect(
        run(tenantA, () => reader.getChildOptions(parent.code)),
      ).resolves.toMatchObject({
        parentListState: "archived",
        childListState: "active",
        selectable: false,
        items: [],
      });
      await expect(
        run(tenantA, () => reader.getOptions(child.code)),
      ).resolves.toMatchObject({
        listState: "active",
        selectable: true,
      });

      const unbound = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "SPEC_UNBOUND", name: "Spec Unbound" },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      await expect(
        run(tenantA, () => reader.getChildOptions(unbound.code)),
      ).resolves.toMatchObject({
        childListCode: null,
        childListState: null,
        selectable: false,
        items: [],
      });
    },
  );
});

describe("D27 administration semantics", () => {
  envIt(
    "validates reserved codes, child bindings, duplicate normalized labels, and parent-state gates",
    { timeout: TIMEOUT },
    async () => {
      const admin = actor(tenantA);
      const list = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "ADMIN_RULES", name: "Admin Rules", module: "hr" },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const value = await run(
        tenantA,
        async () =>
          (
            await service.createValue(
              list.id,
              { label: "Full-time", position: 1 },
              admin,
              META,
              undefined,
            )
          ).item,
      );

      const duplicate = await responseOf(
        run(tenantA, () =>
          service.createValue(
            list.id,
            { label: "Full time", position: 2 },
            admin,
            META,
            undefined,
          ),
        ),
      );
      expect(duplicate).toMatchObject({
        code: "LOOKUP_DATA_VALUE_LABEL_IN_USE",
        details: {
          existingValue: {
            id: value.id,
            state: "active",
            label: "Full-time",
            rowversion: value.rowversion,
          },
        },
      });

      /* Unicode punctuation survives both normalizers, so the precheck finds
       * the holder instead of the DB unique fallback degrading the response
       * to a detail-less conflict. */
      const unicodeHolder = await run(
        tenantA,
        async () =>
          (
            await service.createValue(
              list.id,
              { label: "En–dash Value", position: 4 },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const unicodeDuplicate = await responseOf(
        run(tenantA, () =>
          service.createValue(
            list.id,
            { label: "en–dash   value", position: 5 },
            admin,
            META,
            undefined,
          ),
        ),
      );
      expect(unicodeDuplicate).toMatchObject({
        code: "LOOKUP_DATA_VALUE_LABEL_IN_USE",
        details: {
          existingValue: {
            id: unicodeHolder.id,
            state: "active",
            label: "En–dash Value",
            rowversion: unicodeHolder.rowversion,
          },
        },
      });

      /* Write without read still learns THAT the label is occupied, but not
       *  the readable holder projection (`02` §10.2's authorization-shaped
       *  conflict details). */
      const duplicateWithoutRead = await responseOf(
        run(tenantA, () =>
          service.createValue(
            list.id,
            { label: "Full time", position: 2 },
            actor(tenantA, ["lookup-data:write"]),
            META,
            undefined,
          ),
        ),
      );
      expect(duplicateWithoutRead).toMatchObject({
        code: "LOOKUP_DATA_VALUE_LABEL_IN_USE",
        details: {},
      });

      const inactiveHolder = await run(
        tenantA,
        async () =>
          (
            await service.createValue(
              list.id,
              { label: "Whitespace   CASE", position: 2, active: false },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const inactiveRename = await responseOf(
        run(tenantA, () =>
          service.patchValue(
            value.id,
            {
              label: " whitespace case ",
              expectedRowversion: value.rowversion,
            },
            admin,
            META,
          ),
        ),
      );
      expect(inactiveRename).toMatchObject({
        code: "LOOKUP_DATA_VALUE_LABEL_IN_USE",
        details: {
          existingValue: {
            id: inactiveHolder.id,
            state: "inactive",
            rowversion: inactiveHolder.rowversion,
          },
        },
      });

      const archivedHolder = await run(
        tenantA,
        async () =>
          (
            await service.createValue(
              list.id,
              { label: "Punctuation/Holder", position: 3 },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      await run(tenantA, () =>
        service.transitionValue(
          archivedHolder.id,
          "archive",
          { expectedRowversion: archivedHolder.rowversion },
          admin,
          META,
        ),
      );
      const archivedRename = await responseOf(
        run(tenantA, () =>
          service.patchValue(
            value.id,
            {
              label: "punctuation holder",
              expectedRowversion: value.rowversion,
            },
            admin,
            META,
          ),
        ),
      );
      expect(archivedRename).toMatchObject({
        code: "LOOKUP_DATA_VALUE_LABEL_IN_USE",
        details: {
          existingValue: {
            id: archivedHolder.id,
            state: "archived",
            rowversion: archivedHolder.rowversion + 1,
          },
        },
      });

      expect(
        await responseOf(
          run(tenantA, () =>
            service.createList(
              { code: "SYS_CUSTOM", name: "Reserved" },
              admin,
              META,
              undefined,
            ),
          ),
        ),
      ).toMatchObject({ code: "VALIDATION_FAILED" });
      expect(
        await responseOf(
          run(tenantA, () =>
            service.createList(
              { code: "BAD_CHILD", name: "Bad child", childCode: "BAD_CHILD" },
              admin,
              META,
              undefined,
            ),
          ),
        ),
      ).toMatchObject({ code: "LOOKUP_DATA_CHILD_LIST_INVALID" });
      expect(
        await responseOf(
          run(tenantA, () =>
            service.createList(
              {
                code: "MISSING_CHILD",
                name: "Missing child",
                childCode: "NO_LIST",
              },
              admin,
              META,
              undefined,
            ),
          ),
        ),
      ).toMatchObject({ code: "LOOKUP_DATA_CHILD_LIST_INVALID" });

      const deactivated = await run(tenantA, () =>
        service.transitionList(
          list.id,
          "deactivate",
          { expectedRowversion: list.rowversion },
          admin,
          META,
        ),
      );
      expect(deactivated.item.state).toBe("inactive");
      expect(
        await responseOf(
          run(tenantA, () =>
            service.createValue(
              list.id,
              { label: "Part-time", position: 2 },
              admin,
              META,
              undefined,
            ),
          ),
        ),
      ).toMatchObject({ code: "LOOKUP_DATA_LIST_NOT_ACTIVE" });
      expect(
        await responseOf(
          run(tenantA, () =>
            service.patchValue(
              value.id,
              { label: "Renamed", expectedRowversion: value.rowversion },
              admin,
              META,
            ),
          ),
        ),
      ).toMatchObject({ code: "LOOKUP_DATA_LIST_NOT_ACTIVE" });
      expect(
        await responseOf(
          run(tenantA, () =>
            service.transitionValue(
              value.id,
              "deactivate",
              { expectedRowversion: value.rowversion },
              admin,
              META,
            ),
          ),
        ),
      ).toMatchObject({ code: "LOOKUP_DATA_LIST_NOT_ACTIVE" });

      const archivedList = await run(tenantA, () =>
        service.transitionList(
          list.id,
          "archive",
          { expectedRowversion: deactivated.item.rowversion },
          admin,
          META,
        ),
      );
      expect(archivedList.item.state).toBe("archived");
      expect(
        await responseOf(
          run(tenantA, () =>
            service.createValue(
              list.id,
              { label: "Archived parent", position: 4 },
              admin,
              META,
              undefined,
            ),
          ),
        ),
      ).toMatchObject({ code: "LOOKUP_DATA_LIST_NOT_ACTIVE" });
    },
  );

  envIt(
    "defaults omitted positions after the tenant-wide maximum and audits the stored position",
    { timeout: TIMEOUT },
    async () => {
      const admin = actor(tenantA);
      const parent = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "APPEND_POSITION", name: "Append Position" },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      await run(tenantA, async () => {
        await service.createValue(
          parent.id,
          { label: "Explicit low", position: -2 },
          admin,
          META,
          undefined,
        );
        await service.createValue(
          parent.id,
          { label: "Inactive eight", position: 8, active: false },
          admin,
          META,
          undefined,
        );
      });
      const archivedNine = await run(
        tenantA,
        async () =>
          (
            await service.createValue(
              parent.id,
              { label: "Archived nine", position: 9 },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      await run(tenantA, () =>
        service.transitionValue(
          archivedNine.id,
          "archive",
          { expectedRowversion: archivedNine.rowversion },
          admin,
          META,
        ),
      );

      /* Active, inactive, archived, and negative rows all participate in
       * the maximum. No active/filtered/page slice is involved. */
      const appended = await run(tenantA, () =>
        service.createValue(
          parent.id,
          { label: "Append defaulted" },
          admin,
          META,
          "append-position-idem",
        ),
      );
      expect(appended.item).toMatchObject({ position: 10, active: true });
      const replayed = await run(tenantA, () =>
        service.createValue(
          parent.id,
          { label: "Append defaulted" },
          admin,
          META,
          "append-position-idem",
        ),
      );
      expect(replayed.item.id).toBe(appended.item.id);
      expect(replayed.item.position).toBe(10);
      expect(
        await responseOf(
          run(tenantA, () =>
            service.createValue(
              parent.id,
              { label: "Append defaulted", position: 10 },
              admin,
              META,
              "append-position-idem",
            ),
          ),
        ),
      ).toMatchObject({ code: "LOOKUP_DATA_IDEMPOTENCY_CONFLICT" });

      const next = await run(tenantA, () =>
        service.createValue(
          parent.id,
          { label: "Append next" },
          admin,
          META,
          undefined,
        ),
      );
      expect(next.item.position).toBe(11);

      /* The parent-row lock is load-bearing: two concurrent appends must
       * serialize rather than both reading position 11 as their maximum. */
      const concurrent = await Promise.all([
        run(tenantA, () =>
          service.createValue(
            parent.id,
            { label: "Concurrent append A" },
            admin,
            META,
            undefined,
          ),
        ),
        run(tenantA, () =>
          service.createValue(
            parent.id,
            { label: "Concurrent append B" },
            admin,
            META,
            undefined,
          ),
        ),
      ]);
      expect(
        concurrent.map((result) => result.item.position).sort((a, b) => a - b),
      ).toEqual([12, 13]);

      const emptyParent = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "APPEND_EMPTY", name: "Append Empty" },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      await expect(
        run(tenantA, () =>
          service.createValue(
            emptyParent.id,
            { label: "First append" },
            admin,
            META,
            undefined,
          ),
        ),
      ).resolves.toMatchObject({ item: { position: 1 } });

      const audits = await run(tenantA, () =>
        repo.withTx(async (tx) => listAuditLogs(tx)),
      );
      const createAudit = audits.find(
        (row) =>
          row.entityId === appended.item.id &&
          row.action === "lookup-data.value.created",
      );
      expect(createAudit).toMatchObject({
        newValues: {
          listId: parent.id,
          label: "Append defaulted",
          position: 10,
          active: true,
        },
      });

      await run(tenantA, () =>
        service.createValue(
          parent.id,
          { label: "Integer ceiling", position: 2147483647 },
          admin,
          META,
          undefined,
        ),
      );
      expect(
        await responseOf(
          run(tenantA, () =>
            service.createValue(
              parent.id,
              { label: "Past the ceiling" },
              admin,
              META,
              undefined,
            ),
          ),
        ),
      ).toMatchObject({ code: "VALIDATION_FAILED" });
    },
  );

  envIt(
    "replays create idempotently, rejects foreign key reuse, and carries rowversion conflicts with current",
    { timeout: TIMEOUT },
    async () => {
      const admin = actor(tenantA);
      const input = {
        code: "IDEM_LIST",
        name: "Idempotent list",
        module: "payroll" as const,
      };
      const created = await run(tenantA, () =>
        service.createList(input, admin, META, "lookup-idem-1"),
      );
      const replay = await run(tenantA, () =>
        service.createList(input, admin, META, "lookup-idem-1"),
      );
      expect(replay.item.id).toBe(created.item.id);
      expect(
        await responseOf(
          run(tenantA, () =>
            service.createList(
              { ...input, name: "Different" },
              admin,
              META,
              "lookup-idem-1",
            ),
          ),
        ),
      ).toMatchObject({ code: "LOOKUP_DATA_IDEMPOTENCY_CONFLICT" });

      const first = await run(tenantA, () =>
        service.patchList(
          created.item.id,
          { name: "First writer", expectedRowversion: created.item.rowversion },
          admin,
          META,
        ),
      );
      expect(first.item.rowversion).toBe(created.item.rowversion + 1);
      expect(first.item.updatedBy).toMatchObject({
        id: adminUserId,
        name: "Lookup Spec Admin",
      });

      const stale = await run(tenantA, () =>
        service
          .patchList(
            created.item.id,
            {
              name: "Stale writer",
              expectedRowversion: created.item.rowversion,
            },
            admin,
            META,
          )
          .then(
            () => undefined,
            (error: unknown) => error,
          ),
      );
      expect(stale).toBeInstanceOf(ConcurrentModificationException);
      expect((stale as ConcurrentModificationException).code).toBe(
        "LOOKUP_DATA_LIST_CONCURRENT_MODIFICATION",
      );
      expect(
        (stale as ConcurrentModificationException<{ name?: string }>).current,
      ).toMatchObject({ name: "First writer" });

      const valueInput = {
        label: "Idempotent value",
        position: 1,
        active: true,
      };
      const createdValue = await run(tenantA, () =>
        service.createValue(
          created.item.id,
          valueInput,
          admin,
          META,
          "lookup-value-idem-1",
        ),
      );
      const replayedValue = await run(tenantA, () =>
        service.createValue(
          created.item.id,
          valueInput,
          admin,
          META,
          "lookup-value-idem-1",
        ),
      );
      expect(replayedValue.item.id).toBe(createdValue.item.id);
      expect(
        await responseOf(
          run(tenantA, () =>
            service.createValue(
              created.item.id,
              { ...valueInput, position: 2 },
              admin,
              META,
              "lookup-value-idem-1",
            ),
          ),
        ),
      ).toMatchObject({ code: "LOOKUP_DATA_IDEMPOTENCY_CONFLICT" });

      const firstValue = await run(tenantA, () =>
        service.patchValue(
          createdValue.item.id,
          {
            position: 2,
            expectedRowversion: createdValue.item.rowversion,
          },
          admin,
          META,
        ),
      );
      const staleValue = await run(tenantA, () =>
        service
          .patchValue(
            createdValue.item.id,
            {
              position: 3,
              expectedRowversion: createdValue.item.rowversion,
            },
            admin,
            META,
          )
          .then(
            () => undefined,
            (error: unknown) => error,
          ),
      );
      expect(firstValue.item.position).toBe(2);
      expect(staleValue).toBeInstanceOf(ConcurrentModificationException);
      expect((staleValue as ConcurrentModificationException).code).toBe(
        "LOOKUP_DATA_VALUE_CONCURRENT_MODIFICATION",
      );
      expect(
        (staleValue as ConcurrentModificationException<{ position?: number }>)
          .current,
      ).toMatchObject({ position: 2 });
    },
  );

  envIt(
    "keyset-paginates filtered lists and values without overlap and rejects malformed cursors",
    { timeout: TIMEOUT },
    async () => {
      const admin = actor(tenantA);
      const parent = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "PAGE_PARENT", name: "Reader Page Parent" },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      for (const [code, name] of [
        ["PAGE_A", "ZZ Page A"],
        ["PAGE_B", "ZZ Page B"],
        ["PAGE_C", "ZZ Page C"],
      ] as const) {
        await run(tenantA, () =>
          service.createList({ code, name }, admin, META, undefined),
        );
      }

      const firstLists = await run(tenantA, () =>
        service.listLists({ search: "ZZ Page ", limit: 2 }),
      );
      expect(firstLists.items.map((row) => row.name)).toEqual([
        "ZZ Page A",
        "ZZ Page B",
      ]);
      expect(firstLists.nextCursor).not.toBeNull();
      const secondLists = await run(tenantA, () =>
        service.listLists({
          search: "ZZ Page ",
          limit: 2,
          cursor: firstLists.nextCursor!,
        }),
      );
      expect(secondLists.items.map((row) => row.name)).toEqual(["ZZ Page C"]);
      expect(secondLists.nextCursor).toBeNull();
      expect(
        secondLists.items
          .map((row) => row.id)
          .filter((id) => firstLists.items.some((row) => row.id === id)),
      ).toEqual([]);

      /* The keyset predicate is the ordering tuple, not the tie-breaker id
       * alone. These inverse ids fail deterministically if a regression
       * simplifies the predicate to `id > cursorId`: the first row's id is
       * the largest uuid while the next row in name order is the smallest. */
      const highListId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
      const lowListId = "00000000-0000-4000-8000-000000000001";
      await run(tenantA, () =>
        repo.withTx(async (tx) => {
          await repo.insertList(tx, {
            id: highListId,
            code: "CURSOR_HIGH",
            name: "ZZ Cursor High",
          });
          await repo.insertList(tx, {
            id: lowListId,
            code: "CURSOR_LOW",
            name: "ZZ Cursor Low",
          });
        }),
      );
      const firstCursorLists = await run(tenantA, () =>
        service.listLists({ search: "ZZ Cursor ", limit: 1 }),
      );
      expect(firstCursorLists.items.map((row) => row.name)).toEqual([
        "ZZ Cursor High",
      ]);
      const secondCursorLists = await run(tenantA, () =>
        service.listLists({
          search: "ZZ Cursor ",
          limit: 1,
          cursor: firstCursorLists.nextCursor!,
        }),
      );
      expect(secondCursorLists.items.map((row) => row.name)).toEqual([
        "ZZ Cursor Low",
      ]);

      await run(tenantA, async () => {
        await service.createValue(
          parent.id,
          { label: "Page Beta", position: 2 },
          admin,
          META,
          undefined,
        );
        await service.createValue(
          parent.id,
          { label: "Page Alpha", position: 1 },
          admin,
          META,
          undefined,
        );
        await service.createValue(
          parent.id,
          { label: "Page Gamma", position: 3 },
          admin,
          META,
          undefined,
        );
      });
      const firstValues = await run(tenantA, () =>
        service.listValues(parent.id, { limit: 2 }),
      );
      expect(firstValues.items.map((row) => row.label)).toEqual([
        "Page Alpha",
        "Page Beta",
      ]);
      const secondValues = await run(tenantA, () =>
        service.listValues(parent.id, {
          limit: 2,
          cursor: firstValues.nextCursor!,
        }),
      );
      expect(secondValues.items.map((row) => row.label)).toEqual([
        "Page Gamma",
      ]);
      expect(secondValues.nextCursor).toBeNull();

      /* Same deterministic inverse-id proof for the `(position,label,id)`
       * value keyset: after position 4's maximum uuid, position 5 must still
       * appear even though its uuid is the minimum. */
      const highValueId = "ffffffff-ffff-4fff-8fff-fffffffffffe";
      const lowValueId = "00000000-0000-4000-8000-000000000002";
      await run(tenantA, () =>
        repo.withTx(async (tx) => {
          await repo.insertValue(tx, {
            id: highValueId,
            listId: parent.id,
            label: "Page Delta",
            position: 4,
          });
          await repo.insertValue(tx, {
            id: lowValueId,
            listId: parent.id,
            label: "Page Epsilon",
            position: 5,
          });
        }),
      );
      const firstFourValues = await run(tenantA, () =>
        service.listValues(parent.id, { limit: 4 }),
      );
      expect(firstFourValues.items.map((row) => row.label)).toEqual([
        "Page Alpha",
        "Page Beta",
        "Page Gamma",
        "Page Delta",
      ]);
      const inverseSecondValues = await run(tenantA, () =>
        service.listValues(parent.id, {
          limit: 2,
          cursor: firstFourValues.nextCursor!,
        }),
      );
      expect(inverseSecondValues.items.map((row) => row.label)).toEqual([
        "Page Epsilon",
      ]);

      expect(
        await responseOf(
          run(tenantA, () => service.listLists({ cursor: "%%%" })),
        ),
      ).toMatchObject({ code: "VALIDATION_FAILED" });
      expect(
        await responseOf(
          run(tenantA, () => service.listValues(parent.id, { cursor: "%%%" })),
        ),
      ).toMatchObject({ code: "VALIDATION_FAILED" });
      const malformedIdCursor = Buffer.from(
        JSON.stringify(["ZZ Page A", "not-a-uuid"]),
        "utf8",
      ).toString("base64url");
      expect(
        await responseOf(
          run(tenantA, () => service.listLists({ cursor: malformedIdCursor })),
        ),
      ).toMatchObject({ code: "VALIDATION_FAILED" });
      const overlongListCursor = Buffer.from(
        JSON.stringify(["ZZ Page A", lowListId, "extra"]),
        "utf8",
      ).toString("base64url");
      expect(
        await responseOf(
          run(tenantA, () => service.listLists({ cursor: overlongListCursor })),
        ),
      ).toMatchObject({ code: "VALIDATION_FAILED" });
      const malformedValueCursor = Buffer.from(
        JSON.stringify([1, "Page Alpha", "not-a-uuid"]),
        "utf8",
      ).toString("base64url");
      expect(
        await responseOf(
          run(tenantA, () =>
            service.listValues(parent.id, { cursor: malformedValueCursor }),
          ),
        ),
      ).toMatchObject({ code: "VALIDATION_FAILED" });
      const overlongValueCursor = Buffer.from(
        JSON.stringify([1, "Page Alpha", lowValueId, "extra"]),
        "utf8",
      ).toString("base64url");
      expect(
        await responseOf(
          run(tenantA, () =>
            service.listValues(parent.id, { cursor: overlongValueCursor }),
          ),
        ),
      ).toMatchObject({ code: "VALIDATION_FAILED" });

      const byCode = async (code: string) =>
        (await service.listLists({ search: code, limit: 1 })).items[0]!;
      const pageB = await run(tenantA, () => byCode("PAGE_B"));
      const pageC = await run(tenantA, () => byCode("PAGE_C"));
      await run(tenantA, () =>
        service.transitionList(
          pageB.id,
          "deactivate",
          { expectedRowversion: pageB.rowversion },
          admin,
          META,
        ),
      );
      await run(tenantA, () =>
        service.transitionList(
          pageC.id,
          "archive",
          { expectedRowversion: pageC.rowversion },
          admin,
          META,
        ),
      );
      const namesInState = async (state: "active" | "inactive" | "archived") =>
        (
          await service.listLists({ search: "ZZ Page ", state, limit: 10 })
        ).items.map((row) => row.name);
      await expect(run(tenantA, () => namesInState("active"))).resolves.toEqual(
        ["ZZ Page A"],
      );
      await expect(
        run(tenantA, () => namesInState("inactive")),
      ).resolves.toEqual(["ZZ Page B"]);
      await expect(
        run(tenantA, () => namesInState("archived")),
      ).resolves.toEqual(["ZZ Page C"]);

      const allValues = await run(tenantA, () =>
        service.listValues(parent.id, { limit: 10 }),
      );
      const beta = allValues.items.find((row) => row.label === "Page Beta")!;
      const gamma = allValues.items.find((row) => row.label === "Page Gamma")!;
      await run(tenantA, () =>
        service.transitionValue(
          beta.id,
          "deactivate",
          { expectedRowversion: beta.rowversion },
          admin,
          META,
        ),
      );
      await run(tenantA, () =>
        service.transitionValue(
          gamma.id,
          "archive",
          { expectedRowversion: gamma.rowversion },
          admin,
          META,
        ),
      );
      const labelsInState = async (state: "active" | "inactive" | "archived") =>
        (await service.listValues(parent.id, { state, limit: 10 })).items.map(
          (row) => row.label,
        );
      await expect(
        run(tenantA, () => labelsInState("active")),
      ).resolves.toEqual(["Page Alpha", "Page Delta", "Page Epsilon"]);
      await expect(
        run(tenantA, () => labelsInState("inactive")),
      ).resolves.toEqual(["Page Beta"]);
      await expect(
        run(tenantA, () => labelsInState("archived")),
      ).resolves.toEqual(["Page Gamma"]);
    },
  );

  envIt(
    "searches description text beyond the former 100-character wire boundary",
    { timeout: TIMEOUT },
    async () => {
      const admin = actor(tenantA);
      const needle = ` ${"description-needle ".repeat(8)}end `.trim();
      expect(needle.length).toBeGreaterThan(100);
      expect(needle.length).toBeLessThanOrEqual(1000);
      const created = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              {
                code: "LONG_DESCRIPTION",
                name: "Long description holder",
                description: `prefix ${needle} suffix`,
              },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const found = await run(tenantA, () =>
        service.listLists({ search: needle, limit: 20 }),
      );
      expect(found.items.map((row) => row.id)).toContain(created.id);
    },
  );

  envIt(
    "enforces the exact write/archive/restore lifecycle permission split inside record saves",
    { timeout: TIMEOUT },
    async () => {
      const admin = actor(tenantA);
      const created = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "PERMISSION_MATRIX", name: "Permission matrix" },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const writeActor = actor(tenantA, ["lookup-data:write"]);
      const archiveActor = actor(tenantA, ["lookup-data:archive"]);
      const restoreActor = actor(tenantA, ["lookup-data:restore"]);

      for (const action of ["activate", "restore"] as const) {
        expect(
          await responseOf(
            run(tenantA, () =>
              service.transitionList(
                created.id,
                action,
                { expectedRowversion: created.rowversion },
                admin,
                META,
              ),
            ),
          ),
        ).toMatchObject({ code: "LOOKUP_DATA_INVALID_TRANSITION" });
      }

      const inactive = await run(tenantA, () =>
        service.transitionList(
          created.id,
          "deactivate",
          { expectedRowversion: created.rowversion },
          writeActor,
          META,
        ),
      );
      expect(inactive.item.state).toBe("inactive");
      for (const action of ["deactivate", "restore"] as const) {
        expect(
          await responseOf(
            run(tenantA, () =>
              service.transitionList(
                created.id,
                action,
                { expectedRowversion: inactive.item.rowversion },
                admin,
                META,
              ),
            ),
          ),
        ).toMatchObject({ code: "LOOKUP_DATA_INVALID_TRANSITION" });
      }
      expect(
        await responseOf(
          run(tenantA, () =>
            service.transitionList(
              created.id,
              "archive",
              { expectedRowversion: inactive.item.rowversion },
              writeActor,
              META,
            ),
          ),
        ),
      ).toMatchObject({ code: "PERMISSION_DENIED" });

      const archived = await run(tenantA, () =>
        service.transitionList(
          created.id,
          "archive",
          { expectedRowversion: inactive.item.rowversion },
          archiveActor,
          META,
        ),
      );
      expect(archived.item.state).toBe("archived");
      for (const action of ["activate", "deactivate", "archive"] as const) {
        expect(
          await responseOf(
            run(tenantA, () =>
              service.transitionList(
                created.id,
                action,
                { expectedRowversion: archived.item.rowversion },
                admin,
                META,
              ),
            ),
          ),
        ).toMatchObject({ code: "LOOKUP_DATA_INVALID_TRANSITION" });
      }
      expect(
        await responseOf(
          run(tenantA, () =>
            service.transitionList(
              created.id,
              "restore",
              { expectedRowversion: archived.item.rowversion },
              archiveActor,
              META,
            ),
          ),
        ),
      ).toMatchObject({ code: "PERMISSION_DENIED" });
      await expect(
        run(tenantA, () =>
          service.transitionList(
            created.id,
            "restore",
            { expectedRowversion: archived.item.rowversion },
            restoreActor,
            META,
          ),
        ),
      ).resolves.toMatchObject({
        item: expect.objectContaining({ state: "active" }),
      });
    },
  );

  envIt(
    "audits lifecycle transitions and keeps tenant slices isolated",
    { timeout: TIMEOUT },
    async () => {
      const admin = actor(tenantA);
      const created = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "AUDIT_ME", name: "Audit me" },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const value = await run(
        tenantA,
        async () =>
          (
            await service.createValue(
              created.id,
              { label: "Audited value", position: 1 },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const renamedList = await run(tenantA, () =>
        service.patchList(
          created.id,
          {
            name: "Audit me renamed",
            expectedRowversion: created.rowversion,
          },
          admin,
          META,
        ),
      );
      const renamedValue = await run(tenantA, () =>
        service.patchValue(
          value.id,
          {
            label: "Audited value renamed",
            expectedRowversion: value.rowversion,
          },
          admin,
          META,
        ),
      );
      const deactivated = await run(tenantA, () =>
        service.transitionList(
          created.id,
          "deactivate",
          { expectedRowversion: renamedList.item.rowversion },
          admin,
          META,
        ),
      );
      const archived = await run(tenantA, () =>
        service.transitionList(
          created.id,
          "archive",
          { expectedRowversion: deactivated.item.rowversion },
          admin,
          META,
        ),
      );
      await expect(
        run(tenantA, () => reader.getOptions(created.code)),
      ).resolves.toMatchObject({
        listState: "archived",
        selectable: false,
        items: [],
      });
      const restored = await run(tenantA, () =>
        service.transitionList(
          created.id,
          "restore",
          { expectedRowversion: archived.item.rowversion },
          admin,
          META,
        ),
      );
      expect(restored.item.state).toBe("active");
      await expect(
        run(tenantA, () => service.getValue(value.id)),
      ).resolves.toMatchObject({
        item: expect.objectContaining({
          state: "active",
          rowversion: renamedValue.item.rowversion,
        }),
      });
      const inactiveValue = await run(tenantA, () =>
        service.transitionValue(
          value.id,
          "deactivate",
          { expectedRowversion: renamedValue.item.rowversion },
          admin,
          META,
        ),
      );
      const archivedValue = await run(tenantA, () =>
        service.transitionValue(
          value.id,
          "archive",
          { expectedRowversion: inactiveValue.item.rowversion },
          admin,
          META,
        ),
      );
      await run(tenantA, () =>
        service.transitionValue(
          value.id,
          "restore",
          { expectedRowversion: archivedValue.item.rowversion },
          admin,
          META,
        ),
      );

      const audits = await run(tenantA, () =>
        repo.withTx(async (tx) => listAuditLogs(tx)),
      );
      expect(
        audits
          .filter((row) => row.entityId === created.id)
          .map((row) => row.action),
      ).toEqual(
        expect.arrayContaining([
          "lookup-data.list.created",
          "lookup-data.list.updated",
          "lookup-data.list.deactivated",
          "lookup-data.list.archived",
          "lookup-data.list.restored",
        ]),
      );
      expect(
        audits
          .filter((row) => row.entityId === value.id)
          .map((row) => row.action),
      ).toEqual(
        expect.arrayContaining([
          "lookup-data.value.created",
          "lookup-data.value.updated",
          "lookup-data.value.deactivated",
          "lookup-data.value.archived",
          "lookup-data.value.restored",
        ]),
      );
      const listUpdate = audits.find(
        (row) =>
          row.entityId === created.id &&
          row.action === "lookup-data.list.updated",
      );
      expect(listUpdate).toMatchObject({
        actorId: admin.userId,
        requestId: META.requestId,
        changedFields: ["name"],
        previousValues: { name: "Audit me" },
        newValues: { name: "Audit me renamed" },
      });
      const valueUpdate = audits.find(
        (row) =>
          row.entityId === value.id &&
          row.action === "lookup-data.value.updated",
      );
      expect(valueUpdate).toMatchObject({
        actorId: admin.userId,
        requestId: META.requestId,
        changedFields: ["label"],
        previousValues: { label: "Audited value" },
        newValues: { label: "Audited value renamed" },
      });

      await expect(
        run(tenantB, () => service.getList(created.id)),
      ).rejects.toMatchObject({
        status: 404,
      });
      await expect(
        run(tenantB, () => reader.getOptions(created.code)),
      ).rejects.toBeInstanceOf(LookupDataListNotFoundError);
    },
  );

  envIt(
    "keeps module classification administrative-only and leaves unclassified rows visible under All",
    { timeout: TIMEOUT },
    async () => {
      const admin = actor(tenantA);
      const unclassified = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "MODULE_NONE", name: "A Moduleless", module: null },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const custom = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              {
                code: "MODULE_CUSTOM",
                name: "Z Custom Module",
                module: "custom-module",
              },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      await run(tenantA, async () => {
        await service.createValue(
          custom.id,
          { label: "Beta", position: 2 },
          admin,
          META,
          undefined,
        );
        await service.createValue(
          custom.id,
          { label: "Alpha", position: 1 },
          admin,
          META,
          undefined,
        );
        // Equal positions fall back to label order, never insertion order.
        await service.createValue(
          custom.id,
          { label: "Tie Zulu", position: 1 },
          admin,
          META,
          undefined,
        );
        await service.createValue(
          custom.id,
          { label: "Tie Alpha", position: 1 },
          admin,
          META,
          undefined,
        );
        await service.createValue(
          unclassified.id,
          { label: "Unclassified", position: 1 },
          admin,
          META,
          undefined,
        );
      });

      const all = await run(tenantA, () => service.listLists({ limit: 100 }));
      expect(all.items.map((row) => row.id)).toEqual(
        expect.arrayContaining([unclassified.id, custom.id]),
      );
      const filtered = await run(tenantA, () =>
        service.listLists({ module: "custom-module", limit: 100 }),
      );
      expect(filtered.items.map((row) => row.id)).toContain(custom.id);
      expect(filtered.items.map((row) => row.id)).not.toContain(
        unclassified.id,
      );

      /* The administration vocabulary is tenant-wide rather than derived
       * from whatever module/state/search slice is currently displayed. */
      const moduleVocabulary = await run(tenantA, () => service.listModules());
      expect(moduleVocabulary.items).toContain("custom-module");
      expect(moduleVocabulary.items).not.toContain(null);
      expect(new Set(moduleVocabulary.items).size).toBe(
        moduleVocabulary.items.length,
      );
      expect(moduleVocabulary.items).toEqual(
        [...moduleVocabulary.items].sort(),
      );

      const customOptions = await run(tenantA, () =>
        reader.getOptions(custom.code),
      );
      expect(customOptions).toMatchObject({
        selectable: true,
        listState: "active",
      });
      expect(customOptions.items.map((row) => row.label)).toEqual([
        "Alpha",
        "Tie Alpha",
        "Tie Zulu",
        "Beta",
      ]);
      await expect(
        run(tenantA, () => reader.getOptions(unclassified.code)),
      ).resolves.toMatchObject({
        selectable: true,
        items: [expect.objectContaining({ label: "Unclassified" })],
      });
    },
  );
});

describe("LookupDataReader validation and resolution", () => {
  envIt(
    "returns ordered machine-readable validation failures and resolves retained archived labels in input order",
    { timeout: TIMEOUT },
    async () => {
      const admin = actor(tenantA);
      const list = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "READER_LIST", name: "Reader list" },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const other = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "READER_OTHER", name: "Reader other" },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const active = await run(
        tenantA,
        async () =>
          (
            await service.createValue(
              list.id,
              { label: "Active value", position: 1 },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const inactive = await run(
        tenantA,
        async () =>
          (
            await service.createValue(
              list.id,
              { label: "Inactive value", position: 2, active: false },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const wrong = await run(
        tenantA,
        async () =>
          (
            await service.createValue(
              other.id,
              { label: "Wrong list", position: 1 },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const missing = randomUUID();
      const malformed = "not-a-uuid";

      const validation = await run(tenantA, () =>
        reader.validateSelectableValues(list.code, [
          active.id,
          malformed,
          missing,
          wrong.id,
          inactive.id,
        ]),
      );
      expect(validation.valid).toBe(false);
      expect(validation.failures).toEqual([
        { id: malformed, reason: "malformed" },
        { id: missing, reason: "missing" },
        { id: wrong.id, reason: "wrong-list" },
        { id: inactive.id, reason: "not-selectable" },
      ]);
      await expect(
        run(tenantA, () =>
          reader.validateSelectableValues(list.code, [active.id]),
        ),
      ).resolves.toEqual({ valid: true, failures: [] });
      await expect(
        run(tenantA, () =>
          reader.validateSelectableValues(list.code, [active.id.toUpperCase()]),
        ),
      ).resolves.toEqual({ valid: true, failures: [] });

      await run(tenantA, () =>
        service.transitionValue(
          inactive.id,
          "archive",
          { expectedRowversion: inactive.rowversion },
          admin,
          META,
        ),
      );
      const resolved = await run(tenantA, () =>
        reader.resolveValues([missing, inactive.id, active.id, malformed]),
      );
      expect(resolved[0]).toBeNull();
      expect(resolved[3]).toBeNull();
      expect(resolved[1]).toMatchObject({
        id: inactive.id,
        listCode: list.code,
        label: "Inactive value",
        listState: "active",
        valueState: "archived",
        selectable: false,
      });
      expect(resolved[2]).toMatchObject({
        id: active.id,
        selectable: true,
      });
      await expect(
        run(tenantA, () => reader.resolveValues([active.id.toUpperCase()])),
      ).resolves.toEqual([
        expect.objectContaining({ id: active.id, selectable: true }),
      ]);
    },
  );
});
