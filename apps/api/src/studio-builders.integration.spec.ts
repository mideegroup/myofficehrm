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
import { TenantContext } from "./shared/tenancy/tenant-context.js";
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
  !!process.env.BUSINESS_DATABASE_URL && !!process.env.CATALOG_DATABASE_URL;
if (DB && !process.env.KMS_MASTER_KEY)
  process.env.KMS_MASTER_KEY = "ab".repeat(32);
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

let app: INestApplicationContext;
let context: TenantContext;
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
const freshTenant = () => {
  const id = randomUUID();
  tenantIds.push(id);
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
  return context.run({ tenantId: tenantId as TenantId, source: "job" }, fn);
}
function actor(tenantId: string, sysadmin = false): AuthPrincipal {
  return {
    userId: randomUUID() as UserId,
    sessionId: randomUUID() as SessionId,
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
  process.env.AUTH_TOTP_ENCRYPTION_KEY ??= "ab".repeat(32);
  app = await boot();
  context = app.get(TenantContext);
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
      const tenantId = freshTenant();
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

        const reviseIdem = randomUUID();
        const revised = await menus.revise(created.id, a, reviseIdem);
        const revisedReplay = await menus.revise(created.id, a, reviseIdem);
        expect(revisedReplay.id).toBe(revised.id);
        await menus.publish(revised.id, a);
        const first = await menus.get(created.id, a);
        expect(first.status).toBe("superseded");
        await menus.unpublish(revised.id, a);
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
      const tenantId = freshTenant();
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
        expect((await menus.get(main.id, a)).status).toBe("superseded");
        const resolved = await engine.resolveMenu("main-nav", caller(a));
        expect(
          resolved.groups
            .find((group) => group.key === "workspace")
            ?.items.find((item) => item.key === "dashboard")?.label,
        ).toBe("Operations home");

        const opsV2 = await menus.revise(ops.id, a);
        expect(opsV2.name).toBe("Operations");
        await menus.publish(opsV2.id, a);
        const renamed = await menus.rename(
          opsV2.id,
          { name: "Operations nav" },
          a,
        );
        expect(renamed.name).toBe("Operations nav");
        /* v1 is now a superseded historical snapshot and keeps the frozen
         * chain label; only live published/draft rows take the rename. */
        expect((await menus.get(ops.id, a)).name).toBe("Operations");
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
              row.action === "studio.menu.renamed" && row.entityId === opsV2.id,
          ),
        ).toHaveLength(1);

        const alpha = await menus.create({ name: "Alpha" }, a);
        await menus.archive(alpha.id, a);
        const beta = await menus.create({ name: "Beta" }, a);
        await repo.withTx((tx) =>
          repo.updateMenuDefinition(tx, beta.id, { name: "Alpha" }),
        );
        await expectHttp(
          menus.restore(alpha.id, a),
          409,
          "STUDIO_MENU_NAME_IN_USE",
        );
        const restored = await menus.restore(alpha.id, a, "Alpha restored");
        expect(restored.name).toBe("Alpha restored");
        expect((await menus.get(beta.id, a)).name).toBe("Alpha");

        /* Revising a STALE superseded row (ops v1, frozen under the
         * pre-rename label) must mint the draft under the chain's current
         * head name — copying the source snapshot would silently revert
         * the rename and corrupt name ownership. */
        const opsV3 = await menus.revise(ops.id, a);
        expect(opsV3.name).toBe("Operations nav");
        expect(opsV3.status).toBe("draft");
      });
    },
  );

  envIt(
    "restore with a replacement name retitles a superseded chain head",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = freshTenant();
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
        /* unpublish → the chain head is a superseded row in NORMAL
         * operation, no hard-delete contortions needed. */
        await menus.unpublish(solo.id, a);
        await menus.archive(solo.id, a);

        const other = await menus.create({ name: "Other" }, a);
        await repo.withTx((tx) =>
          repo.updateMenuDefinition(tx, other.id, { name: "Solo" }),
        );
        await expectHttp(
          menus.restore(solo.id, a),
          409,
          "STUDIO_MENU_NAME_IN_USE",
        );
        const restored = await menus.restore(solo.id, a, "Solo restored");
        /* The restored row IS the chain head; if the rename skipped it the
         * chain would keep holding "Solo" and re-collide immediately. */
        expect(restored.name).toBe("Solo restored");
        expect((await menus.get(solo.id, a)).name).toBe("Solo restored");
      });
    },
  );

  envIt(
    "published menus accept in-place content PATCHes without minting a version",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = freshTenant();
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

        const patched = await menus.patch(
          created.id,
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
        /* In-place: same row, same lifecycle stamp, no new draft or
         * superseded row — only items[] is rewritten. */
        expect(patched.id).toBe(created.id);
        expect(patched.status).toBe("published");
        expect(patched.version).toBe(published.version);
        const rows = (patched.items as { key: string; label: string }[]).map(
          (item) => item.key,
        );
        expect(rows).toEqual(["dashboard", "hr-shortcut"]);
        expect(
          (patched.items as { key: string; label: string }[]).find(
            (item) => item.key === "dashboard",
          )?.label,
        ).toBe("Renamed home");
        const chain = await repo.withTx((tx) =>
          repo.listMenuDefinitionsByKey(tx, created.key, false),
        );
        expect(chain).toHaveLength(1);

        const audit = await executor.withTenant(tenantId as TenantId, (tx) =>
          listAuditLogs(tx),
        );
        const updates = audit.filter(
          (row) =>
            row.action === "studio.def.updated" && row.entityId === created.id,
        );
        expect(updates).toHaveLength(2);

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
      const tenantId = freshTenant();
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
    "superseded and archived menus still reject content PATCHes",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const created = await menus.create({ name: "Main navigation" }, a);
        await menus.patch(
          created.id,
          { items: [{ key: "dashboard", label: "One", position: 1 }] },
          a,
        );
        await menus.publish(created.id, a);
        const revised = await menus.revise(created.id, a);
        await menus.publish(revised.id, a);
        const superseded = await menus.get(created.id, a);
        expect(superseded.status).toBe("superseded");

        const supersededPatch = await menus
          .patch(
            created.id,
            { items: [{ key: "dashboard", label: "Two", position: 1 }] },
            a,
          )
          .catch((e: unknown) => e);
        expect(code(supersededPatch)).toBe("STUDIO_DEF_STATE_INVALID");

        await menus.archive(created.id, a);
        const archivedSuperseded = await menus
          .patch(
            created.id,
            { items: [{ key: "dashboard", label: "Three", position: 1 }] },
            a,
          )
          .catch((e: unknown) => e);
        expect(code(archivedSuperseded)).toBe("STUDIO_DEF_STATE_INVALID");

        /* The status-based gate keeps the archived-DRAFT carve-out intact:
         * archiving a live draft still allows content corrections. */
        const draft = await menus.revise(revised.id, a);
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
    "an archived or purged draft does not block revise",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const created = await menus.create({ name: "Main navigation" }, a);
        await menus.publish(created.id, a);

        /* Archived draft: visibility stamps leave `status: "draft"` in
         * place, so findDraft must filter them out or revise wedges on
         * a row that can never be published. */
        const archivedDraft = await menus.revise(created.id, a);
        await menus.archive(archivedDraft.id, a);
        const afterArchived = await menus.revise(created.id, a);
        expect(afterArchived.version).toBe(3);
        expect(afterArchived.status).toBe("draft");

        /* Purged draft: same invisibility at the next visibility tier. */
        await menus.archive(afterArchived.id, a);
        await menus.purge(afterArchived.id, a, "stale draft");
        const afterPurged = await menus.revise(created.id, a);
        expect(afterPurged.version).toBe(4);
        expect(afterPurged.status).toBe("draft");
      });
    },
  );

  envIt(
    "published menu PATCH escalates to studio:publish; restoring a dead draft conflicts",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = freshTenant();
      await run(tenantId, async () => {
        const a = actor(tenantId);
        const writeOnly: AuthPrincipal = {
          ...a,
          permissions: new Set(["studio:read", "studio:write"]),
        };
        const created = await menus.create({ name: "Main navigation" }, a);
        await menus.publish(created.id, a);

        /* studio:write alone cannot edit the live menu — the published
         * PATCH is a publish-equivalent write. */
        const denied = await menus
          .patch(
            created.id,
            { items: [{ key: "dashboard", label: "X", position: 1 }] },
            writeOnly,
          )
          .catch((e: unknown) => e);
        expect((denied as HttpException).getStatus()).toBe(403);
        await menus.patch(
          created.id,
          { items: [{ key: "dashboard", label: "Y", position: 1 }] },
          a,
        );

        /* Archive a draft, mint a live successor — restoring the dead
         * draft then re-enters the occupied draft slot: a lifecycle
         * conflict, never an untranslated 500. */
        const deadDraft = await menus.revise(created.id, a);
        await menus.archive(deadDraft.id, a);
        await menus.revise(created.id, a);
        const restored = await menus
          .restore(deadDraft.id, a)
          .catch((e: unknown) => e);
        expect(code(restored)).toBe("STUDIO_DEF_STATE_INVALID");
      });
    },
  );

  envIt(
    "menu write validation loudly rejects re-gating a key-matched code item",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = freshTenant();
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
      const tenantId = freshTenant();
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
      const tenantId = freshTenant();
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
      const tenantId = freshTenant();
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
      const tenantId = freshTenant();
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
      const tenantId = freshTenant();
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
      const tenantId = freshTenant();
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
    "dashboards round-trip lifecycle and enforce registry, propSchema, and grid bounds",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = freshTenant();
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
      const tenantId = freshTenant();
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
      const tenantId = freshTenant();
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
              uploadedBy: randomUUID(),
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
      const tenantId = freshTenant();
      await run(tenantId, async () => {
        const alice = actor(tenantId);
        const bob = actor(tenantId);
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
      const tenantId = freshTenant();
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
      const tenantId = freshTenant();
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
      const tenantId = freshTenant();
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
    for (const controller of [
      StudioMenusController,
      StudioDashboardsController,
      StudioThemesController,
    ]) {
      const proto = controller.prototype as unknown as Record<string, object>;
      for (const [method, keys] of Object.entries(expected)) {
        expect(
          Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, proto[method]!),
          `${controller.name}.${method}`,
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
