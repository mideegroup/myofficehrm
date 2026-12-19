import "reflect-metadata";

import { randomUUID } from "node:crypto";

import {
  Global,
  HttpException,
  Module,
  type INestApplicationContext,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import { REQUIRED_PERMISSIONS_KEY } from "./shared/auth/decorators.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import type { AuthPrincipal } from "./shared/auth/principal.js";
import { SEED_SYSADMIN_ROLE_KEY } from "./shared/org/org.repository.js";
import {
  StudioEngineService,
  type StudioCaller,
} from "./shared/studio/studio-engine.service.js";
import { StudioRepository } from "./shared/studio/studio.repository.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
} from "./shared/testing/principal-fixtures.js";
import { StudioFormsController } from "./studio/studio-forms.controller.js";
import { StudioFormsService } from "./studio/studio-forms.service.js";
import type { PatchFormBody } from "./studio/studio-forms.dto.js";

const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
// Self-provision the KMS fixture key exactly like the sibling specs —
// nothing in CI sets it, and relying on another spec's process-wide env
// leak makes this file's pass/fail a function of vitest worker ordering.
if (DB && !process.env.KMS_MASTER_KEY) {
  process.env.KMS_MASTER_KEY = "ab".repeat(32);
}
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

let app: INestApplicationContext;
let context: TenantContext;
let authRepo: AuthRepository;
let forms: StudioFormsService;
let engine: StudioEngineService;
let studioRepo: StudioRepository;
const tenantIds: string[] = [];

async function freshTenant(): Promise<string> {
  const id = randomUUID();
  tenantIds.push(id);
  await run(id, () => seedActorPrincipalFixtures(authRepo));
  return id;
}

async function boot() {
  const [{ SharedModule }, { StudioModule }] = await Promise.all([
    import("./shared/shared.module.js"),
    import("./studio/studio.module.js"),
  ]);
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
  @Module({ imports: [SharedModule, StudioModule, SpecCryptoModule] })
  class TestModule {}
  const ctx = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
    abortOnError: false,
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

function actor(tenantId: string, sysadmin = false): AuthPrincipal {
  const permissions = new Set([
    "studio:read",
    "studio:write",
    "studio:publish",
  ]);
  return {
    userId: TEST_ACTOR_PRINCIPAL_ID as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "p4t5@example.invalid",
      displayName: "P4T5 Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set(sysadmin ? [SEED_SYSADMIN_ROLE_KEY] : []),
    scope: { grants: [] },
  };
}

const caller = (principal: AuthPrincipal): StudioCaller => ({ principal });
const meta = {
  ip: "203.0.113.45",
  userAgent: "p4t5-spec",
  requestId: randomUUID(),
};

type TreeOverrides =
  PatchFormBody["sections"][number]["fields"][number]["overrides"];
function tree(overrides?: TreeOverrides): PatchFormBody {
  return {
    sections: [
      {
        key: "main",
        title: "Main",
        position: 1,
        collapsible: false,
        fields: [
          {
            key: "first-name",
            position: 1,
            bindingKind: "builtin" as const,
            bindingRef: "firstName",
            ...(overrides === undefined ? {} : { overrides }),
          },
        ],
      },
    ],
  };
}

function customTree(key: string): PatchFormBody {
  return {
    sections: [
      {
        key: "custom",
        title: "Custom",
        position: 1,
        collapsible: false,
        fields: [
          {
            key: "custom-field",
            position: 1,
            bindingKind: "custom" as const,
            bindingRef: key,
          },
        ],
      },
    ],
  };
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}
function detailCodes(error: unknown): string[] {
  if (!(error instanceof HttpException)) return [];
  const details = (error.getResponse() as Record<string, unknown>)["details"];
  return Array.isArray(details)
    ? details.map((d) => (d as { code?: string }).code ?? "")
    : [];
}
async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code?: string,
) {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  if (code !== undefined) expect(errorCode(err)).toBe(code);
  return err as HttpException;
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  app = await boot();
  context = app.get(TenantContext);
  authRepo = app.get(AuthRepository);
  forms = app.get(StudioFormsService);
  engine = app.get(StudioEngineService);
  studioRepo = app.get(StudioRepository);
});

