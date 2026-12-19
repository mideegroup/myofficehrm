import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  insertFileObject,
  upsertTenantSetting,
} from "@myofficehrm/db-business";
import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import type { AuthPrincipal, ScopedGrant } from "./shared/auth/principal.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import { EmployeeRepository } from "./shared/employee/employee.repository.js";
import { OrgRepository } from "./shared/org/org.repository.js";
import {
  mergeCustomFieldValues,
  StudioEngineService,
  type StudioCaller,
} from "./shared/studio/studio-engine.service.js";
import { StudioRepository } from "./shared/studio/studio.repository.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
  TEST_STRANGER_PRINCIPAL_ID,
} from "./shared/testing/principal-fixtures.js";
import { StudioFieldsService } from "./studio/studio-fields.service.js";

/**
 * P4-T3 `shared/studio/` engine acceptance suite (config-engine §§4.2, 4.3,
 * 4.4, 5.3, 6.3, 7.3, 7.4, 8.1; `02` §9): every acceptance line has a case —
 *
 *  • built-in fallback — no def resolves `source:'builtin'` with the
 *    canonical `FIELD_BINDINGS` form / code nav / default scheme /
 *    `left-sidebar`, never an error (§7.3);
 *  • published-def composition — custom atoms in-line, canonical builtins
 *    the def never bound fall back into their registry placement (§2.3);
 *  • born-filtered axes — a `permission:`-gated or group-gated field is
 *    ABSENT from the descriptor for a caller the axis excludes, present
 *    for the admin (§7.4/§9.2 — never a post-hoc hide);
 *  • `unresolved` marks — dangling custom binding, dangling menu route,
 *    unknown widget component, newer-than-current def versions mark
 *    `{unresolved:true, reason}` and never crash (§6.3/§8.1);
 *  • §4.2's write order end-to-end on `validateValues` — hidden-field,
 *    read-only-field, unbound-field, type shape without coercion,
 *    reference liveness (archived department), file provenance (another
 *    uploader's file), group-denied writes, per-key merge (`null` clears,
 *    untouched keys survive), defaults never materialize;
 *  • the `02` §9 cache — a second resolve performs zero def queries and a
 *    def mutation + invalidation hook re-loads the next resolve.
 *
 * DB-gated on BUSINESS_DATABASE_URL. Fixture tenants are random uuids per
 * case — the singleton-publish unique makes tenant-per-case the clean
 * isolation unit; teardown drops studio rows via the fixture seam, then
 * people/org rows like the leave spec.
 */
const DB = !!process.env.BUSINESS_DATABASE_URL;
if (DB && !process.env.KMS_MASTER_KEY) {
  process.env.KMS_MASTER_KEY = "ab".repeat(32);
}
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

let app: INestApplicationContext;
let context: TenantContext;
let authRepo: AuthRepository;
let engine: StudioEngineService;
let studioRepo: StudioRepository;
let employeeRepo: EmployeeRepository;
let orgRepo: OrgRepository;
let fieldsService: StudioFieldsService;

const tenantIds: string[] = [];
async function freshTenant(): Promise<string> {
  const id = randomUUID();
  tenantIds.push(id);
  await run(id, () => seedActorPrincipalFixtures(authRepo));
  return id;
}

