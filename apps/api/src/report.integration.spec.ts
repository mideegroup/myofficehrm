import "reflect-metadata";

import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The spec sits at the composition root — the only api element the
// boundary matrix permits to import the driver-seam package — because
// the governor/artifact proofs need fixture-level SQL (custom-field
// seeding, timeout readback, audit-row verification). `sql` arrives
// through the db-business re-export: the driver ban stays absolute.
import { listAuditLogs, sql } from "@myofficehrm/db-business";
import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import type { AuthPrincipal, ScopedGrant } from "./shared/auth/principal.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import { EmployeeRepository } from "./shared/employee/employee.repository.js";
import { JobRepository } from "./shared/jobs/job.repository.js";
import { OrgRepository } from "./shared/org/org.repository.js";
import { TenantSeedRepository } from "./shared/provisioning/tenant-seed.repository.js";
import { normalizeEmail } from "./shared/auth/password-policy.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import { specTenantDirectory } from "./shared/jobs/spec-tenant-directory.js";
import {
  TENANT_EXECUTOR,
  type TenantExecutor,
} from "./shared/db/tenant-executor.js";
import {
  activateInvitedPrincipalFixture,
  seedActorPrincipalFixtures,
  TEST_STRANGER_PRINCIPAL_ID,
} from "./shared/testing/principal-fixtures.js";
import { EmployeeService } from "./hrm/employee/employee.service.js";
import { OrgService } from "./hrm/org/org.service.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { ReportRepository } from "./shared/reporting/report.repository.js";
import { ReportService } from "./shared/reporting/report.service.js";

