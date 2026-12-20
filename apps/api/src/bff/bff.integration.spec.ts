import "reflect-metadata";

import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";
import type { StorageProvider } from "@myofficehrm/sdk";

import { AuthRepository } from "../shared/auth/auth.repository.js";
import type { AuthPrincipal, ScopedGrant } from "../shared/auth/principal.js";
import { normalizeEmail } from "../shared/auth/password-policy.js";
import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../shared/crypto/env-kms.provider.js";
import { TenantDekService } from "../shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../shared/crypto/tenant-key-store.js";
import {
  EMPLOYEE_DOCUMENT_BUCKET,
  StorageProviderMulterEngine,
  type StoredUpload,
} from "../shared/documents/upload-storage.engine.js";
import { STORAGE_PROVIDER } from "../shared/documents/storage-provider.js";
import { EmployeeRepository } from "../shared/employee/employee.repository.js";
import { OrgRepository } from "../shared/org/org.repository.js";
import { StudioRepository } from "../shared/studio/studio.repository.js";
import { TenantContext } from "../shared/tenancy/tenant-context.js";
import { WorkflowRepository } from "../shared/workflows/workflow.repository.js";
import type { RequestWithId } from "../shared/request-id/request-id.interceptor.js";
import type { Request } from "express";
import { EMPLOYEE_ERROR_CODES } from "../hrm/employee/employee.errors.js";
import { ROWSET_ERROR_CODES } from "../hrm/employee/rowset.errors.js";
import { EmployeeService } from "../hrm/employee/employee.service.js";
import { RowsetService } from "../hrm/employee/rowset.service.js";
import { SensitiveService } from "../hrm/employee/sensitive.service.js";
import { DOCUMENT_ERROR_CODES } from "../hrm/documents/document.errors.js";
import { DocumentService } from "../hrm/documents/document.service.js";
import { OrgService } from "../hrm/org/org.service.js";
import { LEAVE_ERROR_CODES } from "../hrm/leave/leave.errors.js";
import { LeaveService } from "../hrm/leave/leave.service.js";
import { WORKFLOW_ERROR_CODES } from "../shared/workflows/workflow.errors.js";
import { EssController } from "./ess.controller.js";
import { EssLeaveController } from "./ess-leave.controller.js";
import { EssMeController } from "./ess-me.controller.js";
import { EssNotificationsController } from "./ess-notifications.controller.js";
import { NOTIFICATION_ERROR_CODES } from "../hrm/notifications/notifications.errors.js";
import { deleteTenantFixtureRows } from "../shared/testing/owner-fixture-teardown.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
} from "../shared/testing/principal-fixtures.js";

/**
 * P2-T11 ESS acceptance suite (`13` §1/§3/§5 + employee-core §10) —
 * the `/bff/v1/` Phase-2 subset on the REAL seam stack: real domain
 * services, the real multer engine + storage provider, real AV drive
 * against the same loopback clamd fake as the documents spec, real
 * RLS. The card's acceptance list:
 *
 *  • `capabilities` advertises EXACTLY the shipped subset.
 *  • `me` resolves the §2.1 link chain; unlinked → `employee: null`.
 *  • `me/profile` GET carries every self-column section (masked bank
 *    included); PATCH writes only `preferredName`/`phone` and denies
 *    every other key per-field (422 — never a silent drop).
 *  • Own contacts/dependants CRUD through the self axis; another
 *    employee's row id → 404.
 *  • Documents: submittable types upload clean through the real AV
 *    pipeline; `contract`/`policy` → 422; `Idempotency-Key` replays
 *    the first mint; sensitive docs are absent from `listOwn` IN THE
 *    QUERY; content issuance 404s another employee's doc and 403s an
 *    own sensitive one.
 *  • `directory` ships the §8.3 subset only (no grouped fields);
 *    `team` answers the `team:read` subtree; non-manager → 403.
 *
 * DB-gated identically to the documents spec.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const tenantA = randomUUID();

const CSV_BYTES = Buffer.from("id,name\n1,Ada\n2,Grace\n", "utf8");

let app: INestApplicationContext;
let context: TenantContext;
let ess: EssController;
let essLeave: EssLeaveController;
let essMe: EssMeController;
let essNotifs: EssNotificationsController;
let leave: LeaveService;
let documents: DocumentService;
let employees: EmployeeService;
let rowset: RowsetService;
let sensitive: SensitiveService;
let org: OrgService;
let orgRepo: OrgRepository;
let employeeRepo: EmployeeRepository;
let studioRepo: StudioRepository;
let authRepo: AuthRepository;
let workflowRepo: WorkflowRepository;
let storage: StorageProvider;
let engine: StorageProviderMulterEngine;
let storageRoot: string;

let clamd: Server | undefined;

function startClamd(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => {
      const received: Buffer[] = [];
      socket.on("data", (chunk: Buffer) => {
        received.push(chunk);
        const buf = Buffer.concat(received);
        if (
          buf.length < 10 ||
          buf.subarray(0, 10).toString("latin1") !== "zINSTREAM\0"
        ) {
          return;
        }
        const payload: Buffer[] = [];
        let offset = 10;
        let terminated = false;
        while (offset + 4 <= buf.length) {
          const len = buf.readUInt32BE(offset);
          if (len === 0) {
            terminated = true;
            break;
          }
          if (offset + 4 + len > buf.length) break;
          payload.push(buf.subarray(offset + 4, offset + 4 + len));
          offset += 4 + len;
        }
        if (!terminated) return;
        socket.end(
          Buffer.concat(payload).includes("EICAR-STANDARD-ANTIVIRUS-TEST-FILE")
            ? "stream: Eicar-Signature FOUND\0"
            : "stream: OK\0",
        );
      });
      socket.on("error", () => {});
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      clamd = server;
      resolve((server.address() as AddressInfo).port);
    });
  });
}

async function bootContext(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { HrmModule }, { BffModule }] = await Promise.all([
    import("../shared/shared.module.js"),
    import("../hrm/hrm.module.js"),
    import("./bff.module.js"),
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
  @Module({
    imports: [SharedModule, HrmModule, BffModule, SpecCryptoModule],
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

const META = {
  ip: "203.0.113.11",
  userAgent: "bff-spec/1.0",
  requestId: randomUUID(),
};

/** Controller-level request stub — `resolveRequestId` only needs
 *  `get()` + the headers/ip meta reads. */
function req(headers: Record<string, string> = {}): Request & RequestWithId {
  return {
    ip: META.ip,
    headers: { "user-agent": META.userAgent, ...headers },
    get: (name: string) => headers[name.toLowerCase()],
  } as unknown as Request & RequestWithId;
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
      "org:write",
      "employee:read",
      "employee:write",
      "employee:create",
      "identity:write",
      "financial:write",
      "documents:read",
      "documents:write",
      "documents:download",
    ],
  );
  return {
    userId: (extra.userId ?? TEST_ACTOR_PRINCIPAL_ID) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "bff-spec@example.invalid",
      displayName: "BFF Spec",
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

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

function errorDetails(error: unknown): unknown {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? (body as Record<string, unknown>)["details"]
    : undefined;
}

function errorDetailList(error: unknown): { path?: unknown; code?: unknown }[] {
  const details = errorDetails(error);
  return Array.isArray(details)
    ? (details as { path?: unknown; code?: unknown }[])
    : [];
}

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code?: string,
): Promise<void> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  if (code !== undefined) expect(errorCode(err)).toBe(code);
}

const num = (prefix: string) =>
  `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();

// ── P3-T7 leave fixtures — the §10.2 surface's seeded spine ────────

const day = (offset: number): string =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

const addDays = (iso: string, n: number): string =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000)
    .toISOString()
    .slice(0, 10);

/** A mid-year Monday with in-year runway both ways — the booking
 *  window every request fixture shares (spill into the unfunded next
 *  period is impossible). */
const midYearMonday = (): string => {
  const jun15 = `${day(0).slice(0, 4)}-06-15`;
  const dow = new Date(`${jun15}T00:00:00Z`).getUTCDay();
  return addDays(jun15, (8 - dow) % 7 || 7);
};

const currentPeriod = () => `${day(0).slice(0, 4)}-01-01`;

/** `leave:write` covering the whole tenant — the ledger/type seed
 *  paths' actor (routes gate the key; services covering by bound). */
function leaveAdmin(tenantId: string): AuthPrincipal {
  return actor(tenantId, { permissions: ["leave:write", "leave:read"] });
}

/** Mon–Fri 8h schedule — the submit-counting fixture. */
async function seedSchedule(tenantId: string) {
  return run(tenantId, () =>
    orgRepo.withTx((tx) =>
      orgRepo.insertWorkSchedule(tx, {
        name: `Spec-${num("S")}`,
        timezone: "Asia/Colombo",
        weeklyPattern: { "1": 8, "2": 8, "3": 8, "4": 8, "5": 8 },
        hoursPerWeek: "40.00",
      }),
    ),
  );
}

async function seedLeaveType(
  tenantId: string,
  extra: {
    unit?: "day" | "hour";
    allowHalfDay?: boolean;
    requiresAttachment?: boolean;
  } = {},
) {
  const created = await run(tenantId, () =>
    leave.createType(
      { code: num("LT"), name: `Type ${num("T")}`, ...extra },
      actor(tenantId),
      META,
    ),
  );
  return created.item;
}

async function postEntitlement(
  tenantId: string,
  opts: { employeeId: string; leaveTypeId: string; amount: number },
) {
  return run(tenantId, () =>
    leave.postEntitlement(
      { ...opts, period: currentPeriod() },
      leaveAdmin(tenantId),
      META,
    ),
  );
}

const seededUserIds: { tenantId: string; userId: string }[] = [];

async function seedUser(tenantId: string) {
  const email = `u-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      platformUserId: randomUUID(),
      displayName: "BFF Spec User",
      status: "active",
    }),
  );
  seededUserIds.push({ tenantId, userId: user.id });
  return user;
}

