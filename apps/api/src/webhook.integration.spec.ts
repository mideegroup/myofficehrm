import "reflect-metadata";

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { listAuditLogs, sql } from "@myofficehrm/db-business";
import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import type { AuthPrincipal, ScopedGrant } from "./shared/auth/principal.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import { OutboxService } from "./shared/outbox/outbox.service.js";
import { TenantSeedRepository } from "./shared/provisioning/tenant-seed.repository.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import { specTenantDirectory } from "./shared/jobs/spec-tenant-directory.js";
import {
  TENANT_EXECUTOR,
  type TenantExecutor,
} from "./shared/db/tenant-executor.js";
import { activateInvitedPrincipalFixture } from "./shared/testing/principal-fixtures.js";
import { WebhookRepository } from "./shared/webhooks/webhook.repository.js";
import { WebhookService } from "./shared/webhooks/webhook.service.js";

/**
 * workflow-reporting §16 — DB-gated acceptance arc through the real Nest DI
 * tree, tenant executor, RLS, outbox, and tenant-DEK crypto seam. Network
 * transmission itself is hermetically proven in the shared/webhooks unit
 * specs; this lane owns row truth: fan-out dedupe, encrypted-at-rest secret,
 * rotation disclosure, deactivation, lifecycle, and audit hygiene.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const tenantA = randomUUID();

const directoryModule = specTenantDirectory([
  {
    id: tenantA as TenantId,
    slug: "spec-webhook",
    name: "spec-webhook",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
]);

let storageRoot = "";
let app: INestApplicationContext;
let context: TenantContext;
let webhooks: WebhookService;
let webhookRepo: WebhookRepository;
let outbox: OutboxService;
let seeds: TenantSeedRepository;
let dek: TenantDekService;
let adminUserId: string;

async function bootContext(): Promise<INestApplicationContext> {
  const { SharedModule } = await import("./shared/shared.module.js");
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
  @Module({ imports: [SharedModule, SpecCryptoModule, directoryModule] })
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

const KEYS = [
  "webhook:read",
  "webhook:write",
  "webhook:archive",
  "webhook:restore",
  "webhook:purge",
  "webhook:hard-delete",
];

function actor(tenantId: string, roles: string[] = []): AuthPrincipal {
  return {
    userId: adminUserId as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "webhook-spec@example.invalid",
      displayName: "Webhook Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions: new Set(KEYS),
    roles: new Set(roles),
    scope: { grants: [grant(KEYS)] },
  };
}

const META = { requestId: "webhook-spec-request" };

async function expectErrorCode(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeDefined();
  const response =
    typeof error === "object" &&
    error !== null &&
    "getResponse" in error &&
    typeof (error as { getResponse?: unknown }).getResponse === "function"
      ? (error as { getResponse: () => unknown }).getResponse()
      : undefined;
  expect(response).toMatchObject({ code });
}

beforeAll(async () => {
  if (!DB) return;
  storageRoot = mkdtempSync(join(tmpdir(), "webhook-spec-files-"));
  process.env.FILE_STORAGE_ROOT = storageRoot;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await bootContext();
  context = app.get(TenantContext);
  webhooks = app.get(WebhookService);
  webhookRepo = app.get(WebhookRepository);
  outbox = app.get(OutboxService);
  seeds = app.get(TenantSeedRepository);
  dek = app.get(TenantDekService);
  const adminEmail = `webhook-admin-${randomUUID()}@spec.invalid`;
  adminUserId = (
    await seeds.seedTenant(tenantA, {
      email: adminEmail,
      normalizedEmail: adminEmail,
      displayName: "Webhook Spec Admin",
    })
  ).adminUserId;
  await activateInvitedPrincipalFixture(
    app.get<TenantExecutor>(TENANT_EXECUTOR),
    tenantA,
    adminUserId,
  );
}, TEST_TIMEOUT);

afterAll(async () => {
  await app?.close().catch(() => {});
  if (storageRoot !== "") rmSync(storageRoot, { recursive: true, force: true });
});

describe("P5-T9 webhook administration + fan-out", () => {
  envIt(
    "encrypts the write-once secret, keeps it out of reads/audit, and replays create without re-disclosure",
    async () => {
      const admin = actor(tenantA);
      const created = await run(tenantA, () =>
        webhooks.create(
          {
            url: "https://1.1.1.1/hook",
            events: ["leave.approved"],
          },
          admin,
          META,
          "create-key-1",
        ),
      );
      expect(created.secret).toBeDefined();
      expect(created.secret).not.toBe("");
      expect(created.subscription.secret).not.toBe(created.secret);
      expect(created.subscription.secret.startsWith("dek1.")).toBe(true);

      const decrypted = await dek.decryptField({
        tenantId: tenantA,
        field: "webhook_subscriptions.secret",
        ciphertext: created.subscription.secret,
      });
      expect(decrypted).toBe(created.secret);

      const detail = await run(tenantA, () =>
        webhooks.get(created.subscription.id),
      );
      expect(detail.secret).toBeUndefined();
      const listed = await run(tenantA, () => webhooks.list({}, admin));
      expect(
        listed.items.find(
          (row) => row.subscription.id === created.subscription.id,
        )?.secret,
      ).toBeUndefined();

      const replay = await run(tenantA, () =>
        webhooks.create(
          {
            url: "https://1.1.1.1/hook",
            events: ["leave.approved"],
          },
          admin,
          META,
          "create-key-1",
        ),
      );
      expect(replay.subscription.id).toBe(created.subscription.id);
      expect(replay.replayed).toBe(true);
      expect(replay.secret).toBeUndefined();

      const audits = await run(tenantA, () =>
        webhookRepo.withTx(async (tx) => listAuditLogs(tx)),
      );
      const relevant = audits.filter(
        (row) => row.entityId === created.subscription.id,
      );
      expect(relevant.map((row) => row.action)).toContain(
        "webhook.subscription.created",
      );
      expect(JSON.stringify(relevant)).not.toContain(created.secret!);
      expect(JSON.stringify(relevant)).not.toContain(
        created.subscription.secret,
      );
    },
    TEST_TIMEOUT,
  );

  envIt(
    "validation refuses non-https, private literals, wildcards, and the internal notification event",
    async () => {
      const admin = actor(tenantA);
      const tryCreate = (body: unknown) =>
        run(tenantA, () => webhooks.create(body, admin, META));
      await expect(
        tryCreate({ url: "http://1.1.1.1/hook", events: ["leave.approved"] }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: "WEBHOOK_ENDPOINT_REJECTED",
        }),
      });
      await expect(
        tryCreate({
          url: "https://127.0.0.1/hook",
          events: ["leave.approved"],
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({
          code: "WEBHOOK_ENDPOINT_REJECTED",
        }),
      });
      await expect(
        tryCreate({ url: "https://1.1.1.1/hook", events: ["*"] }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: "VALIDATION_FAILED" }),
      });
      await expect(
        tryCreate({
          url: "https://1.1.1.1/hook",
          events: ["workflow.notification.requested"],
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: "VALIDATION_FAILED" }),
      });
    },
    TEST_TIMEOUT,
  );

  envIt(
    "fan-out mints once across replayed outbox dispatch, and deactivation stops new mints while retaining history",
    async () => {
      const admin = actor(tenantA);
      const created = await run(tenantA, () =>
        webhooks.create(
          {
            url: "https://1.1.1.1/fanout",
            events: ["leave.approved"],
          },
          admin,
          META,
        ),
      );
      const subscriptionId = created.subscription.id;
      const firstEvent = await run(tenantA, () =>
        webhookRepo.withTx((tx) =>
          outbox.append(tx, tenantA, {
            type: "leave.approved",
            payload: { tenant_id: tenantA, leaveRequestId: randomUUID() },
          }),
        ),
      );
      await outbox.drainPending(tenantA);
      const firstList = await run(tenantA, () =>
        webhookRepo.withTx((tx) =>
          webhookRepo.listDeliveries(tx, { subscriptionId }),
        ),
      );
      expect(firstList).toHaveLength(1);
      expect(firstList[0]).toMatchObject({
        webhookSubscriptionId: subscriptionId,
        outboxEventId: firstEvent.id,
        status: "pending",
        attempts: 0,
      });

      // Replay the SAME outbox row: fan-out runs again inside dispatch, but
      // the (tenant, subscription, event) unique makes the second mint absent.
      await run(tenantA, () =>
        webhookRepo.withTx(async (tx) => {
          await tx.execute(
            sql`UPDATE business.outbox_events
                SET dispatched_at = NULL
                WHERE tenant_id = ${tenantA}::uuid AND id = ${firstEvent.id}::uuid`,
          );
        }),
      );
      await outbox.drainPending(tenantA);
      const replayedList = await run(tenantA, () =>
        webhookRepo.withTx((tx) =>
          webhookRepo.listDeliveries(tx, { subscriptionId }),
        ),
      );
      expect(replayedList).toHaveLength(1);

      await run(tenantA, () =>
        webhooks.deactivate(subscriptionId, admin, META),
      );
      await run(tenantA, () =>
        webhookRepo.withTx((tx) =>
          outbox.append(tx, tenantA, {
            type: "leave.approved",
            payload: { tenant_id: tenantA, leaveRequestId: randomUUID() },
          }),
        ),
      );
      await outbox.drainPending(tenantA);
      const afterDeactivate = await run(tenantA, () =>
        webhookRepo.withTx((tx) =>
          webhookRepo.listDeliveries(tx, { subscriptionId }),
        ),
      );
      expect(afterDeactivate).toHaveLength(1);
      expect(afterDeactivate[0]!.id).toBe(firstList[0]!.id);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "rotation is single-disclosure, immediately replaces the envelope, and never enters audit",
    async () => {
      const admin = actor(tenantA);
      const created = await run(tenantA, () =>
        webhooks.create(
          {
            url: "https://1.1.1.1/rotate",
            events: ["leave.approved"],
          },
          admin,
          META,
        ),
      );
      const rotated = await run(tenantA, () =>
        webhooks.rotateSecret(created.subscription.id, admin, META),
      );
      expect(rotated.secret).toBeDefined();
      expect(rotated.secret).not.toBe(created.secret);
      expect(rotated.subscription.secret).not.toBe(created.subscription.secret);
      const plaintext = await dek.decryptField({
        tenantId: tenantA,
        field: "webhook_subscriptions.secret",
        ciphertext: rotated.subscription.secret,
      });
      expect(plaintext).toBe(rotated.secret);
      const detail = await run(tenantA, () =>
        webhooks.get(created.subscription.id),
      );
      expect(detail.secret).toBeUndefined();
      const audits = await run(tenantA, () =>
        webhookRepo.withTx((tx) => listAuditLogs(tx)),
      );
      const relevant = audits.filter(
        (row) => row.entityId === created.subscription.id,
      );
      expect(relevant.map((row) => row.action)).toContain(
        "webhook.subscription.updated",
      );
      expect(JSON.stringify(relevant)).not.toContain(rotated.secret!);
      expect(JSON.stringify(relevant)).not.toContain(created.secret!);
      expect(JSON.stringify(relevant)).not.toContain(
        rotated.subscription.secret,
      );
    },
    TEST_TIMEOUT,
  );

  envIt(
    "lifecycle follows archive/purge/unpurge/hard-delete with a secret-free snapshot",
    async () => {
      const admin = actor(tenantA);
      const sysadmin = actor(tenantA, ["system-administrator"]);
      const created = await run(tenantA, () =>
        webhooks.create(
          {
            url: "https://1.1.1.1/lifecycle",
            events: ["leave.approved"],
          },
          admin,
          META,
        ),
      );
      const id = created.subscription.id;
      const archived = await run(tenantA, () =>
        webhooks.archive(id, admin, META),
      );
      expect(archived.subscription.deletedAt).not.toBeNull();
      expect(archived.subscription.active).toBe(true); // lifecycle ≠ delivery enablement
      await expectErrorCode(
        run(tenantA, () => webhooks.purge(id, {}, admin, META)),
        "VALIDATION_FAILED",
      );
      const purged = await run(tenantA, () =>
        webhooks.purge(id, { reason: "duplicate endpoint" }, admin, META),
      );
      expect(purged.subscription.purgedAt).not.toBeNull();
      await expectErrorCode(
        run(tenantA, () => webhooks.unpurge(id, admin, META)),
        "PERMISSION_DENIED",
      );
      const unpurged = await run(tenantA, () =>
        webhooks.unpurge(id, sysadmin, META),
      );
      expect(unpurged.subscription.purgedAt).toBeNull();
      expect(unpurged.subscription.deletedAt).not.toBeNull();
      await run(tenantA, () =>
        webhooks.purge(id, { reason: "final cleanup" }, sysadmin, META),
      );
      const deleted = await run(tenantA, () =>
        webhooks.hardDelete(id, sysadmin, META),
      );
      expect(deleted).toEqual({ deleted: true, id });
      await expectErrorCode(
        run(tenantA, () => webhooks.get(id)),
        "NOT_FOUND",
      );
      const audits = await run(tenantA, () =>
        webhookRepo.withTx((tx) => listAuditLogs(tx)),
      );
      const relevant = audits.filter((row) => row.entityId === id);
      for (const action of [
        "webhook.subscription.archived",
        "webhook.subscription.purged",
        "webhook.subscription.unpurged",
        "webhook.subscription.hard-deleted",
      ]) {
        expect(relevant.map((row) => row.action)).toContain(action);
      }
      expect(JSON.stringify(relevant)).not.toContain(created.secret!);
      expect(JSON.stringify(relevant)).not.toContain(
        created.subscription.secret,
      );
    },
    TEST_TIMEOUT,
  );
});