async function bootStudioContext(): Promise<INestApplicationContext> {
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
  class TestStudioModule {}
  const ctx = await NestFactory.createApplicationContext(TestStudioModule, {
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

function actor(
  tenantId: string,
  extra: { permissions?: string[]; roles?: string[]; userId?: string } = {},
): AuthPrincipal {
  const permissions = new Set(extra.permissions ?? []);
  const grants: ScopedGrant[] = [
    {
      roleKey: "spec",
      keys: permissions,
      scopeType: "all",

      scopeDepartmentId: null,
      scopeLocationId: null,
      scopeManagerId: null,
      scopeGroupId: null,
    },
  ];
  return {
    userId: (extra.userId ?? TEST_ACTOR_PRINCIPAL_ID) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "studio-spec@example.invalid",
      displayName: "Studio Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set(extra.roles ?? []),
    scope: { grants },
  };
}

function adminCaller(
  tenantId: string,
  extra: { userId?: string } = {},
): StudioCaller {
  return { principal: actor(tenantId, { roles: ["tenant-admin"], ...extra }) };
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
  const body = error.getResponse() as Record<string, unknown>;
  const details = body["details"];
  return Array.isArray(details)
    ? details.map((d) => (d as { code?: string }).code ?? "")
    : [];
}

async function expectValidationError(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(422);
  expect(detailCodes(err), `expected detail code ${code}`).toContain(code);
}

// ── Fixtures ────────────────────────────────────────────────────────

async function seedEmployee(tenantId: string) {
  return run(tenantId, () =>
    employeeRepo.withTx((tx) =>
      employeeRepo.insertEmployee(tx, {
        firstName: "Studio",
        lastName: "Spec",
        status: "active",
      }),
    ),
  );
}

async function seedDepartment(
  tenantId: string,
  opts: { archived?: boolean } = {},
) {
  return run(tenantId, () =>
    orgRepo.withTx(async (tx) => {
      const row = await orgRepo.insertDepartment(tx, {
        name: `Dept ${randomUUID().slice(0, 8)}`,
        code: `D-${randomUUID().slice(0, 8)}`,
      });
      if (opts.archived === true) {
        return (await orgRepo.updateDepartment(tx, row.id, {
          deletedAt: new Date(),
        }))!;
      }
      return row;
    }),
  );
}

interface FieldSeed {
  key: string;
  type: string;
  config?: unknown;
  fieldGroup?: string | undefined;
}

/** A published employee form binding the given custom atoms in one section. */
async function seedPublishedForm(
  tenantId: string,
  fields: readonly (FieldSeed & {
    overrides?: unknown;
    schemaVersion?: number;
    dangling?: boolean;
  })[],
  opts: { formSchemaVersion?: number } = {},
) {
  return run(tenantId, () =>
    studioRepo.withTx(async (tx) => {
      const form = await studioRepo.insertFormDefinition(tx, {
        key: "employee",
        version: 1,
        status: "published",
        schemaVersion: opts.formSchemaVersion ?? 1,
        publishedAt: new Date(),
      });
      const section = await studioRepo.insertFormSection(tx, {
        formDefinitionId: form.id,
        key: "custom",
        title: "Custom",
        position: 1,
        schemaVersion: 1,
      });
      let position = 1;
      for (const field of fields) {
        // form_fields_check requires customFieldDefinitionId exactly on
        // custom bindings and the FK RESTRICTs deletion — the real-world
        // dangling state is an archived atom, never a null ref.
        const atom = await studioRepo.insertCustomFieldDefinition(tx, {
          key: field.key,
          target: "employee",
          type: field.type,
          label: `Label ${field.key}`,
          ...(field.fieldGroup === undefined
            ? {}
            : { fieldGroup: field.fieldGroup }),
          config: field.config ?? {},
          active: true,
          schemaVersion: 1,
        });
        if (field.dangling === true) {
          await studioRepo.updateCustomFieldDefinition(tx, atom.id, {
            deletedAt: new Date(),
          });
        }
        const customId = atom.id;
        await studioRepo.insertFormField(tx, {
          formSectionId: section.id,
          key: `f-${field.key.replace(/_/g, "-")}`,
          position: position++,
          bindingKind: "custom",
          bindingRef: field.key,
          customFieldDefinitionId: customId,
          overrides: field.overrides ?? {},
          schemaVersion: field.schemaVersion ?? 1,
        });
      }
      return form;
    }),
  );
}

async function validate(
  tenantId: string,
  employeeId: string,
  values: Record<string, unknown>,
  caller: StudioCaller = adminCaller(tenantId),
) {
  return run(tenantId, () =>
    engine.withTx((tx) =>
      engine.validateValues(tx, {
        target: "employee",
        surfaceAxis: "admin",
        employeeId,
        caller,
        values,
      }),
    ),
  );
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await bootStudioContext();
  context = app.get(TenantContext);
  authRepo = app.get(AuthRepository);
  engine = app.get(StudioEngineService);
  studioRepo = app.get(StudioRepository);
  employeeRepo = app.get(EmployeeRepository);
  orgRepo = app.get(OrgRepository);
  fieldsService = app.get(StudioFieldsService);
});

beforeEach(() => {
  if (!DB) return;
  engine.clearCache();
});

afterAll(async () => {
  if (!DB) return;
  try {
    for (const tenantId of tenantIds) {
      await run(tenantId, async () => {
        await studioRepo.withTx((tx) => studioRepo.purgeStudioData(tx));
        await employeeRepo.withTx((tx) => employeeRepo.purgeEmployeeData(tx));
        await orgRepo.withTx((tx) => orgRepo.purgeOrgData(tx));
      });
    }
  } finally {
    await app.close();
  }
});

// ────────────────────────────────────────────────────────────────────

describe("mergeCustomFieldValues — §4.2 per-key merge posture", () => {
  it("patches only named keys, null clears, never rewrites the blob", () => {
    const host = { keep: "kept", drop: "dropped", nested: { a: 1 } };
    const merged = mergeCustomFieldValues(host, { drop: null, added: 5 });
    expect(merged).toEqual({ keep: "kept", nested: { a: 1 }, added: 5 });
    expect(host.drop).toBe("dropped");
  });
});

describe("resolve — §7.3 built-in fallback + §7.4 composition", () => {
  envIt(
    "no def resolves source:'builtin' with the canonical form, never an error",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const descriptor = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", adminCaller(tenantId)),
      );
      expect(descriptor.source).toBe("builtin");
      expect(descriptor.unresolved).toBeUndefined();
      expect(descriptor.sections.length).toBeGreaterThan(0);
      const keys = descriptor.sections.flatMap((s) =>
        s.fields.map((f) => f.bindingRef),
      );
      expect(keys).toContain("firstName");
      expect(keys).toContain("workEmail");
    },
  );

  envIt(
    "tenant label overrides reach canonical address labels through studio.labels",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const caller: StudioCaller = {
        principal: actor(tenantId, {
          roles: ["tenant-admin"],
          permissions: ["identity:read"],
        }),
      };
      const initial = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", caller),
      );
      const cityBefore = initial.sections
        .flatMap((s) => s.fields)
        .find((f) => f.bindingRef === "addressCity");
      expect(cityBefore?.label).toBe("City");

      await run(tenantId, () =>
        studioRepo.withTx((tx) =>
          studioRepo.upsertTenantSetting(tx, "studio.labels", {
            en: { "employee.address.city": "Suburb" },
          }),
        ),
      );
      engine.invalidateSetting(tenantId, "studio.labels");
      const overridden = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", caller),
      );
      const cityAfter = overridden.sections
        .flatMap((s) => s.fields)
        .find((f) => f.bindingRef === "addressCity");
      expect(cityAfter?.label).toBe("Suburb");
    },
  );

  envIt(
    "published def in-lines custom atoms + canonical fallback fills unbound builtins",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [
        { key: "nickname", type: "text", config: { maxLength: 40 } },
      ]);
      const descriptor = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", adminCaller(tenantId)),
      );
      expect(descriptor.source).toBe("definition");
      const custom = descriptor.sections
        .flatMap((s) => s.fields)
        .find((f) => f.bindingRef === "nickname");
      expect(custom).toBeDefined();
      expect(custom?.type).toBe("text");
      expect(custom?.label).toBe("Label nickname");
      expect(custom?.valueKey).toBe("nickname");
      // The def never bound firstName — §2.3's canonical fallback materializes it.
      const keys = descriptor.sections.flatMap((s) =>
        s.fields.map((f) => f.bindingRef),
      );
      expect(keys).toContain("firstName");
    },
  );

  envIt(
    "axis filtering omits permission-gated + group-gated fields (born-filtered)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [
        {
          key: "secret_note",
          type: "text",
          config: {
            access: {
              read: "permission:notes:read",
              write: "permission:notes:read",
            },
          },
        },
        { key: "salary_band", type: "text", fieldGroup: "compensation" },
        {
          key: "open_field",
          type: "text",
          config: { access: { read: "admin", write: "admin" } },
        },
      ]);
      // A plain admin-role caller without the notes:read / compensation keys.
      const denied = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", adminCaller(tenantId)),
      );
      const deniedKeys = denied.sections.flatMap((s) =>
        s.fields.map((f) => f.bindingRef),
      );
      expect(deniedKeys).not.toContain("secret_note");
      expect(deniedKeys).not.toContain("salary_band");
      expect(deniedKeys).toContain("open_field");

      // The fully-granted caller sees every field.
      const granted: StudioCaller = {
        principal: actor(tenantId, {
          roles: ["tenant-admin"],
          permissions: [
            "notes:read",
            "notes:write",
            "compensation:read",
            "compensation:write",
          ],
        }),
      };
      const full = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", granted),
      );
      const fullKeys = full.sections.flatMap((s) =>
        s.fields.map((f) => f.bindingRef),
      );
      expect(fullKeys).toContain("secret_note");
      expect(fullKeys).toContain("salary_band");
    },
  );

  envIt(
    "dangling custom binding marks unresolved, never crashes (§6.3)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [
        { key: "ghost_field", type: "text", dangling: true },
      ]);
      const descriptor = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", adminCaller(tenantId)),
      );
      const ghost = descriptor.sections
        .flatMap((s) => s.fields)
        .find((f) => f.bindingRef === "ghost_field");
      expect(ghost?.unresolved).toBe(true);
      expect(ghost?.reason).toBe("unknown-field");
    },
  );

  envIt(
    "newer-than-current def marks unresolved at resolve — never a 422 on a read",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [], { formSchemaVersion: 99 });
      const descriptor = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", adminCaller(tenantId)),
      );
      expect(descriptor.unresolved).toBe(true);
      expect(descriptor.reason).toBe("SCHEMA_VERSION_UNSUPPORTED");
      expect(descriptor.sections).toEqual([]);
    },
  );

  envIt(
    "canonical fallback never duplicates a key a configured field claims",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, () =>
        studioRepo.withTx(async (tx) => {
          const form = await studioRepo.insertFormDefinition(tx, {
            key: "employee",
            version: 1,
            status: "published",
            schemaVersion: 1,
            publishedAt: new Date(),
          });
          const section = await studioRepo.insertFormSection(tx, {
            formDefinitionId: form.id,
            key: "custom",
            title: "Custom",
            position: 1,
            schemaVersion: 1,
          });
          const atom = await studioRepo.insertCustomFieldDefinition(tx, {
            key: "nickname",
            target: "employee",
            type: "text",
            label: "Nickname",
            config: {},
            active: true,
            schemaVersion: 1,
          });
          // The def claims the canonical `first-name` key for a CUSTOM
          // binding while the builtin firstName stays unbound — the
          // arrangement layer owns the key, so the fallback must not
          // materialize the builtin under it a second time.
          await studioRepo.insertFormField(tx, {
            formSectionId: section.id,
            key: "first-name",
            position: 1,
            bindingKind: "custom",
            bindingRef: "nickname",
            customFieldDefinitionId: atom.id,
            overrides: {},
            schemaVersion: 1,
          });
        }),
      );
      const descriptor = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", adminCaller(tenantId)),
      );
      const occurrences = descriptor.sections
        .flatMap((s) => s.fields)
        .filter((f) => f.key === "first-name");
      expect(occurrences).toHaveLength(1);
      expect(occurrences[0]?.bindingKind).toBe("custom");
      // …while every other unbound canonical builtin still materializes.
      expect(
        descriptor.sections
          .flatMap((s) => s.fields)
          .some((f) => f.key === "last-name" && f.bindingKind === "builtin"),
      ).toBe(true);
    },
  );

  envIt(
    "stored reference values resolve {id, displayName} per request (§4.3)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [
        { key: "mentor", type: "employee-ref" },
      ]);
      const target = await run(tenantId, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.insertEmployee(tx, {
            firstName: "Mentor",
            lastName: "Target",
            status: "active",
          }),
        ),
      );
      const subject = await seedEmployee(tenantId);
      await run(tenantId, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.updateEmployee(tx, subject.id, {
            customFields: { mentor: target.id },
          }),
        ),
      );
      const caller: StudioCaller = {
        ...adminCaller(tenantId),
        subjectEmployeeId: subject.id,
      };
      const first = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", caller),
      );
      const mentor = first.sections
        .flatMap((s) => s.fields)
        .find((f) => f.bindingRef === "mentor");
      expect(mentor?.reference).toEqual({
        id: target.id,
        displayName: "Mentor Target",
      });
      // The pairs are per-request state, never cached: a blob rewrite
      // re-resolves on the very next read — even for a warm-cache caller —
      // and a dangling stored ref leaves the pair absent.
      await run(tenantId, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.updateEmployee(tx, subject.id, {
            customFields: { mentor: randomUUID() },
          }),
        ),
      );
      const second = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", caller),
      );
      const dangling = second.sections
        .flatMap((s) => s.fields)
        .find((f) => f.bindingRef === "mentor");
      expect(dangling?.reference).toBeUndefined();
    },
  );

  envIt(
    "menu merge: an override for a code item the caller cannot see never surfaces as a new link",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, () =>
        studioRepo.withTx(async (tx) => {
          const menu = await studioRepo.insertMenuDefinition(tx, {
            key: "main-nav",
            name: "Main navigation",
            version: 1,
            status: "published",
            schemaVersion: 1,
            publishedAt: new Date(),
          });
          // `security` is code-gated by settings:write — this caller
          // lacks it. The override rides a permissionless route, so a
          // filter-then-merge order would miss the code item and append
          // the override as a "new" link the caller should never see.
          await studioRepo.insertMenuItem(tx, {
            menuDefinitionId: menu.id,
            key: "security",
            label: "Our Org",
            position: 1,
            routeId: "dashboard",
            schemaVersion: 1,
          });
        }),
      );
      const descriptor = await run(tenantId, () =>
        engine.resolveMenu("main-nav", adminCaller(tenantId)),
      );
      const keys = descriptor.groups.flatMap((g) => g.items.map((i) => i.key));
      expect(keys).not.toContain("security");
      expect(
        descriptor.groups.find((g) => g.key === "configured"),
      ).toBeUndefined();
    },
  );

  envIt(
    "menu merge: a tenant-specified gate cannot suppress the display override of a visible code item",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await run(tenantId, () =>
        studioRepo.withTx(async (tx) => {
          const menu = await studioRepo.insertMenuDefinition(tx, {
            key: "main-nav",
            name: "Main navigation",
            version: 1,
            status: "published",
            schemaVersion: 1,
            publishedAt: new Date(),
          });
          await studioRepo.insertMenuItem(tx, {
            menuDefinitionId: menu.id,
            key: "security",
            label: "Our Org",
            position: 1,
            routeId: "dashboard",
            requiredPermission: "user:invite",
            schemaVersion: 1,
          });
        }),
      );
      // The caller sees the code item (settings:write) but NOT the tenant
      // row's own gate (user:invite) — §2.4 keeps gates code-owned, so the
      // relabel must apply anyway.
      const caller: StudioCaller = {
        principal: actor(tenantId, {
          permissions: ["settings:write"],
          roles: ["tenant-admin"],
        }),
      };
      const descriptor = await run(tenantId, () =>
        engine.resolveMenu("main-nav", caller),
      );
      const item = descriptor.groups
        .flatMap((g) => g.items)
        .find((i) => i.key === "security");
      expect(item?.label).toBe("Our Org");
      expect(item?.requiredPermission).toBe("settings:write");
    },
  );

  envIt(
    "menu: no def → builtin nav; dangling route_id marks unresolved",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const builtin = await run(tenantId, () =>
        engine.resolveMenu("main-nav", adminCaller(tenantId)),
      );
      expect(builtin.source).toBe("builtin");
      expect(builtin.groups.length).toBeGreaterThan(0);

      await run(tenantId, () =>
        studioRepo.withTx(async (tx) => {
          const menu = await studioRepo.insertMenuDefinition(tx, {
            key: "main-nav",
            name: "Main navigation",
            version: 1,
            status: "published",
            schemaVersion: 1,
            publishedAt: new Date(),
          });
          await studioRepo.insertMenuItem(tx, {
            menuDefinitionId: menu.id,
            key: "dangling-link",
            label: "Dangling",
            position: 1,
            routeId: "no-such-route",
            schemaVersion: 1,
          });
        }),
      );
      const descriptor = await run(tenantId, () =>
        engine.resolveMenu(
          "main-nav",
          adminCaller(tenantId, { userId: TEST_STRANGER_PRINCIPAL_ID }),
        ),
      );
      expect(descriptor.source).toBe("definition");
      const item = descriptor.groups
        .flatMap((g) => g.items)
        .find((i) => i.key === "dangling-link");
      expect(item?.unresolved).toBe(true);
      expect(item?.reason).toBe("unknown-route");
    },
  );

  envIt(
    "dashboard: unknown componentId marks unresolved; no def → empty builtin",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const builtin = await run(tenantId, () =>
        engine.resolveDashboard("home", adminCaller(tenantId)),
      );
      expect(builtin.source).toBe("builtin");
      expect(builtin.widgets).toEqual([]);

      await run(tenantId, () =>
        studioRepo.withTx(async (tx) => {
          const dash = await studioRepo.insertDashboardDefinition(tx, {
            key: "home",
            version: 1,
            status: "published",
            schemaVersion: 1,
            publishedAt: new Date(),
          });
          await studioRepo.insertDashboardWidget(tx, {
            dashboardDefinitionId: dash.id,
            key: "w1",
            componentId: "no-such-component",
            position: { x: 0, y: 0, w: 4, h: 2 },
            schemaVersion: 1,
          });
        }),
      );
      const descriptor = await run(tenantId, () =>
        engine.resolveDashboard(
          "home",
          adminCaller(tenantId, { userId: TEST_STRANGER_PRINCIPAL_ID }),
        ),
      );
      const widget = descriptor.widgets.find((w) => w.key === "w1");
      expect(widget?.unresolved).toBe(true);
      expect(widget?.reason).toBe("unknown-component");
    },
  );

  envIt(
    "theme + layout: built-in fallbacks when no setting exists",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const theme = await run(tenantId, () =>
        engine.resolveTheme(adminCaller(tenantId)),
      );
      expect(theme.source).toBe("builtin");
      expect(theme.scheme).toBe("default");
      const layout = await run(tenantId, () =>
        engine.resolveLayout(adminCaller(tenantId)),
      );
      expect(layout.source).toBe("builtin");
      expect(layout.layout).toBe("left-sidebar");
    },
  );
});

