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
import {
  countPublishedThemeLogoReferences,
  findFileObjectById,
  insertEmployee,
  insertEmployeeDocument,
  insertFileObject,
  insertPermission,
  listAuditLogs,
  type TenantExecutor,
} from "@myofficehrm/db-business";

import { REQUIRED_PERMISSIONS_KEY } from "./shared/auth/decorators.js";
import type { AuthPrincipal } from "./shared/auth/principal.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import { TENANT_EXECUTOR } from "./shared/db/tenant-executor.js";
import { SEED_SYSADMIN_ROLE_KEY } from "./shared/org/org.repository.js";
import {
  StudioEngineService,
  type StudioCaller,
} from "./shared/studio/studio-engine.service.js";
import { StudioRepository } from "./shared/studio/studio.repository.js";
import { EmployeeRepository } from "./shared/employee/employee.repository.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
  TEST_STRANGER_PRINCIPAL_ID,
} from "./shared/testing/principal-fixtures.js";
import { DOCUMENT_ERROR_CODES } from "./hrm/documents/document.errors.js";
import { DocumentService } from "./hrm/documents/document.service.js";
import {
  StudioDashboardsController,
  StudioMenusController,
  StudioThemesController,
} from "./studio/studio-builders.controller.js";
import { StudioDashboardsService } from "./studio/studio-dashboards.service.js";
import { StudioDefinitionsService } from "./studio/studio-definitions.service.js";
import { StudioFormsService } from "./studio/studio-forms.service.js";
import { StudioMenusService } from "./studio/studio-menus.service.js";
import { StudioThemesService } from "./studio/studio-themes.service.js";

const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
if (DB && !process.env.KMS_MASTER_KEY)
  process.env.KMS_MASTER_KEY = "ab".repeat(32);
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

let app: INestApplicationContext;
let context: TenantContext;
let authRepo: AuthRepository;
let menus: StudioMenusService;
let dashboards: StudioDashboardsService;
let themes: StudioThemesService;
let forms: StudioFormsService;
let executor: TenantExecutor;
let definitions: StudioDefinitionsService;
let engine: StudioEngineService;
let repo: StudioRepository;
let documents: DocumentService;
let employeeRepo: EmployeeRepository;
const tenantIds: string[] = [];
const freshTenant = async (): Promise<string> => {
  const id = randomUUID();
  tenantIds.push(id);
  await run(id, () => seedActorPrincipalFixtures(authRepo));
  return id;
};

async function boot() {
  const [{ SharedModule }, { StudioModule }, { HrmModule }] = await Promise.all(
    [
      import("./shared/shared.module.js"),
      import("./studio/studio.module.js"),
      import("./hrm/hrm.module.js"),
    ],
  );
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
    imports: [SharedModule, HrmModule, StudioModule, SpecCryptoModule],
  })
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
function actor(
  tenantId: string,
  sysadmin = false,
  userId: string = TEST_ACTOR_PRINCIPAL_ID,
): AuthPrincipal {
  return {
    userId: userId as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "p4t8@example.invalid",
      displayName: "P4T8",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions: new Set(["studio:read", "studio:write", "studio:publish"]),
    roles: new Set(sysadmin ? [SEED_SYSADMIN_ROLE_KEY] : ["tenant-admin"]),
    scope: { grants: [] },
  };
}
const caller = (principal: AuthPrincipal): StudioCaller => ({
  principal,
  modules: {
    leave: true,
    notifications: true,
    approvals: true,
    attendance: true,
  },
});
function code(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}
function validationDetails(
  error: unknown,
): { code?: string; message?: string; path?: string }[] {
  if (!(error instanceof HttpException)) return [];
  const details = (error.getResponse() as Record<string, unknown>)["details"];
  return Array.isArray(details) ? details : [];
}
function detailCodes(error: unknown): string[] {
  return validationDetails(error).map((d) => d.code ?? "");
}
async function expectHttp(
  promise: Promise<unknown>,
  status: number,
  expected?: string,
) {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  if (expected !== undefined) expect(code(err)).toBe(expected);
  return err as HttpException;
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  app = await boot();
  context = app.get(TenantContext);
  authRepo = app.get(AuthRepository);
  menus = app.get(StudioMenusService);
  dashboards = app.get(StudioDashboardsService);
  themes = app.get(StudioThemesService);
  forms = app.get(StudioFormsService);
  executor = app.get(TENANT_EXECUTOR);
  definitions = app.get(StudioDefinitionsService);
  engine = app.get(StudioEngineService);
  repo = app.get(StudioRepository);
  documents = app.get(DocumentService);
  employeeRepo = app.get(EmployeeRepository);
});
afterAll(async () => {
  if (!DB) return;
  try {
    for (const tenantId of tenantIds)
      await run(tenantId, async () => {
        await employeeRepo.withTx((tx) => employeeRepo.purgeEmployeeData(tx));
        await repo.withTx((tx) => repo.purgeStudioData(tx));
      });
  } finally {
    await app?.close();
  }
});

