import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { ExecutionContext, INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import { AuthGuard } from "../../shared/auth/auth.guard.js";
import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import { REQUIRED_PERMISSIONS_KEY } from "../../shared/auth/decorators.js";
import type {
  AuthPrincipal,
  ScopedGrant,
} from "../../shared/auth/principal.js";
import { normalizeEmail } from "../../shared/auth/password-policy.js";
import type { UserRow } from "../../shared/auth/rows.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../../shared/crypto/tenant-key-store.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import { OrgRepository } from "../../shared/org/org.repository.js";
import { OutboxService } from "../../shared/outbox/outbox.service.js";
import { SEED_SYSADMIN_ROLE_KEY } from "../../shared/org/org.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { specTenantDirectory } from "../../shared/jobs/spec-tenant-directory.js";
import { OrgService } from "../org/org.service.js";
import { EmployeeController } from "./employee.controller.js";
import { lifecycleEventBody, parseBody } from "./employee.dto.js";
import { EMPLOYEE_ERROR_CODES } from "./employee.errors.js";
import {
  EmployeeService,
  type EmployeeRequestMeta,
} from "./employee.service.js";
import { ORG_ERROR_CODES } from "../org/org.errors.js";
import type { OrgRequestMeta } from "../org/org.service.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
  TEST_STRANGER_PRINCIPAL_ID,
} from "../../shared/testing/principal-fixtures.js";
import {
  mintTenantAccess,
  specAccountPortsModule,
} from "../../shared/testing/tenant-access-fixtures.js";

/** adr/0008 — the platform-session directory double the guard reads. */
const specPorts = specAccountPortsModule();

/**
 * Employee acceptance suite (P2-T6 — employee-core §§2–4, §8 + spec
 * `03` §5/§10 + `02` §7): the phase keystone — first domain entity on
 * the two-layer lifecycle AND first OutboxEvent consumer.
 *
 * What it proves:
 *
 *  • §3.2's FOUR-WRITE spine — every event type lands state +
 *    lifecycle_events + outbox_events + audit in one commit; the spec
 *    asserts all four exist after each event (the class-defining
 *    atomicity defect is a missing fourth write).
 *  • §3.3 — a backdated event applies per-field latest-mover (never
 *    rewrites a newer-dated move); a future-dated event records
 *    pending (`applied_at` NULL, no state change, audit+outbox still
 *    land); pending rows never self-apply at read time.
 *  • §2.1 — employeeNumber normalize-compare uniqueness across all
 *    employments (a rehire needs a NEW number), one active employment,
 *    the denormalized mirrors drift-free after every event, the
 *    userId link + partial-unique.
 *  • §4.4 — manager self-assign / chain cycles / >25 hops reject 422.
 *  • §3.2's separation flow — direct reports reassign (skip-level
 *    default, per-report override) inside the same event.
 *  • §10's domain profile — archive/purge write ONLY deletedAt/
 *    purgedAt (status untouched, NO lifecycle_events row — audit
 *    only); restore preserves the prior status; bulk restore takes no
 *    status prompt; unpurge + purged view are sysadmin-role-gated;
 *    hard delete = privilege prong + zero references.
 *  • §8.2 — identity-group field filtering on reads (no key → the
 *    columns are OMITTED, not 403) and write gating (no identity:
 *    write → 403); the addresses sub-resource rides the group keys.
 *  • `02` §7 — outbox rows land same-tx, drainPending dispatches
 *    in-process to a registered handler, a failing handler marks the
 *    row (attempts/lastError) instead of losing it.
 *  • The P2-T5 profile is unbroken — the org zero-reference gate now
 *    counts employee/employment inbound refs, and the real guard +
 *    real controller metadata keep the deny matrix honest.
 *
 * DB-gated like the org spec: needs BUSINESS_DATABASE_URL +
 * CATALOG_DATABASE_URL against a bootstrapped, migrated database.
 * Everything runs through the REAL Nest DI tree inside
 * `TenantContext.run({source:"job"})` — RLS scoping is the production
 * path, not a test double.
 *
 * Fixtures: two random tenant ids; teardown purges people/org rows via
 * the fixture seams + auth rows via the repo (audit stays —
 * append-only by grant posture).
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const tenantA = randomUUID();
const tenantB = randomUUID();

const directoryModule = specTenantDirectory([
  {
    id: tenantA as TenantId,
    slug: "spec-employee-a",
    name: "spec-employee-a",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
  {
    id: tenantB as TenantId,
    slug: "spec-employee-b",
    name: "spec-employee-b",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
]);

let app: INestApplicationContext;
let context: TenantContext;
let employees: EmployeeService;
let repo: EmployeeRepository;
let org: OrgService;
let orgRepo: OrgRepository;
let outbox: OutboxService;
let authRepo: AuthRepository;
let tokens: AuthTokenService;
let guard: AuthGuard;

const seededUserIds: { tenantId: string; userId: string }[] = [];
const seededRoleIds: string[] = [];
const seededPermissionIds: string[] = [];

/** SharedModule runs `validateEnv` at MODULE-EVAL time — the module
 *  tree is imported lazily so env-free runs gate on `envIt`. */
async function bootContext(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { HrmModule }] = await Promise.all([
    import("../../shared/shared.module.js"),
    import("../hrm.module.js"),
  ]);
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
    imports: [
      SharedModule,
      HrmModule,
      SpecCryptoModule,
      specPorts.module,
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

/** The employee's current token — for tests whose subject is not the
 *  version check itself. */
async function versionOf(tenantId: string, id: string): Promise<number> {
  const row = await run(tenantId, () =>
    repo.withTx((tx) => repo.findEmployeeById(tx, id)),
  );
  return row!.rowversion;
}

const META: EmployeeRequestMeta = {
  ip: "203.0.113.10",
  userAgent: "employee-spec/1.0",
  requestId: randomUUID(),
};
const ORG_META: OrgRequestMeta = META;

/** Spec actor — full employee + org + identity key set by default so
 *  every write surface stays reachable; `extra` prunes for the gate
 *  tests. `scope.grants` mirrors what `loadPrincipal` produces: one
 *  unbounded grant holding the same key set (a spec actor's flat
 *  permissions and its scope descriptor never disagree). `grants`
 *  overrides the descriptor for the row-scope specs. */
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
      "org:read",
      "org:write",
      "org:archive",
      "org:restore",
      "org:purge",
      "org:hard-delete",
      "employee:read",
      "employee:write",
      "employee:create",
      "employee:archive",
      "employee:restore",
      "employee:purge",
      "employee:hard-delete",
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
      email: "employee-spec@example.invalid",
      displayName: "Employee Spec",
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

function sysadmin(tenantId: string): AuthPrincipal {
  return actor(tenantId, { roles: [SEED_SYSADMIN_ROLE_KEY] });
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
): Promise<void> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  if (code !== undefined) expect(errorCode(err)).toBe(code);
}

function guardCtx(
  request: Record<string, unknown>,
  handler?: (...args: never[]) => unknown,
): ExecutionContext {
  return {
    getHandler: () => handler ?? (() => {}),
    getClass: () => EmployeeController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

const num = (prefix: string) =>
  `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();

/** Org fixture — an entity + department + position + location the
 *  employee refs point at (P2-T5's own write path, live). */
async function seedOrgRefs(tenantId: string) {
  const a = actor(tenantId);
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
        ORG_META,
      ),
    )
  ).item;
  const department = (
    await run(tenantId, () =>
      org.createDepartment(
        {
          name: `Spec Dept ${num("D")}`,
          code: num("DEP"),
          legalEntityId: entity.id,
        },
        a,
        ORG_META,
      ),
    )
  ).item;
  const position = (
    await run(tenantId, () =>
      org.createPosition(
        {
          code: num("POS"),
          title: `Spec Position ${num("P")}`,
          departmentId: department.id,
        },
        a,
        ORG_META,
      ),
    )
  ).item;
  const location = (
    await run(tenantId, () =>
      org.createLocation(
        {
          code: num("LOC"),
          name: `Spec Location ${num("L")}`,
          country: "LK",
          timezone: "Asia/Colombo",
        },
        a,
        ORG_META,
      ),
    )
  ).item;
  return { entity, department, position, location };
}

/** Hire fixture — the service path (all four writes run). */
async function hire(
  tenantId: string,
  extra: Record<string, unknown> = {},
  hireActor?: AuthPrincipal,
) {
  const refs = await seedOrgRefs(tenantId);
  const result = await run(tenantId, () =>
    employees.hire(
      {
        firstName: "Spec",
        lastName: `Person-${num("N")}`,
        employeeNumber: num("EMP"),
        legalEntityId: refs.entity.id,
        startDate: "2024-01-15",
        jobTitle: "Spec Analyst",
        departmentId: refs.department.id,
        positionId: refs.position.id,
        locationId: refs.location.id,
        ...extra,
      },
      hireActor ?? actor(tenantId),
      META,
    ),
  );
  return { ...result, refs };
}

// ── Deny-matrix fixture: a real user + session + signed access token. ─

async function seedUserAndToken(
  tenantId: string,
): Promise<{ user: UserRow; accessToken: string }> {
  const email = `u-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      platformUserId: randomUUID(),
      displayName: "Employee Spec User",
      status: "active",
    }),
  );
  seededUserIds.push({ tenantId, userId: user.id });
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
    authRepo.createRole({ key: `spec-${key}`, name: `Spec ${key}` }),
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

/** The four-write assertion — the §3.2 atomicity proof: the event row
 *  + the outbox row + the audit row all exist for one transition. */
async function expectFourWrites(
  tenantId: string,
  employeeId: string,
  eventId: string,
  verb: string,
): Promise<void> {
  const events = await run(tenantId, () =>
    repo.withTx((tx) => repo.listLifecycleEventsByEmployee(tx, employeeId)),
  );
  expect(events.some((e) => e.id === eventId && e.type !== undefined)).toBe(
    true,
  );
  const outboxRows = await run(tenantId, () =>
    repo.withTx((tx) => outbox.listEvents(tx, { type: `employee.${verb}` })),
  );
  expect(
    outboxRows.some(
      (o) =>
        (o.payload as Record<string, unknown>)["employeeId"] === employeeId,
    ),
    `outbox row employee.${verb} missing`,
  ).toBe(true);
  const logs = await run(tenantId, () =>
    orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
  );
  expect(
    logs.some(
      (row) => row.action === `employee.${verb}` && row.entityId === eventId,
    ),
    `audit row employee.${verb} missing`,
  ).toBe(true);
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await bootContext();
  context = app.get(TenantContext);
  employees = app.get(EmployeeService);
  repo = app.get(EmployeeRepository);
  org = app.get(OrgService);
  orgRepo = app.get(OrgRepository);
  outbox = app.get(OutboxService);
  authRepo = app.get(AuthRepository);
  tokens = app.get(AuthTokenService);
  guard = app.get(AuthGuard);
  for (const tenantId of [tenantA, tenantB]) {
    await run(tenantId, () => seedActorPrincipalFixtures(authRepo));
  }
});

afterAll(async () => {
  if (!DB) return;
  try {
    for (const tenantId of [tenantA, tenantB]) {
      await run(tenantId, async () => {
        // Fixture-only seams first — employees.userId RESTRICTs user
        // teardown (spec 03 §5's composite FK), so people rows go
        // before auth rows.
        await repo.withTx((tx) => repo.purgeEmployeeData(tx));
        await deleteTenantFixtureRows([tenantId]);
        for (const id of seededRoleIds) await authRepo.deleteRole(id);
        for (const id of seededPermissionIds) {
          await authRepo.deletePermission(id);
        }
        await orgRepo.withTx((tx) => orgRepo.purgeOrgData(tx));
        await authRepo.deleteAllEvents();
      });
    }
  } finally {
    await app.close();
  }
});

// ── Hire — the §3.2 spine, all four writes in one commit ────────────

