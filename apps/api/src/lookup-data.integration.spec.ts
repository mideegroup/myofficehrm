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
            position: 2,
            expectedRowversion: male.rowversion,
          },
          admin,
          META,
        ),
      );
      expect(renamedMale.item).toMatchObject({
        label: "Masculine",
        position: 2,
      });
      const femaleAfterShift = await run(
        tenantA,
        async () => (await service.getValue(female.id)).item,
      );
      await run(tenantA, () =>
        service.transitionValue(
          female.id,
          "archive",
          { expectedRowversion: femaleAfterShift.rowversion },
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
      /* Archiving Female closed the dense active gap, so Masculine is back
       * at position 1; Female's archived row carries no position at all. */
      expect(after.male).toMatchObject({ label: "Masculine", position: 1 });
      expect(after.value.position).toBeNull();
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
              { label: "En–dash Value", position: 2 },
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
            { label: "en–dash   value", position: 2 },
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

      const holderCreated = await run(tenantA, () =>
        service.createValue(
          list.id,
          { label: "Whitespace   CASE", position: 2 },
          admin,
          META,
          undefined,
        ),
      );
      const inactiveHolder = await run(
        tenantA,
        async () =>
          (
            await service.transitionValue(
              holderCreated.item.id,
              "deactivate",
              { expectedRowversion: holderCreated.item.rowversion },
              admin,
              META,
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
      /* Records are always created active — an explicit active:false is
       * rejected, not coerced; deactivation is a lifecycle action. */
      expect(
        await responseOf(
          run(tenantA, () =>
            service.createList(
              { code: "INACTIVE_CREATE", name: "Inactive", active: false },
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
    "appends omitted positions after count(active), stores NULL on inactive rows, and audits the stored position",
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

      const first = await run(tenantA, () =>
        service.createValue(
          parent.id,
          { label: "Append first" },
          admin,
          META,
          undefined,
        ),
      );
      expect(first.item.position).toBe(1);

      /* Records are always created active: active:false is rejected rather
       * than coerced, so a position can never be supplied onto an inactive
       * row at create time. Dense-rank ownership starts only when a row is
       * activated through the lifecycle. */
      expect(
        await responseOf(
          run(tenantA, () =>
            service.createValue(
              parent.id,
              {
                label: "Inactive create rejected",
                position: 999,
                active: false,
              },
              admin,
              META,
              undefined,
            ),
          ),
        ),
      ).toMatchObject({ code: "VALIDATION_FAILED" });

      const second = await run(tenantA, () =>
        service.createValue(
          parent.id,
          { label: "Append second" },
          admin,
          META,
          undefined,
        ),
      );
      const third = await run(tenantA, () =>
        service.createValue(
          parent.id,
          { label: "Append third" },
          admin,
          META,
          undefined,
        ),
      );
      expect(second.item.position).toBe(2);
      expect(third.item.position).toBe(3);

      await run(tenantA, () =>
        service.transitionValue(
          second.item.id,
          "deactivate",
          { expectedRowversion: second.item.rowversion },
          admin,
          META,
        ),
      );
      const thirdAfterGapClose = await run(
        tenantA,
        async () => (await service.getValue(third.item.id)).item,
      );
      expect(thirdAfterGapClose.position).toBe(2);
      await run(tenantA, () =>
        service.transitionValue(
          third.item.id,
          "archive",
          { expectedRowversion: thirdAfterGapClose.rowversion },
          admin,
          META,
        ),
      );

      /* Only ACTIVE rows count. The inactive and archived rows do not reserve
       * positions, so the next append is 2 — not a maximum across all states. */
      const appended = await run(tenantA, () =>
        service.createValue(
          parent.id,
          { label: "Append defaulted" },
          admin,
          META,
          "append-position-idem",
        ),
      );
      expect(appended.item).toMatchObject({ position: 2, active: true });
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
      expect(replayed.item.position).toBe(2);
      expect(
        await responseOf(
          run(tenantA, () =>
            service.createValue(
              parent.id,
              { label: "Append defaulted", position: 2 },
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
      expect(next.item.position).toBe(3);

      /* The parent-row lock is load-bearing: two concurrent appends must
       * serialize rather than both reading count(active)=3. */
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
        concurrent
          .map((result) => result.item.position)
          .sort((left, right) => (left ?? 0) - (right ?? 0)),
      ).toEqual([4, 5]);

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
          position: 2,
          active: true,
        },
      });
    },
  );

  envIt(
    "inserts and moves values by dense rank, shifting siblings with per-row audits",
    { timeout: TIMEOUT },
    async () => {
      const admin = actor(tenantA);
      const parent = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "SHIFT_POSITION", name: "Shift Position" },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const created = new Map<string, { id: string; rowversion: number }>();
      for (const label of ["Shift A", "Shift B", "Shift C", "Shift D"]) {
        const value = await run(tenantA, () =>
          service.createValue(parent.id, { label }, admin, META, undefined),
        );
        created.set(label, {
          id: value.item.id,
          rowversion: value.item.rowversion,
        });
      }
      const positions = async () =>
        (
          await run(tenantA, () =>
            service.listValues(parent.id, { state: "active", limit: 20 }),
          )
        ).items.map((row) => ({ label: row.label, position: row.position }));

      const inserted = await run(tenantA, () =>
        service.createValue(
          parent.id,
          { label: "Shift inserted", position: 2 },
          admin,
          META,
          "shift-insert-idem",
        ),
      );
      expect(inserted.item.position).toBe(2);
      await expect(positions()).resolves.toEqual([
        { label: "Shift A", position: 1 },
        { label: "Shift inserted", position: 2 },
        { label: "Shift B", position: 3 },
        { label: "Shift C", position: 4 },
        { label: "Shift D", position: 5 },
      ]);

      const auditsAfterInsert = await run(tenantA, () =>
        repo.withTx(async (tx) => listAuditLogs(tx)),
      );
      const shiftB = created.get("Shift B")!;
      const shiftAudit = auditsAfterInsert.find(
        (row) =>
          row.entityId === shiftB.id &&
          row.action === "lookup-data.value.position-shifted",
      );
      expect(shiftAudit).toMatchObject({
        changedFields: ["position"],
        previousValues: { position: 2 },
        newValues: expect.objectContaining({
          position: 3,
          causedBy: { action: "create", valueId: inserted.item.id },
        }),
      });
      for (const label of ["Shift C", "Shift D"]) {
        expect(
          auditsAfterInsert.some(
            (row) =>
              row.entityId === created.get(label)!.id &&
              row.action === "lookup-data.value.position-shifted",
          ),
        ).toBe(true);
      }

      /* A sibling shift is a real rowversioned write, not a hidden side
       * effect: the pre-shift optimistic token stale-fails with the fresh
       * row projection. */
      const staleShifted = await run(tenantA, () =>
        service
          .patchValue(
            shiftB.id,
            {
              label: "Stale shifted writer",
              expectedRowversion: shiftB.rowversion,
            },
            admin,
            META,
          )
          .then(
            () => undefined,
            (error: unknown) => error,
          ),
      );
      expect(staleShifted).toBeInstanceOf(ConcurrentModificationException);
      expect(
        (
          staleShifted as ConcurrentModificationException<{
            position?: number | null;
            rowversion?: number;
          }>
        ).current,
      ).toMatchObject({ position: 3, rowversion: shiftB.rowversion + 1 });

      /* Replay of the shifting create is receipt-based: it must not shift the
       * siblings a second time. */
      const replayed = await run(tenantA, () =>
        service.createValue(
          parent.id,
          { label: "Shift inserted", position: 2 },
          admin,
          META,
          "shift-insert-idem",
        ),
      );
      expect(replayed.item.id).toBe(inserted.item.id);
      await expect(positions()).resolves.toEqual([
        { label: "Shift A", position: 1 },
        { label: "Shift inserted", position: 2 },
        { label: "Shift B", position: 3 },
        { label: "Shift C", position: 4 },
        { label: "Shift D", position: 5 },
      ]);
      expect(
        await responseOf(
          run(tenantA, () =>
            service.createValue(
              parent.id,
              { label: "Shift inserted", position: 3 },
              admin,
              META,
              "shift-insert-idem",
            ),
          ),
        ),
      ).toMatchObject({ code: "LOOKUP_DATA_IDEMPOTENCY_CONFLICT" });

      /* Move down 2 → 4 closes the vacated rank before the target lands. */
      const movedDown = await run(tenantA, () =>
        service.patchValue(
          inserted.item.id,
          {
            position: 4,
            expectedRowversion: inserted.item.rowversion,
          },
          admin,
          META,
        ),
      );
      expect(movedDown.item.position).toBe(4);
      await expect(positions()).resolves.toEqual([
        { label: "Shift A", position: 1 },
        { label: "Shift B", position: 2 },
        { label: "Shift C", position: 3 },
        { label: "Shift inserted", position: 4 },
        { label: "Shift D", position: 5 },
      ]);

      /* Move up 4 → 1 shifts the whole intervening active range down. */
      const movedUp = await run(tenantA, () =>
        service.patchValue(
          inserted.item.id,
          {
            position: 1,
            expectedRowversion: movedDown.item.rowversion,
          },
          admin,
          META,
        ),
      );
      expect(movedUp.item.position).toBe(1);

      /* The original create receipt survives later reordering: the replay is
       * keyed to the logical request, never to the rank the row now holds. */
      const beforeReplayedMove = await positions();
      const replayedAfterMoves = await run(tenantA, () =>
        service.createValue(
          parent.id,
          { label: "Shift inserted", position: 2 },
          admin,
          META,
          "shift-insert-idem",
        ),
      );
      expect(replayedAfterMoves.item.id).toBe(inserted.item.id);
      expect(await positions()).toEqual(beforeReplayedMove);

      const beforeLabelOnly = await positions();
      expect(beforeLabelOnly).toEqual([
        { label: "Shift inserted", position: 1 },
        { label: "Shift A", position: 2 },
        { label: "Shift B", position: 3 },
        { label: "Shift C", position: 4 },
        { label: "Shift D", position: 5 },
      ]);

      const renamed = await run(tenantA, () =>
        service.patchValue(
          inserted.item.id,
          {
            label: "Shift moved",
            expectedRowversion: movedUp.item.rowversion,
          },
          admin,
          META,
        ),
      );
      expect(renamed.item.position).toBe(1);
      expect(await positions()).toEqual(
        beforeLabelOnly.map((row) =>
          row.label === "Shift inserted"
            ? { ...row, label: "Shift moved" }
            : row,
        ),
      );

      for (const position of [0, -1, 1.5, 6, 2147483648]) {
        expect(
          await responseOf(
            run(tenantA, () =>
              service.patchValue(
                inserted.item.id,
                {
                  position,
                  expectedRowversion: renamed.item.rowversion,
                },
                admin,
                META,
              ),
            ),
          ),
        ).toMatchObject({ code: "VALIDATION_FAILED" });
      }
      expect(
        await responseOf(
          run(tenantA, () =>
            service.patchValue(
              inserted.item.id,
              {
                position: null,
                expectedRowversion: renamed.item.rowversion,
              } as never,
              admin,
              META,
            ),
          ),
        ),
      ).toMatchObject({ code: "VALIDATION_FAILED" });
    },
  );

  envIt(
    "closes dense-rank gaps on deactivate/archive and appends on activate/restore",
    { timeout: TIMEOUT },
    async () => {
      const admin = actor(tenantA);
      const parent = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "LIFECYCLE_POSITION", name: "Lifecycle Position" },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const values = new Map<string, { id: string; rowversion: number }>();
      for (const label of ["Life A", "Life B", "Life C"]) {
        const value = await run(tenantA, () =>
          service.createValue(parent.id, { label }, admin, META, undefined),
        );
        values.set(label, {
          id: value.item.id,
          rowversion: value.item.rowversion,
        });
      }
      const fresh = async (label: string) =>
        (await run(tenantA, () => service.getValue(values.get(label)!.id)))
          .item;
      const positions = async () =>
        (
          await run(tenantA, () => service.listValues(parent.id, { limit: 20 }))
        ).items.map((row) => ({
          label: row.label,
          position: row.position,
          state: row.state,
        }));

      const b = values.get("Life B")!;
      const deactivated = await run(tenantA, () =>
        service.transitionValue(
          b.id,
          "deactivate",
          { expectedRowversion: b.rowversion },
          admin,
          META,
        ),
      );
      expect(deactivated.item).toMatchObject({
        state: "inactive",
        position: null,
      });
      expect((await fresh("Life C")).position).toBe(2);
      await expect(positions()).resolves.toEqual([
        { label: "Life A", position: 1, state: "active" },
        { label: "Life C", position: 2, state: "active" },
        { label: "Life B", position: null, state: "inactive" },
      ]);

      const bInactive = await fresh("Life B");
      const archivedInactive = await run(tenantA, () =>
        service.transitionValue(
          bInactive.id,
          "archive",
          { expectedRowversion: bInactive.rowversion },
          admin,
          META,
        ),
      );
      expect(archivedInactive.item).toMatchObject({
        state: "archived",
        position: null,
      });
      const restoredB = await run(tenantA, () =>
        service.transitionValue(
          archivedInactive.item.id,
          "restore",
          { expectedRowversion: archivedInactive.item.rowversion },
          admin,
          META,
        ),
      );
      expect(restoredB.item).toMatchObject({ state: "active", position: 3 });

      const cActive = await fresh("Life C");
      const archivedC = await run(tenantA, () =>
        service.transitionValue(
          cActive.id,
          "archive",
          { expectedRowversion: cActive.rowversion },
          admin,
          META,
        ),
      );
      expect(archivedC.item).toMatchObject({
        state: "archived",
        position: null,
      });
      expect((await fresh("Life B")).position).toBe(2);
      const restoredC = await run(tenantA, () =>
        service.transitionValue(
          archivedC.item.id,
          "restore",
          { expectedRowversion: archivedC.item.rowversion },
          admin,
          META,
        ),
      );
      expect(restoredC.item).toMatchObject({ state: "active", position: 3 });

      const createdD = await run(tenantA, () =>
        service.createValue(
          parent.id,
          { label: "Life D" },
          admin,
          META,
          undefined,
        ),
      );
      const inactiveD = await run(tenantA, () =>
        service.transitionValue(
          createdD.item.id,
          "deactivate",
          { expectedRowversion: createdD.item.rowversion },
          admin,
          META,
        ),
      );
      expect(inactiveD.item).toMatchObject({
        state: "inactive",
        position: null,
      });
      const activatedD = await run(tenantA, () =>
        service.transitionValue(
          inactiveD.item.id,
          "activate",
          { expectedRowversion: inactiveD.item.rowversion },
          admin,
          META,
        ),
      );
      expect(activatedD.item).toMatchObject({ state: "active", position: 4 });
      await expect(positions()).resolves.toEqual([
        { label: "Life A", position: 1, state: "active" },
        { label: "Life B", position: 2, state: "active" },
        { label: "Life C", position: 3, state: "active" },
        { label: "Life D", position: 4, state: "active" },
      ]);

      const audits = await run(tenantA, () =>
        repo.withTx(async (tx) => listAuditLogs(tx)),
      );
      const deactivateAudit = audits.find(
        (row) =>
          row.entityId === b.id &&
          row.action === "lookup-data.value.deactivated",
      );
      expect(deactivateAudit).toMatchObject({
        changedFields: ["position", "state"],
        previousValues: expect.objectContaining({
          state: "active",
          position: 2,
        }),
        newValues: expect.objectContaining({
          state: "inactive",
          position: null,
        }),
      });
      const activateAudit = audits.find(
        (row) =>
          row.entityId === createdD.item.id &&
          row.action === "lookup-data.value.activated",
      );
      expect(activateAudit).toMatchObject({
        changedFields: ["position", "state"],
        previousValues: expect.objectContaining({
          state: "inactive",
          position: null,
        }),
        newValues: expect.objectContaining({ state: "active", position: 4 }),
      });
      const gapShiftAudit = audits.find(
        (row) =>
          row.entityId === values.get("Life C")!.id &&
          row.action === "lookup-data.value.position-shifted",
      );
      expect(gapShiftAudit).toMatchObject({
        changedFields: ["position"],
        previousValues: { position: 3 },
        newValues: expect.objectContaining({
          position: 2,
          causedBy: { action: "deactivate", valueId: b.id },
        }),
      });
    },
  );

  envIt(
    "rejects invalid ranks, position writes on inactive rows, and keeps concurrent gap-closes dense",
    { timeout: TIMEOUT },
    async () => {
      const admin = actor(tenantA);
      const parent = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "POSITION_VALIDATION", name: "Position Validation" },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const first = await run(tenantA, () =>
        service.createValue(
          parent.id,
          { label: "Valid one" },
          admin,
          META,
          undefined,
        ),
      );
      const createdInactive = await run(tenantA, () =>
        service.createValue(
          parent.id,
          { label: "Valid inactive" },
          admin,
          META,
          undefined,
        ),
      );
      const inactive = await run(tenantA, () =>
        service.transitionValue(
          createdInactive.item.id,
          "deactivate",
          { expectedRowversion: createdInactive.item.rowversion },
          admin,
          META,
        ),
      );

      for (const position of [0, -1, 1.5, 3, 2147483648]) {
        expect(
          await responseOf(
            run(tenantA, () =>
              service.createValue(
                parent.id,
                { label: `Invalid create ${position}`, position },
                admin,
                META,
                undefined,
              ),
            ),
          ),
        ).toMatchObject({ code: "VALIDATION_FAILED" });
      }
      expect(
        await responseOf(
          run(tenantA, () =>
            service.createValue(
              parent.id,
              { label: "Invalid null", position: null } as never,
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
            service.createValue(
              parent.id,
              {
                label: "Inactive create rejected",
                active: false,
              },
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
            service.patchValue(
              inactive.item.id,
              {
                position: 1,
                expectedRowversion: inactive.item.rowversion,
              },
              admin,
              META,
            ),
          ),
        ),
      ).toMatchObject({ code: "VALIDATION_FAILED" });
      expect(
        await responseOf(
          run(tenantA, () =>
            service.patchValue(
              first.item.id,
              {
                position: 2,
                expectedRowversion: first.item.rowversion,
              },
              admin,
              META,
            ),
          ),
        ),
      ).toMatchObject({ code: "VALIDATION_FAILED" });

      const concurrentParent = await run(
        tenantA,
        async () =>
          (
            await service.createList(
              { code: "POSITION_CONCURRENCY", name: "Position Concurrency" },
              admin,
              META,
              undefined,
            )
          ).item,
      );
      const seeded = new Map<string, { id: string; rowversion: number }>();
      for (const label of ["Conc A", "Conc B", "Conc C", "Conc D"]) {
        const value = await run(tenantA, () =>
          service.createValue(
            concurrentParent.id,
            { label },
            admin,
            META,
            undefined,
          ),
        );
        seeded.set(label, {
          id: value.item.id,
          rowversion: value.item.rowversion,
        });
      }

      /* Two insertions at the same rank serialize on the parent row: ranks
       * never duplicate or skip, regardless of which transaction enters first. */
      await Promise.all([
        run(tenantA, () =>
          service.createValue(
            concurrentParent.id,
            { label: "Conc insert one", position: 2 },
            admin,
            META,
            undefined,
          ),
        ),
        run(tenantA, () =>
          service.createValue(
            concurrentParent.id,
            { label: "Conc insert two", position: 2 },
            admin,
            META,
            undefined,
          ),
        ),
      ]);
      const activeRows = (
        await run(tenantA, () =>
          service.listValues(concurrentParent.id, {
            state: "active",
            limit: 20,
          }),
        )
      ).items;
      expect(activeRows.map((row) => row.position)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(new Set(activeRows.map((row) => row.position)).size).toBe(6);

      /* The insert-at-rank writes above may themselves have shifted B/D, so
       * refresh the optimistic tokens before racing the two gap-closes. */
      for (const label of ["Conc B", "Conc D"]) {
        const current = await run(
          tenantA,
          async () => (await service.getValue(seeded.get(label)!.id)).item,
        );
        seeded.set(label, { id: current.id, rowversion: current.rowversion });
      }

      /* Gap-closing two rows concurrently can legitimately 409 one optimistic
       * token because the first shift is a real sibling mutation. Retry that
       * conflict once against the fresh rowversion; the lock must never leave
       * a deadlock, duplicate rank, or gap either way. */
      const deactivate = (label: string) => {
        const row = seeded.get(label)!;
        return run(tenantA, () =>
          service.transitionValue(
            row.id,
            "deactivate",
            { expectedRowversion: row.rowversion },
            admin,
            META,
          ),
        ).then(
          () => ({ conflict: false as const }),
          (error: unknown) => ({ conflict: true as const, error }),
        );
      };
      const outcomes = await Promise.all([
        deactivate("Conc B"),
        deactivate("Conc D"),
      ]);
      expect(outcomes.some((outcome) => !outcome.conflict)).toBe(true);
      for (const [index, label] of ["Conc B", "Conc D"].entries()) {
        const outcome = outcomes[index]!;
        if (!outcome.conflict) continue;
        expect(outcome.error).toBeInstanceOf(ConcurrentModificationException);
        const id = seeded.get(label)!.id;
        const current = await run(
          tenantA,
          async () => (await service.getValue(id)).item,
        );
        if (current.state === "active") {
          await run(tenantA, () =>
            service.transitionValue(
              id,
              "deactivate",
              { expectedRowversion: current.rowversion },
              admin,
              META,
            ),
          );
        }
      }

      const finalRows = (
        await run(tenantA, () =>
          service.listValues(concurrentParent.id, { limit: 20 }),
        )
      ).items;
      const finalActive = finalRows.filter((row) => row.state === "active");
      expect(finalActive.map((row) => row.position)).toEqual([1, 2, 3, 4]);
      expect(new Set(finalActive.map((row) => row.position)).size).toBe(4);
      for (const label of ["Conc B", "Conc D"]) {
        const row = finalRows.find((candidate) => candidate.label === label);
        expect(row).toMatchObject({ state: "inactive", position: null });
      }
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

      await run(tenantA, () =>
        service.createValue(
          created.item.id,
          { label: "Idempotent second" },
          admin,
          META,
          undefined,
        ),
      );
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
              position: 1,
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
        (
          staleValue as ConcurrentModificationException<{
            position?: number | null;
          }>
        ).current,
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
        for (const label of ["Page Alpha", "Page Beta", "Page Gamma"]) {
          await service.createValue(
            parent.id,
            { label },
            admin,
            META,
            undefined,
          );
        }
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
      const malformedPositionCursor = Buffer.from(
        JSON.stringify(["1", "Page Alpha", lowValueId]),
        "utf8",
      ).toString("base64url");
      expect(
        await responseOf(
          run(tenantA, () =>
            service.listValues(parent.id, { cursor: malformedPositionCursor }),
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
      const gammaAfterShift = await run(
        tenantA,
        async () => (await service.getValue(gamma.id)).item,
      );
      await run(tenantA, () =>
        service.transitionValue(
          gamma.id,
          "archive",
          { expectedRowversion: gammaAfterShift.rowversion },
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

      /* NULLS LAST is part of the administration ordering. A cursor whose
       * last visible row is active must continue into the inactive/archived
       * NULL ranks, and a cursor already on a NULL rank must continue inside
       * the label/id tie-breaker without restarting the active rows. */
      const activeBoundary = await run(tenantA, () =>
        service.listValues(parent.id, { limit: 3 }),
      );
      expect(activeBoundary.total).toBe(5);
      expect(activeBoundary.items.map((row) => row.label)).toEqual([
        "Page Alpha",
        "Page Delta",
        "Page Epsilon",
      ]);
      expect(activeBoundary.nextCursor).not.toBeNull();
      const nullBoundary = await run(tenantA, () =>
        service.listValues(parent.id, {
          limit: 4,
          cursor: activeBoundary.nextCursor!,
        }),
      );
      expect(nullBoundary.items.map((row) => row.label)).toEqual([
        "Page Beta",
        "Page Gamma",
      ]);
      expect(nullBoundary.items.map((row) => row.position)).toEqual([
        null,
        null,
      ]);
      expect(nullBoundary.nextCursor).toBeNull();

      const throughNull = await run(tenantA, () =>
        service.listValues(parent.id, { limit: 4 }),
      );
      expect(throughNull.items.map((row) => row.label)).toEqual([
        "Page Alpha",
        "Page Delta",
        "Page Epsilon",
        "Page Beta",
      ]);
      expect(throughNull.items.at(-1)?.position).toBeNull();
      const afterNull = await run(tenantA, () =>
        service.listValues(parent.id, {
          limit: 4,
          cursor: throughNull.nextCursor!,
        }),
      );
      expect(afterNull.items.map((row) => row.label)).toEqual(["Page Gamma"]);
      expect(afterNull.nextCursor).toBeNull();
      await expect(
        run(tenantA, () =>
          service.listValues(parent.id, { state: "active", limit: 1 }),
        ),
      ).resolves.toMatchObject({ total: 3 });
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
        for (const label of ["Alpha", "Tie Alpha", "Tie Zulu", "Beta"]) {
          await service.createValue(
            custom.id,
            { label },
            admin,
            META,
            undefined,
          );
        }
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
      const inactiveCreated = await run(tenantA, () =>
        service.createValue(
          list.id,
          { label: "Inactive value", position: 2 },
          admin,
          META,
          undefined,
        ),
      );
      const inactive = await run(
        tenantA,
        async () =>
          (
            await service.transitionValue(
              inactiveCreated.item.id,
              "deactivate",
              { expectedRowversion: inactiveCreated.item.rowversion },
              admin,
              META,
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
        position: null,
        listState: "active",
        valueState: "archived",
        selectable: false,
      });
      expect(resolved[2]).toMatchObject({
        id: active.id,
        position: 1,
        selectable: true,
      });
      await expect(
        run(tenantA, () => reader.resolveValues([active.id.toUpperCase()])),
      ).resolves.toEqual([
        expect.objectContaining({ id: active.id, selectable: true }),
      ]);

      /* Owner-tier corruption is fail-closed on the picker lane: resolution
       * may retain a nullable historical position, but a row offered as a
       * selectable active option must never silently order a NULL rank. */
      await run(tenantA, () =>
        repo.withTx(async (tx) => {
          const outcome = await repo.updateValueRecord(
            tx,
            active.id,
            { position: null },
            { actorId: admin.userId, expectedRowversion: active.rowversion },
          );
          expect(outcome.outcome).toBe("updated");
        }),
      );
      await expect(
        run(tenantA, () => reader.getOptions(list.code)),
      ).rejects.toThrow("active lookup data value position invariant broken");
    },
  );
});
