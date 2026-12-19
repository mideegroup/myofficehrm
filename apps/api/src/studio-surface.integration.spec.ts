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
import type { AuthPrincipal } from "./shared/auth/principal.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import { SEED_SYSADMIN_ROLE_KEY } from "./shared/org/org.repository.js";
import { StudioEngineService } from "./shared/studio/studio-engine.service.js";
import { StudioRepository } from "./shared/studio/studio.repository.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
} from "./shared/testing/principal-fixtures.js";
import { StudioDefinitionsController } from "./studio/studio-definitions.controller.js";
import { StudioDefinitionsService } from "./studio/studio-definitions.service.js";
import type { PatchFormBody } from "./studio/studio-forms.dto.js";
import { StudioFormsService } from "./studio/studio-forms.service.js";
import { StudioLayoutService } from "./studio/studio-layout.service.js";
import { StudioSurfaceController } from "./studio/studio-surface.controller.js";

const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

let app: INestApplicationContext;
let context: TenantContext;
let authRepo: AuthRepository;
let forms: StudioFormsService;
let definitions: StudioDefinitionsService;
let layout: StudioLayoutService;
let engine: StudioEngineService;
let studioRepo: StudioRepository;
let surfaceController: StudioSurfaceController;
let definitionsController: StudioDefinitionsController;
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

function actor(tenantId: string): AuthPrincipal {
  return {
    userId: TEST_ACTOR_PRINCIPAL_ID as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "p4t7@example.invalid",
      displayName: "P4T7 Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions: new Set(["studio:read", "studio:write", "studio:publish"]),
    roles: new Set([SEED_SYSADMIN_ROLE_KEY]),
    scope: { grants: [] },
  };
}

const meta = {
  ip: "203.0.113.46",
  userAgent: "p4t7-spec",
  requestId: randomUUID(),
};
const request = {
  headers: {},
  ip: "203.0.113.46",
  get: () => undefined,
} as never;

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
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

async function seedPublishedLibrary(tenantId: string, admin: AuthPrincipal) {
  await studioRepo.withTx(async (tx) => {
    await txInsertFixtures(tx, admin.userId);
  });
  const created = await forms.create(
    { key: "employee" },
    undefined,
    admin,
    meta,
  );
  await forms.patch(created.id, customTree("fav_colour"), admin, meta);
  await forms.publish(created.id, admin, meta);
}