describe("hire — POST /employees lands the four writes (§3.2, §2.1)", () => {
  envIt(
    "employee + employment + hire event + employee.hired/created outbox + two audit rows; mirrors sync",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const {
        item: employee,
        employment,
        event,
        refs,
      } = await hire(
        tenantA,
        { personalEmail: "spec.person@example.invalid" },
        a,
      );

      expect(employee.status).toBe("active");
      expect(employee.employeeNumber).toBe(employment.employeeNumber);
      expect(employee.departmentId).toBe(refs.department.id);
      expect(employee.positionId).toBe(refs.position.id);
      expect(employee.locationId).toBe(refs.location.id);
      expect(employee.legalEntityId).toBe(refs.entity.id);
      expect(employment.status).toBe("active");
      expect(event.type).toBe("hire");
      expect(event.appliedAt).not.toBeNull();

      // Field-filtered read: this actor holds identity:read.
      const read = await run(tenantA, () =>
        employees.get(employee.id, a, META),
      );
      expect(read.personalEmail).toBe("spec.person@example.invalid");

      await expectFourWrites(tenantA, employee.id, event.id, "hired");
      const logs = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      expect(
        logs.some(
          (row) =>
            row.action === "employee.created" && row.entityId === employee.id,
        ),
      ).toBe(true);
      const outboxRows = await run(tenantA, () =>
        repo.withTx((tx) =>
          outbox.listEvents(tx, { type: "employee.created" }),
        ),
      );
      expect(
        outboxRows.some(
          (o) =>
            (o.payload as Record<string, unknown>)["employeeId"] ===
            employee.id,
        ),
      ).toBe(true);
    },
  );

  envIt(
    "§2.1 — employeeNumber normalize-compare rejects a case-variant duplicate (409); a nonexistent user link 422s",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { employment } = await hire(tenantA);
      await expectHttpError(
        run(tenantA, () =>
          employees.hire(
            {
              firstName: "Dup",
              lastName: "Number",
              employeeNumber: employment.employeeNumber.toLowerCase(),
              legalEntityId: employment.legalEntityId,
              startDate: "2024-02-01",
            },
            a,
            META,
          ),
        ),
        409,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_NUMBER_TAKEN,
      );
      await expectHttpError(
        run(tenantA, () =>
          employees.hire(
            {
              firstName: "Bad",
              lastName: "Link",
              employeeNumber: num("EMP"),
              legalEntityId: employment.legalEntityId,
              startDate: "2024-02-01",
              userId: randomUUID(),
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_INACTIVE_REFERENCE,
      );
    },
  );

  envIt(
    "§2.1 userId link — the same user can't link two employees (409 EMPLOYEE_USER_LINKED)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { user } = await seedUserAndToken(tenantA);
      const { item: first } = await hire(tenantA, { userId: user.id });
      expect(first.userId).toBe(user.id);
      const { employment } = await run(tenantA, () =>
        employees.listEmployments(first.id, actor(tenantA)),
      ).then((r) => ({ employment: r.items[0]! }));
      await expectHttpError(
        run(tenantA, () =>
          employees.hire(
            {
              firstName: "Second",
              lastName: "Link",
              employeeNumber: num("EMP"),
              legalEntityId: employment.legalEntityId,
              startDate: "2024-03-01",
              userId: user.id,
            },
            actor(tenantA),
            META,
          ),
        ),
        409,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_USER_LINKED,
      );
      // Teardown courtesy — the employees table is anchored by its
      // append-only event log (purgeEmployeeData can't remove it), so
      // the userId link must release before user teardown runs.
      await run(tenantA, async () =>
        employees.update(
          first.id,
          {
            expectedRowversion: await versionOf(tenantA, first.id),
            userId: null,
          },
          actor(tenantA),
          META,
        ),
      );
    },
  );
});

// ── §3.2 lifecycle events — each type's state + payload + four writes ─

describe("lifecycle events — §3.2's event → state map, one tx each", () => {
  envIt(
    "probation → probationEndDate; confirmation → confirmationDate — event + outbox + audit land per write",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee, employment } = await hire(tenantA);

      const probation = await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "probation",
            effectiveDate: "2024-01-15",
            probationEndDate: "2024-07-15",
          },
          a,
          META,
        ),
      );
      const confirmation = await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "confirmation",
            effectiveDate: "2024-07-16",
            confirmationDate: "2024-07-16",
          },
          a,
          META,
        ),
      );
      const after = await run(tenantA, () =>
        employees.getEmployment(employment.id, actor(tenantA)),
      );
      expect(after.probationEndDate).toBe("2024-07-15");
      expect(after.confirmationDate).toBe("2024-07-16");
      await expectFourWrites(
        tenantA,
        employee.id,
        probation.item.id,
        "probation-set",
      );
      await expectFourWrites(
        tenantA,
        employee.id,
        confirmation.item.id,
        "confirmed",
      );
    },
  );

  envIt(
    "promotion → positionId on the employment AND the employee mirror (same-tx sync); transfer → departmentId the same",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee, employment } = await hire(tenantA);
      const refs2 = await seedOrgRefs(tenantA);

      const promo = await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "promotion",
            effectiveDate: "2024-06-01",
            positionId: refs2.position.id,
            jobTitle: "Senior Analyst",
          },
          a,
          META,
        ),
      );
      const afterPromo = await run(tenantA, () =>
        employees.get(employee.id, a, META),
      );
      expect(afterPromo.positionId).toBe(refs2.position.id);
      const employmentAfterPromo = await run(tenantA, () =>
        employees.getEmployment(employment.id, actor(tenantA)),
      );
      expect(employmentAfterPromo.positionId).toBe(refs2.position.id);
      expect(employmentAfterPromo.jobTitle).toBe("Senior Analyst");
      await expectFourWrites(tenantA, employee.id, promo.item.id, "promoted");

      const transfer = await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "transfer",
            effectiveDate: "2024-08-01",
            departmentId: refs2.department.id,
            locationId: refs2.location.id,
          },
          a,
          META,
        ),
      );
      const after = await run(tenantA, () =>
        employees.get(employee.id, a, META),
      );
      expect(after.departmentId).toBe(refs2.department.id);
      expect(after.locationId).toBe(refs2.location.id);
      // Untouched mirrors stay in sync (mirror drift is a defect).
      expect(after.positionId).toBe(refs2.position.id);
      await expectFourWrites(
        tenantA,
        employee.id,
        transfer.item.id,
        "transferred",
      );
    },
  );

  envIt(
    "suspension requires active → status=suspended; reinstatement requires suspended → status=active; status guards reject otherwise",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee } = await hire(tenantA);

      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            employee.id,
            { type: "reinstatement", effectiveDate: "2024-05-01" },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_INVALID_EVENT,
      );

      const suspension = await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "suspension",
            effectiveDate: "2024-05-01",
            fromDate: "2024-05-01",
            toDate: "2024-06-01",
            reason: "Disciplinary review",
          },
          a,
          META,
        ),
      );
      expect(
        (await run(tenantA, () => employees.get(employee.id, a, META))).status,
      ).toBe("suspended");

      // §3.2's key rule — a second suspension while suspended rejects.
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            employee.id,
            { type: "suspension", effectiveDate: "2024-05-05" },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_INVALID_EVENT,
      );

      const reinstatement = await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "reinstatement",
            effectiveDate: "2024-06-02",
            suspensionEventId: suspension.item.id,
          },
          a,
          META,
        ),
      );
      expect(
        (await run(tenantA, () => employees.get(employee.id, a, META))).status,
      ).toBe("active");
      await expectFourWrites(
        tenantA,
        employee.id,
        suspension.item.id,
        "suspended",
      );
      await expectFourWrites(
        tenantA,
        employee.id,
        reinstatement.item.id,
        "reinstated",
      );
    },
  );

  envIt(
    "resignation → status=separated + employment ended + termination row + reports skip-level reassigned; rehire → new employment + new number",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      // The skip-level chain: grandManager → mgr → report.
      const { item: grandManager } = await hire(tenantA);
      const { item: mgr } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      const { item: report } = await hire(tenantA, { managerId: mgr.id });
      expect(
        (await run(tenantA, () => employees.get(report.id, a, META))).managerId,
      ).toBe(mgr.id);

      const resignation = await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2024-10-31",
            noticeDate: "2024-10-01",
            lastWorkingDate: "2024-10-31",
          },
          a,
          META,
        ),
      );
      const after = await run(tenantA, () => employees.get(mgr.id, a, META));
      expect(after.status).toBe("separated");
      const employments = await run(tenantA, () =>
        employees.listEmployments(mgr.id, actor(tenantA)),
      );
      const ended = employments.items[0]!;
      expect(ended.status).toBe("ended");
      expect(ended.endDate).toBe("2024-10-31");
      // The termination row lands (per-employment, §5).
      const term = await run(tenantA, () =>
        repo.withTx((tx) => repo.findTerminationByEmployment(tx, ended.id)),
      );
      expect(term?.reasonCode).toBe("voluntary");
      expect(term?.lastWorkingDate).toBe("2024-10-31");
      // §3.2 — the report reassigned skip-level (grandManager) inside
      // the same event; the resolution rides the payload.
      const reportAfter = await run(tenantA, () =>
        employees.get(report.id, a, META),
      );
      expect(reportAfter.managerId).toBe(grandManager.id);
      const payload = resignation.item.payload as Record<string, unknown>;
      expect(
        (payload["reportsReassigned"] as { employeeId: string }[]).some(
          (r) => r.employeeId === report.id,
        ),
      ).toBe(true);
      await expectFourWrites(tenantA, mgr.id, resignation.item.id, "resigned");

      // Separated employees record ONLY rehire.
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            mgr.id,
            {
              type: "transfer",
              effectiveDate: "2024-11-01",
              departmentId: null,
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_INVALID_EVENT,
      );

      // Rehire — a NEW number (the bound one is retired forever).
      const oldNumber = (employments.items[0] as { employeeNumber: string })
        .employeeNumber;
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            mgr.id,
            {
              type: "rehire",
              effectiveDate: "2025-01-06",
              employeeNumber: oldNumber.toLowerCase(),
              legalEntityId: ended.legalEntityId,
              startDate: "2025-01-06",
            },
            a,
            META,
          ),
        ),
        409,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_NUMBER_TAKEN,
      );
      const rehire = await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "rehire",
            effectiveDate: "2025-01-06",
            employeeNumber: num("EMP"),
            legalEntityId: ended.legalEntityId,
            startDate: "2025-01-06",
            jobTitle: "Returning Analyst",
          },
          a,
          META,
        ),
      );
      const rehired = await run(tenantA, () => employees.get(mgr.id, a, META));
      expect(rehired.status).toBe("active");
      const allEmployments = await run(tenantA, () =>
        employees.listEmployments(mgr.id, actor(tenantA)),
      );
      expect(allEmployments.items.length).toBe(2);
      const current = allEmployments.items.find((e) => e.status === "active")!;
      expect(current.employeeNumber).not.toBe(oldNumber);
      // The mirror resyncs to the new period — employeeNumber mirror
      // tracks the ACTIVE employment.
      expect(rehired.employeeNumber).toBe(current.employeeNumber);
      await expectFourWrites(tenantA, mgr.id, rehire.item.id, "rehired");
    },
  );

  envIt(
    "termination → status=separated + per-employment termination row (reasonCode required)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee, employment } = await hire(tenantA);
      const event = await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "termination",
            effectiveDate: "2024-09-30",
            reasonCode: "redundancy",
            lastWorkingDate: "2024-09-15",
            noticePeriodDays: 30,
          },
          a,
          META,
        ),
      );
      expect(
        (await run(tenantA, () => employees.get(employee.id, a, META))).status,
      ).toBe("separated");
      const ended = await run(tenantA, () =>
        employees.getEmployment(employment.id, actor(tenantA)),
      );
      expect(ended.status).toBe("ended");
      const term = await run(tenantA, () =>
        repo.withTx((tx) =>
          repo.findTerminationByEmployment(tx, employment.id),
        ),
      );
      expect(term?.reasonCode).toBe("redundancy");
      expect(term?.lastWorkingDate).toBe("2024-09-15");
      expect(term?.noticePeriodDays).toBe(30);
      await expectFourWrites(tenantA, employee.id, event.item.id, "terminated");
    },
  );
});

// ── §3.3 — backdated never clobbers newer; future-dated records pending ─

describe("§3.3 temporal semantics — the event log is the truth", () => {
  envIt(
    "a backdated event does NOT rewrite a newer-dated event's move of the same field (latest-mover wins)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee, employment, refs } = await hire(tenantA);
      const refs2 = await seedOrgRefs(tenantA);

      // The NEWER-dated event lands first.
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "promotion",
            effectiveDate: "2024-06-01",
            positionId: refs2.position.id,
          },
          a,
          META,
        ),
      );
      // A BACKDATED event on the same field — recorded, but the
      // newer-dated June move wins positionId.
      const backdated = await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "promotion",
            effectiveDate: "2024-03-01",
            positionId: refs.position.id,
          },
          a,
          META,
        ),
      );
      expect(backdated.item.appliedAt).not.toBeNull();
      const after = await run(tenantA, () =>
        employees.getEmployment(employment.id, actor(tenantA)),
      );
      expect(after.positionId).toBe(refs2.position.id);
      // The event itself is still on the log — insert/adjust, never
      // clobber: both events exist.
      const events = await run(tenantA, () =>
        employees.listLifecycleEvents(employee.id, actor(tenantA), META),
      );
      expect(events.items.filter((e) => e.type === "promotion").length).toBe(2);
    },
  );

  envIt(
    "a future-dated event records PENDING — applied_at NULL, no state change, audit+outbox still land, never self-applies at read",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee, employment } = await hire(tenantA);
      const refs2 = await seedOrgRefs(tenantA);
      const future = new Date(Date.now() + 30 * 86_400_000)
        .toISOString()
        .slice(0, 10);

      const pending = await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "transfer",
            effectiveDate: future,
            departmentId: refs2.department.id,
          },
          a,
          META,
        ),
      );
      expect(pending.item.appliedAt).toBeNull();
      // Read-time — the pending event MUST NOT self-apply.
      const after = await run(tenantA, () =>
        employees.getEmployment(employment.id, actor(tenantA)),
      );
      expect(after.departmentId).not.toBe(refs2.department.id);
      // Audit + outbox land at WRITE time even for pending rows.
      await expectFourWrites(
        tenantA,
        employee.id,
        pending.item.id,
        "transferred",
      );
    },
  );
});