describe("validateValues — §4.2's write order end-to-end", () => {
  envIt(
    "accepts valid values + merges per-key without materializing defaults",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [
        { key: "nickname", type: "text", overrides: { default: "Ace" } },
        { key: "lucky_number", type: "number" },
      ]);
      const employee = await seedEmployee(tenantId);
      const result = await validate(tenantId, employee.id, {
        nickname: "Buster",
      });
      expect(result.values).toEqual({ nickname: "Buster" });
      expect(result.mergedCustomFields).toEqual({ nickname: "Buster" });
      // §4.2: the unsubmitted default never materializes in the merged blob.
      expect(result.mergedCustomFields).not.toHaveProperty("lucky_number");
    },
  );

  envIt(
    "unbound-field 422 — a key the resolved form never bound",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [{ key: "nickname", type: "text" }]);
      const employee = await seedEmployee(tenantId);
      await expectValidationError(
        validate(tenantId, employee.id, { unbound_key: "x" }),
        "unbound-field",
      );
    },
  );

  envIt(
    "hidden-field 422 — visibility evaluates false over the candidate record",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [
        { key: "toggle_on", type: "boolean" },
        {
          key: "dependent",
          type: "text",
          overrides: {
            visibility: { op: "eq", field: "f-toggle-on", value: true },
          },
        },
      ]);
      const employee = await seedEmployee(tenantId);
      // toggle_off unsubmitted → the condition is false → dependent is hidden.
      await expectValidationError(
        validate(tenantId, employee.id, { dependent: "x" }),
        "hidden-field",
      );
      // Submitting the toggle true in the same patch un-hides the dependent.
      const ok = await validate(tenantId, employee.id, {
        toggle_on: true,
        dependent: "x",
      });
      expect(ok.values["dependent"]).toBe("x");
    },
  );

  envIt(
    "read-only-field 422 — boolean + condition readOnly both reject",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [
        { key: "locked", type: "text", overrides: { readOnly: true } },
      ]);
      const employee = await seedEmployee(tenantId);
      await expectValidationError(
        validate(tenantId, employee.id, { locked: "x" }),
        "read-only-field",
      );
    },
  );

  envIt(
    "type shape rejects coercion — '5' for number is bad-value-type",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [{ key: "count", type: "number" }]);
      const employee = await seedEmployee(tenantId);
      await expectValidationError(
        validate(tenantId, employee.id, { count: "5" }),
        "bad-value-type",
      );
      const ok = await validate(tenantId, employee.id, { count: 5 });
      expect(ok.values["count"]).toBe(5);
    },
  );

  envIt(
    "required constraint + null-clear posture (null is a clear, not a value)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [
        { key: "must_have", type: "text", overrides: { required: true } },
      ]);
      const employee = await seedEmployee(tenantId);
      await expectValidationError(
        validate(tenantId, employee.id, { must_have: null }),
        "required",
      );
    },
  );

  envIt(
    "reference liveness — archived department rejects, live department resolves {id,displayName}",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [
        { key: "home_dept", type: "department-ref" },
      ]);
      const employee = await seedEmployee(tenantId);
      const archived = await seedDepartment(tenantId, { archived: true });
      await expectValidationError(
        validate(tenantId, employee.id, { home_dept: archived.id }),
        "bad-value-type",
      );
      const live = await seedDepartment(tenantId);
      const ok = await validate(tenantId, employee.id, { home_dept: live.id });
      expect(ok.references["home_dept"]).toEqual({
        id: live.id,
        displayName: live.name,
      });
    },
  );

  envIt(
    "malformed reference/file ids reject as typed bad-value-type — never a database error",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [
        { key: "home_dept", type: "department-ref" },
        { key: "contract_scan", type: "file" },
      ]);
      const employee = await seedEmployee(tenantId);
      // A non-uuid string reaching the lookup would explode inside
      // Postgres (22P02) as an untyped 500 — the grammar's 422 must fire
      // BEFORE any id comparison runs.
      await expectValidationError(
        validate(tenantId, employee.id, { home_dept: "not-a-uuid" }),
        "bad-value-type",
      );
      await expectValidationError(
        validate(tenantId, employee.id, { contract_scan: "also-not-a-uuid" }),
        "bad-value-type",
      );
    },
  );

  envIt(
    "file provenance — another uploader's file rejects; own file passes (§4.3)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [
        { key: "contract_scan", type: "file" },
      ]);
      const employee = await seedEmployee(tenantId);
      const writerId = TEST_ACTOR_PRINCIPAL_ID;
      const foreignFile = await run(tenantId, () =>
        studioRepo.withTx((tx) =>
          insertFileObject(tx, tenantId, {
            storageKey: randomUUID(),
            bucket: "spec",
            originalName: "foreign.pdf",
            mimeDeclared: "application/pdf",
            mimeDetected: "application/pdf",
            sizeBytes: 100,
            status: "clean",
            uploadedBy: TEST_STRANGER_PRINCIPAL_ID,
          }),
        ),
      );
      await expectValidationError(
        validate(
          tenantId,
          employee.id,
          { contract_scan: foreignFile.id },
          adminCaller(tenantId, { userId: writerId }),
        ),
        "bad-value-type",
      );
      const ownFile = await run(tenantId, () =>
        studioRepo.withTx((tx) =>
          insertFileObject(tx, tenantId, {
            storageKey: randomUUID(),
            bucket: "spec",
            originalName: "own.pdf",
            mimeDeclared: "application/pdf",
            mimeDetected: "application/pdf",
            sizeBytes: 100,
            status: "clean",
            uploadedBy: writerId,
          }),
        ),
      );
      const ok = await validate(
        tenantId,
        employee.id,
        { contract_scan: ownFile.id },
        adminCaller(tenantId, { userId: writerId }),
      );
      expect(ok.references["contract_scan"]?.id).toBe(ownFile.id);
    },
  );

  envIt(
    "group-denied — a grouped field rejects a writer missing <group>:write",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [
        { key: "salary_note", type: "text", fieldGroup: "compensation" },
      ]);
      const employee = await seedEmployee(tenantId);
      await expectValidationError(
        validate(tenantId, employee.id, { salary_note: "x" }),
        "group-denied",
      );
      const granted: StudioCaller = {
        principal: actor(tenantId, {
          roles: ["tenant-admin"],
          permissions: ["compensation:read", "compensation:write"],
        }),
      };
      const ok = await validate(
        tenantId,
        employee.id,
        { salary_note: "x" },
        granted,
      );
      expect(ok.values["salary_note"]).toBe("x");
    },
  );

  envIt(
    "newer-than-current form def → SCHEMA_VERSION_UNSUPPORTED 422 at write",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [], { formSchemaVersion: 99 });
      const employee = await seedEmployee(tenantId);
      const err = await validate(tenantId, employee.id, {
        anything: "x",
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(422);
      expect(errorCode(err)).toBe("SCHEMA_VERSION_UNSUPPORTED");
    },
  );

  envIt(
    "host row not found → NOT_FOUND canon error",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [{ key: "nickname", type: "text" }]);
      const err = await validate(tenantId, randomUUID(), {
        nickname: "x",
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(404);
      expect(errorCode(err)).toBe("NOT_FOUND");
    },
  );
});

