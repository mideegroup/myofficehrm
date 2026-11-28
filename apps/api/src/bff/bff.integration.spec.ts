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
import { TenantContext } from "../shared/tenancy/tenant-context.js";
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
import { EssController } from "./ess.controller.js";
import { EssMeController } from "./ess-me.controller.js";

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
  !!process.env.BUSINESS_DATABASE_URL && !!process.env.CATALOG_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const tenantA = randomUUID();

const CSV_BYTES = Buffer.from("id,name\n1,Ada\n2,Grace\n", "utf8");

let app: INestApplicationContext;
let context: TenantContext;
let ess: EssController;
let essMe: EssMeController;
let documents: DocumentService;
let employees: EmployeeService;
let rowset: RowsetService;
let sensitive: SensitiveService;
let org: OrgService;
let orgRepo: OrgRepository;
let employeeRepo: EmployeeRepository;
let authRepo: AuthRepository;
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
  return context.run({ tenantId: tenantId as TenantId, source: "job" }, fn);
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
    userId: (extra.userId ?? randomUUID()) as UserId,
    sessionId: randomUUID() as SessionId,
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

const seededUserIds: { tenantId: string; userId: string }[] = [];

async function seedUser(tenantId: string) {
  const email = `u-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      passwordHash: "spec-not-a-login",
      displayName: "BFF Spec User",
      status: "active",
      emailVerifiedAt: new Date(),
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
  process.env.AUTH_TOTP_ENCRYPTION_KEY ??= "ab".repeat(32);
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
  essMe = app.get(EssMeController);
  documents = app.get(DocumentService);
  employees = app.get(EmployeeService);
  rowset = app.get(RowsetService);
  sensitive = app.get(SensitiveService);
  org = app.get(OrgService);
  orgRepo = app.get(OrgRepository);
  employeeRepo = app.get(EmployeeRepository);
  authRepo = app.get(AuthRepository);
  storage = app.get<StorageProvider>(STORAGE_PROVIDER);
  engine = new StorageProviderMulterEngine(storage);
}, TEST_TIMEOUT);

afterAll(async () => {
  if (!DB) return;
  try {
    await run(tenantA, async () => {
      await employeeRepo.withTx((tx) => employeeRepo.purgeEmployeeData(tx));
      for (const { tenantId: t, userId } of seededUserIds) {
        if (t === tenantA) await authRepo.deleteUser(userId);
      }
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
        leave: false,
        attendance: false,
        schedule: false,
        approvals: false,
        payslips: false,
        notifications: false,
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
        userId: randomUUID() as UserId,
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