// ── §4.4 — the manager DAG ──────────────────────────────────────────

describe("managerId DAG — §4.4", () => {
  envIt(
    "self-assign and upward-chain cycles reject 422; hiring under a live manager lands",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: senior } = await hire(tenantA);
      const { item: junior } = await hire(tenantA, {
        managerId: senior.id,
      });
      // Self-assign via transfer.
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            junior.id,
            {
              type: "transfer",
              effectiveDate: "2024-07-01",
              managerId: junior.id,
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_CYCLE,
      );
      // Upward chain: senior ← junior would loop (junior reports to senior).
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            senior.id,
            {
              type: "transfer",
              effectiveDate: "2024-07-01",
              managerId: junior.id,
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_CYCLE,
      );
      // A separated employee can't manage — record a termination then
      // try to hire under them.
      const { item: leaver, employment: leaverEmployment } =
        await hire(tenantA);
      await run(tenantA, () =>
        employees.recordEvent(
          leaver.id,
          {
            type: "termination",
            effectiveDate: "2024-08-01",
            reasonCode: "resignation",
          },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () =>
          employees.hire(
            {
              firstName: "Under",
              lastName: "Leaver",
              employeeNumber: num("EMP"),
              legalEntityId: leaverEmployment.legalEntityId,
              startDate: "2024-08-02",
              managerId: leaver.id,
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_INACTIVE_REFERENCE,
      );
    },
  );
});

// ── §8.2 — the identity group's field filtering + write gating ──────

describe("identity group — §8.2 field filtering (omitted, never 403-on-read)", () => {
  envIt(
    "no identity:read → personalEmail/dateOfBirth OMITTED; identity:read → present; no identity:write → 403 on write",
    { timeout: TEST_TIMEOUT },
    async () => {
      const full = actor(tenantA);
      const noIdentity = actor(tenantA, {
        permissions: [
          "employee:read",
          "employee:write",
          "employee:create",
          "employee:archive",
          "employee:restore",
          "employee:purge",
          "employee:hard-delete",
        ],
      });
      const { item: employee } = await hire(
        tenantA,
        {
          personalEmail: "hidden@example.invalid",
          dateOfBirth: "1990-05-12",
        },
        full,
      );

      const filtered = await run(tenantA, () =>
        employees.get(employee.id, noIdentity, META),
      );
      expect("personalEmail" in filtered).toBe(false);
      expect("dateOfBirth" in filtered).toBe(false);
      expect(filtered.firstName).toBe("Spec");

      const unfiltered = await run(tenantA, () =>
        employees.get(employee.id, full, META),
      );
      expect(unfiltered.personalEmail).toBe("hidden@example.invalid");
      expect(unfiltered.dateOfBirth).toBe("1990-05-12");

      // Write gating — identity fields without identity:write → 403.
      await expectHttpError(
        run(tenantA, async () =>
          employees.update(
            employee.id,
            {
              expectedRowversion: await versionOf(tenantA, employee.id),
              personalEmail: "other@example.invalid",
            },
            noIdentity,
            META,
          ),
        ),
        403,
        "PERMISSION_DENIED",
      );
      // Non-identity fields pass on the same actor.
      const patched = await run(tenantA, async () =>
        employees.update(
          employee.id,
          {
            expectedRowversion: await versionOf(tenantA, employee.id),
            preferredName: "Spec",
          },
          noIdentity,
          META,
        ),
      );
      expect(patched.item.preferredName).toBe("Spec");
    },
  );

  envIt(
    "addresses ride the group keys — no identity:read → 403 list; upsert/delete roundtrip with identity:write",
    { timeout: TEST_TIMEOUT },
    async () => {
      const full = actor(tenantA);
      const noIdentity = actor(tenantA, {
        permissions: ["employee:read", "employee:write"],
      });
      const { item: employee } = await hire(tenantA);

      await expectHttpError(
        run(tenantA, () =>
          employees.listAddresses(employee.id, noIdentity, META),
        ),
        403,
        "PERMISSION_DENIED",
      );
      await expectHttpError(
        run(tenantA, async () =>
          employees.upsertAddress(
            employee.id,
            "home",
            {
              expectedRowversion: await versionOf(tenantA, employee.id),
              line1: "1 Spec Way",
            },
            noIdentity,
            META,
          ),
        ),
        403,
        "PERMISSION_DENIED",
      );

      await expectHttpError(
        run(tenantA, async () =>
          employees.upsertAddress(
            employee.id,
            "home",
            {
              expectedRowversion: await versionOf(tenantA, employee.id),
              line1: "1 Spec Way",
              city: "Colombo",
              country: "LK",
            },
            full,
            META,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
      await expectHttpError(
        run(tenantA, async () =>
          employees.upsertAddress(
            employee.id,
            "home",
            {
              expectedRowversion: await versionOf(tenantA, employee.id),
              line1: "1 Spec Way",
              city: "Colombo",
              state: "LK-11",
              postalCode: "00100",
              country: "XX",
            },
            full,
            META,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
      await expectHttpError(
        run(tenantA, async () =>
          employees.upsertAddress(
            employee.id,
            "home",
            {
              expectedRowversion: await versionOf(tenantA, employee.id),
              line1: "1 Spec Way",
              city: "Colombo",
              state: "US-CA",
              postalCode: "00100",
              country: "LK",
            },
            full,
            META,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );

      const subdivisionless = await run(tenantA, async () =>
        employees.upsertAddress(
          employee.id,
          "work",
          {
            expectedRowversion: await versionOf(tenantA, employee.id),
            line1: "1 Vatican Road",
            city: "Vatican City",
            state: "Vatican City",
            postalCode: "00120",
            country: "VA",
          },
          full,
          META,
        ),
      );
      expect(subdivisionless.item.type).toBe("work");
      expect(subdivisionless.item).toMatchObject({ state: "Vatican City" });

      const saved = await run(tenantA, async () =>
        employees.upsertAddress(
          employee.id,
          "home",
          {
            expectedRowversion: await versionOf(tenantA, employee.id),
            line1: "1 Spec Way",
            city: "Colombo",
            state: "LK-11",
            postalCode: "00100",
            country: "LK",
          },
          full,
          META,
        ),
      );
      expect(saved.item.type).toBe("home");
      const listed = await run(tenantA, () =>
        employees.listAddresses(employee.id, full, META),
      );
      expect(listed.items.some((x) => x.type === "home")).toBe(true);
      // Upsert semantics — same type overwrites, no duplicate.
      await run(tenantA, async () =>
        employees.upsertAddress(
          employee.id,
          "home",
          {
            expectedRowversion: await versionOf(tenantA, employee.id),
            line1: "2 Spec Way",
          },
          full,
          META,
        ),
      );
      const relisted = await run(tenantA, () =>
        employees.listAddresses(employee.id, full, META),
      );
      expect(relisted.items.filter((x) => x.type === "home").length).toBe(1);
      const overwritten = relisted.items.find((x) => x.type === "home");
      expect(overwritten?.line1).toBe("2 Spec Way");
      expect(overwritten?.city).toBe("Colombo");
      expect(overwritten?.state).toBe("LK-11");
      expect(overwritten?.postalCode).toBe("00100");
      expect(overwritten?.country).toBe("LK");
      await run(tenantA, async () =>
        employees.deleteAddress(
          employee.id,
          "work",
          { expectedRowversion: await versionOf(tenantA, employee.id) },
          full,
          META,
        ),
      );
      await run(tenantA, async () =>
        employees.deleteAddress(
          employee.id,
          "home",
          { expectedRowversion: await versionOf(tenantA, employee.id) },
          full,
          META,
        ),
      );
      const empty = await run(tenantA, () =>
        employees.listAddresses(employee.id, full, META),
      );
      expect(empty.items.length).toBe(0);
    },
  );
});

// ── §10 domain profile — the two-layer proof ────────────────────────

describe("two-layer lifecycle — archive/purge never touch status (§10)", () => {
  envIt(
    "archive hides + never writes status + never writes a lifecycle row; restore returns the row with status intact; bulk restore has no status prompt",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee } = await hire(tenantA);
      const before = await run(tenantA, () =>
        employees.listLifecycleEvents(employee.id, actor(tenantA), META),
      );

      // Suspend first — the domain state under test is NOT 'active'.
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          { type: "suspension", effectiveDate: "2024-06-01" },
          a,
          META,
        ),
      );

      const archived = await run(tenantA, () =>
        employees.archive(employee.id, a, META),
      );
      // THE two-layer rule: deletedAt set, status UNTOUCHED.
      expect(archived.item.deletedAt).not.toBeNull();
      expect(archived.item.status).toBe("suspended");

      // Hidden from the live list; visible in the archived view.
      const live = await run(tenantA, () => employees.list({}, a, META));
      expect(live.items.some((e) => e.id === employee.id)).toBe(false);
      const archivedView = await run(tenantA, () =>
        employees.list({ view: "archived" }, a, META),
      );
      expect(archivedView.items.some((e) => e.id === employee.id)).toBe(true);

      // Visibility transitions are audit events — NOT domain events:
      // no lifecycle_events row was written for archive.
      const mid = await run(tenantA, () =>
        employees.listLifecycleEvents(employee.id, actor(tenantA), META),
      );
      expect(mid.items.length).toBe(before.items.length + 1); // only suspension
      const logs = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      expect(
        logs.some(
          (row) =>
            row.action === "employee.archived" && row.entityId === employee.id,
        ),
      ).toBe(true);

      // Restore — `status` comes back 'suspended', never fabricated.
      const restored = await run(tenantA, () =>
        employees.restore(employee.id, a, META),
      );
      expect(restored.item.deletedAt).toBeNull();
      expect(restored.item.status).toBe("suspended");

      // Bulk — `{ids}` only (the domain profile has no status prompt).
      await run(tenantA, () => employees.archive(employee.id, a, META));
      const bulk = await run(tenantA, () =>
        employees.restoreBulk([employee.id], a, META),
      );
      expect(bulk.items[0]?.deletedAt).toBeNull();
      expect(bulk.items[0]?.status).toBe("suspended");
    },
  );

  envIt(
    "purge + unpurge ride the sysadmin role; the purged view is role-gated; a purged row rejects writes",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const sa = sysadmin(tenantA);
      const { item: employee } = await hire(tenantA);
      await run(tenantA, () => employees.archive(employee.id, a, META));

      // Purge itself is the `employee:purge` permission key at the
      // route — the service trusts the gate like OrgService does. The
      // role-gated edges are the PURGED VIEW and UNPURGE.
      const purged = await run(tenantA, () =>
        employees.purge(employee.id, "mistake", a, META),
      );
      expect(purged.item.purgedAt).not.toBeNull();

      // The Purged view: role-gated.
      await expectHttpError(
        run(tenantA, () => employees.list({ view: "purged" }, a, META)),
        403,
        "PERMISSION_DENIED",
      );
      const purgedView = await run(tenantA, () =>
        employees.list({ view: "purged" }, sa, META),
      );
      expect(purgedView.items.some((e) => e.id === employee.id)).toBe(true);

      // Purged rows freeze — a lifecycle event rejects.
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            employee.id,
            {
              type: "transfer",
              effectiveDate: "2024-09-01",
              departmentId: null,
            },
            sa,
            META,
          ),
        ),
        409,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_INVALID_TRANSITION,
      );

      // Unpurge binds the system-administrator ROLE (service-level,
      // like §10) — the permission set alone doesn't open it.
      await expectHttpError(
        run(tenantA, () => employees.unpurge(employee.id, a, META)),
        403,
        "PERMISSION_DENIED",
      );
      const unarchived = await run(tenantA, () =>
        employees.unpurge(employee.id, sa, META),
      );
      expect(unarchived.item.purgedAt).toBeNull();
      expect(unarchived.item.deletedAt).not.toBeNull();
    },
  );

  envIt(
    "hard delete — privilege OR-gate then zero references: a real employee is referenced forever (409); a bare row deletes as creator + employee.deleted outbox lands",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const sa = sysadmin(tenantA);
      const { item: employee } = await hire(tenantA);

      // Referenced by employment + lifecycle event → the zero-ref gate.
      await expectHttpError(
        run(tenantA, () => employees.hardDelete(employee.id, sa, META)),
        409,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_REFERENCED,
      );

      // A bare row (fixture-seeded via the repo seam — no events, no
      // employment) deletable only by the privilege prongs.
      const bare = await run(tenantA, () =>
        repo.withTx((tx) =>
          repo.insertEmployee(tx, {
            firstName: "Bare",
            lastName: num("B"),
            status: "active",
            createdBy: a.userId,
          }),
        ),
      );
      const outsider = actor(tenantA, {
        permissions: ["employee:read", "employee:write"],
        userId: TEST_STRANGER_PRINCIPAL_ID,
      }); // no employee:hard-delete, not the creator, no sysadmin role
      await expectHttpError(
        run(tenantA, () => employees.hardDelete(bare.id, outsider, META)),
        403,
        "PERMISSION_DENIED",
      );
      const deleted = await run(tenantA, () =>
        employees.hardDelete(bare.id, a, META),
      );
      expect(deleted.item.deleted).toBe(true);
      const outboxRows = await run(tenantA, () =>
        repo.withTx((tx) =>
          outbox.listEvents(tx, { type: "employee.deleted" }),
        ),
      );
      expect(
        outboxRows.some(
          (o) =>
            (o.payload as Record<string, unknown>)["employeeId"] === bare.id,
        ),
      ).toBe(true);
    },
  );
});

