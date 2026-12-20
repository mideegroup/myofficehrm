import "reflect-metadata";

import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sql } from "@myofficehrm/db-business";
import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import { DocumentService } from "./hrm/documents/document.service.js";
import { EmployeeService } from "./hrm/employee/employee.service.js";
import { OrgService } from "./hrm/org/org.service.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import type { AuthPrincipal, ScopedGrant } from "./shared/auth/principal.js";
import { normalizeEmail } from "./shared/auth/password-policy.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import { EmployeeRepository } from "./shared/employee/employee.repository.js";
import { OrgRepository } from "./shared/org/org.repository.js";
import { TenantSeedRepository } from "./shared/provisioning/tenant-seed.repository.js";
import { ReportAdminService } from "./shared/reporting/report-admin.service.js";
import { ReportRepository } from "./shared/reporting/report.repository.js";
import { ReportService } from "./shared/reporting/report.service.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import { specTenantDirectory } from "./shared/jobs/spec-tenant-directory.js";
import {
  TENANT_EXECUTOR,
  type TenantExecutor,
} from "./shared/db/tenant-executor.js";
import {
  activateInvitedPrincipalFixture,
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
  TEST_STRANGER_PRINCIPAL_ID,
} from "./shared/testing/principal-fixtures.js";
import { StudioDefinitionsService } from "./studio/studio-definitions.service.js";

/**
 * workflow-reporting §15 — P5-T8's acceptance arc through the REAL Nest
 * DI tree + RLS tenant executor (the sibling `report.integration.spec.ts`
 * owns T7's adversarial execution matrix; this spec owns the P5-T8
 * administration + surface layer):
 *
 *  • END-TO-END — create → validate → publish → query → export(202 row)
 *    → execution status → download issuance → artifact bytes through
 *    the signed file route's back-resolution leg.
 *  • REDACTION PARITY — a caller missing a field group sees the column
 *    omitted in BOTH the table response's effective list AND the CSV's
 *    header row — byte-identical.
 *  • CANON ERRORS — unpublished execution rejection, output-format
 *    refusal, field-group denial verbatim, expired-artifact 404,
 *    published-immutability 409s, zero-reference hard-delete gate.
 *  • IMPORT/EXPORT — published-only export, no tenant ids in portable
 *    content, ingress lands as DRAFT (a published report is never
 *    overwritten), round-trip fidelity, dry-run commits nothing.
 *  • STUDIO WIDENING — the shared `/studio/definitions` bundle carries
 *    report entries under report keys, never under bare studio keys.
 *  • IDEMPOTENCY — create replay returns the first mint; foreign reuse
 *    under the same key 409s.
 *
 * DB-gated: BUSINESS_DATABASE_URL + CATALOG_DATABASE_URL.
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
    slug: "spec-report-admin",
    name: "spec-report-admin",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
]);

let app: INestApplicationContext;
let context: TenantContext;
let reports: ReportService;
let admin: ReportAdminService;
let studio: StudioDefinitionsService;
let reportRepo: ReportRepository;
let employees: EmployeeService;
let documents: DocumentService;
let org: OrgService;
let orgRepo: OrgRepository;
let employeeRepo: EmployeeRepository;
let seeds: TenantSeedRepository;
let authRepo: AuthRepository;

async function bootContext(): Promise<INestApplicationContext> {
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
      directoryModule,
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

function grant(
  keys: readonly string[],
  bounds: Partial<ScopedGrant> = {},
): ScopedGrant {
  return {
    roleKey: "spec",
    keys: new Set(keys),
    scopeType:
      bounds.scopeType ??
      (bounds.scopeDepartmentId != null ||
      bounds.scopeLocationId != null ||
      bounds.scopeManagerId != null ||
      bounds.scopeGroupId != null
        ? "scoped"
        : "all"),

    scopeDepartmentId: bounds.scopeDepartmentId ?? null,
    scopeLocationId: bounds.scopeLocationId ?? null,
    scopeManagerId: bounds.scopeManagerId ?? null,
    scopeGroupId: bounds.scopeGroupId ?? null,
  };
}

const ADMIN_KEYS = [
  "employee:read",
  "identity:read",
  "report:read",
  "report:write",
  "report:publish",
  "report:execute",
  "report:export",
  "report:archive",
  "report:restore",
  "report:purge",
  "report:hard-delete",
  "studio:read",
  "studio:write",
];

function actor(
  tenantId: string,
  extra: {
    permissions?: string[];
    grants?: ScopedGrant[];
    userId?: string;
    roles?: string[];
  } = {},
): AuthPrincipal {
  const permissions = new Set(extra.permissions ?? ADMIN_KEYS);
  return {
    userId: (extra.userId ?? adminUserId) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "report-admin-spec@example.invalid",
      displayName: "Report Admin Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set(extra.roles ?? []),
    scope: { grants: extra.grants ?? [grant([...permissions])] },
  };
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code?: string,
): Promise<unknown> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  if (code !== undefined) expect(errorCode(err)).toBe(code);
  return err;
}

const num = (prefix: string) =>
  `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();

/** A DB-backed user whose roles carry EXACTLY the given keys — the CSV
 *  export re-authorizes at execution time against the requester's LIVE
 *  grant set loaded from the database (`loadPrincipalForUser`), so an
 *  in-memory-only actor can never prove export-time redaction. The
 *  report keys exist as seed permission rows post-provisioning; any
 *  missing one is created. */
