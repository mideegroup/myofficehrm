import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { ExecutionContext, INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { insertFileObject } from "@myofficehrm/db-business";
import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import { EmployeeController } from "./hrm/employee/employee.controller.js";
import { AuthGuard } from "./shared/auth/auth.guard.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { AuthTokenService } from "./shared/auth/auth.tokens.js";
import { REQUIRED_PERMISSIONS_KEY } from "./shared/auth/decorators.js";
import type { AuthPrincipal, ScopedGrant } from "./shared/auth/principal.js";
import { normalizeEmail } from "./shared/auth/password-policy.js";
import type { UserRow } from "./shared/auth/rows.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import { EmployeeRepository } from "./shared/employee/employee.repository.js";
import { OrgRepository } from "./shared/org/org.repository.js";
import type { RequestWithId } from "./shared/request-id/request-id.interceptor.js";
import { StudioRepository } from "./shared/studio/studio.repository.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
  TEST_STRANGER_PRINCIPAL_ID,
} from "./shared/testing/principal-fixtures.js";
import { StudioFieldsController } from "./studio/studio-fields.controller.js";
import { deleteTenantFixtureRows } from "./shared/testing/owner-fixture-teardown.js";
import {
  mintTenantAccess,
  specAccountPortsModule,
} from "./shared/testing/tenant-access-fixtures.js";

/** adr/0008 — the platform-session directory double the guard reads. */
const specPorts = specAccountPortsModule();

/**
 * P4-T4 acceptance surface — the DB-gated proofs the card names:
 *
 *  • §4.2 through the real EmployeeController PATCH handler (zod parse +
 *    service + engine + row lock), not a direct engine call: unbound,
 *    hidden, read-only, group-denied and foreign-uploader file writes all
 *    surface the verbatim issue codes inside the 422 envelope;
 *  • GET /employees/:id reads are axis+group filtered and non-owner
 *    grouped exposure lands `employee.customfield.read`;
 *  • of two concurrent different-key PATCHes one lands and the other
 *    gets the `02` §10.1 conflict; its retry keeps both values — the
 *    merged-blob non-clobber proof;
 *  • `/studio/fields` deny matrix on every verb through the real guard +
 *    controller metadata.
 *
 * DB-gated on BUSINESS+CATALOG; tenants are random per case and fixture
 * teardown walks studio → people → org/auth like the sibling suites.
 */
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
let employeeController: EmployeeController;
let employeeRepo: EmployeeRepository;
let studioRepo: StudioRepository;
let orgRepo: OrgRepository;
let authRepo: AuthRepository;
let tokens: AuthTokenService;
let guard: AuthGuard;

const tenantIds: string[] = [];
const seededUsers: { tenantId: string; userId: string }[] = [];
const seededRoleIds: string[] = [];
const seededPermissionIds: string[] = [];

async function freshTenant(): Promise<string> {
  const id = randomUUID();
  tenantIds.push(id);
  await run(id, () => seedActorPrincipalFixtures(authRepo));
  return id;
}

async function boot(): Promise<INestApplicationContext> {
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
    imports: [
      SharedModule,
      HrmModule,
      StudioModule,
      SpecCryptoModule,
      specPorts.module,
    ],
  })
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

function actor(
  tenantId: string,
  extra: {
    permissions?: string[];
    roles?: string[];
    userId?: string;
    grants?: ScopedGrant[];
  } = {},
): AuthPrincipal {
  const permissions = new Set(
    extra.permissions ?? [
      "employee:read",
      "employee:write",
      "identity:read",
      "identity:write",
    ],
  );
  return {
    userId: (extra.userId ?? TEST_ACTOR_PRINCIPAL_ID) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "p4t4@example.invalid",
      displayName: "P4T4 Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set(extra.roles ?? []),
    scope: {
      grants: extra.grants ?? [
        {
          roleKey: "spec",
          keys: permissions,
          scopeType: "all",

          scopeDepartmentId: null,
          scopeLocationId: null,
          scopeManagerId: null,
          scopeGroupId: null,
        },
      ],
    },
  };
}

function adminActor(tenantId: string, extra: Parameters<typeof actor>[1] = {}) {
  return actor(tenantId, { roles: ["tenant-admin"], ...extra });
}

function request(): RequestWithId {
  return {
    ip: "203.0.113.44",
    headers: { "user-agent": "studio-fields-spec/1.0" },
    get: () => undefined,
  } as unknown as RequestWithId;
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
): Promise<HttpException> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  if (code !== undefined) expect(errorCode(err)).toBe(code);
  return err as HttpException;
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