// ── `02` §7 — the outbox consumer seam ──────────────────────────────

describe("outbox — transactional append + in-process dispatch (02 §7)", () => {
  envIt(
    "drainPending dispatches to a registered handler; an unmatched event stays PENDING until a subscriber registers",
    { timeout: TEST_TIMEOUT },
    async () => {
      const received: string[] = [];
      outbox.clearHandlers();
      const { employment } = await hire(tenantA);
      // No handler for `employee.hired` — the row must stay pending
      // (not marked "delivered to nobody"): a subscriber registering
      // later still receives the backlog, and unclaimable rows can't
      // starve deliverable ones out of the claim batch.
      const pendingRows = await run(tenantA, () =>
        repo.withTx((tx) => outbox.listEvents(tx, { type: "employee.hired" })),
      );
      const ours = pendingRows.find(
        (o) =>
          (o.payload as Record<string, unknown>)["employmentId"] ===
          employment.id,
      );
      expect(ours).toBeDefined();
      expect(ours!.dispatchedAt).toBeNull();
      outbox.registerHandler("employee.hired", async (_tx, row) => {
        received.push(row.id);
      });
      await outbox.drainPending(tenantA);
      expect(received).toContain(ours!.id);
      outbox.clearHandlers();
    },
  );

  envIt(
    "a throwing handler leaves the row retryable — attempts bump, lastError records",
    { timeout: TEST_TIMEOUT },
    async () => {
      outbox.clearHandlers();
      outbox.registerHandler("employee.promoted", async () => {
        throw new Error("spec consumer failure");
      });
      const { item: employee } = await hire(tenantA);
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "promotion",
            effectiveDate: "2024-07-01",
            jobTitle: "Failure Probe",
          },
          actor(tenantA),
          META,
        ),
      );
      await outbox.drainPending(tenantA).catch(() => {});
      const rows = await run(tenantA, () =>
        repo.withTx((tx) =>
          outbox.listEvents(tx, { type: "employee.promoted" }),
        ),
      );
      const ours = rows.find(
        (o) =>
          (o.payload as Record<string, unknown>)["employeeId"] === employee.id,
      );
      expect(ours).toBeDefined();
      if (ours !== undefined) {
        expect(ours.attempts).toBeGreaterThan(0);
        expect(ours.lastError).toContain("spec consumer failure");
      }
      outbox.clearHandlers();
    },
  );
});

// ── P2-T5 regression — org entities count employee inbound refs ─────

describe("P2-T5 regression — org hard-delete gate counts employee refs", () => {
  envIt(
    "a department referenced by an employment rejects ORG_REFERENCED; archiving it still counts (all-states refs)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { refs } = await hire(tenantA);
      await expectHttpError(
        run(tenantA, () =>
          org.hardDelete("departments", refs.department.id, a, ORG_META),
        ),
        409,
        ORG_ERROR_CODES.ORG_REFERENCED,
      );
      await expectHttpError(
        run(tenantA, () =>
          org.hardDelete("positions", refs.position.id, a, ORG_META),
        ),
        409,
        ORG_ERROR_CODES.ORG_REFERENCED,
      );
      // A clean department (nothing points at it) still hard-deletes —
      // the reference profile is unbroken.
      const cleanDept = (
        await run(tenantA, () =>
          org.createDepartment(
            { name: `Clean ${num("CD")}`, code: num("CDEP") },
            a,
            ORG_META,
          ),
        )
      ).item;
      const deleted = await run(tenantA, () =>
        org.hardDelete("departments", cleanDept.id, a, ORG_META),
      );
      expect(deleted.item.deleted).toBe(true);
    },
  );
});

// ── Deny matrix + cross-tenant ──────────────────────────────────────

describe("deny matrix — real guard + real EmployeeController metadata", () => {
  envIt(
    "unauthenticated → 401; no employee grant → 403; employee:read reads; employee:write writes",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { user, accessToken } = await seedUserAndToken(tenantA);
      const authed = { headers: { authorization: `Bearer ${accessToken}` } };
      const readHandler = EmployeeController.prototype.list as unknown as (
        ...args: never[]
      ) => unknown;
      const writeHandler = EmployeeController.prototype.hire as unknown as (
        ...args: never[]
      ) => unknown;

      await expectHttpError(
        run(tenantA, () =>
          guard.canActivate(guardCtx({ headers: {} }, readHandler)),
        ),
        401,
        "UNAUTHENTICATED",
      );
      // Read routes carry no @RequiresPermissions — P2-T8 moved row
      // visibility into the service's scope resolution (a flat key check
      // here would lock out `team:read` managers and self-scope actors).
      // The guard admits any authenticated principal…
      expect(
        await run(tenantA, () =>
          guard.canActivate(guardCtx(authed, readHandler)),
        ),
      ).toBe(true);
      // …but the key-less caller still earns its deny at the service:
      // no read path at all → 403 on the list surface.
      const nobody = actor(tenantA, { permissions: [], grants: [] });
      await expectHttpError(
        run(tenantA, () => employees.list({}, nobody, META)),
        403,
        "PERMISSION_DENIED",
      );
      await expectHttpError(
        run(tenantA, () => guard.canActivate(guardCtx(authed, writeHandler))),
        403,
        "PERMISSION_DENIED",
      );

      await grantPermission(tenantA, user.id, "employee:read");
      const req2 = { headers: { authorization: `Bearer ${accessToken}` } };
      expect(
        await run(tenantA, () =>
          guard.canActivate(guardCtx(req2, readHandler)),
        ),
      ).toBe(true);
      await expectHttpError(
        run(tenantA, () => guard.canActivate(guardCtx(req2, writeHandler))),
        403,
        "PERMISSION_DENIED",
      );

      await grantPermission(tenantA, user.id, "employee:create");
      const req3 = { headers: { authorization: `Bearer ${accessToken}` } };
      expect(
        await run(tenantA, () =>
          guard.canActivate(guardCtx(req3, writeHandler)),
        ),
      ).toBe(true);
    },
  );

  envIt(
    "every employee route carries the expected employee:* key — a missing decorator would silently fail open",
    { timeout: TEST_TIMEOUT },
    async () => {
      const proto = EmployeeController.prototype as unknown as Record<
        string,
        (...args: never[]) => unknown
      >;
      const expectations: Record<string, string[]> = {
        hire: ["employee:create"],
        update: ["employee:write"],
        recordEvent: ["employee:write"],
        upsertAddress: ["employee:write"],
        deleteAddress: ["employee:write"],
        archive: ["employee:archive"],
        restore: ["employee:restore"],
        restoreBulk: ["employee:restore"],
        purge: ["employee:purge"],
      };
      for (const [method, expected] of Object.entries(expectations)) {
        const handler = proto[method];
        expect(handler, `${method} not on EmployeeController`).toBeDefined();
        const meta = Reflect.getMetadata(
          REQUIRED_PERMISSIONS_KEY,
          handler as object,
        ) as string[] | undefined;
        expect(meta, `${method} missing @RequiresPermissions`).toEqual(
          expected,
        );
      }
      // Reads + §10's non-permission gates stay undecorated — read
      // visibility is the service's scope resolution (a flat route key
      // would lock out `team:read`/self callers); the OR-gate and the
      // role gate are service-evaluated.
      for (const method of [
        "list",
        "get",
        "listEmployments",
        "getEmployment",
        "listLifecycleEvents",
        "listAddresses",
        "hardDelete",
        "unpurge",
      ]) {
        const handler = proto[method];
        expect(handler, `${method} not on EmployeeController`).toBeDefined();
        expect(
          Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler as object),
          `${method} must stay undecorated — reads are scope-gated in the service; §10's gates are not keys`,
        ).toBeUndefined();
      }
    },
  );
});

describe("cross-tenant — RLS invisibility (00 §3)", () => {
  envIt(
    "tenant A's employees are invisible to B: reads 404, lists exclude, events 404",
    { timeout: TEST_TIMEOUT },
    async () => {
      const b = actor(tenantB);
      const { item: employee } = await hire(tenantA);
      await expectHttpError(
        run(tenantB, () => employees.get(employee.id, b, META)),
        404,
        EMPLOYEE_ERROR_CODES.NOT_FOUND,
      );
      const listB = await run(tenantB, () => employees.list({}, b, META));
      expect(listB.items.some((e) => e.id === employee.id)).toBe(false);
      await expectHttpError(
        run(tenantB, () =>
          employees.listLifecycleEvents(employee.id, actor(tenantB), META),
        ),
        404,
        EMPLOYEE_ERROR_CODES.NOT_FOUND,
      );
    },
  );
});

// ── PR #51 review regressions ────────────────────────────────────────