async function txInsertFixtures(
  tx: Parameters<Parameters<StudioRepository["withTx"]>[0]>[0],
  userId: string,
) {
  const now = new Date();
  await studioRepo.insertCustomFieldDefinition(tx, {
    key: "fav_colour",
    target: "employee",
    type: "text",
    label: "Favourite colour",
    config: {},
    active: true,
    schemaVersion: 1,
    createdBy: userId,
  });
  const menu = await studioRepo.insertMenuDefinition(tx, {
    key: "main-nav",
    name: "Main navigation",
    version: 1,
    status: "published",
    schemaVersion: 1,
    publishedAt: now,
    publishedBy: userId,
    createdBy: userId,
  });
  await studioRepo.insertMenuItem(tx, {
    menuDefinitionId: menu.id,
    key: "home",
    label: "Home",
    icon: "LayoutDashboard",
    position: 1,
    parentItemId: null,
    routeId: "dashboard",
    requiredPermission: null,
    requiredModule: null,
    schemaVersion: 1,
    createdBy: userId,
  });
  const dashboard = await studioRepo.insertDashboardDefinition(tx, {
    key: "home",
    version: 1,
    status: "published",
    schemaVersion: 1,
    publishedAt: now,
    publishedBy: userId,
    createdBy: userId,
  });
  await studioRepo.insertDashboardWidget(tx, {
    dashboardDefinitionId: dashboard.id,
    key: "stats",
    componentId: "employee-stats",
    position: { x: 0, y: 0, w: 4, h: 2 },
    title: "Stats",
    dataConfig: {},
    requiredPermission: null,
    requiredModule: null,
    schemaVersion: 1,
    createdBy: userId,
  });
  const theme = await studioRepo.insertThemeDefinition(tx, {
    key: "acme",
    version: 1,
    status: "published",
    schemaVersion: 1,
    scheme: "default",
    modeDefault: "system",
    publishedAt: now,
    publishedBy: userId,
    createdBy: userId,
  });
  await studioRepo.insertThemeToken(tx, {
    themeDefinitionId: theme.id,
    token: "radius",
    value: "8px",
    schemaVersion: 1,
    createdBy: userId,
  });
  /* Publishing alone never activates a theme — resolution reads the
   * tenant setting, so fixtures that assert tenant tokens must write it
   * (mirroring what studio.themes.apply does on the admin surface). */
  await studioRepo.upsertTenantSetting(tx, "studio.activeTheme", "acme");
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "cd".repeat(32);
  app = await boot();
  context = app.get(TenantContext);
  authRepo = app.get(AuthRepository);
  forms = app.get(StudioFormsService);
  definitions = app.get(StudioDefinitionsService);
  layout = app.get(StudioLayoutService);
  engine = app.get(StudioEngineService);
  studioRepo = app.get(StudioRepository);
  surfaceController = app.get(StudioSurfaceController);
  definitionsController = app.get(StudioDefinitionsController);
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

describe("P4-T7 studio admin surface", () => {
  it("mounts the §10.1/§10.2 permission matrix on every new verb", () => {
    const surface = StudioSurfaceController.prototype as unknown as Record<
      string,
      object
    >;
    for (const method of ["registry", "getLayout"]) {
      expect(
        Reflect.getMetadata(
          REQUIRED_PERMISSIONS_KEY,
          surface[method] as object,
        ),
      ).toEqual(["studio:read"]);
    }
    /* The five resolve routes are authenticated-only (the §9.1 amendment):
     * every employee's chrome + host forms consume them, so they carry NO
     * permission metadata — the global guard still requires a session, and
     * the engine's per-caller born-filtering is the content protection. */
    for (const method of [
      "resolveForm",
      "resolveMenu",
      "resolveDashboard",
      "resolveTheme",
      "resolveLayout",
    ]) {
      expect(
        Reflect.getMetadata(
          REQUIRED_PERMISSIONS_KEY,
          surface[method] as object,
        ),
      ).toBeUndefined();
    }
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        surface["putLayout"] as object,
      ),
    ).toEqual(["studio:write"]);
    const defs = StudioDefinitionsController.prototype as unknown as Record<
      string,
      object
    >;
    expect(
      Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, defs["export"] as object),
    ).toEqual(["studio:read"]);
    expect(
      Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, defs["import"] as object),
    ).toEqual(["studio:write"]);
  });

  envIt(
    "registry is code-projected, resolve queries are closed, and layout selection round-trips",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        const palette = surfaceController.registry(request) as {
          data: Record<string, unknown>;
        };
        expect(Array.isArray(palette.data["widgets"])).toBe(true);
        expect(palette.data["formTargets"]).toEqual(["employee"]);
        expect(palette.data["layouts"]).toContain("left-sidebar");

        await expect(
          Promise.resolve().then(() =>
            surfaceController.resolveForm(
              admin,
              { target: "employee", surface: "bogus" },
              request,
            ),
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: "VALIDATION_FAILED" }),
        });
        await expect(
          Promise.resolve().then(() =>
            surfaceController.resolveDashboard(
              admin,
              { key: "bogus" },
              request,
            ),
          ),
        ).rejects.toMatchObject({
          response: expect.objectContaining({ code: "VALIDATION_FAILED" }),
        });
        await expect(
          surfaceController.putLayout(admin, { layout: "bogus" }, request),
        ).rejects.toMatchObject({
          response: expect.objectContaining({
            details: expect.arrayContaining([
              expect.objectContaining({ code: "layout-unknown" }),
            ]),
          }),
        });

        expect((await layout.get(admin)).source).toBe("builtin");
        const written = await layout.put("compact-sidebar", admin, meta);
        expect(written).toMatchObject({
          source: "definition",
          layout: "compact-sidebar",
        });
        expect((await layout.get(admin)).layout).toBe("compact-sidebar");
        expect((await engine.resolveLayout({ principal: admin })).layout).toBe(
          "compact-sidebar",
        );
      });
    },
  );

  envIt(
    "resolve routes serve a permissionless member born-filtered descriptors (the ungated-route protection)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        await seedPublishedLibrary(tenantId, admin);
        /* The §9.1 amendment's security posture: resolve routes are
         * authenticated-only, so the ENGINE's per-caller filtering is the
         * only protection. A member holding no permissions at all must
         * still resolve — ungated content present, gated content absent. */
        const member: AuthPrincipal = {
          ...actor(tenantId),
          permissions: new Set(),
          roles: new Set(),
        };
        const menu = await surfaceController.resolveMenu(member, request);
        const keys = (
          menu as unknown as {
            data: {
              groups: {
                items: { key: string; children?: { key: string }[] }[];
              }[];
            };
          }
        ).data.groups.flatMap((group) =>
          group.items.flatMap((item) => [
            item.key,
            ...(item.children ?? []).map((child) => child.key),
          ]),
        );
        // The ungated tenant item resolves for the member…
        expect(keys).toContain("home");
        // …as do ungated builtin entries…
        expect(keys).toContain("dashboard");
        // …while every permission-gated builtin item is born-absent.
        for (const gated of [
          "employee",
          "team",
          "admin-leave",
          "studio",
          "maintenance",
          "security",
        ]) {
          expect(keys).not.toContain(gated);
        }
        const adminMenu = await surfaceController.resolveMenu(admin, request);
        const adminKeys = (
          adminMenu as unknown as {
            data: { groups: { items: { key: string }[] }[] };
          }
        ).data.groups.flatMap((group) => group.items.map((item) => item.key));
        // Per-caller differentiation proof: the member lacks `studio`
        // (asserted absent above) while the studio:read admin receives it.
        expect(adminKeys).toContain("studio");

        const dashboard = await surfaceController.resolveDashboard(
          member,
          {},
          request,
        );
        expect(
          (dashboard as unknown as { data: { widgets: unknown[] } }).data
            .widgets.length,
        ).toBeGreaterThan(0);
        const theme = await surfaceController.resolveTheme(member, request);
        expect(
          (theme as unknown as { data: { tokens: Record<string, string> } })
            .data.tokens["radius"],
        ).toBe("8px");
        const layoutRow = await surfaceController.resolveLayout(
          member,
          request,
        );
        expect(
          (layoutRow as unknown as { data: { layout: string } }).data.layout,
        ).toBe("left-sidebar");

        // Form resolution filters by access axis, not by the route: the
        // admin-axis custom field is absent for the member, present for
        // the admin. Canonical placement (§2.3/§7.3) materializes unbound
        // builtins for BOTH callers, so the member form is never empty —
        // the per-caller differentiation is the custom field's presence.
        const memberForm = (await surfaceController.resolveForm(
          member,
          { target: "employee", surface: "admin" },
          request,
        )) as unknown as {
          data: { sections: { fields: { key: string }[] }[] };
        };
        const memberKeys = memberForm.data.sections
          .flatMap((section) => section.fields)
          .map((field) => field.key);
        expect(memberKeys).not.toContain("custom-field");
        const adminForm = (await surfaceController.resolveForm(
          admin,
          { target: "employee", surface: "admin" },
          request,
        )) as unknown as {
          data: { sections: { fields: { key: string }[] }[] };
        };
        const adminFormKeys = adminForm.data.sections
          .flatMap((section) => section.fields)
          .map((field) => field.key);
        expect(adminFormKeys).toContain("custom-field");
        // The member's set is a strict subset of the admin's — axis
        // filtering removes, never adds.
        expect(adminFormKeys.length).toBeGreaterThan(memberKeys.length);
        for (const key of memberKeys) expect(adminFormKeys).toContain(key);
      });
    },
  );

  envIt(
    "export → dry-run → apply round-trips across two tenants; apply is keyed and drafts-only",
    { timeout: TEST_TIMEOUT },
    async () => {
      const sourceTenant = await freshTenant();
      const targetTenant = await freshTenant();
      const sourceAdmin = actor(sourceTenant);
      const targetAdmin = actor(targetTenant);

      await run(sourceTenant, () =>
        seedPublishedLibrary(sourceTenant, sourceAdmin),
      );
      const bundle = await run(sourceTenant, () =>
        definitions.export(
          ["field", "form", "menu", "dashboard", "theme"],
          sourceAdmin,
          meta,
        ),
      );
      expect(bundle.formatVersion).toBe(1);
      expect(bundle.tenantId).toBe(sourceTenant);
      expect(bundle.defs.map((def) => def["kind"])).toEqual([
        "field",
        "form",
        "menu",
        "dashboard",
        "theme",
      ]);
      for (const def of bundle.defs) {
        expect(JSON.stringify(def["content"])).not.toContain(sourceTenant);
        expect(JSON.stringify(def["content"])).not.toMatch(
          /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
        );
      }

      await run(targetTenant, async () => {
        const now = new Date();
        await studioRepo.withTx(async (tx) => {
          await studioRepo.insertFormDefinition(tx, {
            key: "employee",
            version: 1,
            status: "published",
            schemaVersion: 1,
            publishedAt: now,
            publishedBy: targetAdmin.userId,
            createdBy: targetAdmin.userId,
          });
        });

        const dry = await definitions.import(
          { bundle, mode: "dry-run" },
          targetAdmin,
          meta,
        );
        expect(dry.defs).toHaveLength(5);
        expect(dry.defs.every((def) => def.errors.length === 0)).toBe(true);
        expect(dry.defs.every((def) => def.applied === false)).toBe(true);
        expect(dry.defs.find((def) => def.kind === "form")?.action).toBe(
          "create-draft",
        );

        await studioRepo.withTx(async (tx) => {
          expect(
            await studioRepo.findCustomFieldDefinitionByKey(
              tx,
              "employee",
              "fav_colour",
            ),
          ).toBeUndefined();
          expect(
            (await studioRepo.listFormDefinitionsByKey(tx, "employee")).filter(
              (row) => row.status === "draft",
            ),
          ).toHaveLength(0);
        });

        const key = `import-${randomUUID()}`;
        const applied = await definitions.import(
          { bundle, mode: "apply" },
          targetAdmin,
          meta,
          key,
        );
        expect(applied.defs.every((def) => def.errors.length === 0)).toBe(true);
        expect(applied.defs.every((def) => def.applied)).toBe(true);
        const formReport = applied.defs.find((def) => def.kind === "form");
        expect(formReport).toMatchObject({
          action: "create-draft",
          version: 2,
        });

        await studioRepo.withTx(async (tx) => {
          const formsForKey = await studioRepo.listFormDefinitionsByKey(
            tx,
            "employee",
          );
          expect(formsForKey.find((row) => row.version === 1)?.status).toBe(
            "published",
          );
          const draft = formsForKey.find((row) => row.status === "draft");
          expect(draft?.version).toBe(2);
          expect(
            await studioRepo.findCustomFieldDefinitionByKey(
              tx,
              "employee",
              "fav_colour",
            ),
          ).toMatchObject({ key: "fav_colour", active: true });
          expect(
            (await studioRepo.listMenuDefinitionsByKey(tx, "main-nav")).find(
              (row) => row.status === "draft",
            )?.version,
          ).toBe(1);
          expect(
            (await studioRepo.listDashboardDefinitionsByKey(tx, "home")).find(
              (row) => row.status === "draft",
            )?.version,
          ).toBe(1);
          expect(
            (await studioRepo.listThemeDefinitionsByKey(tx, "acme")).find(
              (row) => row.status === "draft",
            )?.version,
          ).toBe(1);
        });

        const replay = await definitions.import(
          { bundle, mode: "apply" },
          targetAdmin,
          meta,
          key,
        );
        expect(replay).toEqual(applied);
        const foreign = {
          ...bundle,
          exportedAt: new Date().toISOString(),
        };
        const conflict = await definitions
          .import({ bundle: foreign, mode: "apply" }, targetAdmin, meta, key)
          .catch((error: unknown) => error);
        expect(errorCode(conflict)).toBe("STUDIO_IDEMPOTENCY_CONFLICT");
      });
    },
  );

  envIt(
    "import replacement is lifecycle-safe, in-place, and grammar-equivalent",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        const validBundle = {
          formatVersion: 1,
          exportedAt: new Date().toISOString(),
          tenantId,
          defs: [
            {
              kind: "field",
              key: "fav_colour",
              version: 1,
              schemaVersion: 1,
              content: {
                target: "employee",
                type: "text",
                label: "Favourite colour",
                helpText: null,
                fieldGroup: null,
                config: {},
                active: true,
              },
            },
            {
              kind: "form",
              key: "employee",
              version: 1,
              schemaVersion: 1,
              content: customTree("fav_colour"),
            },
            {
              kind: "menu",
              key: "main-nav",
              name: "Main navigation",
              version: 1,
              schemaVersion: 1,
              content: {
                items: [
                  {
                    key: "home",
                    label: "Home",
                    icon: "LayoutDashboard",
                    position: 1,
                    parentKey: null,
                    routeId: "dashboard",
                    requiredPermission: null,
                    requiredModule: null,
                  },
                  {
                    key: "leave-shortcut",
                    label: "Leave",
                    icon: null,
                    position: 2,
                    parentKey: "home",
                    routeId: "leave",
                    requiredPermission: null,
                    requiredModule: "leave",
                  },
                ],
              },
            },
            {
              kind: "dashboard",
              key: "home",
              version: 1,
              schemaVersion: 1,
              content: {
                widgets: [
                  "me",
                  "profile",
                  "documents",
                  "directory",
                  "team",
                  "leave",
                  "attendance",
                  "schedule",
                  "approvals",
                  "payslips",
                  "notifications",
                  "ask",
                ].map((module, index) => ({
                  key: `w${index}`,
                  componentId: "employee-stats",
                  position: { x: 0, y: index, w: 1, h: 1 },
                  requiredModule: module,
                })),
              },
            },
            {
              kind: "theme",
              key: "acme",
              version: 1,
              schemaVersion: 1,
              content: {
                scheme: "default",
                modeDefault: "system",
                tokens: { radius: "8px" },
              },
            },
          ],
        };

        /* Positive matrix: every registered ESS module passes on widgets, a
         * nested menu item validates, and the whole bundle round-trips. */
        const dry = await definitions.import(
          { bundle: validBundle, mode: "dry-run" },
          admin,
          meta,
        );
        expect(
          dry.defs.every((def) => def.errors.length === 0),
          JSON.stringify(dry.defs.flatMap((def) => def.errors)),
        ).toBe(true);

        const first = await definitions.import(
          { bundle: validBundle, mode: "apply" },
          admin,
          meta,
          `life-${randomUUID()}`,
        );
        expect(first.defs.every((def) => def.applied)).toBe(true);

        let menuDraftId = "";
        let formDraftId = "";
        await studioRepo.withTx(async (tx) => {
          const menuDraft = (
            await studioRepo.listMenuDefinitionsByKey(tx, "main-nav")
          ).find((row) => row.status === "draft");
          menuDraftId = menuDraft!.id;
          const items = await studioRepo.listMenuItems(tx, menuDraftId);
          const home = items.find((item) => item.key === "home")!;
          const leave = items.find((item) => item.key === "leave-shortcut")!;
          /* The self-referencing FK proof: the child's parentItemId is the
           * parent's actual row id, not a dangling minted uuid. */
          expect(leave.parentItemId).toBe(home.id);
          formDraftId = (
            await studioRepo.listFormDefinitionsByKey(tx, "employee")
          ).find((row) => row.status === "draft")!.id;
        });

        /* Live-draft replacement is IN PLACE: same row id, same version, no
         * physical delete+recreate, children swapped inside the parent. */
        const modified = JSON.parse(JSON.stringify(validBundle)) as Record<
          string,
          unknown
        >;
        const menuDef = (
          modified["defs"] as Array<Record<string, unknown>>
        ).find((def) => def["kind"] === "menu")!;
        (
          (menuDef["content"] as Record<string, unknown>)["items"] as Array<
            Record<string, unknown>
          >
        )[0]!["label"] = "Home updated";
        const second = await definitions.import(
          { bundle: modified, mode: "apply" },
          admin,
          meta,
          `life-${randomUUID()}`,
        );
        expect(second.defs.find((def) => def.kind === "menu")?.action).toBe(
          "replace-draft",
        );
        /* applied-or-converged: the field atom is an exact-match merge no-op
         * on re-import (nothing written, honestly reported as not-applied);
         * every composite def must have applied. */
        expect(
          second.defs.every(
            (def) =>
              def.applied || (def.kind === "field" && def.errors.length === 0),
          ),
        ).toBe(true);
        expect(
          second.defs
            .filter((def) => def.kind !== "field")
            .every((def) => def.applied),
        ).toBe(true);
        await studioRepo.withTx(async (tx) => {
          const rows = await studioRepo.listMenuDefinitionsByKey(
            tx,
            "main-nav",
          );
          expect(rows.filter((row) => row.status === "draft")).toHaveLength(1);
          const draft = rows.find((row) => row.status === "draft")!;
          expect(draft.id).toBe(menuDraftId);
          expect(draft.version).toBe(1);
          expect(draft.deletedAt).toBeNull();
          const items = await studioRepo.listMenuItems(tx, draft.id);
          expect(items.find((item) => item.key === "home")?.label).toBe(
            "Home updated",
          );
        });

        /* Archived drafts remain editable (spec 03 §10 — visibility is
         * orthogonal): replacement still lands in place and does NOT restore
         * the row. */
        await forms.archive(formDraftId, admin, meta);
        const third = await definitions.import(
          { bundle: modified, mode: "apply" },
          admin,
          meta,
          `life-${randomUUID()}`,
        );
        expect(third.defs.find((def) => def.kind === "form")?.applied).toBe(
          true,
        );
        await studioRepo.withTx(async (tx) => {
          const draft = (
            await studioRepo.listFormDefinitionsByKey(tx, "employee")
          ).find((row) => row.status === "draft")!;
          expect(draft.id).toBe(formDraftId);
          expect(draft.deletedAt).not.toBeNull();
        });

        /* Purged drafts are FROZEN: the def reports a per-def lifecycle
         * error, the row is never physically deleted, no replacement mints,
         * and the rest of the bundle still applies. */
        await forms.purge(formDraftId, "spec purge", admin, meta);
        const fourth = await definitions.import(
          { bundle: modified, mode: "apply" },
          admin,
          meta,
          `life-${randomUUID()}`,
        );
        const frozenForm = fourth.defs.find((def) => def.kind === "form")!;
        expect(frozenForm.applied).toBe(false);
        expect(frozenForm.errors.map((error) => error.code)).toContain(
          "lifecycle-frozen",
        );
        expect(fourth.defs.find((def) => def.kind === "menu")?.applied).toBe(
          true,
        );
        await studioRepo.withTx(async (tx) => {
          const rows = await studioRepo.listFormDefinitionsByKey(
            tx,
            "employee",
          );
          expect(rows.filter((row) => row.status === "draft")).toHaveLength(1);
          const draft = rows.find((row) => row.status === "draft")!;
          expect(draft.id).toBe(formDraftId);
          expect(draft.purgedAt).not.toBeNull();
        });

        /* The same frozen guard across menu, dashboard, and theme. */
        await studioRepo.withTx(async (tx) => {
          await studioRepo.updateMenuDefinition(tx, menuDraftId, {
            purgedAt: new Date(),
          });
          const dashboard = (
            await studioRepo.listDashboardDefinitionsByKey(tx, "home")
          ).find((row) => row.status === "draft")!;
          await studioRepo.updateDashboardDefinition(tx, dashboard.id, {
            purgedAt: new Date(),
          });
          const theme = (
            await studioRepo.listThemeDefinitionsByKey(tx, "acme")
          ).find((row) => row.status === "draft")!;
          await studioRepo.updateThemeDefinition(tx, theme.id, {
            purgedAt: new Date(),
          });
        });
        const fifth = await definitions.import(
          { bundle: modified, mode: "apply" },
          admin,
          meta,
          `life-${randomUUID()}`,
        );
        for (const kind of ["menu", "dashboard", "theme"]) {
          const report = fifth.defs.find((def) => def.kind === kind)!;
          expect(report.applied).toBe(false);
          expect(report.errors.map((error) => error.code)).toContain(
            "lifecycle-frozen",
          );
        }
        await studioRepo.withTx(async (tx) => {
          const menuRows = await studioRepo.listMenuDefinitionsByKey(
            tx,
            "main-nav",
          );
          expect(menuRows.filter((row) => row.status === "draft")).toHaveLength(
            1,
          );
          const dashRows = await studioRepo.listDashboardDefinitionsByKey(
            tx,
            "home",
          );
          expect(dashRows.filter((row) => row.status === "draft")).toHaveLength(
            1,
          );
          const themeRows = await studioRepo.listThemeDefinitionsByKey(
            tx,
            "acme",
          );
          expect(
            themeRows.filter((row) => row.status === "draft"),
          ).toHaveLength(1);
        });

        /* Grammar-equivalence negatives — per-def 422 detail, never a
         * transaction-level failure: the import RETURNS normally, which is
         * itself the proof that an invalid fieldGroup no longer escapes as a
         * database-constraint 500. */
        const invalid = await definitions.import(
          {
            bundle: {
              formatVersion: 1,
              exportedAt: new Date().toISOString(),
              tenantId,
              defs: [
                {
                  kind: "form",
                  key: "employees",
                  version: 1,
                  schemaVersion: 1,
                  content: customTree("fav_colour"),
                },
                {
                  kind: "menu",
                  key: "side-nav",
                  version: 1,
                  schemaVersion: 1,
                  content: { items: [] },
                },
                {
                  kind: "dashboard",
                  key: "overview",
                  version: 1,
                  schemaVersion: 1,
                  content: { widgets: [] },
                },
                {
                  kind: "field",
                  key: "bad_label",
                  version: 1,
                  schemaVersion: 1,
                  content: {
                    target: "employee",
                    type: "text",
                    label: "x".repeat(201),
                    config: {},
                    active: true,
                  },
                },
                {
                  kind: "field",
                  key: "bad_group",
                  version: 1,
                  schemaVersion: 1,
                  content: {
                    target: "employee",
                    type: "text",
                    label: "Ok",
                    fieldGroup: "secret",
                    config: {},
                    active: true,
                  },
                },
                {
                  kind: "field",
                  key: "bad_help",
                  version: 1,
                  schemaVersion: 1,
                  content: {
                    target: "employee",
                    type: "text",
                    label: "Ok",
                    helpText: "x".repeat(1001),
                    config: {},
                    active: true,
                  },
                },
                {
                  kind: "dashboard",
                  key: "home",
                  version: 1,
                  schemaVersion: 1,
                  content: {
                    widgets: [
                      {
                        key: "w",
                        componentId: "employee-stats",
                        position: { x: 0, y: 0, w: 1, h: 1 },
                        title: "t".repeat(201),
                        requiredModule: "custom:evade",
                      },
                    ],
                  },
                },
                {
                  kind: "menu",
                  key: "main-nav",
                  name: "Main navigation",
                  version: 1,
                  schemaVersion: 1,
                  content: {
                    items: [
                      {
                        key: "m",
                        label: "x".repeat(201),
                        position: 0,
                        routeId: "dashboard",
                      },
                    ],
                  },
                },
              ],
            },
            mode: "dry-run",
          },
          admin,
          meta,
        );
        const byKindKey = (kind: string, key: string) =>
          invalid.defs.find((def) => def.kind === kind && def.key === key)!;
        for (const [kind, key] of [
          ["form", "employees"],
          ["dashboard", "overview"],
        ] as const) {
          const report = byKindKey(kind, key);
          expect(report.applied).toBe(false);
          expect(
            report.errors.some(
              (error) =>
                error.path.endsWith(".key") && error.code === "bad-value-type",
            ),
            `${kind} key closure`,
          ).toBe(true);
        }
        /* Menu chain keys are server-minted slugs in the named-multi-menu
         * model, not a closed target registry. Import therefore accepts a
         * slug like side-nav and applies validation to its content/name. */
        const menuReport = byKindKey("menu", "side-nav");
        expect(
          menuReport.errors.some(
            (error) =>
              error.path.endsWith(".key") && error.code === "bad-value-type",
          ),
          "menu keys are open slugs",
        ).toBe(false);
        for (const key of ["bad_label", "bad_group", "bad_help"]) {
          expect(
            byKindKey("field", key).errors.length,
            `${key} grammar`,
          ).toBeGreaterThan(0);
        }
        const evade = byKindKey("dashboard", "home");
        expect(evade.errors.map((error) => error.code)).toContain(
          "module-unknown",
        );
        expect(evade.errors.some((error) => error.path.includes("title"))).toBe(
          true,
        );
        expect(
          byKindKey("menu", "main-nav").errors.some((error) =>
            error.path.includes("label"),
          ),
        ).toBe(true);
      });
    },
  );

  envIt(
    "envelope formatVersion is checked first; newer per-def schema versions fail only that def",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        const malformed = await definitions
          .import(
            { bundle: { formatVersion: 2, defs: [] }, mode: "dry-run" },
            admin,
            meta,
          )
          .catch((error: unknown) => error);
        expect(errorCode(malformed)).toBe("STUDIO_IMPORT_INVALID");

        const envelope = (await definitionsController.import(
          admin,
          {
            bundle: {
              formatVersion: 1,
              exportedAt: new Date().toISOString(),
              tenantId,
              defs: [
                {
                  kind: "theme",
                  key: "valid-theme",
                  version: 1,
                  schemaVersion: 0,
                  content: {
                    scheme: "default",
                    modeDefault: "system",
                    tokens: { radius: "8px" },
                  },
                },
                {
                  kind: "dashboard",
                  key: "home",
                  version: 1,
                  schemaVersion: 99,
                  content: { widgets: [] },
                },
              ],
            },
            mode: "apply",
          },
          undefined,
          request,
        )) as { data: Awaited<ReturnType<typeof definitions.import>> };
        const report = envelope.data;
        expect(report.defs[0]?.errors).toEqual([]);
        expect(report.defs[0]?.migrated).toBe(true);
        expect(report.defs[0]?.applied).toBe(true);
        expect(report.defs[1]?.applied).toBe(false);
        expect(report.defs[1]?.errors[0]?.code).toBe(
          "SCHEMA_VERSION_UNSUPPORTED",
        );
        const storedTheme = await studioRepo.withTx((tx) =>
          studioRepo.findDraftThemeDefinition(tx, "valid-theme"),
        );
        expect(storedTheme?.schemaVersion).toBe(1);
      });
    },
  );

  envIt(
    "import validation carries the registry vocabulary as per-def detail codes",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, async () => {
        const admin = actor(tenantId);
        const report = await definitions.import(
          {
            bundle: {
              formatVersion: 1,
              exportedAt: new Date().toISOString(),
              tenantId,
              defs: [
                {
                  kind: "menu",
                  key: "main-nav",
                  name: "Main navigation",
                  version: 1,
                  schemaVersion: 1,
                  content: {
                    items: [
                      {
                        key: "bad",
                        label: "Bad",
                        icon: "NoSuchIcon",
                        position: 1,
                        routeId: "no-route",
                        requiredPermission: "missing:read",
                        requiredModule: "missing",
                      },
                    ],
                  },
                },
                {
                  kind: "dashboard",
                  key: "home",
                  version: 1,
                  schemaVersion: 1,
                  content: {
                    widgets: [
                      {
                        key: "bad",
                        componentId: "no-component",
                        position: { x: 0, y: 0, w: 1, h: 1 },
                      },
                    ],
                  },
                },
                {
                  kind: "theme",
                  key: "bad-theme",
                  version: 1,
                  schemaVersion: 1,
                  content: {
                    scheme: "no-scheme",
                    modeDefault: "system",
                    tokens: {
                      noToken: "1px",
                      logoFileObjectId: randomUUID(),
                    },
                  },
                },
              ],
            },
            mode: "dry-run",
          },
          admin,
          meta,
        );
        const codes = new Set(
          report.defs.flatMap((def) => def.errors.map((error) => error.code)),
        );
        for (const code of [
          "icon-unknown",
          "unknown-route",
          "permission-unknown",
          "module-unknown",
          "unknown-component",
          "scheme-unknown",
          "token-unknown",
          "token-not-permitted",
        ]) {
          expect(codes, code).toContain(code);
        }
      });
    },
  );
});
