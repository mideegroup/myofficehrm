import "reflect-metadata";

import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";
import type { StorageProvider } from "@myofficehrm/sdk";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
import type {
  AuthPrincipal,
  ScopedGrant,
} from "../../shared/auth/principal.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../../shared/crypto/tenant-key-store.js";
import { DocumentRepository } from "../../shared/documents/document.repository.js";
import { STORAGE_PROVIDER } from "../../shared/documents/storage-provider.js";
import type { StoredUpload } from "../../shared/documents/upload-storage.engine.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import { JobRepository } from "../../shared/jobs/job.repository.js";
import { JobRunnerService } from "../../shared/jobs/job-runner.service.js";
import { specTenantDirectory } from "../../shared/jobs/spec-tenant-directory.js";
import { OutboxService } from "../../shared/outbox/outbox.service.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import { seedActorPrincipalFixtures } from "../../shared/testing/principal-fixtures.js";
import { JobConsumersService } from "../jobs/job-consumers.service.js";
import { EmployeeService } from "../employee/employee.service.js";
import type { EmployeeRequestMeta } from "../employee/employee.service.js";
import { OrgService } from "../org/org.service.js";
import { ImportService } from "./import.service.js";
import { importJobDto, type ImportSummary } from "./import.dto.js";

/**
 * The §7 import end-to-end — the card's acceptance row. A real CSV
 * rides the WHOLE pipeline: stage (FileObject + job row in one tx) →
 * the AV gate (disabled-AV leaves 'scanning'; the spec lands the
 * verdict the scanner would) → `import.validate` (dry-run preview,
 * ZERO writes) → confirm → `import.execute` (per-row atomic commits
 * through EmployeeService — never a bulk path) → the `done` summary.
 *
 * What it proves:
 *
 *  • the dry-run report — preview actions + rowErrors land on
 *    `validating` with employees UNTOUCHED (zero writes);
 *  • per-row partial commit — good rows land, error rows report
 *    (`conflicting-keys`, `duplicate-in-file`, `anchor-missing`,
 *    `unresolvable-ref`, `required-empty`) and the run still ends
 *    `done`;
 *  • `employee.hired` outbox per inserted row — imported hires are
 *    real hires;
 *  • sendInvite — User('invited') + UserToken + employee.user_id
 *    bind inside the row tx (the P1-T5 invite seam);
 *  • §7.2 — header normalization over the fixed registry,
 *    `column-ignored` warnings for unknowns, `address.*` home upsert;
 *  • §7.4 — the partial-unique single-active import per tenant (a
 *    second stage 409s while the first is active; frees on `done`).
 *
 * The job handlers ride the REAL JobRunnerService tick — claim →
 * tenant re-establish → handler — so this also re-proves cond-11's
 * context path on a live consumer. TENANT_DIRECTORY stubs the
 * tenant set; storage is the real local provider under a temp root;
 * AV is `disabled` (the spec flips 'scanning' → 'clean' exactly as
 * the verdict write would).
 *
 * DB-gated: BUSINESS_DATABASE_URL + CATALOG_DATABASE_URL.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 90_000;

const tenantA = randomUUID() as TenantId;
const tenantB = randomUUID() as TenantId;

let app: INestApplicationContext;
let context: TenantContext;
let imports: ImportService;
let employees: EmployeeService;
let org: OrgService;
let authRepo: AuthRepository;
let employeeRepo: EmployeeRepository;
let docRepo: DocumentRepository;
let jobRepo: JobRepository;
let outbox: OutboxService;
let storage: StorageProvider;
let runner: JobRunnerService;
let storageRoot: string;

const META: EmployeeRequestMeta = { ip: "127.0.0.1", userAgent: "import-spec" };

/** The runner enumerates through the port — the spec binds only the
 *  two fixture tenants so `tick()`'s fan-out stays hermetic (the
 *  binding lives under `shared/` — the hrm bucket can't import the
 *  token itself). */