describe("review regressions — backdating + intervals + pending payloads", () => {
  envIt(
    "a separation backdated past a newer suspension still lands terminal status=separated (rehire unblocked)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee } = await hire(tenantA);
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "suspension",
            effectiveDate: "2024-06-20",
            fromDate: "2024-06-20",
          },
          a,
          META,
        ),
      );
      expect(
        (await run(tenantA, () => employees.get(employee.id, a, META))).status,
      ).toBe("suspended");
      // The resignation predates the suspension — the suspension mover
      // is newer-dated, but separation is TERMINAL: the employment
      // ends and status=separated writes through (a suppressed write
      // would strand the employee suspended + ended → un-rehireable).
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "resignation",
            effectiveDate: "2024-06-15",
            lastWorkingDate: "2024-06-14",
          },
          a,
          META,
        ),
      );
      const after = await run(tenantA, () =>
        employees.get(employee.id, a, META),
      );
      expect(after.status).toBe("separated");
      // Rehire works — the terminal state is consistent, not stuck.
      const employments = await run(tenantA, () =>
        employees.listEmployments(employee.id, actor(tenantA)),
      );
      const rehire = await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "rehire",
            effectiveDate: "2024-09-01",
            employeeNumber: num("EMP"),
            legalEntityId: employments.items[0]!.legalEntityId,
            startDate: "2024-09-01",
          },
          a,
          META,
        ),
      );
      expect(rehire.item.type).toBe("rehire");
      expect(
        (await run(tenantA, () => employees.get(employee.id, a, META))).status,
      ).toBe("active");
    },
  );

  envIt(
    "a backdated event binds to the employment PERIOD containing its effective date — not the current row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee } = await hire(tenantA);
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "resignation",
            effectiveDate: "2024-06-30",
            lastWorkingDate: "2024-06-30",
          },
          a,
          META,
        ),
      );
      const before = await run(tenantA, () =>
        employees.listEmployments(employee.id, actor(tenantA)),
      );
      const prior = before.items[0]!;
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "rehire",
            effectiveDate: "2024-09-01",
            employeeNumber: num("EMP"),
            legalEntityId: prior.legalEntityId,
            startDate: "2024-09-01",
            jobTitle: "Current Title",
          },
          a,
          META,
        ),
      );
      // A May promotion recorded AFTER the rehire belongs to the ended
      // period covering May — never the September employment.
      const event = await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "promotion",
            effectiveDate: "2024-05-01",
            jobTitle: "Backdated Title",
          },
          a,
          META,
        ),
      );
      const payload = event.item.payload as Record<string, unknown>;
      expect(payload["employmentId"]).toBe(prior.id);
      const all = await run(tenantA, () =>
        employees.listEmployments(employee.id, actor(tenantA)),
      );
      const old = all.items.find((e) => e.id === prior.id)!;
      const current = all.items.find((e) => e.status === "active")!;
      expect(old.jobTitle).toBe("Backdated Title");
      expect(current.jobTitle).toBe("Current Title");
    },
  );

  envIt(
    "separation records a dated manager-change on each report — a backdated transfer can't undo the reassignment",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: grandManager } = await hire(tenantA);
      const { item: mgr } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      const { item: report } = await hire(tenantA, { managerId: mgr.id });
      const { item: otherManager } = await hire(tenantA);
      await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2024-10-31",
            lastWorkingDate: "2024-10-31",
          },
          a,
          META,
        ),
      );
      // The report's own event log carries the dated reassignment —
      // its mover map can now see the separation's manager write.
      const reportEvents = await run(tenantA, () =>
        repo.withTx((tx) => repo.listLifecycleEventsByEmployee(tx, report.id)),
      );
      const reassignment = reportEvents.find(
        (e) => e.type === "transfer" && e.effectiveDate === "2024-10-31",
      );
      expect(reassignment).toBeDefined();
      // A transfer backdated BEFORE the separation must NOT overwrite
      // the newer reassignment — mover math now sees it.
      await run(tenantA, () =>
        employees.recordEvent(
          report.id,
          {
            type: "transfer",
            effectiveDate: "2024-09-01",
            managerId: otherManager.id,
          },
          a,
          META,
        ),
      );
      const after = await run(tenantA, () => employees.get(report.id, a, META));
      expect(after.managerId).toBe(grandManager.id);
    },
  );

  envIt(
    "rehire rejects a startDate overlapping the prior period; adjacency is allowed",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee } = await hire(tenantA);
      const employments = await run(tenantA, () =>
        employees.listEmployments(employee.id, actor(tenantA)),
      );
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "resignation",
            effectiveDate: "2024-06-30",
            lastWorkingDate: "2024-06-30",
          },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            employee.id,
            {
              type: "rehire",
              effectiveDate: "2024-06-01",
              employeeNumber: num("EMP"),
              legalEntityId: employments.items[0]!.legalEntityId,
              startDate: "2024-06-01",
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_INVALID_EVENT,
      );
      // Adjacent is fine — [start, end) half-open intervals.
      const rehire = await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "rehire",
            effectiveDate: "2024-06-30",
            employeeNumber: num("EMP"),
            legalEntityId: employments.items[0]!.legalEntityId,
            startDate: "2024-06-30",
          },
          a,
          META,
        ),
      );
      expect(rehire.item.type).toBe("rehire");
    },
  );
  envIt(
    "an unconfirmed ended hire returns the EMPLOYEE_PAST_PERIOD gate — historical is data, not an error (full flow in the history describe)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const refs = await seedOrgRefs(tenantA);
      await expectHttpError(
        run(tenantA, () =>
          employees.hire(
            {
              firstName: "Ended",
              lastName: "Hire",
              employeeNumber: num("EMP"),
              legalEntityId: refs.entity.id,
              startDate: "2024-01-15",
              endDate: "2024-06-30",
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_PAST_PERIOD,
      );
    },
  );

  envIt(
    "a future-dated termination's event row carries the full intent (lastWorkingDate + requested overrides) while pending",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: mgr } = await hire(tenantA);
      const { item: report } = await hire(tenantA, { managerId: mgr.id });
      const { item: replacement } = await hire(tenantA);
      const event = await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "termination",
            effectiveDate: "2999-12-31",
            reasonCode: "redundancy",
            lastWorkingDate: "2999-12-20",
            reportReassignments: [
              { employeeId: report.id, toManagerId: replacement.id },
            ],
          },
          a,
          META,
        ),
      );
      expect(event.item.appliedAt).toBeNull();
      const payload = event.item.payload as Record<string, unknown>;
      // The pending row is the sweep's durable input — the overrides
      // and the last-working-date must reconstruct it alone.
      expect(payload["lastWorkingDate"]).toBe("2999-12-20");
      const requested = payload["requestedReportReassignments"] as {
        employeeId: string;
        toManagerId: string;
      }[];
      expect(requested.some((r) => r.employeeId === report.id)).toBe(true);
      // Nothing applied yet — the report's manager is unchanged.
      expect(
        (await run(tenantA, () => employees.get(report.id, a, META))).managerId,
      ).toBe(mgr.id);
    },
  );

  envIt(
    "status movers are per-period: an ended period's suspension can't suppress the rehire — and can't suspend the new period",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee } = await hire(tenantA);
      // Suspension effective Jun 20 — recorded while the first
      // employment is open, so it binds THAT period's status key.
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "suspension",
            effectiveDate: "2024-06-20",
            fromDate: "2024-06-20",
          },
          a,
          META,
        ),
      );
      // Backdate the separation to Jun 15, then rehire Jun 16 —
      // BEFORE the ghost suspension's date. Under a global status
      // mover the Jun-20 write wins and the employee stays separated
      // with an open employment (un-rehireable).
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "resignation",
            effectiveDate: "2024-06-15",
            lastWorkingDate: "2024-06-14",
          },
          a,
          META,
        ),
      );
      const employments = await run(tenantA, () =>
        employees.listEmployments(employee.id, actor(tenantA)),
      );
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "rehire",
            effectiveDate: "2024-06-16",
            employeeNumber: num("EMP"),
            legalEntityId: employments.items[0]!.legalEntityId,
            startDate: "2024-06-16",
          },
          a,
          META,
        ),
      );
      expect(
        (await run(tenantA, () => employees.get(employee.id, a, META))).status,
      ).toBe("active");
      // The inverse edge: a suspension dated inside the ENDED period
      // (Jun 10, before the Jun-15 separation) records history only —
      // the live status belongs to the current employment.
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "suspension",
            effectiveDate: "2024-06-10",
            fromDate: "2024-06-10",
          },
          a,
          META,
        ),
      );
      expect(
        (await run(tenantA, () => employees.get(employee.id, a, META))).status,
      ).toBe("active");
      // A REAL suspension for the new period still applies — the
      // per-period scope didn't lose legit writes.
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "suspension",
            effectiveDate: "2024-06-18",
            fromDate: "2024-06-18",
          },
          a,
          META,
        ),
      );
      expect(
        (await run(tenantA, () => employees.get(employee.id, a, META))).status,
      ).toBe("suspended");
    },
  );

  envIt(
    "a separation backdated before a report's hire rejects EMPLOYEE_ASSIGNMENT_CONFLICT — an explicit override resolves it (clamped, causedBy keeps the true date)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: grandManager } = await hire(tenantA);
      const { item: mgr } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      const { item: report } = await hire(tenantA, {
        managerId: mgr.id,
        startDate: "2024-09-01",
      });
      // The manager's separation is backdated to BEFORE the report's
      // Sep-1 employment began — the separation can't decide whether
      // the date or the assignment is wrong, so it rejects instead of
      // silently re-dating the corrective transfer.
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            mgr.id,
            {
              type: "resignation",
              effectiveDate: "2024-08-15",
              lastWorkingDate: "2024-08-15",
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_ASSIGNMENT_CONFLICT,
      );
      // An explicit override is the caller resolving the ambiguity —
      // the corrective event still clamps to when the assignment
      // could first have existed.
      await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2024-08-15",
            lastWorkingDate: "2024-08-15",
            reportReassignments: [
              { employeeId: report.id, toManagerId: grandManager.id },
            ],
          },
          a,
          META,
        ),
      );
      expect(
        (await run(tenantA, () => employees.get(report.id, a, META))).managerId,
      ).toBe(grandManager.id);
      const reportEvents = await run(tenantA, () =>
        repo.withTx((tx) => repo.listLifecycleEventsByEmployee(tx, report.id)),
      );
      const reassignment = reportEvents.find((e) => e.type === "transfer")!;
      expect(reassignment.effectiveDate).toBe("2024-09-01");
      const causedBy = (reassignment.payload as Record<string, unknown>)[
        "causedBy"
      ] as Record<string, unknown>;
      expect(causedBy["effectiveDate"]).toBe("2024-08-15");
    },
  );

  envIt(
    "separation announces reassignments — parent outbox carries reportsReassigned and each report emits employee.transferred",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: grandManager } = await hire(tenantA);
      const { item: mgr } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      const { item: report } = await hire(tenantA, { managerId: mgr.id });
      await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2024-10-31",
            lastWorkingDate: "2024-10-31",
          },
          a,
          META,
        ),
      );
      const parentRows = await run(tenantA, () =>
        repo.withTx((tx) =>
          outbox.listEvents(tx, { type: "employee.resigned" }),
        ),
      );
      const parent = parentRows.find(
        (o) => (o.payload as Record<string, unknown>)["employeeId"] === mgr.id,
      )!;
      const reassignments = (parent.payload as Record<string, unknown>)[
        "reportsReassigned"
      ] as { employeeId: string; toManagerId: string }[];
      expect(
        reassignments.some(
          (r) =>
            r.employeeId === report.id && r.toManagerId === grandManager.id,
        ),
      ).toBe(true);
      const transferRows = await run(tenantA, () =>
        repo.withTx((tx) =>
          outbox.listEvents(tx, { type: "employee.transferred" }),
        ),
      );
      const reportTransfer = transferRows.find(
        (o) =>
          (o.payload as Record<string, unknown>)["employeeId"] === report.id,
      )!;
      const payload = reportTransfer.payload as Record<string, unknown>;
      expect(
        (payload["changes"] as Record<string, { from: string }>)["managerId"]![
          "from"
        ],
      ).toBe(mgr.id);
      expect((payload["causedBy"] as Record<string, unknown>)["type"]).toBe(
        "resignation",
      );
    },
  );

  envIt(
    "a separation predating the report's assignment rejects EMPLOYEE_ASSIGNMENT_CONFLICT with the conflicting report — the override clamps to the assignment's start",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: grandManager } = await hire(tenantA);
      const { item: mei } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      const { item: ravi } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      const { item: report } = await hire(tenantA, {
        managerId: mei.id,
        startDate: "2024-09-01",
      });
      // The report moves to Ravi mid-period — the assignment being
      // removed starts Sep 15, not the employment's Sep 1.
      await run(tenantA, () =>
        employees.recordEvent(
          report.id,
          {
            type: "transfer",
            effectiveDate: "2024-09-15",
            managerId: ravi.id,
          },
          a,
          META,
        ),
      );
      // Ravi's separation backdates to BEFORE the Sep-15 transfer —
      // incoherent without explicit resolution: the error names the
      // conflicting report + when the assignment began.
      const err = await run(tenantA, () =>
        employees
          .recordEvent(
            ravi.id,
            {
              type: "resignation",
              effectiveDate: "2024-08-15",
              lastWorkingDate: "2024-08-15",
            },
            a,
            META,
          )
          .catch((e: unknown) => e),
      );
      expect(err).toBeInstanceOf(HttpException);
      expect(errorCode(err)).toBe(
        EMPLOYEE_ERROR_CODES.EMPLOYEE_ASSIGNMENT_CONFLICT,
      );
      const details = (
        (err as HttpException).getResponse() as {
          details: {
            conflictingReports: {
              employeeId: string;
              assignedSince: string;
            }[];
          };
        }
      ).details;
      expect(details.conflictingReports).toEqual([
        { employeeId: report.id, assignedSince: "2024-09-15" },
      ]);
      // The override resolves it — the corrective transfer clamps to
      // the assignment's start, and `causedBy` keeps the true date.
      await run(tenantA, () =>
        employees.recordEvent(
          ravi.id,
          {
            type: "resignation",
            effectiveDate: "2024-08-15",
            lastWorkingDate: "2024-08-15",
            reportReassignments: [
              { employeeId: report.id, toManagerId: grandManager.id },
            ],
          },
          a,
          META,
        ),
      );
      expect(
        (await run(tenantA, () => employees.get(report.id, a, META))).managerId,
      ).toBe(grandManager.id);
      const reportEvents = await run(tenantA, () =>
        repo.withTx((tx) => repo.listLifecycleEventsByEmployee(tx, report.id)),
      );
      const corrective = reportEvents.find(
        (e) =>
          e.type === "transfer" &&
          (e.payload as Record<string, unknown>)["causedBy"] !== undefined,
      )!;
      expect(corrective.effectiveDate).toBe("2024-09-15");
      const causedBy = (corrective.payload as Record<string, unknown>)[
        "causedBy"
      ] as Record<string, unknown>;
      expect(causedBy["effectiveDate"]).toBe("2024-08-15");
    },
  );

  envIt(
    "cascade reassignments leave audit entries — each report's transfer row + the parent's newValues list",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: grandManager } = await hire(tenantA);
      const { item: mgr } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      const { item: report } = await hire(tenantA, { managerId: mgr.id });
      await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2024-10-31",
            lastWorkingDate: "2024-10-31",
          },
          a,
          META,
        ),
      );
      const reportEvents = await run(tenantA, () =>
        repo.withTx((tx) => repo.listLifecycleEventsByEmployee(tx, report.id)),
      );
      const corrective = reportEvents.find(
        (e) =>
          e.type === "transfer" &&
          (e.payload as Record<string, unknown>)["causedBy"] !== undefined,
      )!;
      const logs = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      // The cascade's per-report mutation is itself auditable.
      expect(
        logs.some(
          (row) =>
            row.action === "employee.transferred" &&
            row.entityId === corrective.id,
        ),
      ).toBe(true);
      // And the parent's audit names every reassigned report.
      const parent = logs.find(
        (row) =>
          row.action === "employee.resigned" &&
          JSON.stringify(row.newValues ?? {}).includes(report.id),
      );
      expect(parent).toBeDefined();
    },
  );

  envIt(
    "reinstatement's suspensionEventId must name a suspension on the SAME employment period — prior-period links reject",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee } = await hire(tenantA);
      const oldSuspension = await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "suspension",
            effectiveDate: "2024-06-20",
            fromDate: "2024-06-20",
          },
          a,
          META,
        ),
      );
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "resignation",
            effectiveDate: "2024-06-30",
            lastWorkingDate: "2024-06-30",
          },
          a,
          META,
        ),
      );
      const employments = await run(tenantA, () =>
        employees.listEmployments(employee.id, actor(tenantA)),
      );
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "rehire",
            effectiveDate: "2024-09-01",
            employeeNumber: num("EMP"),
            legalEntityId: employments.items[0]!.legalEntityId,
            startDate: "2024-09-01",
          },
          a,
          META,
        ),
      );
      // A real suspension on the NEW period → status=suspended.
      await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "suspension",
            effectiveDate: "2024-10-01",
            fromDate: "2024-10-01",
          },
          a,
          META,
        ),
      );
      // Linking the PRIOR period's suspension rejects — the
      // reinstatement binds the period containing Oct 15 (the new
      // employment), which the old suspension doesn't belong to.
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            employee.id,
            {
              type: "reinstatement",
              effectiveDate: "2024-10-15",
              suspensionEventId: oldSuspension.item.id,
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_INVALID_EVENT,
      );
    },
  );

  envIt(
    "forward guard — an assignment dated on/after the manager's pending separation rejects EMPLOYEE_MANAGER_SEPARATED; one before it records",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: grandManager } = await hire(tenantA);
      const { item: mgr } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      const { item: report } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      // The manager's resignation records PENDING (future-dated).
      await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2030-02-15",
            lastWorkingDate: "2030-02-14",
          },
          a,
          META,
        ),
      );
      // An assignment that would OUTLIVE the recorded separation is
      // incoherent at its date — reject, don't schedule the conflict.
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            report.id,
            {
              type: "transfer",
              effectiveDate: "2030-03-01",
              managerId: mgr.id,
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_MANAGER_SEPARATED,
      );
      // But reporting to them until the separation lands is
      // legitimate — the date before Feb-15 records (pending).
      const ok = await run(tenantA, () =>
        employees.recordEvent(
          report.id,
          {
            type: "transfer",
            effectiveDate: "2030-02-01",
            managerId: mgr.id,
          },
          a,
          META,
        ),
      );
      expect(ok.item.appliedAt).toBeNull();
    },
  );

  envIt(
    "forward guard — an assignment dated where the manager has no covering employment rejects (gap / before hire)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: grandManager } = await hire(tenantA, {
        startDate: "2023-06-01",
      });
      const { item: report } = await hire(tenantA, {
        managerId: grandManager.id,
        startDate: "2024-01-01",
      });
      const { item: mgr } = await hire(tenantA, { startDate: "2024-03-01" });
      // The report's Jan-15 period binds fine — but the manager
      // wasn't employed until Mar-1; nobody can hold the assignment
      // then.
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            report.id,
            {
              type: "transfer",
              effectiveDate: "2024-01-15",
              managerId: mgr.id,
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_MANAGER_SEPARATED,
      );
    },
  );

  envIt(
    "forward guard — a rehired manager's prior-period separation does not block a current-period assignment",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: mgr } = await hire(tenantA, { startDate: "2024-01-01" });
      const { item: report } = await hire(tenantA, {
        startDate: "2024-01-01",
      });
      await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2024-06-30",
            lastWorkingDate: "2024-06-28",
          },
          a,
          META,
        ),
      );
      const employments = await run(tenantA, () =>
        employees.listEmployments(mgr.id, actor(tenantA)),
      );
      await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "rehire",
            effectiveDate: "2024-09-01",
            employeeNumber: num("EMP"),
            legalEntityId: employments.items[0]!.legalEntityId,
            startDate: "2024-09-01",
          },
          a,
          META,
        ),
      );
      // The Jun-30 separation belongs to the ENDED period — an
      // Oct-1 assignment inside the CURRENT period is unaffected.
      await run(tenantA, () =>
        employees.recordEvent(
          report.id,
          {
            type: "transfer",
            effectiveDate: "2024-10-01",
            managerId: mgr.id,
          },
          a,
          META,
        ),
      );
      expect(
        (await run(tenantA, () => employees.get(report.id, a, META))).managerId,
      ).toBe(mgr.id);
    },
  );

  envIt(
    "future guard — a pending assignment landing after the separation date blocks it until corrected",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: grandManager } = await hire(tenantA);
      const { item: mgr } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      const { item: report } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      // A FUTURE transfer to the manager is recorded while they are
      // still active.
      const pendingTransfer = await run(tenantA, () =>
        employees.recordEvent(
          report.id,
          {
            type: "transfer",
            effectiveDate: "2030-03-01",
            managerId: mgr.id,
          },
          a,
          META,
        ),
      );
      // The separation predates the pending assignment — recording it
      // would strand the future intent on a departed manager. The
      // error names the pending event.
      const err = await run(tenantA, () =>
        employees
          .recordEvent(
            mgr.id,
            {
              type: "resignation",
              effectiveDate: "2030-02-15",
              lastWorkingDate: "2030-02-14",
            },
            a,
            META,
          )
          .catch((e: unknown) => e),
      );
      expect(err).toBeInstanceOf(HttpException);
      expect(errorCode(err)).toBe(
        EMPLOYEE_ERROR_CODES.EMPLOYEE_ASSIGNMENT_CONFLICT,
      );
      const details = (
        (err as HttpException).getResponse() as {
          details: {
            pendingAssignments: {
              employeeId: string;
              eventId: string;
              effectiveDate: string;
            }[];
          };
        }
      ).details;
      expect(details.pendingAssignments).toEqual([
        {
          employeeId: report.id,
          eventId: pendingTransfer.item.id,
          effectiveDate: "2030-03-01",
        },
      ]);
      // Resolving the pending intent — a correction retargets it —
      // lets the separation record (as pending itself).
      await run(tenantA, () =>
        employees.recordEvent(
          report.id,
          {
            type: "transfer",
            effectiveDate: "2030-03-01",
            managerId: grandManager.id,
            correctsEventId: pendingTransfer.item.id,
          },
          a,
          META,
        ),
      );
      const separation = await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2030-02-15",
            lastWorkingDate: "2030-02-14",
          },
          a,
          META,
        ),
      );
      expect(separation.item.appliedAt).toBeNull();
    },
  );

  envIt(
    "future guard — a scheduled employment under the departing manager blocks the separation until retargeted",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: grandManager } = await hire(tenantA);
      const { item: mgr } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      // A future-dated hire already wrote managerId into its
      // scheduled employment row — it activates under the manager.
      const { item: report } = await hire(tenantA, {
        managerId: mgr.id,
        startDate: "2030-03-01",
      });
      const err = await run(tenantA, () =>
        employees
          .recordEvent(
            mgr.id,
            {
              type: "resignation",
              effectiveDate: "2030-02-15",
              lastWorkingDate: "2030-02-14",
            },
            a,
            META,
          )
          .catch((e: unknown) => e),
      );
      expect(err).toBeInstanceOf(HttpException);
      expect(errorCode(err)).toBe(
        EMPLOYEE_ERROR_CODES.EMPLOYEE_ASSIGNMENT_CONFLICT,
      );
      const details = (
        (err as HttpException).getResponse() as {
          details: {
            scheduledEmployments: {
              employeeId: string;
              employmentId: string;
              startDate: string;
            }[];
          };
        }
      ).details;
      expect(details.scheduledEmployments).toHaveLength(1);
      expect(details.scheduledEmployments[0]!.employeeId).toBe(report.id);
      expect(details.scheduledEmployments[0]!.startDate).toBe("2030-03-01");
      // Retargeting the scheduled row — a pending manager change
      // bound to that future period — clears the conflict.
      await run(tenantA, () =>
        employees.recordEvent(
          report.id,
          {
            type: "transfer",
            effectiveDate: "2030-03-01",
            managerId: grandManager.id,
          },
          a,
          META,
        ),
      );
      const separation = await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2030-02-15",
            lastWorkingDate: "2030-02-14",
          },
          a,
          META,
        ),
      );
      expect(separation.item.appliedAt).toBeNull();
    },
  );
});