async function seedOrgRefs(tenantId: string) {
  const a = actor(tenantId);
  const entity = (
    await run(tenantId, () =>
      org.createLegalEntity(
        {
          name: `BFF Entity ${num("E")}`,
          code: num("ENT"),
          country: "LK",
          currencyCode: "LKR",
          timezone: "Asia/Colombo",
        },
        a,
        META,
      ),
    )
  ).item;
  const department = (
    await run(tenantId, () =>
      org.createDepartment(
        {
          name: `BFF Dept ${num("D")}`,
          code: num("DEP"),
          legalEntityId: entity.id,
        },
        a,
        META,
      ),
    )
  ).item;
  const position = (
    await run(tenantId, () =>
      org.createPosition(
        {
          code: num("POS"),
          title: `BFF Position ${num("P")}`,
          departmentId: department.id,
        },
        a,
        META,
      ),
    )
  ).item;
  const location = (
    await run(tenantId, () =>
      org.createLocation(
        {
          code: num("LOC"),
          name: `BFF Location ${num("L")}`,
          country: "LK",
          timezone: "Asia/Colombo",
        },
        a,
        META,
      ),
    )
  ).item;
  return { entity, department, position, location };
}

/** Hire via the real service path; `userId` links for the self axis. */
async function hire(tenantId: string, extra: Record<string, unknown> = {}) {
  const refs = await seedOrgRefs(tenantId);
  const hired = await run(tenantId, () =>
    employees.hire(
      {
        firstName: "Ess",
        lastName: `Worker-${num("N")}`,
        employeeNumber: num("EMP"),
        legalEntityId: refs.entity.id,
        startDate: "2024-01-15",
        departmentId: refs.department.id,
        positionId: refs.position.id,
        locationId: refs.location.id,
        jobTitle: `Spec Job ${num("J")}`,
        personalEmail: `p-${randomUUID().slice(0, 8)}@home.invalid`,
        dateOfBirth: "1990-05-04",
        ...extra,
      },
      actor(tenantId),
      META,
    ),
  );
  return { employee: hired.item, refs };
}

interface EssFieldSeed {
  key: string;
  type: string;
  fieldGroup?: string;
  config?: unknown;
  overrides?: unknown;
  active?: boolean;
}

/** Direct def-tree fixture — the consumer spec needs a published form,
 *  not the studio write surface (P4-T5 already owns that proof). */