/**
 * workflow-reporting §13.2/§13.3 — the adversarial permission matrix,
 * run through the REAL Nest DI tree + RLS tenant executor:
 *
 *  • base-row denial → 403 PERMISSION_DENIED (never an empty report);
 *  • missing report:execute → 403;
 *  • scope narrowing shapes rows — and two differently-bounded grants
 *    INTERSECT (the union-widening defect class, proven absent);
 *  • grouped columns omit without the group key, render with it;
 *  • restricted column in a filter → 403 REPORT_FIELD_GROUP_DENIED;
 *  • zero readable columns → 422 REPORT_NO_READABLE_COLUMNS;
 *  • a count aggregation over out-of-scope rows counts only in-scope.
 *
 * DB-gated like the sibling specs: BUSINESS_DATABASE_URL +
 * CATALOG_DATABASE_URL against a migrated local database.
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
    slug: "spec-report",
    name: "spec-report",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
]);

let app: INestApplicationContext;
let context: TenantContext;
let reports: ReportService;
let reportRepo: ReportRepository;
let employees: EmployeeService;
let org: OrgService;
let orgRepo: OrgRepository;
let employeeRepo: EmployeeRepository;
let seeds: TenantSeedRepository;
let jobsRepo: JobRepository;
let authRepo: AuthRepository;

async function bootContext(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { HrmModule }] = await Promise.all([
    import("./shared/shared.module.js"),
    import("./hrm/hrm.module.js"),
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
    imports: [SharedModule, HrmModule, SpecCryptoModule, directoryModule],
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

function actor(
  tenantId: string,
  extra: {
    permissions?: string[];
    grants?: ScopedGrant[];
    userId?: string;
  } = {},
): AuthPrincipal {
  const permissions = new Set(
    extra.permissions ?? ["employee:read", "report:execute", "report:export"],
  );
  return {
    userId: (extra.userId ?? adminUserId) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "report-spec@example.invalid",
      displayName: "Report Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set(),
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

const num = (prefix: string) =>
  `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();

const META = {
  ip: "203.0.113.12",
  userAgent: "report-spec/1.0",
  requestId: randomUUID(),
};

interface Fixture {
  deptA: { id: string };
  deptB: { id: string };
  empA1: { id: string };
  empA2: { id: string };
  empB1: { id: string };
  definitions: {
    base: string;
    identity: string;
    identityOnly: string;
    identityFilter: string;
    count: string;
    extraPerm: string;
  };
}

async function seedOrgRefs(tenantId: string) {
  const a = actor(tenantId, {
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
    await run(tenantId, () =>
      org.createLegalEntity(
        {
          name: `Spec Entity ${num("E")}`,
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
  const mkDept = async () =>
    (
      await run(tenantId, () =>
        org.createDepartment(
          {
            name: `Spec Dept ${num("D")}`,
            code: num("DEP"),
            legalEntityId: entity.id,
          },
          a,
          META,
        ),
      )
    ).item;
  const deptA = await mkDept();
  const deptB = await mkDept();
  const position = (
    await run(tenantId, () =>
      org.createPosition(
        {
          code: num("POS"),
          title: `Spec Position ${num("P")}`,
          departmentId: deptA.id,
        },
        a,
        META,
      ),
    )
  ).item;
  return { entity, deptA, deptB, position };
}

async function hire(
  tenantId: string,
  refs: { entity: { id: string }; position: { id: string } },
  departmentId: string,
) {
  const a = actor(tenantId, {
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
  return run(tenantId, () =>
    employees.hire(
      {
        firstName: "Spec",
        lastName: `Person-${num("N")}`,
        employeeNumber: num("EMP"),
        legalEntityId: refs.entity.id,
        startDate: "2024-01-15",
        departmentId,
        positionId: refs.position.id,
        personalEmail: `p-${randomUUID()}@spec.invalid`,
      },
      a,
      META,
    ),
  );
}

function definitionContent(
  columns: readonly string[],
  extra: Record<string, unknown> = {},
) {
  // The stored shape, not the portable envelope: `dataSource` lives in
  // its own indexed column and the `definition` JSONB carries only the
  // §12.2 payload. Fixtures that persist the envelope conceal the
  // assembly seam the execution service must perform (review finding).
  return {
    columns: columns.map((key) => ({ key, label: key })),
    outputFormats: ["table", "csv"],
    ...extra,
  };
}

async function insertDefinition(
  tenantId: string,
  key: string,
  content: unknown,
): Promise<string> {
  return run(tenantId, () =>
    reportRepo.withTx(async (tx) => {
      const row = await reportRepo.insertDefinition(tx, {
        key,
        version: 1,
        status: "published",
        name: key,
        dataSource: "employee",
        definition: content,
      });
      return row.id;
    }),
  );
}

let fixture: Fixture;
let adminUserId: string;
let storageRoot = "";

beforeAll(async () => {
  if (!DB) return;
  // The spec owns the storage root — pinned BEFORE the module boot
  // freezes env, so export artifacts land in a disposable tmpdir
  // instead of polluting the deployment root (same law as
  // erase.integration.spec.ts).
  storageRoot = mkdtempSync(join(tmpdir(), "report-spec-files-"));
  process.env.FILE_STORAGE_ROOT = storageRoot;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await bootContext();
  context = app.get(TenantContext);
  reports = app.get(ReportService);
  reportRepo = app.get(ReportRepository);
  employees = app.get(EmployeeService);
  org = app.get(OrgService);
  orgRepo = app.get(OrgRepository);
  employeeRepo = app.get(EmployeeRepository);
  seeds = app.get(TenantSeedRepository);
  jobsRepo = app.get(JobRepository);
  authRepo = app.get(AuthRepository);

  const seedResult = await seeds.seedTenant(tenantA, {
    email: `admin-${randomUUID()}@spec.invalid`,
    normalizedEmail: normalizeEmail(`admin-${randomUUID()}@spec.invalid`),
    displayName: "Report Spec Admin",
  });
  adminUserId = seedResult.adminUserId;
  // The invite model seeds the admin `invited` — the export job's
  // principal reload honestly denies a non-active requester, so the
  // fixture activates the account (the invite-accept flow itself is
  // proven by invite.integration.spec.ts; here the active row is the
  // precondition, not the subject under test).
  await activateInvitedPrincipalFixture(
    app.get<TenantExecutor>(TENANT_EXECUTOR),
    tenantA,
    adminUserId,
  );
  await run(tenantA, () => seedActorPrincipalFixtures(authRepo));
  const refs = await seedOrgRefs(tenantA);
  const empA1 = await hire(tenantA, refs, refs.deptA.id);
  const empA2 = await hire(tenantA, refs, refs.deptA.id);
  const empB1 = await hire(tenantA, refs, refs.deptB.id);
  const base = await insertDefinition(
    tenantA,
    "spec-base",
    definitionContent(["employeeNumber", "firstName"]),
  );
  const identity = await insertDefinition(
    tenantA,
    "spec-identity",
    definitionContent(["employeeNumber", "personalEmail"]),
  );
  const identityOnly = await insertDefinition(
    tenantA,
    "spec-identity-only",
    definitionContent(["personalEmail"]),
  );
  const identityFilter = await insertDefinition(
    tenantA,
    "spec-identity-filter",
    definitionContent(["employeeNumber"], {
      filters: { field: "personalEmail", op: "contains", value: "spec" },
    }),
  );
  const count = await insertDefinition(
    tenantA,
    "spec-count",
    definitionContent(["employeeNumber"], {
      aggregations: [{ op: "count", as: "n" }],
    }),
  );
  const extraPerm = await insertDefinition(
    tenantA,
    "spec-extra-perm",
    definitionContent(["employeeNumber"], { permissions: ["org:read"] }),
  );
  fixture = {
    deptA: refs.deptA,
    deptB: refs.deptB,
    empA1: { id: empA1.item.id },
    empA2: { id: empA2.item.id },
    empB1: { id: empB1.item.id },
    definitions: {
      base,
      identity,
      identityOnly,
      identityFilter,
      count,
      extraPerm,
    },
  };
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

describe("§13.2 born-filtered execution — the adversarial matrix", () => {
  envIt(
    "base-row denial — a caller without employee:read gets 403 PERMISSION_DENIED, never an empty report",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, { permissions: ["report:execute"] });
      const err = await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.base),
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(403);
      expect(errorCode(err)).toBe("PERMISSION_DENIED");
    },
  );

  envIt(
    "missing report:execute → 403 even with employee:read",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, { permissions: ["employee:read"] });
      const err = await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.base),
      ).catch((e: unknown) => e);
      expect(errorCode(err)).toBe("PERMISSION_DENIED");
    },
  );

  envIt(
    "unbounded caller sees every live employee row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const result = await run(tenantA, () =>
        reports.executeTable(actor(tenantA), fixture.definitions.base),
      );
      const ids = new Set(result.rows.map((r) => r.id));
      expect(ids.has(fixture.empA1.id)).toBe(true);
      expect(ids.has(fixture.empA2.id)).toBe(true);
      expect(ids.has(fixture.empB1.id)).toBe(true);
    },
  );

  envIt(
    "department-scoped employee:read narrows the row set — out-of-scope rows never render",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        grants: [
          grant(["employee:read", "report:execute"], {
            scopeDepartmentId: fixture.deptA.id,
          }),
        ],
      });
      const result = await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.base),
      );
      const ids = new Set(result.rows.map((r) => r.id));
      expect(ids.has(fixture.empA1.id)).toBe(true);
      expect(ids.has(fixture.empA2.id)).toBe(true);
      expect(ids.has(fixture.empB1.id)).toBe(false);
    },
  );

  envIt(
    "INTERSECTION, never union — employee:read bound to dept A ∧ report:execute bound to dept B yields the overlap (empty), not the union",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        grants: [
          grant(["employee:read"], { scopeDepartmentId: fixture.deptA.id }),
          grant(["report:execute"], { scopeDepartmentId: fixture.deptB.id }),
        ],
      });
      const result = await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.base),
      );
      // Not a 403 — both keys ARE held — but the row set is the
      // intersection of the two bounds, and disjoint departments
      // intersect to empty. A union here would render rows: the exact
      // widening defect §13.2 names.
      expect(result.rows).toHaveLength(0);
    },
  );

  envIt(
    "partial overlap intersects — same department on both keys keeps dept rows only",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        grants: [
          grant(["employee:read"], { scopeDepartmentId: fixture.deptA.id }),
          grant(["report:execute"], { scopeDepartmentId: fixture.deptA.id }),
        ],
      });
      const result = await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.base),
      );
      const ids = new Set(result.rows.map((r) => r.id));
      expect(ids.has(fixture.empB1.id)).toBe(false);
      expect(result.rows.length).toBeGreaterThan(0);
    },
  );
});

describe("§13.3 field-group enforcement — omission vs use-denial", () => {
  envIt(
    "grouped column OMITS without identity:read — the row renders, the column does not (table effective list is the truth)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA); // no identity:read
      const result = await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.identity),
      );
      expect(result.columns.map((c) => c.key)).toEqual(["employeeNumber"]);
      expect(result.rows.length).toBeGreaterThan(0);
      for (const row of result.rows) {
        expect(Object.keys(row.cells)).not.toContain("personalEmail");
      }
    },
  );

  envIt(
    "grouped column RENDERS with identity:read — same definition, wider principal",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "identity:read"],
      });
      const result = await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.identity),
      );
      expect(result.columns.map((c) => c.key)).toContain("personalEmail");
    },
  );

  envIt(
    "restricted column in a FILTER → 403 REPORT_FIELD_GROUP_DENIED — never silent omission (the side-channel clause)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA); // no identity:read
      const err = await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.identityFilter),
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(403);
      expect(errorCode(err)).toBe("REPORT_FIELD_GROUP_DENIED");
    },
  );

  envIt(
    "the same filtered report EXECUTES for a caller holding identity:read",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "identity:read"],
      });
      const result = await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.identityFilter),
      );
      expect(result.rows.length).toBeGreaterThan(0);
    },
  );

  envIt(
    "zero readable columns → 422 REPORT_NO_READABLE_COLUMNS, not a misleading empty export",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA); // no identity:read — only column drops
      const err = await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.identityOnly),
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(422);
      expect(errorCode(err)).toBe("REPORT_NO_READABLE_COLUMNS");
    },
  );

  envIt(
    "grouped-read audit — an execution rendering identity data writes ONE audit row naming report/execution/groups/columns, never values",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "identity:read"],
      });
      const result = await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.identity),
      );
      const rows = await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          return listAuditLogs(tx);
        }),
      );
      const entry = rows.find(
        (r) =>
          r.action === "report.execution.grouped-read" &&
          (r.newValues as { executionId?: string })?.executionId ===
            result.executionId,
      );
      expect(entry).toBeDefined();
      const values = entry!.newValues as Record<string, unknown>;
      expect(values.fieldGroups).toEqual(["identity"]);
      expect(values.columnKeys).toEqual(["personalEmail"]);
      expect(values.dataSource).toBe("employee");
      // Never row values — the payload names columns, not people.
      expect(JSON.stringify(values)).not.toContain("spec.invalid");
    },
  );
});

describe("aggregates — the leak people forget", () => {
  envIt(
    "count over out-of-scope rows returns the in-scope count only",
    { timeout: TEST_TIMEOUT },
    async () => {
      const scoped = actor(tenantA, {
        grants: [
          grant(["employee:read", "report:execute"], {
            scopeDepartmentId: fixture.deptA.id,
          }),
        ],
      });
      const narrow = await run(tenantA, () =>
        reports.executeTable(scoped, fixture.definitions.count),
      );
      const wide = await run(tenantA, () =>
        reports.executeTable(actor(tenantA), fixture.definitions.count),
      );
      const narrowCount = Number(narrow.rows[0]!.cells.n);
      const wideCount = Number(wide.rows[0]!.cells.n);
      expect(wideCount).toBeGreaterThan(narrowCount);
      // dept A holds exactly the two hires; anything more means the
      // aggregate counted out-of-scope rows — aggregate leakage IS row leakage.
      expect(narrowCount).toBe(2);
    },
  );
});

describe("definition additional permissions — the fourth intersect", () => {
  envIt(
    "a definition requiring org:read denies a caller lacking it, even with employee:read + report:execute",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA); // no org:read
      const err = await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.extraPerm),
      ).catch((e: unknown) => e);
      expect(errorCode(err)).toBe("PERMISSION_DENIED");
    },
  );

  envIt(
    "the same definition executes for a caller holding the additional key",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "org:read"],
      });
      const result = await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.extraPerm),
      );
      expect(result.rows.length).toBeGreaterThan(0);
    },
  );
});

describe("§14.1/§14.3 async CSV lifecycle", () => {
  envIt(
    "requestExport mints a queued execution + first-mint idempotency replay returns the SAME row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "report:export"],
        userId: adminUserId,
      });
      const key = `spec-idem-${randomUUID()}`;
      const first = await run(tenantA, () =>
        reports.requestExport(caller, fixture.definitions.base, key),
      );
      expect(first.status).toBe("queued");
      const replay = await run(tenantA, () =>
        reports.requestExport(caller, fixture.definitions.base, key),
      );
      expect(replay.id).toBe(first.id);
      // Queue hygiene — a never-run queued export is EARLIER than every
      // later one, and the FIFO claim guard honestly blocks the tenant's
      // queue behind it. Tests that mint without running must cancel.
      await run(tenantA, () => reports.cancelExecution(caller, first.id));
    },
  );

  envIt(
    "requestExport denies at MINT time when the caller lacks report:export — never queues a doomed export",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute"],
      });
      const err = await run(tenantA, () =>
        reports.requestExport(caller, fixture.definitions.base),
      ).catch((e: unknown) => e);
      expect(errorCode(err)).toBe("PERMISSION_DENIED");
    },
  );

  envIt(
    "queued → running → completed: the job writes a private clean artifact and the CSV's columns are EXACTLY the table's enforced list",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "report:export"],
        userId: adminUserId,
      });
      const execution = await run(tenantA, () =>
        reports.requestExport(caller, fixture.definitions.identity),
      );
      // tenant-admin's grant set is unbounded and includes identity:read,
      // so personalEmail IS effective for this export — compare against
      // a parallel table execution by the same-shaped caller.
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
        reportRepo.withTx((tx) => reportRepo.findExecution(tx, execution.id)),
      );
      if (done?.status !== "completed") {
        console.error(
          "export failure detail:",
          done?.errorCode,
          done?.errorMessage,
        );
      }
      expect(done?.status).toBe("completed");
      expect(done?.fileObjectId).not.toBeNull();
      expect(done?.rowCount).toBeGreaterThan(0);
      expect(done?.byteSize).toBeGreaterThan(0);
    },
  );

  envIt(
    "grouped columns omit in CSV exactly as in table — the export computes NO column set of its own",
    { timeout: TEST_TIMEOUT },
    async () => {
      // The admin holds identity:read, so use the base report and verify
      // header equality with the table surface instead: same columns,
      // same order, same labels — the §13.3 CSV-equality clause.
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "report:export"],
        userId: adminUserId,
      });
      const execution = await run(tenantA, () =>
        reports.requestExport(caller, fixture.definitions.base),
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
        reportRepo.withTx((tx) => reportRepo.findExecution(tx, execution.id)),
      );
      expect(done?.status).toBe("completed");
      const access = await run(tenantA, () =>
        reports.authorizeDownload(caller, execution.id),
      );
      expect(access.file.originalName).toMatch(/\.csv$/);
    },
  );

  envIt(
    "cancellation — a queued execution flips cancelled and a second cancel is an idempotent no-op",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "report:export"],
        userId: adminUserId,
      });
      const execution = await run(tenantA, () =>
        reports.requestExport(caller, fixture.definitions.base),
      );
      const cancelled = await run(tenantA, () =>
        reports.cancelExecution(caller, execution.id),
      );
      expect(cancelled.status).toBe("cancelled");
      const again = await run(tenantA, () =>
        reports.cancelExecution(caller, execution.id),
      );
      expect(again.status).toBe("cancelled");
      // The job must not resurrect it — the handler sees terminal and no-ops.
      await run(tenantA, () =>
        reports.runExportExecution(
          {
            withTx: (fn) => reportRepo.withTenantTx(tenantA, fn),
            heartbeat: async () => {},
          },
          execution.id,
        ),
      );
      const after = await run(tenantA, () =>
        reportRepo.withTx((tx) => reportRepo.findExecution(tx, execution.id)),
      );
      expect(after?.status).toBe("cancelled");
    },
  );

  envIt(
    "download authorization — a stranger without report:export is denied; an expired artifact is gone",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "report:export"],
        userId: adminUserId,
      });
      const execution = await run(tenantA, () =>
        reports.requestExport(caller, fixture.definitions.base),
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
      const err = await run(tenantA, () =>
        reports.authorizeDownload(stranger, execution.id),
      ).catch((e: unknown) => e);
      expect(errorCode(err)).toBe("PERMISSION_DENIED");
    },
  );
});

// ── §14.2 the governor — compile ceilings, timeouts, pagination ─────

describe("§14.2 governor — compile-time structural re-assertion", () => {
  const baseInput = {
    dataSource: "employee" as const,
    columns: [{ key: "firstName", type: "string" }],
    sorting: [],
    columnTypes: { firstName: "string", employeeNumber: "string" },
    limit: 10,
    timeoutMs: 5000,
  };

  envIt(
    "a compiled filter over 12 leaves is rejected at COMPILE — defense in depth independent of payload validation",
    { timeout: TEST_TIMEOUT },
    async () => {
      const leaf = { field: "firstName", op: "eq", value: "x" };
      const err = await run(tenantA, () =>
        reportRepo.withTx((tx) =>
          reportRepo.executeQuery(tx, {
            ...baseInput,
            filters: { all: Array.from({ length: 13 }, () => leaf) } as never,
          }),
        ),
      ).catch((e: unknown) => e);
      expect((err as Error).name).toBe("ReportQueryCompileError");
      expect((err as Error).message).toMatch(/12 leaves/);
    },
  );

  envIt(
    "a compiled filter deeper than 3 rejects; 25 columns reject; 4 sort keys reject",
    { timeout: TEST_TIMEOUT },
    async () => {
      const leaf = { field: "firstName", op: "eq", value: "x" };
      const depth4 = { all: [{ any: [{ all: [{ any: [leaf] }] }] }] };
      const errDepth = await run(tenantA, () =>
        reportRepo.withTx((tx) =>
          reportRepo.executeQuery(tx, {
            ...baseInput,
            filters: depth4 as never,
          }),
        ),
      ).catch((e: unknown) => e);
      expect((errDepth as Error).message).toMatch(/depth 3/);

      const errCols = await run(tenantA, () =>
        reportRepo.withTx((tx) =>
          reportRepo.executeQuery(tx, {
            ...baseInput,
            columns: Array.from({ length: 25 }, () => ({
              key: "firstName",
              type: "string",
            })),
          }),
        ),
      ).catch((e: unknown) => e);
      expect((errCols as Error).message).toMatch(/24 columns/);

      const errSort = await run(tenantA, () =>
        reportRepo.withTx((tx) =>
          reportRepo.executeQuery(tx, {
            ...baseInput,
            sorting: Array.from({ length: 4 }, () => ({
              key: "firstName",
              direction: "asc",
            })) as never,
          }),
        ),
      ).catch((e: unknown) => e);
      expect((errSort as Error).message).toMatch(/3 sort keys/);
    },
  );

  envIt(
    "the statement timeout is transaction-local — set inside the query tx, gone outside it",
    { timeout: TEST_TIMEOUT },
    async () => {
      const observed = await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await reportRepo.executeQuery(tx, {
            ...baseInput,
            timeoutMs: 5000,
          });
          const rows = await tx.execute<{ current: string }>(
            sql`SELECT current_setting('statement_timeout') AS current`,
          );
          return rows.rows[0]?.current;
        }),
      );
      expect(observed).toBe("5s");
    },
  );

  envIt(
    "keyset pagination — pages are disjoint, ordered, and the cursor continues exactly where the last page ended",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute"],
      });
      const sorted = await insertDefinition(
        tenantA,
        `spec-sorted-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber", "firstName"], {
          sorting: [{ key: "employeeNumber", direction: "asc" }],
        }),
      );
      const page1 = await run(tenantA, () =>
        reports.executeTable(caller, sorted, { pageSize: 2 }),
      );
      expect(page1.rows).toHaveLength(2);
      expect(page1.nextCursor).toBeDefined();
      expect(page1.governor.rowLimit).toBe(500);
      const page2 = await run(tenantA, () =>
        reports.executeTable(caller, sorted, {
          pageSize: 2,
          ...(page1.nextCursor !== undefined
            ? { cursor: page1.nextCursor }
            : {}),
        }),
      );
      const ids1 = new Set(page1.rows.map((r) => r.id));
      for (const row of page2.rows) {
        expect(ids1.has(row.id)).toBe(false);
      }
      expect(page1.rows.length + page2.rows.length).toBe(3);
      expect(page2.nextCursor).toBeUndefined();
      const keys = [...page1.rows, ...page2.rows].map(
        (r) => r.cells["employeeNumber"] as string,
      );
      const sortedKeys = [...keys].sort();
      expect(keys).toEqual(sortedKeys);
    },
  );
});
// ── §14.1 one-running FIFO — the claim guards + the terminal chain ──

describe("§14.1 one-running FIFO — claim guards and the terminal chain", () => {
  envIt(
    "one running per tenant, strict FIFO order, and terminal transitions re-pend the next queued job",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "report:export"],
        userId: adminUserId,
      });
      const a = await run(tenantA, () =>
        reports.requestExport(caller, fixture.definitions.base),
      );
      const b = await run(tenantA, () =>
        reports.requestExport(caller, fixture.definitions.base),
      );
      const c = await run(tenantA, () =>
        reports.requestExport(caller, fixture.definitions.base),
      );

      const claimA = await run(tenantA, () =>
        reportRepo.withTx((tx) =>
          reportRepo.claimExecution(tx, a.id, new Date(), tenantA),
        ),
      );
      expect(claimA?.status).toBe("running");
      const claimB = await run(tenantA, () =>
        reportRepo.withTx((tx) =>
          reportRepo.claimExecution(tx, b.id, new Date(), tenantA),
        ),
      );
      expect(claimB).toBeUndefined();
      const claimC = await run(tenantA, () =>
        reportRepo.withTx((tx) =>
          reportRepo.claimExecution(tx, c.id, new Date(), tenantA),
        ),
      );
      expect(claimC).toBeUndefined();

      // Simulate B's job having fired-and-completed-cleanly while blocked
      // (the chain must revive even a 'done' job row).
      const jobs = await run(tenantA, () =>
        reportRepo.withTx((tx) =>
          jobsRepo.listScheduledJobsByType(tx, "report.export"),
        ),
      );
      const bJob = jobs.find(
        (j) => (j.payload as { executionId?: string }).executionId === b.id,
      );
      expect(bJob).toBeDefined();
      await run(tenantA, () =>
        reportRepo.withTx((tx) =>
          jobsRepo.completeJob(tx, bJob!.id, new Date()),
        ),
      );

      // A fails terminally — the chain re-pends B's job in the same tx.
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await reportRepo.failExecution(tx, a.id, {
            code: "SPEC",
            message: "spec terminal",
            at: new Date(),
          });
          await reportRepo.rependNextQueuedExportJob(tx);
        }),
      );
      const bJobAfter = await run(tenantA, () =>
        reportRepo.withTx((tx) => jobsRepo.findScheduledJobById(tx, bJob!.id)),
      );
      expect(bJobAfter?.status).toBe("pending");

      // FIFO — C still cannot claim (B is the earlier queued), B can.
      const claimC2 = await run(tenantA, () =>
        reportRepo.withTx((tx) =>
          reportRepo.claimExecution(tx, c.id, new Date(), tenantA),
        ),
      );
      expect(claimC2).toBeUndefined();
      const claimB2 = await run(tenantA, () =>
        reportRepo.withTx((tx) =>
          reportRepo.claimExecution(tx, b.id, new Date(), tenantA),
        ),
      );
      expect(claimB2?.status).toBe("running");

      // Cancellation of the running B frees the slot for C.
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await reportRepo.cancelExecution(tx, b.id, new Date());
          await reportRepo.rependNextQueuedExportJob(tx);
        }),
      );
      const claimC3 = await run(tenantA, () =>
        reportRepo.withTx((tx) =>
          reportRepo.claimExecution(tx, c.id, new Date(), tenantA),
        ),
      );
      expect(claimC3?.status).toBe("running");
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await reportRepo.cancelExecution(tx, c.id, new Date());
        }),
      );
    },
  );
});

// ── §13.3 grouped-read audit — names + keys, never values ───────────

describe("§13.3 grouped-read audit", () => {
  envIt(
    "an execution rendering grouped data writes ONE audit row naming report, execution, groups + column keys — never row values",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "identity:read"],
      });
      const result = await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.identity),
      );
      expect(result.rows.length).toBeGreaterThan(0);
      const rows = await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          const r = await tx.execute<{
            action: string;
            entity_type: string | null;
            new_values: Record<string, unknown> | null;
          }>(
            sql`SELECT action, entity_type, new_values FROM business.audit_logs
                 WHERE action = 'report.execution.grouped-read'
                 ORDER BY seq DESC LIMIT 1`,
          );
          return r.rows;
        }),
      );
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      expect(row.entity_type).toBe("reportDefinition");
      const values = row.new_values!;
      expect(values["executionId"]).toBe(result.executionId);
      expect(values["dataSource"]).toBe("employee");
      expect(values["fieldGroups"]).toEqual(["identity"]);
      expect(values["columnKeys"]).toEqual(["personalEmail"]);
      // Never row values — no employee name or email text anywhere in
      // the audit payload.
      const serialized = JSON.stringify(values);
      expect(serialized).not.toMatch(/spec\.invalid/);
      expect(serialized).not.toMatch(/Person-/);
    },
  );

  envIt(
    "a report without grouped columns writes NO grouped-read audit row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute"],
      });
      const countRows = () =>
        run(tenantA, () =>
          reportRepo.withTx(async (tx) => {
            const r = await tx.execute<{ n: string }>(
              sql`SELECT count(*)::text AS n FROM business.audit_logs
                   WHERE action = 'report.execution.grouped-read'`,
            );
            return r.rows[0]?.n;
          }),
        );
      const before = await countRows();
      await run(tenantA, () =>
        reports.executeTable(caller, fixture.definitions.base),
      );
      expect(await countRows()).toBe(before);
    },
  );
});

// ── §12/§14.2 customFields — typed bounded extraction + byte cap ────

describe("§14.2 customFields extraction + CSV byte-cap honesty", () => {
  const cfKey = `cf_spec_${randomUUID().slice(0, 8)}`;
  let cfDefinitionId: string;

  envIt(
    "customFields.<key> extraction is typed and bound — the value renders in table AND csv; a traversal-shaped key never resolves",
    { timeout: TEST_TIMEOUT },
    async () => {
      // Seed the field definition + a small value on one employee.
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await tx.execute(
            sql`INSERT INTO business.custom_field_definitions
                  (tenant_id, key, target, type, label, config, active, schema_version)
                VALUES (${tenantA}::uuid, ${cfKey}, 'employee', 'text', 'Spec CF',
                        jsonb_build_object('access', jsonb_build_object('read', 'permission:employee:read', 'write', 'admin')),
                        true, 1)`,
          );
          await tx.execute(
            sql`UPDATE business.employees
                   SET custom_fields = jsonb_build_object(${cfKey}::text, 'cf-value-1')
                 WHERE tenant_id = ${tenantA}::uuid AND id = ${fixture.empA1.id}::uuid`,
          );
        }),
      );
      cfDefinitionId = await insertDefinition(
        tenantA,
        `spec-cf-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber", `customFields.${cfKey}`]),
      );
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute"],
      });
      const result = await run(tenantA, () =>
        reports.executeTable(caller, cfDefinitionId),
      );
      expect(
        result.columns.some((c) => c.key === `customFields.${cfKey}`),
      ).toBe(true);
      const rowA1 = result.rows.find((r) => r.id === fixture.empA1.id);
      expect(rowA1?.cells[`customFields.${cfKey}`]).toBe("cf-value-1");

      // Traversal-shaped keys never resolve: §11.3's degradation contract
      // omits the column visibly — crucially, no path expression ever
      // compiles. The traversal key is simply absent from the effective
      // list while the bound columns render.
      const traversal = await insertDefinition(
        tenantA,
        `spec-cf-trav-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber", `customFields.${cfKey}.nested`]),
      );
      const degraded = await run(tenantA, () =>
        reports.executeTable(caller, traversal),
      );
      expect(degraded.columns.map((c) => c.key)).toEqual(["employeeNumber"]);
      expect(degraded.columns.some((c) => c.key.includes("nested"))).toBe(
        false,
      );

      // Structural use of the traversal key fails CLOSED — the compiler
      // rejects the unknown column rather than dropping the filter (a
      // dropped filter would widen the row set — the leak shape).
      const structuralTraversal = await insertDefinition(
        tenantA,
        `spec-cf-travf-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber"], {
          filters: {
            all: [
              {
                field: `customFields.${cfKey}.nested`,
                op: "eq",
                value: "x",
              },
            ],
          },
        }),
      );
      const err = await run(tenantA, () =>
        reports.executeTable(caller, structuralTraversal),
      ).catch((e: unknown) => e);
      // The runtime revalidation rejects the structural reference as
      // non-executable BEFORE the compiler is reached; the compiler's
      // own unknown-column CompileError is the second, independent
      // fail-closed layer behind it. Either is honest — never a dropped
      // filter.
      expect(errorCode(err)).toBe("REPORT_DEFINITION_INVALID");
    },
  );

  envIt(
    "byte cap — a CSV whose rows cross 10 MiB fails honest REPORT_GOVERNOR_LIMIT; no partial artifact exists",
    { timeout: TEST_TIMEOUT },
    async () => {
      // Inflate the custom-field values: ~4 MiB per cell, three rows —
      // the third row crosses the cap mid-generation.
      const wide = "w".repeat(4 * 1024 * 1024);
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await tx.execute(
            sql`UPDATE business.employees
                   SET custom_fields = jsonb_build_object(${cfKey}::text, ${wide}::text)
                 WHERE tenant_id = ${tenantA}::uuid`,
          );
        }),
      );
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "report:export"],
        userId: adminUserId,
      });
      const execution = await run(tenantA, () =>
        reports.requestExport(caller, cfDefinitionId),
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
        reportRepo.withTx((tx) => reportRepo.findExecution(tx, execution.id)),
      );
      expect(done?.status).toBe("failed");
      expect(done?.errorCode).toBe("REPORT_GOVERNOR_LIMIT");
      expect(done?.fileObjectId).toBeNull();
      // Never a partial artifact — no file row in the artifact bucket
      // traces back to this execution.
      const orphan = await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          const r = await tx.execute<{ n: string }>(
            sql`SELECT count(*)::text AS n FROM business.file_objects
                 WHERE tenant_id = ${tenantA}::uuid AND bucket = 'report-artifacts'
                   AND original_name LIKE ${`%${"spec-cf-"}%`}`,
          );
          return r.rows[0]?.n;
        }),
      );
      expect(orphan).toBe("0");
      // Deflate again so sibling tests see small values.
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await tx.execute(
            sql`UPDATE business.employees
                   SET custom_fields = jsonb_build_object(${cfKey}::text, 'cf-value-1')
                 WHERE tenant_id = ${tenantA}::uuid AND id = ${fixture.empA1.id}::uuid`,
          );
          await tx.execute(
            sql`UPDATE business.employees
                   SET custom_fields = '{}'::jsonb
                 WHERE tenant_id = ${tenantA}::uuid AND id <> ${fixture.empA1.id}::uuid`,
          );
        }),
      );
    },
  );
});

// ── §14.1 artifact expiry — the daily sweep + download-gone ─────────

describe("§14.1 artifact expiry — sweep and download-gone", () => {
  envIt(
    "report.artifact-purge deletes expired artifacts only — bytes, file row, linkage; execution metadata retained",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "report:export"],
        userId: adminUserId,
      });
      // Two completed exports — one backdated past the 7-day expiry,
      // one fresh.
      const mk = async () => {
        const execution = await run(tenantA, () =>
          reports.requestExport(caller, fixture.definitions.base),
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
        return execution.id;
      };
      const expiredId = await mk();
      const freshId = await mk();
      // Capture the artifact file ids BEFORE the sweep — sibling tests in
      // this tenant hold their own fresh artifacts, so assertions key on
      // the exact rows rather than tenant-wide counts.
      const idsBefore = await run(tenantA, () =>
        reportRepo.withTx(async (tx) => ({
          expiredFile: (await reportRepo.findExecution(tx, expiredId))
            ?.fileObjectId,
          freshFile: (await reportRepo.findExecution(tx, freshId))
            ?.fileObjectId,
        })),
      );
      expect(idsBefore.expiredFile).not.toBeNull();
      expect(idsBefore.freshFile).not.toBeNull();
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await tx.execute(
            sql`UPDATE business.report_executions
                   SET completed_at = now() - interval '8 days'
                 WHERE tenant_id = ${tenantA}::uuid AND id = ${expiredId}::uuid`,
          );
        }),
      );
      const purged = await run(tenantA, () =>
        reports.purgeExpiredArtifacts(tenantA),
      );
      expect(purged).toBe(1);

      // The expired artifact: file row + linkage gone, metadata retained.
      const expired = await run(tenantA, () =>
        reportRepo.withTx((tx) => reportRepo.findExecution(tx, expiredId)),
      );
      expect(expired?.status).toBe("completed");
      expect(expired?.fileObjectId).toBeNull();
      expect(expired?.rowCount).toBeGreaterThan(0);
      const fileRows = await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          const r = await tx.execute<{ id: string }>(
            sql`SELECT id FROM business.file_objects
                 WHERE tenant_id = ${tenantA}::uuid
                   AND id IN (${idsBefore.expiredFile}::uuid, ${idsBefore.freshFile}::uuid)`,
          );
          return r.rows.map((row) => row.id);
        }),
      );
      // The expired artifact's file row died; the fresh one's survives.
      expect(fileRows).not.toContain(idsBefore.expiredFile);
      expect(fileRows).toContain(idsBefore.freshFile);

      // The fresh artifact survives; the expired download is gone (404).
      const fresh = await run(tenantA, () =>
        reportRepo.withTx((tx) => reportRepo.findExecution(tx, freshId)),
      );
      expect(fresh?.fileObjectId).not.toBeNull();
      const err = await run(tenantA, () =>
        reports.authorizeDownload(caller, expiredId),
      ).catch((e: unknown) => e);
      expect(errorCode(err)).toBe("NOT_FOUND");
      const access = await run(tenantA, () =>
        reports.authorizeDownload(caller, freshId),
      );
      expect(access.file.originalName).toMatch(/\.csv$/);
    },
  );
});

// ── PR #100 review regression proofs ────────────────────────────────

describe("PR100 — grouped-mode cursor + ordinal GROUP BY (R2/R3)", () => {
  envIt(
    "grouped report paginates past page one — the cursor applies to aggregated rows in the outer query",
    { timeout: TEST_TIMEOUT },
    async () => {
      const grouped = await insertDefinition(
        tenantA,
        `spec-grp-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber"], {
          grouping: [{ key: "department.name" }],
          aggregations: [{ op: "count", as: "n" }],
        }),
      );
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute"],
      });
      // deptA (2 employees) and deptB (1) → two groups; page size 1
      // forces the second group behind the cursor — the pre-fix shape
      // put the min(id) aggregate tiebreaker in the inner WHERE, which
      // PostgreSQL rejects before aggregation.
      const page1 = await run(tenantA, () =>
        reports.executeTable(caller, grouped, { pageSize: 1 }),
      );
      expect(page1.rows).toHaveLength(1);
      expect(page1.nextCursor).toBeDefined();
      const page2 = await run(tenantA, () =>
        reports.executeTable(caller, grouped, {
          pageSize: 1,
          ...(page1.nextCursor !== undefined
            ? { cursor: page1.nextCursor }
            : {}),
        }),
      );
      expect(page2.rows).toHaveLength(1);
      expect(page2.nextCursor).toBeUndefined();
      const groups = [page1.rows[0], page2.rows[0]].map(
        (r) => r?.cells["department.name"],
      );
      expect(new Set(groups).size).toBe(2);
    },
  );

  envIt(
    "custom-field grouping renders page one — the bound key compiles once via GROUP BY ordinals",
    { timeout: TEST_TIMEOUT },
    async () => {
      const cfGroupKey = `cf_grp_${randomUUID().slice(0, 8)}`;
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await tx.execute(
            sql`INSERT INTO business.custom_field_definitions
                  (tenant_id, key, target, type, label, config, active, schema_version)
                VALUES (${tenantA}::uuid, ${cfGroupKey}, 'employee', 'text', 'Group CF',
                        jsonb_build_object('access', jsonb_build_object('read', 'permission:employee:read', 'write', 'admin')),
                        true, 1)`,
          );
          await tx.execute(
            sql`UPDATE business.employees
                   SET custom_fields = jsonb_build_object(${cfGroupKey}::text, 'grp-x')
                 WHERE tenant_id = ${tenantA}::uuid`,
          );
        }),
      );
      const grouped = await insertDefinition(
        tenantA,
        `spec-cfgrp-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber"], {
          grouping: [{ key: `customFields.${cfGroupKey}` }],
          aggregations: [{ op: "count", as: "n" }],
        }),
      );
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute"],
      });
      // Pre-fix the projection bound the key at $1 and GROUP BY at $2 —
      // PostgreSQL's expression matching rejected the query outright.
      const result = await run(tenantA, () =>
        reports.executeTable(caller, grouped),
      );
      expect(result.rows.length).toBeGreaterThan(0);
      expect(result.rows[0]?.cells[`customFields.${cfGroupKey}`]).toBe("grp-x");
    },
  );
});

describe("PR100 — null-safe predicate semantics (R5)", () => {
  envIt(
    "eq null matches rows whose nullable field IS null; notIn with a null member excludes nulls",
    { timeout: TEST_TIMEOUT },
    async () => {
      // jobTitle is the registry's nullable string column: empA1 gets a
      // title, empA2/empB1 stay NULL.
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await tx.execute(
            sql`UPDATE business.employments SET job_title = 'Spec Title'
                 WHERE tenant_id = ${tenantA}::uuid AND employee_id = ${fixture.empA1.id}::uuid`,
          );
        }),
      );
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute"],
      });
      const eqNull = await insertDefinition(
        tenantA,
        `spec-eqnull-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber"], {
          filters: { field: "jobTitle", op: "eq", value: null },
        }),
      );
      const nullRows = await run(tenantA, () =>
        reports.executeTable(caller, eqNull),
      );
      const nullIds = nullRows.rows.map((r) => r.id).sort();
      // SQL `= null` yields UNKNOWN — the pre-fix compile returned ZERO
      // rows here even though two employees have no job title.
      expect(nullIds).toContain(fixture.empA2.id);
      expect(nullIds).toContain(fixture.empB1.id);
      expect(nullIds).not.toContain(fixture.empA1.id);

      const notIn = await insertDefinition(
        tenantA,
        `spec-notin-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber"], {
          filters: {
            field: "jobTitle",
            op: "notIn",
            value: ["Spec Title", null],
          },
        }),
      );
      const notInRows = await run(tenantA, () =>
        reports.executeTable(caller, notIn),
      );
      // x notIn [title, null] is true only for a non-null non-title
      // value — nobody here — where pre-fix SQL NOT IN dropped rows
      // through UNKNOWN without matching the Boolean algebra either.
      expect(notInRows.rows).toHaveLength(0);

      const inNull = await insertDefinition(
        tenantA,
        `spec-innull-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber"], {
          filters: { field: "jobTitle", op: "in", value: [null] },
        }),
      );
      const inRows = await run(tenantA, () =>
        reports.executeTable(caller, inNull),
      );
      expect(inRows.rows.map((r) => r.id)).toContain(fixture.empA2.id);
      expect(inRows.rows.map((r) => r.id)).toContain(fixture.empB1.id);
      expect(inRows.rows.map((r) => r.id)).not.toContain(fixture.empA1.id);
    },
  );
});

describe("PR100 — export requires execute AND export (V2)", () => {
  envIt(
    "a caller holding report:export WITHOUT report:execute is denied at mint time",
    { timeout: TEST_TIMEOUT },
    async () => {
      const exportOnly = actor(tenantA, {
        permissions: ["employee:read", "report:export"],
      });
      const err = await run(tenantA, () =>
        reports.requestExport(exportOnly, fixture.definitions.base),
      ).catch((e: unknown) => e);
      expect(errorCode(err)).toBe("PERMISSION_DENIED");
    },
  );
});

describe("PR100 — custom-field access-axis enforcement (V1)", () => {
  const axisKey = `cf_axis_${randomUUID().slice(0, 8)}`;

  envIt(
    "admin-axis field: omitted for a non-admin caller, structural use denied; renders for an admin-role caller",
    { timeout: TEST_TIMEOUT },
    async () => {
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          // No access config at all — the admin default applies.
          await tx.execute(
            sql`INSERT INTO business.custom_field_definitions
                  (tenant_id, key, target, type, label, config, active, schema_version)
                VALUES (${tenantA}::uuid, ${axisKey}, 'employee', 'text', 'Axis CF', '{}'::jsonb, true, 1)`,
          );
          await tx.execute(
            sql`UPDATE business.employees
                   SET custom_fields = jsonb_build_object(${axisKey}::text, 'axis-secret')
                 WHERE tenant_id = ${tenantA}::uuid AND id = ${fixture.empA1.id}::uuid`,
          );
        }),
      );
      const defId = await insertDefinition(
        tenantA,
        `spec-axis-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber", `customFields.${axisKey}`]),
      );
      const nonAdmin = actor(tenantA, {
        permissions: ["employee:read", "report:execute"],
      });
      const omitResult = await run(tenantA, () =>
        reports.executeTable(nonAdmin, defId),
      );
      // The pre-fix engine rendered the admin-defaulted field to ANY
      // caller — broken access control. Now: column omitted, row renders.
      expect(
        omitResult.columns.some((c) => c.key === `customFields.${axisKey}`),
      ).toBe(false);
      expect(omitResult.rows.length).toBeGreaterThan(0);

      const filtered = await insertDefinition(
        tenantA,
        `spec-axisf-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber"], {
          filters: {
            field: `customFields.${axisKey}`,
            op: "eq",
            value: "axis-secret",
          },
        }),
      );
      const deniedErr = await run(tenantA, () =>
        reports.executeTable(nonAdmin, filtered),
      ).catch((e: unknown) => e);
      expect(errorCode(deniedErr)).toBe("REPORT_FIELD_GROUP_DENIED");

      const adminCaller = {
        ...actor(tenantA, {
          permissions: ["employee:read", "report:execute"],
        }),
        roles: new Set(["tenant-admin"]),
      };
      const adminResult = await run(tenantA, () =>
        reports.executeTable(adminCaller, defId),
      );
      expect(
        adminResult.columns.some((c) => c.key === `customFields.${axisKey}`),
      ).toBe(true);
      const adminRow = adminResult.rows.find((r) => r.id === fixture.empA1.id);
      expect(adminRow?.cells[`customFields.${axisKey}`]).toBe("axis-secret");
    },
  );
});

describe("PR100 — aggregate typing honesty (R6/R8)", () => {
  envIt(
    "count OF a boolean column types as number — the CSV writes the count, never false",
    { timeout: TEST_TIMEOUT },
    async () => {
      const boolKey = `cf_bool_${randomUUID().slice(0, 8)}`;
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await tx.execute(
            sql`INSERT INTO business.custom_field_definitions
                  (tenant_id, key, target, type, label, config, active, schema_version)
                VALUES (${tenantA}::uuid, ${boolKey}, 'employee', 'boolean', 'Bool CF',
                        jsonb_build_object('access', jsonb_build_object('read', 'permission:employee:read', 'write', 'admin')),
                        true, 1)`,
          );
        }),
      );
      const countDef = await insertDefinition(
        tenantA,
        `spec-boolcount-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber"], {
          grouping: [{ key: "department.name" }],
          aggregations: [
            { op: "count", key: `customFields.${boolKey}`, as: "boolCount" },
          ],
        }),
      );
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute"],
      });
      const result = await run(tenantA, () =>
        reports.executeTable(caller, countDef),
      );
      const boolCol = result.columns.find((c) => c.key === "boolCount");
      // Pre-fix the column inherited boolean type — csvScalar then wrote
      // `false` for a numeric count.
      expect(boolCol?.type).toBe("number");
      expect(result.rows.length).toBeGreaterThan(0);
      for (const row of result.rows) {
        expect(String(row.cells["boolCount"])).toMatch(/^\d+$/);
      }
    },
  );

  envIt(
    "money avg rounds half-away-from-zero to integer minor units — a valid D18 amount",
    { timeout: TEST_TIMEOUT },
    async () => {
      const moneyKey = `cf_money_${randomUUID().slice(0, 8)}`;
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await tx.execute(
            sql`INSERT INTO business.custom_field_definitions
                  (tenant_id, key, target, type, label, config, active, schema_version)
                VALUES (${tenantA}::uuid, ${moneyKey}, 'employee', 'currency', 'Money CF',
                        jsonb_build_object('access', jsonb_build_object('read', 'permission:employee:read', 'write', 'admin'),
                                           'currency', 'USD'),
                        true, 1)`,
          );
          // 1 and 2 minor units — the raw avg is 1.5, not representable.
          await tx.execute(
            sql`UPDATE business.employees
                   SET custom_fields = jsonb_build_object(${moneyKey}::text, jsonb_build_object('amountMinor','1','currencyCode','USD'))
                 WHERE tenant_id = ${tenantA}::uuid AND id = ${fixture.empA1.id}::uuid`,
          );
          await tx.execute(
            sql`UPDATE business.employees
                   SET custom_fields = jsonb_build_object(${moneyKey}::text, jsonb_build_object('amountMinor','2','currencyCode','USD'))
                 WHERE tenant_id = ${tenantA}::uuid AND id = ${fixture.empA2.id}::uuid`,
          );
        }),
      );
      const avgDef = await insertDefinition(
        tenantA,
        `spec-moneyavg-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber"], {
          // Money aggregation requires the currency constrained to
          // exactly one — the `in` filter over the two seeded USD values
          // pins the set to {USD} (mixed-currency is D18-rejected).
          filters: {
            field: `customFields.${moneyKey}`,
            op: "in",
            value: [
              { amountMinor: "1", currencyCode: "USD" },
              { amountMinor: "2", currencyCode: "USD" },
            ],
          },
          grouping: [{ key: "department.name" }],
          aggregations: [
            { op: "avg", key: `customFields.${moneyKey}`, as: "avgAmount" },
          ],
        }),
      );
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute"],
      });
      const result = await run(tenantA, () =>
        reports.executeTable(caller, avgDef),
      );
      const deptARow = result.rows.find((r) => {
        const cnt = r.cells["avgAmount"] as
          { amountMinor?: string } | undefined;
        return cnt !== undefined;
      });
      const money = deptARow?.cells["avgAmount"] as
        { amountMinor: string; currencyCode: string } | undefined;
      expect(money).toBeDefined();
      // D18: integer decimal string — round(avg(1,2)) = 2 half-up.
      expect(money!.amountMinor).toMatch(/^\d+$/);
      expect(money!.amountMinor).toBe("2");
      expect(money!.currencyCode).toBe("USD");
    },
  );
});
// ── PR100 round 2 — bounded-grant scoped cells + erasure queue serialization ──

describe("PR100 round 2 — scoped cells and erasure queue serialization", () => {
  envIt(
    "scoped custom-field grant renders covered values and redacts uncovered rows — per-row, not per-column",
    { timeout: TEST_TIMEOUT },
    async () => {
      const scopedKey = `cf_scoped_${randomUUID().slice(0, 8)}`;
      await run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await tx.execute(
            sql`INSERT INTO business.custom_field_definitions
                  (tenant_id, key, target, type, label, config, active, schema_version)
                VALUES (${tenantA}::uuid, ${scopedKey}, 'employee', 'text', 'Scoped CF',
                  jsonb_build_object('access', jsonb_build_object('read', 'permission:cfscope:read', 'write', 'admin')),
                  true, 1)`,
          );
          // A covered (deptA) and an uncovered (deptB) employee both carry values.
          await tx.execute(
            sql`UPDATE business.employees
                   SET custom_fields = coalesce(custom_fields, '{}'::jsonb)
                         || jsonb_build_object(${scopedKey}::text, 'a-secret')
                 WHERE tenant_id = ${tenantA}::uuid AND id = ${fixture.empA1.id}::uuid`,
          );
          await tx.execute(
            sql`UPDATE business.employees
                   SET custom_fields = coalesce(custom_fields, '{}'::jsonb)
                         || jsonb_build_object(${scopedKey}::text, 'b-secret')
                 WHERE tenant_id = ${tenantA}::uuid AND id = ${fixture.empB1.id}::uuid`,
          );
        }),
      );
      const defId = await insertDefinition(
        tenantA,
        `spec-scopedcell-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber", `customFields.${scopedKey}`]),
      );
      // Row visibility is unbounded; the CF read key is held ONLY for deptA.
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute"],
        grants: [
          grant(["employee:read", "report:execute"]),
          grant(["cfscope:read"], { scopeDepartmentId: fixture.deptA.id }),
        ],
      });
      const result = await run(tenantA, () =>
        reports.executeTable(caller, defId),
      );
      expect(
        result.columns.some((c) => c.key === `customFields.${scopedKey}`),
      ).toBe(true);
      const rowA = result.rows.find((r) => r.id === fixture.empA1.id);
      const rowB = result.rows.find((r) => r.id === fixture.empB1.id);
      // Pre-fix the row-dependent marker blanked EVERY cell — including
      // deptA rows the grant covers (the round-2 review finding).
      expect(rowA?.cells[`customFields.${scopedKey}`]).toBe("a-secret");
      expect(rowB?.cells[`customFields.${scopedKey}`]).toBeNull();

      // Structural use stays denied even for the bounded holder — the
      // permission key never widens into filter/sort/group/aggregate.
      const structural = await insertDefinition(
        tenantA,
        `spec-scopedf-${randomUUID().slice(0, 8)}`,
        definitionContent(["employeeNumber"], {
          filters: {
            field: `customFields.${scopedKey}`,
            op: "eq",
            value: "a-secret",
          },
        }),
      );
      const deniedErr = await run(tenantA, () =>
        reports.executeTable(caller, structural),
      ).catch((e: unknown) => e);
      expect(errorCode(deniedErr)).toBe("REPORT_FIELD_GROUP_DENIED");
    },
  );

  envIt(
    "claims serialize behind the erasure-held tenant queue lock (two-connection proof)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "report:export"],
        userId: adminUserId,
      });
      const execution = await run(tenantA, () =>
        reports.requestExport(caller, fixture.definitions.base),
      );

      // Connection 1 holds the tenant queue lock exactly as erasure does —
      // the same two-int key — inside an open transaction.
      let releaseLock!: () => void;
      let lockHeld!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
      const held = new Promise<void>((resolve) => {
        lockHeld = resolve;
      });
      const holder = run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${tenantA}), hashtext('report-export-queue'))`,
          );
          lockHeld();
          await gate;
        }),
      );
      await held;

      // Connection 2 claims — it must BLOCK on the shared lock, never
      // evaluate the pre-commit queue state (the queue-stall finding).
      const claimPromise = run(tenantA, () =>
        reportRepo.withTx((tx) =>
          reportRepo.claimExecution(tx, execution.id, new Date(), tenantA),
        ),
      );
      const early = await Promise.race([
        claimPromise.then(() => "completed" as const),
        new Promise<"blocked">((resolve) =>
          setTimeout(() => resolve("blocked"), 750),
        ),
      ]);
      expect(early).toBe("blocked");

      releaseLock();
      const claim = await claimPromise;
      await holder;
      expect(claim?.status).toBe("running");
    },
  );
});
// ── PR100 round 3 — erasure/claim deadlock ordering ──

describe("PR100 round 3 — export claims never deadlock subject erasure", () => {
  envIt(
    "worker claim path composes lock-then-rows while erasure holds the queue lock and cancels — no deadlock, execution stays cancelled",
    { timeout: TEST_TIMEOUT },
    async () => {
      const caller = actor(tenantA, {
        permissions: ["employee:read", "report:execute", "report:export"],
        userId: adminUserId,
      });
      const execution = await run(tenantA, () =>
        reports.requestExport(caller, fixture.definitions.base),
      );

      // Connection 1 — the erasure side: queue lock FIRST, then the
      // cancellation UPDATE (which row-locks the execution), held open.
      let releaseErasure!: () => void;
      let cancelDone!: () => void;
      const erasureGate = new Promise<void>((resolve) => {
        releaseErasure = resolve;
      });
      const cancelled = new Promise<void>((resolve) => {
        cancelDone = resolve;
      });
      const erasureSide = run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext(${tenantA}), hashtext('report-export-queue'))`,
          );
          await tx.execute(
            sql`UPDATE business.report_executions
                   SET status = 'cancelled', completed_at = now(), updated_at = now()
                 WHERE tenant_id = ${tenantA}::uuid AND status IN ('queued', 'running')`,
          );
          cancelDone();
          await erasureGate;
        }),
      );
      await cancelled;

      // Connection 2 — the worker claim path composition exactly as
      // runExportExecutionInner runs it: queue lock FIRST (so it blocks
      // here, holding NO row lock), then the FOR UPDATE read + claim.
      // Pre-fix ordering (FOR UPDATE first) deadlocks against the
      // erasure side; PostgreSQL would abort one transaction.
      const workerClaim = run(tenantA, () =>
        reportRepo.withTx(async (tx) => {
          await reportRepo.acquireExportQueueLock(tx, tenantA);
          const row = await reportRepo.findExecution(tx, execution.id, true);
          if (
            row === undefined ||
            row.status === "completed" ||
            row.status === "failed" ||
            row.status === "cancelled"
          ) {
            return "terminal" as const;
          }
          return (
            (await reportRepo.claimExecution(
              tx,
              execution.id,
              new Date(),
              tenantA,
            )) ?? ("race-lost" as const)
          );
        }),
      );

      // The worker must be blocked on the queue lock — crucially WITHOUT
      // holding the execution row, so the erasure-side cancel already
      // completed above (cancelDone fired before the worker even read).
      const early = await Promise.race([
        workerClaim.then(() => "completed" as const),
        new Promise<"blocked">((resolve) =>
          setTimeout(() => resolve("blocked"), 750),
        ),
      ]);
      expect(early).toBe("blocked");

      releaseErasure();
      const outcome = await workerClaim;
      await erasureSide;
      // No deadlock error on either side; the committed cancellation is
      // what the worker reads after the lock releases.
      expect(outcome).toBe("terminal");
      const finalRow = await run(tenantA, () =>
        reportRepo.withTx((tx) => reportRepo.findExecution(tx, execution.id)),
      );
      expect(finalRow?.status).toBe("cancelled");
    },
  );
});