describe("review regressions — boundary + validation", () => {
  it("impossible calendar dates reject at the DTO (Feb 30, non-leap Feb 29)", () => {
    expect(() =>
      parseBody(lifecycleEventBody, {
        type: "probation",
        effectiveDate: "2024-02-30",
        probationEndDate: "2024-08-01",
      }),
    ).toThrow();
    expect(() =>
      parseBody(lifecycleEventBody, {
        type: "probation",
        effectiveDate: "2024-03-01",
        probationEndDate: "2023-02-29",
      }),
    ).toThrow();
  });

  it("transfer legalEntityId rejects an explicit null (employments.legal_entity_id is NOT NULL)", () => {
    expect(() =>
      parseBody(lifecycleEventBody, {
        type: "transfer",
        effectiveDate: "2024-03-01",
        legalEntityId: null,
      }),
    ).toThrow();
    // Absent or a uuid — both fine.
    expect(() =>
      parseBody(lifecycleEventBody, {
        type: "transfer",
        effectiveDate: "2024-03-01",
      }),
    ).not.toThrow();
  });

  envIt(
    "upsertAddress's response honors identity:read — write-only callers get the id tuple, not stored contents",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: employee } = await hire(tenantA);
      const writeOnly = actor(tenantA, {
        permissions: ["employee:read", "employee:write", "identity:write"],
      });
      const res = await run(tenantA, async () =>
        employees.upsertAddress(
          employee.id,
          "home",
          {
            expectedRowversion: await versionOf(tenantA, employee.id),
            line1: "1 Secret Way",
            city: "Hidden",
            state: "LK-11",
            postalCode: "00100",
            country: "LK",
          },
          writeOnly,
          META,
        ),
      );
      // Omit-not-403 on the write response too — the echo must not
      // leak the row's contents to a caller who can't READ them.
      const item = res.item as Record<string, unknown>;
      expect(item["id"]).toBeDefined();
      expect(item["type"]).toBe("home");
      expect(item["line1"]).toBeUndefined();
    },
  );

  envIt(
    "the userId account link requires identity:write — hire and PATCH both gate",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { user } = await seedUserAndToken(tenantA);
      const noIdentity = actor(tenantA, {
        permissions: ["employee:read", "employee:write", "employee:create"],
      });
      const refs = await seedOrgRefs(tenantA);
      await expectHttpError(
        run(tenantA, () =>
          employees.hire(
            {
              firstName: "Linked",
              lastName: "Hire",
              employeeNumber: num("EMP"),
              legalEntityId: refs.entity.id,
              startDate: "2024-01-15",
              userId: user.id,
            },
            noIdentity,
            META,
          ),
        ),
        403,
        "PERMISSION_DENIED",
      );
      const { item: employee } = await hire(tenantA);
      await expectHttpError(
        run(tenantA, async () =>
          employees.update(
            employee.id,
            {
              expectedRowversion: await versionOf(tenantA, employee.id),
              userId: user.id,
            },
            noIdentity,
            META,
          ),
        ),
        403,
        "PERMISSION_DENIED",
      );
      // Unlink is a link mutation — same gate.
      await expectHttpError(
        run(tenantA, async () =>
          employees.update(
            employee.id,
            {
              expectedRowversion: await versionOf(tenantA, employee.id),
              userId: null,
            },
            noIdentity,
            META,
          ),
        ),
        403,
        "PERMISSION_DENIED",
      );
    },
  );

  envIt(
    "restricted-group reads audit — identity-field detail reads + the addresses sub-resource",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee } = await hire(tenantA, {
        personalEmail: "p@spec.invalid",
        dateOfBirth: "1990-01-15",
      });
      await run(tenantA, () => employees.get(employee.id, a, META));
      await run(tenantA, async () =>
        employees.upsertAddress(
          employee.id,
          "home",
          {
            expectedRowversion: await versionOf(tenantA, employee.id),
            line1: "2 Audit Lane",
            city: "Colombo",
            state: "LK-11",
            postalCode: "00100",
            country: "LK",
          },
          a,
          META,
        ),
      );
      await run(tenantA, () => employees.listAddresses(employee.id, a, META));
      const logs = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      expect(
        logs.some(
          (row) =>
            row.action === "employee.identity.read" &&
            row.entityId === employee.id,
        ),
        "identity-field read must leave an audit row",
      ).toBe(true);
      expect(
        logs.some(
          (row) =>
            row.action === "employee.addresses.read" &&
            row.entityId === employee.id,
        ),
        "address read must leave an audit row",
      ).toBe(true);
    },
  );
});
// ── Employment History — reconstruction of ended periods ─────────────
// The sidebar's write path: `POST /employees/:id/employments` records
// an ended period (migration/backfill), and `hire`'s confirm gate
// covers the never-employed former employee. Both land the same honest
// history: ended employment + Termination + hire/separation event
// pair marked `historical` — status and mirrors never touched.