async function seedEmployee(tenantId: string) {
  return run(tenantId, () =>
    employeeRepo.withTx((tx) =>
      employeeRepo.insertEmployee(tx, {
        firstName: "P4",
        lastName: `Spec-${randomUUID().slice(0, 8)}`,
        status: "active",
      }),
    ),
  );
}

interface FieldSeed {
  key: string;
  type: string;
  fieldGroup?: string;
  config?: unknown;
  overrides?: unknown;
}

async function seedPublishedForm(
  tenantId: string,
  fields: readonly FieldSeed[],
  sectionVisibility?: unknown,
) {
  return run(tenantId, () =>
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
        ...(sectionVisibility === undefined
          ? {}
          : { visibility: sectionVisibility }),
        schemaVersion: 1,
      });
      let position = 1;
      for (const field of fields) {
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
        await studioRepo.insertFormField(tx, {
          formSectionId: section.id,
          key: `f-${field.key.replace(/_/g, "-")}`,
          position: position++,
          bindingKind: "custom",
          bindingRef: field.key,
          customFieldDefinitionId: atom.id,
          overrides: field.overrides ?? {},
          schemaVersion: 1,
        });
      }
    }),
  );
}

async function seedUserAndToken(
  tenantId: string,
): Promise<{ user: UserRow; accessToken: string }> {
  const email = `p4-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      platformUserId: randomUUID(),
      displayName: "P4T4 Guard User",
      status: "active",
    }),
  );
  seededUsers.push({ tenantId, userId: user.id });
  const { accessToken } = await run(tenantId, () =>
    mintTenantAccess(
      { authRepo, tokens, directory: specPorts.directory },
      { tenantId, userId: user.id, accountId: user.platformUserId! },
    ),
  );
  return { user, accessToken };
}

async function grantPermission(
  tenantId: string,
  userId: string,
  key: string,
): Promise<void> {
  const role = await run(tenantId, () =>
    authRepo.createRole({
      key: `spec-${key}-${randomUUID().slice(0, 8)}`,
      name: `Spec ${key}`,
    }),
  );
  seededRoleIds.push(role.id);
  const permission = await run(tenantId, () =>
    authRepo.createPermission({ key }),
  );
  seededPermissionIds.push(permission.id);
  await run(tenantId, async () => {
    await authRepo.grantPermissionToRole(role.id, permission.id);
    await authRepo.assignUserRole({ userId, roleId: role.id });
  });
}

function guardCtx(
  request: Record<string, unknown>,
  handler?: (...args: never[]) => unknown,
): ExecutionContext {
  return {
    getHandler: () => handler ?? (() => {}),
    getClass: () => StudioFieldsController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await boot();
  context = app.get(TenantContext);
  employeeController = app.get(EmployeeController);
  employeeRepo = app.get(EmployeeRepository);
  studioRepo = app.get(StudioRepository);
  orgRepo = app.get(OrgRepository);
  authRepo = app.get(AuthRepository);
  tokens = app.get(AuthTokenService);
  guard = app.get(AuthGuard);
});

afterAll(async () => {
  if (!DB) return;
  try {
    for (const tenantId of tenantIds) {
      await run(tenantId, async () => {
        await studioRepo.withTx((tx) => studioRepo.purgeStudioData(tx));
        await employeeRepo.withTx((tx) => employeeRepo.purgeEmployeeData(tx));
        await deleteTenantFixtureRows([tenantId]);
        for (const id of seededRoleIds) await authRepo.deleteRole(id);
        for (const id of seededPermissionIds)
          await authRepo.deletePermission(id);
        await orgRepo.withTx((tx) => orgRepo.purgeOrgData(tx));
        await authRepo.deleteAllEvents();
      });
    }
  } finally {
    await app?.close();
  }
});

/** `02` §10.1 — the token the employee PATCH requires. */
async function versionOf(tenantId: string, id: string): Promise<number> {
  const row = await run(tenantId, () =>
    employeeRepo.withTx((tx) => employeeRepo.findEmployeeById(tx, id)),
  );
  return row!.rowversion;
}

describe("P4-T4 employee customFields — real PATCH/GET handler end-to-end", () => {
  async function seedAcceptanceForm(tenantId: string) {
    await seedPublishedForm(tenantId, [
      { key: "free_text", type: "text" },
      { key: "second_text", type: "text" },
      { key: "hidden_toggle", type: "boolean" },
      {
        key: "hidden_dependent",
        type: "text",
        overrides: {
          visibility: { op: "eq", field: "f-hidden-toggle", value: true },
        },
      },
      { key: "locked_text", type: "text", overrides: { readOnly: true } },
      { key: "grouped_secret", type: "text", fieldGroup: "identity" },
      { key: "contract_scan", type: "file" },
      { key: "home_dept", type: "department-ref" },
    ]);
  }

  envIt(
    "§4.2 rejects hidden/read-only/unbound/group-denied/foreign-uploader through the real PATCH handler",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedAcceptanceForm(tenantId);
      const employee = await seedEmployee(tenantId);
      const writer = adminActor(tenantId);
      const patch = (body: object, principal = writer) =>
        run(tenantId, async () =>
          employeeController.update(
            principal,
            employee.id,
            {
              ...body,
              expectedRowversion: await versionOf(tenantId, employee.id),
            },
            request(),
          ),
        );

      for (const [values, code] of [
        [{ ghost_key: "x" }, "unbound-field"],
        [{ hidden_dependent: "x" }, "hidden-field"],
        [{ locked_text: "x" }, "read-only-field"],
      ] as const) {
        const err = await expectHttpError(
          patch({ customFields: values }),
          422,
          "VALIDATION_FAILED",
        );
        expect(detailCodes(err)).toContain(code);
      }

      const noIdentityWrite = adminActor(tenantId, {
        permissions: ["employee:read", "employee:write", "identity:read"],
      });
      const grouped = await expectHttpError(
        patch({ customFields: { grouped_secret: "x" } }, noIdentityWrite),
        422,
        "VALIDATION_FAILED",
      );
      expect(detailCodes(grouped)).toContain("group-denied");

      const writerId = randomUUID();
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
      const fileErr = await expectHttpError(
        patch(
          { customFields: { contract_scan: foreignFile.id } },
          adminActor(tenantId, { userId: writerId }),
        ),
        422,
        "VALIDATION_FAILED",
      );
      expect(detailCodes(fileErr)).toContain("bad-value-type");

      const archivedDept = await seedDepartment(tenantId, { archived: true });
      const deptErr = await expectHttpError(
        patch({ customFields: { home_dept: archivedDept.id } }),
        422,
        "VALIDATION_FAILED",
      );
      expect(detailCodes(deptErr)).toContain("bad-value-type");
    },
  );

  envIt(
    "write-only grouped edits fail closed on protected rule inputs instead of evaluating them server-side",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      /* The editor holds identity:write but NOT identity:read — a grouped
       * field they can write but cannot read. write-only-via-axis is
       * schema-invalid (write ⊆ read), so the group grant is the only way
       * this state exists with valid config. */
      await seedPublishedForm(tenantId, [
        { key: "protected_input", type: "text", fieldGroup: "identity" },
        {
          key: "write_only_target",
          type: "text",
          fieldGroup: "identity",
          overrides: {
            visibility: { op: "eq", field: "f-protected-input", value: "x" },
          },
        },
        {
          // Literally hidden (no rule inputs) with a read-only rule on the
          // protected sibling: §4.2 checks visibility before read-only, so
          // the denial must be hidden-field even though the read-only
          // dependency is also unevaluable for this editor.
          key: "write_only_hidden",
          type: "text",
          fieldGroup: "identity",
          overrides: {
            visibility: false,
            readOnly: { op: "eq", field: "f-protected-input", value: "x" },
          },
        },
      ]);
      const employee = await seedEmployee(tenantId);
      const patch = (body: object, principal: AuthPrincipal) =>
        run(tenantId, async () =>
          employeeController.update(
            principal,
            employee.id,
            {
              ...body,
              expectedRowversion: await versionOf(tenantId, employee.id),
            },
            request(),
          ),
        );

      // Server-side the visibility rule is SATISFIED — without the pruning
      // gate the edit would evaluate against the protected value and land.
      await patch(
        { customFields: { protected_input: "x" } },
        adminActor(tenantId),
      );

      const writeOnlyEditor = adminActor(tenantId, {
        permissions: ["employee:read", "employee:write", "identity:write"],
      });
      const err = await expectHttpError(
        patch({ customFields: { write_only_target: "x" } }, writeOnlyEditor),
        422,
        "VALIDATION_FAILED",
      );
      expect(detailCodes(err)).toContain("hidden-field");

      // The literally-hidden field's read-only rule references the protected
      // sibling — which the stored record SATISFIES — yet visibility wins
      // per §4.2: the denial is hidden-field, never read-only-field.
      const hiddenErr = await expectHttpError(
        patch({ customFields: { write_only_hidden: "x" } }, writeOnlyEditor),
        422,
        "VALIDATION_FAILED",
      );
      expect(detailCodes(hiddenErr)).toContain("hidden-field");
      expect(detailCodes(hiddenErr)).not.toContain("read-only-field");

      const row = await run(tenantId, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.findEmployeeById(tx, employee.id),
        ),
      );
      expect(row?.customFields).not.toHaveProperty("write_only_target");
      expect(row?.customFields).not.toHaveProperty("write_only_hidden");
    },
  );

  envIt(
    "ordered section rules over type-invalid candidate values yield per-field denials, never a 500",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      /* The reviewer's scenario: the editor reads amount (compensation:read)
       * but cannot write it; note is writable yet its read-only rule
       * references an unreadable identity sibling. The section visibility
       * rule is an ordered comparison over amount — evaluating it against
       * the submitted STRING "10" throws inside the candidate-record
       * evaluation, which must surface as per-field denials, not a 500. */
      await seedPublishedForm(
        tenantId,
        [
          { key: "amount", type: "number", fieldGroup: "compensation" },
          {
            key: "note",
            type: "text",
            overrides: {
              readOnly: { op: "eq", field: "f-secret-id", value: "x" },
            },
          },
          { key: "secret_id", type: "text", fieldGroup: "identity" },
        ],
        { op: "gt", field: "f-amount", value: 0 },
      );
      const employee = await seedEmployee(tenantId);
      const editor = adminActor(tenantId, {
        permissions: [
          "employee:read",
          "employee:write",
          "compensation:read",
          "identity:write",
        ],
      });
      const err = await expectHttpError(
        run(tenantId, async () =>
          employeeController.update(
            editor,
            employee.id,
            {
              customFields: { amount: "10", note: "Reviewed" },
              expectedRowversion: await versionOf(tenantId, employee.id),
            },
            request(),
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
      const details = ((err.getResponse() as Record<string, unknown>)[
        "details"
      ] as {
        path: string;
        code: string;
      }[])!;
      // amount's own denial is unaffected, and note rejects per-field with
      // the evaluation error instead of crashing the whole patch.
      expect(details.find((d) => d.path === "customFields.amount")?.code).toBe(
        "group-denied",
      );
      expect(details.find((d) => d.path === "customFields.note")?.code).toBe(
        "bad-value-type",
      );
      const row = await run(tenantId, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.findEmployeeById(tx, employee.id),
        ),
      );
      expect(row?.customFields ?? {}).not.toHaveProperty("amount");
      expect(row?.customFields ?? {}).not.toHaveProperty("note");
    },
  );

  envIt(
    "successful PATCH writes per-key audit; GET omits denied groups and audits non-owner grouped reads",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedAcceptanceForm(tenantId);
      const employee = await seedEmployee(tenantId);
      const writer = adminActor(tenantId);
      const patched = await run(tenantId, async () =>
        employeeController.update(
          writer,
          employee.id,
          {
            expectedRowversion: await versionOf(tenantId, employee.id),
            customFields: {
              free_text: "alpha",
              grouped_secret: "classified",
            },
          },
          request(),
        ),
      );
      expect(patched.data.item.customFields).toEqual({
        free_text: "alpha",
        grouped_secret: "classified",
      });

      const updateAudits = await run(tenantId, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      const update = updateAudits.find(
        (row) => row.action === "employee.updated",
      );
      expect(update?.changedFields).toEqual(
        expect.arrayContaining([
          "customFields.free_text",
          "customFields.grouped_secret",
        ]),
      );
      expect(update?.changedFields).not.toContain("customFields");
      expect(
        (update?.newValues as Record<string, unknown>)[
          "customFields.free_text"
        ],
      ).toBe("alpha");
      expect(
        (update?.previousValues as Record<string, unknown>)[
          "customFields.free_text"
        ],
      ).toBeNull();

      const noIdentityRead = adminActor(tenantId, {
        permissions: ["employee:read", "employee:write", "identity:write"],
      });
      const filtered = await run(tenantId, () =>
        employeeController.get(noIdentityRead, employee.id, request()),
      );
      expect(filtered.data.customFields).toEqual({ free_text: "alpha" });
      expect(filtered.data.customFields).not.toHaveProperty("grouped_secret");

      const fullReader = adminActor(tenantId);
      const full = await run(tenantId, () =>
        employeeController.get(fullReader, employee.id, request()),
      );
      expect(full.data.customFields).toEqual({
        free_text: "alpha",
        grouped_secret: "classified",
      });
      const audits = await run(tenantId, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      const readAudit = audits.find(
        (row) => row.action === "employee.customfield.read",
      );
      expect(readAudit).toBeDefined();
      expect((readAudit?.newValues as { fields?: string[] }).fields).toEqual([
        "grouped_secret",
      ]);
    },
  );

  envIt(
    "of two concurrent PATCHes on different keys one lands and one conflicts — its retry clobbers nothing",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      await seedAcceptanceForm(tenantId);
      const employee = await seedEmployee(tenantId);
      const writer = adminActor(tenantId);
      const loaded = await versionOf(tenantId, employee.id);
      const save = (
        customFields: Record<string, string>,
        expectedRowversion: number,
      ) =>
        run(tenantId, () =>
          employeeController.update(
            writer,
            employee.id,
            { customFields, expectedRowversion },
            request(),
          ),
        );
      const edits = [{ free_text: "first" }, { second_text: "second" }];
      const settled = await Promise.allSettled(
        edits.map((edit) => save(edit, loaded)),
      );
      const loser = settled.findIndex(({ status }) => status === "rejected");
      expect(settled.map(({ status }) => status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      await expectHttpError(
        Promise.reject((settled[loser] as PromiseRejectedResult).reason),
        409,
        "EMPLOYEE_CONCURRENT_MODIFICATION",
      );
      await save(edits[loser]!, await versionOf(tenantId, employee.id));
      const row = await run(tenantId, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.findEmployeeById(tx, employee.id),
        ),
      );
      expect(row?.customFields).toEqual({
        free_text: "first",
        second_text: "second",
      });
    },
  );
});

describe("P4-T4 /studio/fields deny matrix — real guard + controller metadata", () => {
  const routes: Record<string, string[]> = {
    list: ["studio:read"],
    create: ["studio:write"],
    get: ["studio:read"],
    patch: ["studio:write"],
    deactivate: ["studio:write"],
    activate: ["studio:write"],
    archive: ["studio:archive"],
    restore: ["studio:restore"],
    purge: ["studio:purge"],
    unpurge: ["studio:purge"],
    hardDelete: ["studio:hard-delete"],
  };

  envIt(
    "every verb carries its §9.1 key; unauthenticated 401s, manager/self-shaped and key-less callers 403 on every verb",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = await freshTenant();
      const proto = StudioFieldsController.prototype as unknown as Record<
        string,
        (...args: never[]) => unknown
      >;
      for (const [method, expected] of Object.entries(routes)) {
        const handler = proto[method];
        expect(handler, `${method} missing`).toBeDefined();
        expect(
          Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler as object),
          `${method} metadata`,
        ).toEqual(expected);
      }

      const { user, accessToken } = await seedUserAndToken(tenantId);
      const authed = { headers: { authorization: `Bearer ${accessToken}` } };
      await expectHttpError(
        run(tenantId, () =>
          guard.canActivate(guardCtx({ headers: {} }, proto["list"])),
        ),
        401,
        "UNAUTHENTICATED",
      );

      // No keys at all: every verb denies at the guard.
      for (const method of Object.keys(routes)) {
        await expectHttpError(
          run(tenantId, () =>
            guard.canActivate(guardCtx(authed, proto[method])),
          ),
          403,
          "PERMISSION_DENIED",
        );
      }

      // A manager/self-shaped caller — employee keys but no studio keys —
      // still has no studio authority on any verb (§9.3's matrix row).
      await grantPermission(tenantId, user.id, "employee:read");
      await grantPermission(tenantId, user.id, "employee:write");
      for (const method of Object.keys(routes)) {
        await expectHttpError(
          run(tenantId, () =>
            guard.canActivate(guardCtx(authed, proto[method])),
          ),
          403,
          "PERMISSION_DENIED",
        );
      }

      for (const key of [...new Set(Object.values(routes).flat())]) {
        await grantPermission(tenantId, user.id, key);
      }
      for (const method of Object.keys(routes)) {
        expect(
          await run(tenantId, () =>
            guard.canActivate(guardCtx(authed, proto[method])),
          ),
          `${method} should admit its studio key`,
        ).toBe(true);
      }
    },
  );
});