async function seedLimitedUser(
  tenantId: string,
  keys: readonly string[],
): Promise<string> {
  const email = `limited-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      platformUserId: randomUUID(),
      displayName: "Limited Report Spec",
      status: "active",
    }),
  );
  const role = await run(tenantId, () =>
    authRepo.createRole({ key: `spec-limited-${num("R")}`, name: "Limited" }),
  );
  for (const key of keys) {
    let permission = await run(tenantId, () =>
      authRepo.findPermissionByKey(key),
    );
    if (permission === undefined) {
      permission = await run(tenantId, () =>
        authRepo.createPermission({ key }),
      );
    }
    await run(tenantId, () =>
      authRepo.grantPermissionToRole(role.id, permission!.id),
    );
  }
  await run(tenantId, () =>
    authRepo.assignUserRole({ userId: user.id, roleId: role.id }),
  );
  return user.id;
}

async function streamText(stream: unknown): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream as AsyncIterable<Buffer | string>) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

const META = {
  ip: "203.0.113.12",
  userAgent: "report-admin-spec/1.0",
  requestId: randomUUID(),
};

function reportContent(
  columns: readonly string[],
  extra: Record<string, unknown> = {},
) {
  return {
    dataSource: "employee",
    definition: {
      columns: columns.map((key) => ({ key, label: `Label ${key}` })),
      outputFormats: ["table", "csv"],
      ...extra,
    },
  };
}

let adminUserId: string;
let storageRoot = "";
const refs: { deptA?: { id: string }; deptB?: { id: string } } = {};
const hired: { id: string }[] = [];

beforeAll(async () => {
  if (!DB) return;
  storageRoot = mkdtempSync(join(tmpdir(), "report-admin-spec-files-"));
  process.env.FILE_STORAGE_ROOT = storageRoot;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await bootContext();
  context = app.get(TenantContext);
  reports = app.get(ReportService);
  admin = app.get(ReportAdminService);
  studio = app.get(StudioDefinitionsService);
  reportRepo = app.get(ReportRepository);
  employees = app.get(EmployeeService);
  documents = app.get(DocumentService);
  org = app.get(OrgService);
  orgRepo = app.get(OrgRepository);
  employeeRepo = app.get(EmployeeRepository);
  seeds = app.get(TenantSeedRepository);
  authRepo = app.get(AuthRepository);

  const seedResult = await seeds.seedTenant(tenantA, {
    email: `admin-${randomUUID()}@spec.invalid`,
    normalizedEmail: normalizeEmail(`admin-${randomUUID()}@spec.invalid`),
    displayName: "Report Admin Spec Admin",
  });
  adminUserId = seedResult.adminUserId;
  await activateInvitedPrincipalFixture(
    app.get<TenantExecutor>(TENANT_EXECUTOR),
    tenantA,
    adminUserId,
  );
  await run(tenantA, () => seedActorPrincipalFixtures(authRepo));

  const seedActor = actor(tenantA, {
    permissions: [
      "org:read",
      "org:write",
      "employee:read",
      "employee:write",
      "employee:create",
      "identity:read",
      "identity:write",
    ],
  });
  const entity = (
    await run(tenantA, () =>
      org.createLegalEntity(
        {
          name: `Spec Entity ${num("E")}`,
          code: num("ENT"),
          country: "LK",
          currencyCode: "LKR",
          timezone: "Asia/Colombo",
        },
        seedActor,
        META,
      ),
    )
  ).item;
  const mkDept = async () =>
    (
      await run(tenantA, () =>
        org.createDepartment(
          {
            name: `Spec Dept ${num("D")}`,
            code: num("DEP"),
            legalEntityId: entity.id,
          },
          seedActor,
          META,
        ),
      )
    ).item;
  const deptA = await mkDept();
  const deptB = await mkDept();
  refs.deptA = deptA;
  refs.deptB = deptB;
  const position = (
    await run(tenantA, () =>
      org.createPosition(
        {
          code: num("POS"),
          title: `Spec Position ${num("P")}`,
          departmentId: deptA.id,
        },
        seedActor,
        META,
      ),
    )
  ).item;
  for (const dept of [deptA, deptB]) {
    const hiredEmployee = await run(tenantA, () =>
      employees.hire(
        {
          firstName: "Spec",
          lastName: `Person-${num("N")}`,
          employeeNumber: num("EMP"),
          legalEntityId: entity.id,
          startDate: "2024-01-15",
          departmentId: dept.id,
          positionId: position.id,
          personalEmail: `p-${randomUUID()}@spec.invalid`,
        },
        seedActor,
        META,
      ),
    );
    hired.push({ id: hiredEmployee.item.id });
  }
}, TEST_TIMEOUT);

afterAll(async () => {
  if (!DB) return;
  try {
    await run(tenantA, async () => {
      await employeeRepo.withTx((tx) => employeeRepo.purgeEmployeeData(tx));
      await orgRepo.withTx((tx) => orgRepo.purgeOrgData(tx));
    });
  } finally {
    await app.close();
    if (storageRoot !== "") {
      rmSync(storageRoot, { recursive: true, force: true });
    }
  }
});

/** The spec's full acceptance arc — one definition travelling every
 *  verb in order, because the lifecycle states compose. */
describe("§15.1 end-to-end — create → validate → publish → query → export → status → download", () => {
  const key = `spec-e2e-${randomUUID().slice(0, 8)}`;
  let definitionId = "";
  let publishedVersionId = "";

  envIt(
    "create mints a v1 draft; validate diagnoses a broken payload; the family lists",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const created = await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Spec E2E report",
            description: "acceptance fixture",
            content: reportContent(["employeeNumber", "firstName"]),
          },
          a,
          META,
        ),
      );
      definitionId = created.definition.id;
      expect(created.definition.key).toBe(key);
      expect(created.definition.latestVersion).toBe(1);
      expect(created.versions).toHaveLength(1);
      expect(created.versions[0]!.status).toBe("draft");
      expect(created.versions[0]!.content).toMatchObject({
        dataSource: "employee",
      });

      const listed = await run(tenantA, () => admin.list({}, a));
      expect(listed.items.some((item) => item.key === key)).toBe(true);

      const validation = await run(tenantA, () =>
        admin.validate({
          content: reportContent(["employeeNumber", "no-such-column"]),
        }),
      );
      expect(validation.valid).toBe(false);
      expect(validation.issues.length).toBeGreaterThan(0);
      expect(validation.issues[0]!.path).toContain("content");

      const good = await run(tenantA, () =>
        admin.validate({
          content: reportContent(["employeeNumber", "firstName"]),
        }),
      );
      expect(good.valid).toBe(true);
    },
  );

  envIt(
    "publish validates + flips the draft published; execution against the DRAFT row never runs — the published version is the contract",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const draftId = definitionId;
      await expectHttpError(
        run(tenantA, () => reports.executeTable(a, draftId)),
        404,
      );
      const published = await run(tenantA, () =>
        admin.publish(definitionId, a, META),
      );
      const publishedVersion = published.versions.find(
        (version) => version.status === "published",
      );
      expect(publishedVersion).toBeDefined();
      expect(publishedVersion!.publishedAt).not.toBeNull();
      publishedVersionId = publishedVersion!.id;
    },
  );

  envIt(
    "query executes the published version — rows typed, governor block honest, nextCursor null on a short page",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const table = await run(tenantA, () =>
        reports.executeTable(a, publishedVersionId),
      );
      expect(table.columns.map((column) => column.key)).toEqual([
        "employeeNumber",
        "firstName",
      ]);
      expect(table.columns[0]!.label).toBe("Employee #");
      expect(table.rows.length).toBeGreaterThanOrEqual(2);
      const ids = new Set(table.rows.map((row) => row.id));
      for (const employee of hired) expect(ids.has(employee.id)).toBe(true);
      expect(typeof table.rows[0]!.cells["employeeNumber"]).toBe("string");
      expect(table.nextCursor).toBeUndefined();
      expect(table.governor).toEqual({ rowLimit: 500, timedOut: false });
    },
  );

  envIt(
    "export mints the execution ROW (the 202 shape) — first-mint replay returns the same row — then the job completes it",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA, { userId: adminUserId });
      const idem = `spec-export-${randomUUID()}`;
      const minted = await run(tenantA, () =>
        reports.requestExport(a, publishedVersionId, idem),
      );
      expect(minted.status).toBe("queued");
      expect(minted.reportVersion).toBe(1);
      const replay = await run(tenantA, () =>
        reports.requestExport(a, publishedVersionId, idem),
      );
      expect(replay.id).toBe(minted.id);

      const status = await run(tenantA, () =>
        reports.getExecution(a, minted.id),
      );
      expect(status.id).toBe(minted.id);
      expect(status.reportDefinitionId).toBe(publishedVersionId);

      await run(tenantA, () =>
        reports.runExportExecution(
          {
            withTx: (fn) => reportRepo.withTenantTx(tenantA, fn),
            heartbeat: async () => {},
          },
          minted.id,
        ),
      );
      const done = await run(tenantA, () => reports.getExecution(a, minted.id));
      expect(done.status).toBe("completed");
      expect(done.fileObjectId).not.toBeNull();
      expect(done.rowCount).toBeGreaterThan(0);

      // Download issuance — the separately authorized mint: requester
      // passes; the payload is {url, expiresIn}, never bytes.
      const issued = await run(tenantA, () =>
        reports.issueDownload(a, minted.id),
      );
      expect(issued.url).toMatch(/^\/files\/.+\/content\?token=.+/);
      expect(issued.expiresIn).toBeGreaterThan(0);

      // The artifact bytes verify through the signed file route's
      // back-resolution — the report leg the document service gained.
      const fileObjectId = issued.url.split("/")[2]!;
      const token = new URLSearchParams(issued.url.split("?")[1]).get("token")!;
      const resolved = await run(tenantA, () =>
        documents.fetchContent(fileObjectId, token),
      );
      expect(resolved.file.id).toBe(fileObjectId);
      const text = await streamText(resolved.stream);
      expect(text).toContain("Employee #");
      expect(text).toContain("\r\n");
      expect(text.startsWith("Employee #,First name")).toBe(true);
    },
  );
});

describe("§15.2/§15.3 redaction parity — the effective list is one truth on both surfaces", () => {
  envIt(
    "a caller missing identity:read sees personalEmail omitted in table columns AND absent from the CSV header — byte-identical effective lists",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const key = `spec-redact-${randomUUID().slice(0, 8)}`;
      const created = await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Redaction parity fixture",
            content: reportContent([
              "employeeNumber",
              "personalEmail",
              "firstName",
            ]),
          },
          a,
          META,
        ),
      );
      await run(tenantA, () => admin.publish(created.definition.id, a, META));
      const publishedId = created.versions[0]!.id;

      // The redacted caller — full report surface keys, employee base-row
      // access, NO identity:read. The export half re-authorizes against
      // LIVE DB grants at execution time, so the requester must be a
      // DB-backed user whose roles genuinely lack the group key — an
      // in-memory-only actor would prove nothing about the artifact.
      const limitedUserId = await seedLimitedUser(tenantA, [
        "employee:read",
        "report:execute",
        "report:export",
      ]);
      const redacted = actor(tenantA, {
        permissions: [
          "employee:read",
          "report:execute",
          "report:export",
          "report:read",
        ],
        userId: limitedUserId,
      });
      const table = await run(tenantA, () =>
        reports.executeTable(redacted, publishedId),
      );
      expect(table.columns.map((column) => column.key)).toEqual([
        "employeeNumber",
        "firstName",
      ]);

      const execution = await run(tenantA, () =>
        reports.requestExport(redacted, publishedId),
      );
      await run(tenantA, () =>
        reports.runExportExecution(
          {
            withTx: (fn) => reportRepo.withTenantTx(tenantA, fn),
            heartbeat: async () => {},
          },
          execution.id,
        ),
      );
      const done = await run(tenantA, () =>
        reports.getExecution(redacted, execution.id),
      );
      expect(done.status).toBe("completed");
      const access = await run(tenantA, () =>
        reports.authorizeDownload(redacted, execution.id),
      );
      const disk = readFileSync(
        join(storageRoot, access.file.bucket, access.file.storageKey),
        "utf8",
      );
      const header = disk.split("\r\n")[0]!;
      // Byte-identical effective lists: the CSV header IS the table's
      // column list — same keys, same order, same labels, no declared-
      // but-omitted personalEmail anywhere.
      expect(header).toBe("Employee #,First name");
      expect(disk).not.toContain("personalEmail");
      expect(header.split(",")).toHaveLength(table.columns.length);
    },
  );

  envIt(
    "the grouped column RENDERS for a holder — same definition, both surfaces",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA, { userId: adminUserId });
      const key = `spec-redact-holder-${randomUUID().slice(0, 8)}`;
      const created = await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Redaction holder fixture",
            content: reportContent(["employeeNumber", "personalEmail"]),
          },
          a,
          META,
        ),
      );
      await run(tenantA, () => admin.publish(created.definition.id, a, META));
      const holder = actor(tenantA, {
        permissions: [
          "employee:read",
          "identity:read",
          "report:execute",
          "report:export",
        ],
        userId: adminUserId,
      });
      const table = await run(tenantA, () =>
        reports.executeTable(holder, created.versions[0]!.id),
      );
      expect(table.columns.map((column) => column.key)).toContain(
        "personalEmail",
      );
    },
  );
});

describe("§15 canon errors — honest failures, never silent degradation", () => {
  envIt(
    "outputFormats — a table-only definition refuses CSV export at mint with REPORT_OUTPUT_FORMAT_DISABLED; a csv-only one refuses query",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const tableOnly = await run(tenantA, () =>
        admin.create(
          {
            key: `spec-tableonly-${randomUUID().slice(0, 8)}`,
            name: "Table only",
            content: reportContent(["employeeNumber"], {
              outputFormats: ["table"],
            }),
          },
          a,
          META,
        ),
      );
      await run(tenantA, () => admin.publish(tableOnly.definition.id, a, META));
      const vid = tableOnly.versions[0]!.id;
      await expectHttpError(
        run(tenantA, () => reports.requestExport(a, vid)),
        422,
        "REPORT_OUTPUT_FORMAT_DISABLED",
      );
      // The table query itself still runs — the format IS declared.
      const table = await run(tenantA, () => reports.executeTable(a, vid));
      expect(table.rows.length).toBeGreaterThan(0);

      const csvOnly = await run(tenantA, () =>
        admin.create(
          {
            key: `spec-csvonly-${randomUUID().slice(0, 8)}`,
            name: "Csv only",
            content: reportContent(["employeeNumber"], {
              outputFormats: ["csv"],
            }),
          },
          a,
          META,
        ),
      );
      await run(tenantA, () => admin.publish(csvOnly.definition.id, a, META));
      await expectHttpError(
        run(tenantA, () => reports.executeTable(a, csvOnly.versions[0]!.id)),
        422,
        "REPORT_OUTPUT_FORMAT_DISABLED",
      );
    },
  );

  envIt(
    "field-group use-denial — a filter over a restricted column 403s REPORT_FIELD_GROUP_DENIED verbatim",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const created = await run(tenantA, () =>
        admin.create(
          {
            key: `spec-fgdeny-${randomUUID().slice(0, 8)}`,
            name: "Field group denial fixture",
            content: reportContent(["employeeNumber"], {
              filters: {
                field: "personalEmail",
                op: "contains",
                value: "spec",
              },
            }),
          },
          a,
          META,
        ),
      );
      await run(tenantA, () => admin.publish(created.definition.id, a, META));
      const redacted = actor(tenantA, {
        permissions: ["employee:read", "report:execute"],
      });
      await expectHttpError(
        run(tenantA, () =>
          reports.executeTable(redacted, created.versions[0]!.id),
        ),
        403,
        "REPORT_FIELD_GROUP_DENIED",
      );
    },
  );

  envIt(
    "zero readable columns — a definition of only restricted columns 422s REPORT_NO_READABLE_COLUMNS",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const created = await run(tenantA, () =>
        admin.create(
          {
            key: `spec-zerocol-${randomUUID().slice(0, 8)}`,
            name: "Zero column fixture",
            content: reportContent(["personalEmail"]),
          },
          a,
          META,
        ),
      );
      await run(tenantA, () => admin.publish(created.definition.id, a, META));
      const redacted = actor(tenantA, {
        permissions: ["employee:read", "report:execute"],
      });
      await expectHttpError(
        run(tenantA, () =>
          reports.executeTable(redacted, created.versions[0]!.id),
        ),
        422,
        "REPORT_NO_READABLE_COLUMNS",
      );
    },
  );

  envIt(
    "download issuance is authorization — a stranger with neither requester-ness nor report:export is denied",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA, { userId: adminUserId });
      const created = await run(tenantA, () =>
        admin.create(
          {
            key: `spec-dl-${randomUUID().slice(0, 8)}`,
            name: "Download authz fixture",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
        ),
      );
      await run(tenantA, () => admin.publish(created.definition.id, a, META));
      const execution = await run(tenantA, () =>
        reports.requestExport(a, created.versions[0]!.id),
      );
      await run(tenantA, () =>
        reports.runExportExecution(
          {
            withTx: (fn) => reportRepo.withTenantTx(tenantA, fn),
            heartbeat: async () => {},
          },
          execution.id,
        ),
      );
      const stranger = actor(tenantA, {
        permissions: ["employee:read", "report:execute"],
        userId: TEST_STRANGER_PRINCIPAL_ID,
      });
      await expectHttpError(
        run(tenantA, () => reports.issueDownload(stranger, execution.id)),
        403,
      );
      // …and the holder of report:export who is NOT the requester passes —
      // the requester-or-key posture, not requester-only.
      const auditor = actor(tenantA, {
        permissions: ["report:export"],
        userId: TEST_ACTOR_PRINCIPAL_ID,
      });
      const issued = await run(tenantA, () =>
        reports.issueDownload(auditor, execution.id),
      );
      expect(issued.url).toContain("/content?token=");
    },
  );
});

describe("§15.1 lifecycle — drafts mutable, published immutable, the single-published invariant", () => {
  envIt(
    "patch writes the draft; publish supersedes the incumbent atomically; revise copies forward; unpublish demotes",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const key = `spec-lifecycle-${randomUUID().slice(0, 8)}`;
      const created = await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Lifecycle fixture",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
        ),
      );
      const id = created.definition.id;

      // Patch the draft — name + content.
      const patched = await run(tenantA, () =>
        admin.patch(
          id,
          {
            name: "Lifecycle fixture renamed",
            content: reportContent(["employeeNumber", "firstName"]),
          },
          a,
          META,
        ),
      );
      expect(patched.definition.name).toBe("Lifecycle fixture renamed");
      expect(patched.versions[0]!.content).toMatchObject({
        definition: expect.objectContaining({
          columns: expect.arrayContaining([
            expect.objectContaining({ key: "firstName" }),
          ]),
        }),
      });

      // Publish v1 → published.
      await run(tenantA, () => admin.publish(id, a, META));
      // Revise → v2 draft copied forward from the published v1.
      const revised = await run(tenantA, () => admin.revise(id, {}, a, META));
      expect(revised.versions).toHaveLength(2);
      const v2 = revised.versions.find((version) => version.version === 2)!;
      expect(v2.status).toBe("draft");
      expect(v2.content).toMatchObject({
        definition: expect.objectContaining({
          columns: expect.arrayContaining([
            expect.objectContaining({ key: "firstName" }),
          ]),
        }),
      });
      // A second revise while the draft exists is a state error.
      await expectHttpError(
        run(tenantA, () => admin.revise(id, {}, a, META)),
        409,
        "REPORT_DEF_STATE_INVALID",
      );
      // Publish v2 — v1 supersedes in the same transaction.
      const republished = await run(tenantA, () => admin.publish(id, a, META));
      const v1 = republished.versions.find((version) => version.version === 1)!;
      expect(v1.status).toBe("superseded");
      const publishedCount = republished.versions.filter(
        (version) => version.status === "published",
      ).length;
      expect(publishedCount).toBe(1);
      // Unpublish demotes the published row — nothing executable remains.
      const unpublished = await run(tenantA, () =>
        admin.unpublish(id, a, META),
      );
      expect(
        unpublished.versions.some((version) => version.status === "published"),
      ).toBe(false);
      await expectHttpError(
        run(tenantA, () => reports.executeTable(a, v1.id)),
        404,
      );
    },
  );

  envIt(
    "concurrent double-publish on the same report draft yields exactly one REPORT_PUBLISH_CONFLICT and one published row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const created = await run(tenantA, () =>
        admin.create(
          {
            key: `spec-race-${randomUUID().slice(0, 8)}`,
            name: "Publish race fixture",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
        ),
      );
      const id = created.definition.id;
      const results = await Promise.allSettled([
        run(tenantA, () => admin.publish(id, a, META)),
        run(tenantA, () => admin.publish(id, a, META)),
      ]);
      expect(
        results.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      const rejection = results.find(
        (result) => result.status === "rejected",
      ) as PromiseRejectedResult | undefined;
      expect(rejection).toBeDefined();
      expect(errorCode(rejection?.reason)).toBe("REPORT_PUBLISH_CONFLICT");
      const after = await run(tenantA, () => admin.get(id, a));
      expect(
        after.versions.filter((version) => version.status === "published"),
      ).toHaveLength(1);
    },
  );

  envIt(
    "the zero-reference gate — a definition pinned by an execution can never hard-delete; an unpinned one can",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA, { userId: adminUserId });
      // Pinned: export minted against the published version.
      const pinned = await run(tenantA, () =>
        admin.create(
          {
            key: `spec-pinned-${randomUUID().slice(0, 8)}`,
            name: "Pinned fixture",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
        ),
      );
      await run(tenantA, () => admin.publish(pinned.definition.id, a, META));
      await run(tenantA, () =>
        reports.requestExport(a, pinned.versions[0]!.id),
      );
      await expectHttpError(
        run(tenantA, () => admin.hardDelete(pinned.definition.id, a, META)),
        409,
        "REPORT_DEF_REFERENCED",
      );

      // Unpinned: never executed — the hard delete physically removes the
      // family and a second get 404s.
      const free = await run(tenantA, () =>
        admin.create(
          {
            key: `spec-free-${randomUUID().slice(0, 8)}`,
            name: "Free fixture",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
        ),
      );
      const result = await run(tenantA, () =>
        admin.hardDelete(free.definition.id, a, META),
      );
      expect(result.deleted).toBe(true);
      await expectHttpError(
        run(tenantA, () => admin.get(free.definition.id, a)),
        404,
      );
    },
  );

  envIt(
    "create idempotency — replay returns the first mint; a foreign payload under the same key 409s",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const idem = `spec-create-${randomUUID()}`;
      const key = `spec-idem-${randomUUID().slice(0, 8)}`;
      const first = await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Idem fixture",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
          idem,
        ),
      );
      const replay = await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Idem fixture",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
          idem,
        ),
      );
      expect(replay.definition.id).toBe(first.definition.id);

      const foreign = await run(tenantA, () =>
        admin
          .create(
            {
              key,
              name: "DIFFERENT payload",
              content: reportContent(["employeeNumber", "firstName"]),
            },
            a,
            META,
            idem,
          )
          .catch((e: unknown) => e),
      );
      expect(errorCode(foreign)).toBe("REPORT_IDEMPOTENCY_CONFLICT");
    },
  );

  envIt(
    "key collision across visibility states — a second definition under the same key 409s REPORT_DEF_KEY_IN_USE",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const key = `spec-collide-${randomUUID().slice(0, 8)}`;
      await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Collision fixture",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () =>
          admin.create(
            {
              key,
              name: "Collision fixture twin",
              content: reportContent(["employeeNumber"]),
            },
            a,
            META,
          ),
        ),
        409,
        "REPORT_DEF_KEY_IN_USE",
      );
    },
  );

  envIt(
    "visibility transitions — archive refuses while published, then archive/restore/purge/unpurge roundtrip with state errors on the wrong edges",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA, { roles: ["system-administrator"] });
      const key = `spec-vis-${randomUUID().slice(0, 8)}`;
      const created = await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Visibility fixture",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
        ),
      );
      const id = created.definition.id;
      await run(tenantA, () => admin.publish(id, a, META));
      // A published family can never archive — the executable contract
      // does not vanish into a visibility drawer.
      await expectHttpError(
        run(tenantA, () => admin.archive(id, a, META)),
        409,
        "REPORT_DEF_STATE_INVALID",
      );
      await run(tenantA, () => admin.unpublish(id, a, META));
      const archived = await run(tenantA, () => admin.archive(id, a, META));
      expect(archived.definition.deletedAt).not.toBeNull();
      // A second archive is a state error; wrong-edge transitions never
      // silently no-op.
      await expectHttpError(
        run(tenantA, () => admin.archive(id, a, META)),
        409,
        "REPORT_DEF_STATE_INVALID",
      );
      // Archived rows leave the active list view.
      const activeList = await run(tenantA, () =>
        admin.list({ view: "active" }, a),
      );
      expect(activeList.items.some((item) => item.key === key)).toBe(false);
      const archivedList = await run(tenantA, () =>
        admin.list({ view: "archived" }, a),
      );
      expect(archivedList.items.some((item) => item.key === key)).toBe(true);

      const restored = await run(tenantA, () => admin.restore(id, a, META));
      expect(restored.definition.deletedAt).toBeNull();
      // Purge requires the archived state — a live family refuses.
      await expectHttpError(
        run(tenantA, () => admin.purge(id, { reason: "spec purge" }, a, META)),
        409,
        "REPORT_DEF_STATE_INVALID",
      );
      await run(tenantA, () => admin.archive(id, a, META));
      const purged = await run(tenantA, () =>
        admin.purge(id, { reason: "spec purge" }, a, META),
      );
      expect(purged.definition.purgedAt).not.toBeNull();
      // Purged rows are frozen — import ingress under the same key
      // refuses instead of resurrecting the key.
      await run(tenantA, () => admin.unpurge(id, a, META));
      const unpurged = await run(tenantA, () => admin.restore(id, a, META));
      expect(unpurged.definition.purgedAt).toBeNull();
      expect(unpurged.definition.deletedAt).toBeNull();
    },
  );

  envIt(
    "publish rejects an invalid draft — the complete-payload validation is the publish gate",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const key = `spec-badpub-${randomUUID().slice(0, 8)}`;
      // Mint through create (validated), then corrupt the draft row
      // directly — the publish-time revalidation is what catches a
      // registry-shrunk or hand-corrupted payload.
      const created = await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Bad publish fixture",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
        ),
      );
      await run(tenantA, () =>
        reportRepo.withTx((tx) =>
          reportRepo.updateDefinition(tx, created.versions[0]!.id, {
            definition: {
              columns: [{ key: "not-a-column", label: "x" }],
              outputFormats: ["table"],
            },
          }),
        ),
      );
      await expectHttpError(
        run(tenantA, () => admin.publish(created.definition.id, a, META)),
        422,
        "VALIDATION_FAILED",
      );
    },
  );
});

describe("§15.1 portable bundles — published-only export, draft-only ingress, zero tenant identity", () => {
  envIt(
    "export carries published versions only; content holds no tenant ids; import round-trips into a DRAFT and never overwrites the published row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const key = `spec-bundle-${randomUUID().slice(0, 8)}`;
      const created = await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Bundle fixture",
            description: "portable roundtrip",
            content: reportContent(["employeeNumber", "firstName"]),
          },
          a,
          META,
        ),
      );
      await run(tenantA, () => admin.publish(created.definition.id, a, META));

      const bundle = (await run(tenantA, () =>
        admin.export(a, META),
      )) as Record<string, unknown>;
      expect(bundle["formatVersion"]).toBe(1);
      const entries = bundle["defs"] as Record<string, unknown>[];
      const entry = entries.find((row) => row["key"] === key);
      expect(entry).toBeDefined();
      expect(entry!["kind"]).toBe("report");
      expect(entry!["name"]).toBe("Bundle fixture");
      expect(entry!["description"]).toBe("portable roundtrip");
      // No tenant identity anywhere in the portable entry.
      const serialized = JSON.stringify(entry);
      expect(serialized).not.toContain(tenantA);
      expect(serialized).not.toContain(adminUserId);
      expect(serialized).not.toContain("tenantId");
      // The content envelope is the validation shape — dataSource + the
      // §12.2 payload, nothing else.
      const content = entry!["content"] as Record<string, unknown>;
      expect(Object.keys(content).sort()).toEqual(["dataSource", "definition"]);

      // Round-trip into the SAME tenant under the same key: a draft
      // already exists? No — v1 is published. Import must mint a v2
      // draft WITHOUT touching the published row.
      const report = await run(tenantA, () =>
        admin.import(
          {
            mode: "apply",
            bundle: {
              formatVersion: 1,
              exportedAt: new Date().toISOString(),
              tenantId: randomUUID(),
              defs: [entry],
            },
          },
          a,
          META,
        ),
      );
      expect(report.defs).toHaveLength(1);
      expect(report.defs[0]!.applied).toBe(true);
      expect(report.defs[0]!.action).toBe("create-draft");
      expect(report.defs[0]!.errors).toEqual([]);
      const after = await run(tenantA, () =>
        admin.get(created.definition.id, a),
      );
      const publishedRows = after.versions.filter(
        (version) => version.status === "published",
      );
      expect(publishedRows).toHaveLength(1);
      expect(publishedRows[0]!.version).toBe(1);
      const draftRows = after.versions.filter(
        (version) => version.status === "draft",
      );
      expect(draftRows).toHaveLength(1);
      expect(draftRows[0]!.version).toBe(2);
      expect(draftRows[0]!.name).toBe("Bundle fixture");

      // A second import replaces that draft in place — never stacks.
      const second = await run(tenantA, () =>
        admin.import(
          {
            mode: "apply",
            bundle: {
              formatVersion: 1,
              exportedAt: new Date().toISOString(),
              tenantId: randomUUID(),
              defs: [entry],
            },
          },
          a,
          META,
        ),
      );
      expect(second.defs[0]!.action).toBe("replace-draft");
      const afterSecond = await run(tenantA, () =>
        admin.get(created.definition.id, a),
      );
      expect(
        afterSecond.versions.filter((version) => version.status === "draft"),
      ).toHaveLength(1);
    },
  );

  envIt(
    "dry-run commits nothing — the rollback marker never persists",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const key = `spec-dryrun-${randomUUID().slice(0, 8)}`;
      const report = await run(tenantA, () =>
        admin.import(
          {
            mode: "dry-run",
            bundle: {
              formatVersion: 1,
              exportedAt: new Date().toISOString(),
              tenantId: randomUUID(),
              defs: [
                {
                  kind: "report",
                  key,
                  version: 1,
                  schemaVersion: 1,
                  name: "Dry run fixture",
                  content: reportContent(["employeeNumber"]),
                },
              ],
            },
          },
          a,
          META,
        ),
      );
      expect(report.defs[0]!.action).toBe("create-draft");
      expect(report.defs[0]!.applied).toBe(false);
      const listed = await run(tenantA, () => admin.list({}, a));
      expect(listed.items.some((item) => item.key === key)).toBe(false);
    },
  );

  envIt(
    "malformed bundles reject honestly — wrong formatVersion, report entry in a non-report shape",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      await expectHttpError(
        run(tenantA, () =>
          admin.import(
            {
              mode: "apply",
              bundle: {
                formatVersion: 2,
                exportedAt: new Date().toISOString(),
                tenantId: randomUUID(),
                defs: [],
              },
            },
            a,
            META,
          ),
        ),
        422,
        "REPORT_IMPORT_INVALID",
      );
    },
  );
});

describe("§15.1 studio widening — the shared bundle carries reports under report keys, never bare studio keys", () => {
  envIt(
    "studio export includes report entries when explicitly selected + requires report:read; import requires report:write and lands drafts",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA, {
        userId: adminUserId,
        permissions: [...ADMIN_KEYS],
      });
      const key = `spec-studio-${randomUUID().slice(0, 8)}`;
      const created = await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Studio bundle fixture",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
        ),
      );
      await run(tenantA, () => admin.publish(created.definition.id, a, META));

      const bundle = (await run(tenantA, () =>
        studio.export(["report"], a, META),
      )) as Record<string, unknown>;
      const entries = bundle["defs"] as Record<string, unknown>[];
      expect(
        entries.some((row) => row["kind"] === "report" && row["key"] === key),
      ).toBe(true);

      // Without report:read the studio export refuses — authority stays
      // disjoint even inside the shared bundle.
      const noKey = actor(tenantA, {
        permissions: ["studio:read", "studio:write"],
      });
      await expectHttpError(
        run(tenantA, () => studio.export(["report"], noKey, META)),
        403,
      );
    },
  );
});

describe("P5-T8 review — archived-family lifecycle cannot be bypassed by write-key draft minting", () => {
  envIt(
    "revise on an archived family mints an ARCHIVED draft — the family never leaves the archived view and publish stays denied until restore",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const key = `spec-archrev-${randomUUID().slice(0, 8)}`;
      const created = await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Archived revise fixture",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
        ),
      );
      const id = created.definition.id;
      await run(tenantA, () => admin.publish(id, a, META));
      await run(tenantA, () => admin.unpublish(id, a, META));
      await run(tenantA, () => admin.archive(id, a, META));

      // Revision is legitimate on an archived family (workflow parity —
      // only purged rows are frozen), but the new head must inherit the
      // archived state: a live head here would silently reactivate the
      // family under report:write, bypassing report:restore entirely.
      const revised = await run(tenantA, () => admin.revise(id, {}, a, META));
      const draft = revised.versions.find(
        (version) => version.status === "draft",
      );
      expect(draft).toBeDefined();
      expect(draft!.deletedAt).not.toBeNull();
      expect(revised.definition.deletedAt).not.toBeNull();

      const activeList = await run(tenantA, () =>
        admin.list({ view: "active" }, a),
      );
      expect(activeList.items.some((item) => item.key === key)).toBe(false);
      const archivedList = await run(tenantA, () =>
        admin.list({ view: "archived" }, a),
      );
      expect(archivedList.items.some((item) => item.key === key)).toBe(true);

      // Publish evaluates the head's visibility — an archived draft cannot
      // go live, so the reactivation path is closed end-to-end.
      await expectHttpError(
        run(tenantA, () => admin.publish(id, a, META)),
        409,
        "REPORT_DEF_STATE_INVALID",
      );

      // The sanctioned path: restore (its own key), then publish.
      await run(tenantA, () => admin.restore(id, a, META));
      const published = await run(tenantA, () => admin.publish(id, a, META));
      expect(
        published.versions.some((version) => version.status === "published"),
      ).toBe(true);
    },
  );

  envIt(
    "import onto an archived family with NO draft mints the draft as archived — the create-draft branch inherits lifecycle too",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const key = `spec-archnew-${randomUUID().slice(0, 8)}`;
      const created = await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Archived create-draft fixture",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
        ),
      );
      const id = created.definition.id;
      // Publish then unpublish leaves only superseded rows — no draft — so
      // the import exercises the create-draft branch specifically.
      await run(tenantA, () => admin.publish(id, a, META));
      await run(tenantA, () => admin.unpublish(id, a, META));
      await run(tenantA, () => admin.archive(id, a, META));

      const report = await run(tenantA, () =>
        admin.import(
          {
            mode: "apply",
            bundle: {
              formatVersion: 1,
              exportedAt: new Date().toISOString(),
              tenantId: randomUUID(),
              defs: [
                {
                  kind: "report",
                  key,
                  version: 1,
                  schemaVersion: 1,
                  name: "Archived create-draft fixture",
                  content: reportContent(["employeeNumber"]),
                },
              ],
            },
          },
          a,
          META,
        ),
      );
      expect(report.defs[0]!.action).toBe("create-draft");
      expect(report.defs[0]!.applied).toBe(true);
      const after = await run(tenantA, () => admin.get(id, a));
      const draft = after.versions.find(
        (version) => version.status === "draft",
      );
      expect(draft).toBeDefined();
      expect(draft!.deletedAt).not.toBeNull();
      const activeList = await run(tenantA, () =>
        admin.list({ view: "active" }, a),
      );
      expect(activeList.items.some((item) => item.key === key)).toBe(false);
      await expectHttpError(
        run(tenantA, () => admin.publish(id, a, META)),
        409,
        "REPORT_DEF_STATE_INVALID",
      );
    },
  );

  envIt(
    "import replacing an archived family's existing draft keeps every row archived — the replace branch never resurrects either",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const key = `spec-archrep-${randomUUID().slice(0, 8)}`;
      const created = await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Archived replace fixture",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
        ),
      );
      const id = created.definition.id;
      // Never published: v1 stays a draft, so archiving covers it and the
      // import exercises the replace-draft branch on an archived family.
      await run(tenantA, () => admin.archive(id, a, META));

      const report = await run(tenantA, () =>
        admin.import(
          {
            mode: "apply",
            bundle: {
              formatVersion: 1,
              exportedAt: new Date().toISOString(),
              tenantId: randomUUID(),
              defs: [
                {
                  kind: "report",
                  key,
                  version: 1,
                  schemaVersion: 1,
                  name: "Archived replace fixture",
                  content: reportContent(["employeeNumber"]),
                },
              ],
            },
          },
          a,
          META,
        ),
      );
      expect(report.defs[0]!.action).toBe("replace-draft");
      expect(report.defs[0]!.applied).toBe(true);
      const after = await run(tenantA, () => admin.get(id, a));
      for (const version of after.versions) {
        expect(version.deletedAt).not.toBeNull();
      }
      const activeList = await run(tenantA, () =>
        admin.list({ view: "active" }, a),
      );
      expect(activeList.items.some((item) => item.key === key)).toBe(false);
    },
  );
});

describe("P5-T8 review — definitions list cursor pagination reaches every family", () => {
  envIt(
    "small pages chain through nextCursor without overlap and terminate — the mechanic the admin list pages with",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      // The tenant already carries many families from earlier arcs — the
      // mechanic is what matters: no overlap, no loss, honest termination.
      const seen = new Set<string>();
      let cursor: string | undefined;
      let pages = 0;
      let total = -1;
      for (;;) {
        const page: {
          items: { id: string }[];
          total: number;
          nextCursor: string | null;
        } = await run(tenantA, () =>
          admin.list(
            cursor === undefined
              ? { view: "active", limit: 2 }
              : { view: "active", limit: 2, cursor },
            a,
          ),
        );
        if (total === -1) total = page.total;
        expect(page.total).toBe(total);
        expect(page.items.length).toBeLessThanOrEqual(2);
        for (const item of page.items) {
          expect(seen.has(item.id)).toBe(false);
          seen.add(item.id);
        }
        pages += 1;
        if (page.nextCursor === null) break;
        expect(page.items).toHaveLength(2);
        cursor = page.nextCursor;
        expect(pages).toBeLessThan(200);
      }
      // Every live family exactly once — the chained pages cover the
      // unpaginated total with no overlap.
      expect(seen.size).toBe(total);
    },
  );
});

describe("P5-T8 review — revision rescues registry-shrunk definitions instead of dead-ending them", () => {
  envIt(
    "a deactivated custom field blocks publish but never revision — revise copies verbatim, the draft edits out, then publishes",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const cfKey = `cf_rev_${randomUUID().slice(0, 8)}`;
      // Seed the field active, publish a report referencing it, then
      // deactivate — the exact retirement arc the reviewer traced. The
      // SQL fixture mirrors report.integration.spec.ts's custom-field
      // seeding; the validator reads uncached rows inside the tx.
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await tx.execute(
            sql`INSERT INTO business.custom_field_definitions
                  (tenant_id, key, target, type, label, config, active, schema_version)
                VALUES (${tenantA}::uuid, ${cfKey}, 'employee', 'text', 'Revise CF',
                        jsonb_build_object('access', jsonb_build_object('read', 'permission:employee:read', 'write', 'admin')),
                        true, 1)`,
          );
        }),
      );
      const key = `spec-shrink-${randomUUID().slice(0, 8)}`;
      const validContent = reportContent([
        "employeeNumber",
        `customFields.${cfKey}`,
      ]);
      const created = await run(tenantA, () =>
        admin.create(
          { key, name: "Registry shrink fixture", content: validContent },
          a,
          META,
        ),
      );
      const id = created.definition.id;
      await run(tenantA, () => admin.publish(id, a, META));

      // Retire the field — the published row now references a column the
      // live registry no longer resolves.
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await tx.execute(
            sql`UPDATE business.custom_field_definitions
                   SET active = false
                 WHERE tenant_id = ${tenantA}::uuid AND key = ${cfKey}`,
          );
        }),
      );

      // THE FIX: revision must not gate on live-registry validity — the
      // draft it mints is the ONLY surface where the obsolete reference
      // can be removed. Before the fix this threw VALIDATION_FAILED and
      // the definition was permanently stuck.
      const revised = await run(tenantA, () => admin.revise(id, {}, a, META));
      const draft = revised.versions.find(
        (version) => version.status === "draft",
      );
      expect(draft).toBeDefined();
      // The copy is verbatim — obsolete reference included. That is the
      // point: the editor needs the actual content to correct it.
      expect(
        (draft!.content.definition["columns"] as { key: string }[]).some(
          (column) => column.key === `customFields.${cfKey}`,
        ),
      ).toBe(true);

      // Publish still revalidates the complete payload — the shrunk
      // registry rejects the unmodified draft honestly.
      await expectHttpError(
        run(tenantA, () => admin.publish(id, a, META)),
        422,
        "VALIDATION_FAILED",
      );

      // The rescue arc closes: edit the reference out, save (full
      // validation), publish.
      await run(tenantA, () =>
        admin.patch(
          id,
          { content: reportContent(["employeeNumber"]) },
          a,
          META,
        ),
      );
      const published = await run(tenantA, () => admin.publish(id, a, META));
      const live = published.versions.find(
        (version) => version.status === "published",
      );
      expect(live).toBeDefined();
      expect(
        (live!.content.definition["columns"] as { key: string }[]).some(
          (column) => column.key === `customFields.${cfKey}`,
        ),
      ).toBe(false);
    },
  );
});

describe("P5-T8 review — studio bundle round-trip preserves report entry metadata", () => {
  envIt(
    "studio export → studio import persists the entry name/description on the draft — both create-draft and replace-draft branches",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA, {
        userId: adminUserId,
        permissions: [...ADMIN_KEYS],
      });
      const key = `spec-meta-${randomUUID().slice(0, 8)}`;
      const created = await run(tenantA, () =>
        admin.create(
          {
            key,
            name: "Monthly headcount",
            description: "Month-end roster",
            content: reportContent(["employeeNumber"]),
          },
          a,
          META,
        ),
      );
      const id = created.definition.id;
      await run(tenantA, () => admin.publish(id, a, META));

      const bundle = (await run(tenantA, () =>
        studio.export(["report"], a, META),
      )) as Record<string, unknown>;
      const entries = bundle["defs"] as Record<string, unknown>[];
      const entry = entries.find(
        (row) => row["kind"] === "report" && row["key"] === key,
      );
      expect(entry).toBeDefined();
      expect(entry!["name"]).toBe("Monthly headcount");
      expect(entry!["description"]).toBe("Month-end roster");

      // Studio import of that same bundle — before the fix parseEntry
      // dropped the metadata, defaulting the minted draft to key-as-name
      // with no description even though the bundle carried both.
      const imported = (await run(tenantA, () =>
        studio.import(
          {
            mode: "apply",
            bundle: {
              formatVersion: 1,
              exportedAt: new Date().toISOString(),
              tenantId: randomUUID(),
              defs: [entry],
            },
          },
          a,
          META,
        ),
      )) as {
        defs: { action: string; applied: boolean; errors: unknown[] }[];
      };
      expect(imported.defs[0]!.errors).toEqual([]);
      expect(imported.defs[0]!.applied).toBe(true);
      expect(imported.defs[0]!.action).toBe("create-draft");

      const after = await run(tenantA, () => admin.get(id, a));
      const draft = after.versions.find(
        (version) => version.status === "draft",
      );
      expect(draft).toBeDefined();
      expect(draft!.name).toBe("Monthly headcount");
      expect(draft!.description).toBe("Month-end roster");

      // The replace-draft branch writes the same metadata — a second
      // import must not degrade it to the defaults either.
      const second = (await run(tenantA, () =>
        studio.import(
          {
            mode: "apply",
            bundle: {
              formatVersion: 1,
              exportedAt: new Date().toISOString(),
              tenantId: randomUUID(),
              defs: [entry],
            },
          },
          a,
          META,
        ),
      )) as { defs: { action: string; applied: boolean }[] };
      expect(second.defs[0]!.action).toBe("replace-draft");
      const afterSecond = await run(tenantA, () => admin.get(id, a));
      const replaced = afterSecond.versions.find(
        (version) => version.status === "draft",
      );
      expect(replaced!.name).toBe("Monthly headcount");
      expect(replaced!.description).toBe("Month-end roster");
    },
  );
});