describe("employment history — addEmployment on an existing employee", () => {
  envIt(
    "an ended period lands without touching status or mirrors — event pair + termination + audit + outbox all marked historical",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: mgr } = await hire(tenantA);
      const { item: employee, refs } = await hire(tenantA, {
        managerId: mgr.id,
      });
      const result = await run(tenantA, () =>
        employees.addEmployment(
          employee.id,
          {
            employeeNumber: num("EMP"),
            legalEntityId: refs.entity.id,
            departmentId: refs.department.id,
            startDate: "2020-01-01",
            endDate: "2020-12-31",
            jobTitle: "Past Role",
          },
          a,
          META,
        ),
      );
      // Status + mirrors untouched — nothing transitioned.
      const after = await run(tenantA, () =>
        employees.get(employee.id, a, META),
      );
      expect(after.status).toBe("active");
      expect(after.managerId).toBe(mgr.id);
      // The period row: ended, bounded, queryable.
      expect(result.item.status).toBe("ended");
      expect(result.item.endDate).toBe("2020-12-31");
      const periods = await run(tenantA, () =>
        employees.listEmployments(employee.id, actor(tenantA)),
      );
      expect(periods.items.length).toBe(2);
      // The Termination record carries the documented default.
      const termination = await run(tenantA, () =>
        repo.withTx((tx) =>
          repo.findTerminationByEmployment(tx, result.item.id),
        ),
      );
      expect(termination?.reasonCode).toBe("historical-record");
      expect(termination?.lastWorkingDate).toBe("2020-12-31");
      // The reconstructed event pair — hire@start + termination@end.
      const events = await run(tenantA, () =>
        employees.listLifecycleEvents(employee.id, actor(tenantA), META),
      );
      const histHire = events.items.find(
        (e) => e.type === "hire" && e.effectiveDate === "2020-01-01",
      )!;
      const histTerm = events.items.find(
        (e) => e.type === "termination" && e.effectiveDate === "2020-12-31",
      )!;
      expect((histHire.payload as Record<string, unknown>)["historical"]).toBe(
        true,
      );
      expect((histTerm.payload as Record<string, unknown>)["historical"]).toBe(
        true,
      );
      expect(histTerm.appliedAt).not.toBeNull();
      // §3.2's spine: outbox + audit for both events.
      const hiredOutbox = await run(tenantA, () =>
        repo.withTx((tx) => outbox.listEvents(tx, { type: "employee.hired" })),
      );
      const termOutbox = await run(tenantA, () =>
        repo.withTx((tx) =>
          outbox.listEvents(tx, { type: "employee.terminated" }),
        ),
      );
      const hireRow = hiredOutbox.find(
        (o) =>
          (o.payload as Record<string, unknown>)["employmentId"] ===
          result.item.id,
      )!;
      expect((hireRow.payload as Record<string, unknown>)["historical"]).toBe(
        true,
      );
      expect(
        termOutbox.some(
          (o) =>
            (o.payload as Record<string, unknown>)["employmentId"] ===
            result.item.id,
        ),
      ).toBe(true);
      const logs = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      expect(
        logs.some(
          (row) =>
            row.action === "employee.hired" && row.entityId === histHire.id,
        ),
      ).toBe(true);
      expect(
        logs.some(
          (row) =>
            row.action === "employee.terminated" &&
            row.entityId === histTerm.id,
        ),
      ).toBe(true);
    },
  );

  envIt(
    "overlap rejects; adjacency against the current period is allowed",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee, refs } = await hire(tenantA); // 2024-01-15…
      await expectHttpError(
        run(tenantA, () =>
          employees.addEmployment(
            employee.id,
            {
              employeeNumber: num("EMP"),
              legalEntityId: refs.entity.id,
              startDate: "2023-06-01",
              endDate: "2024-02-01", // reaches into the active period
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_INVALID_EVENT,
      );
      const adjacent = await run(tenantA, () =>
        employees.addEmployment(
          employee.id,
          {
            employeeNumber: num("EMP"),
            legalEntityId: refs.entity.id,
            startDate: "2020-01-01",
            endDate: "2024-01-15", // ends exactly where the current starts
          },
          a,
          META,
        ),
      );
      expect(adjacent.item.status).toBe("ended");
    },
  );

  envIt(
    "endDate must be strictly in the past — today-or-later rejects",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee, refs } = await hire(tenantA);
      const tomorrow = new Date(Date.now() + 86400000)
        .toISOString()
        .slice(0, 10);
      await expectHttpError(
        run(tenantA, () =>
          employees.addEmployment(
            employee.id,
            {
              employeeNumber: num("EMP"),
              legalEntityId: refs.entity.id,
              startDate: "2020-01-01",
              endDate: tomorrow,
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_INVALID_EVENT,
      );
      // startDate >= endDate rejects too.
      await expectHttpError(
        run(tenantA, () =>
          employees.addEmployment(
            employee.id,
            {
              employeeNumber: num("EMP"),
              legalEntityId: refs.entity.id,
              startDate: "2020-06-01",
              endDate: "2020-01-01",
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_INVALID_EVENT,
      );
    },
  );

  envIt(
    "the caller's real separation intent is honoured — type, reasonCode, lastWorkingDate",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee, refs } = await hire(tenantA);
      const result = await run(tenantA, () =>
        employees.addEmployment(
          employee.id,
          {
            employeeNumber: num("EMP"),
            legalEntityId: refs.entity.id,
            startDate: "2020-01-01",
            endDate: "2020-12-31",
            separation: {
              type: "resignation",
              reasonCode: "career-break",
              lastWorkingDate: "2020-12-20",
            },
          },
          a,
          META,
        ),
      );
      const termination = await run(tenantA, () =>
        repo.withTx((tx) =>
          repo.findTerminationByEmployment(tx, result.item.id),
        ),
      );
      expect(termination?.reasonCode).toBe("career-break");
      expect(termination?.lastWorkingDate).toBe("2020-12-20");
      const events = await run(tenantA, () =>
        employees.listLifecycleEvents(employee.id, actor(tenantA), META),
      );
      expect(
        events.items.some(
          (e) => e.type === "resignation" && e.effectiveDate === "2020-12-31",
        ),
      ).toBe(true);
      const resignedOutbox = await run(tenantA, () =>
        repo.withTx((tx) =>
          outbox.listEvents(tx, { type: "employee.resigned" }),
        ),
      );
      expect(
        resignedOutbox.some(
          (o) =>
            (o.payload as Record<string, unknown>)["employmentId"] ===
            result.item.id,
        ),
      ).toBe(true);
    },
  );

  envIt(
    "archived org refs are valid targets — the refs must exist, liveness is irrelevant",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee, refs } = await hire(tenantA);
      // Archive the department AFTER the live hire — it stays a valid
      // target for the reconstructed 2020 row.
      await run(tenantA, () =>
        org.archive("departments", refs.department.id, a, ORG_META),
      );
      const result = await run(tenantA, () =>
        employees.addEmployment(
          employee.id,
          {
            employeeNumber: num("EMP"),
            legalEntityId: refs.entity.id,
            departmentId: refs.department.id,
            startDate: "2020-01-01",
            endDate: "2020-12-31",
          },
          a,
          META,
        ),
      );
      expect(result.item.departmentId).toBe(refs.department.id);
      // …but a LIVE write still can't point at it — history-only mode.
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            employee.id,
            {
              type: "transfer",
              effectiveDate: "2024-06-01",
              departmentId: refs.department.id,
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_INACTIVE_REFERENCE,
      );
    },
  );
});

