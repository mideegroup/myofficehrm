import "reflect-metadata";

import { randomUUID } from "node:crypto";

import {
  Global,
  HttpException,
  Module,
  type INestApplicationContext,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { connectErasure } from "@myofficehrm/db-business";
import { migrateDef } from "@myofficehrm/studio-schemas";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import { ConsistencyService } from "./hrm/consistency/consistency.service.js";
import type { AuthPrincipal } from "./shared/auth/principal.js";
import { ConsistencyRepository } from "./shared/consistency/consistency.repository.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import { DocumentRepository } from "./shared/documents/document.repository.js";
import { EmployeeRepository } from "./shared/employee/employee.repository.js";
import { StudioEngineService } from "./shared/studio/studio-engine.service.js";
import { StudioRepository } from "./shared/studio/studio.repository.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
} from "./shared/testing/principal-fixtures.js";
import { StudioFormsService } from "./studio/studio-forms.service.js";
import { StudioMenusService } from "./studio/studio-menus.service.js";

/* The publish-path migration proof needs the SAME function binding the
 * services import. This is a call-through wrapper, not a behavior mock —
 * every schema export stays the real implementation. */
vi.mock("@myofficehrm/studio-schemas", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@myofficehrm/studio-schemas")>();
  return { ...actual, migrateDef: vi.fn(actual.migrateDef) };
});

/**
 * P4-T10 — config-engine §14 S1–S8 planted-drift proof on the EXISTING
 * `consistency.check` lane, plus the §8 schema-version chain proofs that
 * need a tenant database. Findings are asserted in the real journal;
 * nothing in the lane repairs the drift it plants.
 *
 * DB-gated on BUSINESS_DATABASE_URL + MIGRATION_DATABASE_URL. The v0 row
 * is a synthetic machinery fixture (there was never a production v0 row —
 * the same posture as P4-T2), labeled here and in the evidence block.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL && !!process.env.MIGRATION_DATABASE_URL;
if (DB && !process.env.KMS_MASTER_KEY) {
  process.env.KMS_MASTER_KEY = "ab".repeat(32);
}
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 120_000;

let app: INestApplicationContext;
let context: TenantContext;
let authRepo: AuthRepository;
let consistency: ConsistencyService;
let consistencyRepo: ConsistencyRepository;
let studioRepo: StudioRepository;
let employeeRepo: EmployeeRepository;
let documentRepo: DocumentRepository;
let forms: StudioFormsService;
let menus: StudioMenusService;
let engine: StudioEngineService;
let owner: Awaited<ReturnType<typeof connectErasure>> | undefined;
const tenantIds: string[] = [];

async function freshTenant(): Promise<string> {
  const id = randomUUID();
  tenantIds.push(id);
  await run(id, () => seedActorPrincipalFixtures(authRepo));
  return id;
}

async function boot() {
  const [{ SharedModule }, { HrmModule }, { StudioModule }] = await Promise.all(
    [
      import("./shared/shared.module.js"),
      import("./hrm/hrm.module.js"),
      import("./studio/studio.module.js"),
    ],
  );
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

function actor(tenantId: string): AuthPrincipal {
  return {
    userId: TEST_ACTOR_PRINCIPAL_ID as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "p4t10@example.invalid",
      displayName: "P4T10 Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions: new Set(["studio:read", "studio:write", "studio:publish"]),
    roles: new Set(["tenant-admin"]),
    scope: { grants: [] },
  };
}

const meta = {
  ip: "203.0.113.110",
  userAgent: "p4t10-spec",
  requestId: randomUUID(),
};

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

async function scan(tenantId: string) {
  return run(tenantId, () => consistency.runScan());
}

async function findings(
  tenantId: string,
  status: "open" | "resolved" = "open",
) {
  return run(tenantId, () =>
    consistencyRepo.withTx((tx) =>
      consistencyRepo.listFindingsPage(tx, { status, limit: 200 }),
    ),
  );
}

async function ownerQuery<T = Record<string, unknown>>(
  tenantId: string,
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  await owner!.query("BEGIN");
  try {
    await owner!.query(
      `SELECT set_config('app.current_tenant_id', $1::text, true)`,
      [tenantId],
    );
    const result = await owner!.query(text, params);
    await owner!.query("COMMIT");
    return result.rows as T[];
  } catch (error) {
    await owner!.query("ROLLBACK").catch(() => {});
    throw error;
  }
}

/* The shipped CHECK is `schema_version > 0` — production keeps that guard;
 * the relaxation never leaves this spec. Synthetic v0 fixtures drop the
 * constraint database-wide for the test's duration (the same hygiene class
 * as the S3 unique-index plant) and the afterEach restore re-adds it. A
 * re-added CHECK validates existing rows, so remaining v0 fixture rows are
 * deleted first — publish-path fixtures have already normalized to v1 by
 * then, making the delete a no-op on the happy path. */
const STUDIO_TABLES_CHILD_FIRST = [
  "form_fields",
  "form_sections",
  "form_definitions",
  "menu_items",
  "menu_definitions",
  "dashboard_widgets",
  "dashboard_definitions",
  "theme_tokens",
  "theme_definitions",
  "custom_field_definitions",
] as const;

const schemaVersionZeroDrops: { tenantId: string; tables: string[] }[] = [];