async function seedPublishedEssForm(
  tenantId: string,
  fields: readonly EssFieldSeed[],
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
          active: field.active ?? true,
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

async function storeUpload(
  bytes: Buffer,
  opts: { originalname?: string; mimetype?: string } = {},
): Promise<StoredUpload> {
  const file = {
    fieldname: "file",
    originalname: opts.originalname ?? "spec-upload.bin",
    encoding: "7bit",
    mimetype: opts.mimetype ?? "application/octet-stream",
    stream: Readable.from(bytes),
  };
  return new Promise<StoredUpload>((resolve, reject) => {
    engine._handleFile(
      {} as never,
      file as never,
      (error?: unknown, info?: Partial<StoredUpload>) => {
        if (error !== undefined && error !== null) {
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        resolve({
          ...file,
          size: info?.size ?? bytes.length,
          ...info,
        } as StoredUpload);
      },
    );
  });
}

function objectCount(): number {
  const dir = join(storageRoot, EMPLOYEE_DOCUMENT_BUCKET);
  return existsSync(dir) ? readdirSync(dir).length : 0;
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  storageRoot = mkdtempSync(join(tmpdir(), "p2t11-files-"));
  process.env.FILE_STORAGE_ROOT = storageRoot;
  process.env.FILE_MAX_BYTES = "1024";
  process.env.FILE_DOWNLOAD_TTL_SECONDS = "300";
  process.env.AV_SCANNER = "clamav";
  process.env.CLAMAV_HOST = "127.0.0.1";
  process.env.CLAMAV_PORT = String(await startClamd());
  app = await bootContext();
  context = app.get(TenantContext);
  ess = app.get(EssController);
  essLeave = app.get(EssLeaveController);
  essMe = app.get(EssMeController);
  essNotifs = app.get(EssNotificationsController);
  leave = app.get(LeaveService);
  documents = app.get(DocumentService);
  employees = app.get(EmployeeService);
  rowset = app.get(RowsetService);
  sensitive = app.get(SensitiveService);
  org = app.get(OrgService);
  orgRepo = app.get(OrgRepository);
  employeeRepo = app.get(EmployeeRepository);
  studioRepo = app.get(StudioRepository);
  authRepo = app.get(AuthRepository);
  workflowRepo = app.get(WorkflowRepository);
  await run(tenantA, () => seedActorPrincipalFixtures(authRepo));
  await run(tenantA, () =>
    workflowRepo.withTx((tx) => workflowRepo.ensureBuiltInWorkflowGraph(tx)),
  );
  storage = app.get<StorageProvider>(STORAGE_PROVIDER);
  engine = new StorageProviderMulterEngine(storage);
}, TEST_TIMEOUT);

afterAll(async () => {
  if (!DB) return;
  try {
    await run(tenantA, async () => {
      await studioRepo.withTx((tx) => studioRepo.purgeStudioData(tx));
      await employeeRepo.withTx((tx) => employeeRepo.purgeEmployeeData(tx));
      await deleteTenantFixtureRows([tenantA]);
      await orgRepo.withTx((tx) => orgRepo.purgeOrgData(tx));
      await authRepo.deleteAllEvents();
    });
  } finally {
    await app?.close();
    clamd?.close();
    rmSync(storageRoot, { recursive: true, force: true });
  }
});

describe("P2-T11 ESS surface", () => {
  envIt(
    "capabilities advertises exactly the Phase-2 subset",
    async () => {
      const res = await run(tenantA, () => ess.capabilities(req()));
      expect(res.data.contractVersion).toBe(1);
      expect(res.data.modules).toEqual({
        me: true,
        profile: true,
        documents: true,
        directory: true,
        team: true,
        leave: true,
        attendance: false,
        schedule: false,
        approvals: true,
        payslips: false,
        notifications: true,
        ask: false,
      });
      expect(res.data.features).toEqual({});
      expect(res.data.limits.documentUploadMaxBytes).toBe(1024);
      expect(res.data.deprecations).toEqual([]);
      expect(res.requestId).toBeTruthy();
    },
    TEST_TIMEOUT,
  );

  envIt(
    "me resolves the §2.1 link chain; unlinked users get employee:null",
    async () => {
      const user = await seedUser(tenantA);
      const { employee } = await hire(tenantA, { userId: user.id });
      const linked = actor(tenantA, { userId: user.id });

      const res = await run(tenantA, () => essMe.me(linked, req()));
      expect(res.data.user.id).toBe(user.id);
      expect(res.data.employee).not.toBeNull();
      expect((res.data.employee as { id: string }).id).toBe(employee.id);
      expect(res.data.tenant.id).toBe(tenantA);

      const unlinked = actor(tenantA, {
        userId: TEST_ACTOR_PRINCIPAL_ID as UserId,
        permissions: [],
        grants: [],
      });
      const res2 = await run(tenantA, () => essMe.me(unlinked, req()));
      expect(res2.data.employee).toBeNull();
      expect(res2.data.tenant.id).toBe(tenantA);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "profile GET carries every §8.3 self section (masked bank, full identity); PATCH writes the carve-out and denies extras per-field",
    async () => {
      const user = await seedUser(tenantA);
      const { employee } = await hire(tenantA, {
        userId: user.id,
        preferredName: "Old Pref",
      });
      const self = actor(tenantA, {
        userId: user.id,
        permissions: [],
        grants: [],
      });
      // A bank row through the admin write path — the §8.3 self cell
      // must answer it MASKED (financial → read:masked).
      await run(tenantA, () =>
        sensitive.createBankAccount(
          employee.id,
          {
            accountHolder: "Ess Worker",
            accountNumber: "123456789012",
            routingCode: "BANK-01",
            isPrimary: true,
          },
          actor(tenantA),
          META,
        ),
      );
      await run(tenantA, () =>
        rowset.createOwnContact(
          {
            name: "Sam Contact",
            relationship: "spouse",
            phone: "+94-77-0000",
            isPrimary: true,
          },
          self,
          META,
        ),
      );

      const res = await run(tenantA, () => essMe.profile(self, req()));
      const data = res.data;
      expect(data.employee.id).toBe(employee.id);
      // identity self cell = full read.
      expect(data.employee.personalEmail).toContain("@home.invalid");
      expect(data.employee.dateOfBirth).toBe("1990-05-04");
      // financial self cell = masked.
      expect(data.bankAccounts).toHaveLength(1);
      expect(data.bankAccounts[0]!.masked).toBe(true);
      expect(data.bankAccounts[0]!.accountNumber).toBe("••••9012");
      expect(data.contacts).toHaveLength(1);
      expect(data.compensation).toEqual([]);
      // The active employment rides the composite — the profile page's
      // rule evaluation needs it for employment-backed builtin inputs
      // (jobTitle & friends), matching the server's host record.
      expect(data.employments).toHaveLength(1);
      expect(data.employments[0]!.status).toBe("active");
      // notes have NO self cell — no surface exists to omit; the
      // shape simply never carries them.
      expect("notes" in data).toBe(false);

      // The §10 carve-out writes through the shared machinery.
      const patched = await run(tenantA, () =>
        essMe.updateProfile(
          self,
          { preferredName: "New Pref", phone: "+94-11-1111" },
          req(),
        ),
      );
      expect(patched.data.item.preferredName).toBe("New Pref");
      expect(patched.data.item.phone).toBe("+94-11-1111");

      // Grouped fields deny PER-FIELD — never silently dropped.
      const err = await run(tenantA, () =>
        essMe
          .updateProfile(
            self,
            { preferredName: "Kept", dateOfBirth: "2000-01-01" },
            req(),
          )
          .catch((e: unknown) => e),
      );
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(422);
      expect(errorCode(err)).toBe("VALIDATION_FAILED");
      const details = errorDetails(err) as { path: string }[];
      expect(details.map((d) => d.path)).toEqual(["dateOfBirth"]);
      // …and the denied patch wrote NOTHING.
      const after = await run(tenantA, () => employees.selfProfile(self));
      expect(after?.preferredName).toBe("New Pref");
    },
    TEST_TIMEOUT,
  );

  envIt(
    "ESS forms are born-filtered and me/profile customFields enforce the self-axis write matrix",
    async () => {
      const selfAccess = {
        access: { read: "self" as const, write: "self" as const },
      };
      await seedPublishedEssForm(tenantA, [
        { key: "self_text", type: "text", config: selfAccess },
        { key: "second_self", type: "text", config: selfAccess },
        { key: "merge_a", type: "text", config: selfAccess },
        { key: "merge_b", type: "text", config: selfAccess },
        { key: "self_number", type: "number", config: selfAccess },
        { key: "toggle", type: "boolean", config: selfAccess },
        {
          key: "hidden_self",
          type: "text",
          config: selfAccess,
          overrides: {
            visibility: { op: "eq", field: "f-toggle", value: true },
          },
        },
        {
          key: "readonly_self",
          type: "text",
          config: selfAccess,
          overrides: { readOnly: true },
        },
        {
          key: "admin_only",
          type: "text",
          config: { access: { read: "admin", write: "admin" } },
        },
        {
          // Placed BEFORE its visibility input on purpose: rejection codes
          // must not depend on form ordering (visibility precedence per
          // §4.2). Its read-only rule compares against a value the stored
          // record never holds, so only the pruning gate can reject it.
          key: "chain_before",
          type: "text",
          config: selfAccess,
          overrides: {
            visibility: { op: "eq", field: "f-dependent-self", value: "x" },
            readOnly: { op: "eq", field: "f-admin-only", value: "y" },
          },
        },
        {
          key: "dependent_self",
          type: "text",
          config: selfAccess,
          overrides: {
            visibility: { op: "eq", field: "f-admin-only", value: "x" },
          },
        },
        {
          // The same rules as chain_before, placed AFTER the visibility
          // input — both orders must produce the same hidden-field denial.
          key: "chain_after",
          type: "text",
          config: selfAccess,
          overrides: {
            visibility: { op: "eq", field: "f-dependent-self", value: "x" },
            readOnly: { op: "eq", field: "f-admin-only", value: "y" },
          },
        },
        {
          key: "downstream_self",
          type: "text",
          config: selfAccess,
          overrides: {
            visibility: { op: "eq", field: "f-dependent-self", value: "x" },
          },
        },
        {
          key: "inactive_admin",
          type: "text",
          active: false,
          config: { access: { read: "admin", write: "admin" } },
        },
        {
          key: "buddy_ref",
          type: "employee-ref",
          config: selfAccess,
        },
        {
          key: "manager_only",
          type: "text",
          config: { access: { read: "manager", write: "manager" } },
        },
        {
          key: "permission_only",
          type: "text",
          config: {
            access: {
              read: "permission:employee:read",
              write: "permission:employee:read",
            },
          },
        },
        {
          key: "grouped_self",
          type: "text",
          fieldGroup: "identity",
          config: selfAccess,
        },
      ]);
      const user = await seedUser(tenantA);
      const { employee } = await hire(tenantA, { userId: user.id });
      const foreign = (await hire(tenantA, {})).employee;
      const self = actor(tenantA, {
        userId: user.id,
        permissions: [],
        grants: [],
      });

      const descriptor = await run(tenantA, () =>
        ess.form(self, "employee", req()),
      );
      expect(descriptor.data.target).toBe("employee");
      expect(descriptor.data.surfaceAxis).toBe("self");
      expect(descriptor.data.source).toBe("definition");
      const descriptorFields = descriptor.data.sections.flatMap(
        (section) => section.fields,
      );
      const customKeys = descriptorFields
        .filter((field) => field.bindingKind === "custom")
        .map((field) => field.bindingRef);

      expect(customKeys).toEqual(
        expect.arrayContaining([
          "self_text",
          "second_self",
          "merge_a",
          "merge_b",
          "self_number",
          "toggle",
          "hidden_self",
          "readonly_self",
          "buddy_ref",
        ]),
      );
      for (const key of [
        "admin_only",
        "manager_only",
        "permission_only",
        "grouped_self",
        // Its visibility rule depends on admin-only input the ESS caller
        // cannot read, so the dependent field is fail-closed absent too.
        "dependent_self",
        // The second rule hop cascades: a control depending on the pruned
        // dependent is absent as well — in both form orders.
        "downstream_self",
        "chain_before",
        "chain_after",
        // Deactivation must not widen the admin-only atom's audience.
        "inactive_admin",
      ]) {
        expect(customKeys).not.toContain(key);
      }
      await expectHttpError(
        run(tenantA, () => ess.form(self, "not-a-target", req())),
        404,
      );

      const patched = await run(tenantA, () =>
        essMe.updateProfile(
          self,
          { customFields: { self_text: "alpha" } },
          req(),
        ),
      );
      expect(patched.data.item.customFields).toEqual({ self_text: "alpha" });
      const writeAudits = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      const customWrite = writeAudits.find(
        (row) =>
          row.action === "employee.updated" &&
          row.entityId === employee.id &&
          ((row.changedFields as string[] | null) ?? []).includes(
            "customFields.self_text",
          ),
      );
      expect(customWrite).toBeDefined();

      const merged = await run(tenantA, () =>
        essMe.updateProfile(
          self,
          { customFields: { second_self: "second" } },
          req(),
        ),
      );
      expect(merged.data.item.customFields).toEqual({
        self_text: "alpha",
        second_self: "second",
      });
      const cleared = await run(tenantA, () =>
        essMe.updateProfile(self, { customFields: { self_text: null } }, req()),
      );
      expect(cleared.data.item.customFields).toEqual({
        second_self: "second",
      });

      await Promise.all([
        run(tenantA, () =>
          essMe.updateProfile(self, { customFields: { merge_a: "a" } }, req()),
        ),
        run(tenantA, () =>
          essMe.updateProfile(self, { customFields: { merge_b: "b" } }, req()),
        ),
      ]);
      const mergedRow = await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.findEmployeeById(tx, employee.id),
        ),
      );
      expect((mergedRow?.customFields as Record<string, unknown>).merge_a).toBe(
        "a",
      );
      expect((mergedRow?.customFields as Record<string, unknown>).merge_b).toBe(
        "b",
      );

      const expectFieldDenied = async (
        key: string,
        code: string,
        caller: AuthPrincipal = self,
      ) => {
        const err = await run(tenantA, () =>
          essMe
            .updateProfile(caller, { customFields: { [key]: "x" } }, req())
            .catch((e: unknown) => e),
        );
        expect(err).toBeInstanceOf(HttpException);
        expect((err as HttpException).getStatus()).toBe(422);
        const detail = errorDetailList(err).find(
          (entry) => entry.path === `customFields.${key}`,
        );
        expect(detail).toBeDefined();
        expect(detail?.code).toBe(code);
      };
      await expectFieldDenied("admin_only", "group-denied");
      await expectFieldDenied("manager_only", "group-denied");
      await expectFieldDenied("permission_only", "group-denied");
      await expectFieldDenied("grouped_self", "group-denied");
      // Even a linked caller holding tenant-admin plus an unbounded
      // identity:write grant cannot use the self-service route as an
      // approval-less admin/grouped write path.
      const privilegedSelf = actor(tenantA, {
        userId: user.id,
        roles: ["tenant-admin"],
      });
      await expectFieldDenied("admin_only", "group-denied", privilegedSelf);
      await expectFieldDenied("grouped_self", "group-denied", privilegedSelf);
      await expectFieldDenied("hidden_self", "hidden-field");
      await expectFieldDenied("readonly_self", "read-only-field");
      await expectFieldDenied("ghost_key", "unbound-field");
      const typeErr = await run(tenantA, () =>
        essMe
          .updateProfile(
            self,
            { customFields: { self_number: "not-a-number" } },
            req(),
          )
          .catch((e: unknown) => e),
      );
      expect(
        errorDetailList(typeErr).find(
          (entry) => entry.path === "customFields.self_number",
        )?.code,
      ).toBe("bad-value-type");

      const beforeForeign = (mergedRow?.customFields ?? {}) as Record<
        string,
        unknown
      >;
      const foreignErr = await run(tenantA, () =>
        essMe
          .updateProfile(
            self,
            {
              employeeId: foreign.id,
              subjectEmployeeId: foreign.id,
              customFields: { self_text: "steered" },
            },
            req(),
          )
          .catch((e: unknown) => e),
      );
      expect((foreignErr as HttpException).getStatus()).toBe(422);
      const foreignPaths = errorDetailList(foreignErr).map(
        (entry) => entry.path,
      );
      expect(foreignPaths).toEqual(
        expect.arrayContaining(["employeeId", "subjectEmployeeId"]),
      );
      const afterForeign = await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.findEmployeeById(tx, employee.id),
        ),
      );
      expect(afterForeign?.customFields).toEqual(beforeForeign);

      await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.updateEmployee(tx, employee.id, {
            customFields: {
              ...((afterForeign?.customFields ?? {}) as Record<
                string,
                unknown
              >),
              grouped_self: "classified",
              admin_only: "x",
              dependent_self: "x",
            },
          }),
        ),
      );
      // With the restricted dependency now satisfying the rule server-side,
      // the dependent self field still rejects because the ESS caller cannot
      // read that rule input — the write gate mirrors the born-filtered
      // descriptor instead of accepting an invisible control. The second hop
      // rejects through the same shared pruning closure and writes nothing.
      await expectFieldDenied("dependent_self", "hidden-field");
      await expectFieldDenied("downstream_self", "hidden-field");
      // Both chain targets carry the same rules in opposite form orders.
      // Their server-side visibility evaluates TRUE (dependent_self = "x")
      // and their read-only rule evaluates FALSE (admin_only ≠ "y"), so only
      // the pruning gate can reject — and §4.2's visibility-before-read-only
      // precedence must yield hidden-field regardless of ordering.
      await expectFieldDenied("chain_before", "hidden-field");
      await expectFieldDenied("chain_after", "hidden-field");
      const afterCascadeDenial = await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.findEmployeeById(tx, employee.id),
        ),
      );
      expect(afterCascadeDenial?.customFields).not.toHaveProperty(
        "downstream_self",
      );
      expect(afterCascadeDenial?.customFields).not.toHaveProperty(
        "chain_before",
      );
      expect(afterCascadeDenial?.customFields).not.toHaveProperty(
        "chain_after",
      );
      const customReadsBefore = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      ).then((rows) =>
        rows.filter((row) => row.action === "employee.customfield.read"),
      );
      const profile = await run(tenantA, () => essMe.profile(self, req()));
      expect(profile.data.employee.customFields).toBeDefined();
      expect(profile.data.employee.customFields).not.toHaveProperty(
        "grouped_self",
      );
      expect(profile.data.employee.customFields).not.toHaveProperty(
        "admin_only",
      );
      expect(profile.data.employee.customFields).toMatchObject({
        second_self: "second",
        merge_a: "a",
        merge_b: "b",
      });
      const customReadsAfter = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      ).then((rows) =>
        rows.filter((row) => row.action === "employee.customfield.read"),
      );
      expect(customReadsAfter).toHaveLength(customReadsBefore.length);

      // The descriptor cache is keyed by the CURRENT linked subject. Relinking
      // the same user must not reuse reference resolution state cached while
      // the account pointed at the former employee row.
      const currentBeforeRelink = await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.findEmployeeById(tx, employee.id),
        ),
      );
      await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.updateEmployee(tx, employee.id, {
            customFields: {
              ...((currentBeforeRelink?.customFields ?? {}) as Record<
                string,
                unknown
              >),
              buddy_ref: foreign.id,
            },
          }),
        ),
      );
      const buddyReferenceId = async () => {
        const resolved = await run(tenantA, () =>
          ess.form(self, "employee", req()),
        );
        return resolved.data.sections
          .flatMap((section) => section.fields)
          .find((field) => field.bindingRef === "buddy_ref")?.reference?.id;
      };
      expect(await buddyReferenceId()).toBe(foreign.id);

      const relinked = (await hire(tenantA, {})).employee;
      const foreignB = (await hire(tenantA, {})).employee;
      await run(tenantA, () =>
        employeeRepo.withTx(async (tx) => {
          await employeeRepo.updateEmployee(tx, employee.id, { userId: null });
          await employeeRepo.updateEmployee(tx, relinked.id, {
            userId: user.id,
            customFields: { buddy_ref: foreignB.id },
          });
        }),
      );
      expect(await buddyReferenceId()).toBe(foreignB.id);

      await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.updateEmployee(tx, relinked.id, { userId: null }),
        ),
      );
      await expectHttpError(
        run(tenantA, () => ess.form(self, "employee", req())),
        404,
      );
    },
    TEST_TIMEOUT,
  );

  envIt(
    "own contacts/dependants CRUD through the self axis; another employee's row id 404s; unlinked 404s",
    async () => {
      const user = await seedUser(tenantA);
      const { employee: mine } = await hire(tenantA, { userId: user.id });
      const self = actor(tenantA, {
        userId: user.id,
        permissions: [],
        grants: [],
      });
      const { employee: theirs } = await hire(tenantA, {});

      const created = await run(tenantA, () =>
        essMe.createContact(
          self,
          {
            name: "Eve Contact",
            relationship: "sibling",
            phone: "+94-77-1111",
            isPrimary: true,
          },
          "key-c1",
          req(),
        ),
      );
      expect(created.data.item.employeeId).toBe(mine.id);
      // §13 §5 retry — the same Idempotency-Key replays the FIRST
      // mint, never a sibling row (and never a primary 409).
      const cReplay = await run(tenantA, () =>
        essMe.createContact(
          self,
          {
            name: "Eve Contact",
            relationship: "sibling",
            phone: "+94-77-1111",
            isPrimary: true,
          },
          "key-c1",
          req(),
        ),
      );
      expect(cReplay.data.item.id).toBe(created.data.item.id);
      expect(
        (await run(tenantA, () => essMe.listContacts(self, req()))).data.items,
      ).toHaveLength(1);
      // A DIFFERENT key colliding on the one-primary index answers
      // the primary conflict 409 — not a 500, not a replay.
      await expectHttpError(
        run(tenantA, () =>
          essMe.createContact(
            self,
            {
              name: "Eve Other",
              relationship: "parent",
              phone: "+94-77-9999",
              isPrimary: true,
            },
            "key-c2",
            req(),
          ),
        ),
        409,
        ROWSET_ERROR_CODES.CONTACT_PRIMARY_CONFLICT,
      );
      // Concurrent same-key creates serialize on the employee-row
      // FOR UPDATE lock — the loser waits, then replays the winner's
      // mint: one row, two identical responses.
      const body3 = {
        name: "Eve Third",
        relationship: "friend",
        phone: "+94-77-3333",
      };
      const [cA, cB] = await Promise.all([
        run(tenantA, () => essMe.createContact(self, body3, "key-c3", req())),
        run(tenantA, () => essMe.createContact(self, body3, "key-c3", req())),
      ]);
      expect(cA.data.item.id).toBe(cB.data.item.id);
      expect(
        (await run(tenantA, () => essMe.listContacts(self, req()))).data.items,
      ).toHaveLength(2);
      const updated = await run(tenantA, () =>
        essMe.updateContact(
          self,
          created.data.item.id,
          { altPhone: "+94-77-2222" },
          req(),
        ),
      );
      expect(updated.data.item.altPhone).toBe("+94-77-2222");

      const dep = await run(tenantA, () =>
        essMe.createDependant(
          self,
          {
            name: "Kid Dep",
            relationship: "child",
            dateOfBirth: "2020-03-03",
          },
          "key-d1",
          req(),
        ),
      );
      const depReplay = await run(tenantA, () =>
        essMe.createDependant(
          self,
          {
            name: "Kid Dep",
            relationship: "child",
            dateOfBirth: "2020-03-03",
          },
          "key-d1",
          req(),
        ),
      );
      expect(depReplay.data.item.id).toBe(dep.data.item.id);
      const listed = await run(tenantA, () =>
        essMe.listDependants(self, req()),
      );
      expect(listed.data.items.map((d) => d.id)).toEqual([dep.data.item.id]);

      // Another employee's contact id → 404 (existence not disclosed).
      const foreign = await run(tenantA, () =>
        rowset.createContact(
          theirs.id,
          { name: "Theirs", relationship: "parent", phone: "+94-77-9" },
          actor(tenantA),
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () =>
          essMe.updateContact(
            self,
            foreign.item.id,
            { phone: "+94-00-0" },
            req(),
          ),
        ),
        404,
      );
      await expectHttpError(
        run(tenantA, () => essMe.deleteContact(self, foreign.item.id, req())),
        404,
      );

      // Unlinked principal — every self write denies cleanly.
      const unlinked = actor(tenantA, {
        userId: randomUUID() as UserId,
        permissions: [],
        grants: [],
      });
      await expectHttpError(
        run(tenantA, () =>
          essMe.createContact(
            unlinked,
            { name: "X", relationship: "parent", phone: "+94-1" },
            undefined,
            req(),
          ),
        ),
        404,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_NOT_LINKED,
      );
      await expectHttpError(
        run(tenantA, () => essMe.profile(unlinked, req())),
        404,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_NOT_LINKED,
      );

      await run(tenantA, () =>
        essMe.deleteDependant(self, dep.data.item.id, req()),
      );
      await run(tenantA, () =>
        essMe.deleteContact(self, created.data.item.id, req()),
      );
    },
    TEST_TIMEOUT,
  );

  envIt(
    "documents — self upload gates employeeSubmittable, lists non-sensitive only, idempotent replay mints once, content issuance denies by posture",
    async () => {
      const user = await seedUser(tenantA);
      const { employee: mine } = await hire(tenantA, { userId: user.id });
      const self = actor(tenantA, {
        userId: user.id,
        permissions: [],
        grants: [],
      });

      // Submittable upload through the controller + real pipeline.
      const stored = await storeUpload(CSV_BYTES, {
        originalname: "my-id.png",
        mimetype: "text/csv",
      });
      const up = await run(tenantA, () =>
        ess.uploadDocument(
          self,
          { documentType: "idCopy", issuingCountry: "LK" },
          stored,
          "idem-key-1",
          req(),
        ),
      );
      expect(up.data.item.employeeId).toBe(mine.id);
      expect(up.data.item.sensitive).toBe(false);
      expect(up.data.item.file.status).toBe("clean");
      const docId = up.data.item.id;

      // Idempotency-Key replay — same key answers the FIRST mint,
      // never a second document (bytes differ; the row doesn't).
      const stored2 = await storeUpload(CSV_BYTES, {
        originalname: "retry.png",
        mimetype: "text/csv",
      });
      const replay = await run(tenantA, () =>
        ess.uploadDocument(
          self,
          { documentType: "idCopy" },
          stored2,
          "idem-key-1",
          req(),
        ),
      );
      expect(replay.data.item.id).toBe(docId);
      const ownList = await run(tenantA, () =>
        ess.listDocuments(self, {}, req()),
      );
      expect(
        ownList.data.items.filter((d) => d.documentType === "idCopy"),
      ).toHaveLength(1);

      // A DIFFERENT employee reusing the consumed key (buggy/shared
      // client generators are the realistic cause) collides on the
      // unique — the replay must answer 409, never the first mint's
      // document in another session.
      const otherUser = await seedUser(tenantA);
      await hire(tenantA, { userId: otherUser.id });
      const otherSelf = actor(tenantA, {
        userId: otherUser.id,
        permissions: [],
        grants: [],
      });
      const foreignKeyUpload = await storeUpload(CSV_BYTES, {
        mimetype: "text/csv",
      });
      await expectHttpError(
        run(tenantA, () =>
          ess.uploadDocument(
            otherSelf,
            { documentType: "idCopy" },
            foreignKeyUpload,
            "idem-key-1",
            req(),
          ),
        ),
        409,
        DOCUMENT_ERROR_CODES.DOCUMENT_IDEMPOTENCY_CONFLICT,
      );

      // Non-submittable type → 422 + no bytes left behind.
      const before = objectCount();
      const stored3 = await storeUpload(CSV_BYTES, { mimetype: "text/csv" });
      const err = await run(tenantA, () =>
        ess
          .uploadDocument(
            self,
            { documentType: "contract" },
            stored3,
            undefined,
            req(),
          )
          .catch((e: unknown) => e),
      );
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(422);
      expect(errorCode(err)).toBe(
        DOCUMENT_ERROR_CODES.DOCUMENT_TYPE_NOT_SUBMITTABLE,
      );
      expect(objectCount()).toBe(before);

      // Sensitive docs are absent IN THE QUERY — seed one through the
      // admin path on the SAME employee, then listOwn must not see it.
      const adminStored = await storeUpload(CSV_BYTES, {
        mimetype: "text/csv",
      });
      const sensitiveDoc = await run(tenantA, () =>
        documents.upload(
          mine.id,
          { documentType: "other", sensitive: true },
          adminStored,
          actor(tenantA),
          META,
        ),
      );
      const list2 = await run(tenantA, () =>
        ess.listDocuments(self, {}, req()),
      );
      expect(list2.data.items.map((d) => d.id)).not.toContain(
        sensitiveDoc.item.id,
      );
      expect(list2.data.items.map((d) => d.id)).toContain(docId);

      // Issuance: own clean doc → signed descriptor.
      const issued = await run(tenantA, () =>
        ess.documentContent(self, docId, req()),
      );
      expect(issued.data.item.url).toMatch(/^\/files\/.+\/content\?token=.+/);
      // Own SENSITIVE doc → 403 (download:non-sensitive misses).
      await expectHttpError(
        run(tenantA, () =>
          ess.documentContent(self, sensitiveDoc.item.id, req()),
        ),
        403,
        AUTH_ERROR_CODES.PERMISSION_DENIED,
      );
      // Another employee's doc → 404 (existence not disclosed).
      const { employee: theirs } = await hire(tenantA, {});
      const otherStored = await storeUpload(CSV_BYTES, {
        mimetype: "text/csv",
      });
      const otherDoc = await run(tenantA, () =>
        documents.upload(
          theirs.id,
          { documentType: "other" },
          otherStored,
          actor(tenantA),
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () => ess.documentContent(self, otherDoc.item.id, req())),
        404,
        DOCUMENT_ERROR_CODES.NOT_FOUND,
      );
      // The ESS surface is own-document ONLY — a principal whose
      // platform grants WOULD mint on the admin route 404s here too
      // (the §13 §1 issuance mode gates ownership before file state).
      const holder = actor(tenantA);
      await expectHttpError(
        run(tenantA, () =>
          ess.documentContent(holder, otherDoc.item.id, req()),
        ),
        404,
        DOCUMENT_ERROR_CODES.NOT_FOUND,
      );

      // Unlinked → the self surface denies cleanly.
      const unlinked = actor(tenantA, {
        userId: randomUUID() as UserId,
        permissions: [],
        grants: [],
      });
      await expectHttpError(
        run(tenantA, () => ess.listDocuments(unlinked, {}, req())),
        404,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_NOT_LINKED,
      );
    },
    TEST_TIMEOUT,
  );

  envIt(
    "directory ships the §8.3 subset (no grouped data); separated coworkers drop out",
    async () => {
      const user = await seedUser(tenantA);
      const { employee: mine, refs } = await hire(tenantA, {
        userId: user.id,
      });
      const self = actor(tenantA, {
        userId: user.id,
        permissions: [],
        grants: [],
      });
      const { employee: coworker } = await hire(tenantA, {
        departmentId: refs.department.id,
      });

      const res = await run(tenantA, () => ess.directory(self, {}, req()));
      const mine_ = res.data.items.find((e) => e.id === mine.id);
      expect(mine_).toBeDefined();
      expect(mine_!.department?.id).toBe(refs.department.id);
      expect(mine_!.department?.name).toContain("BFF Dept");
      expect(mine_!.position?.title).toContain("BFF Position");
      expect(mine_!.location?.name).toContain("BFF Location");
      expect(mine_!.jobTitle).toContain("Spec Job");
      // The §8.3 allowlist is structural — grouped + non-directory
      // fields never reach the projection.
      for (const entry of res.data.items) {
        const keys = Object.keys(entry);
        for (const forbidden of [
          "personalEmail",
          "dateOfBirth",
          "phone",
          "userId",
          "createdBy",
          "deletedAt",
          "purgedAt",
          "workScheduleId",
          "holidayCalendarId",
        ]) {
          expect(keys).not.toContain(forbidden);
        }
      }
      // Separated coworkers leave the directory (live set only).
      await run(tenantA, () =>
        employees.recordEvent(
          coworker.id,
          {
            type: "termination",
            effectiveDate: "2025-06-30",
            reasonCode: "RESIGN",
            lastWorkingDate: "2025-06-28",
          },
          actor(tenantA),
          META,
        ),
      );
      const res2 = await run(tenantA, () => ess.directory(self, {}, req()));
      expect(res2.data.items.map((e) => e.id)).not.toContain(coworker.id);

      // Unlinked + grant-less → 403.
      const unlinked = actor(tenantA, {
        userId: randomUUID() as UserId,
        permissions: [],
        grants: [],
      });
      await expectHttpError(
        run(tenantA, () => ess.directory(unlinked, {}, req())),
        403,
        AUTH_ERROR_CODES.PERMISSION_DENIED,
      );
    },
    TEST_TIMEOUT,
  );

  envIt(
    "team answers the team:read subtree; a non-manager 403s",
    async () => {
      const mgrUser = await seedUser(tenantA);
      const { employee: manager } = await hire(tenantA, {
        userId: mgrUser.id,
      });
      const { employee: report } = await hire(tenantA, {
        managerId: manager.id,
      });
      const mgr = actor(tenantA, {
        userId: mgrUser.id,
        permissions: ["team:read"],
        grants: [
          {
            roleKey: "manager",
            keys: new Set(["team:read"]),
            scopeType: "all",

            scopeDepartmentId: null,
            scopeLocationId: null,
            scopeManagerId: null,
            scopeGroupId: null,
          },
        ],
      });
      const res = await run(tenantA, () => ess.team(mgr, {}, req()));
      const ids = res.data.items.map((e) => e.id);
      expect(ids).toContain(report.id);
      expect(ids).toContain(manager.id); // root included
      const mine = res.data.items.find((e) => e.id === report.id);
      expect(mine?.managerId).toBe(manager.id);

      // A plain employee — linked but holding NO team:read grant →
      // the recorded 403 shape.
      const noTeam = actor(tenantA, {
        userId: randomUUID() as UserId,
        permissions: [],
        grants: [],
      });
      await expectHttpError(
        run(tenantA, () => ess.team(noTeam, {}, req())),
        403,
        AUTH_ERROR_CODES.PERMISSION_DENIED,
      );
    },
    TEST_TIMEOUT,
  );
});