describe("the 02 §9 tenant-scoped config cache", () => {
  envIt(
    "second resolve performs zero def queries",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [{ key: "nickname", type: "text" }]);
      const spy = vi.spyOn(studioRepo, "findPublishedFormDefinition");
      const caller = adminCaller(tenantId);
      const first = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", caller),
      );
      const afterFirst = spy.mock.calls.length;
      expect(afterFirst).toBe(1);
      const second = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", caller),
      );
      expect(spy.mock.calls.length).toBe(afterFirst);
      expect(second).toEqual(first);
      spy.mockRestore();
    },
  );

  envIt(
    "the caller-axis cache key separates all and self scopeType grants",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const base = actor(tenantId, {
        roles: ["tenant-admin"],
        permissions: ["identity:read"],
      });
      const allCaller: StudioCaller = { principal: base };
      const selfCaller: StudioCaller = {
        principal: {
          ...base,
          scope: {
            grants: base.scope.grants.map((grant) => ({
              ...grant,
              scopeType: "self" as const,
            })),
          },
        },
      };
      const hasIdentityField = (descriptor: {
        sections: { fields: { bindingRef: string }[] }[];
      }) =>
        descriptor.sections
          .flatMap((section) => section.fields)
          .some((field) => field.bindingRef === "personalEmail");

      const all = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", allCaller),
      );
      expect(hasIdentityField(all)).toBe(true);
      // Same user/role/permission/unbound scope columns — only the explicit
      // mode changed. A cache key that serializes the old implicit shape
      // would reuse the tenant-wide descriptor and leak the identity group.
      const self = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", selfCaller),
      );
      expect(hasIdentityField(self)).toBe(false);
    },
  );

  envIt(
    "a def mutation + invalidation hook re-loads the next resolve",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [{ key: "nickname", type: "text" }]);
      const caller = adminCaller(tenantId);
      const first = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", caller),
      );
      const labelOf = (d: typeof first) =>
        d.sections
          .flatMap((s) => s.fields)
          .find((f) => f.bindingRef === "nickname")?.label;
      expect(labelOf(first)).toBe("Label nickname");

      const atom = await run(tenantId, () =>
        studioRepo.withTx((tx) =>
          studioRepo.findCustomFieldDefinitionByKey(tx, "employee", "nickname"),
        ),
      );
      await run(tenantId, () =>
        studioRepo.withTx((tx) =>
          studioRepo.updateCustomFieldDefinition(tx, atom!.id, {
            label: "Renamed",
          }),
        ),
      );
      // The P4-T5 hook: the write path invalidates; the next resolve re-loads.
      engine.invalidateCustomField(tenantId, "employee");
      const reloaded = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", caller),
      );
      expect(labelOf(reloaded)).toBe("Renamed");
    },
  );

  envIt(
    "cache keys are tenant-prefixed — one tenant's entries never serve another",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantA = await freshTenant();
      const tenantB = await freshTenant();
      await seedPublishedForm(tenantA, [{ key: "nickname", type: "text" }]);
      const a = await run(tenantA, () =>
        engine.resolveForm("employee", "admin", adminCaller(tenantA)),
      );
      expect(a.source).toBe("definition");
      // tenantB has no def — a cross-tenant cache leak would serve 'definition'.
      const b = await run(tenantB, () =>
        engine.resolveForm("employee", "admin", adminCaller(tenantB)),
      );
      expect(b.source).toBe("builtin");
    },
  );

  envIt(
    "invalidateDefinition evicts the active theme whatever the mutated def's key",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const theme = await run(tenantId, () =>
        studioRepo.withTx(async (tx) => {
          const row = await studioRepo.insertThemeDefinition(tx, {
            key: "acme",
            version: 1,
            status: "published",
            schemaVersion: 1,
            publishedAt: new Date(),
            scheme: "teal",
            modeDefault: "system",
          });
          await upsertTenantSetting(tx, tenantId, "studio.activeTheme", "acme");
          return row;
        }),
      );
      const first = await run(tenantId, () =>
        engine.resolveTheme(adminCaller(tenantId)),
      );
      expect(first.source).toBe("definition");
      expect(first.tokens).toEqual({});
      await run(tenantId, () =>
        studioRepo.withTx((tx) =>
          studioRepo.insertThemeToken(tx, {
            themeDefinitionId: theme.id,
            token: "accent",
            value: "#123456",
            schemaVersion: 1,
          }),
        ),
      );
      // The descriptor caches under `active` — key-scoped eviction naming
      // the def ('acme') would miss it; the kind family must evict whole.
      engine.invalidateDefinition(tenantId, "theme", "acme");
      const second = await run(tenantId, () =>
        engine.resolveTheme(adminCaller(tenantId)),
      );
      expect(second.tokens["accent"]).toBe("#123456");
    },
  );

  envIt(
    "a resolve inside a rolled-back tx never pollutes the cache",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [{ key: "nickname", type: "text" }]);
      const caller = adminCaller(tenantId);
      const atom = await run(tenantId, () =>
        studioRepo.withTx((tx) =>
          studioRepo.findCustomFieldDefinitionByKey(tx, "employee", "nickname"),
        ),
      );
      // The tx rewrites the label, resolves its own uncommitted write,
      // then rolls back — the phantom descriptor must never be cached.
      await run(tenantId, async () => {
        await expect(
          engine.withTx(async (tx) => {
            await studioRepo.updateCustomFieldDefinition(tx, atom!.id, {
              label: "Phantom",
            });
            await engine.resolveForm("employee", "admin", caller, tx);
            throw new Error("spec-rollback");
          }),
        ).rejects.toThrow("spec-rollback");
      });
      const after = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", caller),
      );
      const label = after.sections
        .flatMap((s) => s.fields)
        .find((f) => f.bindingRef === "nickname")?.label;
      expect(label).toBe("Label nickname");
    },
  );

  envIt(
    "a resolve riding a caller's tx reads the cache but never writes it",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedPublishedForm(tenantId, [{ key: "nickname", type: "text" }]);
      const caller = adminCaller(tenantId);
      const spy = vi.spyOn(studioRepo, "findPublishedFormDefinition");
      try {
        // Composition mode: the resolve rides the caller's tx — it must
        // compute fresh but leave the cache cold (commit unknown).
        await run(tenantId, () =>
          engine.withTx((tx) =>
            engine.resolveForm("employee", "admin", caller, tx),
          ),
        );
        expect(spy.mock.calls.length).toBe(1);
        // The next engine-owned resolve re-loads (no write-through
        // happened)…
        await run(tenantId, () =>
          engine.resolveForm("employee", "admin", caller),
        );
        expect(spy.mock.calls.length).toBe(2);
        // …and only THAT committed resolution warms the cache.
        await run(tenantId, () =>
          engine.resolveForm("employee", "admin", caller),
        );
        expect(spy.mock.calls.length).toBe(2);
      } finally {
        spy.mockRestore();
      }
    },
  );
});