afterAll(async () => {
  if (!DB) return;
  try {
    for (const tenantId of tenantIds) {
      await run(tenantId, () =>
        studioRepo.withTx((tx) => studioRepo.purgeStudioData(tx)),
      );
    }
  } finally {
    await app?.close();
  }
});

describe("P4-T5 /studio/forms — tree + lifecycle + resolved descriptors", () => {
  envIt(
    "round-trips create → tree save → publish → revise → publish → unpublish, feeding resolveForm",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        const created = await forms.create(
          { key: "employee" },
          `idem-${randomUUID()}`,
          admin,
          meta,
        );
        expect(created.status).toBe("draft");
        expect(created.version).toBe(1);
        const saved = await forms.patch(created.id, tree(), admin, meta);
        expect(saved.sections).toHaveLength(1);
        const published = await forms.publish(created.id, admin, meta);
        expect(published.status).toBe("published");
        const resolved = await engine.resolveForm(
          "employee",
          "admin",
          caller(admin),
        );
        expect(resolved.source).toBe("definition");
        expect(
          resolved.sections
            .flatMap((s) => s.fields)
            .some((f) => f.bindingRef === "firstName"),
        ).toBe(true);

        const v2 = await forms.revise(created.id, admin, meta);
        expect(v2.version).toBe(2);
        expect(v2.status).toBe("draft");
        expect(v2.sections).toHaveLength(1);
        const published2 = await forms.publish(v2.id, admin, meta);
        expect(published2.version).toBe(2);
        const v1 = await forms.get(created.id, admin);
        expect(v1.status).toBe("superseded");
        const unpublished = await forms.unpublish(v2.id, admin, meta);
        expect(unpublished.status).toBe("superseded");
        const fallback = await engine.resolveForm(
          "employee",
          "admin",
          caller(admin),
        );
        expect(fallback.source).toBe("builtin");
      });
    },
  );

  envIt(
    "create idempotency replays the original mint and rejects a foreign payload",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        const key = `idem-${randomUUID()}`;
        const first = await forms.create({ key: "employee" }, key, admin, meta);
        const replay = await forms.create(
          { key: "employee" },
          key,
          admin,
          meta,
        );
        expect(replay.id).toBe(first.id);
        const chain = await forms
          .create({ key: "employee" }, undefined, admin, meta)
          .catch((e) => e);
        expect(errorCode(chain)).toBe("STUDIO_DEF_STATE_INVALID");
      });
    },
  );

  envIt(
    "invalid trees 422 at save and dry-run validate, leaving the prior committed tree intact",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        const created = await forms.create(
          { key: "employee" },
          undefined,
          admin,
          meta,
        );
        await forms.patch(created.id, tree(), admin, meta);
        const valid = tree();
        const bad: PatchFormBody = {
          sections: [
            {
              ...valid.sections[0]!,
              fields: [
                {
                  ...valid.sections[0]!.fields[0]!,
                  bindingRef: "notARealBinding",
                },
              ],
            },
          ],
        };
        const saveErr = await expectHttpError(
          forms.patch(created.id, bad, admin, meta),
          422,
          "VALIDATION_FAILED",
        );
        expect(detailCodes(saveErr)).toContain("unknown-binding");
        const dryErr = await expectHttpError(
          forms.validateDraft("employee", bad, admin),
          422,
          "VALIDATION_FAILED",
        );
        expect(detailCodes(dryErr)).toContain("unknown-binding");
        const after = await forms.get(created.id, admin);
        expect(after.sections[0]?.fields[0]?.bindingRef).toBe("firstName");
      });
    },
  );

  envIt(
    "publish re-checks custom-field liveness after a mid-draft deactivation",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        const key = `cf_${randomUUID().slice(0, 8).replace(/-/g, "x")}`;
        const atom = await studioRepo.withTx((tx) =>
          studioRepo.insertCustomFieldDefinition(tx, {
            key,
            target: "employee",
            type: "text",
            label: "Spec",
            config: {},
            active: true,
            schemaVersion: 1,
          }),
        );
        const created = await forms.create(
          { key: "employee" },
          undefined,
          admin,
          meta,
        );
        await forms.patch(created.id, customTree(key), admin, meta);
        await studioRepo.withTx((tx) =>
          studioRepo.updateCustomFieldDefinition(tx, atom.id, {
            active: false,
          }),
        );
        const err = await expectHttpError(
          forms.publish(created.id, admin, meta),
          422,
          "VALIDATION_FAILED",
        );
        expect(
          detailCodes(err).some(
            (c) => c === "unknown-field" || c === "unbound-field",
          ),
        ).toBe(true);
      });
    },
  );

  envIt(
    "tighten-only overrides reject at save and stale-loose rows reject again at publish",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        const created = await forms.create(
          { key: "employee" },
          undefined,
          admin,
          meta,
        );
        const looseRequired = await expectHttpError(
          forms.patch(created.id, tree({ required: false }), admin, meta),
          422,
        );
        expect(detailCodes(looseRequired)).toContain("bad-value-type");

        await forms.hardDelete(created.id, admin, meta);
        const stale = await studioRepo.withTx(async (tx) => {
          const form = await studioRepo.insertFormDefinition(tx, {
            key: "employee",
            version: 1,
            status: "draft",
            schemaVersion: 1,
          });
          const section = await studioRepo.insertFormSection(tx, {
            formDefinitionId: form.id,
            key: "main",
            title: "Main",
            position: 1,
            schemaVersion: 1,
          });
          await studioRepo.insertFormField(tx, {
            formSectionId: section.id,
            key: "employee-number",
            position: 1,
            bindingKind: "builtin",
            bindingRef: "employeeNumber",
            overrides: { readOnly: false },
            schemaVersion: 1,
          });
          return form;
        });
        const publishErr = await expectHttpError(
          forms.publish(stale.id, admin, meta),
          422,
          "VALIDATION_FAILED",
        );
        expect(
          detailCodes(publishErr).some(
            (c) => c === "read-only-field" || c === "bad-value-type",
          ),
        ).toBe(true);
      });
    },
  );

  envIt(
    "concurrent double-publish on the same draft yields exactly one STUDIO_PUBLISH_CONFLICT",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        const created = await forms.create(
          { key: "employee" },
          undefined,
          admin,
          meta,
        );
        await forms.patch(created.id, tree(), admin, meta);
        /* Both calls start in the same tick; each publish's first act is
         * the unlocked classification read (one round trip), while the
         * winner's commit is several round trips of validation, supersession,
         * update, and audit writes behind the FOR UPDATE serialization —
         * so in practice both losers-to-be classify a draft before either
         * can commit, and the loser of the row-lock race observes the
         * winner's committed publication when its blocked re-read proceeds:
         * the changed-while-waiting branch, STUDIO_PUBLISH_CONFLICT. */
        const results = await Promise.allSettled([
          forms.publish(created.id, admin, meta),
          forms.publish(created.id, admin, meta),
        ]);
        expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        const rejection = results.find((r) => r.status === "rejected") as
          PromiseRejectedResult | undefined;
        expect(rejection).toBeDefined();
        expect(errorCode(rejection?.reason)).toBe("STUDIO_PUBLISH_CONFLICT");
      });
    },
  );

  envIt(
    "publishing an already-published row is the caller's own state error, not a race conflict",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        const created = await forms.create(
          { key: "employee" },
          undefined,
          admin,
          meta,
        );
        await forms.patch(created.id, tree(), admin, meta);
        await forms.publish(created.id, admin, meta);
        /* The row is committed-published before this call starts, so the
         * classification read observes a non-draft: this is the targeted-
         * a-non-draft branch — deterministically STATE_INVALID, distinct
         * from the changed-while-waiting PUBLISH_CONFLICT above. */
        await expectHttpError(
          forms.publish(created.id, admin, meta),
          409,
          "STUDIO_DEF_STATE_INVALID",
        );
      });
    },
  );

  envIt(
    "published rows cannot archive; superseded rows archive/restore/purge/unpurge and drafts hard-delete",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId, true);
        const created = await forms.create(
          { key: "employee" },
          undefined,
          admin,
          meta,
        );
        await forms.patch(created.id, tree(), admin, meta);
        await forms.publish(created.id, admin, meta);
        await expectHttpError(
          forms.archive(created.id, admin, meta),
          409,
          "STUDIO_DEF_STATE_INVALID",
        );
        await forms.unpublish(created.id, admin, meta);
        await forms.archive(created.id, admin, meta);
        await forms.restore(created.id, admin, meta);
        await forms.archive(created.id, admin, meta);
        await forms.purge(created.id, "spec purge", admin, meta);
        await forms.unpurge(created.id, admin, meta);
        await forms.restore(created.id, admin, meta);
        const draft = await forms.revise(created.id, admin, meta);
        const deleted = await forms.hardDelete(draft.id, admin, meta);
        expect(deleted.deleted).toBe(true);
      });
    },
  );

  envIt(
    "archived drafts accept content corrections while purged drafts stay frozen",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId, true);
        const created = await forms.create(
          { key: "employee" },
          undefined,
          admin,
          meta,
        );
        await forms.patch(created.id, tree(), admin, meta);
        await forms.archive(created.id, admin, meta);
        const corrected = await forms.patch(
          created.id,
          tree({ required: true }),
          admin,
          meta,
        );
        expect(corrected.sections[0]?.fields[0]?.overrides).toMatchObject({
          required: true,
        });
        await forms.purge(created.id, "freeze", admin, meta);
        await expectHttpError(
          forms.patch(created.id, tree(), admin, meta),
          409,
          "STUDIO_DEF_STATE_INVALID",
        );
      });
    },
  );

  envIt(
    "rejects a repeated bindingRef at save — one placement per binding",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        const created = await forms.create(
          { key: "employee" },
          undefined,
          admin,
          meta,
        );
        const base = tree();
        const dupe: PatchFormBody = {
          sections: [
            {
              ...base.sections[0]!,
              fields: [
                base.sections[0]!.fields[0]!,
                {
                  ...base.sections[0]!.fields[0]!,
                  key: "first-name-copy",
                  position: 2,
                },
              ],
            },
          ],
        };
        const err = await expectHttpError(
          forms.patch(created.id, dupe, admin, meta),
          422,
          "VALIDATION_FAILED",
        );
        expect(detailCodes(err)).toContain("bad-value-type");
      });
    },
  );

  envIt(
    "revise replays its Idempotency-Key instead of conflicting on the live draft",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        const created = await forms.create(
          { key: "employee" },
          undefined,
          admin,
          meta,
        );
        await forms.patch(created.id, tree(), admin, meta);
        await forms.publish(created.id, admin, meta);
        const key = `revise-${randomUUID()}`;
        const first = await forms.revise(created.id, admin, meta, key);
        const replay = await forms.revise(created.id, admin, meta, key);
        expect(replay.id).toBe(first.id);
        expect(replay.version).toBe(first.version);
      });
    },
  );

  envIt(
    "a revise retry replays even after the source version is archived",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId, true);
        const created = await forms.create(
          { key: "employee" },
          undefined,
          admin,
          meta,
        );
        await forms.patch(created.id, tree(), admin, meta);
        await forms.publish(created.id, admin, meta);
        const key = `revise-${randomUUID()}`;
        const minted = await forms.revise(created.id, admin, meta, key);
        // The minted revision publishes, superseding the source — which is
        // then archived. The keyed retry must still replay the mint.
        await forms.patch(minted.id, tree(), admin, meta);
        await forms.publish(minted.id, admin, meta);
        await forms.archive(created.id, admin, meta);
        const replay = await forms.revise(created.id, admin, meta, key);
        expect(replay.id).toBe(minted.id);
        // Without the key, the same request is a lifecycle error — the
        // replay short-circuit is keyed, not a general relaxation.
        await expectHttpError(
          forms.revise(created.id, admin, meta),
          409,
          "STUDIO_DEF_STATE_INVALID",
        );
      });
    },
  );

  envIt(
    "the purged list view is sysadmin-only",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        await expectHttpError(
          forms.list({ view: "purged", limit: 50 } as never, admin),
          403,
          "PERMISSION_DENIED",
        );
        const sysadmin = actor(tenantId, true);
        const result = await forms.list(
          { view: "purged", limit: 50 } as never,
          sysadmin,
        );
        expect(result.items).toEqual([]);
      });
    },
  );

  envIt(
    "a revoked custom-field axis wins over the frozen published override at resolve time",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        // The admin axis holds only for admin-role callers — the spec actor
        // needs tenant-admin here or the field filters regardless.
        const admin = { ...actor(tenantId), roles: new Set(["tenant-admin"]) };
        const key = `cf_${randomUUID().slice(0, 8).replace(/-/g, "x")}`;
        const atom = await studioRepo.withTx((tx) =>
          studioRepo.insertCustomFieldDefinition(tx, {
            key,
            target: "employee",
            type: "text",
            label: "Spec",
            config: { access: { read: "admin", write: "admin" } },
            active: true,
            schemaVersion: 1,
          }),
        );
        const created = await forms.create(
          { key: "employee" },
          undefined,
          admin,
          meta,
        );
        const withAccess = customTree(key);
        withAccess.sections[0]!.fields[0]!.overrides = {
          access: { read: "admin", write: "admin" },
        };
        await forms.patch(created.id, withAccess, admin, meta);
        await forms.publish(created.id, admin, meta);
        const before = await engine.resolveForm(
          "employee",
          "admin",
          caller(admin),
        );
        expect(
          before.sections
            .flatMap((x) => x.fields)
            .some((f) => f.bindingRef === key),
        ).toBe(true);

        // Revocation: the field def tightens to self-only AFTER publication.
        await studioRepo.withTx((tx) =>
          studioRepo.updateCustomFieldDefinition(tx, atom.id, {
            config: { access: { read: "self", write: "self" } },
          }),
        );
        engine.invalidateDefinition(tenantId, "form", "employee");
        const after = await engine.resolveForm(
          "employee",
          "admin",
          caller(admin),
        );
        // The frozen override (admin) may not widen the now-intrinsic self axis.
        expect(
          after.sections
            .flatMap((x) => x.fields)
            .some((f) => f.bindingRef === key),
        ).toBe(false);
      });
    },
  );
});

describe("P4-T5 /studio/forms permission metadata", () => {
  it("every verb carries the §9.1/§9.3 studio key", () => {
    const expected: Record<string, string[]> = {
      list: ["studio:read"],
      create: ["studio:write"],
      validate: ["studio:write"],
      get: ["studio:read"],
      patch: ["studio:write"],
      revise: ["studio:write"],
      publish: ["studio:publish"],
      unpublish: ["studio:publish"],
      archive: ["studio:archive"],
      restore: ["studio:restore"],
      purge: ["studio:purge"],
      unpurge: ["studio:purge"],
      hardDelete: ["studio:hard-delete"],
    };
    const proto = StudioFormsController.prototype as unknown as Record<
      string,
      object
    >;
    for (const [method, keys] of Object.entries(expected)) {
      expect(
        Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, proto[method]!),
        method,
      ).toEqual(keys);
    }
  });
});