describe("P3-T7 ESS leave + approvals", () => {
  envIt(
    "leave/balances enumerates eligible live types incl. zero-materialized; ineligible + archived absent; unlinked 404s",
    async () => {
      const user = await seedUser(tenantA);
      const schedule = await seedSchedule(tenantA);
      const { employee } = await hire(tenantA, {
        userId: user.id,
        workScheduleId: schedule.id,
      });
      const self = actor(tenantA, {
        userId: user.id,
        permissions: [],
        grants: [],
      });

      const funded = await seedLeaveType(tenantA);
      const zero = await seedLeaveType(tenantA);
      const gated = await seedLeaveType(tenantA);
      const archived = await seedLeaveType(tenantA);

      // Eligibility gated on a legal entity the employment is NOT in —
      // ineligible types are posture-absent, never denied.
      const other = await seedOrgRefs(tenantA);
      await run(tenantA, () =>
        leave.createPolicy(
          {
            leaveTypeId: gated.id,
            name: `Policy ${num("P")}`,
            effectiveFrom: currentPeriod(),
            eligibility: { legalEntityIds: [other.entity.id] },
          },
          leaveAdmin(tenantA),
          META,
        ),
      );
      await run(tenantA, () =>
        leave.archiveType(archived.id, actor(tenantA), META),
      );
      await postEntitlement(tenantA, {
        employeeId: employee.id,
        leaveTypeId: funded.id,
        amount: 10,
      });

      const res = await run(tenantA, () =>
        essLeave.listBalances(self, {}, req()),
      );
      const byType = new Map(res.data.items.map((i) => [i.type.id, i]));
      expect(byType.has(funded.id)).toBe(true);
      expect(byType.has(zero.id)).toBe(true);
      expect(byType.has(gated.id)).toBe(false);
      expect(byType.has(archived.id)).toBe(false);

      const fundedRow = byType.get(funded.id)!;
      expect(fundedRow.period).toBe(currentPeriod());
      expect(fundedRow.entitled).toBe(10);
      expect(fundedRow.taken).toBe(0);
      expect(fundedRow.pending).toBe(0);
      // `available` is the submit gate's own deriveAvailable number.
      expect(fundedRow.available).toBe(10);
      expect(fundedRow.type).toMatchObject({
        code: funded.code,
        unit: "day",
      });

      // Zero-materialized — no balance row, still a requestable entry.
      expect(byType.get(zero.id)).toMatchObject({
        entitled: 0,
        adjusted: 0,
        taken: 0,
        pending: 0,
        available: 0,
      });

      // Unlinked principal — the self axis has no row to bind.
      const unlinked = actor(tenantA, {
        userId: randomUUID() as UserId,
        permissions: [],
        grants: [],
      });
      await expectHttpError(
        run(tenantA, () => essLeave.listBalances(unlinked, {}, req())),
        404,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_NOT_LINKED,
      );
    },
    TEST_TIMEOUT,
  );

  envIt(
    "leave/requests — own create/submit/draft-PATCH/detail/cancel end-to-end; foreign ids 404; Idempotency-Key replays the first mint",
    async () => {
      const user = await seedUser(tenantA);
      const schedule = await seedSchedule(tenantA);
      const { employee } = await hire(tenantA, {
        userId: user.id,
        workScheduleId: schedule.id,
      });
      const self = actor(tenantA, {
        userId: user.id,
        permissions: [],
        grants: [],
      });
      const type = await seedLeaveType(tenantA);
      await postEntitlement(tenantA, {
        employeeId: employee.id,
        leaveTypeId: type.id,
        amount: 10,
      });
      const start = midYearMonday();

      // status omitted → direct submit; amount freezes at submit.
      const submitted = await run(tenantA, () =>
        essLeave.createRequest(
          self,
          {
            leaveTypeId: type.id,
            startDate: start,
            endDate: addDays(start, 1),
            reason: "spec",
          },
          undefined,
          req(),
        ),
      );
      expect(submitted.data.item.status).toBe("submitted");
      expect(submitted.data.item.amount).toBe(2); // Mon+Tue weekdays
      expect(submitted.data.item.employeeId).toBe(employee.id);

      // Draft — working state, no amount.
      const draft = await run(tenantA, () =>
        essLeave.createRequest(
          self,
          {
            leaveTypeId: type.id,
            startDate: addDays(start, 7),
            endDate: addDays(start, 7),
            reason: "draft",
            status: "draft",
          },
          undefined,
          req(),
        ),
      );
      expect(draft.data.item.status).toBe("draft");
      expect(draft.data.item.amount).toBeNull();

      // §8.1's owner-editable draft PATCH — create-shape fields only.
      const patched = await run(tenantA, () =>
        essLeave.updateDraft(
          self,
          draft.data.item.id,
          { endDate: addDays(start, 8), reason: "edited" },
          req(),
        ),
      );
      expect(patched.data.item.endDate).toBe(addDays(start, 8));
      expect(patched.data.item.reason).toBe("edited");
      expect(patched.data.item.status).toBe("draft");

      // PATCH on a submitted row → the state error verbatim.
      await expectHttpError(
        run(tenantA, () =>
          essLeave.updateDraft(
            self,
            submitted.data.item.id,
            { reason: "x" },
            req(),
          ),
        ),
        409,
        LEAVE_ERROR_CODES.LEAVE_REQUEST_STATE_INVALID,
      );

      // Own detail — bound task status rides the response.
      const detail = await run(tenantA, () =>
        essLeave.getRequest(self, submitted.data.item.id, req()),
      );
      expect(detail.data.item.status).toBe("submitted");
      expect(detail.data.item.task?.status).toBe("pending");
      expect(detail.data.item.task?.assigneeEmployeeId).toBeNull();

      // A foreign employee's rows never enter the own list — a
      // client-supplied employeeId param is ignored, not honored.
      const { employee: theirs } = await hire(tenantA, {
        workScheduleId: schedule.id,
      });
      await postEntitlement(tenantA, {
        employeeId: theirs.id,
        leaveTypeId: type.id,
        amount: 10,
      });
      const foreignSubmitted = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: theirs.id,
            leaveTypeId: type.id,
            startDate: start,
            endDate: start,
            reason: "theirs",
            submit: true,
          },
          leaveAdmin(tenantA),
          META,
        ),
      );
      const foreignDraft = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: theirs.id,
            leaveTypeId: type.id,
            startDate: addDays(start, 14),
            endDate: addDays(start, 14),
            submit: false,
          },
          leaveAdmin(tenantA),
          META,
        ),
      );
      const listed = await run(tenantA, () =>
        essLeave.listRequests(self, {}, req()),
      );
      expect(listed.data.items).toHaveLength(2);
      expect(listed.data.items.every((i) => i.employeeId === employee.id)).toBe(
        true,
      );
      const listedParam = await run(tenantA, () =>
        essLeave.listRequests(self, { employeeId: theirs.id }, req()),
      );
      expect(listedParam.data.items).toHaveLength(2);

      // The cursor round-trips — the service's composite `epoch~uuid`
      // page marker passes the query schema and returns the next page.
      const page1 = await run(tenantA, () =>
        essLeave.listRequests(self, { limit: 1 }, req()),
      );
      expect(page1.data.items).toHaveLength(1);
      expect(page1.data.nextCursor).toBeTruthy();
      const page2 = await run(tenantA, () =>
        essLeave.listRequests(
          self,
          { limit: 1, cursor: page1.data.nextCursor! },
          req(),
        ),
      );
      expect(page2.data.items).toHaveLength(1);
      expect(page2.data.items[0]!.id).not.toBe(page1.data.items[0]!.id);
      expect(page2.data.nextCursor).toBeNull();

      // Foreign ids → 404 on every own-bound route
      // (GET/PATCH/submit/DELETE).
      await expectHttpError(
        run(tenantA, () =>
          essLeave.getRequest(self, foreignSubmitted.item.id, req()),
        ),
        404,
        LEAVE_ERROR_CODES.LEAVE_REQUEST_NOT_FOUND,
      );
      await expectHttpError(
        run(tenantA, () =>
          essLeave.updateDraft(
            self,
            foreignDraft.item.id,
            { reason: "x" },
            req(),
          ),
        ),
        404,
        LEAVE_ERROR_CODES.LEAVE_REQUEST_NOT_FOUND,
      );
      await expectHttpError(
        run(tenantA, () =>
          essLeave.submitRequest(self, foreignDraft.item.id, req()),
        ),
        404,
        LEAVE_ERROR_CODES.LEAVE_REQUEST_NOT_FOUND,
      );
      await expectHttpError(
        run(tenantA, () =>
          essLeave.cancelRequest(self, foreignSubmitted.item.id, {}, req()),
        ),
        404,
        LEAVE_ERROR_CODES.LEAVE_REQUEST_NOT_FOUND,
      );

      // An hour→day type switch needs `hours: null` to carry the
      // explicit clear — a stored hours value can't ride a day-unit
      // merge, and an hourly type still rejects the cleared shape.
      const hourType = await seedLeaveType(tenantA, { unit: "hour" });
      const hourDraft = await run(tenantA, () =>
        essLeave.createRequest(
          self,
          {
            leaveTypeId: hourType.id,
            startDate: addDays(start, 21),
            endDate: addDays(start, 21),
            hours: 2,
            reason: "hourly",
            status: "draft",
          },
          undefined,
          req(),
        ),
      );
      expect(hourDraft.data.item.unit).toBe("hour");
      await expectHttpError(
        run(tenantA, () =>
          essLeave.updateDraft(
            self,
            hourDraft.data.item.id,
            { hours: null },
            req(),
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
      await expectHttpError(
        run(tenantA, () =>
          essLeave.updateDraft(
            self,
            hourDraft.data.item.id,
            { leaveTypeId: type.id },
            req(),
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
      const switched = await run(tenantA, () =>
        essLeave.updateDraft(
          self,
          hourDraft.data.item.id,
          { leaveTypeId: type.id, hours: null },
          req(),
        ),
      );
      expect(switched.data.item.unit).toBe("day");
      expect(switched.data.item.hours).toBeNull();

      // §10.2's submit-later row — the saved draft promotes on the
      // owner axis (create's `status:"submitted"` covers
      // create-and-submit; this covers submit-later).
      const submittedLater = await run(tenantA, () =>
        essLeave.submitRequest(self, draft.data.item.id, req()),
      );
      expect(submittedLater.data.item.status).toBe("submitted");
      expect(submittedLater.data.item.amount).toBe(2);

      // DELETE — self-cancel on draft AND submitted.
      const cancelled = await run(tenantA, () =>
        essLeave.cancelRequest(
          self,
          switched.data.item.id,
          { reason: "nvm" },
          req(),
        ),
      );
      expect(cancelled.data.item.status).toBe("cancelled");
      const cancelledSub = await run(tenantA, () =>
        essLeave.cancelRequest(self, submitted.data.item.id, {}, req()),
      );
      expect(cancelledSub.data.item.status).toBe("cancelled");

      // Idempotency-Key — same key + same shape replays the first
      // mint; the same key on a foreign shape conflicts.
      const idem = await run(tenantA, () =>
        essLeave.createRequest(
          self,
          {
            leaveTypeId: type.id,
            startDate: addDays(start, 21),
            endDate: addDays(start, 21),
            reason: "idem",
          },
          "key-l1",
          req(),
        ),
      );
      const idemReplay = await run(tenantA, () =>
        essLeave.createRequest(
          self,
          {
            leaveTypeId: type.id,
            startDate: addDays(start, 21),
            endDate: addDays(start, 21),
            reason: "idem",
          },
          "key-l1",
          req(),
        ),
      );
      expect(idemReplay.data.item.id).toBe(idem.data.item.id);
      await expectHttpError(
        run(tenantA, () =>
          essLeave.createRequest(
            self,
            {
              leaveTypeId: type.id,
              startDate: addDays(start, 22),
              endDate: addDays(start, 22),
              reason: "different",
            },
            "key-l1",
            req(),
          ),
        ),
        409,
        LEAVE_ERROR_CODES.LEAVE_IDEMPOTENCY_CONFLICT,
      );
    },
    TEST_TIMEOUT,
  );

  envIt(
    "approvals — inbox lists §7.3's axes + parked pool with resolved subjects; decide authorizes per path; deny matrix + decision-key replay verbatim",
    async () => {
      const schedule = await seedSchedule(tenantA);
      const mgrUser = await seedUser(tenantA);
      const { employee: mgrEmp } = await hire(tenantA, {
        userId: mgrUser.id,
      });
      const repUser = await seedUser(tenantA);
      const { employee: repEmp } = await hire(tenantA, {
        userId: repUser.id,
        workScheduleId: schedule.id,
        managerId: mgrEmp.id,
      });
      const dlgUser = await seedUser(tenantA);
      const { employee: dlgEmp } = await hire(tenantA, {
        userId: dlgUser.id,
      });
      const dlg2User = await seedUser(tenantA);
      const { employee: dlg2Emp } = await hire(tenantA, {
        userId: dlg2User.id,
      });
      const strUser = await seedUser(tenantA);
      await hire(tenantA, { userId: strUser.id });
      const parkedUser = await seedUser(tenantA);
      const { employee: parkedEmp } = await hire(tenantA, {
        userId: parkedUser.id,
        workScheduleId: schedule.id,
      }); // no managerId → the parked pool

      const mgr = actor(tenantA, {
        userId: mgrUser.id,
        permissions: [],
        grants: [],
      });
      const dlg = actor(tenantA, {
        userId: dlgUser.id,
        permissions: [],
        grants: [],
      });
      const dlg2 = actor(tenantA, {
        userId: dlg2User.id,
        permissions: [],
        grants: [],
      });
      const stranger = actor(tenantA, {
        userId: strUser.id,
        permissions: [],
        grants: [],
      });
      // §7.3's override axis — `leave:approve` unbounded.
      const approver = actor(tenantA, { permissions: ["leave:approve"] });

      const type = await seedLeaveType(tenantA);
      for (const emp of [repEmp, parkedEmp]) {
        await postEntitlement(tenantA, {
          employeeId: emp.id,
          leaveTypeId: type.id,
          amount: 10,
        });
      }
      const start = midYearMonday();

      // rep's submitted request → task assigned to the employment's
      // manager; an attached file rides the subject's
      // `attachmentStatus` verbatim (the fake clamd lands `clean`).
      const admin = leaveAdmin(tenantA);
      const stored = await storeUpload(CSV_BYTES, {
        originalname: "med-cert.csv",
        mimetype: "text/csv",
      });
      const attached = await run(tenantA, () =>
        leave.uploadAttachment(stored, admin, META),
      );
      const repReq = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: repEmp.id,
            leaveTypeId: type.id,
            startDate: start,
            endDate: addDays(start, 1),
            reason: "rep",
            attachmentFileObjectId: attached.item.id,
            submit: true,
          },
          admin,
          META,
        ),
      );
      const repReq2 = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: repEmp.id,
            leaveTypeId: type.id,
            startDate: addDays(start, 7),
            endDate: addDays(start, 7),
            reason: "rep2",
            submit: true,
          },
          leaveAdmin(tenantA),
          META,
        ),
      );
      const parkedReq = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: parkedEmp.id,
            leaveTypeId: type.id,
            startDate: addDays(start, 2),
            endDate: addDays(start, 2),
            reason: "parked",
            submit: true,
          },
          leaveAdmin(tenantA),
          META,
        ),
      );

      // ── The assignee inbox — rep's tasks, resolved subject payload
      // verbatim; the parked pool is NOT the assignee's axis.
      const mgrInbox = await run(tenantA, () =>
        essLeave.listApprovals(mgr, req()),
      );
      const subjectIdOf = (row: { subject: unknown }): string | undefined =>
        (row.subject as { id: string } | undefined)?.id;
      const repRow = mgrInbox.data.items.find(
        (i) => subjectIdOf(i) === repReq.item.id,
      );
      const repRow2 = mgrInbox.data.items.find(
        (i) => subjectIdOf(i) === repReq2.item.id,
      );
      expect(repRow).toBeDefined();
      expect(repRow2).toBeDefined();
      expect(repRow!.task.assigneeEmployeeId).toBe(mgrEmp.id);
      expect(repRow!.task.status).toBe("pending");
      expect(repRow!.subjectType).toBe("leaveRequest");
      const subj = repRow!.subject as Record<string, unknown>;
      expect(subj["employee"]).toMatchObject({ id: repEmp.id });
      expect(subj["leaveType"]).toMatchObject({ code: type.code });
      expect(subj["startDate"]).toBe(start);
      expect(subj["endDate"]).toBe(addDays(start, 1));
      expect(subj["unit"]).toBe("day");
      expect(subj["amount"]).toBe(2);
      expect(subj["reason"]).toBe("rep");
      expect(subj["attachmentStatus"]).toBe("clean");
      expect(
        mgrInbox.data.items.find((i) => subjectIdOf(i) === parkedReq.item.id),
      ).toBeUndefined();

      // ── Delegate axis — coverage inside the window lists AND
      // decides; the audit's acts-as stays the core's business.
      await run(tenantA, () =>
        rowset.createDelegation(
          mgrEmp.id,
          {
            delegateId: dlgEmp.id,
            scope: "leaveApprovals",
            fromDate: day(0),
            toDate: day(30),
          },
          mgr,
          META,
        ),
      );
      const dlgInbox = await run(tenantA, () =>
        essLeave.listApprovals(dlg, req()),
      );
      const dlgRow = dlgInbox.data.items.find(
        (i) => subjectIdOf(i) === repReq.item.id,
      );
      expect(dlgRow).toBeDefined();
      const decided = await run(tenantA, () =>
        essLeave.decideApproval(
          dlg,
          repRow!.task.id,
          { decision: "approved" },
          undefined,
          req(),
        ),
      );
      expect(decided.data.item.status).toBe("approved");

      // A decided task answers 409 verbatim — immutable history.
      await expectHttpError(
        run(tenantA, () =>
          essLeave.decideApproval(
            dlg,
            repRow!.task.id,
            { decision: "approved" },
            undefined,
            req(),
          ),
        ),
        409,
        WORKFLOW_ERROR_CODES.APPROVAL_TASK_STATE,
      );

      // ── Outside the coverage window → APPROVAL_NOT_ASSIGNED (the
      // task-bound authority answer, never the request's 404).
      await run(tenantA, () =>
        rowset.createDelegation(
          mgrEmp.id,
          {
            delegateId: dlg2Emp.id,
            scope: "leaveApprovals",
            fromDate: "2020-01-01",
            toDate: "2020-06-30",
          },
          mgr,
          META,
        ),
      );
      const dlg2Inbox = await run(tenantA, () =>
        essLeave.listApprovals(dlg2, req()),
      );
      expect(dlg2Inbox.data.items).toHaveLength(0);
      await expectHttpError(
        run(tenantA, () =>
          essLeave.decideApproval(
            dlg2,
            repRow2!.task.id,
            { decision: "approved" },
            undefined,
            req(),
          ),
        ),
        403,
        WORKFLOW_ERROR_CODES.APPROVAL_NOT_ASSIGNED,
      );

      // A stranger with no axis → the same verbatim answer; a task id
      // that doesn't exist → 404 (existence never disclosed).
      await expectHttpError(
        run(tenantA, () =>
          essLeave.decideApproval(
            stranger,
            repRow2!.task.id,
            { decision: "approved" },
            undefined,
            req(),
          ),
        ),
        403,
        WORKFLOW_ERROR_CODES.APPROVAL_NOT_ASSIGNED,
      );
      await expectHttpError(
        run(tenantA, () =>
          essLeave.decideApproval(
            stranger,
            randomUUID(),
            { decision: "approved" },
            undefined,
            req(),
          ),
        ),
        404,
      );

      // Reject without a comment → the core's own 422.
      await expectHttpError(
        run(tenantA, () =>
          essLeave.decideApproval(
            mgr,
            repRow2!.task.id,
            { decision: "rejected" },
            undefined,
            req(),
          ),
        ),
        422,
      );

      // Assignee decide + Idempotency-Key → decisionIdempotencyKey;
      // the same key + same shape replays the recorded outcome.
      const rej = await run(tenantA, () =>
        essLeave.decideApproval(
          mgr,
          repRow2!.task.id,
          { decision: "rejected", comment: "busy week" },
          "key-d1",
          req(),
        ),
      );
      expect(rej.data.item.status).toBe("rejected");
      const rejReplay = await run(tenantA, () =>
        essLeave.decideApproval(
          mgr,
          repRow2!.task.id,
          { decision: "rejected", comment: "busy week" },
          "key-d1",
          req(),
        ),
      );
      expect(rejReplay.data.item.id).toBe(rej.data.item.id);
      expect(rejReplay.data.item.status).toBe("rejected");

      // A §9.2-authorized reader may replay the recorded outcome too —
      // the key is never the credential, but it is a valid retry when
      // paired with an authorized principal.
      const readerReplay = await run(tenantA, () =>
        essLeave.decideApproval(
          admin,
          repRow2!.task.id,
          { decision: "rejected", comment: "busy week" },
          "key-d1",
          req(),
        ),
      );
      expect(readerReplay.data.item.id).toBe(rej.data.item.id);
      expect(readerReplay.data.item.status).toBe("rejected");

      // The negative control: a foreign principal presenting the SAME
      // valid key + task id must never receive that recorded outcome.
      // On the task-bound contract the already-decided task answers its
      // ordinary immutable-state denial verbatim.
      await expectHttpError(
        run(tenantA, () =>
          essLeave.decideApproval(
            stranger,
            repRow2!.task.id,
            { decision: "rejected", comment: "busy week" },
            "key-d1",
            req(),
          ),
        ),
        409,
        WORKFLOW_ERROR_CODES.APPROVAL_TASK_STATE,
      );

      // …and a same-key foreign SHAPE answers the task-state 409, not
      // a second decision.
      await expectHttpError(
        run(tenantA, () =>
          essLeave.decideApproval(
            mgr,
            repRow2!.task.id,
            { decision: "approved" },
            "key-d1",
            req(),
          ),
        ),
        409,
        WORKFLOW_ERROR_CODES.APPROVAL_TASK_STATE,
      );

      // ── The parked pool — the NULL-assignee task answers for every
      // `leave:approve`-covering decider (axis 3 by construction).
      const approverInbox = await run(tenantA, () =>
        essLeave.listApprovals(approver, req()),
      );
      const parkedRow = approverInbox.data.items.find(
        (i) => subjectIdOf(i) === parkedReq.item.id,
      );
      expect(parkedRow).toBeDefined();
      expect(parkedRow!.task.assigneeEmployeeId).toBeNull();
      const approvedParked = await run(tenantA, () =>
        essLeave.decideApproval(
          approver,
          parkedRow!.task.id,
          { decision: "approved" },
          undefined,
          req(),
        ),
      );
      expect(approvedParked.data.item.status).toBe("approved");
    },
    TEST_TIMEOUT,
  );

  envIt(
    "team/calendar + team/balances bind the team:read subtree; a non-holder 403s PERMISSION_DENIED",
    async () => {
      const schedule = await seedSchedule(tenantA);
      const mgrUser = await seedUser(tenantA);
      const { employee: mgrEmp } = await hire(tenantA, {
        userId: mgrUser.id,
      });
      const { employee: report } = await hire(tenantA, {
        managerId: mgrEmp.id,
        workScheduleId: schedule.id,
      });
      const { employee: outsider } = await hire(tenantA, {
        workScheduleId: schedule.id,
      });
      const mgr = actor(tenantA, {
        userId: mgrUser.id,
        permissions: ["team:read"],
        grants: [
          {
            roleKey: "manager",
            keys: new Set(["team:read"]),
            scopeType: "all",

            scopeDepartmentId: null,
            scopeLocationId: null,
            scopeManagerId: null,
            scopeGroupId: null,
          },
        ],
      });

      const type = await seedLeaveType(tenantA);
      await postEntitlement(tenantA, {
        employeeId: report.id,
        leaveTypeId: type.id,
        amount: 10,
      });
      await postEntitlement(tenantA, {
        employeeId: outsider.id,
        leaveTypeId: type.id,
        amount: 10,
      });
      const start = midYearMonday();
      // An approved request inside the window; the outsider's row is
      // the bound's exclusion proof.
      const reqItem = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: report.id,
            leaveTypeId: type.id,
            startDate: start,
            endDate: addDays(start, 1),
            reason: "away",
            submit: true,
          },
          leaveAdmin(tenantA),
          META,
        ),
      );
      const outsiderReq = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: outsider.id,
            leaveTypeId: type.id,
            startDate: start,
            endDate: start,
            reason: "outside",
            submit: true,
          },
          leaveAdmin(tenantA),
          META,
        ),
      );
      // The outsider's row must be APPROVED for the exclusion to prove
      // anything — a merely-submitted row never enters the calendar
      // regardless of the subtree bound.
      await run(tenantA, () =>
        leave.decideRequest(
          outsiderReq.item.id,
          { decision: "approved" },
          actor(tenantA, { permissions: ["leave:approve"] }),
          META,
        ),
      );
      // Approve the report's request through the assignee decide.
      const mgrInbox = await run(tenantA, () =>
        essLeave.listApprovals(
          actor(tenantA, {
            userId: mgrUser.id,
            permissions: [],
            grants: [],
          }),
          req(),
        ),
      );
      const reportTask = mgrInbox.data.items.find(
        (i) =>
          (i.subject as { id: string } | undefined)?.id === reqItem.item.id,
      )!;
      await run(tenantA, () =>
        essLeave.decideApproval(
          actor(tenantA, {
            userId: mgrUser.id,
            permissions: [],
            grants: [],
          }),
          reportTask.task.id,
          { decision: "approved" },
          undefined,
          req(),
        ),
      );

      const from = addDays(start, -2);
      const to = addDays(start, 5);
      const cal = await run(tenantA, () =>
        essLeave.teamCalendar(mgr, { from, to }, req()),
      );
      const calRow = cal.data.items.find((i) => i.employeeId === report.id);
      expect(calRow).toBeDefined();
      expect(calRow!.dates).toEqual([start, addDays(start, 1)]);
      expect(calRow!.leaveType).toMatchObject({ code: type.code });
      expect(calRow!.unit).toBe("day");
      expect(calRow!.name).toBeTruthy();
      // The outsider is never inside the subtree.
      expect(
        cal.data.items.find((i) => i.employeeId === outsider.id),
      ).toBeUndefined();

      const bals = await run(tenantA, () =>
        essLeave.teamBalances(mgr, {}, req()),
      );
      const reportRows = bals.data.items.filter(
        (i) => i.employeeId === report.id,
      );
      const reportType = reportRows.find((i) => i.type.id === type.id);
      expect(reportType).toBeDefined();
      expect(reportType!.entitled).toBe(10);
      // approved 2-day → taken moved; available = deriveAvailable.
      expect(reportType!.taken).toBe(2);
      expect(reportType!.available).toBe(8);
      expect(reportType!.name).toBeTruthy();
      expect(
        bals.data.items.find((i) => i.employeeId === outsider.id),
      ).toBeUndefined();

      // Non-holder → the recorded 403 shape.
      const noTeam = actor(tenantA, {
        userId: randomUUID() as UserId,
        permissions: [],
        grants: [],
      });
      await expectHttpError(
        run(tenantA, () => essLeave.teamCalendar(noTeam, {}, req())),
        403,
        AUTH_ERROR_CODES.PERMISSION_DENIED,
      );
      await expectHttpError(
        run(tenantA, () => essLeave.teamBalances(noTeam, {}, req())),
        403,
        AUTH_ERROR_CODES.PERMISSION_DENIED,
      );
    },
    TEST_TIMEOUT,
  );
});