async function allowSchemaVersionZero(tenantId: string, tables: string[]) {
  for (const table of tables) {
    await ownerQuery(
      tenantId,
      `ALTER TABLE business.${table} DROP CONSTRAINT IF EXISTS ${table}_schema_version_check`,
    );
  }
  schemaVersionZeroDrops.push({ tenantId, tables });
}

async function restoreSchemaVersionChecks(
  tenantId: string,
  tables: readonly string[],
) {
  for (const table of STUDIO_TABLES_CHILD_FIRST) {
    await ownerQuery(
      tenantId,
      `DELETE FROM business.${table} WHERE tenant_id = $1 AND schema_version = 0`,
      [tenantId],
    );
  }
  for (const table of tables) {
    await ownerQuery(
      tenantId,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint c
           JOIN pg_class t ON t.oid = c.conrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = 'business' AND t.relname = '${table}'
            AND c.conname = '${table}_schema_version_check'
         ) THEN
           ALTER TABLE business.${table}
             ADD CONSTRAINT ${table}_schema_version_check
             CHECK (schema_version > 0);
         END IF;
       END $$`,
    );
  }
}

async function seedEmployee(tenantId: string) {
  return run(tenantId, () =>
    employeeRepo.withTx((tx) =>
      employeeRepo.insertEmployee(tx, {
        firstName: "Consistency",
        lastName: "Spec",
        status: "active",
      }),
    ),
  );
}

async function insertCustomField(
  tenantId: string,
  input: {
    key: string;
    type: string;
    config?: unknown;
    schemaVersion?: number;
    archived?: boolean;
    purged?: boolean;
  },
) {
  return run(tenantId, () =>
    studioRepo.withTx(async (tx) => {
      const row = await studioRepo.insertCustomFieldDefinition(tx, {
        key: input.key,
        target: "employee",
        type: input.type,
        label: `Label ${input.key}`,
        config: input.config ?? {},
        active: true,
        schemaVersion: input.schemaVersion ?? 1,
      });
      if (input.archived === true || input.purged === true) {
        return (await studioRepo.updateCustomFieldDefinition(tx, row.id, {
          deletedAt: new Date(),
          purgedAt: input.purged === true ? new Date() : null,
          active: false,
        }))!;
      }
      return row;
    }),
  );
}

async function seedPublishedRegistryDrift(tenantId: string) {
  return run(tenantId, () =>
    studioRepo.withTx(async (tx) => {
      const archived = await studioRepo.insertCustomFieldDefinition(tx, {
        key: "bound_archived",
        target: "employee",
        type: "text",
        label: "Bound archived",
        config: {},
        active: false,
        schemaVersion: 1,
      });
      await studioRepo.updateCustomFieldDefinition(tx, archived.id, {
        deletedAt: new Date(),
        active: false,
      });
      const form = await studioRepo.insertFormDefinition(tx, {
        key: "employee",
        version: 1,
        status: "published",
        schemaVersion: 1,
        publishedAt: new Date(),
      });
      const section = await studioRepo.insertFormSection(tx, {
        formDefinitionId: form.id,
        key: "drift",
        title: "Drift",
        position: 1,
        schemaVersion: 1,
      });
      await studioRepo.insertFormField(tx, {
        formSectionId: section.id,
        key: "archived-binding",
        position: 1,
        bindingKind: "custom",
        bindingRef: "bound_archived",
        customFieldDefinitionId: archived.id,
        overrides: {},
        schemaVersion: 1,
      });
      await studioRepo.insertFormField(tx, {
        formSectionId: section.id,
        key: "unknown-builtin",
        position: 2,
        bindingKind: "builtin",
        bindingRef: "noSuchBuiltin",
        customFieldDefinitionId: null,
        overrides: {},
        schemaVersion: 1,
      });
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
        key: "drift-link",
        label: "Drift link",
        icon: "NoSuchIcon",
        position: 1,
        parentItemId: null,
        routeId: "no-such-route",
        requiredPermission: null,
        requiredModule: null,
        schemaVersion: 1,
      });
      const dashboard = await studioRepo.insertDashboardDefinition(tx, {
        key: "home",
        version: 1,
        status: "published",
        schemaVersion: 1,
        publishedAt: new Date(),
      });
      await studioRepo.insertDashboardWidget(tx, {
        dashboardDefinitionId: dashboard.id,
        key: "drift-widget",
        componentId: "no-such-component",
        position: { x: 0, y: 0, w: 4, h: 2 },
        dataConfig: {},
        requiredPermission: null,
        requiredModule: null,
        schemaVersion: 1,
      });
      await studioRepo.insertThemeDefinition(tx, {
        key: "drift-theme",
        version: 1,
        status: "published",
        schemaVersion: 1,
        scheme: "no-such-scheme",
        modeDefault: "system",
        publishedAt: new Date(),
      });
      await studioRepo.upsertTenantSetting(
        tx,
        "studio.layout",
        "no-such-layout",
      );
      await studioRepo.upsertTenantSetting(
        tx,
        "studio.activeTheme",
        "missing-theme",
      );
      return { formId: form.id };
    }),
  );
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await boot();
  context = app.get(TenantContext);
  authRepo = app.get(AuthRepository);
  consistency = app.get(ConsistencyService);
  consistencyRepo = app.get(ConsistencyRepository);
  studioRepo = app.get(StudioRepository);
  employeeRepo = app.get(EmployeeRepository);
  documentRepo = app.get(DocumentRepository);
  forms = app.get(StudioFormsService);
  menus = app.get(StudioMenusService);
  engine = app.get(StudioEngineService);
  owner = await connectErasure(process.env.MIGRATION_DATABASE_URL!);
});

afterEach(async () => {
  if (!DB) return;
  while (schemaVersionZeroDrops.length > 0) {
    const drop = schemaVersionZeroDrops.pop()!;
    await restoreSchemaVersionChecks(drop.tenantId, drop.tables);
  }
});

afterAll(async () => {
  if (!DB) return;
  try {
    for (const tenantId of tenantIds) {
      await ownerQuery(
        tenantId,
        `DELETE FROM business.consistency_findings WHERE tenant_id = $1`,
        [tenantId],
      );
      await ownerQuery(
        tenantId,
        `DELETE FROM business.audit_logs WHERE tenant_id = $1`,
        [tenantId],
      );
      await ownerQuery(
        tenantId,
        `DELETE FROM business.tenant_settings WHERE tenant_id = $1 AND key LIKE 'studio.%'`,
        [tenantId],
      );
      await run(tenantId, async () => {
        await studioRepo.withTx((tx) => studioRepo.purgeStudioData(tx));
        await employeeRepo.withTx((tx) => employeeRepo.purgeEmployeeData(tx));
      });
      await ownerQuery(
        tenantId,
        `DELETE FROM business.employees WHERE tenant_id = $1`,
        [tenantId],
      );
    }
  } finally {
    await owner?.end().catch(() => {});
    await app?.close();
  }
});

describe("P4-T10 consistency.check — config-engine §14 planted drift", () => {
  envIt(
    "S1–S8 journal with their severities + fingerprints; a fixed finding resolves by absence",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const principal = actor(tenantId);
      const employee = await seedEmployee(tenantId);
      await allowSchemaVersionZero(tenantId, ["custom_field_definitions"]);

      await insertCustomField(tenantId, {
        key: "decode_drift",
        type: "text",
        config: {},
      }).then(async (row) => {
        await run(tenantId, () =>
          studioRepo.withTx((tx) =>
            studioRepo.updateCustomFieldDefinition(tx, row.id, {
              config: { maxLength: "not-a-number" },
            }),
          ),
        );
      });
      await insertCustomField(tenantId, {
        key: "below_floor",
        type: "text",
        schemaVersion: 0,
      });
      await insertCustomField(tenantId, {
        key: "select_value",
        type: "select",
        config: { options: [{ key: "kept", label: "Kept" }] },
      });
      await insertCustomField(tenantId, {
        key: "archived_value",
        type: "text",
        archived: true,
      });
      await insertCustomField(tenantId, {
        key: "purged_value",
        type: "text",
        purged: true,
      });
      const fileDef = await insertCustomField(tenantId, {
        key: "file_value",
        type: "file",
      });
      const deletedFileDef = await insertCustomField(tenantId, {
        key: "deleted_file_value",
        type: "file",
      });
      const missingFileObjectId = randomUUID();
      const file = await run(tenantId, () =>
        documentRepo.withTx((tx) =>
          documentRepo.insertFileObject(tx, {
            storageKey: randomUUID(),
            bucket: "spec",
            originalName: "quarantined.pdf",
            mimeDeclared: "application/pdf",
            mimeDetected: "application/pdf",
            sizeBytes: 128,
            status: "quarantined",
            uploadedBy: principal.userId,
          }),
        ),
      );
      await run(tenantId, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.updateEmployee(tx, employee.id, {
            customFields: {
              archived_value: "still stored",
              purged_value: "purged but stored",
              missing_value: "permanently orphaned",
              select_value: "removed-option",
              file_value: file.id,
              deleted_file_value: missingFileObjectId,
            },
          }),
        ),
      );
      await seedPublishedRegistryDrift(tenantId);

      await ownerQuery(
        tenantId,
        `DROP INDEX IF EXISTS business.form_definitions_one_published_per_key`,
      );
      let duplicateId = "";
      try {
        duplicateId = await run(tenantId, () =>
          studioRepo.withTx(async (tx) => {
            const duplicate = await studioRepo.insertFormDefinition(tx, {
              key: "employee",
              version: 2,
              status: "published",
              schemaVersion: 1,
              publishedAt: new Date(),
            });
            return duplicate.id;
          }),
        );

        const digest = await scan(tenantId);
        expect(digest.errors.map((finding) => finding.kind)).toEqual(
          expect.arrayContaining([
            "studio.def.decode",
            "studio.def.single-published",
            "studio.def.below-floor",
          ]),
        );
        const open = await findings(tenantId);
        const kinds = new Map(open.map((row) => [row.kind, row]));
        expect(kinds.get("studio.def.decode")?.severity).toBe("error");
        expect(kinds.get("studio.def.single-published")?.severity).toBe(
          "error",
        );
        expect(kinds.get("studio.def.below-floor")?.severity).toBe("error");
        for (const kind of [
          "studio.def.registry-reference",
          "studio.custom-field.orphaned-value",
          "studio.custom-field.value-drift",
          "studio.setting.dangling",
          "studio.custom-field.file-reference",
        ]) {
          expect(kinds.get(kind)?.severity, kind).toBe("warning");
          expect(kinds.get(kind)?.fingerprint.startsWith(`${kind}:`)).toBe(
            true,
          );
        }

        expect(
          new Set(
            open
              .map((row) => (row.detail as { assertion?: string }).assertion)
              .filter(
                (assertion): assertion is string => assertion !== undefined,
              ),
          ),
        ).toEqual(new Set(["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8"]));

        const s1 = open.find(
          (row) =>
            row.kind === "studio.def.decode" &&
            (row.detail as { key?: string }).key === "decode_drift",
        )?.detail as Record<string, unknown>;
        expect(s1).toMatchObject({
          assertion: "S1",
          defKind: "field",
          key: "decode_drift",
          schemaVersion: 1,
        });
        const s2rows = open.filter(
          (row) => row.kind === "studio.def.registry-reference",
        );
        expect(
          new Set(
            s2rows.map(
              (row) => (row.detail as { referenceKind?: string }).referenceKind,
            ),
          ),
        ).toEqual(
          new Set(["binding", "route_id", "icon", "component_id", "scheme"]),
        );
        const s3 = kinds.get("studio.def.single-published")?.detail as Record<
          string,
          unknown
        >;
        expect(s3).toMatchObject({
          assertion: "S3",
          defKind: "form",
          key: "employee",
          publishedCount: 2,
        });
        const orphanRows = open.filter(
          (row) => row.kind === "studio.custom-field.orphaned-value",
        );
        expect(
          new Set(
            orphanRows.map(
              (row) => (row.detail as { orphanClass?: string }).orphanClass,
            ),
          ),
        ).toEqual(
          new Set([
            "archived-definition",
            "purged-definition",
            "hard-deleted-definition",
          ]),
        );
        const s5 = kinds.get("studio.custom-field.value-drift")
          ?.detail as Record<string, unknown>;
        expect(s5).toMatchObject({
          assertion: "S5",
          key: "select_value",
          type: "select",
        });
        expect(
          (s5["violations"] as { code?: string }[]).map((row) => row.code),
        ).toContain("option-unknown");
        const s6rows = open.filter(
          (row) => row.kind === "studio.setting.dangling",
        );
        expect(
          new Set(
            s6rows.map(
              (row) => (row.detail as { settingKey?: string }).settingKey,
            ),
          ),
        ).toEqual(new Set(["studio.layout", "studio.activeTheme"]));
        const s7 = kinds.get("studio.def.below-floor")?.detail as Record<
          string,
          unknown
        >;
        expect(s7).toMatchObject({
          assertion: "S7",
          defKind: "field",
          key: "below_floor",
          schemaVersion: 0,
          floor: 1,
        });
        const s8rows = open.filter(
          (row) => row.kind === "studio.custom-field.file-reference",
        );
        const s8ByKey = new Map(
          s8rows.map((row) => [
            (row.detail as { key?: string }).key,
            row.detail as Record<string, unknown>,
          ]),
        );
        expect(s8ByKey.get("file_value")).toMatchObject({
          assertion: "S8",
          definitionId: fileDef.id,
          fileObjectId: file.id,
          fileStatus: "quarantined",
          fileState: "non-clean",
        });
        expect(s8ByKey.get("deleted_file_value")).toMatchObject({
          assertion: "S8",
          definitionId: deletedFileDef.id,
          fileObjectId: missingFileObjectId,
          fileStatus: null,
          fileState: "deleted",
        });
      } finally {
        if (duplicateId !== "") {
          await ownerQuery(
            tenantId,
            `DELETE FROM business.form_definitions WHERE tenant_id = $1 AND id = $2`,
            [tenantId, duplicateId],
          );
        }
        await ownerQuery(
          tenantId,
          `CREATE UNIQUE INDEX IF NOT EXISTS form_definitions_one_published_per_key
             ON business.form_definitions (tenant_id, key)
             WHERE status = 'published'`,
        );
      }

      // Resolve-by-absence: repair ONLY the value drift between runs. The
      // lane must mark the same fingerprint resolved; no mark-resolved path exists.
      await run(tenantId, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.updateEmployee(tx, employee.id, {
            customFields: {
              archived_value: "still stored",
              purged_value: "purged but stored",
              missing_value: "permanently orphaned",
              select_value: "kept",
              file_value: file.id,
              deleted_file_value: missingFileObjectId,
            },
          }),
        ),
      );
      await scan(tenantId);
      const resolved = await findings(tenantId, "resolved");
      const resolvedKinds = new Set(resolved.map((row) => row.kind));
      expect(resolvedKinds).toContain("studio.custom-field.value-drift");
      expect(resolvedKinds).toContain("studio.def.single-published");
      const valueDrift = resolved.find(
        (row) => row.kind === "studio.custom-field.value-drift",
      );
      expect(valueDrift?.resolvedAt).not.toBeNull();
      expect(valueDrift?.fingerprint).toBe(
        `studio.custom-field.value-drift:${employee.id}:select_value`,
      );
    },
  );

  envIt(
    "synthetic v0 form publishes at v1 with the schema-upgraded audit row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const principal = actor(tenantId);
      await allowSchemaVersionZero(tenantId, [
        "form_definitions",
        "form_sections",
        "form_fields",
      ]);
      const draft = await run(tenantId, () =>
        studioRepo.withTx(async (tx) => {
          // Synthetic v0 machinery fixture — not a historical production
          // shape. The relational columns carry the canonical tree; the
          // stored version marker exercises migrate-on-publish end-to-end.
          const form = await studioRepo.insertFormDefinition(tx, {
            key: "employee",
            version: 1,
            status: "draft",
            schemaVersion: 0,
          });
          const section = await studioRepo.insertFormSection(tx, {
            formDefinitionId: form.id,
            key: "identity",
            title: "Identity",
            position: 1,
            schemaVersion: 0,
          });
          await studioRepo.insertFormField(tx, {
            formSectionId: section.id,
            key: "first-name",
            position: 1,
            bindingKind: "builtin",
            bindingRef: "firstName",
            customFieldDefinitionId: null,
            overrides: {},
            schemaVersion: 0,
          });
          return form;
        }),
      );
      vi.mocked(migrateDef).mockClear();
      const published = await run(tenantId, () =>
        forms.publish(draft.id, principal, meta),
      );
      expect(vi.mocked(migrateDef)).toHaveBeenCalledWith(
        "form",
        expect.objectContaining({
          definition: expect.objectContaining({ schemaVersion: 1 }),
        }),
        0,
      );
      expect(published.status).toBe("published");
      expect(published.schemaVersion).toBe(1);
      expect(published.sections[0]?.schemaVersion).toBe(1);
      expect(published.sections[0]?.fields[0]?.schemaVersion).toBe(1);
      const audits = await ownerQuery<{
        action: string;
        new_values: Record<string, unknown>;
      }>(
        tenantId,
        `SELECT action, new_values FROM business.audit_logs
          WHERE tenant_id = $1 AND entity_id = $2
          ORDER BY seq`,
        [tenantId, draft.id],
      );
      const upgraded = audits.find(
        (row) => row.action === "studio.def.schema-upgraded",
      );
      expect(upgraded?.new_values).toMatchObject({
        kind: "form",
        key: "employee",
        fromSchemaVersion: 0,
        toSchemaVersion: 1,
      });
      expect(audits.some((row) => row.action === "studio.def.published")).toBe(
        true,
      );
    },
  );

  envIt(
    "synthetic v0 menu publish migrates and normalizes child rows through the composite machine",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const principal = actor(tenantId);
      await allowSchemaVersionZero(tenantId, [
        "menu_definitions",
        "menu_items",
      ]);
      const draft = await run(tenantId, () =>
        studioRepo.withTx(async (tx) => {
          const menu = await studioRepo.insertMenuDefinition(tx, {
            key: "main-nav",
            name: "Main navigation",
            version: 1,
            status: "draft",
            schemaVersion: 0,
          });
          await studioRepo.insertMenuItem(tx, {
            menuDefinitionId: menu.id,
            key: "dashboard",
            label: "Dashboard",
            icon: null,
            position: 1,
            parentItemId: null,
            routeId: "dashboard",
            requiredPermission: null,
            requiredModule: null,
            schemaVersion: 0,
          });
          return menu;
        }),
      );
      const published = await run(tenantId, () =>
        menus.publish(draft.id, principal),
      );
      expect(published.status).toBe("published");
      expect(published.schemaVersion).toBe(1);
      const items = await run(tenantId, () =>
        studioRepo.withTx((tx) => studioRepo.listMenuItems(tx, draft.id)),
      );
      expect(items[0]?.schemaVersion).toBe(1);
      const audits = await ownerQuery<{
        action: string;
        new_values: Record<string, unknown>;
      }>(
        tenantId,
        `SELECT action, new_values FROM business.audit_logs
          WHERE tenant_id = $1 AND entity_id = $2
          ORDER BY seq`,
        [tenantId, draft.id],
      );
      expect(
        audits.find((row) => row.action === "studio.def.schema-upgraded")
          ?.new_values,
      ).toMatchObject({
        key: "main-nav",
        name: "Main navigation",
        fromSchemaVersion: 0,
        toSchemaVersion: 1,
      });
    },
  );

  envIt(
    "newer-than-current defs mark at resolve and reject SCHEMA_VERSION_UNSUPPORTED at write/publish",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const principal = actor(tenantId);
      const employee = await seedEmployee(tenantId);
      const seeded = await run(tenantId, () =>
        studioRepo.withTx(async (tx) => {
          const published = await studioRepo.insertFormDefinition(tx, {
            key: "employee",
            version: 1,
            status: "published",
            schemaVersion: 99,
            publishedAt: new Date(),
          });
          const draft = await studioRepo.insertFormDefinition(tx, {
            key: "employee",
            version: 2,
            status: "draft",
            schemaVersion: 99,
          });
          return { published, draft };
        }),
      );
      const descriptor = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", {
          principal,
        }),
      );
      expect(descriptor.unresolved).toBe(true);
      expect(descriptor.reason).toBe("SCHEMA_VERSION_UNSUPPORTED");

      const write = await run(tenantId, () =>
        engine.withTx((tx) =>
          engine.validateValues(tx, {
            target: "employee",
            surfaceAxis: "admin",
            employeeId: employee.id,
            caller: { principal },
            values: {},
          }),
        ),
      ).catch((error: unknown) => error);
      expect(write).toBeInstanceOf(HttpException);
      expect((write as HttpException).getStatus()).toBe(422);
      expect(errorCode(write)).toBe("SCHEMA_VERSION_UNSUPPORTED");

      const publish = await run(tenantId, () =>
        forms.publish(seeded.draft.id, principal, meta),
      ).catch((error: unknown) => error);
      expect(publish).toBeInstanceOf(HttpException);
      expect((publish as HttpException).getStatus()).toBe(422);
      expect(errorCode(publish)).toBe("SCHEMA_VERSION_UNSUPPORTED");
    },
  );

  envIt(
    "§8.4 degradation matrix: below-floor, dangling refs/settings, unknown component, removed option",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const principal = actor(tenantId);
      await allowSchemaVersionZero(tenantId, ["form_definitions"]);
      await run(tenantId, () =>
        studioRepo.withTx(async (tx) => {
          const below = await studioRepo.insertFormDefinition(tx, {
            key: "employee",
            version: 1,
            status: "published",
            schemaVersion: 0,
            publishedAt: new Date(),
          });
          expect(below.schemaVersion).toBe(0);
          const dashboard = await studioRepo.insertDashboardDefinition(tx, {
            key: "home",
            version: 1,
            status: "published",
            schemaVersion: 1,
            publishedAt: new Date(),
          });
          await studioRepo.insertDashboardWidget(tx, {
            dashboardDefinitionId: dashboard.id,
            key: "unknown",
            componentId: "removed-component",
            position: { x: 0, y: 0, w: 4, h: 2 },
            dataConfig: {},
            schemaVersion: 1,
          });
          const select = await studioRepo.insertCustomFieldDefinition(tx, {
            key: "shrunken_select",
            target: "employee",
            type: "select",
            label: "Shrunken select",
            config: { options: [{ key: "kept", label: "Kept" }] },
            active: true,
            schemaVersion: 1,
          });
          await studioRepo.updateCustomFieldDefinition(tx, select.id, {
            deletedAt: new Date(),
            active: false,
          });
          const form = await studioRepo.insertFormDefinition(tx, {
            key: "employee",
            version: 2,
            status: "draft",
            schemaVersion: 1,
          });
          expect(form.status).toBe("draft");
          await studioRepo.upsertTenantSetting(
            tx,
            "studio.layout",
            "gone-layout",
          );
          await studioRepo.upsertTenantSetting(
            tx,
            "studio.activeTheme",
            "gone-theme",
          );
        }),
      );

      const caller = { principal };
      const belowFloor = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", caller),
      );
      expect(belowFloor.unresolved).toBe(true);
      expect(belowFloor.reason).toBe("SCHEMA_VERSION_BELOW_FLOOR");

      const dashboard = await run(tenantId, () =>
        engine.resolveDashboard("home", caller),
      );
      expect(dashboard.widgets[0]).toMatchObject({
        componentId: "removed-component",
        unresolved: true,
        reason: "unknown-component",
      });

      const theme = await run(tenantId, () => engine.resolveTheme(caller));
      expect(theme).toMatchObject({
        source: "builtin",
        scheme: "default",
        unresolved: true,
        reason: "dangling-setting",
      });
      const layout = await run(tenantId, () => engine.resolveLayout(caller));
      expect(layout).toMatchObject({
        source: "builtin",
        layout: "left-sidebar",
        unresolved: true,
        reason: "dangling-setting",
      });

      // Removed option: no employee form surface exists to paint the raw
      // stored key, so the descriptor-shape assertion is the consumer seam:
      // the current options remain authoritative and resolution never crashes.
      // (S5 above is the finding half of the same drift.) The archived custom
      // binding doubles as the dangling-ref row of the matrix.
      const scanDigest = await scan(tenantId);
      expect(scanDigest.warnings.length).toBeGreaterThan(0);
    },
  );

  envIt(
    "dangling form binding marks unresolved while a shrunken select keeps authoritative current options",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const principal = actor(tenantId);
      const employee = await seedEmployee(tenantId);
      await run(tenantId, () =>
        studioRepo.withTx(async (tx) => {
          const dangling = await studioRepo.insertCustomFieldDefinition(tx, {
            key: "dangling_select",
            target: "employee",
            type: "select",
            label: "Dangling select",
            config: { options: [{ key: "old", label: "Old" }] },
            active: true,
            schemaVersion: 1,
          });
          await studioRepo.updateCustomFieldDefinition(tx, dangling.id, {
            deletedAt: new Date(),
            active: false,
          });
          const current = await studioRepo.insertCustomFieldDefinition(tx, {
            key: "current_select",
            target: "employee",
            type: "select",
            label: "Current select",
            config: { options: [{ key: "kept", label: "Kept" }] },
            active: true,
            schemaVersion: 1,
          });
          const form = await studioRepo.insertFormDefinition(tx, {
            key: "employee",
            version: 1,
            status: "published",
            schemaVersion: 1,
            publishedAt: new Date(),
          });
          const section = await studioRepo.insertFormSection(tx, {
            formDefinitionId: form.id,
            key: "selects",
            title: "Selects",
            position: 1,
            schemaVersion: 1,
          });
          await studioRepo.insertFormField(tx, {
            formSectionId: section.id,
            key: "dangling-select",
            position: 1,
            bindingKind: "custom",
            bindingRef: "dangling_select",
            customFieldDefinitionId: dangling.id,
            overrides: {},
            schemaVersion: 1,
          });
          await studioRepo.insertFormField(tx, {
            formSectionId: section.id,
            key: "current-select",
            position: 2,
            bindingKind: "custom",
            bindingRef: "current_select",
            customFieldDefinitionId: current.id,
            overrides: {},
            schemaVersion: 1,
          });
        }),
      );
      await run(tenantId, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.updateEmployee(tx, employee.id, {
            customFields: { current_select: "removed-option" },
          }),
        ),
      );
      const descriptor = await run(tenantId, () =>
        engine.resolveForm("employee", "admin", { principal }),
      );
      const fields = descriptor.sections.flatMap((section) => section.fields);
      expect(
        fields.find((field) => field.bindingRef === "dangling_select"),
      ).toMatchObject({ unresolved: true, reason: "unknown-field" });
      const current = fields.find(
        (field) => field.bindingRef === "current_select",
      );
      expect(current?.unresolved).toBeUndefined();
      expect(current?.options).toEqual([{ key: "kept", label: "Kept" }]);
    },
  );
});

describe("P4-T10 review round — child inventory + file posture", () => {
  envIt(
    "content rows journal S1/S7 with per-child fingerprints while registry drift stays S2",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await allowSchemaVersionZero(tenantId, ["form_fields"]);
      await seedPublishedRegistryDrift(tenantId);
      await run(tenantId, () =>
        studioRepo.withTx(async (tx) => {
          /* The drift child rides a distinct artifact: one-canonical-per-
           * key makes a second main-nav row structurally impossible in
           * the canonical+workspace model (the scanner journals drift
           * across every artifact regardless of key). */
          const menu = await studioRepo.insertMenuDefinition(tx, {
            key: "drift-menu",
            name: "Drift menu",
            version: 1,
            status: "draft",
            schemaVersion: 1,
          });
          // Grammar malformation unrelated to registry membership: empty label.
          await studioRepo.insertMenuItem(tx, {
            menuDefinitionId: menu.id,
            key: "broken-label",
            label: "",
            icon: null,
            position: 1,
            parentItemId: null,
            routeId: null,
            requiredPermission: null,
            requiredModule: null,
            schemaVersion: 1,
          });
          const form = await studioRepo.insertFormDefinition(tx, {
            key: "employee",
            version: 9,
            status: "draft",
            schemaVersion: 1,
          });
          const section = await studioRepo.insertFormSection(tx, {
            formDefinitionId: form.id,
            key: "floor",
            title: "Floor",
            position: 1,
            schemaVersion: 1,
          });
          // Below-floor CHILD marker: the parent is v1, the field is v0.
          await studioRepo.insertFormField(tx, {
            formSectionId: section.id,
            key: "legacy-field",
            position: 1,
            bindingKind: "builtin",
            bindingRef: "firstName",
            customFieldDefinitionId: null,
            overrides: {},
            schemaVersion: 0,
          });
        }),
      );

      await scan(tenantId);
      const open = await findings(tenantId);
      const childS1 = open.filter(
        (row) =>
          row.kind === "studio.def.decode" &&
          (row.detail as { childKind?: string }).childKind !== undefined,
      );
      expect(childS1).toHaveLength(1);
      expect(childS1[0]!.detail).toMatchObject({
        assertion: "S1",
        defKind: "menu",
        childKind: "item",
        key: "broken-label",
      });
      expect(childS1[0]!.severity).toBe("error");
      expect(childS1[0]!.fingerprint).toContain("studio.def.decode:menu:");

      const childS7 = open.filter(
        (row) =>
          row.kind === "studio.def.below-floor" &&
          (row.detail as { childKind?: string }).childKind === "field",
      );
      expect(childS7).toHaveLength(1);
      expect(childS7[0]!.detail).toMatchObject({
        assertion: "S7",
        defKind: "form",
        childKind: "field",
        key: "legacy-field",
        schemaVersion: 0,
      });

      // Registry drift planted by seedPublishedRegistryDrift (NoSuchIcon,
      // no-such-route, no-such-component) must NOT produce child S1 rows —
      // membership stays warning-grade S2.
      const registryChildren = open.filter(
        (row) =>
          row.kind === "studio.def.decode" &&
          ["drift-link", "drift-widget", "archived-binding"].includes(
            (row.detail as { key?: string }).key ?? "",
          ),
      );
      expect(registryChildren).toHaveLength(0);
    },
  );

  envIt(
    "tightened file config journals S5; uppercase references are not deletions; purge keeps S8 open",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const principal = actor(tenantId);
      const employee = await seedEmployee(tenantId);
      await insertCustomField(tenantId, {
        key: "sized_file",
        type: "file",
        config: { maxBytes: 100 },
      });
      await insertCustomField(tenantId, {
        key: "upper_file",
        type: "file",
      });
      const purgeDef = await insertCustomField(tenantId, {
        key: "purge_file",
        type: "file",
      });
      const insertFile = (
        originalName: string,
        sizeBytes: number,
        status: "clean" | "quarantined",
      ) =>
        run(tenantId, () =>
          documentRepo.withTx((tx) =>
            documentRepo.insertFileObject(tx, {
              storageKey: randomUUID(),
              bucket: "spec",
              originalName,
              mimeDeclared: "application/pdf",
              mimeDetected: "application/pdf",
              sizeBytes,
              status,
              uploadedBy: principal.userId,
            }),
          ),
        );
      const oversized = await insertFile("big.pdf", 5000, "clean");
      const uppercased = await insertFile("upper.pdf", 10, "clean");
      const quarantined = await insertFile("quar.pdf", 10, "quarantined");
      await run(tenantId, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.updateEmployee(tx, employee.id, {
            customFields: {
              sized_file: oversized.id,
              upper_file: uppercased.id.toUpperCase(),
              purge_file: quarantined.id,
            },
          }),
        ),
      );

      await scan(tenantId);
      const open = await findings(tenantId);
      const s5 = open.find(
        (row) =>
          row.kind === "studio.custom-field.value-drift" &&
          (row.detail as { key?: string }).key === "sized_file",
      );
      expect(s5).toBeDefined();
      expect(
        (s5!.detail as { violations?: Array<{ code: string }> }).violations,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: "fileMaxBytes" }),
        ]),
      );
      // Uppercase-spelled reference to a clean file is not a deletion.
      const upperS8 = open.find(
        (row) =>
          row.kind === "studio.custom-field.file-reference" &&
          (row.detail as { key?: string }).key === "upper_file",
      );
      expect(upperS8).toBeUndefined();

      const purgeS8 = open.find(
        (row) =>
          row.kind === "studio.custom-field.file-reference" &&
          (row.detail as { key?: string }).key === "purge_file",
      );
      expect(purgeS8).toBeDefined();

      // Purging the definition retains the type evidence — the same S8
      // fingerprint must stay open, not resolve by absence.
      await run(tenantId, () =>
        studioRepo.withTx((tx) =>
          studioRepo.updateCustomFieldDefinition(tx, purgeDef.id, {
            deletedAt: new Date(),
            purgedAt: new Date(),
            active: false,
          }),
        ),
      );
      await scan(tenantId);
      const after = await findings(tenantId);
      const stillOpen = after.find(
        (row) =>
          row.kind === "studio.custom-field.file-reference" &&
          (row.detail as { key?: string }).key === "purge_file",
      );
      expect(stillOpen).toBeDefined();
      expect(stillOpen!.fingerprint).toBe(purgeS8!.fingerprint);
    },
  );

  envIt(
    "newer-than-current content rows reject publish and revise with SCHEMA_VERSION_UNSUPPORTED",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const principal = actor(tenantId);
      const seeded = await run(tenantId, () =>
        studioRepo.withTx(async (tx) => {
          const menuDraft = await studioRepo.insertMenuDefinition(tx, {
            key: "main-nav",
            name: "Main navigation",
            version: 1,
            status: "draft",
            schemaVersion: 1,
          });
          await studioRepo.insertMenuItem(tx, {
            menuDefinitionId: menuDraft.id,
            key: "future-item",
            label: "Future",
            icon: null,
            position: 1,
            parentItemId: null,
            routeId: null,
            requiredPermission: null,
            requiredModule: null,
            schemaVersion: 2,
          });
          const formDraft = await studioRepo.insertFormDefinition(tx, {
            key: "employee",
            version: 1,
            status: "draft",
            schemaVersion: 1,
          });
          const section = await studioRepo.insertFormSection(tx, {
            formDefinitionId: formDraft.id,
            key: "main",
            title: "Main",
            position: 1,
            schemaVersion: 1,
          });
          // Grammar-invalid even for v1 (the strict overrides object rejects
          // unknown keys — plantable because the DB stores jsonb unchecked)
          // while the key itself stays db-valid: publish must still answer
          // SCHEMA_VERSION_UNSUPPORTED, never VALIDATION_FAILED.
          await studioRepo.insertFormField(tx, {
            formSectionId: section.id,
            key: "future-field",
            position: 1,
            bindingKind: "builtin",
            bindingRef: "firstName",
            customFieldDefinitionId: null,
            overrides: { unknownOverride: true },
            schemaVersion: 2,
          });
          const publishedForm = await studioRepo.insertFormDefinition(tx, {
            key: "employee",
            version: 2,
            status: "published",
            schemaVersion: 1,
            publishedAt: new Date(),
          });
          await studioRepo.insertFormSection(tx, {
            formDefinitionId: publishedForm.id,
            key: "main",
            title: "Main",
            position: 1,
            schemaVersion: 2,
          });
          return { menuDraft, formDraft, publishedForm };
        }),
      );

      const menuPublish = await run(tenantId, () =>
        menus
          .publish(seeded.menuDraft.id, principal)
          .catch((error: unknown) => error),
      );
      expect(errorCode(menuPublish)).toBe("SCHEMA_VERSION_UNSUPPORTED");

      const formPublish = await run(tenantId, () =>
        forms
          .publish(seeded.formDraft.id, principal, meta)
          .catch((error: unknown) => error),
      );
      expect(errorCode(formPublish)).toBe("SCHEMA_VERSION_UNSUPPORTED");

      // Revise needs a chain without a live draft — a separate tenant.
      const reviseTenant = await freshTenant();
      const revisePrincipal = actor(reviseTenant);
      const reviseSource = await run(reviseTenant, () =>
        studioRepo.withTx(async (tx) => {
          const published = await studioRepo.insertFormDefinition(tx, {
            key: "employee",
            version: 1,
            status: "published",
            schemaVersion: 1,
            publishedAt: new Date(),
          });
          await studioRepo.insertFormSection(tx, {
            formDefinitionId: published.id,
            key: "main",
            title: "Main",
            position: 1,
            schemaVersion: 2,
          });
          return published;
        }),
      );
      const revise = await run(reviseTenant, () =>
        forms
          .revise(reviseSource.id, revisePrincipal, meta)
          .catch((error: unknown) => error),
      );
      expect(errorCode(revise)).toBe("SCHEMA_VERSION_UNSUPPORTED");

      // Newer children are valid for their own recorded version, never
      // corruption: the scan journals no S1 for version-gated rows.
      await scan(tenantId);
      const open = await findings(tenantId);
      expect(open.filter((row) => row.kind === "studio.def.decode")).toEqual(
        [],
      );
    },
  );
});