describe("P4-T8 studio builders", () => {
  envIt(
    "menus round-trip lifecycle, replay creation, and prove the display-only merge",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const logoErr = await expectHttp(
          themes.validateDraft(
            {
              key: "validation-theme",
              scheme: "default",
              modeDefault: "system",
              tokens: { logoFileObjectId: randomUUID() },
            },
            a,
          ),
          422,
          "VALIDATION_FAILED",
        );
        expect(detailCodes(logoErr)).toContain("bad-value-type");

        const idem = randomUUID();
        const created = await menus.create(
          { name: "Main navigation" },
          a,
          idem,
        );
        const replay = await menus.create({ name: "Main navigation" }, a, idem);
        expect(replay.id).toBe(created.id);
        await menus.patch(
          created.id,
          {
            items: [
              {
                key: "dashboard",
                label: "Home base",
                position: 4,
                routeId: "dashboard",
                icon: "LayoutDashboard",
              },
              {
                key: "hr-shortcut",
                label: "HR shortcut",
                position: 1,
                routeId: "leave",
                requiredModule: "leave",
              },
            ],
          },
          a,
        );
        const published = await menus.publish(created.id, a);
        expect(published.status).toBe("published");
        const resolved = await engine.resolveMenu("main-nav", caller(a));
        const workspace = resolved.groups.find((g) => g.key === "workspace");
        const dashboard = workspace?.items.find((i) => i.key === "dashboard");
        expect(dashboard?.label).toBe("Home base");
        expect(dashboard?.routeId).toBe("dashboard");
        expect(
          resolved.groups
            .find((g) => g.key === "configured")
            ?.items.map((i) => i.key),
        ).toContain("hr-shortcut");

        /* Canonical+workspace round trip: checkout copies the published
         * content into the workspace row; the overwrite publish destroys
         * it and bumps the traceability counter in place. */
        const workspaceDetail = await menus.edit(created.id, a);
        expect(workspaceDetail.isWorkspace).toBe(true);
        expect(workspaceDetail.baseVersion).toBe(published.version);
        await menus.patch(
          workspaceDetail.id,
          {
            items: [
              {
                key: "dashboard",
                label: "Home again",
                position: 1,
                routeId: "dashboard",
              },
            ],
          },
          a,
        );
        const overwritten = await menus.publish(workspaceDetail.id, a);
        expect(overwritten.id).toBe(created.id);
        expect(overwritten.status).toBe("published");
        expect(overwritten.version).toBe(published.version + 1);
        const resolvedAgain = await engine.resolveMenu("main-nav", caller(a));
        expect(
          resolvedAgain.groups
            .find((g) => g.key === "workspace")
            ?.items.find((i) => i.key === "dashboard")?.label,
        ).toBe("Home again");

        await menus.unpublish(created.id, a);
        expect((await menus.get(created.id, a)).status).toBe("suspended");
        const fallback = await engine.resolveMenu("main-nav", caller(a));
        expect(fallback.source).toBe("builtin");

        const bad = await menus
          .create({ name: "Main navigation" }, actor(tenantId))
          .catch((e: unknown) => e);
        expect(code(bad)).toBe("STUDIO_MENU_NAME_IN_USE");
      });
    },
  );

  envIt(
    "named multi-menu chains publish tenant-wide, rename live rows, and restore with replacement names",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const main = await menus.create({ name: "Main navigation" }, a);
        expect(main.key).toBe("main-navigation");
        await menus.patch(
          main.id,
          {
            items: [
              {
                key: "dashboard",
                label: "Main home",
                position: 1,
                routeId: "dashboard",
              },
            ],
          },
          a,
        );
        await menus.publish(main.id, a);

        const ops = await menus.create({ name: "Operations" }, a);
        expect(ops.key).toBe("operations");
        await menus.patch(
          ops.id,
          {
            items: [
              {
                key: "dashboard",
                label: "Operations home",
                position: 1,
                routeId: "dashboard",
              },
            ],
          },
          a,
        );
        await menus.publish(ops.id, a);
        /* §7.1 — the cross-artifact publish suspends the incumbent by a
         * pure status flip: content intact, so a later republish is the
         * lightweight rollback. */
        expect((await menus.get(main.id, a)).status).toBe("suspended");
        const resolved = await engine.resolveMenu("main-nav", caller(a));
        expect(
          resolved.groups
            .find((group) => group.key === "workspace")
            ?.items.find((item) => item.key === "dashboard")?.label,
        ).toBe("Operations home");

        /* Workspace identity comes from the canonical row — the copy
         * itself carries no name; rename writes the canonical only. */
        const opsEdit = await menus.edit(ops.id, a);
        expect(opsEdit.name).toBe("Operations");
        await menus.publish(opsEdit.id, a);
        const versionBeforeRename = (await menus.get(ops.id, a)).version;
        const renamed = await menus.rename(
          ops.id,
          { name: "Operations nav" },
          a,
        );
        expect(renamed.name).toBe("Operations nav");
        /* v0.10 — the rename is live immediately on the published
         * artifact but the publish-only counter NEVER moves for
         * metadata. */
        expect(renamed.version).toBe(versionBeforeRename);
        /* One canonical record — the rename has exactly one target, and
         * no frozen snapshots exist anywhere to diverge from it. */
        expect((await menus.get(ops.id, a)).name).toBe("Operations nav");
        await expectHttp(
          menus.create({ name: "Operations nav" }, a),
          409,
          "STUDIO_MENU_NAME_IN_USE",
        );
        const audit = await executor.withTenant(tenantId as TenantId, (tx) =>
          listAuditLogs(tx),
        );
        expect(
          audit.filter(
            (row) =>
              row.action === "studio.menu.renamed" && row.entityId === ops.id,
          ),
        ).toHaveLength(1);

        /* §7.1's uniqueness domain covers every canonical row in EVERY
         * visibility state — an archived artifact still holds its name,
         * so a restore-time collision is structurally impossible and the
         * replacement-name parameter is a voluntary retitle, never a
         * conflict resolution. Creating a colliding menu rejects with the
         * friendly error… */
        const alpha = await menus.create({ name: "Alpha" }, a);
        await menus.archive(alpha.id, a);
        await expectHttp(
          menus.create({ name: "  alpha " }, a),
          409,
          "STUDIO_MENU_NAME_IN_USE",
        );
        /* …and the folded-name unique index is the database backstop:
         * even a direct write cannot put two canonical rows under one
         * folded name. */
        const beta = await menus.create({ name: "Beta" }, a);
        const collided = await repo
          .withTx((tx) =>
            repo.updateMenuDefinition(tx, beta.id, { name: "Alpha" }),
          )
          .catch((e: unknown) => e);
        const collidedCause = (collided as { cause?: { code?: string } }).cause;
        expect(collidedCause?.code).toBe("23505");
        const restored = await menus.restore(alpha.id, a);
        expect(restored.name).toBe("Alpha");
        await menus.archive(alpha.id, a);
        const retitled = await menus.restore(alpha.id, a, "Alpha restored");
        expect(retitled.name).toBe("Alpha restored");

        /* The suspended incumbent republishes as a pure status flip —
         * the rollback path: no version bump, ops suspends in turn. */
        const mainBefore = await menus.get(main.id, a);
        const republished = await menus.publish(main.id, a);
        expect(republished.status).toBe("published");
        expect(republished.version).toBe(mainBefore.version);
        expect((await menus.get(ops.id, a)).status).toBe("suspended");
      });
    },
  );

  envIt(
    "restore with a replacement name retitles the canonical record",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const solo = await menus.create({ name: "Solo" }, a);
        await menus.patch(
          solo.id,
          {
            items: [
              {
                key: "dashboard",
                label: "Solo home",
                position: 1,
                routeId: "dashboard",
              },
            ],
          },
          a,
        );
        await menus.publish(solo.id, a);
        /* unpublish → suspended — offline but intact, archivable. */
        await menus.unpublish(solo.id, a);
        await menus.archive(solo.id, a);

        /* The suspended-then-archived artifact holds "Solo" through
         * every visibility transition — no other artifact can take it,
         * so a plain restore never conflicts. The replacement name is a
         * voluntary retitle landing on the canonical record directly. */
        await expectHttp(
          menus.create({ name: "SOLO" }, a),
          409,
          "STUDIO_MENU_NAME_IN_USE",
        );
        const restored = await menus.restore(solo.id, a, "Solo restored");
        expect(restored.name).toBe("Solo restored");
        expect((await menus.get(solo.id, a)).name).toBe("Solo restored");
        /* The retitle freed "Solo" — a new artifact may now take it. */
        const reuse = await menus.create({ name: "Solo" }, a);
        expect(reuse.name).toBe("Solo");

        /* Rename-then-restore is a COMPOUND operation: a restore-only
         * actor (no studio:write) must not retitle through the restore
         * path — the dedicated rename endpoint requires studio:write, and
         * the same rule applies here. The plain restore (no retitle)
         * remains open to them. */
        const restoreOnly: AuthPrincipal = {
          ...a,
          permissions: new Set(["studio:read", "studio:restore"]),
        };
        await menus.archive(reuse.id, a);
        await expectHttp(
          menus.restore(reuse.id, restoreOnly, "Smuggled rename"),
          403,
          "PERMISSION_DENIED",
        );
        /* The rejected retitle wrote nothing — the artifact keeps its
         * name and stays archived. */
        expect((await menus.get(reuse.id, a)).name).toBe("Solo");
        const plain = await menus.restore(reuse.id, restoreOnly);
        expect(plain.name).toBe("Solo");
        /* A same-name "retitle" is no rename at all — no extra
         * permission needed. */
        await menus.archive(reuse.id, a);
        const unchanged = await menus.restore(reuse.id, restoreOnly, "Solo");
        expect(unchanged.name).toBe("Solo");
      });
    },
  );

  envIt(
    "published menu content is frozen; the overwrite publish bumps version and snapshots the replaced content",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const created = await menus.create({ name: "Main navigation" }, a);
        await menus.patch(
          created.id,
          {
            items: [
              { key: "dashboard", label: "Home base", position: 1 },
              {
                key: "hr-shortcut",
                label: "HR shortcut",
                position: 2,
                routeId: "leave",
                requiredModule: "leave",
              },
            ],
          },
          a,
        );
        const published = await menus.publish(created.id, a);
        expect(published.status).toBe("published");
        /* First publish is lightweight — the version stays at 1. */
        expect(published.version).toBe(1);

        /* Direct content writes against the published canonical reject —
         * the only content write path is workspace → publish overwrite. */
        const directPatch = await menus
          .patch(
            created.id,
            { items: [{ key: "dashboard", label: "X", position: 1 }] },
            a,
          )
          .catch((e: unknown) => e);
        expect(code(directPatch)).toBe("STUDIO_DEF_STATE_INVALID");

        const editing = await menus.edit(created.id, a);
        await menus.patch(
          editing.id,
          {
            items: [
              { key: "dashboard", label: "Renamed home", position: 1 },
              {
                key: "hr-shortcut",
                label: "People shortcut",
                position: 2,
                routeId: "leave",
                requiredModule: "leave",
              },
            ],
          },
          a,
        );
        /* Workspace edits never increment the traceability counter. */
        expect((await menus.get(created.id, a)).version).toBe(1);
        const overwritten = await menus.publish(editing.id, a);
        expect(overwritten.id).toBe(created.id);
        expect(overwritten.version).toBe(2);
        expect(
          (overwritten.items as { key: string; label: string }[]).find(
            (item) => item.key === "dashboard",
          )?.label,
        ).toBe("Renamed home");
        /* The overwrite destroyed the workspace — the artifact is back
         * to its single canonical row. */
        const rows = await repo.withTx((tx) =>
          repo.listMenuDefinitionsByKey(tx, created.key, false),
        );
        expect(rows).toHaveLength(1);

        /* §7.2/§7.6 — the publish audit event carries a JSON snapshot of
         * the REPLACED content; workspace edits logged nothing. */
        const audit = await executor.withTenant(tenantId as TenantId, (tx) =>
          listAuditLogs(tx),
        );
        const publishes = audit.filter(
          (row) =>
            row.action === "studio.def.published" &&
            row.entityId === created.id,
        );
        expect(publishes).toHaveLength(2);
        expect(
          audit.filter((row) => row.action === "studio.def.updated"),
        ).toHaveLength(0);
        const overwritePayload = publishes[1]?.newValues as {
          fromVersion: number;
          toVersion: number;
          snapshot?: { items?: { key: string; label: string }[] };
        };
        expect(overwritePayload.fromVersion).toBe(1);
        expect(overwritePayload.toVersion).toBe(2);
        expect(
          overwritePayload.snapshot?.items?.find(
            (item) => item.key === "dashboard",
          )?.label,
        ).toBe("Home base");
        expect(
          overwritePayload.snapshot?.items?.find(
            (item) => item.key === "hr-shortcut",
          )?.label,
        ).toBe("HR shortcut");

        const resolved = await engine.resolveMenu("main-nav", caller(a));
        expect(
          resolved.groups
            .find((group) => group.key === "workspace")
            ?.items.find((item) => item.key === "dashboard")?.label,
        ).toBe("Renamed home");
        expect(
          resolved.groups
            .find((group) => group.key === "configured")
            ?.items.find((item) => item.key === "hr-shortcut")?.label,
        ).toBe("People shortcut");
      });
    },
  );

  envIt(
    "published PATCH stays draft-only on dashboards, themes, and forms",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const meta = {
          ip: "203.0.113.10",
          userAgent: "studio-builders-spec/1.0",
          requestId: randomUUID(),
        };

        const dashboard = await dashboards.create({ key: "home" }, a);
        await dashboards.publish(dashboard.id, a);
        const dashboardPatch = await dashboards
          .patch(dashboard.id, { widgets: [] }, a)
          .catch((e: unknown) => e);
        expect(code(dashboardPatch)).toBe("STUDIO_DEF_STATE_INVALID");

        const theme = await themes.create(
          {
            key: "published-patch-theme",
            scheme: "default",
            modeDefault: "system",
            tokens: {},
          },
          a,
        );
        await themes.publish(theme.id, a);
        const themePatch = await themes
          .patch(
            theme.id,
            { scheme: "default", modeDefault: "system", tokens: {} },
            a,
          )
          .catch((e: unknown) => e);
        expect(code(themePatch)).toBe("STUDIO_DEF_STATE_INVALID");

        const form = await forms.create(
          { key: "employee" },
          undefined,
          a,
          meta,
        );
        await forms.publish(form.id, a, meta);
        const formPatch = await forms
          .patch(form.id, { sections: [] }, a, meta)
          .catch((e: unknown) => e);
        expect(code(formPatch)).toBe("STUDIO_DEF_STATE_INVALID");
      });
    },
  );

  envIt(
    "suspended canonical content is frozen and a workspace blocks direct canonical writes for everyone",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const created = await menus.create({ name: "Main navigation" }, a);
        await menus.patch(
          created.id,
          { items: [{ key: "dashboard", label: "One", position: 1 }] },
          a,
        );
        await menus.publish(created.id, a);
        await menus.unpublish(created.id, a);
        const suspended = await menus.get(created.id, a);
        expect(suspended.status).toBe("suspended");

        /* Suspended content is frozen verbatim — rollback fidelity —
         * so direct writes reject exactly like published ones. */
        const suspendedPatch = await menus
          .patch(
            created.id,
            { items: [{ key: "dashboard", label: "Two", position: 1 }] },
            a,
          )
          .catch((e: unknown) => e);
        expect(code(suspendedPatch)).toBe("STUDIO_DEF_STATE_INVALID");

        /* While a workspace exists, the direct canonical write rejects
         * for EVERYONE including the lock owner — the workspace is then
         * the artifact's only content write path (§7.5). */
        const editing = await menus.edit(created.id, a);
        const ownerDirect = await menus
          .patch(
            created.id,
            { items: [{ key: "dashboard", label: "Three", position: 1 }] },
            a,
          )
          .catch((e: unknown) => e);
        expect(code(ownerDirect)).toBe("STUDIO_DEF_STATE_INVALID");
        const ownerWorkspace = await menus.patch(
          editing.id,
          { items: [{ key: "dashboard", label: "Three", position: 1 }] },
          a,
        );
        expect(
          (ownerWorkspace.items as { key: string; label: string }[]).find(
            (item) => item.key === "dashboard",
          )?.label,
        ).toBe("Three");
        await menus.cancelEdit(editing.id, a);

        /* The archived-DRAFT carve-out survives: archiving a never-
         * published draft still allows in-place content corrections. */
        const draft = await menus.create({ name: "Scratch" }, a);
        await menus.archive(draft.id, a);
        const archivedDraft = await menus.patch(
          draft.id,
          { items: [{ key: "dashboard", label: "Four", position: 1 }] },
          a,
        );
        expect(archivedDraft.deletedAt).not.toBeNull();
        expect(
          (archivedDraft.items as { key: string; label: string }[]).find(
            (item) => item.key === "dashboard",
          )?.label,
        ).toBe("Four");
      });
    },
  );

  envIt(
    "the workspace lock rejects second-user edits, owner metadata lands live mid-edit, and cancel discards",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const other = actor(tenantId, false, TEST_STRANGER_PRINCIPAL_ID);
        const created = await menus.create({ name: "Main navigation" }, a);
        await menus.patch(
          created.id,
          { items: [{ key: "dashboard", label: "Base", position: 1 }] },
          a,
        );
        await menus.publish(created.id, a);

        /* Checkout — the artifact is now locked to the owner. Projections
         * expose lockedBy/lockedAt on both rows. */
        const editing = await menus.edit(created.id, a);
        expect(editing.lockedBy).toBe(a.userId);
        expect(editing.lockedAt).not.toBeNull();
        const canonicalView = await menus.get(created.id, a);
        expect(canonicalView.lockedBy).toBe(a.userId);

        /* Every modification by a NON-owner rejects 409 with the lock
         * owner in the payload; the owner proceeds. */
        const foreignEdit = await menus
          .edit(created.id, other)
          .catch((e: unknown) => e);
        expect(code(foreignEdit)).toBe("STUDIO_ARTIFACT_LOCKED");
        expect((foreignEdit as HttpException).getStatus()).toBe(409);
        const foreignWrite = await menus
          .patch(
            editing.id,
            { items: [{ key: "dashboard", label: "X", position: 1 }] },
            other,
          )
          .catch((e: unknown) => e);
        expect(code(foreignWrite)).toBe("STUDIO_ARTIFACT_LOCKED");
        await menus.patch(
          editing.id,
          { items: [{ key: "dashboard", label: "Owner edit", position: 1 }] },
          a,
        );

        /* A second checkout by the OWNER is a lifecycle misuse, not a
         * lock conflict — the workspace already exists. */
        const ownerReEdit = await menus
          .edit(created.id, a)
          .catch((e: unknown) => e);
        expect(code(ownerReEdit)).toBe("STUDIO_DEF_STATE_INVALID");

        /* v0.10 — metadata writes are live identity, never session
         * content: the owner's mid-edit rename lands IMMEDIATELY on the
         * canonical record, never increments version, and survives the
         * cancel — it can never stale the owner's own workspace. */
        const versionBefore = (await menus.get(created.id, a)).version;
        await menus.rename(created.id, { name: "Renamed nav" }, a);
        const afterRename = await menus.get(created.id, a);
        expect(afterRename.name).toBe("Renamed nav");
        expect(afterRename.version).toBe(versionBefore);

        /* The owner's publish then SUCCEEDS — the overwrite increments
         * the publish-only counter exactly once. */
        const published = await menus.publish(editing.id, a);
        expect(published.version).toBe(versionBefore + 1);
        expect(published.name).toBe("Renamed nav");
        expect(
          (published.items as { key: string; label: string }[]).find(
            (item) => item.key === "dashboard",
          )?.label,
        ).toBe("Owner edit");

        /* A fresh edit session: cancel destroys the workspace and
         * discards its content edits — but the rename was never session
         * content, so "Renamed nav" survives the cancel. */
        const secondEdit = await menus.edit(created.id, a);
        const cancelled = await menus.cancelEdit(secondEdit.id, a);
        expect(cancelled.id).toBe(created.id);
        expect((await menus.get(created.id, a)).lockedBy).toBeNull();
        expect((await menus.get(created.id, a)).name).toBe("Renamed nav");
        const rows = await repo.withTx((tx) =>
          repo.listMenuDefinitionsByKey(tx, created.key, false),
        );
        expect(rows).toHaveLength(1);
      });
    },
  );

  envIt(
    "STUDIO_EDIT_STALE stays wired as the backstop against an out-of-band canonical move",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const created = await menus.create({ name: "Main navigation" }, a);
        await menus.patch(
          created.id,
          { items: [{ key: "dashboard", label: "Base", position: 1 }] },
          a,
        );
        await menus.publish(created.id, a);
        const editing = await menus.edit(created.id, a);

        /* v0.10 makes staleness unreachable through the API — nothing but
         * publish increments version, and publish destroys the workspace.
         * The check stays as the documented backstop for any future
         * direct-canonical write; plant the move out-of-band via SQL. */
        await repo.withTx((tx) =>
          repo.updateMenuDefinition(tx, created.id, {
            version: editing.baseVersion! + 1,
          }),
        );
        const stalePublish = await menus
          .publish(editing.id, a)
          .catch((e: unknown) => e);
        expect(code(stalePublish)).toBe("STUDIO_EDIT_STALE");
        expect((stalePublish as HttpException).getStatus()).toBe(409);

        /* Re-checkout from the moved canonical converges — cancel,
         * re-checkout, redo is the documented recovery. */
        await menus.cancelEdit(editing.id, a);
        const fresh = await menus.edit(created.id, a);
        expect(fresh.baseVersion).toBe((editing.baseVersion ?? 0) + 1);
        const published = await menus.publish(fresh.id, a);
        expect(published.status).toBe("published");
      });
    },
  );

  envIt(
    "checkout replays under the Idempotency-Key header instead of tripping workspace-open",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const created = await menus.create({ name: "Main navigation" }, a);
        await menus.patch(
          created.id,
          { items: [{ key: "dashboard", label: "Base", position: 1 }] },
          a,
        );
        await menus.publish(created.id, a);

        /* The keyed retry replays the SAME workspace row — no second
         * copy, no 409, exactly one edit-started audit event. */
        const idem = randomUUID();
        const first = await menus.edit(created.id, a, idem);
        const replay = await menus.edit(created.id, a, idem);
        expect(replay.id).toBe(first.id);
        expect(replay.baseVersion).toBe(first.baseVersion);
        /* A KEYLESS re-checkout by the owner is still the lifecycle
         * misuse — idempotency is opt-in via the header. */
        const keyless = await menus
          .edit(created.id, a)
          .catch((e: unknown) => e);
        expect(code(keyless)).toBe("STUDIO_DEF_STATE_INVALID");
        /* A retry under a DIFFERENT key is a new intent — same misuse. */
        const otherKey = await menus
          .edit(created.id, a, randomUUID())
          .catch((e: unknown) => e);
        expect(code(otherKey)).toBe("STUDIO_DEF_STATE_INVALID");
        /* The lock gate runs before replay — a non-owner can never
         * launder a retry into the owner's session. */
        const foreign = await menus
          .edit(
            created.id,
            actor(tenantId, false, TEST_STRANGER_PRINCIPAL_ID),
            idem,
          )
          .catch((e: unknown) => e);
        expect(code(foreign)).toBe("STUDIO_ARTIFACT_LOCKED");

        const audit = await executor.withTenant(tenantId as TenantId, (tx) =>
          listAuditLogs(tx),
        );
        expect(
          audit.filter((row) => row.action === "studio.def.edit-started"),
        ).toHaveLength(1);

        /* List summaries project the canonical name on the workspace
         * row — never the stored NULL. */
        const list = await menus.list({ view: "all", limit: 20 }, a);
        const workspaceRow = list.items.find((row) => row.isWorkspace) as
          { name?: unknown } | undefined;
        expect(workspaceRow).toBeDefined();
        expect(workspaceRow?.name).toBe("Main navigation");
        await menus.cancelEdit(first.id, a);
      });
    },
  );

  envIt(
    "workspace publish escalates to studio:publish while checkout and workspace writes stay studio:write",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const writeOnly: AuthPrincipal = {
          ...a,
          permissions: new Set(["studio:read", "studio:write"]),
        };
        const created = await menus.create({ name: "Main navigation" }, a);
        await menus.publish(created.id, a);

        /* Checkout + workspace writes are ordinary studio:write authoring;
         * the publish escalation gate is the overwrite going live. The
         * service-level permission check lives in the controller guard —
         * here the write-only actor's publish must reject inside the
         * service's own privilege assertion if one exists, and otherwise
         * this test pins the controller metadata below. */
        const editing = await menus.edit(created.id, writeOnly);
        await menus.patch(
          editing.id,
          { items: [{ key: "dashboard", label: "Y", position: 1 }] },
          writeOnly,
        );
        await menus.cancelEdit(editing.id, writeOnly);

        /* Archive/restore stay lifecycle operations on the canonical
         * row — restoring a never-published draft is unremarkable now:
         * no draft slot exists to collide over. */
        const draft = await menus.create({ name: "Scratch" }, a);
        await menus.archive(draft.id, a);
        const restored = await menus.restore(draft.id, a);
        expect(restored.deletedAt).toBeNull();
        expect(restored.status).toBe("draft");
      });
    },
  );

  envIt(
    "menu write validation loudly rejects re-gating a key-matched code item",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const created = await menus.create({ name: "Main navigation" }, a);
        const err = await expectHttp(
          menus.patch(
            created.id,
            {
              items: [
                {
                  key: "dashboard",
                  label: "X",
                  position: 1,
                  routeId: "dashboard",
                  requiredPermission: "employee:read",
                },
              ],
            },
            a,
          ),
          422,
          "VALIDATION_FAILED",
        );
        expect(detailCodes(err)).toContain("bad-value-type");
      });
    },
  );

  envIt(
    "menu display-only overrides may omit code-owned routes and gates",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        await repo.withTx(async (tx) => {
          await insertPermission(tx, tenantId, { key: "employee:read" });
          await insertPermission(tx, tenantId, { key: "team:read" });
        });
        const created = await menus.create({ name: "Main navigation" }, a);
        await menus.patch(
          created.id,
          {
            items: [
              { key: "employee", label: "People Directory", position: 1 },
              { key: "team", label: "Team Directory", position: 2 },
              { key: "payroll", label: "Payroll Center", position: 3 },
            ],
          },
          a,
        );
        await menus.publish(created.id, a);
        const menuReader = {
          ...a,
          permissions: new Set([
            ...a.permissions,
            "employee:read",
            "team:read",
          ]),
        };
        const resolved = await engine.resolveMenu(
          "main-nav",
          caller(menuReader),
        );
        const employee = resolved.groups
          .find((group) => group.key === "hr")
          ?.items.find((item) => item.key === "people")
          ?.children?.find((item) => item.key === "employee");
        expect(employee?.label).toBe("People Directory");
        expect(employee?.routeId).toBe("employees");
        expect(employee?.requiredPermission).toBe("employee:read");
        const team = resolved.groups
          .find((group) => group.key === "time-leave")
          ?.items.find((item) => item.key === "team");
        expect(team?.label).toBe("Team Directory");
        expect(team?.routeId).toBe("team");
        expect(team?.requiredPermission).toBe("team:read");
        expect(team?.requiredModule).toBe("leave");
        const payroll = resolved.groups
          .find((group) => group.key === "payroll")
          ?.items.find((item) => item.key === "payroll");
        expect(payroll?.label).toBe("Payroll Center");
        expect(payroll?.routeId).toBeUndefined();
      });
    },
  );

  envIt(
    "menu leaf validation rejects children below the builtin employee leaf at save and publish",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        await repo.withTx((tx) =>
          insertPermission(tx, tenantId, { key: "employee:read" }),
        );
        const expectLeafError = (error: unknown) => {
          const detail = validationDetails(error).find(
            (entry) => entry.code === "menu-depth",
          );
          expect(detail).toBeDefined();
          expect(detail?.message).toContain('Menu item "employee-edit"');
          expect(detail?.message).toContain('label "Employee edit"');
          expect(detail?.message).toContain(
            "items at that level are pages/destinations and cannot have children",
          );
        };
        const items = [
          { key: "employee", label: "Employees", position: 1 },
          {
            key: "employee-edit",
            label: "Employee edit",
            position: 1,
            parentKey: "employee",
            routeId: "employees",
          },
        ];
        const created = await menus.create({ name: "Main navigation" }, a);
        const saveErr = await expectHttp(
          menus.patch(created.id, { items }, a),
          422,
          "VALIDATION_FAILED",
        );
        expectLeafError(saveErr);

        /* Publish revalidates stored content too. Seed the same legacy-shaped
         * rows directly so a pre-fix draft cannot slip through the second
         * write gate merely because its original save predated the rule. */
        await repo.withTx(async (tx) => {
          const parent = await repo.insertMenuItem(tx, {
            menuDefinitionId: created.id,
            key: "employee",
            label: "Employees",
            icon: null,
            position: 1,
            parentItemId: null,
            routeId: "employees",
            badge: null,
            requiredPermission: "employee:read",
            requiredModule: null,
            schemaVersion: 1,
            createdBy: a.userId,
          });
          await repo.insertMenuItem(tx, {
            menuDefinitionId: created.id,
            key: "employee-edit",
            label: "Employee edit",
            icon: null,
            position: 1,
            parentItemId: parent.id,
            routeId: "employees",
            badge: null,
            requiredPermission: null,
            requiredModule: null,
            schemaVersion: 1,
            createdBy: a.userId,
          });
        });
        const publishErr = await expectHttp(
          menus.publish(created.id, a),
          422,
          "VALIDATION_FAILED",
        );
        expectLeafError(publishErr);
      });
    },
  );

  envIt(
    "menu routeless tenant roots act as group headers and empty routeless roots do not render",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const created = await menus.create({ name: "Main navigation" }, a);

        /* A tenant CHILD without a route is still rejected — only
         * top-level items may be routeless group headers. */
        const childErr = await expectHttp(
          menus.patch(
            created.id,
            {
              items: [
                { key: "quick-links", label: "Quick Links", position: 1 },
                {
                  key: "ql-child",
                  label: "Child",
                  position: 1,
                  parentKey: "quick-links",
                },
              ],
            },
            a,
          ),
          422,
          "VALIDATION_FAILED",
        );
        expect(detailCodes(childErr)).toContain("bad-value-type");

        /* Routeless root + routed children saves, publishes, and
         * resolves — the header carries its children. A second routeless
         * root with NO children drops out of the resolved nav entirely
         * (empty chrome). */
        await menus.patch(
          created.id,
          {
            items: [
              { key: "quick-links", label: "Quick Links", position: 1 },
              { key: "empty-group", label: "Empty", position: 2 },
              {
                key: "ql-dashboard",
                label: "Dashboard",
                position: 1,
                parentKey: "quick-links",
                routeId: "dashboard",
              },
              {
                key: "ql-leave",
                label: "Leave Request",
                position: 2,
                parentKey: "quick-links",
                routeId: "leave",
              },
            ],
          },
          a,
        );
        await menus.publish(created.id, a);
        const resolved = await engine.resolveMenu("main-nav", caller(a));
        const configured = resolved.groups.find((g) => g.key === "configured");
        const quickLinks = configured?.items.find(
          (i) => i.key === "quick-links",
        );
        expect(quickLinks).toBeDefined();
        expect(quickLinks?.routeId).toBeUndefined();
        expect(quickLinks?.children.map((c) => c.key)).toEqual([
          "ql-dashboard",
          "ql-leave",
        ]);
        expect(configured?.items.some((i) => i.key === "empty-group")).toBe(
          false,
        );
      });
    },
  );

  envIt(
    "menu leaf validation keeps depth-1 parenting valid and resolves the child",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        await repo.withTx((tx) =>
          insertPermission(tx, tenantId, { key: "employee:read" }),
        );
        const created = await menus.create({ name: "Main navigation" }, a);
        await menus.patch(
          created.id,
          {
            items: [
              { key: "people", label: "People", position: 1 },
              {
                key: "employee-directory",
                label: "Employee directory",
                position: 2,
                parentKey: "people",
                routeId: "employees",
              },
            ],
          },
          a,
        );
        const published = await menus.publish(created.id, a);
        expect(published.status).toBe("published");

        const menuReader = {
          ...a,
          permissions: new Set([...a.permissions, "employee:read"]),
        };
        const resolved = await engine.resolveMenu(
          "main-nav",
          caller(menuReader),
        );
        const people = resolved.groups
          .find((group) => group.key === "hr")
          ?.items.find((item) => item.key === "people");
        const child = people?.children.find(
          (item) => item.key === "employee-directory",
        );
        expect(child).toBeDefined();
        expect(child?.routeId).toBe("employees");
        expect(child?.path).toBe("/employees");
        expect(child?.children).toEqual([]);
      });
    },
  );

  envIt(
    "menu leaf validation keeps unrelated edits saving and publishing cleanly",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const created = await menus.create({ name: "Main navigation" }, a);
        await menus.patch(
          created.id,
          {
            items: [
              { key: "dashboard", label: "Home base", position: 1 },
              {
                key: "leave-shortcut",
                label: "Leave shortcut",
                position: 2,
                routeId: "leave",
                requiredModule: "leave",
              },
            ],
          },
          a,
        );
        const published = await menus.publish(created.id, a);
        expect(published.status).toBe("published");
        const resolved = await engine.resolveMenu("main-nav", caller(a));
        expect(
          resolved.groups
            .find((group) => group.key === "workspace")
            ?.items.find((item) => item.key === "dashboard")?.label,
        ).toBe("Home base");
        expect(
          resolved.groups
            .find((group) => group.key === "configured")
            ?.items.map((item) => item.key),
        ).toContain("leave-shortcut");
      });
    },
  );

  envIt(
    "menu import normalizes builtin overrides so imported drafts can publish",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        await repo.withTx((tx) =>
          insertPermission(tx, tenantId, { key: "employee:read" }),
        );
        const importMenu = (items: unknown[]) =>
          definitions.import(
            {
              mode: "apply",
              bundle: {
                formatVersion: 1,
                exportedAt: new Date().toISOString(),
                tenantId: randomUUID(),
                defs: [
                  {
                    kind: "menu",
                    key: "main-nav",
                    name: "Main navigation",
                    version: 1,
                    schemaVersion: 1,
                    content: { items },
                  },
                ],
              },
            },
            a,
            {
              ip: "203.0.113.10",
              userAgent: "studio-builders-spec/1.0",
              requestId: randomUUID(),
            },
          );

        const report = await importMenu([
          { key: "employee", label: "Imported People", position: 1 },
          { key: "payroll", label: "Imported Payroll", position: 2 },
        ]);
        expect(report.defs[0]?.errors).toEqual([]);
        expect(report.defs[0]?.applied).toBe(true);
        const versions = await repo.withTx((tx) =>
          repo.listMenuDefinitionsByKey(tx, "main-nav", false),
        );
        const draft = versions.find((row) => row.status === "draft");
        if (draft === undefined)
          throw new Error("import did not create a draft");
        const rows = await repo.withTx((tx) =>
          repo.listMenuItems(tx, draft.id),
        );
        const employee = rows.find((item) => item.key === "employee");
        expect(employee?.routeId).toBe("employees");
        expect(employee?.requiredPermission).toBe("employee:read");
        const payroll = rows.find((item) => item.key === "payroll");
        expect(payroll?.routeId).toBeNull();
        const published = await menus.publish(draft.id, a);
        expect(published.status).toBe("published");

        const conflict = await importMenu([
          {
            key: "employee",
            label: "Imported People",
            position: 1,
            requiredPermission: null,
          },
        ]);
        expect(conflict.defs[0]?.applied).toBe(false);
        expect(
          conflict.defs[0]?.errors.some(
            (item) =>
              item.path.endsWith(".requiredPermission") &&
              item.code === "bad-value-type",
          ),
        ).toBe(true);
      });
    },
  );

  envIt(
    "menu-bearing bundles require studio:read — the write key alone cannot oracle menu content, even on a dry run",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const writeOnlyNoRead: AuthPrincipal = {
          ...a,
          permissions: new Set(["studio:write"]),
        };
        await repo.withTx((tx) =>
          insertPermission(tx, tenantId, { key: "employee:read" }),
        );
        const menuBundle = (mode: "dry-run" | "apply") => ({
          mode,
          bundle: {
            formatVersion: 1,
            exportedAt: new Date().toISOString(),
            tenantId: randomUUID(),
            defs: [
              {
                kind: "menu",
                key: "oracle-nav",
                name: "Oracle nav",
                version: 1,
                schemaVersion: 1,
                content: {
                  items: [{ key: "employee", label: "People", position: 1 }],
                },
              },
            ],
          },
        });
        const meta = {
          ip: "203.0.113.10",
          userAgent: "studio-builders-spec/1.0",
          requestId: randomUUID(),
        };

        /* Dry-run discloses as much as apply — the conflict echo carries
         * the full read projection and the report discloses lifecycle
         * state — so both modes refuse the read-less writer up front. */
        await expectHttp(
          definitions.import(menuBundle("dry-run"), writeOnlyNoRead, meta),
          403,
          "PERMISSION_DENIED",
        );
        await expectHttp(
          definitions.import(menuBundle("apply"), writeOnlyNoRead, meta),
          403,
          "PERMISSION_DENIED",
        );

        /* Nothing landed from the denied apply. */
        const rows = await repo.withTx((tx) =>
          repo.listMenuDefinitionsByKey(tx, "oracle-nav", true),
        );
        expect(rows).toEqual([]);

        /* The gate is menu-scoped: the same read-less writer is NOT
         * permission-denied on a menu-less bundle (per-def validation
         * errors are fine — the permission oracle is what must close). */
        const formOnly = await definitions
          .import(
            {
              mode: "dry-run",
              bundle: {
                formatVersion: 1,
                exportedAt: new Date().toISOString(),
                tenantId: randomUUID(),
                defs: [
                  {
                    kind: "form",
                    key: "probe-form",
                    version: 1,
                    schemaVersion: 1,
                    content: {},
                  },
                ],
              },
            },
            writeOnlyNoRead,
            meta,
          )
          .catch((e: unknown) => e);
        expect(code(formOnly)).not.toBe("PERMISSION_DENIED");

        /* The read-bearing writer passes the gate. */
        const report = await definitions.import(menuBundle("dry-run"), a, meta);
        expect(report.defs[0]?.errors).toEqual([]);
      });
    },
  );

  envIt(
    "dashboards round-trip lifecycle and enforce registry, propSchema, and grid bounds",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const createIdem = randomUUID();
        const created = await dashboards.create({ key: "home" }, a, createIdem);
        const createReplay = await dashboards.create(
          { key: "home" },
          a,
          createIdem,
        );
        expect(createReplay.id).toBe(created.id);
        await dashboards.patch(
          created.id,
          {
            widgets: [
              {
                key: "stats",
                componentId: "employee-stats",
                position: { x: 0, y: 0, w: 4, h: 2 },
                dataConfig: {},
              },
            ],
          },
          a,
        );
        await dashboards.publish(created.id, a);
        const revised = await dashboards.revise(created.id, a, randomUUID());
        await dashboards.publish(revised.id, a);
        await dashboards.unpublish(revised.id, a);
        expect((await engine.resolveDashboard("home", caller(a))).source).toBe(
          "builtin",
        );

        for (const [widget, expected] of [
          [
            {
              key: "bad",
              componentId: "not-a-widget",
              position: { x: 0, y: 0, w: 1, h: 1 },
            },
            "unknown-component",
          ],
          [
            {
              key: "bad",
              componentId: "employee-stats",
              position: { x: 11, y: 0, w: 2, h: 1 },
            },
            "bad-value-type",
          ],
          [
            {
              key: "bad",
              componentId: "employee-stats",
              position: { x: 0, y: 0, w: 1, h: 1 },
              dataConfig: { sql: "select 1" },
            },
            "bad-value-type",
          ],
        ] as const) {
          const err = await expectHttp(
            dashboards.validateDraft({ key: "home", widgets: [widget] }, a),
            422,
            "VALIDATION_FAILED",
          );
          expect(detailCodes(err)).toContain(expected);
        }
      });
    },
  );

  envIt(
    "themes coexist as a named library, supersede only the same key, and apply the active selection",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const first = await themes.create(
          {
            key: "brand-a",
            scheme: "default",
            modeDefault: "system",
            tokens: { radius: "10px" },
          },
          a,
          randomUUID(),
        );
        const second = await themes.create(
          { key: "brand-b", scheme: "teal", modeDefault: "light", tokens: {} },
          a,
          randomUUID(),
        );
        await themes.publish(first.id, a);
        await themes.publish(second.id, a);
        expect((await themes.get(first.id, a)).status).toBe("published");
        expect((await themes.get(second.id, a)).status).toBe("published");

        const reviseIdem = randomUUID();
        const revision = await themes.revise(first.id, a, reviseIdem);
        const revisionReplay = await themes.revise(first.id, a, reviseIdem);
        expect(revisionReplay.id).toBe(revision.id);
        const revisionConflict = await themes
          .revise(second.id, a, reviseIdem)
          .catch((e: unknown) => e);
        expect(code(revisionConflict)).toBe("STUDIO_IDEMPOTENCY_CONFLICT");
        await themes.publish(revision.id, a);
        expect((await themes.get(first.id, a)).status).toBe("superseded");
        expect((await themes.get(second.id, a)).status).toBe("published");

        const draft = await themes.create(
          {
            key: "draft-theme",
            scheme: "default",
            modeDefault: "system",
            tokens: {},
          },
          a,
        );
        await expectHttp(
          themes.apply(draft.id, a),
          422,
          "STUDIO_THEME_NOT_PUBLISHED",
        );
        const applied = await themes.apply(revision.id, a);
        expect(applied.activeTheme).toBe("brand-a");
        const resolved = await engine.resolveTheme(caller(a));
        expect(resolved.source).toBe("definition");
        expect(resolved.key).toBe("brand-a");
        expect(resolved.tokens["radius"]).toBe("10px");

        await repo.withTx((tx) =>
          repo.upsertTenantSetting(tx, "studio.activeTheme", "missing-theme"),
        );
        engine.invalidateSetting(tenantId, "studio.activeTheme");
        const dangling = await engine.resolveTheme(caller(a));
        expect(dangling.source).toBe("builtin");
        expect(dangling.unresolved).toBe(true);
        expect(dangling.reason).toBe("dangling-setting");
      });
    },
  );

  envIt(
    "theme validation distinguishes unknown and non-permitted tokens; idempotency conflicts on changed mints",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        for (const [token, expected] of [
          ["primary", "token-not-permitted"],
          ["accent-foreground", "token-not-permitted"],
          ["not-a-token", "token-unknown"],
        ] as const) {
          const err = await expectHttp(
            themes.validateDraft(
              {
                key: "validation-theme",
                scheme: "default",
                modeDefault: "system",
                tokens: { [token]: "1px" },
              },
              a,
            ),
            422,
            "VALIDATION_FAILED",
          );
          expect(detailCodes(err)).toContain(expected);
        }
        const logoFile = await repo.withTx((tx) =>
          insertFileObject(tx, tenantId, {
            storageKey: randomUUID(),
            bucket: "spec",
            originalName: "logo.png",
            mimeDeclared: "image/png",
            mimeDetected: "image/png",
            sizeBytes: 128,
            status: "clean",
            uploadedBy: a.userId,
          }),
        );
        await expect(
          themes.validateDraft(
            {
              key: "validation-theme",
              scheme: "default",
              modeDefault: "system",
              tokens: { logoFileObjectId: logoFile.id },
            },
            a,
          ),
        ).resolves.toEqual({ valid: true });
        for (const file of [
          await repo.withTx((tx) =>
            insertFileObject(tx, tenantId, {
              storageKey: randomUUID(),
              bucket: "spec",
              originalName: "foreign.png",
              mimeDeclared: "image/png",
              mimeDetected: "image/png",
              sizeBytes: 128,
              status: "clean",
              uploadedBy: TEST_STRANGER_PRINCIPAL_ID,
            }),
          ),
          await repo.withTx((tx) =>
            insertFileObject(tx, tenantId, {
              storageKey: randomUUID(),
              bucket: "spec",
              originalName: "logo.pdf",
              mimeDeclared: "application/pdf",
              mimeDetected: "application/pdf",
              sizeBytes: 128,
              status: "clean",
              uploadedBy: a.userId,
            }),
          ),
        ]) {
          const err = await expectHttp(
            themes.validateDraft(
              {
                key: "validation-theme",
                scheme: "default",
                modeDefault: "system",
                tokens: { logoFileObjectId: file.id },
              },
              a,
            ),
            422,
            "VALIDATION_FAILED",
          );
          expect(detailCodes(err)).toContain("bad-value-type");
        }
        const missingLogo = await expectHttp(
          themes.validateDraft(
            {
              key: "validation-theme",
              scheme: "default",
              modeDefault: "system",
              tokens: { logoFileObjectId: randomUUID() },
            },
            a,
          ),
          422,
          "VALIDATION_FAILED",
        );
        expect(detailCodes(missingLogo)).toContain("bad-value-type");

        const idem = randomUUID();
        await themes.create(
          {
            key: "idem-theme",
            scheme: "default",
            modeDefault: "system",
            tokens: {},
          },
          a,
          idem,
        );
        const replay = await themes.create(
          {
            key: "idem-theme",
            scheme: "default",
            modeDefault: "system",
            tokens: {},
          },
          a,
          idem,
        );
        expect(replay.key).toBe("idem-theme");
        const conflict = await themes
          .create(
            {
              key: "idem-theme",
              scheme: "teal",
              modeDefault: "system",
              tokens: {},
            },
            a,
            idem,
          )
          .catch((e: unknown) => e);
        expect(code(conflict)).toBe("STUDIO_IDEMPOTENCY_CONFLICT");
      });
    },
  );
  envIt(
    "theme logo handoff revalidates existence without requiring publisher ownership",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const alice = actor(tenantId);
        const bob = actor(tenantId, false, TEST_STRANGER_PRINCIPAL_ID);
        const logo = await repo.withTx((tx) =>
          insertFileObject(tx, tenantId, {
            storageKey: randomUUID(),
            bucket: "spec",
            originalName: "logo.png",
            mimeDeclared: "image/png",
            mimeDetected: "image/png",
            sizeBytes: 128,
            status: "clean",
            uploadedBy: alice.userId,
          }),
        );
        const created = await themes.create(
          {
            key: "handoff-theme",
            scheme: "default",
            modeDefault: "system",
            tokens: { logoFileObjectId: logo.id },
          },
          alice,
        );
        await themes.patch(
          created.id,
          {
            scheme: "default",
            modeDefault: "system",
            tokens: { logoFileObjectId: logo.id },
          },
          bob,
        );
        const published = await themes.publish(created.id, bob);
        expect(published.status).toBe("published");
        const logoReferences = await repo.withTx((tx) =>
          countPublishedThemeLogoReferences(tx, logo.id),
        );
        expect(logoReferences).toBe(1);
      });
    },
  );

  envIt(
    "document hard delete refuses a file still used as a published theme logo",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const uploader = actor(tenantId);
        const employee = await repo.withTx((tx) =>
          insertEmployee(tx, tenantId, {
            employeeNumber: `EMP-${randomUUID().slice(0, 8)}`,
            firstName: "Theme",
            lastName: "Logo",
            status: "active",
            createdBy: uploader.userId,
          }),
        );
        const logo = await repo.withTx((tx) =>
          insertFileObject(tx, tenantId, {
            storageKey: randomUUID(),
            bucket: "spec",
            originalName: "logo.png",
            mimeDeclared: "image/png",
            mimeDetected: "image/png",
            sizeBytes: 128,
            status: "clean",
            uploadedBy: uploader.userId,
          }),
        );
        const document = await repo.withTx((tx) =>
          insertEmployeeDocument(tx, tenantId, {
            employeeId: employee.id,
            fileObjectId: logo.id,
            documentType: "other",
            createdBy: uploader.userId,
          }),
        );
        const created = await themes.create(
          {
            key: "document-logo-theme",
            scheme: "default",
            modeDefault: "system",
            tokens: { logoFileObjectId: logo.id },
          },
          uploader,
        );
        await themes.patch(
          created.id,
          {
            scheme: "default",
            modeDefault: "system",
            tokens: { logoFileObjectId: logo.id.toUpperCase() },
          },
          uploader,
        );
        await themes.publish(created.id, uploader);
        const uppercaseReferences = await repo.withTx((tx) =>
          countPublishedThemeLogoReferences(tx, logo.id),
        );
        expect(uppercaseReferences).toBe(1);

        const documentAdmin = {
          ...uploader,
          permissions: new Set([
            ...uploader.permissions,
            "employee:read",
            "documents:read",
            "documents:write",
            "documents:archive",
            "documents:restore",
            "documents:purge",
            "documents:hard-delete",
          ]),
        };
        await expectHttp(
          documents.hardDelete(document.id, documentAdmin, {
            ip: "203.0.113.10",
            userAgent: "studio-builders-spec/1.0",
            requestId: randomUUID(),
          }),
          409,
          DOCUMENT_ERROR_CODES.DOCUMENT_REFERENCED,
        );
        const fileStillThere = await repo.withTx(
          async (tx) => (await findFileObjectById(tx, logo.id)) !== undefined,
        );
        expect(fileStillThere).toBe(true);
      });
    },
  );

  envIt(
    "theme publication and document hard deletion serialize on the logo file row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const uploader = actor(tenantId);
        const employee = await repo.withTx((tx) =>
          insertEmployee(tx, tenantId, {
            employeeNumber: `EMP-${randomUUID().slice(0, 8)}`,
            firstName: "Race",
            lastName: "Logo",
            status: "active",
            createdBy: uploader.userId,
          }),
        );
        const logo = await repo.withTx((tx) =>
          insertFileObject(tx, tenantId, {
            storageKey: randomUUID(),
            bucket: "spec",
            originalName: "logo.png",
            mimeDeclared: "image/png",
            mimeDetected: "image/png",
            sizeBytes: 128,
            status: "clean",
            uploadedBy: uploader.userId,
          }),
        );
        const document = await repo.withTx((tx) =>
          insertEmployeeDocument(tx, tenantId, {
            employeeId: employee.id,
            fileObjectId: logo.id,
            documentType: "other",
            createdBy: uploader.userId,
          }),
        );
        const created = await themes.create(
          {
            key: "race-logo-theme",
            scheme: "default",
            modeDefault: "system",
            tokens: { logoFileObjectId: logo.id },
          },
          uploader,
        );
        const documentAdmin = {
          ...uploader,
          permissions: new Set([
            ...uploader.permissions,
            "employee:read",
            "documents:read",
            "documents:write",
            "documents:archive",
            "documents:restore",
            "documents:purge",
            "documents:hard-delete",
          ]),
        };
        const meta = {
          ip: "203.0.113.10",
          userAgent: "studio-builders-spec/1.0",
          requestId: randomUUID(),
        };
        const originalFind = repo.findFileObjectById;
        let signalLock = () => {};
        let releaseLock = () => {};
        const lockEntered = new Promise<void>((resolve) => {
          signalLock = resolve;
        });
        const lockGate = new Promise<void>((resolve) => {
          releaseLock = resolve;
        });
        repo.findFileObjectById = (async (
          tx: Parameters<StudioRepository["findFileObjectById"]>[0],
          id: string,
          forUpdate = false,
        ) => {
          const row = await originalFind.call(repo, tx, id, forUpdate);
          if (forUpdate && id === logo.id) {
            signalLock();
            await lockGate;
          }
          return row;
        }) as StudioRepository["findFileObjectById"];
        try {
          const publishPromise = themes.publish(created.id, uploader);
          await lockEntered;
          const deletePromise = documents.hardDelete(
            document.id,
            documentAdmin,
            meta,
          );
          await new Promise((resolve) => setTimeout(resolve, 50));
          releaseLock();
          const [publishResult, deleteResult] = await Promise.allSettled([
            publishPromise,
            deletePromise,
          ]);
          expect(publishResult.status).toBe("fulfilled");
          expect(deleteResult.status).toBe("rejected");
          expect(
            deleteResult.status === "rejected"
              ? code(deleteResult.reason)
              : undefined,
          ).toBe(DOCUMENT_ERROR_CODES.DOCUMENT_REFERENCED);
          const fileStillThere = await repo.withTx(
            async (tx) => (await findFileObjectById(tx, logo.id)) !== undefined,
          );
          expect(fileStillThere).toBe(true);
        } finally {
          repo.findFileObjectById = originalFind;
          releaseLock();
        }
      });
    },
  );

  envIt(
    "composite lifecycle visibility freezes purged rows and follows archive→purge gates",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const created = await menus.create({ name: "Main navigation" }, a);
        const earlyPurge = await menus
          .purge(created.id, a, "too early")
          .catch((e: unknown) => e);
        expect(code(earlyPurge)).toBe("STUDIO_DEF_STATE_INVALID");

        await menus.archive(created.id, a);
        const archivedPatch = await menus.patch(created.id, { items: [] }, a);
        expect(archivedPatch.deletedAt).not.toBeNull();
        const archivedPublish = await menus
          .publish(created.id, a)
          .catch((e: unknown) => e);
        expect(code(archivedPublish)).toBe("STUDIO_DEF_STATE_INVALID");

        await menus.purge(created.id, a, "retention test");
        const purgedPatch = await menus
          .patch(created.id, { items: [] }, a)
          .catch((e: unknown) => e);
        expect(code(purgedPatch)).toBe("STUDIO_DEF_STATE_INVALID");
        const adminAll = await menus.list({ view: "all", limit: 100 }, a);
        expect(adminAll.items.some((row) => row.id === created.id)).toBe(false);
        const sysadmin = actor(tenantId, true);
        const sysadminAll = await menus.list(
          { view: "all", limit: 100 },
          sysadmin,
        );
        expect(sysadminAll.items.some((row) => row.id === created.id)).toBe(
          true,
        );
        const deniedUnpurge = await menus
          .unpurge(created.id, a)
          .catch((e: unknown) => e);
        expect((deniedUnpurge as HttpException).getStatus()).toBe(403);
        await menus.unpurge(created.id, sysadmin);
        const afterUnpurge = await menus.get(created.id, a);
        expect(afterUnpurge.purgedAt).toBeNull();
        expect(afterUnpurge.deletedAt).not.toBeNull();
        /* §10 posture: hard delete has no visibility-state precondition —
         * an archived draft is exactly what the erasure path consumes. */
        const archivedDelete = await menus
          .hardDelete(created.id, a)
          .catch((e: unknown) => e);
        expect(archivedDelete).toEqual({ deleted: true, id: created.id });
      });
    },
  );
});