describe("P3-T8 ESS notifications", () => {
  envIt(
    "notifications — own rows only; ?unread filters; POST /{id}/read is idempotent and 404s foreign ids",
    async () => {
      const schedule = await seedSchedule(tenantA);
      const mgrUser = await seedUser(tenantA);
      const { employee: mgrEmp } = await hire(tenantA, {
        userId: mgrUser.id,
      });
      const reqUser = await seedUser(tenantA);
      const { employee: repEmp } = await hire(tenantA, {
        userId: reqUser.id,
        workScheduleId: schedule.id,
        managerId: mgrEmp.id,
      });
      const mgr = actor(tenantA, {
        userId: mgrUser.id,
        permissions: [],
        grants: [],
      });
      const requester = actor(tenantA, {
        userId: reqUser.id,
        permissions: [],
        grants: [],
      });
      const type = await seedLeaveType(tenantA);
      await postEntitlement(tenantA, {
        employeeId: repEmp.id,
        leaveTypeId: type.id,
        amount: 10,
      });
      // A real submit mints the assignee's `leave.requested` row
      // through the derivation consumer (the service's own post-commit
      // drain — same posture the derivation spec asserts).
      const start = midYearMonday();
      const reqItem = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: repEmp.id,
            leaveTypeId: type.id,
            startDate: start,
            endDate: start,
            reason: "notifs",
            submit: true,
          },
          leaveAdmin(tenantA),
          META,
        ),
      );

      // ── GET — the assignee's feed carries the minted row; the
      // requester (not a recipient) sees nothing of it.
      const mgrFeed = await run(tenantA, () =>
        essNotifs.listNotifications(mgr, {}, req()),
      );
      const hit = mgrFeed.data.items.find(
        (n) =>
          n.type === "leave.requested" &&
          (n.payload as Record<string, unknown>)["requestId"] ===
            reqItem.item.id,
      );
      expect(hit, "assignee's leave.requested notification").toBeDefined();
      expect(hit!.channel).toBe("inapp");
      expect(hit!.readAt).toBeNull();
      expect(hit!.payload.title).toBe("Leave request awaiting approval");

      // A second submit mints a second row — enough to walk the
      // keyset end-to-end: `?limit=1` → nextCursor → nextCursor, the
      // feed returns each row ONCE (no repeats, no skips, terminates).
      const start2 = addDays(start, 1);
      const reqItem2 = await run(tenantA, () =>
        leave.createRequest(
          {
            employeeId: repEmp.id,
            leaveTypeId: type.id,
            startDate: start2,
            endDate: start2,
            reason: "notifs-2",
            submit: true,
          },
          leaveAdmin(tenantA),
          META,
        ),
      );
      const page1 = await run(tenantA, () =>
        essNotifs.listNotifications(mgr, { limit: 1 }, req()),
      );
      expect(page1.data.items).toHaveLength(1);
      expect(page1.data.nextCursor).not.toBeNull();
      const page2 = await run(tenantA, () =>
        essNotifs.listNotifications(
          mgr,
          { limit: 1, cursor: page1.data.nextCursor! },
          req(),
        ),
      );
      expect(page2.data.items).toHaveLength(1);
      // NULL nextCursor IS the exhaustion answer — the limit+1 fetch
      // saw nothing past the second row.
      expect(page2.data.nextCursor).toBeNull();
      const pagedIds = new Set([
        ...page1.data.items.map((n) => n.id),
        ...page2.data.items.map((n) => n.id),
      ]);
      const mintedIds = [
        (page1.data.items[0]!.payload as Record<string, unknown>)["requestId"],
        (page2.data.items[0]!.payload as Record<string, unknown>)["requestId"],
      ];
      expect(pagedIds.size, "keyset pages repeat a row").toBe(2);
      expect(new Set(mintedIds)).toEqual(
        new Set([reqItem.item.id, reqItem2.item.id]),
      );
      expect(typeof hit!.payload.body).toBe("string");
      const reqFeed = await run(tenantA, () =>
        essNotifs.listNotifications(requester, {}, req()),
      );
      expect(
        reqFeed.data.items.find(
          (n) =>
            (n.payload as Record<string, unknown>)["requestId"] ===
            reqItem.item.id,
        ),
        "requester received the assignee's row",
      ).toBeUndefined();

      // ── ?unread=true — the partial-index read: hit present before
      // the mark, absent after.
      const unreadBefore = await run(tenantA, () =>
        essNotifs.listNotifications(mgr, { unread: "true" }, req()),
      );
      expect(unreadBefore.data.items.some((n) => n.id === hit!.id)).toBe(true);

      // ── POST /{id}/read — own + unread → readAt stamps; a second
      // call answers the row UNCHANGED (the write's own predicate is
      // the idempotency — no re-stamp, no error).
      const marked = await run(tenantA, () =>
        essNotifs.markNotificationRead(mgr, hit!.id, req()),
      );
      expect(marked.data.item.id).toBe(hit!.id);
      expect(marked.data.item.readAt).not.toBeNull();
      const remark = await run(tenantA, () =>
        essNotifs.markNotificationRead(mgr, hit!.id, req()),
      );
      expect(remark.data.item.readAt).toBe(marked.data.item.readAt);
      const unreadAfter = await run(tenantA, () =>
        essNotifs.listNotifications(mgr, { unread: "true" }, req()),
      );
      expect(unreadAfter.data.items.some((n) => n.id === hit!.id)).toBe(false);

      // ── Foreign id → 404 (existence disclosure stays closed); an
      // unknown id → the same verbatim answer.
      await expectHttpError(
        run(tenantA, () =>
          essNotifs.markNotificationRead(requester, hit!.id, req()),
        ),
        404,
        NOTIFICATION_ERROR_CODES.NOT_FOUND,
      );
      await expectHttpError(
        run(tenantA, () =>
          essNotifs.markNotificationRead(mgr, randomUUID(), req()),
        ),
        404,
        NOTIFICATION_ERROR_CODES.NOT_FOUND,
      );

      // A non-uuid id is the edge's own 422, never a 500.
      await expectHttpError(
        run(tenantA, () =>
          essNotifs.markNotificationRead(mgr, "not-a-uuid", req()),
        ),
        422,
      );
    },
    TEST_TIMEOUT,
  );
});