describe("P4-T4 /studio/fields service — create replay, forever keys, reference-gated freeze", () => {
  const meta = { requestId: randomUUID() };

  envIt(
    "create replays the first idempotent mint, foreign key reuse 409s, normalized keys stay reserved",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const principal = actor(tenantId, { roles: ["tenant-admin"] });
      const body = {
        key: "flight_number",
        target: "employee" as const,
        type: "text",
        label: "Flight number",
        config: {},
      };
      const first = await run(tenantId, () =>
        fieldsService.create(body, "mint-1", principal, meta),
      );
      const replay = await run(tenantId, () =>
        fieldsService.create(body, "mint-1", principal, meta),
      );
      expect(replay.item.id).toBe(first.item.id);
      await expectHttpErrorLike(
        run(tenantId, () =>
          fieldsService.create(
            { ...body, key: "other_key" },
            "mint-1",
            principal,
            meta,
          ),
        ),
        409,
        "STUDIO_IDEMPOTENCY_CONFLICT",
      );
      await expectHttpErrorLike(
        run(tenantId, () =>
          fieldsService.create(
            { ...body, key: "flight_number" },
            "mint-2",
            principal,
            meta,
          ),
        ),
        409,
        "STUDIO_FIELD_KEY_IN_USE",
      );

      // Archive/purge do not free the key — the forever-reservation
      // spans every visibility state, purged included (§10).
      await run(tenantId, () =>
        fieldsService.archive(first.item.id, principal, meta),
      );
      await run(tenantId, () =>
        fieldsService.purge(first.item.id, "spec purge", principal, meta),
      );
      await expectHttpErrorLike(
        run(tenantId, () =>
          fieldsService.create(
            { ...body, key: "flight_number" },
            "mint-3",
            principal,
            meta,
          ),
        ),
        409,
        "STUDIO_FIELD_KEY_IN_USE",
      );
    },
  );

  envIt(
    "type patch succeeds unreferenced but freezes under a form binding or a stored value",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const principal = actor(tenantId, { roles: ["tenant-admin"] });
      const free = await run(tenantId, () =>
        fieldsService.create(
          {
            key: "free_text",
            target: "employee",
            type: "text",
            label: "Free",
            config: {},
          },
          undefined,
          principal,
          meta,
        ),
      );
      const patched = await run(tenantId, () =>
        fieldsService.patch(
          free.item.id,
          { type: "textarea", config: {} },
          principal,
          meta,
        ),
      );
      expect(patched.item.type).toBe("textarea");

      await seedPublishedForm(tenantId, [{ key: "bound_text", type: "text" }]);
      const bound = await run(tenantId, () =>
        studioRepo.withTx((tx) =>
          studioRepo.findCustomFieldDefinitionByKey(
            tx,
            "employee",
            "bound_text",
          ),
        ),
      );
      await expectHttpErrorLike(
        run(tenantId, () =>
          fieldsService.patch(
            bound!.id,
            { type: "textarea", config: {} },
            principal,
            meta,
          ),
        ),
        422,
        "STUDIO_FIELD_FROZEN",
      );

      const valued = await run(tenantId, () =>
        fieldsService.create(
          {
            key: "valued_text",
            target: "employee",
            type: "text",
            label: "Valued",
            config: {},
          },
          undefined,
          principal,
          meta,
        ),
      );
      const employee = await seedEmployee(tenantId);
      await run(tenantId, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.updateEmployee(tx, employee.id, {
            customFields: { valued_text: "x" },
          }),
        ),
      );
      await expectHttpErrorLike(
        run(tenantId, () =>
          fieldsService.patch(
            valued.item.id,
            { type: "textarea", config: {} },
            principal,
            meta,
          ),
        ),
        422,
        "STUDIO_FIELD_FROZEN",
      );
      await expectHttpErrorLike(
        run(tenantId, () =>
          fieldsService.hardDelete(valued.item.id, principal, meta),
        ),
        409,
        "STUDIO_FIELD_REFERENCED",
      );
    },
  );
});