describe("employment history — the former-employee door (confirmed hire)", () => {
  envIt(
    "an ended first period demands EMPLOYEE_PAST_PERIOD — confirmHistorical lands separated + honest history, rehireable",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const refs = await seedOrgRefs(tenantA);
      // Without the flag — the confirmation gate, not an invalid error.
      await expectHttpError(
        run(tenantA, () =>
          employees.hire(
            {
              firstName: "Former",
              lastName: "Employee",
              employeeNumber: num("EMP"),
              legalEntityId: refs.entity.id,
              startDate: "2020-01-01",
              endDate: "2020-12-31",
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_PAST_PERIOD,
      );
      // Confirmed — the coherent end-state, never the stuck fabrication.
      const result = await run(tenantA, () =>
        employees.hire(
          {
            firstName: "Former",
            lastName: "Employee",
            employeeNumber: num("EMP"),
            legalEntityId: refs.entity.id,
            startDate: "2020-01-01",
            endDate: "2020-12-31",
            confirmHistorical: true,
            separation: { type: "resignation" },
          },
          a,
          META,
        ),
      );
      expect(result.item.status).toBe("separated");
      expect(result.employment.status).toBe("ended");
      const events = await run(tenantA, () =>
        employees.listLifecycleEvents(result.item.id, actor(tenantA), META),
      );
      expect(
        events.items.some(
          (e) =>
            e.type === "resignation" &&
            (e.payload as Record<string, unknown>)["historical"] === true,
        ),
      ).toBe(true);
      // The whole point: a real separation path exists — rehire works.
      const rehire = await run(tenantA, () =>
        employees.recordEvent(
          result.item.id,
          {
            type: "rehire",
            effectiveDate: "2024-06-01",
            employeeNumber: num("EMP"),
            legalEntityId: refs.entity.id,
            startDate: "2024-06-01",
          },
          a,
          META,
        ),
      );
      expect(rehire.item.type).toBe("rehire");
      expect(
        (await run(tenantA, () => employees.get(result.item.id, a, META)))
          .status,
      ).toBe("active");
    },
  );
});

describe("assignment-conflict guards — review round 4", () => {
  envIt(
    "adjacent periods — a separation on the OLD period does not block assignments on the new period's start or later",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: mgr } = await hire(tenantA, { startDate: "2024-01-01" });
      const { item: report1 } = await hire(tenantA);
      const { item: report2 } = await hire(tenantA);
      // First stint ends Jun-1; the rehire starts Jun-1 — the
      // boundary date belongs to the NEW period (half-open), not the
      // separation's.
      await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2024-06-01",
            lastWorkingDate: "2024-05-31",
          },
          a,
          META,
        ),
      );
      const employments = await run(tenantA, () =>
        employees.listEmployments(mgr.id, actor(tenantA)),
      );
      await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "rehire",
            effectiveDate: "2024-06-01",
            employeeNumber: num("EMP"),
            legalEntityId: employments.items[0]!.legalEntityId,
            startDate: "2024-06-01",
          },
          a,
          META,
        ),
      );
      // Assignment exactly on the new period's start…
      await run(tenantA, () =>
        employees.recordEvent(
          report1.id,
          {
            type: "transfer",
            effectiveDate: "2024-06-01",
            managerId: mgr.id,
          },
          a,
          META,
        ),
      );
      // …and later inside it — the old separation's employmentId no
      // longer matches the covering period.
      await run(tenantA, () =>
        employees.recordEvent(
          report2.id,
          {
            type: "transfer",
            effectiveDate: "2024-07-15",
            managerId: mgr.id,
          },
          a,
          META,
        ),
      );
      expect(
        (await run(tenantA, () => employees.get(report1.id, a, META)))
          .managerId,
      ).toBe(mgr.id);
      expect(
        (await run(tenantA, () => employees.get(report2.id, a, META)))
          .managerId,
      ).toBe(mgr.id);
    },
  );

  envIt(
    "a corrected pending separation no longer binds — assignments between the original and corrected dates record",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: mgr } = await hire(tenantA);
      const { item: report1 } = await hire(tenantA);
      const { item: report2 } = await hire(tenantA);
      const original = await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2030-06-01",
            lastWorkingDate: "2030-05-29",
          },
          a,
          META,
        ),
      );
      // HR moves the separation later — the superseded date stops
      // blocking.
      await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2030-07-01",
            lastWorkingDate: "2030-06-30",
            correctsEventId: original.item.id,
          },
          a,
          META,
        ),
      );
      const ok = await run(tenantA, () =>
        employees.recordEvent(
          report1.id,
          {
            type: "transfer",
            effectiveDate: "2030-06-15",
            managerId: mgr.id,
          },
          a,
          META,
        ),
      );
      expect(ok.item.appliedAt).toBeNull();
      // …but the CORRECTED date still binds — a transfer after Jul-1
      // would outlive it.
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            report2.id,
            {
              type: "transfer",
              effectiveDate: "2030-07-15",
              managerId: mgr.id,
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_MANAGER_SEPARATED,
      );
    },
  );

  envIt(
    "a retarget landing AFTER the scheduled start does not clear the scheduled-employment conflict",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: grandManager } = await hire(tenantA);
      const { item: mgr } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      const { item: report } = await hire(tenantA, {
        managerId: mgr.id,
        startDate: "2030-03-01",
      });
      // Retarget lands Mar-15 — the row still activates under the
      // departed on Mar-1.
      await run(tenantA, () =>
        employees.recordEvent(
          report.id,
          {
            type: "transfer",
            effectiveDate: "2030-03-15",
            managerId: grandManager.id,
          },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            mgr.id,
            {
              type: "resignation",
              effectiveDate: "2030-02-15",
              lastWorkingDate: "2030-02-14",
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_ASSIGNMENT_CONFLICT,
      );
    },
  );

  envIt(
    "a superseded retarget does not clear the scheduled-employment conflict",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: grandManager } = await hire(tenantA);
      const { item: mgr } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      const { item: report, refs } = await hire(tenantA, {
        managerId: mgr.id,
        startDate: "2030-03-01",
      });
      const retarget = await run(tenantA, () =>
        employees.recordEvent(
          report.id,
          {
            type: "transfer",
            effectiveDate: "2030-03-01",
            managerId: grandManager.id,
          },
          a,
          META,
        ),
      );
      // The retarget gets replaced by a department-only correction —
      // no manager change survives at the start.
      await run(tenantA, () =>
        employees.recordEvent(
          report.id,
          {
            type: "transfer",
            effectiveDate: "2030-03-10",
            departmentId: refs.department.id,
            correctsEventId: retarget.item.id,
          },
          a,
          META,
        ),
      );
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            mgr.id,
            {
              type: "resignation",
              effectiveDate: "2030-02-15",
              lastWorkingDate: "2030-02-14",
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_ASSIGNMENT_CONFLICT,
      );
    },
  );

  envIt(
    "a pending rehire's EMPLOYMENT start — not its event date — is the conflict window",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: grandManager } = await hire(tenantA);
      const { item: mgr } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      const { item: ex, refs } = await hire(tenantA);
      await run(tenantA, () =>
        employees.recordEvent(
          ex.id,
          {
            type: "resignation",
            effectiveDate: "2024-06-30",
            lastWorkingDate: "2024-06-28",
          },
          a,
          META,
        ),
      );
      // Recorded Jun-1 for a Jul-1 start under the manager — the
      // assignment materializes at the start, so a Jun-15 separation
      // still collides with it.
      const rehire = await run(tenantA, () =>
        employees.recordEvent(
          ex.id,
          {
            type: "rehire",
            effectiveDate: "2030-06-01",
            employeeNumber: num("EMP"),
            legalEntityId: refs.entity.id,
            startDate: "2030-07-01",
            managerId: mgr.id,
          },
          a,
          META,
        ),
      );
      const err = await run(tenantA, () =>
        employees
          .recordEvent(
            mgr.id,
            {
              type: "resignation",
              effectiveDate: "2030-06-15",
              lastWorkingDate: "2030-06-14",
            },
            a,
            META,
          )
          .catch((e: unknown) => e),
      );
      expect(err).toBeInstanceOf(HttpException);
      expect(errorCode(err)).toBe(
        EMPLOYEE_ERROR_CODES.EMPLOYEE_ASSIGNMENT_CONFLICT,
      );
      const details = (
        (err as HttpException).getResponse() as {
          details: {
            pendingAssignments: {
              employeeId: string;
              eventId: string;
              effectiveDate: string;
            }[];
          };
        }
      ).details;
      expect(details.pendingAssignments).toEqual([
        {
          employeeId: ex.id,
          eventId: rehire.item.id,
          effectiveDate: "2030-06-01",
        },
      ]);
      // Retargeting the rehire to a surviving manager clears it.
      await run(tenantA, () =>
        employees.recordEvent(
          ex.id,
          {
            type: "rehire",
            effectiveDate: "2030-06-01",
            employeeNumber: num("EMP"),
            legalEntityId: refs.entity.id,
            startDate: "2030-07-01",
            managerId: grandManager.id,
            correctsEventId: rehire.item.id,
          },
          a,
          META,
        ),
      );
      const separation = await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2030-06-15",
            lastWorkingDate: "2030-06-14",
          },
          a,
          META,
        ),
      );
      expect(separation.item.appliedAt).toBeNull();
    },
  );

  envIt(
    "a pending rehire whose EVENT lands after the separation still conflicts — start date alone doesn't decide",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: grandManager } = await hire(tenantA);
      const { item: mgr } = await hire(tenantA, {
        managerId: grandManager.id,
      });
      const { item: ex, refs } = await hire(tenantA);
      await run(tenantA, () =>
        employees.recordEvent(
          ex.id,
          {
            type: "resignation",
            effectiveDate: "2024-06-30",
            lastWorkingDate: "2024-06-28",
          },
          a,
          META,
        ),
      );
      // Inverse ordering: the event takes effect Dec-15 for a period
      // honestly starting Nov-20 (paperwork lands late). The row
      // doesn't exist until the event applies — so the assignment
      // materializes under the departed on Dec-15 even though the
      // proposed start precedes the separation.
      const rehire = await run(tenantA, () =>
        employees.recordEvent(
          ex.id,
          {
            type: "rehire",
            effectiveDate: "2030-12-15",
            employeeNumber: num("EMP"),
            legalEntityId: refs.entity.id,
            startDate: "2030-11-20",
            managerId: mgr.id,
          },
          a,
          META,
        ),
      );
      const err = await run(tenantA, () =>
        employees
          .recordEvent(
            mgr.id,
            {
              type: "resignation",
              effectiveDate: "2030-11-26",
              lastWorkingDate: "2030-11-25",
            },
            a,
            META,
          )
          .catch((e: unknown) => e),
      );
      expect(err).toBeInstanceOf(HttpException);
      expect(errorCode(err)).toBe(
        EMPLOYEE_ERROR_CODES.EMPLOYEE_ASSIGNMENT_CONFLICT,
      );
      const details = (
        (err as HttpException).getResponse() as {
          details: {
            pendingAssignments: {
              employeeId: string;
              eventId: string;
              effectiveDate: string;
            }[];
          };
        }
      ).details;
      expect(details.pendingAssignments).toEqual([
        {
          employeeId: ex.id,
          eventId: rehire.item.id,
          effectiveDate: "2030-12-15",
        },
      ]);
      // Retarget to a surviving manager — the corrected rehire frees
      // the separation.
      await run(tenantA, () =>
        employees.recordEvent(
          ex.id,
          {
            type: "rehire",
            effectiveDate: "2030-12-15",
            employeeNumber: num("EMP"),
            legalEntityId: refs.entity.id,
            startDate: "2030-11-20",
            managerId: grandManager.id,
            correctsEventId: rehire.item.id,
          },
          a,
          META,
        ),
      );
      const separation = await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2030-11-26",
            lastWorkingDate: "2030-11-25",
          },
          a,
          META,
        ),
      );
      expect(separation.item.appliedAt).toBeNull();
    },
  );

  envIt(
    "a pending assignment dead on its ended period does not block the manager's separation",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: mgr } = await hire(tenantA);
      const { item: report } = await hire(tenantA);
      // Future transfer to the manager, bound to the report's
      // currently-active employment — dated AFTER the separation so
      // only the dead-period join can exclude it…
      await run(tenantA, () =>
        employees.recordEvent(
          report.id,
          {
            type: "transfer",
            effectiveDate: "2030-06-20",
            managerId: mgr.id,
          },
          a,
          META,
        ),
      );
      // …whose period then ends BEFORE the transfer lands — the
      // pending row is dead weight, not a live conflict (and the
      // separated report could never record a correction).
      await run(tenantA, () =>
        employees.recordEvent(
          report.id,
          {
            type: "resignation",
            effectiveDate: "2024-08-01",
            lastWorkingDate: "2024-07-31",
          },
          a,
          META,
        ),
      );
      const separation = await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2030-06-15",
            lastWorkingDate: "2030-06-14",
          },
          a,
          META,
        ),
      );
      expect(separation.item.appliedAt).toBeNull();
    },
  );

  envIt(
    "a confirmed historical hire accepts a since-separated manager and archived department",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const refs = await seedOrgRefs(tenantA);
      const { item: mgr } = await hire(tenantA);
      await run(tenantA, () =>
        employees.recordEvent(
          mgr.id,
          {
            type: "resignation",
            effectiveDate: "2024-06-30",
            lastWorkingDate: "2024-06-28",
          },
          a,
          META,
        ),
      );
      await run(tenantA, () =>
        org.archive("departments", refs.department.id, a, ORG_META),
      );
      // Same refs history-add accepts — the confirmed door must
      // dispatch to the writer's validation, not live checks.
      const result = await run(tenantA, () =>
        employees.hire(
          {
            firstName: "Former",
            lastName: `Person-${num("N")}`,
            employeeNumber: num("EMP"),
            legalEntityId: refs.entity.id,
            departmentId: refs.department.id,
            managerId: mgr.id,
            startDate: "2020-01-01",
            endDate: "2020-12-31",
            confirmHistorical: true,
          },
          a,
          META,
        ),
      );
      expect(result.item.status).toBe("separated");
      expect(result.employment.managerId).toBe(mgr.id);
    },
  );

  envIt(
    "lastWorkingDate must fall inside the period — outside bounds reject, garden-leave is fine",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const { item: employee, refs } = await hire(tenantA);
      await expectHttpError(
        run(tenantA, () =>
          employees.addEmployment(
            employee.id,
            {
              employeeNumber: num("EMP"),
              legalEntityId: refs.entity.id,
              startDate: "2020-01-01",
              endDate: "2020-12-31",
              separation: {
                type: "termination",
                reasonCode: "contract-end",
                lastWorkingDate: "2021-01-05",
              },
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_INVALID_EVENT,
      );
      // Last day before the formal end — garden leave, valid.
      const ok = await run(tenantA, () =>
        employees.addEmployment(
          employee.id,
          {
            employeeNumber: num("EMP"),
            legalEntityId: refs.entity.id,
            startDate: "2020-01-01",
            endDate: "2020-12-31",
            separation: {
              type: "termination",
              reasonCode: "contract-end",
              lastWorkingDate: "2020-12-15",
            },
          },
          a,
          META,
        ),
      );
      expect(ok.item.endDate).toBe("2020-12-31");
    },
  );

  envIt(
    "a hire ending TODAY rejects directly — no unusable confirmation gate",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const refs = await seedOrgRefs(tenantA);
      const todayIso = new Date().toISOString().slice(0, 10);
      await expectHttpError(
        run(tenantA, () =>
          employees.hire(
            {
              firstName: "Same",
              lastName: `Day-${num("N")}`,
              employeeNumber: num("EMP"),
              legalEntityId: refs.entity.id,
              startDate: "2020-01-01",
              endDate: todayIso,
            },
            a,
            META,
          ),
        ),
        422,
        EMPLOYEE_ERROR_CODES.EMPLOYEE_INVALID_EVENT,
      );
    },
  );
});