describe("P4-T8 builder permission metadata", () => {
  it("every verb on all three controllers carries the required studio permission", () => {
    const shared: Record<string, string[]> = {
      list: ["studio:read"],
      create: ["studio:write"],
      validate: ["studio:write"],
      get: ["studio:read"],
      patch: ["studio:write"],
      publish: ["studio:publish"],
      unpublish: ["studio:publish"],
      archive: ["studio:archive"],
      restore: ["studio:restore"],
      purge: ["studio:purge"],
      unpurge: ["studio:purge"],
      hardDelete: ["studio:hard-delete"],
    };
    /* Menus run the canonical+workspace verb set (edit/cancel-edit
     * checkout + rename); dashboards/themes stay on legacy revise. */
    const expectedByController: [object, Record<string, string[]>][] = [
      [
        StudioMenusController,
        {
          ...shared,
          edit: ["studio:write"],
          cancelEdit: ["studio:write"],
          rename: ["studio:write"],
        },
      ],
      [StudioDashboardsController, { ...shared, revise: ["studio:write"] }],
      [StudioThemesController, { ...shared, revise: ["studio:write"] }],
    ];
    for (const [controller, expected] of expectedByController) {
      const proto = (controller as { prototype: unknown }).prototype as Record<
        string,
        object
      >;
      for (const [method, keys] of Object.entries(expected)) {
        expect(
          Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, proto[method]!),
          `${(controller as { name: string }).name}.${method}`,
        ).toEqual(keys);
      }
    }
    const proto = StudioThemesController.prototype as unknown as Record<
      string,
      object
    >;
    expect(
      Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, proto["apply"]!),
    ).toEqual(["studio:publish"]);
  });
});