const directoryModule = specTenantDirectory([
  {
    id: tenantA,
    slug: "spec-import-a",
    name: "A",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
  {
    id: tenantB,
    slug: "spec-import-b",
    name: "B",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
]);

async function bootContext(): Promise<INestApplicationContext> {
  const { SharedModule } = await import("../../shared/shared.module.js");
  const { HrmModule } = await import("../hrm.module.js");
  // Global like the prod CryptoModule — the suite can't reach
  // catalog/'s CryptoModule (the element matrix); the in-memory key
  // store over the real env KEK satisfies SharedModule's DEK
  // consumers (the scope-groups shim, same shape).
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
    providers: [JobRunnerService, JobConsumersService],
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

function actor(tenantId: string, userId: string): AuthPrincipal {
  const permissions = new Set(["employee:import", "identity:write"]);
  return {
    userId: userId as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "import-spec@example.invalid",
      displayName: "Import Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set(),
    scope: {
      grants: [
        {
          roleKey: "spec-import",
          keys: permissions,
          scopeType: "all",

          scopeDepartmentId: null,
          scopeLocationId: null,
          scopeManagerId: null,
          scopeGroupId: null,
        },
      ] satisfies ScopedGrant[],
    },
  };
}

/** A REAL tenant user + RBAC role carrying the import keys — the
 *  import actor re-derives authority live at execute time
 *  (`principalForUserTx`), so the fixture must exist in the tables. */
async function seedImportActor(tenantId: string): Promise<string> {
  return run(tenantId, async () => {
    // Idempotent — a second spec in the same tenant reuses the actor.
    const existing = await authRepo.findUserByNormalizedEmail(
      "importer@example.invalid",
    );
    if (existing !== undefined) return existing.id;
    const user = await authRepo.createUser({
      email: "importer@example.invalid",
      normalizedEmail: "importer@example.invalid",
      platformUserId: randomUUID(),
      displayName: "Spec Importer",
      status: "active",
    });
    const role = await authRepo.createRole({
      key: "spec-import-role",
      name: "Spec Import",
    });
    for (const key of ["employee:import", "identity:write"]) {
      const perm =
        (await authRepo.findPermissionByKey(key)) ??
        (await authRepo.createPermission({ key }));
      await authRepo.grantPermissionToRole(role.id, perm.id);
    }
    await authRepo.assignUserRole({ userId: user.id, roleId: role.id });
    return user.id;
  });
}

/** Bytes land under a generated key through the REAL provider — the
 *  same artifact the multer engine hands the controller. */
async function storeCsv(
  tenantId: string,
  originalname: string,
  csv: string,
): Promise<StoredUpload> {
  const storageKey = randomUUID();
  const bytes = Buffer.from(csv, "utf-8");
  await run(tenantId, () =>
    storage.put({
      bucket: "employee-documents",
      key: storageKey,
      stream: Readable.from(bytes),
    }),
  );
  return {
    fieldname: "file",
    originalname,
    encoding: "7bit",
    mimetype: "text/csv",
    size: bytes.length,
    storageKey,
    bucket: "employee-documents",
  };
}

/** The AV verdict the scanner would land — 'disabled' leaves the row
 *  'scanning'; this IS the `driveScan` outcome path for a clean file. */
async function landCleanVerdict(tenantId: string, fileObjectId: string) {
  await run(tenantId, () =>
    jobRepo.withTx((tx) =>
      docRepo.updateFileObject(tx, fileObjectId, { status: "clean" }),
    ),
  );
}

async function readJob(
  tenantId: string,
  id: string,
): Promise<ReturnType<typeof importJobDto>> {
  return run(tenantId, async () => (await imports.get(id)).item);
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  process.env.AV_SCANNER = "disabled";
  process.env.JOBS_RUNNER_ENABLED = "false";
  storageRoot = await mkdtemp(join(tmpdir(), "myofficehrm-import-"));
  process.env.FILE_STORAGE_ROOT = storageRoot;
  app = await bootContext();
  context = app.get(TenantContext);
  imports = app.get(ImportService);
  employees = app.get(EmployeeService);
  org = app.get(OrgService);
  authRepo = app.get(AuthRepository);
  employeeRepo = app.get(EmployeeRepository);
  docRepo = app.get(DocumentRepository);
  jobRepo = app.get(JobRepository);
  outbox = app.get(OutboxService);
  storage = app.get(STORAGE_PROVIDER);
  runner = app.get(JobRunnerService);
  for (const tenantId of [tenantA, tenantB]) {
    await run(tenantId, () => seedActorPrincipalFixtures(authRepo));
  }
});

afterAll(async () => {
  if (!DB) return;
  try {
    await run(tenantA, () =>
      jobRepo.withTx((tx) => employeeRepo.purgeEmployeeData(tx)),
    );
    await run(tenantB, () =>
      jobRepo.withTx((tx) => employeeRepo.purgeEmployeeData(tx)),
    );
    await deleteTenantFixtureRows([tenantA, tenantB]);
  } finally {
    await app.close();
    if (storageRoot !== undefined) {
      await rm(storageRoot, { recursive: true, force: true });
    }
  }
});

// ── The end-to-end ───────────────────────────────────────────────────

describe("employee import — §7 end-to-end", () => {
  envIt(
    "stage → validate (dry-run) → confirm → execute lands a partial-commit summary; sendInvite mints invited users; single-active enforced",
    { timeout: TEST_TIMEOUT },
    async () => {
      // ── Fixtures: org refs + two resident anchors. ──
      const importerId = await seedImportActor(tenantA);
      const specActor = actor(tenantA, importerId);

      const legalEntity = await run(tenantA, async () => {
        const res = await org.createLegalEntity(
          {
            name: "Import Entity",
            code: "SPEC-ENT",
            country: "LK",
            currencyCode: "LKR",
            timezone: "Asia/Colombo",
          },
          specActor,
          META,
        );
        return res.item;
      });
      const department = await run(tenantA, async () => {
        const res = await org.createDepartment(
          {
            name: "Spec Dept",
            code: "SPEC-DEPT",
            legalEntityId: legalEntity.id,
          },
          specActor,
          META,
        );
        return res.item;
      });

      const hire = async (
        employeeNumber: string,
        workEmail: string,
        firstName: string,
        lastName: string,
      ) =>
        run(tenantA, async () => {
          const res = await employees.hire(
            {
              firstName,
              lastName,
              workEmail,
              employeeNumber,
              legalEntityId: legalEntity.id,
              departmentId: department.id,
              startDate: "2023-06-01",
            },
            specActor,
            META,
          );
          return res.item;
        });
      const alice = await hire("EMP-A", "alice@import.spec", "Alice", "Ayer");
      await hire("EMP-B", "bob@import.spec", "Bob", "Brown");
      await hire("EMP-C", "carol@import.spec", "Carol", "Care");

      // ── The file: every §7.3 branch in one import. ──
      const csv = [
        [
          "employeeNumber",
          "Work Email",
          "First Name",
          "last_name",
          "legalEntity",
          "department",
          "startDate",
          "jobTitle",
          "address.line1",
          "address.line2",
          "address.city",
          "address.state",
          "address.postalCode",
          "address.country",
          "bogusCol",
        ].join(","),
        // r2 — matched update (number+email agree on alice) with a
        //      real field change AND an empty cell that must NOT clear.
        `EMP-A,alice@import.spec,Alice,Ayer,SPEC-ENT,,,"New Title",,,,,,,x`,
        // r3 — both anchors resolve to DIFFERENT employees.
        `EMP-A,bob@import.spec,Conflict,Keys,SPEC-ENT,,,,,,,,,,x`,
        // r4/r5 — in-file anchor collision: r5 loses.
        `EMP-D,dup@import.spec,Dup,One,SPEC-ENT,SPEC-DEPT,2024-01-15,,,,,,,,x`,
        `EMP-D,dup2@import.spec,Dup,Two,SPEC-ENT,,,,,,,,,,x`,
        // r6 — a real hire (address.* upsert rides the identity gate).
        `EMP-N,new@import.spec,New,Hire,SPEC-ENT,Spec Dept,2024-02-01,Analyst,42 Lane,,Colombo,LK-11,00100,LK,x`,
        // r7 — no anchor at all.
        `,,No,Anchor,SPEC-ENT,,,,,,,,,,x`,
        // r8 — org ref resolves nowhere (never auto-created).
        `EMP-X,x@import.spec,X,Ref,NOPE-ENT,,,,,,,,,,x`,
        // r9 — required column empty.
        `EMP-E,e@import.spec,,Missing,SPEC-ENT,,,,,,,,,,x`,
        // r10 — matched update on carol carrying ONLY same-value/
        //       empty cells → previews 'update'; the from===to diff
        //       at execute makes it a no-write skip (empty cell
        //       never clears).
        `EMP-C,carol@import.spec,Carol,Care,,,,,,,,,,,x`,
        // r11 — address.line2 WITHOUT line1 → required-empty (a
        //       line2-only row must never drop silently).
        `EMP-L,l2@import.spec,L,Two,SPEC-ENT,,,,,Suite 5,,,,,x`,
      ].join("\r\n");

      // ── Stage: single-active asserts BEFORE the file lands. ──
      const upload = await storeCsv(tenantA, "employees.csv", csv);
      const staged = await run(tenantA, () =>
        imports.stage(upload, { sendInvite: "true" }, specActor, META),
      );
      const jobId = staged.item.id;
      expect(staged.item.status).toBe("staged");

      // §7.4 — a second import while this one is active: 409.
      const second = await storeCsv(tenantA, "again.csv", "firstName\nx\n");
      await expect(
        run(tenantA, () => imports.stage(second, {}, specActor, META)),
      ).rejects.toMatchObject({ status: 409 });

      // The AV verdict lands (disabled-AV posture: the spec IS the
      // scanner's clean write), then the job queue drives validate.
      await landCleanVerdict(tenantA, staged.item.fileObjectId);
      await runner.tickTenant(tenantA);

      // ── Dry-run: `validating` + the full report, zero writes. ──
      const validating = await readJob(tenantA, jobId);
      expect(validating.status).toBe("validating");
      const preview =
        (validating.summary as ImportSummary | undefined)?.preview ?? [];
      const actions = new Map(preview.map((p) => [p.row, p.action]));
      expect(actions.get(2)).toBe("update");
      expect(actions.get(3)).toBe("error"); // conflicting-keys
      expect(actions.get(4)).toBe("insert");
      expect(actions.get(5)).toBe("error"); // duplicate-in-file
      expect(actions.get(6)).toBe("insert");
      expect(actions.get(7)).toBe("error"); // anchor-missing
      expect(actions.get(8)).toBe("error"); // unresolvable-ref
      expect(actions.get(9)).toBe("error"); // required-empty
      expect(actions.get(10)).toBe("update"); // empty-diff lands skip at execute
      expect(actions.get(11)).toBe("error"); // line2-only → required-empty line1

      const dryErrors = (validating.summary as ImportSummary).rowErrors;
      const codes = dryErrors.map((e) => e.code);
      expect(codes).toContain("conflicting-keys");
      expect(codes).toContain("duplicate-in-file");
      expect(codes).toContain("anchor-missing");
      expect(codes).toContain("unresolvable-ref");
      expect(codes).toContain("required-empty");
      // §7.2 — the unknown header warns, never errors.
      const warnings = (validating.summary as ImportSummary).warnings ?? [];
      expect(warnings.some((w) => w.code === "column-ignored")).toBe(true);

      // ZERO writes — alice's title didn't move under the dry run.
      const aliceDry = await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.findActiveEmployment(tx, alice.id),
        ),
      );
      expect(aliceDry?.jobTitle).not.toBe("New Title");

      // ── Confirm → execute → the done artifact. ──
      const confirmed = await run(tenantA, () =>
        imports.confirm(jobId, specActor, META),
      );
      expect(confirmed.item.status).toBe("importing");
      await runner.tickTenant(tenantA);

      const done = await readJob(tenantA, jobId);
      expect(done.status).toBe("done");
      const summary = done.summary as ImportSummary;
      expect(summary.rowsTotal).toBe(10);
      expect(summary.rowsInserted).toBe(2); // r4 + r6
      expect(summary.rowsUpdated).toBe(1); // r2
      expect(summary.rowsSkipped).toBe(7); // 6 errors + r10 empty-diff
      const doneCodes = summary.rowErrors.map((e) => e.code);
      expect(doneCodes).toContain("conflicting-keys");
      expect(doneCodes).toContain("duplicate-in-file");

      // The update row landed — title changed, and the untouched
      // department stayed (empty cell never clears).
      const aliceNow = await run(tenantA, () =>
        employeeRepo.withTx(async (tx) => ({
          employment: await employeeRepo.findActiveEmployment(tx, alice.id),
          employee: await employeeRepo.findEmployeeById(tx, alice.id),
        })),
      );
      expect(aliceNow.employment?.jobTitle).toBe("New Title");
      expect(aliceNow.employment?.departmentId).toBe(department.id);
      expect(aliceNow.employee?.departmentId).toBe(department.id);

      // Inserted rows are real hires — employee.hired per row.
      const hiredEvents = await run(tenantA, () =>
        jobRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "employee.hired" }),
        ),
      );
      const hiredIds = hiredEvents
        .map((e) => (e.payload as Record<string, unknown>)["employeeId"])
        .filter((v): v is string => typeof v === "string");
      expect(hiredIds.length).toBeGreaterThanOrEqual(4); // 2 seeds + 2 imports

      // sendInvite — the inserted rows bound invited users + tokens.
      const imported = await run(tenantA, () =>
        employeeRepo.withTx(async (tx) => {
          const dup = (
            await employeeRepo.listEmployeesByWorkEmail(tx, "dup@import.spec")
          )[0];
          const fresh = (
            await employeeRepo.listEmployeesByWorkEmail(tx, "new@import.spec")
          )[0];
          return [dup, fresh];
        }),
      );
      for (const e of imported) {
        expect(e).toBeDefined();
        expect(e?.userId).not.toBeNull();
      }
      const invitee = await run(tenantA, () =>
        jobRepo.withTx(async (tx) => {
          const user = await authRepo.findUserByNormalizedEmailInTx(
            tx,
            "new@import.spec",
          );
          if (user === undefined) return { user: undefined, tokens: [] };
          return {
            user,
            tokens: await authRepo.listUserTokensForUserInTx(tx, user.id),
          };
        }),
      );
      expect(invitee.user?.status).toBe("invited");
      expect(
        invitee.tokens.some(
          (t) => t.type === "invite" && t.status === "pending",
        ),
      ).toBe(true);

      // The home address row rode the row tx (§7.2's address.* columns).
      const addrs = await run(tenantA, () =>
        employeeRepo.withTx((tx) =>
          employeeRepo.listAddressesByEmployee(tx, imported[1]!.id),
        ),
      );
      expect(
        addrs.some((a) => a.type === "home" && a.line1 === "42 Lane"),
      ).toBe(true);

      // §7.4 — the slot freed on `done`; a fresh stage succeeds now.
      const third = await storeCsv(tenantA, "next.csv", "firstName\nx\n");
      const restaged = await run(tenantA, () =>
        imports.stage(third, {}, specActor, META),
      );
      expect(restaged.item.status).toBe("staged");
      // Clean it out of the queue — it would otherwise validate on a
      // later spec's tick and pollute the tenant's job rows.
      await run(tenantA, () =>
        jobRepo.withTx((tx) =>
          jobRepo.updateImportJob(tx, restaged.item.id, {
            status: "failed",
            summary: { note: "spec teardown" },
          }),
        ),
      );
    },
  );

  // A rehired employee's OLD number anchors the ended period — a
  // stale number + employment cells must preview 'stale-period' and
  // never redirect the patch onto the active period; a stale number
  // on a person-only row still updates (re-imported person data
  // carries no period semantics).
  envIt(
    "stale-period anchor — old number + employment cells → stale-period; person-only row still updates",
    { timeout: TEST_TIMEOUT },
    async () => {
      const importerId = await seedImportActor(tenantA);
      const specActor = actor(tenantA, importerId);
      // recordEvent checks employee:write — a fabricated actor widened
      // past the import keys (scope resolve reads actor.scope, so no
      // RBAC seed is needed for the fixture calls).
      const lifecycle = (() => {
        const base = actor(tenantA, importerId);
        const keys = new Set([
          ...base.permissions,
          "employee:write",
          "employee:read",
        ]);
        return {
          ...base,
          permissions: keys,
          scope: {
            grants: base.scope.grants.map((g) => ({ ...g, keys })),
          },
        };
      })();

      const legalEntity = await run(tenantA, async () => {
        const res = await org.createLegalEntity(
          {
            name: "Stale Entity",
            code: "SPEC-STL",
            country: "LK",
            currencyCode: "LKR",
            timezone: "Asia/Colombo",
          },
          specActor,
          META,
        );
        return res.item;
      });

      // Dave's first engagement under EMP-S ends; the rehire mints
      // EMP-T — so EMP-S now anchors a DEAD period. Erin rides the
      // same lifecycle under EMP-U → EMP-V (the person-only row needs
      // its own stale anchor — in-file anchor dedup rejects repeats).
      const hirePair = async (
        firstName: string,
        oldNumber: string,
        newNumber: string,
        workEmail: string,
      ) => {
        const person = await run(tenantA, async () => {
          const res = await employees.hire(
            {
              firstName,
              lastName: "Dole",
              workEmail,
              employeeNumber: oldNumber,
              legalEntityId: legalEntity.id,
              startDate: "2023-06-01",
              jobTitle: "Analyst",
            },
            specActor,
            META,
          );
          return res.item;
        });
        await run(tenantA, () =>
          employees.recordEvent(
            person.id,
            {
              type: "resignation",
              effectiveDate: "2024-12-31",
              noticeDate: "2024-12-01",
              lastWorkingDate: "2024-12-31",
            },
            lifecycle,
            META,
          ),
        );
        await run(tenantA, () =>
          employees.recordEvent(
            person.id,
            {
              type: "rehire",
              effectiveDate: "2025-02-01",
              employeeNumber: newNumber,
              legalEntityId: legalEntity.id,
              startDate: "2025-02-01",
              jobTitle: "Manager",
            },
            lifecycle,
            META,
          ),
        );
        return person;
      };
      const dave = await hirePair("Dave", "EMP-S", "EMP-T", "dave@import.spec");
      const erin = await hirePair("Erin", "EMP-U", "EMP-V", "erin@import.spec");

      const csv = [
        ["employeeNumber", "firstName", "lastName", "jobTitle"].join(","),
        // r2 — stale number carrying an employment cell.
        "EMP-S,Dave,Dole,Stale Title",
        // r3 — stale number on a person-only row.
        "EMP-U,Eryn,Dole,",
      ].join("\r\n");

      const upload = await storeCsv(tenantA, "stale.csv", csv);
      const staged = await run(tenantA, () =>
        imports.stage(upload, {}, specActor, META),
      );
      const jobId = staged.item.id;
      await landCleanVerdict(tenantA, staged.item.fileObjectId);
      await runner.tickTenant(tenantA);

      const validating = await readJob(tenantA, jobId);
      const preview =
        (validating.summary as ImportSummary | undefined)?.preview ?? [];
      const actions = new Map(preview.map((p) => [p.row, p.action]));
      expect(actions.get(2)).toBe("error"); // stale-period
      expect(actions.get(3)).toBe("update"); // person-only passes
      expect(
        (validating.summary as ImportSummary).rowErrors.map((e) => e.code),
      ).toContain("stale-period");

      const confirmed = await run(tenantA, () =>
        imports.confirm(jobId, specActor, META),
      );
      expect(confirmed.item.status).toBe("importing");
      await runner.tickTenant(tenantA);

      const done = await readJob(tenantA, jobId);
      expect(done.status).toBe("done");
      const summary = done.summary as ImportSummary;
      expect(summary.rowErrors.map((e) => e.code)).toContain("stale-period");
      expect(summary.rowsUpdated).toBe(1); // the person-only row

      // The person write landed; the ACTIVE period's title did NOT
      // move — the stale row's employment cell never touched it.
      const daveNow = await run(tenantA, () =>
        employeeRepo.withTx(async (tx) => ({
          employment: await employeeRepo.findActiveEmployment(tx, dave.id),
          employee: await employeeRepo.findEmployeeById(tx, dave.id),
        })),
      );
      expect(daveNow.employment?.jobTitle).toBe("Manager");
      const erinNow = await run(tenantA, () =>
        employeeRepo.withTx((tx) => employeeRepo.findEmployeeById(tx, erin.id)),
      );
      expect(erinNow?.firstName).toBe("Eryn");
    },
  );
});