async function expectHttpErrorLike(
  promise: Promise<unknown>,
  status: number,
  code: string,
): Promise<void> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  expect(errorCode(err)).toBe(code);
}

describe("P4-T4 visibility semantics — archived edits + purged view gate", () => {
  const meta = { requestId: randomUUID() };

  envIt(
    "an archived field still takes label edits; the purged view is sysadmin-role-gated",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const admin = actor(tenantId, { roles: ["tenant-admin"] });
      const created = await run(tenantId, () =>
        fieldsService.create(
          {
            key: "lifecycle_note",
            target: "employee",
            type: "text",
            label: "Lifecycle note",
            config: {},
          },
          undefined,
          admin,
          meta,
        ),
      );
      await run(tenantId, () =>
        fieldsService.archive(created.item.id, admin, meta),
      );
      const edited = await run(tenantId, () =>
        fieldsService.patch(
          created.item.id,
          { label: "Lifecycle note corrected" },
          admin,
          meta,
        ),
      );
      expect(edited.item.label).toBe("Lifecycle note corrected");
      expect(edited.item.deletedAt).not.toBeNull();

      await run(tenantId, () =>
        fieldsService.purge(created.item.id, "spec purge", admin, meta),
      );
      await expectHttpErrorLike(
        run(tenantId, () =>
          fieldsService.list({ view: "purged", limit: 50 }, admin),
        ),
        403,
        "PERMISSION_DENIED",
      );
      const sys = actor(tenantId, {
        roles: ["tenant-admin", "system-administrator"],
      });
      const purged = await run(tenantId, () =>
        fieldsService.list({ view: "purged", limit: 50 }, sys),
      );
      expect(purged.items.map((item) => item.id)).toContain(created.item.id);
    },
  );
});
